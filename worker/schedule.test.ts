import { describe, expect, it } from "vitest";
import { dueJobs, ordersDue, SCHEDULE } from "./schedule.mjs";

const at = (iso: string) => dueJobs(new Date(iso));

describe("worker schedule", () => {
  it("follows New York through daylight saving", () => {
    expect(at("2026-12-15T21:30:00Z")).toEqual(["us-close"]); // winter, UTC−5
    expect(at("2026-07-15T20:30:00Z")).toEqual(["us-close"]); // summer, UTC−4
    expect(at("2026-07-15T21:30:00Z")).toEqual([]);
    expect(at("2026-12-15T13:30:00Z")).toEqual(["us-pre"]);
  });

  it("follows Melbourne through daylight saving", () => {
    expect(at("2026-12-19T22:00:00Z")).toEqual(["weekend"]); // Sunday 9:00, UTC+11
    expect(at("2026-07-18T23:00:00Z")).toEqual(["weekend"]); // Sunday 9:00, UTC+10
    expect(at("2026-12-20T07:00:00Z")).toEqual(["weekly"]);
    expect(at("2026-12-20T21:30:00Z")).toEqual(["preview"]); // Monday 8:30
    expect(at("2027-01-01T07:00:00Z")).toEqual(["monthly"]);
  });

  it("judges weekdays in the market's timezone", () => {
    expect(at("2026-12-18T21:30:00Z")).toEqual(["us-close"]); // Friday in New York, Saturday in Melbourne
    expect(at("2026-12-19T21:30:00Z")).toEqual([]);
    expect(at("2026-12-21T02:00:00Z")).toEqual(["asia", "snapshot"]); // Monday in Tokyo, the same minute as a net worth save
    expect(at("2026-12-20T02:00:00Z")).toEqual(["snapshot"]);
  });

  it("runs each job the expected number of times over a full year", () => {
    const n: Record<string, number> = {};
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 300_000) for (const j of dueJobs(new Date(t))) n[j] = (n[j] ?? 0) + 1;
    expect(n).toEqual({ alerts: 8760, "us-close": 261, "us-pre": 261, asia: 261, weekend: 104, weekly: 52, preview: 52, backup: 52, monthly: 12, snapshot: 4 * 365 });
  }, 30_000);

  it("checks scheduled orders through US trading hours only, in both seasons", () => {
    const open = (iso: string) => ordersDue(new Date(iso));
    expect([open("2026-12-15T14:29:00Z"), open("2026-12-15T14:30:00Z"), open("2026-12-15T21:00:00Z"), open("2026-12-15T21:05:00Z")]).toEqual([false, true, true, false]);
    expect([open("2026-07-15T13:30:00Z"), open("2026-07-15T20:30:00Z")]).toEqual([true, false]);
    expect(open("2026-12-19T16:00:00Z")).toBe(false); // Saturday
  });

  it("only names jobs the site accepts", async () => {
    const { isBriefKind } = await import("@/lib/ai/briefs-shared");
    expect(SCHEDULE.every((s) => ["backup", "snapshot"].includes(s.job) || isBriefKind(s.job))).toBe(true);
  });
});
