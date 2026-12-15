import { expect, it } from "vitest";
import { chainIconUrl } from "./chain-icons";

it("only uses hosts the icon proxy allows, and has no icon for unknown chains", () => {
  for (const c of ["bitcoin", "ethereum", "plasma", "hyperevm"]) expect(new URL(chainIconUrl(c)!).hostname).toMatch(/^(assets|coin-images)\.coingecko\.com$/);
  expect(chainIconUrl("made-up")).toBeUndefined();
});
