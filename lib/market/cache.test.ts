import { expect, it } from "vitest";
import { cachedFor } from "./cache";

it("reuses a reply within a window and asks again in the next one", () => {
  const at = (s: number) => JSON.stringify(cachedFor(300, { accept: "x" }, s * 1000));
  expect(at(600)).toBe(at(899));
  expect(at(900)).not.toBe(at(899));
  expect(cachedFor(300, { accept: "x" })).toMatchObject({ headers: { accept: "x" } });
});
