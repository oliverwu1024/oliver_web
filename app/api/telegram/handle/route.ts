import { connection } from "next/server";
import { bearerMatches } from "@/lib/bearer";
import { telegramInRust } from "@/lib/desk/rust-jobs";
import { handleUpdate, ownerText } from "@/lib/telegram/handler";

export const maxDuration = 300;

/**
 * One Telegram update, forwarded by the Railway worker with
 * `Authorization: Bearer $JOBS_SECRET`. Anything else gets a 404. The reply
 * goes to Telegram directly; the response only says whether it was handled.
 */
export async function POST(req: Request) {
  await connection();
  if (!bearerMatches(req.headers.get("authorization"), process.env.JOBS_SECRET?.trim())) {
    return new Response("Not Found", { status: 404 });
  }
  try {
    const update: unknown = await req.json();
    return Response.json((await telegramInRust(update, ownerText(update))) ?? { status: await handleUpdate(update) });
  } catch (e) {
    console.error("[telegram]", e instanceof Error ? e.message : e);
    return Response.json({ status: "error" }, { status: 500 });
  }
}
