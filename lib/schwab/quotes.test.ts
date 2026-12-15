import { expect, it } from "vitest";
import { parseQuotes } from "./quotes";

it("uses the most recent trade of any session and keeps the regular price", () => {
  const body = {
    VOO: { quote: { lastPrice: 642, tradeTime: 200, netChange: -4 }, extended: { lastPrice: 646, tradeTime: 300 }, regular: { regularMarketLastPrice: 641, regularMarketTradeTime: 100 } },
    "BRK/B": { quote: { lastPrice: 500, tradeTime: 200 } },
    BAD: { quote: { lastPrice: 5 } },
    ZERO: { extended: { lastPrice: 0, tradeTime: 0 } },
    errors: { invalidSymbols: ["X"] },
  };
  expect(parseQuotes(body)).toEqual({
    VOO: { lastUsd: 646, lastAt: 300, regularUsd: 641, prevCloseUsd: 646, changePct: 0 },
    "BRK.B": { lastUsd: 500, lastAt: 200, regularUsd: null, prevCloseUsd: null, changePct: null },
  });
  expect(parseQuotes(null)).toEqual({});
});
