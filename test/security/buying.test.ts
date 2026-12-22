import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * Only the Rust server buys (server/tests/buying.rs tests how). These read the
 * code itself, so a later change can't quietly add another way to buy.
 */

it("the site has no code that buys, and only passes on what the owner confirmed", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx|mjs)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []));
  const all = ["app", "desk", "lib", "worker"].flatMap(files).map((f) => ({ f, src: readFileSync(f, "utf8").replace(/^import type .*$/gm, "") }));
  const using = (re: RegExp) => all.filter((x) => re.test(x.src)).map((x) => x.f).sort();
  expect(using(/schwabapi\.com|placeBuy|submitOrder|addScheduled|takeScheduled|cancelAtSchwab|"SELL"/)).toEqual([]);
  expect(using(/\("orders", \{/)).toEqual(["desk/OrderList.tsx", "desk/pages/Buy.tsx", "desk/pages/Orders.tsx"]); // the only screens that send orders or cancel them: the Buy page, the Stocks page, and the Confirm under an order list
  expect(using(/\/api\/desk\//)).toEqual(["desk/source.ts", "lib/desk/rust-jobs.ts", "lib/desk/rust-pages.ts", "lib/desk/rust-stocks.ts"]); // no job, bot or AI code calls the desk's addresses
  expect(using(/from "[./@a-z]*\/source"/)).toEqual(["desk/store.ts"]); // and the screens only send through the store

  // Work is handed to the Rust server at three addresses. Orders aren't among them, and names outside the list go nowhere.
  const handed = all.find((x) => x.f === "lib/desk/rust-jobs.ts")!.src;
  expect([...handed.matchAll(/`?["`](\/api\/[^"`]*)/g)].map((m) => m[1])).toEqual(["/api/jobs/${job}", "/api/desk/act/${name}", "/api/telegram/handle"]);
  expect(handed.match(/const RUST_CHANGES = \[(.*)\];/)![1]).not.toMatch(/order|schwab|buy|cancel/i);
  // Pages are only read from there.
  const pages = all.find((x) => x.f === "lib/desk/rust-pages.ts")!.src;
  expect(pages.match(/const PAGES = \[(.*)\];/)![1]).not.toMatch(/act|check|refresh/);
  expect([...pages.matchAll(/call\([^;]*method: "\w+"/g)].map((m) => m[0])).toEqual(['call("/api/desk/refresh", { method: "POST"']);
  expect(pages).toMatch(/req\.method !== "GET"/);
  // Rust is asked to buy in one place, reached from the desk's own order address, which checks the owner and the origin first.
  expect(using(/orderInRust/)).toEqual(["app/api/desk/orders/route.ts", "lib/desk/rust-stocks.ts"]);
  const stocks = all.find((x) => x.f === "lib/desk/rust-stocks.ts")!.src;
  expect([...new Set([...stocks.matchAll(/post(?:<[^(]*>)?\([`"]([^`"]*)/g)].map((m) => m[1]))]).toEqual(["/api/schwab/start", "/api/schwab/finish", "/api/schwab/disconnect", "/api/desk/orders"]);
});

it("in Rust too, only what the owner confirmed can reach the code that buys", () => {
  const rust = readdirSync("server/src").map((f) => ({ f, src: readFileSync(join("server/src", f), "utf8").replace(/^\s*\/\/.*$/gm, "") }));
  const using = (re: RegExp) => rust.filter((x) => re.test(x.src)).map((x) => x.f).sort();
  const src = (f: string) => rust.find((x) => x.f === f)!.src;
  expect(using(/place_buy\(/)).toEqual(["buying.rs", "place.rs"]);
  expect(src("buying.rs").match(/place_buy\(/g)).toHaveLength(1); // in submit
  expect(src("buying.rs").match(/ submit\(/g)).toHaveLength(4); // itself, confirm, the owner's scheduled list, and the owner's confirmed order list
  expect(src("buying.rs").match(/add_scheduled\(/g)).toHaveLength(2); // itself and confirm
  for (const step of ["review", "confirm", "cancel", "cancel_scheduled", "run_scheduled", "confirm_list", "stop_list", "run_list"]) expect(using(new RegExp(`buying::${step}\\(`)), step).toEqual(["web.rs"]);
  // An order list starts only from the owner's Confirm, reached from the desk's order address, by its id.
  expect(src("web.rs")).toMatch(/"list-confirm" => buying::confirm_list\(&app, &x\.id, now\)/);
  // The bot may only look. Nothing Claude can reach mentions buying at all.
  expect([...src("commands.rs").matchAll(/buying::(\w+)/g)].map((m) => m[1])).toEqual(["scheduled", "sync"]);
  for (const f of ["ai.rs", "chat.rs", "order_list.rs", "briefs.rs", "context.rs", "jobs.rs", "alerts.rs", "changes.rs"]) expect(src(f), f).not.toMatch(/buying|place::|place_buy|submit\(|confirm_list/);
  // Saved chats only look at how their lists are going, to decide whether one may be deleted.
  expect([...new Set([...src("chats.rs").matchAll(/buying::(\w+)/g)].map((m) => m[1]))].sort()).toEqual(["order_list", "orders"]);
  // What Claude can reach for an order list only checks it and keeps it for the owner.
  expect([...src("order_list.rs").matchAll(/schwab::(\w+)/g)].map((m) => m[1]).sort()).toEqual(["brokerage", "get", "get", "get", "sign_in_expiry"]);
  expect([...src("order_list.rs").matchAll(/store\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(["read", "read", "read", "write", "write"]);
  // One program address for Schwab. Everything outside place.rs reads, signs in, or asks for a check that buys nothing.
  expect(using(/api\.schwabapi\.com/)).toEqual(["schwab.rs"]);
  expect([...src("schwab.rs").matchAll(/\.post\(/g)]).toHaveLength(2);
  expect(src("schwab.rs")).toMatch(/\/v1\/oauth\/token/);
  expect(src("schwab.rs")).toMatch(/\{hash\}\/previewOrder"/);
  expect(src("schwab.rs")).not.toMatch(/\{hash\}\/orders|\.(put|delete|patch)\(/);
  expect(using(/"SELL/)).toEqual([]);
  expect(using(/retry::never/)).toEqual(["place.rs"]); // an order is never repeated by the connection itself
});
