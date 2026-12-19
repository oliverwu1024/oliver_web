import type { DeskBriefs } from "@/lib/desk/types";
import AskClaude from "../AskClaude";
import { useData } from "../store";

/** A page of its own for talking to Claude about the portfolio. */
export default function Chat() {
  const briefs = useData<DeskBriefs>("briefs");
  return (
    <div className="dk-body">
      <main className="dk-main dk-stack">
        <h1 className="dk-say">Ask Claude about your money</h1>
        <ul className="dk-soft">
          <li>It reads everything on this site: your holdings, cash, dip scores, risk, journal and the latest news.</li>
          <li>Ask what to add this week, where your biggest risk is, or what moved a market, and it explains with sources.</li>
          <li>It can only read. It can&apos;t buy, sell or change anything.</li>
        </ul>
        {briefs.data ? <AskClaude enabled={briefs.data.ai} /> : <p className="dk-soft">Loading…</p>}
      </main>
    </div>
  );
}
