import { wouldAlert } from "@/lib/alerts/run";
import { respond } from "@/lib/desk/respond";

export const maxDuration = 60;

/** The alerts that are true right now, sent before or not. Only for comparing with the Rust server: nothing is sent. */
export const GET = () => respond(async () => ({ alerts: await wouldAlert() }));
