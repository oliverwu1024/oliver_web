// Client-safe symbol helpers: which holdings get a chart, and under what ticker.

export const STABLECOINS = new Set([
  "USDC", "USDT", "DAI", "USDE", "SUSDE", "PYUSD", "FDUSD", "USDS", "SUSDS", "GHO",
  "FRAX", "LUSD", "TUSD", "USDB", "USD0", "USDC.E", "USDT0", "CRVUSD", "RLUSD", "EURC",
]);

/** Wrapped, staked and bridged forms charted as their underlying asset. */
export const ALIASES: Record<string, string> = {
  WETH: "ETH", STETH: "ETH", WSTETH: "ETH", RETH: "ETH", CBETH: "ETH", WEETH: "ETH",
  EZETH: "ETH", METH: "ETH", SETH2: "ETH", OETH: "ETH",
  WBTC: "BTC", CBBTC: "BTC", TBTC: "BTC", LBTC: "BTC", SOLVBTC: "BTC",
  WSOL: "SOL", JITOSOL: "SOL", MSOL: "SOL", JUPSOL: "SOL", BSOL: "SOL", INF: "SOL",
  WPOL: "POL", WMATIC: "POL", MATIC: "POL", WAVAX: "AVAX", WBNB: "BNB",
};

export function isStablecoin(symbol: string): boolean {
  return STABLECOINS.has(symbol.toUpperCase());
}

/** The ticker to chart for a held token, or null for stablecoins. */
export function chartSymbol(symbol: string): string | null {
  const s = symbol.toUpperCase();
  if (isStablecoin(s)) return null;
  return ALIASES[s] ?? s;
}
