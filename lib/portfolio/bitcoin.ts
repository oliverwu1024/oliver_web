import "server-only";
import { HDKey } from "@scure/bip32";
import { base58check as b58c, bech32 } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import type { LabeledWallet } from "./config";
import { MARKET_DATA_TAG } from "./redis";

/**
 * Watch-only Bitcoin balance from an extended PUBLIC key (xpub/ypub/zpub).
 * HD wallets like BlueWallet use a fresh address per receive, so we derive
 * receive (m/0/i) and change (m/1/i) addresses and scan until 20 unused in a
 * row (standard BIP44 gap limit).
 *
 * Balances: blockchain.info's multiaddr endpoint answers for 40 addresses in
 * one request (~1-2 requests per scan). If it fails, fall back to
 * mempool.space one address at a time, gently (it rate-limits shared IPs
 * like Vercel's with HTTP 429).
 */

type ScriptType = "p2pkh" | "p2sh-p2wpkh" | "p2wpkh";

const FORMATS: Record<
  string,
  { versions: { public: number; private: number }; type: ScriptType }
> = {
  xpub: { versions: { public: 0x0488b21e, private: 0x0488ade4 }, type: "p2pkh" },
  ypub: { versions: { public: 0x049d7cb2, private: 0x049d7878 }, type: "p2sh-p2wpkh" },
  zpub: { versions: { public: 0x04b24746, private: 0x04b2430c }, type: "p2wpkh" },
};

const GAP_LIMIT = 20;
const MAX_PER_CHAIN = 200;
const BTC_REVALIDATE_SECONDS = 900;
const MEMPOOL_CONCURRENCY = 3;

const base58check = b58c(sha256);
const hash160 = (b: Uint8Array) => ripemd160(sha256(b));

function encodeAddress(pubHash: Uint8Array, type: ScriptType): string {
  switch (type) {
    case "p2wpkh":
      return bech32.encode("bc", [0, ...bech32.toWords(pubHash)]);
    case "p2pkh":
      return base58check.encode(Uint8Array.from([0x00, ...pubHash]));
    case "p2sh-p2wpkh": {
      const redeem = Uint8Array.from([0x00, 0x14, ...pubHash]);
      return base58check.encode(Uint8Array.from([0x05, ...hash160(redeem)]));
    }
  }
}

/**
 * Accepts a bare extended public key (xpub/ypub/zpub) or an output descriptor
 * as exported by BlueWallet and others, e.g. wpkh([fp/84'/0'/0']xpub.../0/*)#chk.
 * For descriptors the script type comes from the wrapper (wpkh = native
 * segwit, sh(wpkh) = nested segwit, pkh = legacy), not the key prefix.
 */
function parseExtendedKey(input: string) {
  const raw = input.trim();
  if (/[xyzt]prv[1-9A-HJ-NP-Za-km-z]{20,}/.test(raw)) {
    // Refuse outright: private keys must never be configured here.
    throw new Error("BTC_XPUB contains a PRIVATE key — remove it immediately");
  }
  const match = raw.match(/([xyz]pub[1-9A-HJ-NP-Za-km-z]{100,})/);
  if (!match) throw new Error("BTC_XPUB has no recognisable xpub/ypub/zpub");
  const key = match[1];
  const fmt = FORMATS[key.slice(0, 4)];

  let type: ScriptType = fmt.type;
  const lower = raw.toLowerCase();
  if (lower.startsWith("sh(wpkh(")) type = "p2sh-p2wpkh";
  else if (lower.startsWith("wpkh(")) type = "p2wpkh";
  else if (lower.startsWith("pkh(")) type = "p2pkh";
  else if (/^[a-z]+\(/.test(lower)) throw new Error("Unsupported descriptor type (use a single-sig wallet)");

  return { node: HDKey.fromExtendedKey(key, fmt.versions), type };
}

interface AddrInfo {
  sats: number;
  used: boolean;
}

const fetchOpts = { next: { revalidate: BTC_REVALIDATE_SECONDS, tags: [MARKET_DATA_TAG] } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One request for many addresses. */
async function blockchainInfo(addresses: string[]): Promise<Map<string, AddrInfo>> {
  const res = await fetch(
    `https://blockchain.info/multiaddr?active=${addresses.join("|")}&n=0`,
    fetchOpts,
  );
  if (!res.ok) throw new Error(`blockchain.info responded ${res.status}`);
  const body = (await res.json()) as {
    addresses?: { address: string; final_balance: number; n_tx: number }[];
  };
  const out = new Map<string, AddrInfo>();
  for (const a of body.addresses ?? []) {
    out.set(a.address, { sats: a.final_balance, used: a.n_tx > 0 });
  }
  if (out.size !== addresses.length) throw new Error("blockchain.info returned incomplete data");
  return out;
}

interface MempoolStats {
  chain_stats: { funded_txo_sum: number; spent_txo_sum: number; tx_count: number };
  mempool_stats: { funded_txo_sum: number; spent_txo_sum: number; tx_count: number };
}

async function mempoolOne(address: string): Promise<AddrInfo> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://mempool.space/api/address/${address}`, fetchOpts);
    if (res.status === 429 && attempt < 2) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`mempool.space responded ${res.status}`);
    const s = (await res.json()) as MempoolStats;
    return {
      sats:
        s.chain_stats.funded_txo_sum - s.chain_stats.spent_txo_sum +
        s.mempool_stats.funded_txo_sum - s.mempool_stats.spent_txo_sum,
      used: s.chain_stats.tx_count + s.mempool_stats.tx_count > 0,
    };
  }
}

/** Fallback: a few addresses at a time, with retries on 429. */
async function mempoolMany(addresses: string[]): Promise<Map<string, AddrInfo>> {
  const out = new Map<string, AddrInfo>();
  for (let i = 0; i < addresses.length; i += MEMPOOL_CONCURRENCY) {
    const chunk = addresses.slice(i, i + MEMPOOL_CONCURRENCY);
    const infos = await Promise.all(chunk.map(mempoolOne));
    chunk.forEach((a, k) => out.set(a, infos[k]));
  }
  return out;
}

async function lookup(addresses: string[]): Promise<Map<string, AddrInfo>> {
  try {
    return await blockchainInfo(addresses);
  } catch (e) {
    console.warn(`[btc] ${e instanceof Error ? e.message : e}; falling back to mempool.space`);
    return mempoolMany(addresses);
  }
}

/**
 * Scans receive and change chains together, GAP_LIMIT indices per round, so
 * each round is a single 40-address lookup.
 */
async function scanAccount(account: HDKey, type: ScriptType): Promise<number> {
  const branches = [account.deriveChild(0), account.deriveChild(1)];
  const lastUsed = [-1, -1];
  const done = [false, false];
  let sats = 0;

  for (let start = 0; start < MAX_PER_CHAIN && !(done[0] && done[1]); start += GAP_LIMIT) {
    const batch: { chain: number; index: number; address: string }[] = [];
    for (const chain of [0, 1]) {
      if (done[chain]) continue;
      for (let index = start; index < start + GAP_LIMIT; index++) {
        const pubHash = branches[chain].deriveChild(index).pubKeyHash;
        if (!pubHash) throw new Error("Could not derive public key");
        batch.push({ chain, index, address: encodeAddress(pubHash, type) });
      }
    }
    const info = await lookup(batch.map((b) => b.address));
    for (const b of batch) {
      const r = info.get(b.address)!;
      sats += r.sats;
      if (r.used) lastUsed[b.chain] = Math.max(lastUsed[b.chain], b.index);
    }
    for (const chain of [0, 1]) {
      if (start + GAP_LIMIT - 1 - lastUsed[chain] >= GAP_LIMIT) done[chain] = true;
    }
  }
  return sats;
}

/** Returns the wallet's total balance in BTC. */
export async function getBtcBalance(wallet: LabeledWallet): Promise<number> {
  const { node, type } = parseExtendedKey(wallet.address);
  return (await scanAccount(node, type)) / 1e8;
}
