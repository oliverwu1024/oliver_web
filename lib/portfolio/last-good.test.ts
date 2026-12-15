import { beforeEach, expect, it, vi } from "vitest";
import type { Holding } from "./types";

const docs = new Map<string, unknown>();
vi.mock("./secure-store", () => ({ readEncrypted: async (n: string) => docs.get(n) ?? null, writeEncrypted: async (n: string, v: unknown) => void docs.set(n, JSON.parse(JSON.stringify(v))) }));
const refuse = new Set<string>(); // a wallet, or "defi"
let asked = 0; // times DeFi was asked for
const h = (symbol: string, walletLabel: string, o: Partial<Holding> = {}): Holding => ({ id: "x", symbol, name: symbol, chain: "ethereum", walletLabel, kind: "wallet", quantity: 1, price: 10, value: 10, change24hAbs: 0, change24hPct: 0, ...o });
vi.mock("./zerion", () => ({
  getZerionHoldings: async (w: { label: string }, _key: string, part: string) => {
    const defi = part === "only_complex";
    if (defi) asked++;
    if (refuse.has(w.label) || (defi && refuse.has("defi"))) throw new Error("Zerion rate limit reached");
    return defi ? (w.label === "Main" ? [h("AAVE", w.label, { kind: "deposit" })] : []) : [h("ETH", w.label)];
  },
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
  asked = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("ZERION_API_KEY", "made-up");
  vi.stubEnv("EVM_WALLETS", "Main:0x1,Cold:0x2");
  vi.spyOn(console, "error").mockImplementation(() => {});
  return () => void vi.useRealTimers();
});

it("keeps a wallet that stops answering, says so, and lets it go after a week", async () => {
  await load(NOW);
  refuse.add("Cold");
  const later = await load(NOW + 3 * HOUR);
  expect(later.wallets).toEqual(["Cold", "Main", "Main"]);
  expect(later.sources).toMatchObject([{ label: "Main", ok: true }, { label: "Cold", ok: true, from: NOW }]);
  expect(later.sources[0].from).toBeUndefined();
  // Main was saved again in the meantime. Cold's copy must keep its real age.
  const tooOld = await load(NOW + 169 * HOUR);
  expect(tooOld.wallets).toEqual(["Main", "Main"]);
  expect(tooOld.sources[1]).toMatchObject({ label: "Cold", ok: false });
});

it("uses the last complete portfolio when no copy was kept yet, and only that wallet's part", async () => {
  refuse.add("Cold");
  docs.set("holdings-cache", { demo: false, updatedAt: NOW - HOUR, holdings: [h("ARB", "Cold"), h("SOL", "Cold", { chain: "solana" }), h("BOT", "Cold"), h("ETH", "Main")] });
  const p = await load(NOW);
  expect(p.wallets).toEqual(["Cold", "Main", "Main"]);
  expect(p.sources[1]).toMatchObject({ ok: true, from: NOW - HOUR });
});

it("reads DeFi only a few times a day, and keeps it when Zerion refuses just that", async () => {
  await load(NOW);
  await load(NOW + HOUR);
  await load(NOW + 5 * HOUR);
  expect(asked).toBe(2); // once for each wallet
  refuse.add("defi");
  const stale = await load(NOW + 7 * HOUR);
  expect(asked).toBe(4);
  expect(stale.wallets).toEqual(["Cold", "Main", "Main"]);
  expect(stale.sources[0]).toMatchObject({ label: "Main", ok: true, from: NOW, part: "defi" });
  await load(NOW + 7.5 * HOUR);
  expect(asked).toBe(4); // refused, so it waits an hour before asking again
  refuse.clear();
  const back = await load(NOW + 9 * HOUR);
  expect(back.sources[0].from).toBeUndefined();
});

it("starts from the old whole-wallet copy when DeFi is refused from the beginning", async () => {
  docs.set("wallets-last", { "evm:Main": { at: NOW - 9 * HOUR, holdings: [h("OLD", "Main"), h("AAVE", "Main", { kind: "deposit" })] }, "evm:Cold": { at: NOW - 9 * HOUR, holdings: [] } });
  refuse.add("defi");
  const p = await load(NOW);
  expect(p.wallets).toEqual(["Cold", "Main", "Main"]);
  expect(p.sources).toMatchObject([{ from: NOW - 9 * HOUR, part: "defi" }, { from: NOW - 9 * HOUR, part: "defi" }]);
  // The whole-wallet copy isn't saved again with old DeFi in it.
  expect((docs.get("wallets-last") as Record<string, { at: number }>)["evm:Main"].at).toBe(NOW - 9 * HOUR);
});
