//! Alerts and Telegram messages against answers recorded from the TypeScript version.

mod common;

use axum::extract::State as Shared;
use axum::http::StatusCode;
use axum::{Json, Router, routing::post};
use common::same;
use desk_server::alerts::{self, BotState, Input, Scored, State, evaluate, evaluate_bot, loans};
use desk_server::holdings::Holding;
use desk_server::hyperliquid::Position;
use desk_server::schwab::parse_history;
use desk_server::telegram::{Link, Telegram, html, split};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

fn golden() -> Value {
    serde_json::from_str(include_str!("../fixtures/alerts.json")).expect("fixtures/alerts.json is valid")
}

fn parse<T: DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).expect("recorded input has the expected shape")
}

fn list(v: &Value) -> &Vec<Value> {
    v.as_array().expect("a list")
}

fn entries<T: FromIterator<(String, f64)>>(v: &Value) -> T {
    v.as_object().expect("an object").iter().map(|(k, v)| (k.clone(), v.as_f64().expect("a number"))).collect()
}

#[test]
fn weeks_of_hourly_checks() {
    for (i, run) in list(&golden()["alerts"]).iter().enumerate() {
        let settings = alerts::clean(&run["settings"]);
        let mut state = State::default();
        for (n, step) in list(&run["steps"]).iter().enumerate() {
            let x = &step["input"];
            let scored = |r: &Value| Scored {
                key: parse(&r["key"]),
                market: parse(&r["market"]),
                score: parse(&r["score"]),
                price: parse(&r["price"]),
                level: r["levels"].get(0).map(|l| (parse(&l["price"]), parse(&l["distancePct"]))),
                flags: parse(&r["flags"]),
                change7d_pct: parse(&r["change7dPct"]),
            };
            let input = Input {
                scored: list(&x["insights"]["radar"]).iter().map(scored).collect(),
                loans: parse(&x["insights"]["loans"]),
                failing: parse(&x["insights"]["sourcesFailing"]),
                sign_in_expires: parse(&x["insights"]["schwabExpires"]),
                stable_prices: entries(&x["stablePrices"]),
                level_prices: entries(&x["levelPrices"]),
                month: parse(&x["spend"]["month"]),
                spent_usd: parse(&x["spend"]["usd"]),
                budget_usd: parse(&x["spend"]["budget"]),
            };
            let got = evaluate(&input, &settings, &state, step["now"].as_i64().expect("time"));
            same(&format!("{i}.{n} alerts"), &step["want"]["alerts"], &json!(got.alerts));
            same(&format!("{i}.{n} state"), &step["want"]["state"], &json!(got.state));
            same(&format!("{i}.{n} fired"), &step["want"]["firedLevels"], &json!(got.fired));
            state = got.state;
        }
    }
}

#[test]
fn the_trading_bot() {
    for (i, run) in list(&golden()["bot"]).iter().enumerate() {
        let settings = alerts::clean(&run["settings"]);
        let mut state = BotState::default();
        for (n, step) in list(&run["steps"]).iter().enumerate() {
            let positions: Vec<Position> = parse(&step["positions"]);
            let (texts, next) = evaluate_bot(
                parse(&step["accountUsd"]),
                parse(&step["day"]["returnPct"]),
                parse(&step["day"]["pnlUsd"]),
                &positions,
                &settings,
                &state,
                step["now"].as_i64().expect("time"),
            );
            same(&format!("{i}.{n}"), &step["want"], &json!({ "texts": texts, "state": next }));
            state = next;
        }
    }
}

#[test]
fn loans_messages_and_bars() {
    let g = golden();
    same("loans", &g["loans"]["want"], &json!(loans(&parse::<Vec<Holding>>(&g["loans"]["holdings"]))));
    for m in list(&g["messages"]) {
        assert_eq!(html(m[0].as_str().expect("text")), m[1]);
    }
    for m in list(&g["parts"]) {
        same("parts", &m[1], &json!(split(m[0].as_str().expect("text"), 20)));
    }
    for h in list(&g["histories"]) {
        same("bars", &h["want"], &json!(parse_history(&h["body"])));
    }
}

type Seen = Arc<Mutex<Vec<Value>>>;

/// Refuses anything formatted that mentions "odd", like Telegram does with formatting it can't read.
async fn pretend(Shared(seen): Shared<Seen>, Json(body): Json<Value>) -> (StatusCode, Json<Value>) {
    let odd = body["parse_mode"] == "HTML" && body["text"].as_str().is_some_and(|t| t.contains("odd"));
    seen.lock().expect("lock").push(body);
    if odd {
        return (StatusCode::BAD_REQUEST, Json(json!({ "description": "can't parse entities" })));
    }
    (StatusCode::OK, Json(json!({ "ok": true })))
}

#[tokio::test]
async fn messages_go_to_the_owner_only_and_errors_hide_the_token() {
    let seen = Seen::default();
    let app = Router::new().route("/botmade-up-token/sendMessage", post(pretend)).with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let host = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(async move { axum::serve(listener, app).await });

    let http = reqwest::Client::new();
    for owner in ["", "@someone", "12 34", "-100"] {
        assert!(Telegram::new(http.clone(), "made-up-token".into(), owner.into()).is_none(), "{owner}");
    }
    let mut t = Telegram::new(http, "made-up-token".into(), "42".into()).expect("a plain number");
    t.host = host;
    let long = format!("**Hi** <you>\n{}", "x".repeat(3_499));
    t.send(&long, true, Some(Link { text: "Open", path: "/desk" })).await.expect("sent");
    t.send("**odd**", false, None).await.expect("sent plain");
    let seen = seen.lock().expect("lock").clone();
    assert_eq!(seen.len(), 4);
    assert!(seen.iter().all(|m| m["chat_id"] == "42"));
    assert_eq!((&seen[0]["text"], &seen[0]["disable_notification"]), (&json!("<b>Hi</b> &lt;you&gt;"), &json!(true)));
    assert!(seen[0].get("reply_markup").is_none());
    assert_eq!(seen[1]["reply_markup"]["inline_keyboard"][0][0]["url"], "https://oliverwu1024.dev/desk");
    assert_eq!((&seen[3]["text"], seen[3].get("parse_mode")), (&json!("**odd**"), None));

    t.host = "http://127.0.0.1:1".into();
    let e = t.send("hi", false, None).await.expect_err("nobody there").to_string();
    assert_eq!(e, "Telegram sendMessage: network error");
}
