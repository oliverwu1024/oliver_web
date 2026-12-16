/** Wall-clock time in a timezone ↔ a moment. Pure. */

/** Orders are timed on the market's own clock, so the opening hours are the same wherever the owner is. */
export const ORDER_TZ = "America/New_York";

export function localStamp(t: number, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(t).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** "2026-12-16T01:35" in `tz` → unix ms, or null if malformed or skipped by a clock change. */
export function zonedToUtc(stamp: string, tz: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(stamp)) return null;
  const naive = Date.parse(`${stamp}:00Z`);
  if (Number.isNaN(naive)) return null;
  let t = naive;
  for (let i = 0; i < 3; i++) t += naive - Date.parse(`${localStamp(t, tz)}:00Z`);
  return localStamp(t, tz) === stamp ? t : null;
}
