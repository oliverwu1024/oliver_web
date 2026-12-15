"use client";

import { useActionState } from "react";
import { BRIEF_KINDS, BRIEF_META } from "@/lib/ai/briefs-shared";
import type { ActionState } from "@/lib/portfolio/cash-shared";
import { createBrief } from "./actions";

export default function BriefForm() {
  const [state, action, pending] = useActionState<ActionState, FormData>(createBrief, { ok: false });
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <label className="text-sm text-muted" htmlFor="brief-kind">New brief</label>
      <select
        id="brief-kind"
        name="kind"
        className="text-sm px-2 py-1.5 rounded-md bg-surface-2/60 border border-foreground/10 text-foreground"
      >
        {BRIEF_KINDS.map((k) => (
          <option key={k} value={k}>{BRIEF_META[k].label}</option>
        ))}
      </select>
      <button disabled={pending} className="text-sm px-4 py-1.5 rounded-md bg-accent text-white disabled:opacity-50">
        {pending ? "Writing…" : "Write it now"}
      </button>
      <p role="status" className={`text-sm ${state.message && !state.ok ? "text-loss" : "text-muted"}`}>
        {pending ? "Reading the markets. This can take a minute or two." : state.message}
      </p>
    </form>
  );
}
