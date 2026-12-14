"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { CURRENCIES } from "@/lib/portfolio/cash-shared";

const COOKIE = "pf_ccy";

export default function CurrencySwitcher({ value }: { value: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  return (
    <label className="flex items-center gap-1.5 text-xs font-mono text-muted">
      <span className="sr-only">Display currency</span>
      <select
        value={value}
        disabled={pending}
        onChange={(e) => {
          const secure = location.protocol === "https:" ? "; secure" : "";
          document.cookie = `${COOKIE}=${e.target.value}; path=/portfolio; max-age=31536000; samesite=lax${secure}`;
          start(() => router.refresh());
        }}
        className="px-2 py-1.5 rounded-md bg-surface border border-foreground/10 text-foreground hover:border-foreground/30 disabled:opacity-60"
      >
        {CURRENCIES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </label>
  );
}
