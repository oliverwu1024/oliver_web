import { expect, it } from "vitest";
import { addSnapshot, type Snapshot } from "./snapshot-shared";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.parse("2026-01-01T00:00:00Z");
const snap = (after: number, partial = false): Snapshot => ({ date: new Date(START + after).toISOString().slice(0, 10), t: START + after, crypto: 1, cash: 0, stocks: null, total: 1, partial, rates: {} });
const add = (...all: Snapshot[]) => all.reduce<Snapshot[]>((list, s) => addSnapshot(list, s) ?? list, []).map((s) => (s.t - START) / HOUR);

it("keeps one for every 6 hours, the latest", () => {
  expect(add(snap(2 * HOUR), snap(8 * HOUR), snap(9 * HOUR), snap(14 * HOUR), snap(20 * HOUR))).toEqual([2, 9, 14, 20]);
});

it("never replaces a complete one with an incomplete one", () => {
  expect(addSnapshot([snap(8 * HOUR)], snap(9 * HOUR, true))).toBeNull();
  expect(add(snap(8 * HOUR, true), snap(9 * HOUR))).toEqual([9]);
});

it("keeps the last complete one of each day after three months", () => {
  const days = [snap(2 * HOUR), snap(8 * HOUR), snap(14 * HOUR, true), snap(DAY + 2 * HOUR, true), snap(DAY + 8 * HOUR, true)];
  expect(add(...days, snap(60 * DAY))).toHaveLength(6);
  expect(add(...days, snap(100 * DAY))).toEqual([8, 24 + 8, 2400]);
});
