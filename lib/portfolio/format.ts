const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const usdCompact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

export const fmtUsd = (v: number) => usd.format(v);
export const fmtUsdCompact = (v: number) => usdCompact.format(v);

export function fmtSignedUsd(v: number) {
  return `${v >= 0 ? "+" : "−"}${usd.format(Math.abs(v))}`;
}

export function fmtPct(v: number, signed = false) {
  const s = `${Math.abs(v).toFixed(2)}%`;
  if (!signed) return `${v < 0 ? "−" : ""}${s}`;
  return `${v >= 0 ? "+" : "−"}${s}`;
}

export function fmtQty(v: number) {
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return v.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function fmtPrice(v: number | null) {
  if (v == null) return "—";
  if (v >= 1) return usd.format(v);
  return `$${v.toPrecision(4)}`;
}

const CHAIN_NAMES: Record<string, string> = {
  ethereum: "Ethereum", arbitrum: "Arbitrum", base: "Base", optimism: "Optimism",
  polygon: "Polygon", "binance-smart-chain": "BNB Chain", avalanche: "Avalanche",
  solana: "Solana", bitcoin: "Bitcoin", zksync: "zkSync", linea: "Linea",
  scroll: "Scroll", blast: "Blast", gnosis: "Gnosis", "xdai": "Gnosis",
};

export function chainName(id: string) {
  return CHAIN_NAMES[id] ?? id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const KIND_LABEL: Record<string, string> = {
  wallet: "Wallet", deposit: "Deposit", staked: "Staked",
  locked: "Locked", reward: "Reward", loan: "Debt",
};
