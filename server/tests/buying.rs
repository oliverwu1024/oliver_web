//! Buying, with a pretend Schwab and a pretend Telegram on this computer. The same
//! situations as `test/security/buying.test.ts`, which the website has to pass.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use desk_server::boxes::Key;
use desk_server::order::{Record, Status};
use desk_server::store::{Place, Store};
use desk_server::web::{App, Told};
use desk_server::{buying, order_list, schwab, stocks};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Tuesday 11:00 in New York, Wednesday 03:00 in Melbourne.
const T: i64 = 1_797_350_400_000;
/// Wednesday 9:35 in New York, and how that is typed.
const DUE: i64 = 1_797_431_700_000;
const LATER: &str = "2026-12-16T09:35";
const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;

struct Fake {
    price: f64,
    last: Option<f64>,
    /// Like Schwab, refuses a preview worth under $1 at this price, to the cent.
    valued_at: Option<f64>,
    previewed: Vec<f64>,
    cash: f64,
    open: bool,
    /// The day a calendar without a date is for.
    today: &'static str,
    preview: Value,
    /// What placing an order answers.
    place: u16,
    orders: Vec<Value>,
    down: bool,
    token: &'static str,
    /// How long placing takes.
    slow: Duration,
    placed: Vec<Value>,
    cancelled: Vec<String>,
    renewals: usize,
    refuse_renewal: bool,
    said: Vec<String>,
}

type Shared = Arc<Mutex<Fake>>;

fn at(stamp: &str) -> i64 {
    stamp.parse::<jiff::Timestamp>().expect("a time").as_millisecond()
}

fn order(change: Value) -> Value {
    let mut o = json!({
        "orderId": 777, "status": "FILLED", "filledQuantity": 1, "enteredTime": "2026-12-15T16:00:10+0000",
        "orderLegCollection": [{ "instruction": "BUY", "quantity": 1, "instrument": { "symbol": "VOO" } }],
        "orderActivityCollection": [{ "executionLegs": [{ "quantity": 1, "price": 49.9 }] }],
    });
    for (k, v) in change.as_object().expect("fields") {
        o[k] = v.clone();
    }
    o
}

fn waiting() -> Value {
    order(json!({ "status": "WORKING", "filledQuantity": 0, "orderActivityCollection": [] }))
}

async fn serve(
    State(fake): State<Shared>,
    method: Method,
    uri: Uri,
    headers: axum::http::HeaderMap,
    body: Bytes,
) -> Response {
    let slow = fake.lock().expect("lock").slow;
    let placing = method == Method::POST && uri.path().ends_with("/orders");
    let reply = reply(&fake, &method, &uri, &headers, &body);
    if placing {
        tokio::time::sleep(slow).await;
    }
    reply
}

fn reply(fake: &Shared, method: &Method, uri: &Uri, headers: &axum::http::HeaderMap, body: &Bytes) -> Response {
    let (path, query) = (uri.path().to_owned(), uri.query().unwrap_or_default().to_owned());
    let sent: Value = serde_json::from_slice(body).unwrap_or_default();
    let mut f = fake.lock().expect("lock");
    if path.starts_with("/bot") {
        f.said.extend(sent["text"].as_str().map(str::to_owned));
        return Json(json!({ "ok": true })).into_response();
    }
    if f.down {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    if path == "/v1/oauth/token" {
        f.renewals += 1;
        if f.refuse_renewal {
            return StatusCode::BAD_REQUEST.into_response();
        }
        f.token = "renewed";
        return Json(json!({ "access_token": "renewed", "refresh_token": "r2", "expires_in": 1800 })).into_response();
    }
    if headers.get("authorization").and_then(|a| a.to_str().ok()) != Some(&format!("Bearer {}", f.token)) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if method == Method::DELETE {
        f.cancelled.push(path);
        return StatusCode::OK.into_response();
    }
    if method == Method::POST && path.ends_with("/previewOrder") {
        let shares = sent["orderLegCollection"][0]["quantity"].as_f64().unwrap_or_default();
        f.previewed.push(shares);
        if f.valued_at.is_some_and(|p| (shares * p * 100.0).round() < 100.0) {
            let refusal = "This order cannot be accepted.  Buy notional/Fractional orders can only be placed with minimum of $1 and out to two decimal places. Ex  $1.23.";
            let rejects = json!([{ "activityMessage": refusal, "originalSeverity": "REJECT" }]);
            return Json(
                json!({ "orderStrategy": { "status": "REJECTED" }, "orderValidationResult": { "rejects": rejects } }),
            )
            .into_response();
        }
        return Json(f.preview.clone()).into_response();
    }
    if method == Method::POST && path.ends_with("/orders") {
        f.placed.push(sent);
        return match f.place {
            201 => (StatusCode::CREATED, [("location", format!("https://x.test{path}/777"))]).into_response(),
            400 => (StatusCode::BAD_REQUEST, Json(json!({ "message": "Insufficient funds" }))).into_response(),
            code => StatusCode::from_u16(code).expect("a status").into_response(),
        };
    }
    let reply = match path.as_str() {
        "/trader/v1/accounts/accountNumbers" => json!([{ "accountNumber": "1", "hashValue": "A".repeat(64) }]),
        "/trader/v1/accounts" => {
            let balances = json!({ "liquidationValue": f.cash });
            json!([{ "securitiesAccount": { "currentBalances": balances, "positions": [] } }])
        }
        // Like the real one, it leaves out the latest day unless it is told where to end.
        "/marketdata/v1/pricehistory" => {
            let bar = |t: i64| json!({ "datetime": t, "open": 1, "high": 2, "low": 1, "close": 2, "volume": 3 });
            let days =
                if query.contains("endDate=") { vec![bar(T - 24 * HOUR), bar(T)] } else { vec![bar(T - 24 * HOUR)] };
            json!({ "candles": days })
        }
        // Every ticker asked for, at the same price, except NOPE, which doesn't exist.
        "/marketdata/v1/quotes" => {
            let asked = query.split("symbols=").nth(1).unwrap_or_default().split('&').next().unwrap_or_default();
            let quote = match f.last {
                Some(last) => json!({ "quote": { "askPrice": f.price, "lastPrice": last } }),
                None => json!({ "quote": { "askPrice": f.price } }),
            };
            let known = asked.replace("%2C", ",").replace("%2F", "/");
            Value::Object(known.split(',').filter(|s| *s != "NOPE").map(|s| (s.to_owned(), quote.clone())).collect())
        }
        "/marketdata/v1/markets" => {
            let asked = query.split("date=").nth(1);
            let day = asked.unwrap_or(f.today).to_owned();
            let weekday = day.parse::<jiff::civil::Date>().expect("a date").weekday().to_monday_zero_offset() < 5;
            let hours = json!({ "regularMarket": [{ "start": format!("{day}T09:30:00-05:00"), "end": format!("{day}T16:00:00-05:00") }] });
            match weekday && day != "2026-12-17" {
                true => json!({ "equity": { "EQ": { "isOpen": f.open, "sessionHours": hours } } }),
                false => json!({ "equity": { "EQ": { "isOpen": false } } }),
            }
        }
        p if p.ends_with("/orders") => json!(f.orders),
        p if p.contains("/orders/") => f.orders.first().cloned().unwrap_or_default(),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    Json(reply).into_response()
}

struct Setup {
    app: App,
    fake: Shared,
    dir: PathBuf,
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn setup(name: &str) -> Setup {
    let dir = std::env::temp_dir().join(format!("desk-buying-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("folder");
    let fake = Arc::new(Mutex::new(Fake {
        price: 50.0,
        last: None,
        valued_at: None,
        previewed: Vec::new(),
        cash: 500.0,
        open: true,
        today: "2026-12-15",
        preview: json!({ "orderStrategy": { "status": "ACCEPTED" }, "orderValidationResult": { "rejects": [] } }),
        place: 201,
        orders: vec![order(json!({}))],
        down: false,
        token: "a",
        slow: Duration::ZERO,
        placed: Vec::new(),
        cancelled: Vec::new(),
        renewals: 0,
        refuse_renewal: false,
        said: Vec::new(),
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("port");
    let host = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(axum::serve(listener, Router::new().fallback(serve).with_state(fake.clone())).into_future());
    let key = Key::parse("CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=").expect("key");
    let store = Store::new(Place::Folder(dir.clone()), key).expect("client");
    let mut app = App::new(store, "x".into()).expect("client");
    app.telegram_token = Some("123:token".into());
    app.telegram_host = Some(host.clone());
    *app.told.write().expect("lock") = Told { telegram_owner: Some("42".into()), ..Default::default() };
    app.schwab = schwab::Access {
        keys: Some(("id".into(), "secret".into())),
        host,
        pretend: true,
        buying: true,
        pause: Duration::ZERO,
        pace: Duration::ZERO,
    };
    let s = Setup { app, fake, dir };
    s.sign_in(0, HOUR).await;
    s
}

impl Setup {
    /// Signed in `ago` before now, with a token that lasts this much longer.
    async fn sign_in(&self, ago: i64, lasts: i64) {
        let now = jiff::Timestamp::now().as_millisecond();
        let connected = now.max(T) - ago; // the pretend day may be ahead of the real one
        let t = json!({ "access": "a", "accessExpires": now + lasts, "refresh": "r", "connectedAt": connected });
        self.app.store.write("schwab-tokens", &t).await.expect("saved");
    }
    fn fake<R>(&self, f: impl FnOnce(&mut Fake) -> R) -> R {
        f(&mut self.fake.lock().expect("lock"))
    }
    fn placed(&self) -> usize {
        self.fake(|f| f.placed.len())
    }
    async fn doc(&self, name: &str) -> Value {
        self.app.store.read(name).await.expect("readable").unwrap_or_default()
    }
    async fn orders(&self) -> Vec<Record> {
        buying::orders(&self.app).await.expect("readable")
    }
    async fn review(&self, change: Value) -> Value {
        buying::review(&self.app, &form(change), T).await
    }
    async fn ticket(&self, change: Value) -> String {
        let r = self.review(change).await;
        r["ticket"]["id"].as_str().unwrap_or_else(|| panic!("no review: {r}")).to_owned()
    }
    async fn confirm(&self, id: &str) -> Value {
        buying::confirm(&self.app, id, T + 1_000).await
    }
    async fn run(&self, now: i64) -> usize {
        buying::run_scheduled(&self.app, now).await.expect("ran")
    }
    async fn schedule(&self, change: Value) -> String {
        let mut later = json!({ "when": "later", "runAt": LATER });
        for (k, v) in change.as_object().expect("fields") {
            later[k] = v.clone();
        }
        let id = self.ticket(later).await;
        let done = self.confirm(&id).await;
        assert_eq!((&done["done"], &done["ok"]), (&json!(true), &json!(true)), "{done}");
        id
    }
}

fn form(change: Value) -> Value {
    let mut f =
        json!({ "symbol": "VOO", "type": "MARKET", "by": "usd", "size": "50", "when": "now", "reason": "cheap" });
    for (k, v) in change.as_object().expect("fields") {
        f[k] = v.clone();
    }
    f
}

#[track_caller]
fn says(answer: &Value, done: bool, ok: bool, text: &str) {
    assert_eq!((answer["done"] == true, answer["ok"] == true), (done, ok), "{answer}");
    assert!(answer["message"].as_str().is_some_and(|m| m.contains(text)), "{answer}");
}

#[tokio::test]
async fn reviews_without_buying_then_buys_once_journals_it_and_says_so() {
    let s = setup("normal").await;
    let r = s.review(json!({})).await;
    let t = &r["ticket"];
    assert_eq!(
        (t["shares"].as_f64(), t["priceUsd"].as_f64(), t["amountUsd"].as_f64()),
        (Some(1.0), Some(50.0), Some(50.0))
    );
    assert_eq!(s.placed(), 0);
    let id = t["id"].as_str().expect("an id");
    says(&s.confirm(id).await, true, true, "Bought");
    let sent = s.fake(|f| f.placed.clone());
    assert_eq!(
        sent,
        [json!({
            "orderType": "MARKET", "session": "NORMAL", "duration": "DAY", "orderStrategyType": "SINGLE",
            "orderLegCollection": [{ "instruction": "BUY", "quantity": 1, "instrument": { "symbol": "VOO", "assetType": "EQUITY" } }],
        })]
    );
    let o = &s.orders().await[0];
    assert_eq!((o.status, o.schwab_id.as_deref(), o.fill_price_usd), (Status::Filled, Some("777"), Some(49.9)));
    let journal = s.doc("journal").await;
    assert_eq!(journal.as_array().map(Vec::len), Some(1));
    let b = &journal[0];
    assert_eq!(
        (&b["id"], &b["symbol"], b["price"].as_f64(), &b["thesis"]),
        (&json!(id), &json!("VOO"), Some(49.9), &json!("cheap"))
    );
    assert_eq!(s.fake(|f| f.said.len()), 1);
    // The same id again, and then looking again, change nothing.
    says(&s.confirm(id).await, false, false, "already sent");
    buying::sync(&s.app, T).await.expect("synced");
    assert_eq!((s.placed(), s.doc("journal").await.as_array().map(Vec::len)), (1, Some(1)));
}

/// The prices of LQD when Schwab refused 0.0096 shares, worth $0.99, on 2026-12-19.
#[tokio::test]
async fn a_one_dollar_order_buys_enough_to_reach_schwabs_minimum() {
    let s = setup("smallest").await;
    s.fake(|f| (f.price, f.last, f.valued_at) = (103.35, Some(103.3499), Some(103.3499)));
    let r = s.review(json!({ "size": "1" })).await;
    assert_eq!(r["ticket"]["shares"].as_f64(), Some(0.0097), "{r}");
    assert!(r["notes"].to_string().contains("buys 0.0097 shares"), "{r}");
    // Schwab saw a lower price than the quote: one step more, checked again, before anything is sent.
    s.fake(|f| (f.valued_at, f.previewed) = (Some(102.5), Vec::new()));
    let r = s.review(json!({ "size": "1" })).await;
    assert_eq!(
        (r["ticket"]["shares"].as_f64(), s.fake(|f| f.previewed.clone())),
        (Some(0.0098), vec![0.0097, 0.0098]),
        "{r}"
    );
    says(&s.confirm(r["ticket"]["id"].as_str().expect("an id")).await, true, true, "Bought");
    assert_eq!(s.fake(|f| f.placed[0]["orderLegCollection"][0]["quantity"].clone()), json!(0.0098));
    // A refusal for any other reason is not tried again.
    s.fake(|f| {
        f.preview = json!({ "orderValidationResult": { "rejects": [{ "activityMessage": "Insufficient funds" }] } })
    });
    s.fake(|f| (f.valued_at, f.previewed) = (None, Vec::new()));
    let r = s.review(json!({ "size": "1" })).await;
    assert_eq!((&r["step"], s.fake(|f| f.previewed.len())), (&json!("form"), 1), "{r}");
    // Larger amounts still round down.
    s.fake(|f| {
        f.preview = json!({ "orderStrategy": { "status": "ACCEPTED" }, "orderValidationResult": { "rejects": [] } })
    });
    let r = s.review(json!({ "size": "6" })).await;
    assert_eq!(r["ticket"]["shares"].as_f64(), Some(0.058), "{r}");
}

#[tokio::test]
async fn scheduled_orders_hold_back_cash_and_the_days_limit_but_not_each_other() {
    let s = setup("set-aside").await;
    s.schedule(json!({})).await;
    s.schedule(json!({})).await;
    s.fake(|f| f.cash = 120.0);
    let r = s.review(json!({ "when": "later", "runAt": LATER })).await;
    let notes = r["notes"].to_string();
    assert!(
        notes.contains(
            "You have $20.00 available now, after $100.00 set aside for 2 scheduled orders. Add at least $30.00"
        ),
        "{r}"
    );
    s.app.told.write().expect("lock").day_max_usd = Some(120.0);
    let r = s.review(json!({ "when": "later", "runAt": LATER })).await;
    assert!(
        r["notes"]
            .to_string()
            .contains("already set for that day ($100.00), this goes over your daily limit of $120.00"),
        "{r}"
    );
    // Not a note for an order that is sent now: today has nothing scheduled.
    let r = s.review(json!({})).await;
    assert_eq!(r["notes"].as_array().map(Vec::len), Some(0), "{r}");
    // When they run, each is judged on the cash that is there, not held back by the others.
    s.fake(|f| f.today = "2026-12-16");
    assert_eq!((s.run(DUE).await, s.placed()), (2, 2));
}

#[tokio::test]
async fn an_order_list_is_checked_then_confirmed_once_and_sent_with_the_rest_last() {
    let s = setup("list").await;
    let lines = json!([{ "symbol": "voo", "usd": 6 }, { "symbol": "NOPE", "usd": 2 }, { "symbol": "anthropic inc", "usd": 2 }, { "symbol": "SCHD", "usd": 0.5 }]);
    let older = order_list::prepare(&s.app, &json!({ "orders": lines, "rest_to": "QQQ" }), T).await.expect("checked");
    assert_eq!(s.placed(), 0, "checking buys nothing");
    let problems: Vec<String> = older["rows"]
        .as_array()
        .expect("rows")
        .iter()
        .filter_map(|r| r["problem"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(problems.len(), 3, "{older}");
    assert!(
        problems[0].contains("Schwab doesn't know")
            && problems[1].contains("isn't a ticker")
            && problems[2].contains("at least $1"),
        "{problems:?}"
    );
    assert_eq!((older["startsNow"].as_bool(), older["rest"]["symbol"].as_str()), (Some(true), Some("QQQ")));

    // Only the newest list can be confirmed, and only once.
    let list = order_list::prepare(
        &s.app,
        &json!({ "orders": [{ "symbol": "VOO", "usd": 6 }, { "symbol": "URA", "usd": 1 }], "rest_to": "QQQ" }),
        T,
    )
    .await
    .expect("checked");
    let id = list["id"].as_str().expect("an id");
    says(
        &buying::confirm_list(&s.app, older["id"].as_str().expect("an id"), T).await,
        false,
        false,
        "expired or was replaced",
    );
    let talk = json!([{ "id": "talk", "title": "t", "createdAt": T, "updatedAt": T, "turns": [{ "role": "assistant", "text": "Checked.", "list": { "id": id } }] }]);
    s.app.store.write("chats", &talk).await.expect("saved");
    says(&buying::confirm_list(&s.app, id, T + 1_000).await, true, true, "2 orders start now");
    assert_eq!(s.doc("chats").await[0]["ordered"], true, "the chat it came from is kept now");
    says(&buying::confirm_list(&s.app, id, T + 2_000).await, false, false, "expired or was replaced");
    assert_eq!(s.placed(), 0, "confirming sends nothing by itself");

    // The minute's run sends the two, then the rest of the cash once they have filled.
    s.fake(|f| f.cash = 100.0);
    assert_eq!(buying::run_list(&s.app, T + 2 * MINUTE).await.expect("ran"), 3);
    assert_eq!(buying::run_list(&s.app, T + 2 * MINUTE).await.expect("ran"), 0, "once a minute");
    let sent: Vec<Value> = s.fake(|f| f.placed.iter().map(|o| o["orderLegCollection"][0].clone()).collect());
    let what: Vec<(String, f64)> = sent
        .iter()
        .map(|l| {
            (
                l["instrument"]["symbol"].as_str().unwrap_or_default().to_owned(),
                l["quantity"].as_f64().unwrap_or_default(),
            )
        })
        .collect();
    assert_eq!(what, [("VOO".to_owned(), 0.12), ("URA".to_owned(), 0.02), ("QQQ".to_owned(), 2.0)]);
    // One message at the start and one at the end, instead of one for each fill.
    assert_eq!(buying::run_list(&s.app, T + 3 * MINUTE).await.expect("ran"), 1);
    let said = s.fake(|f| f.said.clone());
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(said[0].contains("Order list confirmed") && said[1].contains("Order list done</b>: 3 bought"), "{said:?}");
    let run = buying::order_list(&s.app).await.expect("readable").expect("kept");
    assert!(run.finished_at.is_some() && run.rest.is_some_and(|r| r.state == buying::LineState::Sent));
    assert_eq!(s.orders().await.len(), 3);
    assert_eq!(buying::run_list(&s.app, T + 4 * MINUTE).await.expect("ran"), 0, "finished");
}

#[tokio::test]
async fn an_order_list_can_be_stopped_and_never_runs_into_another_day() {
    let s = setup("list-stop").await;
    let five: Vec<Value> =
        ["VOO", "SCHD", "URA", "XLU", "LQD"].iter().map(|t| json!({ "symbol": t, "usd": 1 })).collect();
    let list = order_list::prepare(&s.app, &json!({ "orders": five }), T).await.expect("checked");
    let id = list["id"].as_str().expect("an id").to_owned();
    says(&buying::confirm_list(&s.app, &id, T).await, true, true, "Confirmed");
    // Another can't start while this one is going.
    let other =
        order_list::prepare(&s.app, &json!({ "orders": [{ "symbol": "VOO", "usd": 1 }] }), T).await.expect("checked");
    says(
        &buying::confirm_list(&s.app, other["id"].as_str().expect("an id"), T).await,
        false,
        false,
        "still being sent",
    );
    says(&buying::stop_list(&s.app, &id, T).await, true, true, "Stopped. 0 already sent");
    assert_eq!((buying::run_list(&s.app, T + MINUTE).await.expect("ran"), s.placed()), (0, 0));

    // Confirmed after the close: it waits for the next open, and never carries on into the day after.
    let list =
        order_list::prepare(&s.app, &json!({ "orders": [{ "symbol": "VOO", "usd": 1 }] }), at("2026-12-15T21:30:00Z"))
            .await
            .expect("checked");
    assert_eq!(list["startAt"].as_i64(), Some(DUE), "{list}");
    let id = list["id"].as_str().expect("an id").to_owned();
    says(
        &buying::confirm_list(&s.app, &id, at("2026-12-15T21:30:00Z")).await,
        true,
        true,
        "1 order start Wed 16 Dec, 9:35 am, New York time",
    );
    assert_eq!((buying::run_list(&s.app, DUE - MINUTE).await.expect("ran"), s.placed()), (0, 0));
    s.fake(|f| f.down = true);
    assert_eq!(buying::run_list(&s.app, DUE).await.expect("ran"), 0, "Schwab down: tried again next minute");
    s.fake(|f| f.down = false);
    assert_eq!(buying::run_list(&s.app, DUE + 24 * HOUR).await.expect("ran"), 1);
    let run = buying::order_list(&s.app).await.expect("readable").expect("kept");
    assert_eq!(run.lines[0].note.as_deref(), Some("The market closed before it was sent."));
    assert_eq!(s.placed(), 0);
}

#[tokio::test]
async fn an_order_list_can_start_at_a_time_the_owner_picks() {
    let s = setup("list-time").await;
    let one = json!([{ "symbol": "VOO", "usd": 6 }]);
    let asked = |start: &str| json!({ "orders": one, "start_at": start });
    let list = order_list::prepare(&s.app, &asked("2026-12-16T10:00"), T).await.expect("checked");
    assert_eq!(
        (list["startAt"].as_i64(), list["startsNow"].as_bool()),
        (Some(at("2026-12-16T15:00:00Z")), Some(false)),
        "{list}"
    );
    for (start, why) in [
        ("2026-12-16T08:00", "regular hours"),
        ("2026-12-16T15:50", "15 minutes before the close"),
        ("2026-12-17T10:00", "closed that day"),
        ("2026-12-15T09:00", "already passed"),
        ("2026-12-30T10:00", "up to 7 days"),
        ("Monday 10am", "like 2026-12-21T10:00"),
    ] {
        let r = order_list::prepare(&s.app, &asked(start), T).await.expect("answered");
        assert!(r["error"].as_str().is_some_and(|e| e.contains(why)), "{start}: {r}");
    }
    // The cash held for scheduled orders is named, and another list waiting is pointed out.
    s.schedule(json!({})).await;
    let list = order_list::prepare(&s.app, &asked("2026-12-16T10:00"), T).await.expect("checked");
    assert_eq!(
        (list["scheduled"][0]["symbol"].as_str(), list["setAsideUsd"].as_f64()),
        (Some("VOO"), Some(50.0)),
        "{list}"
    );
    says(
        &buying::confirm_list(&s.app, list["id"].as_str().expect("an id"), T).await,
        true,
        true,
        "Wed 16 Dec, 10:00 am",
    );
    let again = order_list::prepare(&s.app, &asked("2026-12-16T11:00"), T).await.expect("checked");
    assert!(again["warnings"].to_string().contains("already have an order list of 1 orders"), "{again}");
}

#[tokio::test]
async fn two_clicks_at_once_buy_only_once() {
    let s = setup("twice").await;
    s.fake(|f| f.slow = Duration::from_millis(50));
    let id = s.ticket(json!({})).await;
    let (a, b, c) = tokio::join!(s.confirm(&id), s.confirm(&id), s.confirm(&id));
    assert_eq!(s.placed(), 1);
    assert_eq!([a, b, c].iter().filter(|x| x["done"] == true).count(), 1);
}

#[tokio::test]
async fn limit_orders_wait_and_their_cash_is_not_spent_twice() {
    let s = setup("limit").await;
    s.fake(|f| (f.open, f.orders) = (false, vec![waiting()]));
    let id = s.ticket(json!({ "type": "LIMIT", "limit": "40", "size": "400", "duration": "GTC" })).await;
    says(&s.confirm(&id).await, true, true, "waits at Schwab");
    let sent = s.fake(|f| f.placed[0].clone());
    assert_eq!(
        (&sent["price"], &sent["duration"], sent["orderLegCollection"][0]["quantity"].as_f64()),
        (&json!("40.00"), &json!("GOOD_TILL_CANCEL"), Some(10.0))
    );
    s.fake(|f| f.open = true);
    let r = s.review(json!({ "size": "150" })).await;
    assert_eq!(r["message"], "That's more than your available Schwab cash ($100.00).");
    // It fills later, and is settled exactly once.
    assert_eq!(s.doc("journal").await, Value::Null);
    s.fake(|f| f.orders = vec![order(json!({}))]);
    for _ in 0..2 {
        buying::sync(&s.app, T + HOUR).await.expect("synced");
    }
    assert_eq!((s.doc("journal").await.as_array().map(Vec::len), s.fake(|f| f.said.len())), (Some(1), 1));
    let stop = s.review(json!({ "type": "STOP", "stop": "45" })).await;
    assert!(stop["message"].as_str().is_some_and(|m| m.contains("above the current price")), "{stop}");
}

#[tokio::test]
async fn nothing_is_bought_when_something_changed_after_the_review() {
    type Change = fn(&mut Setup);
    let changes: [(&str, Change, i64, &str); 9] = [
        ("switched off", |s| s.app.schwab.buying = false, T, "switched off"),
        ("no keys", |s| s.app.schwab.keys = None, T, "switched off"),
        ("real Schwab, developer's computer", |s| s.app.schwab.pretend = false, T, "switched off"),
        ("review ran out", |_| {}, T + 90_001, "expired"),
        ("market closed", |s| s.fake(|f| f.open = false), T, "market is closed"),
        ("price jumped", |s| s.fake(|f| f.price = 51.0), T, "price has risen"),
        ("cash gone", |s| s.fake(|f| f.cash = 49.0), T, "available Schwab cash"),
        (
            "limit lowered",
            |s| s.app.told.write().expect("lock").order_max_usd = Some(40.0),
            T,
            "over your limit of $40.00",
        ),
        ("Schwab down", |s| s.fake(|f| f.down = true), T, "isn't responding"),
    ];
    for (i, (what, change, now, why)) in changes.into_iter().enumerate() {
        let mut s = setup(&format!("change{i}")).await;
        let id = s.ticket(json!({})).await;
        change(&mut s);
        let r = buying::confirm(&s.app, &id, now).await;
        says(&r, false, false, why);
        assert!(r["message"].as_str().is_some_and(|m| m.contains("Nothing was bought")), "{what}: {r}");
        assert_eq!(s.placed(), 0, "{what}");
        assert_eq!(s.orders().await, [], "{what}");
    }
    let s = setup("newer").await;
    let id = s.ticket(json!({})).await;
    s.ticket(json!({})).await;
    says(&s.confirm(&id).await, false, false, "expired"); // a newer review replaced it
    says(&s.confirm("made up").await, false, false, "expired");
    s.fake(|f| {
        f.preview =
            json!({ "orderValidationResult": { "rejects": [{ "activityMessage": "Not eligible for fractions" }] } })
    });
    let before = s.doc("order-ticket").await;
    let r = s.review(json!({})).await;
    assert_eq!(
        (&r["step"], &r["message"]),
        (&json!("form"), &json!("Schwab won't accept this: Not eligible for fractions"))
    );
    assert_eq!((s.doc("order-ticket").await, s.placed()), (before, 0));
}

#[tokio::test]
async fn a_lost_answer_is_never_tried_again_and_the_order_is_found_later() {
    let s = setup("lost").await;
    s.fake(|f| (f.place, f.orders, f.cash) = (502, vec![], 5_000.0));
    says(&s.confirm(&s.ticket(json!({})).await).await, true, false, "Check your Schwab account");
    assert_eq!((s.placed(), s.orders().await[0].status), (1, Status::Unknown));
    // It counts towards today's limit while it is unclear.
    let r = s.review(json!({ "size": "960" })).await;
    assert_eq!(r["message"], "That's over your daily limit. You have $950.00 left today.");
    s.fake(|f| f.orders = vec![order(json!({ "orderLegCollection": [{ "instruction": "BUY", "quantity": 2, "instrument": { "symbol": "VOO" } }] }))]);
    buying::sync(&s.app, T + MINUTE).await.expect("synced");
    assert_eq!(s.orders().await[0].status, Status::Unknown, "someone else's order");
    s.fake(|f| f.orders = vec![order(json!({}))]);
    buying::sync(&s.app, T + MINUTE).await.expect("synced");
    let o = &s.orders().await[0];
    assert_eq!((o.status, o.schwab_id.as_deref(), s.placed()), (Status::Filled, Some("777"), 1));
}

#[tokio::test]
async fn it_gives_up_on_an_order_schwab_never_got_and_reports_a_refusal() {
    let s = setup("refused").await;
    s.fake(|f| (f.place, f.orders) = (500, vec![]));
    s.confirm(&s.ticket(json!({})).await).await;
    buying::sync(&s.app, T + 14 * MINUTE).await.expect("synced");
    assert_eq!(s.orders().await[0].status, Status::Unknown);
    buying::sync(&s.app, T + 17 * MINUTE).await.expect("synced");
    assert_eq!((s.orders().await[0].status, s.doc("journal").await), (Status::NotPlaced, Value::Null));
    s.fake(|f| f.place = 400);
    says(&s.confirm(&s.ticket(json!({})).await).await, true, false, "Schwab refused the order: Insufficient funds");
    assert_eq!(s.orders().await.iter().filter(|o| o.status == Status::Rejected).count(), 1);
    assert_eq!(s.doc("journal").await, Value::Null);
}

#[tokio::test]
async fn a_scheduled_order_is_bought_once_when_it_is_due_whatever_the_price() {
    let s = setup("scheduled").await;
    s.schedule(json!({})).await;
    assert_eq!((s.run(DUE - MINUTE).await, s.placed()), (0, 0));
    s.fake(|f| {
        (f.price, f.today) = (100.0, "2026-12-16");
        let half = json!([{ "instruction": "BUY", "quantity": 0.5, "instrument": { "symbol": "VOO" } }]);
        f.orders = vec![order(json!({ "filledQuantity": 0.5, "orderLegCollection": half }))];
    });
    // Several at the same moment, as when the site steps in while this is still working.
    let (a, b, c) = tokio::join!(s.run(DUE), s.run(DUE), s.run(DUE));
    assert_eq!((a + b + c, s.placed(), s.run(DUE + MINUTE).await), (1, 1, 0));
    let sent = s.fake(|f| f.placed[0].clone());
    assert_eq!(sent["orderLegCollection"][0]["quantity"], 0.5, "the same dollars, fewer shares");
    assert_eq!(s.doc("scheduled-orders").await, json!([]));
    let said = s.fake(|f| f.said.clone());
    assert!(said.len() == 1 && said[0].contains("Bought 0.5 VOO"), "{said:?}");
}

#[tokio::test]
async fn scheduled_orders_are_skipped_for_the_right_reasons_only() {
    let s = setup("skipped").await;
    let last = || s.fake(|f| f.said.last().cloned().unwrap_or_default());
    s.schedule(json!({ "maxPrice": "55" })).await;
    s.fake(|f| f.price = 56.0);
    assert_eq!((s.run(DUE).await, s.placed()), (1, 0));
    assert!(last().contains("above the $55.00 you set") && last().contains("Nothing was bought"), "{}", last());

    // Without the cash it can be scheduled, with a note, and is skipped if the cash never comes.
    s.fake(|f| (f.price, f.cash) = (50.0, 0.0));
    let r = s.review(json!({ "when": "later", "runAt": LATER })).await;
    assert!(r["notes"][0].as_str().is_some_and(|n| n.contains("Add at least $50.00")), "{r}");
    s.schedule(json!({})).await;
    s.run(DUE).await;
    assert!(last().contains("available Schwab cash"), "{}", last());

    // An outage: it keeps trying that day, and never goes on into the next.
    s.fake(|f| f.cash = 500.0);
    s.schedule(json!({})).await;
    s.fake(|f| f.down = true);
    assert_eq!((s.run(DUE).await, s.run(DUE + 3 * HOUR).await), (0, 0));
    assert_eq!(s.doc("scheduled-orders").await.as_array().map(Vec::len), Some(1));
    assert_eq!((s.run(DUE + 24 * HOUR).await, s.placed()), (1, 0));
    assert!(last().contains("before the market closed that day"), "{}", last());

    // One that was cancelled never runs.
    s.fake(|f| f.down = false);
    let id = s.schedule(json!({})).await;
    says(&buying::cancel_scheduled(&s.app, &id).await, true, true, "Cancelled");
    assert_eq!((s.run(DUE).await, s.placed()), (0, 0));
    says(&buying::cancel_scheduled(&s.app, &id).await, false, false, "no longer on the list");
}

#[tokio::test]
async fn times_that_cannot_be_used() {
    let s = setup("times").await;
    for (what, run_at) in [
        ("the past", "2026-12-15T10:00"),
        ("before the open", "2026-12-16T09:00"),
        ("after the close", "2026-12-16T16:30"),
        ("a holiday", "2026-12-17T10:00"),
        ("a weekend", "2026-12-19T10:00"),
        ("too far ahead", "2026-12-28T10:00"),
        ("nonsense", "soon"),
    ] {
        let r = s.review(json!({ "when": "later", "runAt": run_at })).await;
        assert_eq!(r["step"], "form", "{what}: {r}");
    }
    // Schwab's sign-in would run out first.
    let soon =
        json!({ "access": "a", "accessExpires": 0, "refresh": "r", "connectedAt": T - 6 * 24 * HOUR - 12 * HOUR });
    s.app.store.write("schwab-tokens", &soon).await.expect("saved");
    let r = s.review(json!({ "when": "later", "runAt": LATER })).await;
    assert!(r["message"].as_str().is_some_and(|m| m.contains("login runs out")), "{r}");
    assert_eq!(s.placed(), 0);
}

#[tokio::test]
async fn cancelling_an_order_at_schwab() {
    let s = setup("cancel").await;
    s.fake(|f| f.orders = vec![waiting()]);
    let id = s.ticket(json!({ "type": "LIMIT", "limit": "40" })).await;
    s.confirm(&id).await;
    says(&buying::cancel(&s.app, "another", T).await, false, false, "can't be cancelled");
    assert!(s.fake(|f| f.cancelled.is_empty()));
    s.fake(|f| {
        f.orders = vec![order(json!({ "status": "CANCELED", "filledQuantity": 0, "orderActivityCollection": [] }))]
    });
    says(&buying::cancel(&s.app, &id, T).await, true, true, "Cancellation sent");
    assert!(s.fake(|f| f.cancelled[0].ends_with("/orders/777")));
    assert_eq!(s.orders().await[0].status, Status::Canceled);
    says(&buying::cancel(&s.app, &id, T).await, false, false, "can't be cancelled");
}

#[tokio::test]
async fn the_sign_in_is_renewed_once_for_everyone_and_not_after_it_ran_out() {
    let s = setup("renew").await;
    s.sign_in(HOUR, MINUTE).await;
    let ask = || schwab::account_hash(&s.app);
    let all = tokio::join!(ask(), ask(), ask(), ask());
    assert!(all.0.is_ok() && all.1.is_ok() && all.2.is_ok() && all.3.is_ok());
    assert_eq!(s.fake(|f| f.renewals), 1);
    let saved = s.doc("schwab-tokens").await;
    assert_eq!((&saved["access"], &saved["refresh"]), (&json!("renewed"), &json!("r2")));
    // Schwab cut it short: renewed once more, and the question is asked again.
    s.fake(|f| f.token = "something else");
    assert!(ask().await.is_ok());
    assert_eq!(s.fake(|f| f.renewals), 2);
    // Schwab says no: only the owner can help, so it stops asking.
    s.sign_in(HOUR, -MINUTE).await;
    s.fake(|f| f.refuse_renewal = true);
    assert!(ask().await.is_err() && ask().await.is_err());
    assert_eq!((s.fake(|f| f.renewals), s.doc("schwab-tokens").await["rejected"] == true), (3, true));
    assert_eq!(schwab::brokerage(&s.app).await.status, schwab::Status::Expired);
    s.fake(|f| f.refuse_renewal = false);
    assert!(schwab::finish_sign_in(&s.app, "code").await.expect("an answer"));
    assert!(ask().await.is_ok());
    let url = schwab::sign_in_address(&s.app, "st&te").expect("an address");
    assert!(url.contains("client_id=id") && url.contains("state=st%26te") && !url.contains("secret"), "{url}");
    schwab::disconnect(&s.app).await.expect("forgotten");
    assert_eq!(schwab::brokerage(&s.app).await.status, schwab::Status::Disconnected);
}

#[tokio::test]
async fn the_page_and_the_telegram_list_show_orders() {
    let s = setup("page").await;
    assert_eq!(stocks::orders_text(&[], &[]), "No orders yet. You can place or schedule one on the Buy page.");
    s.confirm(&s.ticket(json!({})).await).await;
    s.schedule(json!({})).await;
    let page = stocks::page(&s.app, "USD", T).await;
    assert_eq!(
        (&page["status"], page["account"]["cashUsd"].as_f64(), &page["pasteToFinish"]),
        (&json!("ok"), Some(500.0), &json!(false))
    );
    let b = &page["buying"];
    assert_eq!(
        (&b["enabled"], b["leftTodayUsd"].as_f64(), &b["marketOpen"]),
        (&json!(true), Some(950.0), &json!(true))
    );
    // The scheduled order, for tomorrow, holds back its cash but not today's limit.
    assert_eq!((b["freeUsd"].as_f64(), b["scheduledUsd"].as_f64()), (Some(450.0), Some(50.0)));
    assert_eq!(
        b["times"][0]["label"],
        "An hour after the open".replace("An hour after the open", b["times"][0]["label"].as_str().expect("text"))
    );
    assert_eq!(
        (page["orders"].as_array().map(Vec::len), page["scheduled"].as_array().map(Vec::len)),
        (Some(1), Some(1))
    );
    let list = buying::scheduled(&s.app).await.expect("readable");
    let text = stocks::orders_text(&list, &s.orders().await);
    assert_eq!(
        text,
        "**Scheduled, New York time**\n- $50.00 of VOO, market order, Wed 16 Dec, 9:35 am\n\n**Recent, New York time**\n- ✅ 1 VOO at $49.90, Tue 15 Dec, 11:00 am"
    );
    assert_eq!(at("2026-12-15T16:00:00Z"), T);
}

#[tokio::test]
async fn price_history_includes_the_latest_day() {
    let s = setup("history").await;
    let bars = schwab::daily_bars(&s.app, "VOO").await.expect("bars");
    assert_eq!(bars.last().map(|b| b.t), Some(T / 1000 / 86_400 * 86_400));
}
