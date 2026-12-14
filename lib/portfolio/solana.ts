import "server-only";
import type { LabeledWallet } from "./config";
import { MARKET_DATA_TAG } from "./redis";
import type { Holding } from "./types";

/**
 * Solana balances straight from the chain (JSON-RPC) with prices and token
 * metadata from Jupiter. No API keys needed. Set SOLANA_RPC_URL (e.g. a free
 * Helius URL) if the public endpoint gets rate-limited.
 *
 * Covers: native SOL, SPL + Token-2022 tokens (incl. liquid staking tokens
 * like JitoSOL/mSOL), and native stake accounts. Not covered: positions held
 * inside DeFi protocols' own accounts (e.g. Kamino lending deposits).
 * Spam/unverified tokens without real liquidity are dropped.
 */

const REVALIDATE_SECONDS = 300;
const SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAMS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
];
const STAKE_PROGRAM = "Stake11111111111111111111111111111111111111";

function rpcUrl() {
  return process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(rpcUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    next: { revalidate: REVALIDATE_SECONDS, tags: [MARKET_DATA_TAG] },
  });
  if (!res.ok) throw new Error(`Solana RPC responded ${res.status}`);
  const body = (await res.json()) as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(`Solana RPC error: ${body.error.message ?? "unknown"}`);
  return body.result as T;
}

interface TokenAccounts {
  value: {
    account: {
      data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } };
    };
  }[];
}

type StakeAccounts = { pubkey: string; account: { lamports: number } }[];

interface JupToken {
  id: string;
  symbol?: string;
  name?: string;
  icon?: string;
  usdPrice?: number;
  isVerified?: boolean;
  liquidity?: number;
  audit?: { isSus?: boolean };
  stats24h?: { priceChange?: number };
}

/** Minimum on-chain liquidity for an unverified token to count. */
const MIN_LIQUIDITY_USD = 10_000;

/**
 * Airdropped spam tokens are common on Solana (often impersonating real ones,
 * e.g. a fake "SOLANA"), and their quoted prices are meaningless. Only keep
 * tokens Jupiter verifies, or that have real liquidity and aren't flagged.
 */
function isLegit(t: JupToken | undefined): t is JupToken {
  if (!t || t.audit?.isSus) return false;
  return t.isVerified === true || (t.liquidity ?? 0) >= MIN_LIQUIDITY_USD;
}

async function jupiterTokens(mints: string[]): Promise<Map<string, JupToken>> {
  const out = new Map<string, JupToken>();
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    const res = await fetch(
      `https://lite-api.jup.ag/tokens/v2/search?query=${chunk.join(",")}`,
      { next: { revalidate: REVALIDATE_SECONDS, tags: [MARKET_DATA_TAG] } },
    );
    if (!res.ok) throw new Error(`Jupiter responded ${res.status}`);
    for (const t of (await res.json()) as JupToken[]) out.set(t.id, t);
  }
  return out;
}

/** Native stake accounts where this wallet is the withdraw authority. */
async function stakedLamports(address: string): Promise<number> {
  try {
    const accounts = await rpc<StakeAccounts>("getProgramAccounts", [
      STAKE_PROGRAM,
      { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ memcmp: { offset: 44, bytes: address } }] },
    ]);
    return accounts.reduce((a, s) => a + s.account.lamports, 0);
  } catch {
    // Some RPCs disallow getProgramAccounts; staking is then simply omitted.
    return 0;
  }
}

export async function getSolanaHoldings(wallet: LabeledWallet): Promise<Holding[]> {
  const address = wallet.address;
  const [lamports, staked, ...tokenLists] = await Promise.all([
    rpc<{ value: number }>("getBalance", [address]).then((r) => r.value),
    stakedLamports(address),
    ...TOKEN_PROGRAMS.map((programId) =>
      rpc<TokenAccounts>("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }]),
    ),
  ]);

  const balances = new Map<string, number>();
  for (const list of tokenLists) {
    for (const { account } of list.value) {
      const { mint, tokenAmount } = account.data.parsed.info;
      const amt = tokenAmount.uiAmount ?? 0;
      if (amt > 0) balances.set(mint, (balances.get(mint) ?? 0) + amt);
    }
  }

  const meta = await jupiterTokens([SOL_MINT, ...balances.keys()]);
  const sol = meta.get(SOL_MINT);

  const make = (
    mint: string,
    quantity: number,
    kind: Holding["kind"],
    protocol?: string,
  ): Holding => {
    const m = mint === SOL_MINT ? sol : meta.get(mint);
    const price = m?.usdPrice ?? null;
    const value = price != null ? quantity * price : 0;
    const pct = m?.stats24h?.priceChange ?? null;
    return {
      id: `${wallet.label}:${kind}:${mint}`,
      symbol: mint === SOL_MINT ? "SOL" : (m?.symbol ?? `${mint.slice(0, 4)}…`),
      name: mint === SOL_MINT ? "Solana" : (m?.name ?? "Unknown token"),
      iconUrl: m?.icon,
      chain: "solana",
      walletLabel: wallet.label,
      kind,
      protocol,
      quantity,
      price,
      value,
      change24hAbs: pct == null ? null : value - value / (1 + pct / 100),
      change24hPct: pct,
    };
  };

  const out: Holding[] = [];
  if (lamports > 0) out.push(make(SOL_MINT, lamports / 1e9, "wallet"));
  if (staked > 0) out.push(make(SOL_MINT, staked / 1e9, "staked", "Native staking"));
  for (const [mint, qty] of balances) {
    if (isLegit(meta.get(mint))) out.push(make(mint, qty, "wallet"));
  }
  return out;
}
