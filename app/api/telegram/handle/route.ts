import { connection } from "next/server";
import { bearerMatches } from "@/lib/bearer";
import { telegramInRust } from "@/lib/desk/rust-jobs";
import { ownerText } from "@/lib/telegram/api";

export const maxDuration = 300;

/**
 * One Telegram update, forwarded by the Railway worker with
 * `Authorization: Bearer $JOBS_SECRET`. Anything else gets a 404. The Rust
 * server answers the owner on Telegram; the response only says whether it did.
 */
export async function POST(req: Request) {
  await connection();
  if (!bearerMatches(req.headers.get("authorization"), process.env.JOBS_SECRET?.trim())) {
    return new Response("Not Found", { status: 404 });
  }
  try {
    const update: unknown = await req.json();
    return Response.json(await telegramInRust(update, ownerText(update)));
  } catch (e) {
    console.error("[telegram]", e instanceof Error ? e.message : e);
    return Response.json({ status: "error" }, { status: 500 });
  }
}
