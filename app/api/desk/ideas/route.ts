import { loadInsights } from "@/lib/analysis/load";
import { buildIdeas } from "@/lib/desk/ideas";
import { respond } from "@/lib/desk/respond";

export const maxDuration = 60;

export const GET = (req: Request) => respond(async () => buildIdeas((await loadInsights({ maxAgeMs: 10 * 60_000 })).radar), req);
