import { chainName, fmtQty, fmtMoney, KIND_LABEL } from "@/lib/portfolio/format";
import type { Holding } from "@/lib/portfolio/types";
import TokenIcon from "./TokenIcon";

export default function DefiPositions({ holdings, currency }: { holdings: Holding[]; currency: string }) {
  const groups = new Map<string, Holding[]>();
  for (const h of holdings) {
    if (h.kind === "wallet") continue;
    const k = h.protocol ?? "Other protocols";
    groups.set(k, [...(groups.get(k) ?? []), h]);
  }
  const list = [...groups.entries()]
    .map(([name, items]) => ({ name, items, net: items.reduce((a, h) => a + h.value, 0) }))
    .sort((a, b) => b.net - a.net);

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-5">
        DeFi positions <span className="text-foreground/60">({list.length} protocols)</span>
      </h2>
      {list.length === 0 ? (
        <p className="text-sm text-muted">No DeFi positions found.</p>
      ) : (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {list.map((g) => (
            <div key={g.name} className="p-4 rounded-xl bg-surface-2/40 border border-foreground/5">
              <div className="flex items-baseline justify-between gap-2 mb-3">
                <h3 className="font-semibold truncate">{g.name}</h3>
                <span className="text-sm tabular-nums font-medium">{fmtMoney(g.net, currency)}</span>
              </div>
              <ul className="space-y-2">
                {g.items.map((h) => (
                  <li key={h.id} className="flex items-center gap-2.5 text-sm">
                    <TokenIcon src={h.iconUrl} symbol={h.symbol} chain={h.chain} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        {fmtQty(h.quantity)} {h.symbol}
                      </div>
                      <div className="text-xs text-muted truncate">
                        <span className={h.kind === "loan" ? "text-loss" : ""}>{KIND_LABEL[h.kind]}</span>
                        {" · "}
                        {chainName(h.chain)} · {h.walletLabel}
                      </div>
                    </div>
                    <span className={`tabular-nums shrink-0 ${h.value < 0 ? "text-loss" : ""}`}>
                      {fmtMoney(h.value, currency)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
