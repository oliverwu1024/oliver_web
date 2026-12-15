"use client";

import { useMemo, useState } from "react";
import {
  chainName,
  fmtPct,
  fmtPrice,
  fmtQty,
  fmtMoney,
  KIND_LABEL,
} from "@/lib/portfolio/format";
import type { Holding } from "@/lib/portfolio/types";
import Delta from "./Delta";
import TokenIcon from "./TokenIcon";

type SortKey = "value" | "change" | "symbol";

const selectCls =
  "text-xs font-mono px-2 py-1.5 rounded-md bg-surface-2/60 border border-foreground/10 text-foreground";

export default function HoldingsTable({ holdings, currency }: { holdings: Holding[]; currency: string }) {
  const [wallet, setWallet] = useState("all");
  const [chain, setChain] = useState("all");
  const [hideDust, setHideDust] = useState(true);
  const [sort, setSort] = useState<SortKey>("value");

  const wallets = useMemo(() => [...new Set(holdings.map((h) => h.walletLabel))], [holdings]);
  const chains = useMemo(() => [...new Set(holdings.map((h) => h.chain))], [holdings]);
  const gross = useMemo(
    () => holdings.reduce((a, h) => a + Math.max(h.value, 0), 0),
    [holdings],
  );

  const rows = useMemo(() => {
    const filtered = holdings.filter(
      (h) =>
        (wallet === "all" || h.walletLabel === wallet) &&
        (chain === "all" || h.chain === chain) &&
        (!hideDust || Math.abs(h.value) >= 1),
    );
    return filtered.sort((a, b) => {
      if (sort === "symbol") return a.symbol.localeCompare(b.symbol);
      if (sort === "change") return (b.change24hPct ?? -Infinity) - (a.change24hPct ?? -Infinity);
      return Math.abs(b.value) - Math.abs(a.value);
    });
  }, [holdings, wallet, chain, hideDust, sort]);

  const th = (label: string, key?: SortKey, align = "text-right") => (
    <th scope="col" className={`px-3 py-2 font-medium ${align}`}>
      {key ? (
        <button
          onClick={() => setSort(key)}
          className={`hover:text-foreground ${sort === key ? "text-foreground" : ""}`}
        >
          {label}
          {sort === key && " ↓"}
        </button>
      ) : (
        label
      )}
    </th>
  );

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider">
          Holdings <span className="text-foreground/60">({rows.length})</span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Wallet" value={wallet} onChange={(e) => setWallet(e.target.value)} className={selectCls}>
            <option value="all">All wallets</option>
            {wallets.map((w) => <option key={w} value={w}>{w}</option>)}
          </select>
          <select aria-label="Chain" value={chain} onChange={(e) => setChain(e.target.value)} className={selectCls}>
            <option value="all">All chains</option>
            {chains.map((c) => <option key={c} value={c}>{chainName(c)}</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-xs font-mono text-muted cursor-pointer">
            <input type="checkbox" checked={hideDust} onChange={(e) => setHideDust(e.target.checked)} />
            Hide &lt;$1
          </label>
        </div>
      </div>

      <div className="overflow-x-auto -mx-6 px-6">
        <table className="w-full text-sm min-w-[760px]">
          <thead className="text-xs text-muted border-b border-foreground/10">
            <tr>
              {th("Asset", "symbol", "text-left")}
              {th("Wallet", undefined, "text-left")}
              {th("Type", undefined, "text-left")}
              {th("Quantity")}
              {th("Price")}
              {th("Value", "value")}
              {th("24h", "change")}
              {th("% of total")}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((h) => (
              <tr key={h.id} className="border-b border-foreground/5 hover:bg-surface-2/40">
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <TokenIcon src={h.iconUrl} symbol={h.symbol} chain={h.chain} />
                    <div className="min-w-0">
                      <div className="font-medium">{h.symbol}</div>
                      <div className="text-xs text-muted truncate max-w-[160px]">
                        {h.name} · {chainName(h.chain)}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2.5 text-muted">{h.walletLabel}</td>
                <td className="px-3 py-2.5">
                  <span className={h.kind === "loan" ? "text-loss" : ""}>{KIND_LABEL[h.kind]}</span>
                  {h.protocol && <span className="text-xs text-muted block">{h.protocol}</span>}
                </td>
                <td className="px-3 py-2.5 text-right">{fmtQty(h.quantity)}</td>
                <td className="px-3 py-2.5 text-right text-muted">{fmtPrice(h.price, currency)}</td>
                <td className={`px-3 py-2.5 text-right font-medium ${h.value < 0 ? "text-loss" : ""}`}>
                  {fmtMoney(h.value, currency)}
                </td>
                <td className="px-3 py-2.5 text-right"><Delta pct={h.change24hPct} /></td>
                <td className="px-3 py-2.5 text-right text-muted">
                  {h.value > 0 && gross > 0 ? fmtPct((h.value / gross) * 100) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-8 text-center text-sm text-muted">Nothing matches these filters.</p>}
      </div>
    </section>
  );
}
