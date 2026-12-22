/** Brief kinds, their labels and the shape of a brief. Rust writes them. */
/** Client-safe brief types, prompt pieces and parsing. */

export const BRIEF_KINDS = ["us-close", "asia", "us-pre", "weekend", "preview", "weekly", "monthly"] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];
export const isBriefKind = (v: unknown): v is BriefKind => BRIEF_KINDS.includes(v as BriefKind);

export interface BriefMeta {
  label: string;
  task: "brief-daily" | "brief-weekly" | "brief-monthly";
  webSearches: number;
  /** What this brief is for, in the prompt. */
  focus: string;
}

export const BRIEF_META: Record<BriefKind, BriefMeta> = {
  "us-close": {
    label: "US close",
    task: "brief-daily",
    webSearches: 15,
    focus:
      "Written just after the US stock market closes (morning in Melbourne). Cover: how US stock markets closed and why, the biggest company and sector moves, what it means for this portfolio, any change in buy zones, and what to watch in Asia today.",
  },
  asia: {
    label: "Asia session",
    task: "brief-daily",
    webSearches: 15,
    focus:
      "Written during the Asian session. Cover: Nikkei, KOSPI, TAIEX, Hang Seng and ASX moves and what drives them, US futures, crypto moves, and whether any held or targeted asset is in or near a buy zone now.",
  },
  "us-pre": {
    label: "US pre-market",
    task: "brief-daily",
    webSearches: 15,
    focus:
      "Written an hour before the US market opens. Cover: US futures, today's economic calendar, notable earnings and pre-market stock moves, crypto, and which assets are worth considering at the open, with price levels.",
  },
  weekend: {
    label: "Weekend crypto",
    task: "brief-daily",
    webSearches: 4,
    focus: "Stock markets are closed. A short crypto-only brief: key moves, notable news, and buy-zone status.",
  },
  preview: {
    label: "Week ahead",
    task: "brief-weekly",
    webSearches: 6,
    focus:
      "Written on Monday morning in Melbourne, before markets open. Look forward, not back. Cover: what matters this week day by day (central bank decisions, inflation, jobs and other major data, notable earnings, especially for watched stocks, and crypto events such as upgrades, token unlocks or court dates) with dates and Melbourne times where a source gives them; what could move the held and watched assets and in which direction; the price levels to watch; and a simple plan: what would make this a good week to add, and what would make waiting better. Check dates against a source and leave out anything you can't confirm.",
  },
  weekly: {
    label: "Weekly review",
    task: "brief-weekly",
    webSearches: 5,
    focus:
      "A review of the past week: portfolio performance against target allocation, the week's most important market events, the top 2–3 buy candidates for the coming week with levels and reasoning. Mention only the one or two biggest dates ahead; a separate week-ahead brief follows on Monday. If buys were logged in the journal this week, review them honestly against their stated reason.",
  },
  monthly: {
    label: "Monthly report",
    task: "brief-monthly",
    webSearches: 5,
    focus:
      "A deeper monthly report: performance and risk over the month, allocation vs target and whether the targets still make sense, the state of each major holding's thesis (use the reasons in the buy journal where there are any: what held up, what didn't, and what the pattern says about the investor's timing), the macro backdrop, and a plan for the next month's buys.",
  },
};

export interface Brief {
  id: string;
  kind: BriefKind;
  createdAt: string; // ISO
  title: string;
  /** Short plain-text version for Telegram (Phase 4). */
  telegram: string;
  /** Full markdown for the site. */
  body: string;
  sources: { title: string; url: string }[];
  costUsd: number;
  mode: "ai" | "template";
  /** Why the numbers-only template was used. */
  note?: string;
  /** Set on briefs written by the schedule, and whether Telegram got them. */
  scheduled?: boolean;
  delivered?: boolean;
}
