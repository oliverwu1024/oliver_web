"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

interface RefreshState {
  ok: boolean;
  message: string;
}

export default function RefreshButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<RefreshState | null>(null);

  return (
    <div className="flex items-center gap-3">
      {state && !pending && (
        <span role="status" className={`text-xs font-mono ${state.ok ? "text-gain" : "text-muted"}`}>
          {state.ok ? "✓ " : ""}
          {state.message}
        </span>
      )}
      <button
        onClick={() =>
          start(async () => {
            try {
              const res = await fetch("/api/portfolio/refresh", { method: "POST" });
              const body = res.ok
                ? ((await res.json()) as RefreshState)
                : { ok: false, message: "Refresh failed" };
              setState(body);
              // Re-render the page we're on with the freshly expired data.
              if (body.ok) router.refresh();
            } catch {
              setState({ ok: false, message: "Refresh failed" });
            }
          })
        }
        disabled={pending}
        className="flex items-center gap-1.5 text-xs font-mono px-3 py-1.5 rounded-md border border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30 transition-colors disabled:opacity-60"
      >
        <span aria-hidden className={pending ? "inline-block animate-spin" : "inline-block"}>
          ↻
        </span>
        {pending ? "Refreshing…" : "Refresh now"}
      </button>
    </div>
  );
}
