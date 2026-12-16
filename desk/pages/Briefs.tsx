"use client";

import { useState } from "react";
import Markdown from "@/app/portfolio/_components/Markdown";
import { BRIEF_KINDS, BRIEF_META, type Brief, type BriefKind } from "@/lib/ai/briefs-shared";
import type { DeskBriefs, DeskRadar } from "@/lib/desk/types";
import { fmtPrice } from "@/lib/portfolio/format";
import { assetHref, href, refresh, send, useData, useQuery } from "../store";
import { Go, Show, Sources, when } from "../ui";

const meta = (b: { kind: BriefKind; createdAt: string }) => `${BRIEF_META[b.kind].label}, ${when(Date.parse(b.createdAt))}`;

/** Today's buying levels for the assets a brief talks about. */
export function mentioned(text: string, scores: DeskRadar["scores"], count = 5) {
  const has = (word: string) => new RegExp(`(^|[^A-Za-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`).test(text);
  return scores.filter((s) => s.levels.length > 0 && (has(s.symbol) || (s.name.length > 3 && has(s.name)))).slice(0, count);
}

function Levels({ brief }: { brief: Brief }) {
  const radar = useData<DeskRadar>("radar");
  const found = radar.data ? mentioned(`${brief.title} ${brief.body}`, radar.data.scores) : [];
  if (!found.length) return null;
  return (
    <section>
      <h2>Buying levels now</h2>
      {found.map((s) => (
        <div key={`${s.market}:${s.symbol}`} className="dk-level"><span><Go to={assetHref(`${s.market}:${s.symbol}`)}>{s.symbol}</Go></span><span className="dk-gold">{fmtPrice(s.levels[0].priceUsd)}</span><small className="dk-soft">{Math.abs(s.levels[0].awayPct).toFixed(1)}% below the price</small></div>
      ))}
    </section>
  );
}

function Write() {
  const [kind, setKind] = useState<BriefKind>("us-close");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  return (
    <section>
      <h2>Write one now</h2>
      <form className="dk-stack" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setNote("Reading the markets. This can take a minute or two.");
        const r = await send("act/brief", { kind });
        setBusy(false);
        setNote(r.message ?? "");
        if (r.ok) refresh("briefs");
      }}>
        <select aria-label="Kind of brief" value={kind} onChange={(e) => setKind(e.target.value as BriefKind)}>{BRIEF_KINDS.map((k) => <option key={k} value={k}>{BRIEF_META[k].label}</option>)}</select>
        <button className="dk-primary" disabled={busy}>{busy ? "Writing…" : "Write it"}</button>
        <p role="status" className="dk-soft">{note}</p>
      </form>
    </section>
  );
}

function Article({ b }: { b: Brief }) {
  return (
    <article className="dk-read">
      <p className="dk-soft">{meta(b)}</p>
      <h1>{b.title}</h1>
      {b.note && <p className="dk-note">Numbers only: {b.note}.</p>}
      <Markdown text={b.body} />
      <Sources from={b.sources} />
    </article>
  );
}

export default function Briefs() {
  const id = useQuery().get("id");
  const all = useData<DeskBriefs>("briefs");
  const d = all.data;
  const older = !!id && d?.latest?.id !== id;
  const one = useData<Brief>(older ? `briefs?id=${encodeURIComponent(id)}` : null);
  const brief = older ? one.data : d?.latest;
  return (
    <div className="dk-body">
      <aside className="dk-side" aria-label="Saved briefs">
        <h2 className="dk-side-title">Saved briefs</h2>
        {d?.list.map((b) => <Go key={b.id} to={href({ page: "briefs", id: b.id })} current={brief?.id === b.id} className="dk-brief"><b>{b.title}</b><span className="dk-soft">{meta(b)}</span></Go>)}
        {d && <p className="dk-soft dk-small">{d.list.length ? "The newest 90 are kept." : "None yet."}</p>}
      </aside>
      <main className="dk-main">
        <Show from={all} what="your briefs">{(x) => (x.latest ? null : <p className="dk-lead">No briefs yet. The first one arrives on schedule, or you can write one now.</p>)}</Show>
        {older ? <Show from={one} what="this brief">{(b) => <Article b={b} />}</Show> : d?.latest && <Article b={d.latest} />}
      </main>
      <aside className="dk-aside" aria-label="About briefs">
        {brief && <Levels brief={brief} />}
        {d && (
          <>
            <section><h2>Next briefs</h2>{d.next.map((e) => <div key={e.t}><b>{when(e.t)}</b><div className="dk-soft">{e.text}</div></div>)}</section>
            <Write />
            <section>
              <h2>Claude costs</h2>
              {!d.ai && <p className="dk-soft">Claude isn&apos;t connected, so briefs only contain numbers.</p>}
              <p><span className="dk-score dk-plain-ink">${d.spend.usd.toFixed(2)}</span> <span className="dk-soft">of ${d.spend.budget} this month</span></p>
              <div className="dk-meter dk-accent" role="meter" aria-label="Share of this month's budget" aria-valuemin={0} aria-valuemax={d.spend.budget} aria-valuenow={Math.min(d.spend.usd, d.spend.budget)}><div style={{ width: `${d.spend.budget > 0 ? Math.min(100, (d.spend.usd / d.spend.budget) * 100) : 100}%` }} /></div>
              <p className="dk-soft">{d.spend.calls} {d.spend.calls === 1 ? "request" : "requests"}</p>
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
