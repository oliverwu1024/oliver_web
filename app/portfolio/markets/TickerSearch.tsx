"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Market } from "@/lib/market/types";

const inputCls =
  "text-sm font-mono px-3 py-1.5 rounded-md bg-surface-2/60 border border-foreground/10 text-foreground";

/** Opens a chart for any ticker. `market` comes from the page (tab or chart being viewed). */
export default function TickerSearch({ market }: { market: Market }) {
  const router = useRouter();
  const [symbol, setSymbol] = useState("");
  const [invalid, setInvalid] = useState(false);

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const s = symbol.trim().toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(s)) {
          setInvalid(true);
          return;
        }
        router.push(`/portfolio/markets/${market}/${encodeURIComponent(s)}`);
      }}
    >
      <input
        aria-label={market === "crypto" ? "Crypto ticker" : "Stock ticker"}
        aria-invalid={invalid}
        placeholder={market === "crypto" ? "Crypto, e.g. ETH" : "Stock or ETF, e.g. VOO"}
        value={symbol}
        onChange={(e) => {
          setSymbol(e.target.value);
          setInvalid(false);
        }}
        className={`${inputCls} w-48 uppercase placeholder:normal-case ${invalid ? "border-loss" : ""}`}
        maxLength={15}
      />
      <button className="text-sm px-3 py-1.5 rounded-md bg-accent text-white hover:opacity-90">Open chart</button>
    </form>
  );
}
