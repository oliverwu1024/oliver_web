"use client";

import { useState } from "react";
import type { DeskNewsPage, DeskStory } from "@/lib/desk/types";
import { fairShare } from "@/lib/news/rss";
import { useData } from "../store";
import { ago, Choice, Show } from "../ui";

const TOPICS = [["mine", "What you own"], ["markets", "Markets"], ["crypto", "Crypto"]] as const;
type Topic = (typeof TOPICS)[number][0];

export function pickStories(d: DeskNewsPage, topic: Topic, only: string | null) {
  if (topic !== "mine") return d.stories.filter((s) => s.topic === topic).slice(0, 60);
  const mine = d.stories.filter((s) => s.assets.length > 0);
  // In turns, so one busy coin can't push everything else off the page.
  return only ? mine.filter((s) => s.assets.includes(only)).slice(0, 50) : fairShare(mine, 60);
}

/** Three to read first, about different assets where possible, then the rest, newest first. */
export function splitStories(stories: DeskStory[]) {
  const told = stories.filter((s) => s.summary);
  const leads: DeskStory[] = [];
  for (const s of told) if (leads.length < 3 && !leads.some((l) => l.assets.some((a) => s.assets.includes(a)))) leads.push(s);
  for (const s of told) if (leads.length < 3 && !leads.includes(s)) leads.push(s);
  return { leads, rest: stories.filter((s) => !leads.includes(s)).sort((a, b) => b.time - a.time) };
}

const FIRST = 15;

function Title({ s }: { s: DeskStory }) {
  return <a href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.title}</a>;
}

function Stories({ stories }: { stories: DeskStory[] }) {
  const [all, setAll] = useState(false);
  const { leads, rest } = splitStories(stories);
  if (stories.length === 0) return <p>Nothing recent.</p>;
  return (
    <>
      {leads.length > 0 && (
        <ul className="dk-leads">
          {leads.map((s) => <li key={s.url}><h2><Title s={s} /></h2><p>{s.summary}</p><span className="dk-soft dk-small">{[s.assets.join(", "), s.source, ago(s.time)].filter(Boolean).join(", ")}</span></li>)}
        </ul>
      )}
      {rest.length > 0 && (
        <ul className="dk-headlines">
          {(all ? rest : rest.slice(0, FIRST)).map((s) => <li key={s.url}><Title s={s} /><span className="dk-soft">{s.assets.slice(0, 2).join(", ")}</span><span className="dk-soft">{s.source}</span><span className="dk-soft">{ago(s.time)}</span></li>)}
        </ul>
      )}
      {rest.length > FIRST && <button type="button" className="dk-link dk-left" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${rest.length - FIRST} more`}</button>}
    </>
  );
}

export default function News() {
  const news = useData<DeskNewsPage>("news?all=1");
  const [topic, setTopic] = useState<Topic>("mine");
  const [only, setOnly] = useState<string | null>(null);
  return (
    <div className="dk-body dk-one">
      <main className="dk-main">
        <Choice label="Topic" value={topic} options={TOPICS} onPick={(t) => { setTopic(t); setOnly(null); }} />
        <Show from={news} what="the news">
          {(d) => {
            return (
              <>
                {topic === "mine" && d.assets.length > 1 && (
                  <Choice label="Asset" value={only ?? ""} options={[["", "All"], ...d.assets.map((a) => [a, a] as const)]} onPick={(a) => setOnly(a || null)} />
                )}
                <Stories key={`${topic} ${only}`} stories={pickStories(d, topic, only)} />
                <p className="dk-soft dk-small">From the last 3 days, refreshed every 15 minutes.</p>
              </>
            );
          }}
        </Show>
      </main>
    </div>
  );
}
