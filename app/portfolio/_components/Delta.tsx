import { fmtPct, fmtSignedUsd } from "@/lib/portfolio/format";

/** Signed change — direction is carried by the arrow and sign, not colour alone. */
export default function Delta({
  abs,
  pct,
  className = "",
}: {
  abs?: number | null;
  pct?: number | null;
  className?: string;
}) {
  const ref = pct ?? abs;
  if (ref == null) return <span className={`text-muted ${className}`}>—</span>;
  const up = ref >= 0;
  return (
    <span className={`${up ? "text-gain" : "text-loss"} tabular-nums ${className}`}>
      <span aria-hidden>{up ? "▲" : "▼"} </span>
      {abs != null && fmtSignedUsd(abs)}
      {abs != null && pct != null && " "}
      {pct != null && (abs != null ? `(${fmtPct(pct, true)})` : fmtPct(pct, true))}
    </span>
  );
}
