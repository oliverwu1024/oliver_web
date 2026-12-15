"use client";

import { useState, useTransition } from "react";
import Markdown from "../_components/Markdown";
import { askClaude, type AskResult } from "./actions";

type Turn = { role: "user" | "assistant"; text: string; sources?: { title: string; url: string }[] };

const EXAMPLES = ["Is now a good time to add to ETH?", "What is my biggest risk right now?", "What moved crypto this week?"];

export default function AskBox({ enabled }: { enabled: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const send = (q: string) => {
    const text = q.trim();
    if (!text || pending) return;
    const next: Turn[] = [...turns, { role: "user", text }];
    setTurns(next);
    setQuestion("");
    setError(null);
    start(async () => {
      let r: AskResult;
      try {
        r = await askClaude(next.map(({ role, text }) => ({ role, text })));
      } catch {
        r = { ok: false, message: "The request failed or timed out. Try again." };
      }
      if (r.ok) setTurns([...next, { role: "assistant", text: r.text, sources: r.sources }]);
      else {
        // Put the question back so it can be retried.
        setTurns(turns);
        setQuestion(text);
        setError(r.message);
      }
    });
  };

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Ask Claude</h2>
        {turns.length > 0 && !pending && (
          <button type="button" onClick={() => setTurns([])} className="text-xs text-muted hover:text-foreground">
            Start over
          </button>
        )}
      </div>
      {!enabled && (
        <p className="mt-2 text-sm text-muted">
          Add <code className="font-mono">ANTHROPIC_API_KEY</code> to turn this on.
        </p>
      )}

      <div className="mt-4 space-y-4" aria-live="polite">
        {turns.map((t, i) =>
          t.role === "user" ? (
            <p key={i} className="text-sm font-semibold whitespace-pre-wrap">{t.text}</p>
          ) : (
            <div key={i} className="pl-4 border-l-2 border-accent/40">
              <Markdown text={t.text} />
              {!!t.sources?.length && (
                <p className="mt-2 text-xs text-muted">
                  Sources:{" "}
                  {t.sources.map((s, j) => (
                    <span key={s.url}>
                      {j > 0 && " · "}
                      <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="underline hover:text-foreground">
                        {s.title}
                      </a>
                    </span>
                  ))}
                </p>
              )}
            </div>
          ),
        )}
        {pending && <p className="text-sm text-muted">Thinking…</p>}
        {error && <p className="text-sm text-loss">{error}</p>}
      </div>

      {enabled && turns.length === 0 && !pending && (
        <div className="flex flex-wrap gap-2">
          {EXAMPLES.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => send(e)}
              className="text-xs px-3 py-1.5 rounded-full border border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30"
            >
              {e}
            </button>
          ))}
        </div>
      )}

      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(question);
        }}
      >
        <input
          aria-label="Your question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={2000}
          disabled={!enabled || pending}
          placeholder="Ask about your portfolio or the market"
          className="flex-1 min-w-0 text-sm px-3 py-2 rounded-md bg-surface-2/60 border border-foreground/10 text-foreground disabled:opacity-50"
        />
        <button
          disabled={!enabled || pending || !question.trim()}
          className="text-sm px-4 py-2 rounded-md bg-accent text-white disabled:opacity-50"
        >
          Ask
        </button>
      </form>
    </section>
  );
}
