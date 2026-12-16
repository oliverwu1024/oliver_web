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

/** The same stablecoin, bridged to another network. */
export const STABLE_ALIASES: Record<string, string> = { "USDC.E": "USDC", USDT0: "USDT" };

/** Stablecoins that aren't meant to stay at one dollar: these earn interest into their price, or follow the euro. */
export const NOT_A_DOLLAR: Record<string, string> = {
  SUSDE: "It earns interest into its price, so it's meant to rise slowly.",
  SUSDS: "It earns interest into its price, so it's meant to rise slowly.",
  EURC: "It follows the euro, so its dollar price moves with the exchange rate.",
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

/** The coin a held token belongs to, stablecoins included. It names the coin's page and its news. */
export function coinOf(symbol: string): string {
  const s = symbol.toUpperCase();
  return STABLE_ALIASES[s] ?? chartSymbol(s) ?? s;
}
