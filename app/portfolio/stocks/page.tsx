import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";

export const metadata: Metadata = { title: "Stocks · Portfolio" };

const PLANNED = [
  { title: "Positions", body: "Every holding with quantity, cost basis, market value and unrealised P/L." },
  { title: "Daily change", body: "Today's move in $ and %, per position and across the account." },
  { title: "Allocation", body: "Breakdown by ticker, sector and asset type (stocks, ETFs, cash)." },
  { title: "Value over time", body: "Account value history alongside the crypto chart." },
];

export default async function StocksPage() {
  await connection();
  if (!(await isOwner())) notFound();

  return (
    <>
      <section className="p-8 rounded-2xl bg-surface border border-dashed border-foreground/15">
        <span className="text-xs font-mono px-3 py-1 rounded-full bg-accent/10 text-accent border border-accent/20">
          Coming soon
        </span>
        <h2 className="text-2xl font-bold mt-4">Schwab brokerage</h2>
        <p className="text-muted mt-2 max-w-2xl">
          Stock holdings will appear here once Schwab developer API access is approved. The connection
          will be read-only and its tokens stored server-side only, the same way the crypto page works.
        </p>
      </section>

      <div className="grid sm:grid-cols-2 gap-4">
        {PLANNED.map((p) => (
          <div key={p.title} className="p-5 rounded-2xl bg-surface border border-foreground/5 opacity-70">
            <h3 className="font-semibold">{p.title}</h3>
            <p className="text-sm text-muted mt-1">{p.body}</p>
          </div>
        ))}
      </div>
    </>
  );
}
