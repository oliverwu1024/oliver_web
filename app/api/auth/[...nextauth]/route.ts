import { NextResponse, type NextRequest } from "next/server";
import { handlers } from "@/auth";
import { rustOnly } from "@/lib/desk/rust-server";
import { signInWithRust } from "@/lib/desk/session";

const gone = () => new NextResponse("Not Found", { status: 404 });

export const GET = async (req: NextRequest) => (await signInWithRust(req)) ?? (rustOnly() ? gone() : handlers.GET(req));
export const POST = async (req: NextRequest) => (rustOnly() ? gone() : handlers.POST(req));
