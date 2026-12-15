import { describe, expect, it } from "vitest";
import { dueJobs, SCHEDULE } from "./schedule.mjs";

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
    expect(at("2026-12-21T01:30:00Z")).toEqual(["asia"]); // Monday in Tokyo
    expect(at("2026-12-20T01:30:00Z")).toEqual([]);
  });

  it("runs each job the expected number of times over a full year", () => {
    const n: Record<string, number> = {};
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 300_000) for (const j of dueJobs(new Date(t))) n[j] = (n[j] ?? 0) + 1;
    expect(n).toEqual({ alerts: 8760, "us-close": 261, "us-pre": 261, asia: 261, weekend: 104, weekly: 52, preview: 52, monthly: 12 });
  }, 30_000);

  it("only names jobs the site accepts", async () => {
    const { isBriefKind } = await import("@/lib/ai/briefs-shared");
    expect(SCHEDULE.every((s) => isBriefKind(s.job))).toBe(true);
  });
});
