import type { NextRequest } from "next/server";
import { handlers } from "@/auth";
import { signInWithRust } from "@/lib/desk/session";

export const GET = async (req: NextRequest) => (await signInWithRust(req)) ?? handlers.GET(req);
export const POST = handlers.POST;
