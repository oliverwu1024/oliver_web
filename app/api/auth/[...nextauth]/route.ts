import { NextResponse, type NextRequest } from "next/server";
import { signInWithRust } from "@/lib/desk/session";

/**
 * /api/auth/signin and GitHub's way back to /api/auth/callback/github, where the
 * GitHub app points. The Rust server signs the owner in. Anything else is a 404.
 */
export const GET = async (req: NextRequest) => (await signInWithRust(req)) ?? new NextResponse("Not Found", { status: 404 });
