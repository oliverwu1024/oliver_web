"use client";

/* eslint-disable @next/next/no-img-element */
import { useState } from "react";

/** Icons load through /api/portfolio/icon so icon hosts never see your IP. */
export default function TokenIcon({ src, symbol }: { src?: string; symbol: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={`/api/portfolio/icon?u=${encodeURIComponent(src)}`}
        alt=""
        width={24}
        height={24}
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-6 h-6 rounded-full bg-surface-2 shrink-0"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="w-6 h-6 rounded-full bg-surface-2 text-[10px] font-semibold flex items-center justify-center text-muted shrink-0"
    >
      {symbol.slice(0, 3)}
    </span>
  );
}
