"use client";

import { useState } from "react";
import type { AskResult } from "@/app/portfolio/insights/actions";
import Markdown from "@/app/portfolio/_components/Markdown";
import type { DeskListDraft } from "@/lib/desk/types";
import { ListDraft } from "./OrderList";
import { send } from "./store";
import { Sources } from "./ui";

type Turn = { role: "user" | "assistant"; text: string; sources?: { title: string; url: string }[]; list?: DeskListDraft };
const EXAMPLES = ["What should I add this week?", "What is my biggest risk right now?", "What moved crypto this week?"];

/** Questions about the portfolio. Claude can read it, and check an order list that only the owner's Confirm sends. */
export default function AskClaude({ enabled }: { enabled: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  const newest = turns.findLastIndex((t) => t.list);
  const ask = async (q: string) => {
    const text = q.trim();
    if (!text || busy) return;
    const next: Turn[] = [...turns, { role: "user", text }];
    setTurns(next);
    setQuestion("");
    setProblem("");
    setBusy(true);
    const r = (await send("act/ask", { turns: next.map(({ role, text }) => ({ role, text })) })) as AskResult & { list?: DeskListDraft | null };
    setBusy(false);
    if (r.ok) return setTurns([...next, { role: "assistant", text: r.text, sources: r.sources, list: r.list ?? undefined }]);
    // Put the question back, so it can be tried again.
    setTurns(turns);
    setQuestion(text);
    setProblem(r.message);
  };

  return (
    <section>
      <h2>Ask Claude</h2>
      {!enabled && <p className="dk-soft">Claude isn&apos;t connected yet.</p>}
      <div aria-live="polite" className="dk-talk">
        {turns.map((t, i) => t.role === "user" ? <p key={i}><b>{t.text}</b></p> : <div key={i}><Markdown text={t.text} /><Sources from={t.sources} />{t.list && <ListDraft list={t.list} latest={newest === i} />}</div>)}
        {busy && <p className="dk-soft">Thinking. This can take a minute.</p>}
        {problem && <p className="dk-warn">{problem}</p>}
      </div>
      {enabled && turns.length === 0 && EXAMPLES.map((e) => <button key={e} type="button" className="dk-option dk-left" onClick={() => void ask(e)}>{e}</button>)}
      <form className="dk-row" onSubmit={(e) => { e.preventDefault(); void ask(question); }}>
        <textarea aria-label="Your question" placeholder="Ask anything, or paste a list of buys" rows={Math.min(10, Math.max(1, question.split("\n").length))} maxLength={2000} value={question} disabled={!enabled || busy}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(question); } }} />
        <button className="dk-primary" disabled={!enabled || busy || !question.trim()}>Ask</button>
      </form>
      {turns.length > 0 && !busy && <button type="button" className="dk-link dk-left" onClick={() => setTurns([])}>Start over</button>}
    </section>
  );
}
