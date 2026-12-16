"use client";

import type { DeskNews } from "@/lib/desk/types";
import { useData } from "./store";
import { ago, Show } from "./ui";

/** A few stories, on everything owned or on one asset. */
export default function Headlines({ from, title }: { from: string; title: string }) {
  const news = useData<DeskNews[]>(from);
  return (
    <section>
      <h2>{title}</h2>
      <Show from={news} what="news">
        {(items) => items.length === 0 ? <p className="dk-soft">Nothing new in the last few days.</p> : (
          <ul className="dk-news">
            {items.map((n) => (
              <li key={n.url}>
                <a href={n.url} target="_blank" rel="noopener noreferrer nofollow">{n.title}</a>
                <span className="dk-soft">{[n.assets.join(", "), n.source, ago(n.time)].filter(Boolean).join(", ")}</span>
              </li>
            ))}
          </ul>
        )}
      </Show>
    </section>
  );
}
