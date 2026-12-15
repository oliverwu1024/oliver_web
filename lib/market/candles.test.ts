import { beforeEach, expect, it, vi } from "vitest";
import { getCandles } from "./candles";

const DAY = 86400;
const now = Math.floor(Date.now() / 1000);
const coinbaseRows = (newest: number) => Array.from({ length: 40 }, (_, i) => [newest - i * DAY, 1, 1, 1, 1, 1]);
/** What Coinbase really sends for a delisted market: flat bars up to today, no volume. */
const padded = Array.from({ length: 40 }, (_, i) => [now - i * DAY, 1, 1, 1, 1, 0]);
const krakenRows = (newest: number) => Array.from({ length: 40 }, (_, i) => [newest - (39 - i) * DAY, "2", "2", "2", "2", "2", "2", 1]);

function serve(coinbaseNewest: number | null, krakenNewest: number) {
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      String(url).includes("kraken") ? { error: [], result: { X: krakenRows(krakenNewest), last: 0 } } : coinbaseNewest == null ? padded : coinbaseRows(coinbaseNewest),
    ),
  );
}

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));

it("uses Coinbase when it is current", async () => {
  serve(now, now);
  expect((await getCandles("crypto", "JUP", "1d")).source).toBe("Coinbase");
});

it.each([["old bars only", now - 900 * DAY], ["padded with zero-volume bars", null]])("skips a dead Coinbase listing: %s", async (_, newest) => {
  serve(newest, now);
  const r = await getCandles("crypto", "JUP", "1d");
  expect(r.source).toBe("Kraken");
  expect(r.candles.at(-1)!.c).toBe(2);
});

it("fails rather than showing stale prices when every source is dead", async () => {
  serve(now - 900 * DAY, now - 900 * DAY);
  await expect(getCandles("crypto", "JUP", "1d")).rejects.toThrow(/no recent JUP trades/);
});
