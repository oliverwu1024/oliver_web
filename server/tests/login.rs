//! Signing in, with a pretend GitHub on this computer.

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::{Json, Router, routing::get, routing::post};
use desk_server::boxes::Key;
use desk_server::candles::Prices;
use desk_server::login::{self, Finish, Finished, GitHub, Session};
use desk_server::net::Net;
use desk_server::store::{Place, Store};
use desk_server::web::App;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

type Seen = Arc<Mutex<Vec<Value>>>;

/// Knows three codes. Any other is refused.
async fn token(State(seen): State<Seen>, Json(form): Json<Value>) -> Json<Value> {
    seen.lock().expect("lock").push(form.clone());
    Json(match form["code"].as_str() {
        Some(code @ ("owner" | "stranger" | "broken")) => json!({ "access_token": code }),
        _ => json!({ "error": "bad_verification_code" }),
    })
}

async fn user(headers: HeaderMap) -> Result<Json<Value>, StatusCode> {
    match headers["authorization"].to_str().expect("text") {
        "Bearer owner" => Ok(Json(json!({ "id": 12345, "login": "someone" }))),
        // A name can be taken over, so it must not matter.
        "Bearer stranger" => Ok(Json(json!({ "id": 99, "login": "12345" }))),
        _ => Err(StatusCode::BAD_GATEWAY),
    }
}

async fn setup(name: &str) -> (App, GitHub, Seen, PathBuf) {
    let dir = std::env::temp_dir().join(format!("desk-login-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("folder");
    let seen = Seen::default();
    let fake = Router::new().route("/login/oauth/access_token", post(token)).route("/user", get(user));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("port");
    let host = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(axum::serve(listener, fake.with_state(seen.clone())).into_future());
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
    let github = GitHub { client: "app".into(), secret: "shh".into(), owner: "12345".into(), test_host: Some(host) };
    (app, github, seen, dir)
}

fn begin(app: &App, github: &GitHub) -> (HashMap<String, String>, String) {
    let s = login::start(app, github).expect("started");
    let url = reqwest::Url::parse(&s.url).expect("an address");
    (url.query_pairs().into_owned().collect(), s.started)
}

async fn sessions(app: &App) -> Vec<Session> {
    app.store.read("sessions").await.expect("read").unwrap_or_default()
}

#[tokio::test]
async fn the_owner_gets_a_session_and_can_end_it() {
    let (app, github, seen, dir) = setup("owner").await;
    let (sent, started) = begin(&app, &github);
    assert_eq!((sent["client_id"].as_str(), sent["code_challenge_method"].as_str()), ("app", "S256"));
    assert!(sent["state"].len() == 43 && !started.contains(&sent["state"]));
    assert!(!sent.values().any(|v| v.contains("shh")), "the secret never goes to the browser");

    let x = Finish { code: "owner".into(), state: sent["state"].clone(), started };
    let Finished::In(session) = login::finish(&app, &github, &x).await.expect("finished") else { panic!("refused") };
    let form = seen.lock().expect("lock")[0].clone();
    // GitHub checks this pair, so a stolen code is no use to anyone else.
    let verifier = form["code_verifier"].as_str().expect("there");
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    let hash = URL_SAFE_NO_PAD.decode(&sent["code_challenge"]).expect("base64");
    assert_eq!(login::fingerprint(verifier), hash.iter().map(|b| format!("{b:02x}")).collect::<String>());
    assert_eq!(form["redirect_uri"], sent["redirect_uri"].as_str());

    let saved = sessions(&app).await;
    assert_eq!((saved.len(), saved[0].id.as_str()), (1, login::fingerprint(&session).as_str()));
    assert!(!serde_json::to_string(&saved).expect("json").contains(&session), "only a fingerprint is kept");
    login::end(&app, "another").await.expect("nothing to do");
    assert_eq!(sessions(&app).await.len(), 1);
    login::end(&app, &session).await.expect("ended");
    assert_eq!(sessions(&app).await, []);
    std::fs::remove_dir_all(dir).expect("cleaned up");
}

#[tokio::test]
async fn nobody_else_gets_in() {
    let (app, github, seen, dir) = setup("others").await;
    let (sent, started) = begin(&app, &github);
    let (other, _) = begin(&app, &github);
    let finish = |code: &str, state: &str, started: &str| Finish {
        code: code.into(),
        state: state.into(),
        started: started.into(),
    };
    let old = json!({ "login_state": "s", "verifier": "v", "until": 1 });
    let old = app.store.lock(&old).expect("locked");
    let something_else = app.store.lock(&json!([1])).expect("locked");
    for x in [
        finish("owner", &other["state"], &started), // someone else's link
        finish("owner", "", &started),
        finish("owner", &sent["state"], "made up"),
        finish("owner", &sent["state"], &something_else),
        finish("owner", "s", &old),
    ] {
        let got = login::finish(&app, &github, &x).await.expect("an answer");
        assert!(matches!(got, Finished::Refused(_)), "{got:?}");
    }
    assert!(seen.lock().expect("lock").is_empty(), "GitHub isn't even asked");
    let state = &sent["state"];
    let stranger = login::finish(&app, &github, &finish("stranger", state, &started)).await;
    assert_eq!(stranger.expect("an answer"), Finished::Refused("another account"));
    // Something is broken: the website then uses its own sign-in.
    for code in ["expired", "broken"] {
        assert!(login::finish(&app, &github, &finish(code, state, &started)).await.is_err(), "{code}");
    }
    assert_eq!(sessions(&app).await, []);
    std::fs::remove_dir_all(dir).expect("cleaned up");
}

#[tokio::test]
async fn old_sessions_are_dropped() {
    let (app, github, _, dir) = setup("old").await;
    let until = |n: i64| jiff::Timestamp::now().as_millisecond() + n;
    let many: Vec<Session> = (0..12)
        .map(|i| Session { id: i.to_string(), github: "12345".into(), until: until(if i < 2 { -1 } else { 60_000 }) })
        .collect();
    app.store.write("sessions", &many).await.expect("saved");
    let (sent, started) = begin(&app, &github);
    let x = Finish { code: "owner".into(), state: sent["state"].clone(), started };
    assert!(matches!(login::finish(&app, &github, &x).await, Ok(Finished::In(_))));
    let left = sessions(&app).await;
    assert_eq!((left.len(), left[0].id.as_str()), (10, "3"));
    std::fs::remove_dir_all(dir).expect("cleaned up");
}
