import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

/**
 * A long visit in which the owner changes everything that can be changed,
 * rightly and wrongly: what each page says back and what is stored afterwards,
 * recorded for the Rust server. Update with UPDATE_GOLDEN=1.
 */
const FILE = "server/fixtures/changes.json";
const docs = new Map<string, unknown>();
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (n: string) => structuredClone(docs.get(n) ?? null), writeEncrypted: async (n: string, v: unknown) => void docs.set(n, JSON.parse(JSON.stringify(v))), storageBackend: () => "file",
}));
vi.mock("next/server", async (real) => ({ ...(await real<object>()), connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: async () => true }));
const { POST } = await import("@/app/api/desk/act/[name]/route");

/** Stands for the id of an entry that is stored by then. */
const id = (doc: string, i: number) => ({ $id: [doc, i] });
const bank = (o: object = {}) => ({ bank: " Bank A ", name: "Saver", type: "Savings", currency: "aud", amount: "1,200.505", note: "", ...o });
const buy = (o: object = {}) => ({ market: "crypto", symbol: "weth", date: "2026-01-02", qty: "0.5", price: "$3,100", fees: "", currency: "USD", thesis: " dip ", ...o });
const level = (o: object = {}) => ({ symbol: "btc", market: "crypto", direction: "below", price: "40000", ...o });
const on = { buyZone: "on", majorsDipPct: "12.5", othersDipPct: "200", loanLtvPct: "", depegBelow: "0.97", botLossPct: "abc", botLiquidation: "on", botLiquidationPct: 15 };

const VISIT: [string, object][] = [
  ["nothing", {}], ["toString", {}],
  ["cash-add", bank()], ["cash-add", bank({ bank: "B", amount: "-2000", currency: "JPY", type: "Other", note: "x".repeat(300) })], ["cash-add", bank({ amount: "" })],
  ["cash-add", bank({ bank: " " })], ["cash-add", bank({ type: "Secret" })], ["cash-add", bank({ currency: "XXX" })], ["cash-add", bank({ amount: "12abc" })], ["cash-add", bank({ amount: "1e12" })], ["cash-add", bank({ amount: "Infinity" })], ["cash-add", {}],
  ["cash-save", { ...bank({ amount: 5, name: "" }), id: id("cash", 1) }], ["cash-save", { ...bank(), id: "gone" }], ["cash-delete", { id: id("cash", 0) }], ["cash-delete", { id: "gone" }], ["cash-delete", {}],
  ["journal", buy()], ["journal", buy({ symbol: "voo", market: "stock", date: "2026-02-03", qty: 2, price: "500.25", fees: "1.5" })], ["journal", buy({ symbol: "BTC", date: "2025-12-31", qty: "1_000", thesis: "t".repeat(1200) })],
  ["journal", buy({ market: "bond" })], ["journal", buy({ symbol: "USDC" })], ["journal", buy({ symbol: "A%20B" })], ["journal", buy({ symbol: "" })], ["journal", buy({ date: "2026-02-30" })], ["journal", buy({ date: "1/2/2026" })], ["journal", buy({ date: "2099-01-01" })], ["journal", buy({ date: "2008-12-31" })],
  ["journal", buy({ qty: "0" })], ["journal", buy({ qty: "" })], ["journal", buy({ qty: "-1" })], ["journal", buy({ price: "free" })], ["journal", buy({ price: "1e9" })], ["journal", buy({ fees: "-1" })], ["journal", buy({ fees: "x" })], ["journal", buy({ currency: "usd" })],
  ["journal", { ...buy({ qty: "0.75" }), id: id("journal", 1) }], ["journal", { ...buy(), id: "gone" }], ["journal-delete", { id: id("journal", 2) }], ["journal-delete", { id: "gone" }],
  ["watch", { market: "stock", symbol: " nvda " }], ["watch", { market: "stock", symbol: "NVDA" }], ["watch", { market: "crypto", symbol: "stETH" }], ["watch", { market: "crypto", symbol: "USDT" }], ["watch", { market: "", symbol: "BTC" }], ["watch", { market: "crypto", symbol: "../x" }],
  ...Array.from({ length: 8 }, (_, i): [string, object] => ["watch", { market: "stock", symbol: `S${i}` }]), ...Array.from({ length: 12 }, (_, i): [string, object] => ["watch", { market: "crypto", symbol: `C${i}` }]),
  ["unwatch", { market: "stock", symbol: "NVDA" }], ["unwatch", { market: "stock", symbol: "C1" }], ["unwatch", {}],
  ["alerts", on], ["alert-add", level()], ["alert-add", level({ price: 0 })], ["alert-add", level({ price: "" })], ["alert-add", level({ direction: "sideways" })], ["alert-add", level({ market: "bond" })], ["alert-add", level({ symbol: "50%" })],
  ...Array.from({ length: 6 }, (_, i): [string, object] => ["alert-add", level({ symbol: `T${i}`, market: "stock", direction: "above", price: 10 + i })]),
  ["alert-remove", { id: id("alerts.levels", 2) }], ["alert-remove", { id: "gone" }], ["alerts", {}],
  ...Array.from({ length: 16 }, (_, i): [string, object] => ["alert-add", level({ symbol: `C${i}`, price: `0.${i + 1}` })]), ["alert-test", {}],
  ["targets", { key: ["voo", "BTC", "", "CASH", "btc"], pct: ["40", "30.004", "", "20", "10"] }], ["targets", { key: ["A", "A"], pct: ["10", "100"] }], ["targets", { key: ["A"], pct: ["50"] }], ["targets", { key: ["A B"], pct: ["100"] }], ["targets", { key: [""], pct: ["5"] }], ["targets", { key: ["A"], pct: ["101"] }], ["targets", { key: ["A"], pct: ["x"] }], ["targets", { key: ["A", "B"], pct: ["100"] }],
  ["targets", { key: Array.from({ length: 32 }, (_, i) => `K${i}`), pct: Array(32).fill("3.125") }], ["targets", { key: ["ZZZ", "AAA"], pct: [60, 40.2] }], ["targets", { key: [], pct: [] }], ["targets", { key: "VOO", pct: "100" }],
  ["brief", { kind: "gossip" }], ["brief", {}],
];

/** Ids and times are different every time. */
const steady = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(steady);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "id" ? "id" : ["updatedAt", "createdAt", "addedAt"].includes(k) ? 0 : steady(x)]));
};

it("the pages still save and say the recorded things", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let clock = 1_790_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 1000)); // two buys on one day are sorted by when they were added
  const steps = [];
  for (const [name, body] of VISIT) {
    const sent = JSON.parse(JSON.stringify(body), (_, v) => {
      if (!v?.$id) return v;
      const [doc, ...path] = (v.$id[0] as string).split(".");
      return path.reduce((d, k) => d[k], docs.get(doc) as never as Record<string, never>)[v.$id[1]]["id"];
    });
    const res = await POST(new Request("https://x.test/api", { method: "POST", headers: { origin: "https://x.test" }, body: JSON.stringify(sent) }), { params: Promise.resolve({ name }) });
    const answer = res.status === 400 ? null : await res.json();
    steps.push({ name, body, answer, after: steady(Object.fromEntries([...docs].sort(([a], [b]) => (a < b ? -1 : 1)))) });
  }
  vi.restoreAllMocks();
  const now = JSON.parse(JSON.stringify(steps));
  if (process.env.UPDATE_GOLDEN || !existsSync(FILE)) writeFileSync(FILE, `${JSON.stringify(now)}\n`);
  expect(now).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
  const ok = (n: string) => now.filter((s: { name: string; answer: { ok: boolean } | null }) => s.name === n && s.answer?.ok).length;
  expect(["cash-add", "cash-save", "journal", "watch", "alert-add", "targets"].every((n) => ok(n) > 0)).toBe(true);
});
