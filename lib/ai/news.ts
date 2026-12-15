import "server-only";

/** Market headlines from Finnhub's free tier. Optional: without FINNHUB_API_KEY the AI uses web search only. */
export interface Headline {
  headline: string;
  source: string;
  url: string;
  time: string; // ISO
  summary: string;
}

interface FinnhubItem {
  datetime?: number;
  headline?: string;
  source?: string;
  summary?: string;
  url?: string;
}

async function category(cat: "general" | "crypto", key: string): Promise<FinnhubItem[]> {
  const res = await fetch(`https://finnhub.io/api/v1/news?category=${cat}`, {
    headers: { "X-Finnhub-Token": key },
    next: { revalidate: 900 },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Finnhub ${res.status}`);
  const data: unknown = await res.json();
  return Array.isArray(data) ? (data as FinnhubItem[]) : [];
}

export async function getHeadlines(perCategory = 8, maxAgeHours = 36, now = Date.now()): Promise<Headline[]> {
  const key = process.env.FINNHUB_API_KEY?.trim();
  if (!key) return [];
  const cutoff = now / 1000 - maxAgeHours * 3600;
  const results = await Promise.allSettled([category("general", key), category("crypto", key)]);
  return results.flatMap((r) => {
    if (r.status === "rejected") {
      console.warn("[news]", r.reason);
      return [];
    }
    return r.value
      .filter((n) => n.headline && n.url && /^https?:\/\//.test(n.url) && (n.datetime ?? 0) >= cutoff)
      .sort((a, b) => (b.datetime ?? 0) - (a.datetime ?? 0))
      .slice(0, perCategory)
      .map((n) => ({
        headline: n.headline!.slice(0, 200),
        source: (n.source ?? "").slice(0, 60),
        url: n.url!,
        time: new Date((n.datetime ?? 0) * 1000).toISOString(),
        summary: (n.summary ?? "").slice(0, 280),
      }));
  });
}
