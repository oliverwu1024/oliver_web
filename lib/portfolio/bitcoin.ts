import "server-only";
import { HDKey } from "@scure/bip32";
import { base58check as b58c, bech32 } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { REVALIDATE_SECONDS, type LabeledWallet } from "./config";
import { MARKET_DATA_TAG } from "./redis";

/**
 * Watch-only Bitcoin balance from an extended PUBLIC key (xpub/ypub/zpub).
 * HD wallets like BlueWallet use a fresh address per receive, so we derive
 * receive (m/0/i) and change (m/1/i) addresses and scan until 20 unused in a
 * row (standard BIP44 gap limit). Balances come from mempool.space.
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
const BATCH = 10;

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

interface AddressStats {
  chain_stats: { funded_txo_sum: number; spent_txo_sum: number; tx_count: number };
  mempool_stats: { funded_txo_sum: number; spent_txo_sum: number; tx_count: number };
}

async function addressInfo(address: string) {
  const res = await fetch(`https://mempool.space/api/address/${address}`, {
    next: { revalidate: REVALIDATE_SECONDS, tags: [MARKET_DATA_TAG] },
  });
  if (!res.ok) throw new Error(`mempool.space responded ${res.status}`);
  const s = (await res.json()) as AddressStats;
  const sats =
    s.chain_stats.funded_txo_sum -
    s.chain_stats.spent_txo_sum +
    s.mempool_stats.funded_txo_sum -
    s.mempool_stats.spent_txo_sum;
  return { sats, used: s.chain_stats.tx_count + s.mempool_stats.tx_count > 0 };
}

async function scanChain(account: HDKey, type: ScriptType, chain: 0 | 1) {
  const branch = account.deriveChild(chain);
  let sats = 0;
  let lastUsed = -1;
  for (let start = 0; start < MAX_PER_CHAIN; start += BATCH) {
    const indices = Array.from({ length: BATCH }, (_, i) => start + i);
    const results = await Promise.all(
      indices.map((i) => {
        const pubHash = branch.deriveChild(i).pubKeyHash;
        if (!pubHash) throw new Error("Could not derive public key");
        return addressInfo(encodeAddress(pubHash, type));
      }),
    );
    results.forEach((r, k) => {
      sats += r.sats;
      if (r.used) lastUsed = indices[k];
    });
    if (start + BATCH - 1 - lastUsed >= GAP_LIMIT) break;
  }
  return sats;
}

/** Returns the wallet's total balance in BTC. */
export async function getBtcBalance(wallet: LabeledWallet): Promise<number> {
  const { node, type } = parseExtendedKey(wallet.address);
  const [receive, change] = await Promise.all([
    scanChain(node, type, 0),
    scanChain(node, type, 1),
  ]);
  return (receive + change) / 1e8;
}
