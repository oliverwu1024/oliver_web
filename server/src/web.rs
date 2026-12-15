//! The addresses, and who may use them.

use crate::asset::{AssetError, Query, asset};
use crate::candles::Prices;
use crate::store::Store;
use axum::extract::{Request, State, rejection::QueryRejection};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state, map_response};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use std::sync::Arc;
use subtle::ConstantTimeEq;

pub struct App {
    pub prices: Prices,
    pub store: Store,
    /// What a caller must present. Signing in with GitHub moves here in a later step.
    pub secret: String,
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

pub fn router(app: App) -> Router {
    let app = Arc::new(app);
    Router::new()
        .route("/api/desk/asset", get(asset_route))
        .fallback(|| async { not_found() })
        .layer(from_fn_with_state(app.clone(), owner_only))
        .route("/health", get(|| async { "ok" }))
        .layer(map_response(private))
        .with_state(app)
}
