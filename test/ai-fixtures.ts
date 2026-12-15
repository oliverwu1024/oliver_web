import type { InsightsData } from "@/lib/analysis/load";

export const insights: InsightsData = {
  positions: [
    { key: "BTC", valueUsd: 6000, dipScore: 79 },
    { key: "ETH", valueUsd: 3000, dipScore: 40 },
    { key: "CASH", valueUsd: 1000 },
  ],
  radar: [
    {
      key: "BTC", market: "crypto", watched: false, name: "Bitcoin", valueUsd: 6000, held: true, score: 78.6, label: "strong", price: 50000.123,
      components: [], levels: [{ price: 48000, distancePct: -4, sources: ["Support ×2", "Fib 0.618"] }],
      flags: ["downtrend"], rsiDaily: 28.44, rsiWeekly: 33, vsSma200Pct: -30, drawdown1yPct: -53, change7dPct: -12,
    },
  ],
  radarErrors: [],
  risk: {
    volatilityPct: 47.7, maxDrawdownPct: -52, currentDrawdownPct: -50, returnPct: -46, sharpe: -1.1, sortino: -1.3,
    perAsset: [], correlation: { keys: [], matrix: [] }, top1Pct: 60, top3Pct: 100, effectivePositions: 2.2, days: 365,
  },
  targets: { BTC: 50, ETH: 30, CASH: 20 },
  totalUsd: 10000, cashUsd: 1000, debtUsd: 0, loans: [], stables: [], netWorthVsPeakPct: -10, sourcesFailing: [], stocks: null, schwabExpires: null, demo: false,
};

export const usage = { input_tokens: 10_000, output_tokens: 1_000, server_tool_use: { web_search_requests: 2 } }; // $0.08

export const reply = (content: unknown[], stop_reason = "end_turn") => ({ content, stop_reason, usage, container: null });
export const text = (t: string, citations: unknown[] | null = null) => ({ type: "text", text: t, citations });
