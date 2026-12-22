import { disconnectSchwab, finishSignIn } from "@/lib/desk/schwab-sign-in";
import { changeInRust, RUST_CHANGES } from "@/lib/desk/rust-jobs";
import { toForm } from "@/lib/desk/form";
import { respondToPost } from "@/lib/desk/respond";

export const maxDuration = 300; // writing a brief can take minutes

/** The Schwab sign-in, which this site finishes. Buying has its own address and its own checks. */
const HERE: Record<string, (f: FormData) => Promise<unknown>> = {
  "schwab-finish": (f) => finishSignIn({ ok: false }, f),
  "schwab-disconnect": async () => (await disconnectSchwab(), { ok: true, message: "Disconnected." }),
};

/** Everything else the desk can change is done by the Rust server. */
export const POST = (req: Request, { params }: { params: Promise<{ name: string }> }) =>
  respondToPost(req, async () => {
    const { name } = await params;
    const body: unknown = await req.json().catch(() => null);
    if (RUST_CHANGES.includes(name)) return changeInRust(name, body);
    return Object.hasOwn(HERE, name) ? HERE[name](toForm(body)) : null;
  });
