import { beforeEach, expect, it, vi } from "vitest";
import type { Holding } from "./types";

const docs = new Map<string, unknown>();
vi.mock("./secure-store", () => ({ readEncrypted: async (n: string) => docs.get(n) ?? null, writeEncrypted: async (n: string, v: unknown) => void docs.set(n, JSON.parse(JSON.stringify(v))) }));
const refuse = new Set<string>();
const h = (symbol: string, walletLabel: string, o: Partial<Holding> = {}): Holding => ({ id: "x", symbol, name: symbol, chain: "ethereum", walletLabel, kind: "wallet", quantity: 1, price: 10, value: 10, change24hAbs: 0, change24hPct: 0, ...o });
vi.mock("./zerion", () => ({
  getZerionHoldings: async (w: { label: string }) => { if (refuse.has(w.label)) throw new Error("Zerion rate limit reached"); return [h("ETH", w.label)]; },
  getZerionHistory: async () => [],
}));
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 16);

async function load(at: number) {
  vi.setSystemTime(at);
  vi.resetModules(); // a new server process each time
  const p = await (await import("./index")).getPortfolio("1d", { history: false });
  return { wallets: p.holdings.map((x) => x.walletLabel).sort(), sources: p.sources };
}

beforeEach(() => {
  docs.clear();
  refuse.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("ZERION_API_KEY", "made-up");
  vi.stubEnv("EVM_WALLETS", "Main:0x1,Cold:0x2");
  vi.spyOn(console, "error").mockImplementation(() => {});
  return () => void vi.useRealTimers();
});

it("keeps a wallet that stops answering, says so, and lets it go after a day", async () => {
  await load(NOW);
  refuse.add("Cold");
  const later = await load(NOW + 3 * HOUR);
  expect(later.wallets).toEqual(["Cold", "Main"]);
  expect(later.sources).toMatchObject([{ label: "Main", ok: true }, { label: "Cold", ok: true, from: NOW }]);
  expect(later.sources[0].from).toBeUndefined();
  // Main was saved again in the meantime. Cold's copy must keep its real age.
  const tooOld = await load(NOW + 25 * HOUR);
  expect(tooOld.wallets).toEqual(["Main"]);
  expect(tooOld.sources[1]).toMatchObject({ label: "Cold", ok: false });
});

it("uses the last complete portfolio when no copy was kept yet, and only that wallet's part", async () => {
  refuse.add("Cold");
  docs.set("holdings-cache", { demo: false, updatedAt: NOW - HOUR, holdings: [h("ARB", "Cold"), h("SOL", "Cold", { chain: "solana" }), h("BOT", "Cold"), h("ETH", "Main")] });
  const p = await load(NOW);
  expect(p.wallets).toEqual(["Cold", "Main"]);
  expect(p.sources[1]).toMatchObject({ ok: true, from: NOW - HOUR });
});
