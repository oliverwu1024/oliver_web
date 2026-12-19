import type { DeskBriefs } from "@/lib/desk/types";
import AskClaude from "../AskClaude";
import { useData } from "../store";

/** Talking to Claude about the portfolio, and order lists. */
export default function Chat() {
  const briefs = useData<DeskBriefs>("briefs");
  return (
    <div className="dk-chat">
      <main className="dk-chat-main">
        {briefs.data ? <AskClaude enabled={briefs.data.ai} /> : <p className="dk-soft dk-chat-col">Loading…</p>}
      </main>
    </div>
  );
}
