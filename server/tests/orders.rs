//! Orders, compared with answers recorded from TypeScript (`test/golden-orders.test.ts`).

mod common;

use common::same;
use desk_server::buying::{Scheduled, set_aside, set_aside_on};
use desk_server::order::{self, Form, Record};
use desk_server::order_list;
use desk_server::schwab::{parse_accounts, parse_quotes};
use desk_server::stocks::{local_stamp, position_rows, zoned};
use serde_json::{Value, json};

fn recorded() -> Value {
    serde_json::from_str(include_str!("../fixtures/orders.json")).expect("json")
}

fn all(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().expect("a list").iter()
}

fn dollars(size: f64) -> order::Draft {
    let form = Form::read(&json!({ "symbol": "LQD", "type": "MARKET", "by": "usd", "size": size.to_string() }));
    order::parse_draft(&form, None).expect("a draft")
}

/// Prices from Schwab previews on 2026-12-19: 0.0096 LQD and 0.0344 WQTM were refused as under $1.
#[test]
fn small_dollar_orders_reach_schwabs_minimum() {
    let at = |size, ask, last| {
        let s = order::size(&dollars(size), ask, Some(last));
        (s.shares, s.topped_up)
    };
    assert_eq!(at(1.0, 103.35, 103.3499), (0.0097, true));
    assert_eq!(at(1.0, 29.0, 28.42), (0.0352, true));
    assert_eq!(at(1.0, 100.3, 100.2984), (0.01, true));
    assert_eq!(at(6.0, 103.35, 103.3499), (0.058, false));
    assert_eq!(at(1.0, 0.5, 0.5), (2.0, false));
    let bumped = order::size(&dollars(1.0), 103.35, Some(103.3499)).one_more();
    assert_eq!((bumped.shares, bumped.amount_usd, bumped.topped_up), (0.0098, 1.01, true));
    let refusal = "This order cannot be accepted.  Buy notional/Fractional orders can only be placed with minimum of $1 and out to two decimal places.";
    assert!(order::under_smallest(&[refusal.to_owned()]));
    assert!(!order::under_smallest(&["Insufficient funds".to_owned()]));
}

#[test]
fn what_scheduled_orders_set_aside() {
    let g = recorded();
    let list: Vec<Scheduled> = serde_json::from_value(g["scheduled"].clone()).expect("scheduled orders");
    assert_eq!(json!(set_aside(&list)), g["setAside"][0]);
    for pair in all(&g["setAside"]).skip(1) {
        let t = pair[0].as_i64().expect("a time");
        same(&pair.to_string(), &pair[1], &json!(set_aside_on(&list, t)));
    }
    // Read and written back the same, so the site and this server can share the list.
    same("scheduled", &g["scheduled"], &json!(list));
}

#[test]
fn forms_sizes_and_what_is_sent() {
    let g = recorded();
    for f in all(&g["forms"]) {
        let (form, want) = (&f[0], &f[2]);
        let at = form.to_string();
        match order::parse_draft(&Form::read(form), f[1].as_i64()) {
            Err(why) => assert_eq!(want, why, "{at}"),
            Ok(d) => {
                same(&at, want, &json!(d));
                assert_eq!(f[3]["text"], order::describe(&d), "{at}");
                for (i, ask) in all(&g["asks"]).enumerate() {
                    let ask = ask.as_f64().expect("a price");
                    let size = order::size(&d, ask, None);
                    same(&at, &f[3]["sizes"][i], &json!(size));
                    same(&at, &f[3]["lowSizes"][i], &json!(order::size(&d, ask, Some(ask * 0.97))));
                    let sent = json!(order::buy(&d, size.shares));
                    same(&at, &f[3]["orders"][i], &sent);
                    assert_eq!(f[3]["orders"][i].to_string(), sent.to_string(), "to the letter");
                }
            }
        }
    }
    for s in all(&g["symbols"]) {
        assert_eq!(s[1], json!(order::parse_symbol(s[0].as_str().expect("text"))), "{s}");
    }
}

#[test]
fn replies_from_schwab() {
    let g = recorded();
    for r in all(&g["replies"]) {
        same(&r[0].to_string(), &r[1], &json!(order::read_order(&r[0])));
    }
    for p in all(&g["previews"]) {
        let status = p[0].as_u64().and_then(|s| u16::try_from(s).ok()).expect("a status");
        let v = order::read_preview(status, &p[1]);
        let verdict = if v.accepted { "accepted" } else { "refused" };
        same(&p[1].to_string(), &p[2], &json!({ "verdict": verdict, "messages": v.messages }));
        same(&p[1].to_string(), &p[3], &order::redact(&p[1]));
    }
    let now = g["now"].as_i64().expect("a time");
    for c in all(&g["calendars"]) {
        same(&c[0].to_string(), &c[1], &json!(order::regular_session(&c[0])));
        assert_eq!(c[2], order::open_now(&c[0], now), "{}", c[0]);
    }
    for p in all(&g["prices"]) {
        same(&p.to_string(), &p[1], &json!(order::ask_price(&g["quotes"], p[0].as_str().expect("text"))));
        same(&p.to_string(), &p[2], &json!(order::last_price(&g["quotes"], p[0].as_str().expect("text"))));
    }
}

#[test]
fn limits_and_positions() {
    let g = recorded();
    let orders: Vec<Record> = serde_json::from_value(g["orders"].clone()).expect("orders");
    same("saved and read again", &g["orders"], &json!(orders));
    for s in all(&g["spent"]) {
        same("spent", &s[1], &json!(order::spent_today(&orders, s[0].as_i64().expect("a time"))));
    }
    same("reserved", &g["reserved"], &json!(order::reserved(&orders)));
    let account = parse_accounts(&g["accounts"]).expect("accounts");
    same("rows", &g["rows"], &json!(position_rows(Some(&account), &parse_quotes(&g["quotes"]))));
    for s in all(&g["stamps"]) {
        let typed = s[0].as_str().expect("text");
        let t = zoned(typed);
        assert_eq!(s[1], json!(t), "{s}");
        assert!(t.is_none_or(|t| local_stamp(t) == typed));
    }
}

/// What Claude sends for an order list is checked line by line.
#[test]
fn order_lists_are_read_carefully() {
    let asked = order_list::read(&json!({
        "orders": [
            { "symbol": "voo", "usd": 6 }, { "symbol": "VOO", "usd": 2.5 }, { "symbol": "brk.b", "usd": 2 },
            { "symbol": "ANTHROPIC INC", "usd": 2 }, { "symbol": "SCHD", "usd": 0.99 }, { "symbol": "LQD", "usd": 1.005 },
        ],
        "rest_to": "qqq",
    }))
    .expect("read");
    let lines: Vec<(&str, f64)> = asked.lines.iter().map(|l| (l.symbol.as_str(), l.usd)).collect();
    assert_eq!(lines, [("VOO", 8.5), ("BRK.B", 2.0)], "the same ticker twice is added up");
    let out: Vec<&str> = asked.left_out.iter().map(|(s, _)| s.as_str()).collect();
    assert_eq!(out, ["ANTHROPIC INC", "SCHD", "LQD"]);
    assert_eq!(asked.rest_to.as_deref(), Some("QQQ"));

    let many: Vec<Value> = (0..26).map(|_| json!({ "symbol": "VOO", "usd": 1 })).collect();
    assert!(order_list::read(&json!({ "orders": many })).is_err_and(|e| e.contains("up to 25")));
    assert!(order_list::read(&json!({ "orders": [] })).is_err());
    assert!(
        order_list::read(&json!({ "orders": [{ "symbol": "VOO", "usd": 1 }], "rest_to": "not a ticker" })).is_err()
    );
    let sent = order_list::draft("VOO", 6.0);
    assert_eq!((sent.r#type, sent.by, sent.run_at, sent.limit_usd), (order::Type::Market, order::By::Usd, None, None));
}
