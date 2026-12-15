//! Net worth, the radar, buy ideas and news against answers recorded from the
//! TypeScript version.

mod common;

use common::same;
use desk_server::candles::History;
use desk_server::fx::Display;
use desk_server::holdings::Portfolio;
use desk_server::insights::{self, Plan, Snapshot, Watched, parse_targets};
use desk_server::news::{Followed, Story, Topic, fair_share, merge, page, parse_google, parse_rss};
use desk_server::overview;
use desk_server::pages::{Bank, ideas_from, radar_page};
use desk_server::schedule::{Waiting, coming_up};
use desk_server::schwab::{Brokerage, parse_accounts};
use desk_server::text;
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
    all.sort_by(|a, b| a.date.cmp(&b.date));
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
                coming: coming_up(now, &parse::<Vec<Waiting>>(&g["orders"]), brokerage.sign_in_expires),
                brokerage,
            });
            same(&format!("{i} {currency}"), &s["want"][currency.to_lowercase()], &json!(got));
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
        about("BTC", Topic::Crypto),
        about("NVDA", Topic::Markets),
        about("BRK.B", Topic::Markets),
        parse_google(xml("news.google.com"), "HYPE"),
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
