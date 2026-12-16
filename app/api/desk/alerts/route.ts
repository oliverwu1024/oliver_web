import { loadSettings } from "@/lib/alerts/store";
import { respond } from "@/lib/desk/respond";
import type { DeskAlerts } from "@/lib/desk/types";
import { telegramConfigured } from "@/lib/telegram/api";

export const GET = (req: Request) => respond(async () => ({ settings: await loadSettings(), telegram: telegramConfigured() }) satisfies DeskAlerts, req);
