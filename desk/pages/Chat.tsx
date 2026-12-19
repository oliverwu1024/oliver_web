import type { DeskBriefs, DeskStocks } from "@/lib/desk/types";
import AskClaude from "../AskClaude";
import { ListProgress, useNow } from "../OrderList";
import { useData } from "../store";

const DAY = 86_400_000;

/** A page of its own for talking to Claude about the portfolio, and for order lists. */
export default function Chat() {
  const briefs = useData<DeskBriefs>("briefs");
  const stocks = useData<DeskStocks>("stocks", 20_000);
  const now = useNow(60_000);
  const run = stocks.data?.orderList;
  const recent = run && (run.finishedAt == null || now - run.finishedAt < DAY);
  return (
    <div className="dk-body">
      <main className="dk-main dk-stack">
        <h1 className="dk-say">Ask Claude about your money</h1>
        <ul className="dk-soft">
          <li>It reads everything on this site: your holdings, cash, dip scores, risk, journal and the latest news.</li>
          <li>Ask what to add this week, where your biggest risk is, or what moved a market, and it explains with sources.</li>
          <li>Paste a list of US stocks and ETFs with dollar amounts, and it checks them with Schwab. Nothing is bought until you press Confirm under the list. Then they&apos;re sent one at a time, in market hours, and Telegram tells you how it went.</li>
          <li>Otherwise it can only read. It can&apos;t sell or change anything.</li>
        </ul>
        {recent && <ListProgress run={run} />}
        {briefs.data ? <AskClaude enabled={briefs.data.ai} /> : <p className="dk-soft">Loading…</p>}
      </main>
    </div>
  );
}
