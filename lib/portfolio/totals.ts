import type { Holding } from "./types";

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
