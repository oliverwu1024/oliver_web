import "server-only";
import type { Holding, Portfolio, Range, SeriesPoint } from "./types";

/** Clearly-labelled placeholder data, shown until API keys are configured. */

type Seed = Omit<Holding, "id" | "value" | "change24hAbs">;

const SEEDS: Seed[] = [
  { symbol: "ETH", name: "Ethereum", chain: "ethereum", walletLabel: "Rabby 1", kind: "wallet", quantity: 4.2, price: 3650, change24hPct: 2.1 },
  { symbol: "USDC", name: "USD Coin", chain: "base", walletLabel: "Rabby 1", kind: "wallet", quantity: 3200, price: 1, change24hPct: 0 },
  { symbol: "ARB", name: "Arbitrum", chain: "arbitrum", walletLabel: "Rabby 1", kind: "wallet", quantity: 2500, price: 0.82, change24hPct: -3.4 },
  { symbol: "wstETH", name: "Wrapped stETH", chain: "ethereum", walletLabel: "Rabby 2", kind: "deposit", protocol: "Aave V3", quantity: 3.1, price: 4380, change24hPct: 2.0 },
  { symbol: "USDC", name: "USD Coin", chain: "ethereum", walletLabel: "Rabby 2", kind: "loan", protocol: "Aave V3", quantity: 5000, price: 1, change24hPct: 0 },
  { symbol: "ETH", name: "Ethereum", chain: "arbitrum", walletLabel: "Rabby 2", kind: "deposit", protocol: "Uniswap V3", quantity: 1.3, price: 3650, change24hPct: 2.1 },
  { symbol: "USDC", name: "USD Coin", chain: "arbitrum", walletLabel: "Rabby 2", kind: "deposit", protocol: "Uniswap V3", quantity: 4700, price: 1, change24hPct: 0 },
  { symbol: "AERO", name: "Aerodrome", chain: "base", walletLabel: "Rabby 2", kind: "reward", protocol: "Aerodrome", quantity: 410, price: 1.05, change24hPct: 5.6 },
  { symbol: "SOL", name: "Solana", chain: "solana", walletLabel: "Phantom", kind: "wallet", quantity: 38, price: 182, change24hPct: 4.2 },
  { symbol: "JUP", name: "Jupiter", chain: "solana", walletLabel: "Phantom", kind: "wallet", quantity: 1800, price: 0.91, change24hPct: -1.7 },
  { symbol: "JitoSOL", name: "Jito Staked SOL", chain: "solana", walletLabel: "Solflare", kind: "staked", protocol: "Jito", quantity: 25, price: 221, change24hPct: 4.1 },
  { symbol: "USDC", name: "USD Coin", chain: "solana", walletLabel: "Solflare", kind: "deposit", protocol: "Kamino", quantity: 2600, price: 1, change24hPct: 0 },
  { symbol: "BTC", name: "Bitcoin", chain: "bitcoin", walletLabel: "Blue", kind: "wallet", quantity: 0.42, price: 98500, change24hPct: 1.3 },
];

const RANGE_MS: Record<Range, number> = {
  "1d": 864e5, "1w": 7 * 864e5, "1m": 30 * 864e5, "3m": 90 * 864e5, "1y": 365 * 864e5,
};

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

export function getDemoPortfolio(range: Range): Portfolio {
  const holdings: Holding[] = SEEDS.map((s, i) => {
    const sign = s.kind === "loan" ? -1 : 1;
    const value = s.quantity * (s.price ?? 0) * sign;
    const pct = s.change24hPct ?? 0;
    return {
      ...s,
      id: `demo-${i}`,
      value,
      change24hAbs: value - value / (1 + pct / 100),
    };
  });

  const total = holdings.reduce((a, h) => a + h.value, 0);
  const now = Date.now();
  const n = 120;
  const span = RANGE_MS[range];
  const rand = rng(range.length * 7919 + 17);
  const raw: number[] = [];
  let v = 1;
  for (let i = 0; i < n; i++) {
    v *= 1 + (rand() - 0.47) * (span > 864e5 * 30 ? 0.03 : 0.008);
    raw.push(v);
  }
  const scale = total / raw[n - 1];
  const history: SeriesPoint[] = raw.map((r, i) => ({
    t: now - span + (span * i) / (n - 1),
    v: r * scale,
  }));

  return {
    holdings,
    history,
    range,
    sources: [{ label: "Demo data", ok: true, message: "Placeholder values — add API keys to see real holdings" }],
    demo: true,
    updatedAt: now,
  };
}
