import { expect, it } from "vitest";
import { localStamp, zonedToUtc } from "./zoned";

const TZ = "Australia/Melbourne";
it.each([
  ["2026-12-16T01:35", "2026-12-15T14:35:00.000Z"], // summer, UTC+11
  ["2026-07-16T01:35", "2026-07-15T15:35:00.000Z"], // winter, UTC+10
])("%s in Melbourne is %s", (stamp, iso) => {
  const t = zonedToUtc(stamp, TZ)!;
  expect(new Date(t).toISOString()).toBe(iso);
  expect(localStamp(t, TZ)).toBe(stamp);
});

it("refuses malformed times and ones a clock change skips", () => {
  for (const s of ["", "tomorrow", "2026-13-01T00:00", "2026-12-16 01:35", "2026-12-16T25:00"]) expect(zonedToUtc(s, TZ)).toBeNull();
  expect(zonedToUtc("2026-10-04T02:30", TZ)).toBeNull(); // clocks jump 2am → 3am
});
