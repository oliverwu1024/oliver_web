import { describe, expect, it } from "vitest";
import { mentions } from "./rss";

describe("mentions", () => {
  const coin = (symbol: string, name?: string) => ({ market: "crypto" as const, symbol, name });
  it.each([
    ["Bitcoin slides again", "BTC", true],
    ["Optimism fades on Wall Street as optimism wanes", "OP", true],
    ["Traders lose optimism", "OP", false],
    ["OP-ED: why rates matter", "OP", false],
    ["Solar stocks climb", "SOL", false],
    ["SOL, ETH fall", "SOL", true],
    ["Etherscan servers breached", "ETH", false],
  ])("%s → %s: %s", (text, symbol, want) => expect(mentions(text, coin(symbol))).toBe(want));
  it("uses the wallet's name for unknown coins", () => {
    expect(mentions("Ondo Finance grows", coin("ONDO", "Ondo"))).toBe(true);
    expect(mentions("C++ (a+b", coin("A.B", "a+b)"))).toBe(false); // special characters are literal
  });
});
