//! The addresses, and who may use them.

use crate::asset::{AssetError, Query, asset};
use crate::candles::Prices;
use crate::holdings;
use crate::net::Net;
use crate::store::Store;
use crate::{fx, pages};
use axum::extract::{Request, State, rejection::QueryRejection};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state, map_response};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use std::sync::Arc;
use subtle::ConstantTimeEq;

pub struct App {
    pub prices: Prices,
    pub store: Store,
    pub net: Net,
    pub about: About,
    pub wallets: holdings::Settings,
    /// What a caller must present. Signing in with GitHub moves here in a later step.
    pub secret: String,
}

/// What else is connected, for the pages that mention it.
#[derive(Default)]
pub struct About {
    pub ai: bool,
    pub telegram: bool,
    /// The most Claude may cost in a month.
    pub budget_usd: f64,
}

type Shared = Arc<App>;

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

fn problem(status: StatusCode, message: String) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

/// Anyone without the secret gets the same answer as for a wrong address.
async fn owner_only(State(app): State<Shared>, req: Request, next: Next) -> Response {
    let given = req.headers().get(header::AUTHORIZATION).and_then(|v| v.as_bytes().strip_prefix(b"Bearer "));
    if given.is_some_and(|g| bool::from(g.ct_eq(app.secret.as_bytes()))) { next.run(req).await } else { not_found() }
}

async fn private(mut res: Response) -> Response {
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    headers.insert("x-robots-tag", HeaderValue::from_static("noindex"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    res
}

async fn asset_route(State(app): State<Shared>, q: Result<axum::extract::Query<Query>, QueryRejection>) -> Response {
    let Ok(axum::extract::Query(q)) = q else {
        return problem(StatusCode::BAD_REQUEST, AssetError::Request.to_string());
    };
    match asset(&app.prices, &app.store, &q).await {
        Ok(a) => Json(a).into_response(),
        Err(e @ AssetError::Request) => problem(StatusCode::BAD_REQUEST, e.to_string()),
        Err(e) => problem(StatusCode::BAD_GATEWAY, e.to_string()),
    }
}

fn answer<T: serde::Serialize, E: std::fmt::Display>(result: Result<T, E>) -> Response {
    match result {
        Ok(body) => Json(body).into_response(),
        Err(e) => problem(StatusCode::BAD_GATEWAY, e.to_string()),
    }
}

fn currency(headers: &HeaderMap) -> &'static str {
    fx::chosen(headers.get(header::COOKIE).and_then(|v| v.to_str().ok()).unwrap_or_default())
}

async fn cash(State(app): State<Shared>, headers: HeaderMap) -> Response {
    Json(pages::cash(&app, currency(&headers)).await).into_response()
}

async fn journal(State(app): State<Shared>, headers: HeaderMap) -> Response {
    answer(pages::journal(&app, currency(&headers)).await)
}

async fn alerts(State(app): State<Shared>) -> Response {
    answer(pages::alert_settings(&app).await)
}

async fn markets(State(app): State<Shared>) -> Response {
    answer(pages::markets(&app).await)
}

#[derive(serde::Deserialize)]
struct Over {
    range: Option<String>,
}

async fn crypto(
    State(app): State<Shared>,
    axum::extract::Query(q): axum::extract::Query<Over>,
    headers: HeaderMap,
) -> Response {
    let range = q.range.as_deref().and_then(holdings::Range::parse).unwrap_or(holdings::Range::Month);
    Json(pages::crypto(&app, currency(&headers), range).await).into_response()
}

async fn bot(State(app): State<Shared>, headers: HeaderMap) -> Response {
    answer(pages::bot(&app, currency(&headers)).await)
}

#[derive(serde::Deserialize)]
struct One {
    id: Option<String>,
}

async fn briefs(State(app): State<Shared>, axum::extract::Query(q): axum::extract::Query<One>) -> Response {
    match q.id.filter(|id| !id.is_empty()) {
        None => answer(pages::briefs(&app).await),
        Some(id) => match pages::brief(&app, &id).await {
            Ok(None) => problem(StatusCode::BAD_GATEWAY, "That brief is no longer saved".to_owned()),
            found => answer(found),
        },
    }
}

pub fn router(app: App) -> Router {
    let app = Arc::new(app);
    Router::new()
        .route("/api/desk/asset", get(asset_route))
        .route("/api/desk/cash", get(cash))
        .route("/api/desk/journal", get(journal))
        .route("/api/desk/alerts", get(alerts))
        .route("/api/desk/markets", get(markets))
        .route("/api/desk/crypto", get(crypto))
        .route("/api/desk/bot", get(bot))
        .route("/api/desk/briefs", get(briefs))
        .fallback(|| async { not_found() })
        .layer(from_fn_with_state(app.clone(), owner_only))
        .route("/health", get(|| async { "ok" }))
        .layer(map_response(private))
        .with_state(app)
}
