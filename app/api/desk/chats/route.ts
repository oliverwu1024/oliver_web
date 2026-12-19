import { respond } from "@/lib/desk/respond";
import type { DeskChats } from "@/lib/desk/types";

export const maxDuration = 60;

/** Saved AI chats live on the Rust server, which answers here. Without it there are none. */
export const GET = (req: Request) => respond(async () => ({ chats: [], keepHours: 12 }) satisfies DeskChats, req);
