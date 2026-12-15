/**
 * Shown while a tab loads. As tall as the screen, so the footer doesn't jump
 * up and back, and plain, because every tab has a different shape.
 */
export default function Loading() {
  return (
    <div role="status" className="min-h-screen">
      <div className="appear-late flex items-center gap-3 text-sm text-muted">
        <span aria-hidden className="size-4 rounded-full border-2 border-foreground/15 border-t-accent animate-spin" />
        Loading…
      </div>
    </div>
  );
}
