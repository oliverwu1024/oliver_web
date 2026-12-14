import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { getCash } from "@/lib/portfolio/cash";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { storageEnvNames } from "@/lib/portfolio/cash-store";
import { fmtPct, fmtMoney } from "@/lib/portfolio/format";
import Tile from "../_components/Tile";
import CashManager from "./CashManager";

export const metadata: Metadata = { title: "Cash · Portfolio" };

function Breakdown({ title, rows, total, currency }: { title: string; rows: [string, number][]; total: number; currency: string }) {
  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-5">{title}</h2>
      <ul className="space-y-3">
        {rows.map(([name, v]) => {
          const pct = total > 0 ? (v / total) * 100 : 0;
          return (
            <li key={name}>
              <div className="flex justify-between gap-3 text-sm mb-1">
                <span className="truncate">{name}</span>
                <span className="tabular-nums text-muted">
                  {fmtMoney(v, currency)} <span className="text-foreground font-medium ml-2">{fmtPct(pct)}</span>
                </span>
              </div>
              <div className="h-2 rounded-full bg-surface-2/70 overflow-hidden">
                <div className="h-full rounded-full bg-[var(--series-3)]" style={{ width: `${Math.max(pct, 0.5)}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function group(rows: { key: string; v: number }[]): [string, number][] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.key, (m.get(r.key) ?? 0) + r.v);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

export default async function CashPage() {
  await connection();
  if (!(await isOwner())) notFound();

  const [cash, fx] = await Promise.all([getCash(), getDisplayFx()]);
  const { currency, perUsd } = fx;
  const priced = cash.accounts.filter((a) => a.valueUsd != null && a.valueUsd > 0);
  const byBank = group(priced.map((a) => ({ key: a.bank, v: a.valueUsd! * perUsd })));
  const byType = group(priced.map((a) => ({ key: a.type, v: a.valueUsd! * perUsd })));
  const byCurrency = new Map<string, number>();
  for (const a of cash.accounts) byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + a.amount);
  const lastUpdated = cash.accounts.reduce((m, a) => Math.max(m, a.updatedAt), 0);

  return (
    <>
      {cash.storage === null && (
        <div role="alert" className="px-4 py-3 rounded-xl border border-loss/40 bg-loss/10 text-sm">
          <strong>⚠ Storage not configured.</strong> Connect Upstash Redis to this project&apos;s
          Production environment in Vercel, then redeploy.
          <div className="mt-1 text-muted">
            Storage-related env var names found:{" "}
            <code className="font-mono">{storageEnvNames().join(", ") || "none"}</code>
          </div>
        </div>
      )}
      {cash.storage !== null && cash.error && (
        <div role="alert" className="px-4 py-3 rounded-xl border border-loss/40 bg-loss/10 text-sm">
          <strong>⚠</strong> {cash.error}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Tile label="Total cash" sub={<span className="text-muted">in {currency}</span>}>{fmtMoney(cash.totalUsd * perUsd, currency)}</Tile>
        <Tile label="Accounts">{cash.accounts.length}</Tile>
        <Tile label="By currency">
          <div className="text-base font-semibold space-y-0.5">
            {byCurrency.size === 0 ? "—" : [...byCurrency.entries()].map(([c, v]) => (
              <div key={c}>{v.toLocaleString("en-US", { style: "currency", currency: c, currencyDisplay: "code", maximumFractionDigits: 0 })}</div>
            ))}
          </div>
        </Tile>
        <Tile label="Last updated">
          <span className="text-base">{lastUpdated ? new Date(lastUpdated).toLocaleDateString("en-AU") : "—"}</span>
        </Tile>
      </div>

      {priced.length > 0 && (
        <div className="grid lg:grid-cols-2 gap-6">
          <Breakdown title="By bank" rows={byBank} total={cash.totalUsd * perUsd} currency={currency} />
          <Breakdown title="By account type" rows={byType} total={cash.totalUsd * perUsd} currency={currency} />
        </div>
      )}

      <CashManager accounts={cash.accounts} totalUsd={cash.totalUsd} currency={currency} perUsd={perUsd} />
      <p className="text-xs text-muted">
        Balances are encrypted (AES-256-GCM) before being stored. Amounts are converted with daily
        European Central Bank reference rates (via frankfurter.dev); currencies the ECB doesn&apos;t publish, such
        as TWD, use{" "}
        <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">
          Rates By Exchange Rate API
        </a>
        .
      </p>
    </>
  );
}
