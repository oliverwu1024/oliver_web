"use client";

import { useState } from "react";
import type { DeskNewsPage } from "@/lib/desk/types";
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
            const stories = pickStories(d, topic, only);
            return (
              <>
                {topic === "mine" && d.assets.length > 1 && (
                  <Choice label="Asset" value={only ?? ""} options={[["", "All"], ...d.assets.map((a) => [a, a] as const)]} onPick={(a) => setOnly(a || null)} />
                )}
                <p className="dk-soft">From the last 3 days, refreshed every 15 minutes.</p>
                {stories.length === 0 ? <p>Nothing recent.</p> : (
                  <ul className="dk-news dk-wide-news">
                    {stories.map((s) => (
                      <li key={s.url}>
                        <a href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.title}</a>
                        {s.summary && <p>{s.summary}</p>}
                        <span className="dk-soft">{[s.assets.join(", "), s.source, ago(s.time)].filter(Boolean).join(", ")}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            );
          }}
        </Show>
      </main>
    </div>
  );
}
