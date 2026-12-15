import { beforeEach, expect, it, vi } from "vitest";

const docs = new Map<string, unknown>();
const sendToOwner = vi.fn();
const USER = `0x${"a".repeat(40)}`;
const MASTER = `0x${"b".repeat(40)}`;
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/telegram/api", () => ({ SITE_URL: "https://x.test", telegramConfigured: () => true, sendToOwner: (...a: unknown[]) => sendToOwner(...a) }));
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));
const { POST } = await import("@/app/api/jobs/[job]/route");
const { getPortfolio } = await import("@/lib/portfolio");
const { loadBotSnapshot } = await import("@/lib/hyperliquid/load");

const asked: { type: string; user: string }[] = [];
let role: object;
let history: [number, string][];
let pnl: [number, string][];
let zerion: object[];
const job = (auth = "Bearer job") => POST(new Request("https://x.test/api/jobs/bot", { method: "POST", headers: { authorization: auth } }), { params: Promise.resolve({ job: "bot" }) });

beforeEach(() => {
  docs.clear();
  asked.length = 0;
  sendToOwner.mockReset().mockResolvedValue(undefined);
  role = { role: "user" };
  history = [[1, "1000"], [2, "800"]];
  pnl = [[1, "0"], [2, "-200"]];
  zerion = [];
  vi.stubEnv("JOBS_SECRET", "job");
  vi.stubEnv("EVM_WALLETS", `main:0x${"c".repeat(40)},TradeBot:${USER}`);
  vi.stubEnv("ZERION_API_KEY", "z");
  vi.stubEnv("SOLANA_WALLETS", "");
  vi.stubEnv("BTC_XPUB", "");
  vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
    if (String(url).includes("zerion")) return Response.json({ data: String(url).includes(USER) ? zerion : [] });
    const b = JSON.parse(init.body!) as { type: string; user: string };
    asked.push(b);
    if (b.type === "userRole") return Response.json(role);
    if (b.type === "portfolio") return Response.json(["day", "week", "month", "allTime"].map((p) => [p, { accountValueHistory: history, pnlHistory: pnl, vlm: "0" }]));
    return Response.json({ assetPositions: [] });
  });
});

it("the job needs the secret, warns once and reveals nothing to the caller", async () => {
  expect((await job("Bearer no")).status).toBe(404);
  expect(await (await job()).json()).toEqual({ status: "sent" });
  expect(sendToOwner.mock.calls[0][0]).toContain("down 20.00%");
  expect(await (await job()).json()).toEqual({ status: "idle" });
});

it("tries again if the warning couldn't be sent", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  sendToOwner.mockRejectedValueOnce(new Error("down"));
  expect((await job()).status).toBe(500);
  expect(await (await job()).json()).toEqual({ status: "sent" });
});

it("still warns when the account is wiped out, but stays quiet when it was never used", async () => {
  history = [[1, "1000"], [2, "0"]];
  pnl = [[1, "0"], [2, "-1000"]];
  expect(await (await job()).json()).toEqual({ status: "sent" });
  docs.clear();
  history = pnl = [[1, "0"], [2, "0"]];
  expect(await (await job()).json()).toEqual({ status: "idle" });
});

it("follows an API wallet to the account that holds the money", async () => {
  role = { role: "agent", data: { user: MASTER } };
  await loadBotSnapshot();
  expect(asked.filter((a) => a.type !== "userRole").every((a) => a.user === MASTER)).toBe(true);
});

it("adds the balance to the portfolio once, and not if the wallet service already reports it", async () => {
  expect((await getPortfolio("1d", { history: false })).holdings).toMatchObject([{ symbol: "BOT", value: 800, walletLabel: "TradeBot" }]);
  zerion = [{ id: "1", attributes: { position_type: "deposit", protocol: "Hyperliquid", value: 800, price: 1, quantity: { float: 800 }, fungible_info: { symbol: "USDC" } }, relationships: { chain: { data: { id: "arbitrum" } } } }];
  expect((await getPortfolio("1d", { history: false })).holdings.map((h) => h.symbol)).toEqual(["USDC"]);
});
