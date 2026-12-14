import "server-only";
import type { LabeledWallet } from "./config";
import { MARKET_DATA_TAG } from "./redis";
import type { Holding, PositionKind, Range, SeriesPoint } from "./types";

const BASE = "https://api.zerion.io/v1";

/**
 * Zerion's free plan allows ~300 requests/day, so cache responses for 15 min
 * (balances barely move minute to minute) and retry once on rate limiting.
 */
const ZERION_REVALIDATE_SECONDS = 900;
const RETRY_DELAY_MS = 1500;

const CHART_PERIOD: Record<Range, string> = {
  "1d": "day",
  "1w": "week",
  "1m": "month",
  "3m": "3months",
  "1y": "year",
};

function headers(key: string): HeadersInit {
  return {
    accept: "application/json",
    authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
  };
}

async function zerionGet<T>(url: string, key: string): Promise<T> {
  const init = { headers: headers(key), next: { revalidate: ZERION_REVALIDATE_SECONDS, tags: [MARKET_DATA_TAG] } };
  let res = await fetch(url, init);
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    res = await fetch(url, init);
  }
  if (res.status === 429) {
    throw new Error("Zerion rate limit reached (free plan: ~300 requests/day) — try again later");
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
): Promise<Holding[]> {
  let url: string | undefined =
    `${BASE}/wallets/${encodeURIComponent(wallet.address)}/positions/` +
    `?filter[positions]=no_filter&filter[trash]=only_non_trash&currency=usd&sort=value`;

  const out: Holding[] = [];
  for (let page = 0; url && page < 10; page++) {
    const body: PositionsResponse = await zerionGet<PositionsResponse>(url, key);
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
  const body = await zerionGet<ChartResponse>(url, key);
  return (body.data?.attributes?.points ?? []).map(([t, v]) => ({
    t: t * 1000,
    v,
  }));
}
