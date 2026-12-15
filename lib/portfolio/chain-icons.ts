/** Network logos on CoinGecko (allowlisted in the icon proxy), keyed by the chain ids our wallet sources use. */
const PATHS: Record<string, string> = {
  ethereum: "279/small/ethereum.png",
  arbitrum: "33/small/AO_logomark.png",
  optimism: "41/small/optimism.png",
  base: "131/small/base.png",
  polygon: "15/small/polygon_pos.png",
  "binance-smart-chain": "1/small/bnb_smart_chain.png",
  avalanche: "12/small/avalanche.png",
  solana: "5/small/solana.png",
  hyperliquid: "243/small/hyperliquid.png",
  hyperevm: "22208/small/hyperliquid.jpg",
  plasma: "32256/small/plasma.jpg",
  "zksync-era": "121/small/zksync.jpeg",
  zksync: "121/small/zksync.jpeg",
  linea: "135/small/linea.jpeg",
  scroll: "153/small/scroll.jpeg",
  blast: "192/small/blast.jpeg",
  xdai: "11062/small/Aatar_green_white.png",
  gnosis: "11062/small/Aatar_green_white.png",
  mantle: "140/small/mantle.jpeg",
  sonic: "22192/small/128xS_token_Black-BG_2x.png",
  unichain: "22206/small/unichain.png",
  berachain: "176/small/berachain.jpeg",
  monad: "22182/small/monad.png",
  ink: "22194/small/ink.jpg",
  celo: "21/small/celo.jpeg",
  fantom: "17/small/fantom.png",
  world: "22180/small/Worldcoin-logomark-light.png",
};

export function chainIconUrl(chain: string): string | undefined {
  if (chain === "bitcoin") return "https://assets.coingecko.com/coins/images/1/small/bitcoin.png"; // not a CoinGecko "platform"
  return PATHS[chain] && `https://coin-images.coingecko.com/asset_platforms/images/${PATHS[chain]}`;
}
