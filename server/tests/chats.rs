//! Saved AI chats: which are kept, and when one may be deleted.

use desk_server::boxes::Key;
use desk_server::chats;
use desk_server::store::{Place, Store};
use desk_server::web::App;
use serde_json::{Value, json};

const NOW: i64 = 1_797_350_400_000;
const HOUR: i64 = 3_600_000;

fn app(name: &str) -> App {
    let dir = std::env::temp_dir().join(format!("desk-chats-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("folder");
    let key = Key::parse("CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=").expect("key");
    App::new(Store::new(Place::Folder(dir), key).expect("client"), "x".into()).expect("client")
}

fn chat(id: &str, created: i64, ordered: bool, list: Option<&str>) -> Value {
    let answer = match list {
        Some(l) => json!({ "role": "assistant", "text": "Checked.", "list": { "id": l } }),
        None => json!({ "role": "assistant", "text": "An answer." }),
    };
    json!({
        "id": id, "title": id, "createdAt": created, "updatedAt": created, "ordered": ordered,
        "turns": [{ "role": "user", "text": "A question" }, answer],
    })
}

fn order(id: &str, status: &str) -> Value {
    json!({
        "id": id, "schwabId": "1", "symbol": "VOO", "shares": 0.01, "amountUsd": 6.0, "estPriceUsd": 600.0,
        "reason": "", "placedAt": NOW, "status": status, "filledShares": 0.0, "fillPriceUsd": null,
    })
}

fn ids(page: &Value) -> Vec<(String, bool, bool)> {
    page["chats"]
        .as_array()
        .expect("chats")
        .iter()
        .map(|c| (c["id"].as_str().unwrap_or_default().to_owned(), c["ordered"] == true, c["locked"] == true))
        .collect()
}

#[tokio::test]
async fn chats_without_orders_go_after_12_hours_and_ones_with_orders_wait_for_the_owner() {
    let app = app("keep");
    let all = json!([
        chat("old", NOW - 13 * HOUR, false, None),
        chat("recent", NOW - HOUR, false, Some("list-r")),
        chat("bought", NOW - 48 * HOUR, true, Some("list-x")),
        chat("sending", NOW - 2 * HOUR, true, Some("list-y")),
    ]);
    app.store.write("chats", &all).await.expect("saved");
    app.store.write("orders", &json!([order("list-x-0", "working")])).await.expect("saved");
    let run =
        json!({ "id": "list-y", "lines": [], "restTo": null, "startAt": NOW, "confirmedAt": NOW, "finishedAt": null });
    app.store.write("order-list", &run).await.expect("saved");

    let page = chats::page(&app, None, NOW).await.expect("read");
    let want = |v: &[(&str, bool, bool)]| v.iter().map(|(i, o, l)| ((*i).to_owned(), *o, *l)).collect::<Vec<_>>();
    assert_eq!(
        ids(&page),
        want(&[("recent", false, false), ("bought", true, true), ("sending", true, true)]),
        "{page}"
    );
    assert_eq!(page["chats"][0]["expiresAt"].as_i64(), Some(NOW - HOUR + 12 * HOUR));
    assert!(page["chats"][1]["expiresAt"].is_null(), "one with orders never goes by itself");

    // Not while an order is still waiting, or the list is still being sent.
    for id in ["bought", "sending"] {
        let r = chats::delete(&app, id, NOW).await.expect("answered");
        assert!(r["ok"] == false && r["message"].as_str().is_some_and(|m| m.contains("aren't all done")), "{r}");
    }
    app.store.write("orders", &json!([order("list-x-0", "filled")])).await.expect("saved");
    assert_eq!(chats::delete(&app, "bought", NOW).await.expect("answered")["ok"], true);
    // A chat without orders can be deleted too.
    assert_eq!(chats::delete(&app, "recent", NOW).await.expect("answered")["ok"], true);
    assert_eq!(ids(&chats::page(&app, None, NOW).await.expect("read")), want(&[("sending", true, true)]));
    assert_eq!(chats::delete(&app, "gone", NOW).await.expect("answered")["ok"], false);
}

#[tokio::test]
async fn confirming_a_list_keeps_its_chat() {
    let app = app("mark");
    app.store
        .write("chats", &json!([chat("talk", NOW, false, Some("list-a")), chat("other", NOW, false, None)]))
        .await
        .expect("saved");
    chats::mark_ordered(&app, "list-a").await.expect("marked");
    chats::mark_ordered(&app, "list-unknown").await.expect("nothing to mark");
    let later = chats::page(&app, None, NOW + 13 * HOUR).await.expect("read");
    assert_eq!(ids(&later), [("talk".to_owned(), true, false)], "kept past 12 hours; the other one went");
    let one = chats::page(&app, Some("talk"), NOW + 13 * HOUR).await.expect("read");
    assert_eq!((one["chat"]["turns"].as_array().map(Vec::len), &one["locked"]), (Some(2), &json!(false)));
    assert!(chats::page(&app, Some("other"), NOW + 13 * HOUR).await.expect("read")["chat"].is_null());
}
