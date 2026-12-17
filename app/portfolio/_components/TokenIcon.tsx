"use client";

/* eslint-disable @next/next/no-img-element */
import { useState } from "react";
import { inDemo } from "@/desk/demo/mode";
import { chainIconUrl } from "@/lib/portfolio/chain-icons";
import { chainName } from "@/lib/portfolio/format";

/** Icons load through /api/portfolio/icon so icon hosts never see your IP. The public demo shows letters, because that address is private. */
function ProxiedIcon({ src, fallback, className }: { src?: string; fallback: string; className: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed && !inDemo()) {
    return (
      <img
        src={`/api/portfolio/icon?u=${encodeURIComponent(src)}`}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${className} rounded-full bg-surface-2 object-cover`}
      />
    );
  }
  return <span className={`${className} rounded-full bg-surface-2 font-semibold flex items-center justify-center text-muted`}>{fallback}</span>;
}

/** A coin's icon. With `chain`, the network it is on sits in the bottom-right corner. */
export default function TokenIcon({ src, symbol, chain }: { src?: string; symbol: string; chain?: string }) {
  return (
    <span aria-hidden className="relative size-9 shrink-0" title={chain && `${symbol} on ${chainName(chain)}`}>
      <ProxiedIcon src={src} fallback={symbol.slice(0, 3)} className="size-9 text-[11px]" />
      {chain && (
        <span className="absolute -bottom-1 -right-1 rounded-full ring-2 ring-surface">
          <ProxiedIcon src={chainIconUrl(chain)} fallback={chainName(chain).slice(0, 1)} className="size-4 text-[9px]" />
        </span>
      )}
    </span>
  );
}
