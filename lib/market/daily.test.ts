import { beforeEach, expect, it, vi } from "vitest";

const docs = new Map<string, unknown>();
const getCandles = vi.fn();
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => docs.get(k) ?? null,
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, v),
}));
vi.mock("./candles", () => ({ getCandles: (...a: unknown[]) => getCandles(...a) }));
const { getDailyCandles, usMarketActive } = await import("./daily");

const HOUR = 3_600_000;
const open = Date.parse("2026-12-15T16:00:00Z"); // Tuesday 11:00 in New York

beforeEach(() => {
  docs.clear();
  getCandles.mockReset().mockResolvedValue({ candles: [{ c: 1 }], source: "Twelve Data" });
});

it("asks Twelve Data about once an hour per stock, and never stores crypto", async () => {
  await getDailyCandles("stock", "VOO", open);
  await getDailyCandles("stock", "VOO", open + 0.5 * HOUR);
  expect(getCandles).toHaveBeenCalledTimes(1);
  await getDailyCandles("stock", "VOO", open + HOUR);
  expect(getCandles).toHaveBeenCalledTimes(2);
  await getDailyCandles("crypto", "BTC", open);
  await getDailyCandles("crypto", "BTC", open);
  expect(getCandles).toHaveBeenCalledTimes(4);
});

it("falls back to the saved copy when over the limit, unless it is too old", async () => {
  await getDailyCandles("stock", "VOO", open);
  getCandles.mockRejectedValue(new Error("429"));
  expect((await getDailyCandles("stock", "VOO", open + 24 * HOUR)).source).toBe("Twelve Data");
  await expect(getDailyCandles("stock", "VOO", open + 200 * HOUR)).rejects.toThrow("429");
});

it("knows US trading hours across daylight saving", () => {
  expect(usMarketActive(new Date("2026-07-15T13:35:00Z"))).toBe(true);
  expect(usMarketActive(new Date("2026-12-15T13:35:00Z"))).toBe(false);
  expect(usMarketActive(new Date("2026-12-19T16:00:00Z"))).toBe(false); // Saturday
});
