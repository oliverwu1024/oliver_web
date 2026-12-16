//! Taking turns through Upstash, with a pretend one that understands the same commands.

use axum::{Json, Router, extract::State, routing::post};
use desk_server::boxes::Key;
use desk_server::store::{Place, Store, StoreError};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Redis = Arc<Mutex<(HashMap<String, String>, Vec<Value>)>>;

async fn redis(State(r): State<Redis>, Json(c): Json<Value>) -> Json<Value> {
    let mut r = r.lock().expect("lock");
    r.1.push(c.clone());
    let word = |i: usize| c[i].as_str().map_or_else(|| c[i].to_string(), str::to_owned);
    let has = |w: &str| c.as_array().expect("a command").iter().any(|x| x == w);
    let result = match word(0).as_str() {
        "SET" if has("NX") && r.0.contains_key(&word(1)) => Value::Null,
        "SET" => {
            r.0.insert(word(1), word(2));
            json!("OK")
        }
        "GET" => json!(r.0.get(&word(1))),
        // The only script there is: give a lock back if it is still ours.
        "EVAL" => {
            assert!(c[2] == 1 && word(1).contains("== ARGV[1]"), "{c}");
            if r.0.get(&word(3)) == Some(&word(4)) {
                json!(i32::from(r.0.remove(&word(3)).is_some()))
            } else {
                json!(0)
            }
        }
        _ => return Json(json!({ "error": "unknown command" })),
    };
    Json(json!({ "result": result }))
}

async fn setup() -> (Store, Store, Redis) {
    let r = Redis::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("port");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(axum::serve(listener, Router::new().route("/", post(redis)).with_state(r.clone())).into_future());
    let store = || {
        let key = Key::parse("CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=").expect("key");
        Store::new(Place::Upstash { url: url.clone(), token: "t".into() }, key).expect("client")
    };
    (store(), store(), r)
}

#[tokio::test]
async fn two_programs_never_overwrite_each_other() {
    let (a, b, r) = setup().await;
    async fn add_one(store: &Store) {
        let work = async {
            let n: u32 = store.read("count").await?.unwrap_or(0);
            tokio::time::sleep(Duration::from_millis(5)).await;
            store.write("count", &(n + 1)).await
        };
        store.with_lock::<(), StoreError>("orders", work).await.expect("my turn");
    }
    tokio::join!(add_one(&a), add_one(&b), add_one(&a), add_one(&b), add_one(&a));
    assert_eq!(a.read::<u32>("count").await.expect("read"), Some(5));
    let seen = r.lock().expect("lock");
    assert!(!seen.0.contains_key("portfolio:lock:orders"), "given back");
    // The same name, and the same ten seconds, as lib/portfolio/once.ts.
    let first = &seen.1[0];
    assert_eq!(
        (&first[1], &first[3], &first[4], &first[5]),
        (&json!("portfolio:lock:orders"), &json!("NX"), &json!("PX"), &json!(10_000))
    );
}

#[tokio::test]
async fn an_id_is_used_once_by_either_program_and_a_lock_that_moved_on_is_left_alone() {
    let (a, b, r) = setup().await;
    let (x, y) = tokio::join!(a.claim_once("order:1", 60), b.claim_once("order:1", 60));
    assert!(x.expect("an answer") != y.expect("an answer"));
    assert!(r.lock().expect("lock").0.contains_key("portfolio:once:order:1"), "where the website looks too");
    let slow = async {
        r.lock().expect("lock").0.insert("portfolio:lock:orders".into(), "someone else".into());
        Ok::<_, StoreError>(())
    };
    a.with_lock("orders", slow).await.expect("done");
    assert_eq!(r.lock().expect("lock").0["portfolio:lock:orders"], "someone else");
}
