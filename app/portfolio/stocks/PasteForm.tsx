"use client";

import { useActionState } from "react";
import { finishSignIn } from "./actions";

/** Finishes sign-in when the registered callback is 127.0.0.1, where no page of ours can receive it. */
export default function PasteForm() {
  const [state, action, pending] = useActionState(finishSignIn, { ok: true });
  return (
    <form action={action} className="mt-4 space-y-2">
      <label htmlFor="schwab-url" className="block text-sm text-muted">
        After logging in, your browser shows a page that won&apos;t load. Copy its whole address and paste it here straight away.
      </label>
      <div className="flex gap-2">
        <input
          id="schwab-url"
          name="url"
          required
          autoComplete="off"
          placeholder="https://127.0.0.1/?code=…"
          className="flex-1 min-w-0 px-3 py-2 text-sm rounded-lg bg-surface-2/60 border border-foreground/10"
        />
        <button disabled={pending} className="px-4 py-2 text-sm rounded-lg bg-accent text-white disabled:opacity-50">
          {pending ? "Connecting…" : "Finish"}
        </button>
      </div>
      {state.message && <p role="status" className={`text-sm ${state.ok ? "text-gain" : "text-loss"}`}>{state.message}</p>}
    </form>
  );
}
