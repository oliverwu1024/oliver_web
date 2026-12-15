/** Shown the moment a tab is clicked, while the server loads its data. */
export default function Loading() {
  const block = "rounded-2xl bg-surface border border-foreground/5 animate-pulse motion-reduce:animate-none";
  return (
    <div role="status" className="space-y-6">
      <span className="sr-only">Loading…</span>
      <div aria-hidden className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className={`${block} h-28`} />)}
      </div>
      <div aria-hidden className={`${block} h-80`} />
      <div aria-hidden className={`${block} h-48`} />
    </div>
  );
}
