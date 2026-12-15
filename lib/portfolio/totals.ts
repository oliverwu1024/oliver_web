import type { Holding, Portfolio } from "./types";

export function cryptoTotals(holdings: Holding[]) {
  const assets = holdings.reduce((a, h) => a + Math.max(h.value, 0), 0);
  const debt = holdings.reduce((a, h) => a + Math.min(h.value, 0), 0);
  const net = assets + debt;
  const deployed = holdings
    .filter((h) => h.kind !== "wallet" && h.value > 0)
    .reduce((a, h) => a + h.value, 0);
  const change24h = holdings.reduce((a, h) => a + (h.change24hAbs ?? 0), 0);
  const prev = net - change24h;
  const change24hPct = prev !== 0 ? (change24h / Math.abs(prev)) * 100 : null;
  return { assets, debt, net, deployed, change24h, change24hPct };
}

/** Says which wallets show an earlier copy, because their source wouldn't answer. */
export function olderCopies(p: Pick<Portfolio, "sources" | "updatedAt">): string[] {
  return p.sources.flatMap((s) => {
    if (!s.from) return [];
    const minutes = Math.max(1, Math.round((p.updatedAt - s.from) / 60_000));
    const ago = minutes < 90 ? `${minutes} min` : minutes < 2880 ? `${Math.round(minutes / 60)} hr` : `${Math.round(minutes / 1440)} days`;
    if (s.part === "defi") return [`${s.label}'s DeFi positions are from ${ago} ago. Coins in the wallet are up to date.`];
    return [`${s.label} isn't answering right now, so it shows what was there ${ago} ago.`];
  });
}
