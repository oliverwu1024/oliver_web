import { loadBriefs } from "@/lib/ai/briefs";
import { aiConfigured } from "@/lib/ai/client";
import { spendStatus } from "@/lib/ai/usage-store";
import { nextBriefs } from "@/lib/desk/coming";
import { respond } from "@/lib/desk/respond";
import type { DeskBriefs } from "@/lib/desk/types";

/** The saved briefs and the newest one in full, or any single brief with ?id=. */
export const GET = (req: Request) =>
  respond(async () => {
    const id = new URL(req.url).searchParams.get("id");
    const briefs = await loadBriefs();
    if (id) {
      const found = briefs.find((b) => b.id === id);
      if (!found) throw new Error("That brief is no longer saved");
      return found;
    }
    const { usd, budget, calls } = await spendStatus();
    return {
      list: briefs.map(({ id, kind, createdAt, title }) => ({ id, kind, createdAt, title })),
      latest: briefs[0] ?? null,
      spend: { usd, budget, calls },
      next: nextBriefs(Date.now()),
      ai: aiConfigured(),
    } satisfies DeskBriefs;
  }, req);
