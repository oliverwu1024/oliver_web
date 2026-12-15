import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { loadBriefs } from "@/lib/ai/briefs";
import { BRIEF_META, type Brief } from "@/lib/ai/briefs-shared";
import { aiConfigured } from "@/lib/ai/client";
import { spendStatus } from "@/lib/ai/usage-store";
import { isOwner } from "@/lib/portfolio/access";
import Markdown from "../_components/Markdown";
import Tile from "../_components/Tile";
import BriefForm from "./BriefForm";

export const metadata: Metadata = { title: "Briefs · Portfolio" };
export const maxDuration = 300; // writing a brief with web search can take minutes

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", dateStyle: "medium", timeStyle: "short" });

function BriefBody({ b }: { b: Brief }) {
  return (
    <div className="mt-4">
      {b.note && <p className="mb-3 text-sm text-muted">Numbers only: {b.note}.</p>}
      <Markdown text={b.body} />
      {b.sources.length > 0 && (
        <div className="mt-4 pt-3 border-t border-foreground/5 text-xs text-muted">
          Sources:{" "}
          {b.sources.map((s, i) => (
            <span key={s.url}>
              {i > 0 && " · "}
              <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="hover:text-foreground underline">
                {s.title}
              </a>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default async function BriefsPage() {
  await connection();
  if (!(await isOwner())) notFound();

  const [briefs, spend] = await Promise.all([
    loadBriefs().catch((e) => {
      console.error("[briefs]", e);
      return null;
    }),
    spendStatus(),
  ]);
  const [latest, ...older] = briefs ?? [];

  return (
    <>
      {!aiConfigured() && (
        <p className="p-3 rounded-xl border border-foreground/10 bg-surface text-sm">
          Claude isn&apos;t connected yet (<code className="font-mono">ANTHROPIC_API_KEY</code> is missing), so briefs contain numbers only.
        </p>
      )}
      {briefs === null && (
        <p className="p-3 rounded-xl border border-loss/30 bg-loss/10 text-sm">Saved briefs could not be loaded.</p>
      )}

      <div className="grid sm:grid-cols-2 gap-4">
        <Tile label="AI spend this month" sub={<span className="text-muted">{spend.calls} Claude {spend.calls === 1 ? "call" : "calls"} · cap ${spend.budget}</span>}>
          <span className={spend.over ? "text-loss" : ""}>${spend.usd.toFixed(2)}</span>
          <span
            role="meter"
            aria-label="Share of the monthly AI budget used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={spend.budget > 0 ? Math.min(100, Math.round((spend.usd / spend.budget) * 100)) : 100}
            className="block h-1.5 mt-3 rounded-full bg-foreground/10 overflow-hidden"
          >
            <span
              className={`block h-full ${spend.over ? "bg-loss" : "bg-accent"}`}
              style={{ width: `${spend.budget > 0 ? Math.min(100, (spend.usd / spend.budget) * 100) : 100}%` }}
            />
          </span>
        </Tile>
        <Tile label="Saved briefs" sub={<span className="text-muted">The newest 90 are kept</span>}>
          {briefs?.length ?? "—"}
        </Tile>
      </div>

      <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
        <BriefForm />
      </section>

      {latest ? (
        <article className="p-6 rounded-2xl bg-surface border border-foreground/5">
          <p className="text-xs font-mono text-muted">{BRIEF_META[latest.kind].label} · {when(latest.createdAt)}</p>
          <h2 className="text-xl font-bold mt-1">{latest.title}</h2>
          <BriefBody b={latest} />
        </article>
      ) : (
        briefs && <p className="text-sm text-muted">No briefs yet. Write the first one above.</p>
      )}

      {older.length > 0 && (
        <section className="rounded-2xl bg-surface border border-foreground/5 divide-y divide-foreground/5">
          {older.map((b) => (
            <details key={b.id} className="px-6 py-4">
              <summary className="cursor-pointer text-sm">
                <span className="font-semibold">{b.title}</span>{" "}
                <span className="text-muted">{BRIEF_META[b.kind].label} · {when(b.createdAt)}</span>
              </summary>
              <BriefBody b={b} />
            </details>
          ))}
        </section>
      )}
    </>
  );
}
