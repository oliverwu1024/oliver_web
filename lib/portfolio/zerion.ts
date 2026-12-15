import "server-only";
import { cachedFor } from "@/lib/market/cache";
import type { LabeledWallet } from "./config";
import type { Holding, PositionKind, Range, SeriesPoint } from "./types";

const BASE = "https://api.zerion.io/v1";

/**
 * Zerion's free plan is limited per second, day and month, so cache responses
 * (balances barely move minute to minute) and retry once on rate limiting.
 * DeFi positions and charts share a quarter of the month's allowance.
 */
const COINS_SECONDS = 900;
const CHART_SECONDS: Record<Range, number> = { "1d": 3600, "1w": 21_600, "1m": 21_600, "3m": 43_200, "1y": 43_200 };
const RETRY_DELAY_MS = 1500;

const CHART_PERIOD: Record<Range, string> = {
  "1d": "day",
  "1w": "week",
  "1m": "month",
  "3m": "3months",
  "1y": "year",
};

function headers(key: string): Record<string, string> {
  return {
    accept: "application/json",
    authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
  };
}

/** What Zerion says is left, for the server log: it tells which limit was hit. */
const left = (res: Response) =>
  ["Second", "Day", "Month"].map((w) => `${w.toLowerCase()} ${res.headers.get(`RateLimit-Org-${w}-Remaining`) ?? "?"}/${res.headers.get(`RateLimit-Org-${w}-Limit`) ?? "?"}`).join(", ");

async function zerionGet<T>(url: string, key: string, seconds: number): Promise<T> {
  const init = cachedFor(seconds, headers(key));
  let res = await fetch(url, init);
  // Asking again only helps against the limit per second.
  const usedUp = ["Day", "Month"].some((w) => res.headers.get(`RateLimit-Org-${w}-Remaining`) === "0");
  if (res.status === 429 && !usedUp) {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    res = await fetch(url, init);
  }
  if (res.status === 429) {
    throw new Error(`Zerion rate limit reached (left: ${left(res)})`);
  }
  if (!res.ok) {
    // Deliberately omit the URL (it contains the wallet address).
    throw new Error(`Zerion responded ${res.status}`);
  }
  return res.json() as Promise<T>;
}

interface ZerionPosition {
  id: string;
  attributes: {
    position_type?: string;
    protocol?: string | null;
    name?: string;
    quantity?: { float?: number };
    value?: number | null;
    price?: number | null;
    changes?: { absolute_1d?: number | null; percent_1d?: number | null } | null;
    fungible_info?: {
      name?: string;
      symbol?: string;
      icon?: { url?: string } | null;
    };
    flags?: { displayable?: boolean };
    application_metadata?: { name?: string } | null;
  };
  relationships?: { chain?: { data?: { id?: string } } };
}

interface PositionsResponse {
  data: ZerionPosition[];
  links?: { next?: string };
}

const KINDS: PositionKind[] = [
  "wallet",
  "deposit",
  "staked",
  "locked",
  "reward",
  "loan",
];

function toKind(t: string | undefined): PositionKind {
  return KINDS.includes(t as PositionKind) ? (t as PositionKind) : "deposit";
}

export async function getZerionHoldings(
  wallet: LabeledWallet,
  key: string,
  /** Coins in the wallet, or what is in DeFi. The second counts against a small monthly allowance: see defi.ts. */
  part: "only_simple" | "only_complex",
): Promise<Holding[]> {
  let url: string | undefined =
    `${BASE}/wallets/${encodeURIComponent(wallet.address)}/positions/` +
    `?filter[positions]=${part}&filter[trash]=only_non_trash&currency=usd&sort=value`;

  const out: Holding[] = [];
  for (let page = 0; url && page < 10; page++) {
    const body: PositionsResponse = await zerionGet<PositionsResponse>(url, key, COINS_SECONDS);
    for (const p of body.data) {
      const a = p.attributes;
      if (a.flags?.displayable === false) continue;
      const kind = toKind(a.position_type);
      const sign = kind === "loan" ? -1 : 1;
      const value = (a.value ?? 0) * sign;
      const abs = a.changes?.absolute_1d;
      out.push({
        id: `${wallet.label}:${p.id}`,
        symbol: a.fungible_info?.symbol ?? "?",
        name: a.fungible_info?.name ?? a.name ?? "Unknown",
        iconUrl: a.fungible_info?.icon?.url ?? undefined,
        chain: p.relationships?.chain?.data?.id ?? "unknown",
        walletLabel: wallet.label,
        kind,
        protocol:
          kind === "wallet"
            ? undefined
            : (a.protocol ?? a.application_metadata?.name ?? undefined),
        quantity: a.quantity?.float ?? 0,
        price: a.price ?? null,
        value,
        change24hAbs: abs == null ? null : abs * sign,
        change24hPct: a.changes?.percent_1d ?? null,
      });
    }
    url = body.links?.next;
  }
  return out;
}

interface ChartResponse {
  data?: { attributes?: { points?: [number, number][] } };
}

export async function getZerionHistory(
  wallet: LabeledWallet,
  key: string,
  range: Range,
): Promise<SeriesPoint[]> {
  const url =
    `${BASE}/wallets/${encodeURIComponent(wallet.address)}/charts/` +
    `${CHART_PERIOD[range]}?currency=usd`;
  const body = await zerionGet<ChartResponse>(url, key, CHART_SECONDS[range]);
  return (body.data?.attributes?.points ?? []).map(([t, v]) => ({
    t: t * 1000,
    v,
  }));
}
