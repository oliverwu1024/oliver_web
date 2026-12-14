import "server-only";

export interface LabeledWallet {
  label: string;
  address: string;
}

/**
 * Parses "Label:address,Label 2:address2". Addresses come only from server
 * env vars and are never sent to the browser; the UI only ever sees labels.
 */
function parseWallets(raw: string | undefined): LabeledWallet[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry, i) => {
      const idx = entry.lastIndexOf(":");
      if (idx === -1) return { label: `Wallet ${i + 1}`, address: entry };
      return {
        label: entry.slice(0, idx).trim() || `Wallet ${i + 1}`,
        address: entry.slice(idx + 1).trim(),
      };
    })
    .filter((w) => w.address.length > 0);
}

export function getConfig() {
  return {
    zerionKey: process.env.ZERION_API_KEY || undefined,
    coingeckoKey: process.env.COINGECKO_API_KEY || undefined,
    evmWallets: parseWallets(process.env.EVM_WALLETS),
    solanaWallets: parseWallets(process.env.SOLANA_WALLETS),
    btcWallets: parseWallets(process.env.BTC_XPUB),
  };
}

export const REVALIDATE_SECONDS = 300; // upstream data cached for 5 minutes
