import type { Holding } from "@/lib/portfolio/types";

/**
 * Debt against collateral, per wallet + chain + protocol. Zerion doesn't expose
 * a health factor, so this loan-to-collateral ratio stands in for it: the
 * higher it gets, the closer a loan is to liquidation.
 */
export interface LoanPosition {
  key: string;
  protocol: string;
  debtUsd: number; // > 0
  collateralUsd: number;
  /** null when no matching collateral was found. */
  ltvPct: number | null;
}

export function loanPositions(holdings: Holding[]): LoanPosition[] {
  const groups = new Map<string, LoanPosition>();
  for (const h of holdings) {
    if (!h.protocol || h.kind === "wallet" || h.kind === "reward") continue;
    const key = `${h.walletLabel}:${h.chain}:${h.protocol}`;
    const g = groups.get(key) ?? { key, protocol: h.protocol, debtUsd: 0, collateralUsd: 0, ltvPct: null };
    if (h.kind === "loan") g.debtUsd += Math.abs(h.value);
    else g.collateralUsd += Math.max(h.value, 0);
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.debtUsd >= 10)
    .map((g) => ({ ...g, ltvPct: g.collateralUsd > 0 ? (g.debtUsd / g.collateralUsd) * 100 : null }));
}
