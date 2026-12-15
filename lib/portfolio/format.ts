const formatters = new Map<string, Intl.NumberFormat>();
function nf(currency: string, compact = false) {
  const key = `${currency}:${compact}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: compact ? 1 : 2,
      ...(compact ? { notation: "compact" as const } : {}),
    });
    formatters.set(key, f);
  }
  return f;
}

/** Money in the display currency, e.g. $1,234.56 / A$1,234.56 / NT$1,234.56. */
export const fmtMoney = (v: number, currency = "USD") => nf(currency).format(v);
export const fmtMoneyCompact = (v: number, currency = "USD") => nf(currency, true).format(v);

export function fmtSignedMoney(v: number, currency = "USD") {
  return `${v >= 0 ? "+" : "−"}${nf(currency).format(Math.abs(v))}`;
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

export function fmtPrice(v: number | null, currency = "USD") {
  if (v == null) return "—";
  if (v >= 1) return nf(currency).format(v);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumSignificantDigits: 4,
  }).format(v);
}

const CHAIN_NAMES: Record<string, string> = {
  ethereum: "Ethereum", arbitrum: "Arbitrum", base: "Base", optimism: "Optimism",
  polygon: "Polygon", "binance-smart-chain": "BNB Chain", avalanche: "Avalanche",
  solana: "Solana", bitcoin: "Bitcoin", zksync: "zkSync", linea: "Linea",
  scroll: "Scroll", blast: "Blast", gnosis: "Gnosis", "xdai": "Gnosis",
  hyperevm: "HyperEVM", "zksync-era": "zkSync",
};

export function chainName(id: string) {
  return CHAIN_NAMES[id] ?? id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const KIND_LABEL: Record<string, string> = {
  wallet: "Wallet", deposit: "Deposit", staked: "Staked",
  locked: "Locked", reward: "Reward", loan: "Debt",
};
