//! Net worth, the radar, buy ideas and news against answers recorded from the
//! TypeScript version.

mod common;

use common::same;
use desk_server::ai::{cost_usd, sources_of, text_of};
use desk_server::candles::{History, Market};
use desk_server::context::shape;
use desk_server::fx::Display;
use desk_server::holdings::Portfolio;
use desk_server::hyperliquid;
use desk_server::insights::{self, Plan, Snapshot, Watched, parse_targets};
use desk_server::market::Candle;
use desk_server::news::{
    Followed, Story, Topic, fair_share, headlines_for_ai, merge, page, parse_google, parse_rss, split_stocks,
};
use desk_server::overview;
use desk_server::pages::{Bank, ideas_from, radar_page};
use desk_server::records::{Taken, record};
use desk_server::schedule::{Waiting, coming_up};
use desk_server::schwab::{Brokerage, parse_accounts};
use desk_server::text;
use desk_server::{alerts, briefs, chat, commands};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::sync::Arc;

fn golden() -> Value {
    serde_json::from_str(include_str!("../fixtures/desk.json")).expect("fixtures/desk.json is valid")
}

fn parse<T: DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).expect("recorded input has the expected shape")
}

fn list(v: &Value) -> &Vec<Value> {
    v.as_array().expect("a list")
}

fn snapshots(v: &Value) -> Vec<Snapshot> {
    let mut all: Vec<Snapshot> = parse(v);
    all.sort_by_key(|s| s.t);
    all
}

#[test]
fn radar_ideas_and_risk() {
    let g = golden();
    let bars: Value = serde_json::from_str(include_str!("../fixtures/golden.json")).expect("valid");
    for (i, s) in list(&g["scenarios"]).iter().enumerate() {
        let plan = Plan::new(insights::Inputs {
            crypto: parse::<Portfolio>(&s["crypto"]),
            cash_usd: s["cash"]["totalUsd"].as_f64().expect("total"),
            targets: parse_targets(s["targets"].as_str().expect("text")),
            snapshots: snapshots(&s["snapshots"]),
            watchlist: parse::<Vec<Watched>>(&s["watchlist"]),
            brokerage: parse::<Brokerage>(&s["brokerage"]),
            listed_stocks: Vec::new(),
        });
        let found = plan
            .wanted()
            .iter()
            .map(|(market, symbol)| {
                let id = format!("{}:{symbol}", market.word());
                let series = s["prices"][&id].as_str().ok_or(format!("No prices for {id}"))?;
                Ok(Arc::new(History { candles: parse(&bars["candles"][series]), source: String::new() }))
            })
            .collect();
        let d = plan.finish(found, g["now"].as_i64().expect("time"));
        let said = &s["telegram"];
        assert_eq!(said["/radar"], commands::radar_text(&d));
        for typed in ["1000", "$2,500.50", "", "99999999"] {
            assert_eq!(said[format!("/deploy {typed}").trim()], commands::deploy_text(&d, typed), "{i} {typed}");
        }
        assert_eq!(said["/alerts"], commands::alerts_text(&alerts::clean(&s["alerts"])));
        for (command, id, market) in [
            ("/price ETH", "crypto:ETH", Market::Crypto),
            ("/price stock VOO", "stock:VOO", Market::Stock),
            ("/price crypto LINK", "crypto:LINK", Market::Crypto),
        ] {
            let symbol = id.split_once(':').expect("a pair").1;
            let series = s["prices"][id].as_str().map(|n| parse::<Vec<Candle>>(&bars["candles"][n]));
            let got = series.and_then(|c| commands::price_text(symbol, market, &c));
            assert_eq!(said[command], got.unwrap_or(format!("I couldn't find a price for {symbol}.")), "{i} {command}");
        }
        let b = &g["briefs"];
        let buys = if i == 0 { parse(&b["buys"]) } else { Vec::new() };
        let bot: Option<hyperliquid::Snapshot> = parse(&b["bots"][i]);
        let now = g["now"].as_i64().expect("time") + i as i64 * 7 * 3_600_000;
        let context = shape(&d, &snapshots(&s["snapshots"]), now, &buys, &parse(&b["paid"]), bot.as_ref());
        same(&format!("{i} context"), &s["brief"]["context"], &json!(context));
        assert_eq!(said["/journal"], commands::journal_text(&buys, &parse(&s["journalPrices"])));
        let then = g["now"].as_i64().expect("time");
        let worth = shape(&d, &snapshots(&s["snapshots"]), then, &buys, &parse(&s["journalPrices"]), None);
        assert_eq!(said["/networth"], commands::networth_text(&worth));
        let asia = briefs::kind("asia").expect("a brief");
        let plain = briefs::plain(&asia.label, &context);
        for (field, got) in [("title", plain.title), ("body", plain.body), ("telegram", plain.telegram)] {
            assert_eq!(s["brief"]["plain"][field], got, "{i} {field}");
        }
        let asked = briefs::prompt(asia, &context, &[json!({ "headline": "h" })]).expect("text");
        let (start, rest) = asked.split_once("_json>").expect("the numbers");
        let (_, end) = rest.split_once("</port").expect("their end");
        assert_eq!(s["brief"]["asked"], format!("{start}_json>…</port{end}"));
        same(&format!("{i} failing"), &s["want"]["failing"], &json!(d.failing));
        same(&format!("{i} ideas"), &s["want"]["ideas"], &json!(ideas_from(&d)));
        let got = json!(radar_page(d, Display { currency: "USD".into(), per_usd: 1.0 }, true));
        for (field, want) in s["want"]["insights"].as_object().expect("fields") {
            same(&format!("{i} {field}"), want, &got[field]);
        }
    }
}

#[test]
fn net_worth() {
    let g = golden();
    let now = g["now"].as_i64().expect("time");
    for (i, s) in list(&g["scenarios"]).iter().enumerate() {
        for (currency, per_usd) in [("USD", 1.0), ("AUD", 1.5)] {
            let brokerage: Brokerage = parse(&s["brokerage"]);
            let got = overview::build(overview::Inputs {
                crypto: parse(&s["crypto"]),
                bank: Bank {
                    accounts: parse(&s["cash"]["accounts"]),
                    total_usd: s["cash"]["totalUsd"].as_f64().expect("total"),
                    problem: s["cash"]["error"].as_str().map(str::to_owned),
                },
                snapshots: snapshots(&s["snapshots"]),
                currency: currency.into(),
                per_usd,
                today: "2026-12-15".into(),
                yesterday: "2026-12-14".into(),
                order: json!({ "companies": ["KO"], "etfs": ["VOO"] }),
                coming: coming_up(now, &parse::<Vec<Waiting>>(&g["orders"]), brokerage.sign_in_expires),
                brokerage,
            });
            same(&format!("{i} {currency}"), &s["want"][currency.to_lowercase()], &json!(got));
        }
    }
}

#[test]
fn saving_every_six_hours() {
    let mut saved = Vec::new();
    for (i, step) in list(&golden()["records"]).iter().enumerate() {
        let taken = record(&mut saved, parse(&step[0]));
        assert_eq!(matches!(taken, Taken::Saved { .. }), step[1].is_array(), "{i}");
        if step[1].is_array() {
            same(&format!("record {i}"), &step[1], &json!(saved.iter().map(|s| s.t).collect::<Vec<_>>()));
        }
    }
}

#[test]
fn crypto_over_time() {
    for (i, s) in list(&golden()["scenarios"]).iter().enumerate() {
        for case in list(&s["want"]["cryptoHistory"]) {
            let mut p: Portfolio = parse(&s["crypto"]);
            p.range = parse(&case[0]);
            p.history = parse(&json!([{ "t": 1, "v": 2 }]));
            let got = overview::crypto_history(&p, &snapshots(&s["snapshots"]), "AUD", 1.5);
            same(&format!("{i} {}", case[0]), &case[1], &json!(got));
        }
    }
}

#[test]
fn schwab_accounts_are_exact_or_refused() {
    for (i, case) in list(&golden()["accounts"]).iter().enumerate() {
        same(&format!("account {i}"), &case["parsed"], &json!(parse_accounts(&case["body"])));
    }
}

#[test]
fn schwab_start_of_day_value_needs_every_account() {
    let acct = |now: f64, start: Option<f64>| {
        let mut a = json!({ "securitiesAccount": { "positions": [], "currentBalances": { "liquidationValue": now } } });
        if let Some(s) = start {
            a["securitiesAccount"]["initialBalances"] = json!({ "liquidationValue": s });
        }
        a
    };
    let both = parse_accounts(&json!([acct(1000.0, Some(1010.0)), acct(10.0, Some(9.0))])).expect("parses");
    assert!((both.start_usd.expect("both accounts said") - 1019.0).abs() < 1e-9);
    assert!((both.total_usd - 1010.0).abs() < 1e-9);
    // One account without it: unknown, never a partial sum.
    assert_eq!(parse_accounts(&json!([acct(1000.0, Some(1010.0)), acct(10.0, None)])).expect("parses").start_usd, None);
}

#[test]
fn news_stories() {
    let g = golden();
    let n = &g["news"];
    let followed: Vec<Followed> = parse(&n["followed"]);
    let xml = |part: &str| {
        let found = list(&n["feeds"]).iter().find(|f| f[0].as_str() == Some(part));
        found.and_then(|f| f[1].as_str()).expect("feed")
    };
    let about = |symbol: &str, topic: Topic| -> Vec<Story> {
        let part =
            if topic == Topic::Crypto { format!("s={symbol}-USD") } else { format!("s={}", symbol.replace('.', "-")) };
        let found = parse_rss(xml(&part), "Yahoo Finance", topic);
        found.into_iter().map(|s| Story { assets: vec![symbol.to_owned()], ..s }).collect()
    };
    let feeds = vec![
        parse_rss(xml("decrypt.co"), "Decrypt", Topic::Crypto),
        parse_rss(xml("cointelegraph.com"), "Cointelegraph", Topic::Crypto),
        parse_rss(xml("theblock.co"), "The Block", Topic::Crypto),
        parse_rss(xml("id=10000664"), "CNBC", Topic::Markets),
        parse_rss(xml("dowjones"), "MarketWatch", Topic::Markets),
        parse_rss(xml("federalreserve"), "Federal Reserve", Topic::Markets),
        about("BTC", Topic::Crypto),
        about("NVDA", Topic::Markets),
        about("BRK.B", Topic::Markets),
        parse_google(xml("news.google.com"), "HYPE"),
        parse_google(xml("news.google.com"), "USDC"),
        parse_google(xml("news.google.com"), "USDT"),
    ];
    let merged = merge(feeds, &followed, g["now"].as_i64().expect("time"), 72);
    same("merged", &n["merged"], &json!(merged));
    same("shared", &n["shared"], &json!(fair_share(&merged, 12)));
    same("page", &n["page"], &json!(page(merged, &followed)));
}

#[test]
fn numbers_as_text() {
    let g = golden();
    let check = |name: &str, write: &dyn Fn(f64) -> String| {
        for case in list(&g[name]) {
            let v = case[0].as_f64().expect("number");
            assert_eq!(case[1].as_str(), Some(write(v).as_str()), "{name} {v}");
        }
    };
    check("money", &text::money);
    check("prices", &text::price);
    check("fixed", &|v| text::fixed(v, 1));
}

#[test]
fn what_claude_wrote_and_read() {
    let g = golden();
    let b = &g["briefs"];
    for r in list(&b["replies"]) {
        let got = briefs::split(r[0].as_str().expect("text"), "Usual");
        same("reply", &r[1], &json!({ "title": got.title, "body": got.body, "telegram": got.telegram }));
    }
    let blocks = list(&b["content"]["blocks"]);
    assert_eq!(b["content"]["text"], text_of(blocks));
    same("sources", &b["content"]["sources"], &json!(sources_of(blocks)));
    for s in list(&b["spent"]) {
        same("spent", &s[1], &json!(cost_usd(&s[0])));
    }
    for (i, m) in list(&b["mixes"]).iter().enumerate() {
        let text = |v: &Value| v.as_str().expect("text").to_owned();
        let held: Vec<(String, f64, bool)> =
            list(&m["held"]).iter().map(|h| (text(&h["symbol"]), parse(&h["valueUsd"]), parse(&h["etf"]))).collect();
        let held: Vec<(&str, f64, bool)> = held.iter().map(|(s, v, e)| (s.as_str(), *v, *e)).collect();
        let followed: Vec<(&str, &str)> = list(&m["followed"])
            .iter()
            .map(|f| (f["symbol"].as_str().expect("text"), f["name"].as_str().expect("text")))
            .collect();
        let split = split_stocks(&held, &followed);
        same(&format!("{i} split"), &m["split"], &json!({ "companies": split.companies, "etfs": split.etfs }));
        let stories: Vec<Story> = parse(&m["stories"]);
        let got = headlines_for_ai(&stories, parse(&m["share"]), &split);
        same(&format!("{i} headlines"), &m["want"], &json!(got));
        let hidden: Vec<&str> = stories.iter().filter(|s| s.display_only).map(|s| s.url.as_str()).collect();
        assert!(got.iter().all(|h| !hidden.contains(&h["url"].as_str().expect("link"))));
    }
}

#[test]
fn what_the_telegram_bot_says() {
    let g = golden();
    let t = &g["telegram"];
    assert_eq!(t["help"], commands::help());
    for u in list(&t["updates"]) {
        assert_eq!(u[1], json!(commands::owner_text(&u[0], "42")), "{}", u[0]);
    }
    for talk in list(&t["talks"]) {
        same("talk", &talk[1], &json!(chat::messages(&parse::<Vec<chat::Turn>>(&talk[0]))));
    }
    for b in list(&t["bots"]) {
        assert_eq!(b[1], commands::bot_text(&parse(&b[0])));
    }
    let merged: Vec<Story> = parse(&g["news"]["merged"]);
    assert_eq!(t["news"][0], commands::news_text(&fair_share(&merged, 10), false));
    let odd = |s: &Story| Story { title: "[x] y".into(), url: "https://x.test/(a)".into(), ..s.clone() };
    let odd: Vec<Story> = merged.iter().take(3).map(odd).collect();
    assert_eq!(t["news"][1], commands::news_text(&odd.iter().collect::<Vec<_>>(), true));
    assert_eq!(t["news"][2], commands::news_text(&[], true));
    let bars: Value = serde_json::from_str(include_str!("../fixtures/golden.json")).expect("valid");
    for row in list(&t["technicals"]) {
        let candles: Vec<Candle> = parse(&bars["candles"][row[0].as_str().expect("name")]);
        let got = chat::technicals(&candles, parse(&row[1]));
        same(&format!("{} {}", row[0], row[1]), &row[2], &json!(got));
    }
}

/// The same cases as `lib/analysis/load.test.ts`.
#[test]
fn every_stock_counts_and_a_sold_one_is_still_a_stock() {
    let position = |symbol: &str, value: f64| json!({ "symbol": symbol, "name": symbol, "assetType": "EQUITY", "qty": 1, "avgUsd": 1, "valueUsd": value, "dayChangeUsd": 0, "chartable": true });
    let coin = json!({
        "id": "", "symbol": "JUNK", "name": "JUNK", "chain": "x", "walletLabel": "w", "kind": "wallet", "quantity": 1,
        "price": 3, "value": 3, "change24hAbs": null, "change24hPct": null,
    });
    let mut crypto: Portfolio = parse(&list(&golden()["scenarios"])[0]["crypto"]);
    crypto.holdings = vec![parse(&coin)];
    let account = json!({ "positions": [position("TINY", 3.0)], "cashUsd": 0, "totalUsd": 3 });
    let plan = Plan::new(insights::Inputs {
        crypto,
        cash_usd: 0.0,
        targets: ["QQQ", "SOLDCO", "LINK"].map(|s| (s.to_owned(), 30.0)).to_vec(),
        snapshots: Vec::new(),
        watchlist: Vec::new(),
        brokerage: parse(&json!({ "data": account, "status": "ok", "signInExpires": null })),
        listed_stocks: vec!["SOLDCO".into()],
    });
    let wanted: Vec<String> = plan.wanted().iter().map(|(m, s)| format!("{}:{s}", m.word())).collect();
    for want in ["stock:TINY", "stock:QQQ", "stock:SOLDCO", "crypto:LINK"] {
        assert!(wanted.iter().any(|w| w == want), "{want} in {wanted:?}");
    }
    assert!(!wanted.iter().any(|w| w.contains("JUNK")));
}

#[test]
fn sonnet_costs_half_of_opus_and_searches_cost_the_same() {
    use desk_server::ai::Model;
    let used = json!({ "input_tokens": 1_000_000, "output_tokens": 100_000, "cache_creation_input_tokens": 200_000, "cache_read_input_tokens": 500_000 });
    assert_eq!(Model::Opus.cost_usd(&used), 4.0 + 2.0 + 1.0 + 0.1);
    assert_eq!(Model::Sonnet.cost_usd(&used), 2.0 + 1.0 + 0.5 + 0.05);
    let searched = json!({ "server_tool_use": { "web_search_requests": 3 } });
    assert_eq!(Model::Sonnet.cost_usd(&searched), Model::Opus.cost_usd(&searched));
    assert_eq!((Model::Opus.id(), Model::Sonnet.id()), ("claude-opus-5-5", "claude-sonnet-5-5"));
}

#[test]
fn search_problems_are_logged_by_code_only() {
    let search = |id: &str| json!({ "type": "server_tool_use", "id": id, "name": "web_search", "input": { "query": "Nikkei today" } });
    let fine = [search("a"), json!({ "type": "web_search_tool_result", "tool_use_id": "a", "content": [] })];
    assert_eq!(briefs::search_report(&fine), "1 web searches, all fine");
    let broken = [
        search("a"),
        json!({ "type": "web_search_tool_result", "tool_use_id": "a", "content": { "type": "web_search_tool_result_error", "error_code": "max_uses_exceeded" } }),
        json!({ "type": "code_execution_tool_result", "tool_use_id": "b", "content": { "type": "code_execution_result", "return_code": 1, "stdout": "", "stderr": "Nikkei: ToolError max_uses_exceeded", "content": [] } }),
        json!({ "type": "bash_code_execution_tool_result", "tool_use_id": "c", "content": { "type": "bash_code_execution_result", "return_code": 2, "stdout": "", "stderr": "something private", "content": [] } }),
        json!({ "type": "text", "text": "no change" }),
    ];
    let said = briefs::search_report(&broken);
    assert_eq!(
        said,
        "1 web searches, problems: web_search: max_uses_exceeded, search script failed: max_uses_exceeded, search script failed: other error"
    );
    assert!(!said.contains("Nikkei") && !said.contains("private"));
}
