//! A recorded visit in which the owner changes everything, replayed here, and
//! a conversation with a pretend Telegram and a pretend Claude.

mod common;

use axum::extract::State as Shared;
use axum::{Json, Router, routing::post};
use common::same;
use desk_server::ai::Claude;
use desk_server::boxes::Key;
use desk_server::candles::Prices;
use desk_server::net::Net;
use desk_server::store::{Place, Store};
use desk_server::web::{App, Told};
use desk_server::{changes, commands, records};
use serde_json::{Map, Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

fn app(name: &str) -> (App, PathBuf) {
    let dir = std::env::temp_dir().join(format!("desk-changes-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("folder");
    let key = Key::parse("CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=").expect("key");
    let app = App {
        prices: Prices::new().expect("client"),
        store: Store::new(Place::Folder(dir.clone()), key).expect("client"),
        net: Net::new().expect("client"),
        claude: None,
        writing: Default::default(),
        wallets: Default::default(),
        telegram_token: None,
        telegram_host: None,
        github_secret: None,
        github_host: None,
        signing_in: Default::default(),
        told: Default::default(),
        secret: "x".into(),
    };
    (app, dir)
}

async fn documents(app: &App, dir: &PathBuf) -> Map<String, Value> {
    let mut out = Map::new();
    for f in std::fs::read_dir(dir).expect("folder") {
        let file = f.expect("file").file_name().into_string().expect("a name");
        let name = file.strip_suffix(".json").expect("a document").to_owned();
        out.insert(name.clone(), app.store.read(&name).await.expect("readable").expect("there"));
    }
    out
}

/// Ids and times are different every time.
fn steady(v: &mut Value) {
    match v {
        Value::Array(all) => all.iter_mut().for_each(steady),
        Value::Object(all) => {
            for (k, v) in all {
                match k.as_str() {
                    "id" => *v = "id".into(),
                    "updatedAt" | "createdAt" | "addedAt" => *v = 0.into(),
                    _ => steady(v),
                }
            }
        }
        _ => {}
    }
}

#[tokio::test]
async fn a_visit_that_changes_everything() {
    let visit: Vec<Value> = serde_json::from_str(include_str!("../fixtures/changes.json")).expect("valid");
    let (app, dir) = app("visit");
    for (i, step) in visit.iter().enumerate() {
        let name = step["name"].as_str().expect("a name");
        let mut body = step["body"].clone();
        if let Some(at) = body["id"].get("$id").cloned() {
            let mut path = at[0].as_str().expect("a path").split('.');
            let mut doc: Value =
                app.store.read(path.next().expect("a document")).await.expect("readable").expect("there");
            for k in path {
                doc = doc[k].take();
            }
            body["id"] = doc[at[1].as_u64().expect("a place") as usize]["id"].clone();
        }
        let answer = changes::act(&app, name, &body).await.expect("no faults");
        assert_eq!(step["answer"], json!(answer), "{i} {name} {body}");
        let mut after = Value::Object(documents(&app, &dir).await);
        steady(&mut after);
        same(&format!("{i} {name}"), &step["after"], &after);
        // Two buys on one day are sorted by when they were added.
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    }
    std::fs::remove_dir_all(dir).expect("cleaned up");
}

#[tokio::test]
async fn what_cannot_be_read_is_never_saved_over() {
    let (app, dir) = app("broken");
    for name in ["cash", "journal", "watchlist", "alerts"] {
        std::fs::write(dir.join(format!("{name}.json")), "v2.broken").expect("written");
    }
    let account = json!({ "bank": "A", "type": "Other", "currency": "USD", "amount": 1 });
    let buy =
        json!({ "market": "crypto", "symbol": "BTC", "date": "2026-01-02", "qty": 1, "price": 1, "currency": "USD" });
    for (name, body) in [
        ("cash-add", account),
        ("journal", buy),
        ("watch", json!({ "market": "crypto", "symbol": "BTC" })),
        ("alerts", json!({})),
    ] {
        assert!(changes::act(&app, name, &body).await.is_err(), "{name}");
    }
    for f in std::fs::read_dir(&dir).expect("folder") {
        assert_eq!(std::fs::read_to_string(f.expect("file").path()).expect("text"), "v2.broken");
    }
    std::fs::remove_dir_all(dir).expect("cleaned up");
}

type Seen = Arc<Mutex<Vec<Value>>>;

/// Asks for a tool first, then for one that doesn't exist, then answers.
async fn claude(Shared(seen): Shared<Seen>, Json(body): Json<Value>) -> Json<Value> {
    let mut seen = seen.lock().expect("lock");
    seen.push(body);
    let tool = |name: &str| json!([{ "type": "tool_use", "id": name, "name": name, "input": {} }]);
    let (content, why) = match seen.len() {
        1 => (tool("get_recent_briefs"), "tool_use"),
        2 => (tool("sell_everything"), "tool_use"),
        _ => (json!([{ "type": "text", "text": "Wait for **VOO**." }]), "end_turn"),
    };
    Json(json!({ "content": content, "stop_reason": why, "usage": { "output_tokens": 1000 } }))
}

async fn telegram(Shared(seen): Shared<Seen>, body: String) -> Json<Value> {
    let m: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({ "file": body }));
    if m.get("action").is_none() {
        seen.lock().expect("lock").push(m);
    }
    Json(json!({ "ok": true }))
}

async fn serve(routes: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let host = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(async move { axum::serve(listener, routes).await });
    host
}

#[tokio::test]
async fn talking_to_the_bot() {
    let (mut app, dir) = app("talk");
    let (asked, sent) = (Seen::default(), Seen::default());
    let mut pretend = Claude::new("made-up".into());
    pretend.host = serve(Router::new().route("/v1/messages", post(claude)).with_state(asked.clone())).await;
    app.claude = Some(pretend);
    app.telegram_token = Some("t".into());
    app.telegram_host = Some(serve(Router::new().fallback(post(telegram)).with_state(sent.clone())).await);
    *app.told.write().expect("lock") =
        Told { telegram_owner: Some("42".into()), budget_usd: Some(0.05), ..Default::default() };
    app.store
        .write("briefs", &json!([{ "kind": "asia", "createdAt": "x", "title": "T", "body": "B", "telegram": "short" }]))
        .await
        .expect("saved");

    let say = |id: i64, text: &str| json!({ "message": { "text": text, "from": { "id": id }, "chat": { "id": id, "type": "private" } } });
    let last = || sent.lock().expect("lock").last().expect("a message")["text"].as_str().expect("text").to_owned();

    assert_eq!(commands::handle(&app, &say(7, "/brief")).await.expect("handled"), "ignored");
    assert!(sent.lock().expect("lock").is_empty());

    for (text, want) in [
        ("/brief", "short"),
        ("/brief@my_bot gossip", "Pick one of: us-close, asia"),
        ("/bought", "Try /bought 0.01 BTC"),
        ("/bought crypto 0 BTC 45000", "Enter how much you bought. Nothing was logged."),
        ("/bought crypto 0.01 weth $3,100 a good dip", "✅ Logged: 0.01 ETH (crypto) at $3,100.00, $31.00 in total."),
        ("/watch", "Your watchlist is empty."),
        ("/watch stock nvda", "👀 Watching NVDA (stock). It's now in your radar"),
        ("/WATCH stock NVDA", "NVDA is already on your watchlist."),
        ("/watch", "Watching: NVDA"),
        ("/unwatch KO", "KO isn't on your watchlist."),
        ("/unwatch", "That isn't on your watchlist."),
        ("/unwatch nvda", "Stopped watching NVDA."),
        ("/alerts", "I check every hour for:\n• an asset entering"),
        ("/sell everything", "I don't know that command."),
    ] {
        assert_eq!(commands::handle(&app, &say(42, text)).await.expect("handled"), "ok");
        assert!(last().starts_with(want), "{text}: {}", last());
    }
    let logged: Value = app.store.read("journal").await.expect("readable").expect("there");
    assert_eq!((&logged[0]["symbol"], &logged[0]["thesis"]), (&json!("ETH"), &json!("a good dip")));

    commands::handle(&app, &say(42, "What now?")).await.expect("handled");
    assert_eq!(last(), "Wait for <b>VOO</b>.");
    {
        let asked = asked.lock().expect("lock");
        assert_eq!(asked.len(), 3);
        assert!(asked[0]["messages"][0]["content"].as_str().expect("text").starts_with("What now?\n\n(Asked "));
        let tool = |n: usize| asked[n]["messages"].as_array().expect("list").last().expect("one")["content"][0].clone();
        assert!(tool(1)["content"].as_str().expect("text").contains("\"title\":\"T\""));
        assert_eq!((&tool(2)["is_error"], &tool(2)["content"]), (&json!(true), &json!("Unknown tool sell_everything")));
    }
    let talk: Value = app.store.read("telegram-chat").await.expect("readable").expect("there");
    assert_eq!(talk["turns"].as_array().map(Vec::len), Some(2));
    // Three calls cost six cents, and the month's budget here is five.
    commands::handle(&app, &say(42, "And now?")).await.expect("handled");
    assert!(
        last().starts_with("I can't answer that right now: Monthly AI budget reached ($0.06 of $0.05)."),
        "{}",
        last()
    );
    commands::handle(&app, &say(42, "/new")).await.expect("handled");
    let talk: Value = app.store.read("telegram-chat").await.expect("readable").expect("there");
    assert_eq!(talk["turns"], json!([]));

    assert_eq!(records::send_backup(&app).await.expect("sent"), "sent");
    let file = sent.lock().expect("lock").last().expect("a file")["file"].as_str().expect("text").to_owned();
    assert!(file.contains("portfolio-backup-") && file.contains("\"journal\":\"v2.") && !file.contains("a good dip"));
    std::fs::remove_dir_all(dir).expect("cleaned up");
}

#[test]
fn a_complete_day_is_never_replaced_by_an_incomplete_one() {
    use desk_server::holdings::{Range, demo};
    use desk_server::pages::Bank;
    use desk_server::schwab::{Brokerage, Status};
    use records::{Taken, record, today};
    let now = 1_797_330_600_000;
    let bank = || Bank { accounts: Vec::new(), total_usd: 100.0, problem: None };
    let none = Brokerage { data: None, status: Status::Off, sign_in_expires: None };
    let mut p = demo(Range::Day, now);
    let whole = today(&p, &bank(), &none, Default::default(), now);
    assert_eq!((whole.date.as_str(), whole.partial, whole.stocks), ("2026-12-15", false, None));
    assert!((whole.total - whole.crypto - 100.0).abs() < 1e-9);
    p.sources[0].from = Some(now - 5 * 3_600_000);
    assert!(!today(&p, &bank(), &none, Default::default(), now).partial);
    p.sources[0].from = Some(now - 7 * 3_600_000);
    let part = today(&p, &bank(), &none, Default::default(), now);
    assert!(part.partial);

    let mut days = Vec::new();
    assert_eq!(record(&mut days, part.clone()), Taken::Saved { partial: true });
    assert_eq!(record(&mut days, whole.clone()), Taken::Saved { partial: false });
    assert!(matches!(record(&mut days, part), Taken::Skipped(_)));
    assert_eq!(days, [whole]);
}
