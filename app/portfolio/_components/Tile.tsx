export default function Tile({
  label,
  children,
  sub,
}: {
  label: string;
  children: React.ReactNode;
  sub?: React.ReactNode;
}) {
  return (
    <div className="p-5 rounded-2xl bg-surface border border-foreground/5">
      <div className="text-xs font-mono text-muted uppercase tracking-wider mb-2">{label}</div>
      <div className="text-2xl font-bold tabular-nums">{children}</div>
      {sub && <div className="text-sm mt-1">{sub}</div>}
    </div>
  );
}
