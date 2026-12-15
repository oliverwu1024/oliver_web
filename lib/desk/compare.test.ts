import { expect, it } from "vitest";
import { align, differences } from "./compare";

const diff = (a: unknown, b: unknown) => differences(...align(a, b)).map((d) => d.path);
const coin = (symbol: string, value: number, walletLabel = "Main") => ({ symbol, walletLabel, chain: "x", kind: "wallet", value });

it("matches rows by what they are, not by their place", () => {
  expect(diff({ rows: [coin("A", 1), coin("B", 2)] }, { rows: [coin("B", 2), coin("A", 1)] })).toEqual([]);
  expect(diff({ rows: [coin("A", 1), coin("B", 2)] }, { rows: [coin("B", 3), coin("A", 1)] })).toEqual(["rows.1.value"]);
  expect(diff([{ url: "u", assets: ["X", "Y"] }], [{ url: "u", assets: ["Y", "X"] }])).toEqual([]);
});

it("still sees a missing row, a double and a moved plain list", () => {
  expect(diff([coin("A", 1), coin("B", 2)], [coin("B", 2)])).toEqual(["0"]);
  expect(diff([coin("A", 1), coin("A", 1)], [coin("A", 1)])).toEqual(["1"]);
  expect(diff([coin("A", 1)], [coin("A", 1, "Cold")])).toEqual(["0", "1"]);
  expect(diff({ v: [1, 2] }, { v: [2, 1] })).toEqual(["v.0", "v.1"]);
});
