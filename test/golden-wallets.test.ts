import { HDKey } from "@scure/bip32";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fundingTotal, parseFills, parseOrders, parsePortfolio, parsePositions, tradesFrom, tradeStats } from "@/lib/hyperliquid/stats";
import { getPortfolio } from "@/lib/portfolio";
import { getBtcBalance } from "@/lib/portfolio/bitcoin";

/**
 * What the wallet sources might send, and what this code makes of it, recorded
 * for the Rust server. Every key, address and amount here is made up. Update
 * with UPDATE_GOLDEN=1, like golden.test.ts.
 */
const FILE = "server/fixtures/wallets.json";
const NOW = Date.UTC(2026, 11, 15, 10, 30);

const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// --- Zerion ---
const pos = (id: string, a: object, chain?: string) => ({ id, attributes: a, ...(chain ? { relationships: { chain: { data: { id: chain } } } } : {}) });
const token = (symbol: string, name: string, icon?: string) => ({ symbol, name, icon: icon ? { url: icon } : null });
const ZERION = [
  {
    links: { next: "https://api.zerion.io/v1/wallets/0xabc/positions/?page=2" },
    data: [
      pos("1", { position_type: "wallet", protocol: "ignored", quantity: { float: 2.5 }, value: 9000.5, price: 3600.2, changes: { absolute_1d: -12.5, percent_1d: -0.14 }, fungible_info: token("ETH", "Ether", "https://x.test/eth.png") }, "ethereum"),
      pos("2", { position_type: "loan", protocol: "Aave V3", quantity: { float: 1500 }, value: 1500.4, price: 1, changes: { absolute_1d: 0.4, percent_1d: 0.02 }, fungible_info: token("USDC", "USD Coin") }, "arbitrum"),
      pos("3", { position_type: "wallet", flags: { displayable: false }, value: 1e9, fungible_info: token("SCAM", "Scam") }, "base"),
    ],
  },
  {
    links: {},
    data: [
      pos("4", { position_type: "something-new", protocol: null, application_metadata: { name: "Pendle" }, quantity: { float: 3 }, value: null, price: null, changes: null, name: "PT thing" }),
      pos("5", { position_type: "staked", application_metadata: null, quantity: {}, value: 20, price: 0.5, changes: { absolute_1d: null, percent_1d: 1 }, fungible_info: token("AERO", "Aerodrome") }, "base"),
      pos("6", { position_type: "deposit", protocol: "HyperLiquid", quantity: { float: 1 }, value: 33, price: 33, fungible_info: {} }, "ethereum"),
    ],
  },
];
const CHART = Array.from({ length: 40 }, (_, i) => [NOW / 1000 - (40 - i) * 3600, 7000 + i * 13.7]);

// --- Solana ---
const mint = (m: string, uiAmount: number | null) => ({ account: { data: { parsed: { info: { mint: m, tokenAmount: { uiAmount } } } } } });
const SOL = "So11111111111111111111111111111111111111112";
const SOLANA = {
  lamports: 1_234_567_890,
  stakes: [{ pubkey: "a", account: { lamports: 2_000_000_000 } }, { pubkey: "b", account: { lamports: 5 } }],
  tokens: [
    { value: [mint("JupMint", 100), mint("ScamMint", 1e9), mint("JupMint", 50.5), mint("EmptyMint", 0), mint("NullMint", null), mint("ThinMint", 10)] },
    { value: [mint("NewMint", 7), mint("DeepMint", 3), mint("UnknownMint", 1)] },
  ],
  jupiter: [
    { id: SOL, symbol: "wSOL", name: "Wrapped SOL", icon: "https://x.test/sol.png", usdPrice: 140.5, isVerified: true, stats24h: { priceChange: 3.2 } },
    { id: "JupMint", symbol: "JUP", name: "Jupiter", usdPrice: 0.9, isVerified: true, stats24h: { priceChange: -2 } },
    { id: "ScamMint", symbol: "SOLANA", usdPrice: 140, isVerified: true, audit: { isSus: true } },
    { id: "ThinMint", symbol: "THIN", usdPrice: 5, liquidity: 9_999 },
    { id: "NewMint", usdPrice: 2, liquidity: 10_000 },
    { id: "DeepMint", symbol: "DEEP", name: "Deep", liquidity: 1e6 },
  ],
};

// --- Bitcoin: one made-up seed, in every form a wallet might export ---
const seed = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1);
const account = (path: string, pub: number, priv: number) => HDKey.fromMasterSeed(seed, { public: pub, private: priv }).derive(path);
const xpub = account("m/44'/0'/0'", 0x0488b21e, 0x0488ade4);
const ypub = account("m/49'/0'/0'", 0x049d7cb2, 0x049d7878);
const zpub = account("m/84'/0'/0'", 0x04b24746, 0x04b2430c);
const BTC_KEYS = [
  xpub.publicExtendedKey, ypub.publicExtendedKey, ` ${zpub.publicExtendedKey} `,
  `wpkh([d34db33f/84'/0'/0']${xpub.publicExtendedKey}/0/*)#abcdefgh`, `sh(wpkh(${xpub.publicExtendedKey}/0/*))`, `pkh(${xpub.publicExtendedKey}/0/*)`,
  // All refused:
  `wsh(multi(1,${xpub.publicExtendedKey}))`, `xprv${"A".repeat(107)}`, `wpkh(zprv${"B".repeat(107)}/0/*)`, "nonsense", zpub.publicExtendedKey.slice(0, -1) + "1", "xpub123",
];
const BTC_PRICES = Array.from({ length: 30 }, (_, i) => [NOW - (30 - i) * 5_400_000, 90_000 + i * 100]);

// --- Hyperliquid ---
const perf = (n: number, start: number) => {
  const r = random(n + start);
  let v = start;
  let p = 0;
  const value: [number, string][] = [];
  const pnl: [number, string][] = [];
  for (let i = 0; i < n; i++) {
    const gain = (r() - 0.48) * 40;
    v += gain + (i === 5 ? 500 : 0); // a deposit
    p += gain;
    value.push([NOW - (n - i) * 6e5, v.toFixed(2)]);
    pnl.push([NOW - (n - i) * 6e5, p.toFixed(2)]);
  }
  return { accountValueHistory: value, pnlHistory: pnl, vlm: String(n * 1000.5) };
};
const PORTFOLIO = [["day", perf(20, 800)], ["week", perf(30, 600)], ["month", perf(1, 300)], ["allTime", { accountValueHistory: [], pnlHistory: [], vlm: "0.0" }], ["perpDay", {}]];
const position = (coin: string, szi: string, o: object = {}) => ({ position: { coin, szi, entryPx: "1400.5", positionValue: "552.1", unrealizedPnl: "-8.4", returnOnEquity: "-0.045", leverage: { value: 3 }, liquidationPx: "990.1", cumFunding: { sinceOpen: "-0.12" }, ...o } });
const STATE = { assetPositions: [position("ETH", "0.4"), position("BTC", "-0.01", { positionValue: "900", liquidationPx: null }), position("X", "0.0", { positionValue: "0.0" })] };

function fills() {
  const r = random(4242);
  const held: Record<string, number> = { BTC: 0, ETH: 0.5, SOL: 0 }; // ETH was already open
  const out: object[] = [];
  for (let i = 0; i < 260; i++) {
    const coin = ["BTC", "ETH", "SOL"][Math.floor(r() * 3)];
    const px = { BTC: 45_000, ETH: 1_400, SOL: 56 }[coin]! * (0.97 + r() * 0.06);
    const before = held[coin];
    const kind = r();
    // Close fully, flip to the other side, or add a little.
    const delta = before !== 0 && kind < 0.35 ? -before : before !== 0 && kind < 0.5 ? -before * 2.5 : (kind > 0.75 ? -1 : 1) * Number((r() + 0.1).toFixed(4));
    held[coin] = kind < 0.35 && before !== 0 ? 0 : before + delta;
    out.push({
      tid: 1000 + i, coin, side: delta > 0 ? "B" : "A", px: px.toFixed(2), sz: String(Math.abs(delta)), startPosition: String(before), time: NOW - (260 - Math.floor(i / 2) * 2) * 60_000,
      dir: delta > 0 ? "Open Long" : "Close Long", closedPnl: before * delta < 0 ? ((r() - 0.45) * 20).toFixed(3) : "0.0", fee: (r() * 0.2).toFixed(4), feeToken: i % 17 === 0 ? coin : "USDC",
    });
  }
  // Newest first. Pairs share a millisecond, and every third pair arrives the wrong way round.
  for (let i = 0; i + 1 < out.length; i += 6) [out[i], out[i + 1]] = [out[i + 1], out[i]];
  return out.reverse();
}
const FILLS = fills();
const ORDERS = [
  { oid: 1, coin: "BTC", side: "B", sz: "0.01", limitPx: "40000", triggerPx: "0.0", isTrigger: false, orderType: "Limit", reduceOnly: false, timestamp: NOW },
  { oid: 2, coin: "ETH", side: "A", sz: "0.4", limitPx: "1000", triggerPx: "1100.5", isTrigger: true, orderType: "Stop Market", reduceOnly: true, timestamp: NOW },
];
const FUNDING = [{ delta: { usdc: "-0.5" } }, { delta: { usdc: "1.25" } }];

/** Answers like the real services would, from the data above. `btc` gives the balance of an address. */
function serve(btc: (address: string) => { final_balance: number; n_tx: number }) {
  vi.stubGlobal("fetch", async (input: string, init?: { body?: string }) => {
    const url = String(input);
    const reply = () => {
      if (url.includes("/charts/")) return { data: { attributes: { points: CHART } } };
      if (url.includes("only_complex")) return { data: [], links: {} };
      if (url.includes("page=2")) return ZERION[1];
      if (url.includes("zerion")) return ZERION[0];
      if (url.includes("jup.ag")) return SOLANA.jupiter;
      if (url.includes("simple/price")) return { bitcoin: { usd: 98_500.5, usd_24h_change: -1.3 } };
      if (url.includes("market_chart")) return { prices: BTC_PRICES };
      if (url.includes("multiaddr")) return { addresses: new URL(url).searchParams.get("active")!.split("|").map((address) => ({ address, ...btc(address) })) };
      const { method, params } = JSON.parse(init?.body ?? "{}");
      if (method === "getBalance") return { result: { value: SOLANA.lamports } };
      if (method === "getProgramAccounts") return { result: SOLANA.stakes };
      if (method === "getTokenAccountsByOwner") return { result: SOLANA.tokens[params[1].programId.startsWith("TokenkegQ") ? 0 : 1] };
      throw new Error(`Unexpected request to ${url}`);
    };
    return Response.json(reply());
  });
}

async function record() {
  const bitcoin = [];
  for (const key of BTC_KEYS) {
    const asked: string[] = [];
    // Used: the 3rd and 20th address, which makes it look further, and one change address.
    const used: Record<string, number> = {};
    serve((a) => {
      const i = asked.push(a) - 1;
      if ([2, 19, 24].includes(i)) used[a] = 1000 + i * 77;
      return { final_balance: used[a] ?? 0, n_tx: a in used ? 2 : 0 };
    });
    const btc = await getBtcBalance({ label: "x", address: key }).catch(() => null);
    bitcoin.push({ key, asked, used, btc });
  }

  serve(() => ({ final_balance: 0, n_tx: 0 }));
  vi.stubEnv("ZERION_API_KEY", "made-up");
  vi.stubEnv("EVM_WALLETS", "Rabby:0xabc");
  vi.stubEnv("SOLANA_WALLETS", "Phantom:SoMeAddress");
  vi.stubEnv("BTC_XPUB", "");
  const wallets = await getPortfolio("1m");
  for (const k of ["EVM_WALLETS", "SOLANA_WALLETS"]) vi.stubEnv(k, "");
  const demo = { "1d": await getPortfolio("1d"), "1y": await getPortfolio("1y") };

  const parsed = parseFills(FILLS);
  return {
    zerion: { pages: ZERION, points: CHART },
    solana: SOLANA,
    wallets: { holdings: wallets.holdings, history: wallets.history, sources: wallets.sources },
    demo: Object.fromEntries(Object.entries(demo).map(([r, p]) => [r, { holdings: p.holdings, values: p.history.map((h) => h.v), sources: p.sources, demo: p.demo }])),
    bitcoin,
    hyperliquid: {
      portfolio: PORTFOLIO, state: STATE, fills: FILLS, orders: ORDERS, funding: FUNDING,
      want: { performance: parsePortfolio(PORTFOLIO), positions: parsePositions(STATE), fills: parsed, trades: tradesFrom(parsed), stats: tradeStats(tradesFrom(parsed)), orders: parseOrders(ORDERS), funding: fundingTotal(FUNDING) },
    },
  };
}

it("the TypeScript wallet code still gives the recorded answers", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const now = JSON.parse(JSON.stringify(await record()));
  if (process.env.UPDATE_GOLDEN || !existsSync(FILE)) writeFileSync(FILE, `${JSON.stringify(now)}\n`);
  expect(now).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
  expect(now.bitcoin.map((b: { btc: number | null }) => b.btc !== null)).toEqual([...Array(6).fill(true), ...Array(6).fill(false)]);
  expect(now.hyperliquid.want.trades.length).toBeGreaterThan(40);
});
