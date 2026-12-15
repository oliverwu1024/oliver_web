import type { Market } from "./types";

// No server code here: the desk shows these names in the browser.

/** Well-known names to browse on the Markets page. */

export interface Popular {
  symbol: string;
  name: string;
  /** CoinGecko id (coins only). */
  id?: string;
}

const coin = (symbol: string, name: string, id: string): Popular => ({ symbol, name, id });
const stock = (symbol: string, name: string): Popular => ({ symbol, name });

export const POPULAR: Record<Market, { group: string; items: Popular[] }[]> = {
  crypto: [
    {
      group: "Largest coins",
      items: [
        coin("BTC", "Bitcoin", "bitcoin"), coin("ETH", "Ethereum", "ethereum"), coin("SOL", "Solana", "solana"), coin("XRP", "XRP", "ripple"),
        coin("BNB", "BNB", "binancecoin"), coin("DOGE", "Dogecoin", "dogecoin"), coin("ADA", "Cardano", "cardano"), coin("AVAX", "Avalanche", "avalanche-2"),
      ],
    },
    {
      group: "DeFi and networks",
      items: [
        coin("LINK", "Chainlink", "chainlink"), coin("UNI", "Uniswap", "uniswap"), coin("AAVE", "Aave", "aave"), coin("HYPE", "Hyperliquid", "hyperliquid"),
        coin("ARB", "Arbitrum", "arbitrum"), coin("OP", "Optimism", "optimism"), coin("SUI", "Sui", "sui"), coin("AERO", "Aerodrome", "aerodrome-finance"),
      ],
    },
  ],
  stock: [
    {
      group: "Index ETFs",
      items: [
        stock("VOO", "Vanguard S&P 500"), stock("VTI", "Vanguard Total US Market"), stock("QQQ", "Invesco Nasdaq-100"),
        stock("VXUS", "Vanguard Total International"), stock("SCHD", "Schwab US Dividend"), stock("VT", "Vanguard Total World"),
        stock("IWM", "iShares Russell 2000"), stock("GLD", "SPDR Gold"),
      ],
    },
    {
      group: "Large companies",
      items: [
        stock("AAPL", "Apple"), stock("MSFT", "Microsoft"), stock("NVDA", "Nvidia"), stock("GOOGL", "Alphabet"),
        stock("AMZN", "Amazon"), stock("META", "Meta"), stock("TSLA", "Tesla"), stock("BRK.B", "Berkshire Hathaway"),
      ],
    },
    { group: "Crypto-linked", items: [stock("IBIT", "iShares Bitcoin Trust"), stock("ETHA", "iShares Ethereum Trust"), stock("COIN", "Coinbase"), stock("MSTR", "Strategy")] },
  ],
};
