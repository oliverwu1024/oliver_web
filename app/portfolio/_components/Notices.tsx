import type { SourceStatus } from "@/lib/portfolio/types";

export function DemoNotice({ what }: { what: string }) {
  return (
    <div role="status" className="px-4 py-3 rounded-xl border border-accent/30 bg-accent/10 text-sm">
      <strong>Demo data.</strong> {what}
    </div>
  );
}

export function FailedSources({ sources }: { sources: SourceStatus[] }) {
  const failed = sources.filter((s) => !s.ok);
  if (failed.length === 0) return null;
  return (
    <div role="alert" className="px-4 py-3 rounded-xl border border-loss/40 bg-loss/10 text-sm">
      <strong>⚠ Some sources failed, so totals are incomplete:</strong>
      <ul className="mt-1 list-disc list-inside text-muted">
        {failed.map((s) => (
          <li key={s.label}>
            {s.label}: {s.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function UpdatedAt({ at }: { at: number }) {
  return (
    <p className="text-sm text-muted">
      Updated {new Date(at).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })} · data cached up to 15 min
    </p>
  );
}
