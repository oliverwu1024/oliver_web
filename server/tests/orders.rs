//! Orders, compared with answers recorded from TypeScript (`test/golden-orders.test.ts`).

mod common;

use common::same;
use desk_server::order::{self, Form, Record};
use desk_server::schwab::{parse_accounts, parse_quotes};
use desk_server::stocks::{local_stamp, position_rows, zoned};
use serde_json::{Value, json};

fn recorded() -> Value {
    serde_json::from_str(include_str!("../fixtures/orders.json")).expect("json")
}

fn all(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().expect("a list").iter()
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
                    let size = order::size(&d, ask.as_f64().expect("a price"));
                    same(&at, &f[3]["sizes"][i], &json!(size));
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
