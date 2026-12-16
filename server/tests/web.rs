//! Who can reach what. Nothing here touches the network.

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use desk_server::boxes::Key;
use desk_server::store::{Place, Store};
use desk_server::web::{App, router};
use tower::ServiceExt;

const SECRET: &str = "a-made-up-secret-for-these-tests-only";

fn app() -> App {
    let key = Key::parse("CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=").expect("key");
    App::new(Store::new(Place::Folder("/nonexistent".into()), key).expect("client"), SECRET.into()).expect("client")
}

async fn ask(path: &str, auth: Option<&str>) -> (StatusCode, String, bool) {
    let mut req = Request::get(path);
    if let Some(a) = auth {
        req = req.header("authorization", a);
    }
    let res = router(app()).oneshot(req.body(Body::empty()).expect("request")).await.expect("answer");
    let private = res.headers().get("cache-control").is_some_and(|v| v == "private, no-store");
    let status = res.status();
    let body = to_bytes(res.into_body(), 10_000).await.expect("body");
    (status, String::from_utf8_lossy(&body).into_owned(), private)
}

#[tokio::test]
async fn strangers_cannot_tell_real_addresses_from_made_up_ones() {
    let wrong = format!("Bearer {SECRET}x");
    for auth in [None, Some(""), Some("Bearer "), Some(SECRET), Some(wrong.as_str()), Some("Basic abc")] {
        for path in [
            "/api/desk/asset?market=crypto&symbol=BTC",
            "/api/desk/asset",
            "/api/desk/cash",
            "/api/desk/journal",
            "/api/desk/alerts",
            "/api/desk/markets",
            "/api/desk/briefs",
            "/api/desk/overview",
            "/api/desk/radar",
            "/api/desk/ideas",
            "/api/desk/news",
            "/api/desk/crypto",
            "/api/desk/bot",
            "/api/desk/would-alert",
            "/api/jobs/alerts",
            "/api/desk/act/journal",
            "/api/telegram/handle",
            "/api/desk/stocks",
            "/api/desk/orders",
            "/api/schwab/start",
            "/api/schwab/finish",
            "/api/login/start",
            "/api/login/finish",
            "/api/login/end",
            "/nothing",
        ] {
            assert_eq!(ask(path, auth).await, (StatusCode::NOT_FOUND, "Not Found".into(), true), "{path} {auth:?}");
        }
    }
}

#[tokio::test]
async fn bad_questions_get_a_plain_answer() {
    let auth = format!("Bearer {SECRET}");
    for q in
        ["", "?market=crypto", "?market=bond&symbol=X", "?market=crypto&symbol=../etc", "?market=stock&symbol=A%20B"]
    {
        let (status, body, private) = ask(&format!("/api/desk/asset{q}"), Some(&auth)).await;
        assert_eq!((status, private), (StatusCode::BAD_REQUEST, true), "{q}");
        assert_eq!(body, r#"{"error":"That isn't a valid request"}"#, "{q}");
    }
    let (status, body, _) = ask("/api/desk/asset?market=stock&symbol=VOO", Some(&auth)).await;
    assert_eq!((status, body.contains("TWELVEDATA_API_KEY")), (StatusCode::BAD_GATEWAY, true));
}

#[tokio::test]
async fn refreshing_needs_the_secret_and_a_post() {
    // `ask` sends a GET, which isn't how this one is used.
    let auth = format!("Bearer {SECRET}");
    assert_eq!(ask("/api/desk/refresh", Some(&auth)).await.0, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(ask("/api/desk/refresh", None).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn jobs_need_the_secret_and_do_not_start_without_telegram_and_saving() {
    let auth = format!("Bearer {SECRET}");
    let wrong = format!("Bearer {SECRET}x");
    for (name, auth, want) in [
        ("alerts", &wrong, StatusCode::NOT_FOUND),
        ("sell", &auth, StatusCode::NOT_FOUND),
        ("orders", &auth, StatusCode::SERVICE_UNAVAILABLE),
        ("alerts", &auth, StatusCode::SERVICE_UNAVAILABLE),
        ("bot", &auth, StatusCode::SERVICE_UNAVAILABLE),
    ] {
        let req = Request::post(format!("/api/jobs/{name}")).header("authorization", auth);
        let res = router(app()).oneshot(req.body(Body::empty()).expect("request")).await.expect("answer");
        assert_eq!(res.status(), want, "{name}");
    }
}

#[tokio::test]
async fn health_is_open_and_says_nothing() {
    assert_eq!(ask("/health", None).await, (StatusCode::OK, "ok".into(), true));
}

#[tokio::test]
async fn nothing_about_schwab_or_buying_starts_until_it_is_set_up() {
    let auth = format!("Bearer {SECRET}");
    assert_eq!(ask("/api/desk/stocks", Some(&auth)).await.0, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(ask("/api/desk/orders?symbol=VOO", Some(&auth)).await.0, StatusCode::SERVICE_UNAVAILABLE);
    for (path, body) in [
        ("/api/desk/orders", r#"{"do":"confirm","id":"x"}"#),
        ("/api/desk/orders", r#"{"do":"review","order":{"symbol":"VOO"}}"#),
        ("/api/schwab/start", r#"{"state":"x"}"#),
        ("/api/schwab/finish", r#"{"code":"x"}"#),
    ] {
        let req = Request::post(path).header("authorization", &auth).header("content-type", "application/json");
        let res = router(app()).oneshot(req.body(Body::from(body)).expect("request")).await.expect("answer");
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE, "{path} {body}");
    }
}
