//! The addresses, and who may use them.

use crate::ai::Claude;
use crate::asset::{AssetError, Query, asset};
use crate::candles::{Market, Prices, clean_symbol};
use crate::holdings;
use crate::login::{self, Finish, Finished, GitHub};
use crate::net::Net;
use crate::store::Store;
use crate::telegram::{SITE, Telegram};
use crate::{briefs, buying, changes, commands, fx, jobs, pages, place, records, schwab, stocks};
use axum::extract::{Path, Request, State, rejection::QueryRejection};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state, map_response};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, PoisonError, RwLock};
use subtle::ConstantTimeEq;

pub struct App {
    pub prices: Prices,
    pub store: Store,
    pub net: Net,
    /// None until Claude's key is set here.
    pub claude: Option<Claude>,
    /// Held while a brief is being written, so asking twice doesn't pay twice.
    pub writing: tokio::sync::Mutex<()>,
    /// Filled by `load_settings`.
    pub wallets: RwLock<Arc<holdings::Settings>>,
    pub telegram_token: Option<String>,
    /// A pretend Telegram, for trying things out.
    pub telegram_host: Option<String>,
    /// Filled by `load_settings`.
    pub told: RwLock<Told>,
    /// None until GitHub's client secret is set here.
    pub github_secret: Option<String>,
    /// A pretend GitHub, for trying things out.
    pub github_host: Option<String>,
    /// Held while the list of sessions changes.
    pub signing_in: tokio::sync::Mutex<()>,
    pub schwab: crate::schwab::Access,
    /// What the website must present.
    pub secret: String,
}

/// A setting from this program's own environment.
pub fn setting(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

impl App {
    /// With nothing set up but storage. Everything else is off until it is filled in.
    pub fn new(store: Store, secret: String) -> Result<Self, reqwest::Error> {
        Ok(Self {
            prices: Prices::new()?,
            store,
            net: Net::new()?,
            claude: None,
            writing: Default::default(),
            wallets: Default::default(),
            telegram_token: None,
            telegram_host: None,
            github_secret: None,
            github_host: None,
            signing_in: Default::default(),
            told: Default::default(),
            schwab: Default::default(),
            secret,
        })
    }

    /// Where Schwab sends the owner back to. It has to match what is registered there exactly.
    pub fn schwab_callback(&self) -> String {
        let told = self.told.read().unwrap_or_else(PoisonError::into_inner).schwab_callback.clone();
        told.unwrap_or_else(|| format!("{SITE}/api/schwab/callback"))
    }

    /// The most one order may cost, and the most in one New York day.
    pub fn order_limits(&self) -> (f64, f64) {
        let told = self.told.read().unwrap_or_else(PoisonError::into_inner);
        let limit = |v: Option<f64>| v.filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(1_000.0);
        (limit(told.order_max_usd), limit(told.day_max_usd))
    }

    pub fn wallets(&self) -> Arc<holdings::Settings> {
        self.wallets.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// None until both the bot's token and the owner's id are known.
    pub fn telegram(&self) -> Option<Telegram> {
        let owner = self.told.read().unwrap_or_else(PoisonError::into_inner).telegram_owner.clone();
        let mut telegram = Telegram::new(self.net.http.clone(), self.telegram_token.clone()?, owner?)?;
        if let Some(host) = &self.telegram_host {
            telegram.host = host.clone();
        }
        Some(telegram)
    }

    /// None until the client secret, the client id and the owner's number are all known.
    fn github(&self) -> Option<GitHub> {
        let told = self.told.read().unwrap_or_else(PoisonError::into_inner);
        Some(GitHub {
            client: told.github_client.clone()?,
            secret: self.github_secret.clone()?,
            owner: told.github_owner.clone()?,
            test_host: self.github_host.clone(),
        })
    }

    /// The most Claude may cost in a month.
    pub fn budget_usd(&self) -> f64 {
        let told = self.told.read().unwrap_or_else(PoisonError::into_inner).budget_usd;
        told.filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(60.0)
    }

    /// Wallets and price sources: from the environment, or else as the website
    /// last shared them through the encrypted storage.
    /// False if they couldn't be read, and then nothing may be bought: a lower limit could have been missed.
    pub async fn load_settings(&self) -> bool {
        let found = self.store.read::<HashMap<String, String>>("server-settings").await;
        let known = matches!(found, Ok(Some(_)));
        let shared = found.unwrap_or_else(|e| {
            eprintln!("[settings] {e}");
            None
        });
        let shared = shared.unwrap_or_default();
        let get = |name: &str| setting(name).or_else(|| shared.get(name).cloned());
        *self.told.write().unwrap_or_else(PoisonError::into_inner) = Told {
            telegram_owner: get("ALLOWED_TELEGRAM_USER_ID"),
            budget_usd: get("AI_MONTHLY_BUDGET_USD").and_then(|v| v.parse().ok()),
            github_client: get("AUTH_GITHUB_ID"),
            github_owner: get("ALLOWED_GITHUB_ID"),
            schwab_callback: get("SCHWAB_CALLBACK_URL"),
            order_max_usd: get("ORDER_MAX_USD").and_then(|v| v.parse().ok()),
            day_max_usd: get("ORDER_DAILY_MAX_USD").and_then(|v| v.parse().ok()),
        };
        self.prices.set_twelve_data_key(get("TWELVEDATA_API_KEY"));
        *self.wallets.write().unwrap_or_else(PoisonError::into_inner) = Arc::new(holdings::Settings::read(get));
        known
    }
}

/// What the website or the environment says about the owner's choices.
#[derive(Default)]
pub struct Told {
    /// The only Telegram account it writes to.
    pub telegram_owner: Option<String>,
    pub budget_usd: Option<f64>,
    pub github_client: Option<String>,
    /// The only GitHub account that may sign in.
    pub github_owner: Option<String>,
    pub schwab_callback: Option<String>,
    pub order_max_usd: Option<f64>,
    pub day_max_usd: Option<f64>,
}

type Shared = Arc<App>;

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

fn problem(status: StatusCode, message: String) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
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
    match asset(&app, &q).await {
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

async fn refresh(State(app): State<Shared>) -> Response {
    tokio::join!(app.net.forget(), app.prices.forget(), app.load_settings());
    StatusCode::NO_CONTENT.into_response()
}

async fn overview(State(app): State<Shared>, headers: HeaderMap) -> Response {
    Json(pages::overview(&app, currency(&headers)).await).into_response()
}

async fn radar(State(app): State<Shared>, headers: HeaderMap) -> Response {
    Json(pages::radar_scores(&app, currency(&headers)).await).into_response()
}

async fn ideas(State(app): State<Shared>) -> Response {
    Json(pages::ideas(&app).await).into_response()
}

#[derive(serde::Deserialize)]
struct NewsQuery {
    all: Option<String>,
    market: Option<String>,
    symbol: Option<String>,
}

/// A few stories on everything followed, all of them with ?all=1, or one asset's with ?market=&symbol=.
async fn news(State(app): State<Shared>, axum::extract::Query(q): axum::extract::Query<NewsQuery>) -> Response {
    let Some(symbol) = q.symbol else {
        return if q.all.is_some() {
            Json(pages::news_page(&app).await).into_response()
        } else {
            Json(pages::headlines(&app).await).into_response()
        };
    };
    let market = match q.market.as_deref() {
        Some("crypto") => Some(Market::Crypto),
        Some("stock") => Some(Market::Stock),
        _ => None,
    };
    match market.zip(clean_symbol(&symbol)) {
        Some((market, symbol)) => Json(pages::headlines_about(&app, market, symbol).await).into_response(),
        None => problem(StatusCode::BAD_REQUEST, AssetError::Request.to_string()),
    }
}

#[derive(serde::Deserialize)]
struct One {
    id: Option<String>,
}

/// The saved AI chats, or one of them by ?id=.
async fn chats(State(app): State<Shared>, axum::extract::Query(q): axum::extract::Query<One>) -> Response {
    let now = jiff::Timestamp::now().as_millisecond();
    answer(crate::chats::page(&app, q.id.as_deref().filter(|id| !id.is_empty()), now).await)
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

/// The alerts that are true right now, sent before or not. Only for comparing with the site.
async fn would_alert(State(app): State<Shared>) -> Response {
    answer(jobs::would_alert(&app, jiff::Timestamp::now().as_millisecond()).await)
}

/// For the schedule, and for the button on the page.
async fn snapshot(app: &App) -> Result<(serde_json::Value, serde_json::Value), changes::Problem> {
    Ok(match records::take_snapshot(app).await? {
        records::Taken::Saved { partial } => {
            let message = if partial { "Saved, but some sources were missing" } else { "Saved" };
            (json!({ "status": "saved", "partial": partial }), json!({ "ok": true, "message": message }))
        }
        records::Taken::Skipped(why) => {
            (json!({ "status": "skipped", "reason": why }), json!({ "ok": false, "message": why }))
        }
    })
}

fn not_ready() -> Response {
    (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "status": "not-ready" }))).into_response()
}

/// A change made on a page. The site has already checked that it came from the owner.
async fn act(State(app): State<Shared>, Path(name): Path<String>, body: Option<Json<serde_json::Value>>) -> Response {
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let needs_claude = ["brief", "ask", "chat-send"].contains(&name.as_str());
    let saves = app.store.writable() || app.store.check_writable().await;
    if !saves || (needs_claude && app.claude.is_none()) {
        return not_ready();
    }
    let done = match name.as_str() {
        "snapshot" => snapshot(&app).await.map(|(_, answer)| Some(answer)),
        _ => changes::act(&app, &name, &body).await,
    };
    match done {
        Ok(Some(answer)) => {
            println!("[change:{name}] done");
            Json(answer).into_response()
        }
        Ok(None) => not_found(),
        Err(e) => {
            eprintln!("[change:{name}] {e}");
            let why = "That didn't work. Check whether it was saved before trying again.";
            problem(StatusCode::INTERNAL_SERVER_ERROR, why.into())
        }
    }
}

/// One Telegram message, passed on by the site. The answer goes to Telegram.
async fn telegram(State(app): State<Shared>, Json(update): Json<serde_json::Value>) -> Response {
    let saves = app.store.writable() || app.store.check_writable().await;
    if !saves || app.telegram().is_none() || app.claude.is_none() {
        eprintln!("[telegram] not ready: it needs TELEGRAM_BOT_TOKEN, ANTHROPIC_API_KEY and a token that can save");
        return not_ready();
    }
    match commands::handle(&app, &update).await {
        Ok(status) => {
            println!("[telegram] {status}");
            Json(json!({ "status": status })).into_response()
        }
        Err(e) => {
            eprintln!("[telegram] {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "status": "error" }))).into_response()
        }
    }
}

const NOT_BUYING: &str = "it needs ORDERS_ENABLED=1, SCHWAB_CLIENT_ID and SCHWAB_CLIENT_SECRET";

/// Public market data for the demo. The site passes it on to anyone, so it never holds anything of the owner's.
async fn demo_market(State(app): State<Shared>) -> Response {
    match crate::demo::market(app, jiff::Timestamp::now().as_millisecond()).await {
        Some(s) => Json(s).into_response(),
        None => problem(StatusCode::SERVICE_UNAVAILABLE, "No market data yet".into()),
    }
}

/// The Stocks page's chart: shares' value against their cost, by day. Asked for only when it's opened.
async fn stocks_history(State(app): State<Shared>, headers: HeaderMap) -> Response {
    if app.schwab.keys.is_none() {
        return not_ready();
    }
    let now = jiff::Timestamp::now().as_millisecond();
    let (shown, b) = tokio::join!(crate::fx::display(&app.net, currency(&headers)), crate::schwab::brokerage(&app));
    let live = b.data.as_ref().filter(|_| b.status == crate::schwab::Status::Ok);
    let points = crate::stock_history::page(&app, live, now).await;
    Json(json!({ "currency": shown.currency, "perUsd": shown.per_usd, "points": points })).into_response()
}

async fn stocks_page(State(app): State<Shared>, headers: HeaderMap) -> Response {
    if app.schwab.keys.is_none() {
        return not_ready(); // the site still looks after Schwab
    }
    Json(stocks::page(&app, currency(&headers), jiff::Timestamp::now().as_millisecond()).await).into_response()
}

#[derive(serde::Deserialize)]
struct Ticker {
    symbol: Option<String>,
}

async fn lookup(State(app): State<Shared>, axum::extract::Query(q): axum::extract::Query<Ticker>) -> Response {
    if app.schwab.keys.is_none() {
        return not_ready();
    }
    Json(stocks::lookup(&app, &q.symbol.unwrap_or_default()).await).into_response()
}

#[derive(serde::Deserialize)]
struct OrderStep {
    r#do: String,
    #[serde(default)]
    id: String,
    /// Only read when reviewing. Confirming goes by the id alone.
    #[serde(default)]
    order: serde_json::Value,
}

/// The owner's two steps to buy, and cancelling. The site has checked that it is the owner, on its own page.
async fn order_step(State(app): State<Shared>, Json(x): Json<OrderStep>) -> Response {
    let saves = app.store.writable() || app.store.check_writable().await;
    if !saves || !place::enabled(&app) {
        eprintln!("[order] not ready: {NOT_BUYING}, and a token that can save");
        return not_ready();
    }
    if !app.load_settings().await {
        eprintln!("[order] not ready: the settings couldn't be read, so the limits aren't known");
        return not_ready();
    }
    let step = x.r#do.clone();
    // On its own, so an order that is on its way is followed to the end even if the site stops waiting.
    let work = tokio::spawn(async move {
        let now = jiff::Timestamp::now().as_millisecond();
        Some(match x.r#do.as_str() {
            "review" => buying::review(&app, &x.order, now).await,
            "confirm" => buying::confirm(&app, &x.id, now).await,
            "cancel" => buying::cancel(&app, &x.id, now).await,
            "cancel-scheduled" => buying::cancel_scheduled(&app, &x.id).await,
            "list-confirm" => buying::confirm_list(&app, &x.id, now).await,
            "list-stop" => buying::stop_list(&app, &x.id, now).await,
            _ => return None,
        })
    });
    match work.await {
        Ok(Some(answer)) => {
            println!(
                "[order:{step}] {}",
                if answer["ok"] == true || answer["step"] == "review" { "done" } else { "stopped" }
            );
            Json(answer).into_response()
        }
        Ok(None) => problem(StatusCode::BAD_REQUEST, AssetError::Request.to_string()),
        Err(_) => problem(StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong".into()),
    }
}

#[derive(serde::Deserialize)]
struct SignIn {
    #[serde(default)]
    state: String,
    #[serde(default)]
    code: String,
}

/// The sign-in at Schwab: where to send the owner, what to do with the code, and forgetting it.
async fn schwab_step(State(app): State<Shared>, Path(step): Path<String>, Json(x): Json<SignIn>) -> Response {
    let saves = app.store.writable() || app.store.check_writable().await;
    if !saves || app.schwab.keys.is_none() {
        return not_ready();
    }
    app.load_settings().await; // for the address Schwab sends the owner back to
    let done = match step.as_str() {
        "start" => return Json(json!({ "url": schwab::sign_in_address(&app, &x.state) })).into_response(),
        "finish" => schwab::finish_sign_in(&app, &x.code).await.map_err(|e| e.to_string()),
        "disconnect" => schwab::disconnect(&app).await.map(|()| true).map_err(|e| e.to_string()),
        _ => return not_found(),
    };
    match done {
        Ok(ok) => {
            println!("[schwab:{step}] {}", if ok { "done" } else { "refused" });
            Json(json!({ "ok": ok })).into_response()
        }
        Err(e) => {
            eprintln!("[schwab:{step}] {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "status": "error" }))).into_response()
        }
    }
}

/// Everything signing in needs, or None, and then the website signs people in itself.
async fn ready_to_sign_in(app: &App) -> Option<GitHub> {
    if app.github().is_none() {
        app.load_settings().await; // the website may have shared the ids just now
    }
    let saves = app.store.writable() || app.store.check_writable().await;
    let github = app.github().filter(|_| saves);
    if github.is_none() {
        eprintln!("[login] not ready: it needs AUTH_GITHUB_SECRET, the website's settings and a token that can save");
    }
    github
}

fn login_problem(e: changes::Problem) -> Response {
    eprintln!("[login] {e}");
    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "status": "error" }))).into_response()
}

async fn login_start(State(app): State<Shared>) -> Response {
    let Some(github) = ready_to_sign_in(&app).await else { return not_ready() };
    login::start(&app, &github).map_or_else(login_problem, |s| Json(s).into_response())
}

async fn login_finish(State(app): State<Shared>, Json(x): Json<Finish>) -> Response {
    let Some(github) = ready_to_sign_in(&app).await else { return not_ready() };
    match login::finish(&app, &github, &x).await {
        Ok(Finished::In(session)) => {
            println!("[login] the owner signed in");
            Json(json!({ "session": session, "seconds": login::SESSION_SECONDS })).into_response()
        }
        Ok(Finished::Refused(why)) => {
            println!("[login] refused: {why}");
            Json(json!({ "refused": why })).into_response()
        }
        Err(e) => login_problem(e),
    }
}

#[derive(serde::Deserialize)]
struct Leaving {
    session: String,
}

async fn login_end(State(app): State<Shared>, Json(x): Json<Leaving>) -> Response {
    match login::end(&app, &x.session).await {
        Ok(()) => {
            println!("[login] signed out");
            Json(json!({ "status": "ok" })).into_response()
        }
        Err(e) => login_problem(e),
    }
}

/// Replies with a status only, never with portfolio data.
async fn job(State(app): State<Shared>, Path(name): Path<String>) -> Response {
    let reply = |code: StatusCode, body: serde_json::Value| (code, Json(body)).into_response();
    let brief = briefs::kind(&name);
    if brief.is_none() && !["alerts", "bot", "orders", "snapshot", "backup"].contains(&name.as_str()) {
        return not_found();
    }
    // A job that can't save what it sent would send it again next time, so it doesn't start.
    let telegram = app.telegram().is_some();
    if !telegram || !(app.store.writable() || app.store.check_writable().await) {
        let why = match (telegram, app.telegram_token.is_some()) {
            (true, _) => "saved data is read only",
            (false, false) => "TELEGRAM_BOT_TOKEN is not set",
            (false, true) => "the owner's Telegram id isn't known, open the check page on the site once",
        };
        eprintln!("[job:{name}] not ready: {why}");
        return reply(StatusCode::SERVICE_UNAVAILABLE, json!({ "status": "not-ready" }));
    }
    if brief.is_some() && app.claude.is_none() {
        eprintln!("[job:{name}] not ready: ANTHROPIC_API_KEY is not set");
        return reply(StatusCode::SERVICE_UNAVAILABLE, json!({ "status": "not-ready" }));
    }
    if name == "orders" && !place::enabled(&app) {
        eprintln!("[job:orders] not ready: {NOT_BUYING}");
        return reply(StatusCode::SERVICE_UNAVAILABLE, json!({ "status": "not-ready" }));
    }
    // The site shares them again before it asks.
    if name != "bot" && !app.load_settings().await && name == "orders" {
        eprintln!("[job:orders] not ready: the settings couldn't be read, so the limits aren't known");
        return reply(StatusCode::SERVICE_UNAVAILABLE, json!({ "status": "not-ready" }));
    }
    let now = jiff::Timestamp::now().as_millisecond();
    if name == "alerts"
        && app.schwab.keys.is_some()
        && let Err(e) = buying::sync(&app, now).await
    {
        eprintln!("[orders] {e}");
    }
    let done = match name.as_str() {
        _ if let Some(kind) = brief => briefs::run(&app, &name, kind).await.map(|s| json!({ "status": s })),
        "snapshot" => snapshot(&app).await.map(|(body, _)| body),
        "backup" => records::send_backup(&app).await.map(|s| json!({ "status": s })),
        "orders" => {
            let app = app.clone();
            // Carries on even if the site stops waiting for the answer.
            let work = tokio::spawn(async move {
                let scheduled = buying::run_scheduled(&app, now).await?;
                Ok::<_, Box<dyn std::error::Error + Send + Sync>>(scheduled + buying::run_list(&app, now).await?)
            });
            let ran = work.await.unwrap_or_else(|e| Err(e.into()));
            ran.map(|n| json!({ "status": if n > 0 { "ran" } else { "idle" } }))
        }
        "alerts" => jobs::run_alerts(&app, now).await.map(|n| json!({ "status": "ok", "alerts": n })),
        _ => jobs::run_bot(&app, now).await.map(|n| json!({ "status": if n > 0 { "sent" } else { "idle" } })),
    };
    match done {
        Ok(body) => {
            // A status and a count, nothing about the portfolio. Orders are checked every minute, so only real ones are logged.
            if name != "orders" || body["status"] != "idle" {
                println!("[job:{name}] done: {body}");
            }
            reply(StatusCode::OK, body)
        }
        Err(e) => {
            eprintln!("[job:{name}] {e}");
            reply(StatusCode::INTERNAL_SERVER_ERROR, json!({ "status": "error" }))
        }
    }
}

pub fn router(app: App) -> Router {
    let app = Arc::new(app);
    Router::new()
        .route("/api/desk/asset", get(asset_route))
        .route("/api/desk/refresh", axum::routing::post(refresh))
        .route("/api/desk/overview", get(overview))
        .route("/api/desk/radar", get(radar))
        .route("/api/desk/ideas", get(ideas))
        .route("/api/desk/news", get(news))
        .route("/api/desk/cash", get(cash))
        .route("/api/desk/journal", get(journal))
        .route("/api/desk/alerts", get(alerts))
        .route("/api/desk/markets", get(markets))
        .route("/api/desk/crypto", get(crypto))
        .route("/api/desk/bot", get(bot))
        .route("/api/desk/briefs", get(briefs))
        .route("/api/desk/chats", get(chats))
        .route("/api/desk/would-alert", get(would_alert))
        .route("/api/desk/act/{name}", axum::routing::post(act))
        .route("/api/telegram/handle", axum::routing::post(telegram))
        .route("/api/jobs/{name}", axum::routing::post(job))
        .route("/api/desk/stocks", get(stocks_page))
        .route("/api/desk/stocks-history", get(stocks_history))
        .route("/api/demo/market", get(demo_market))
        .route("/api/desk/orders", get(lookup).post(order_step))
        .route("/api/schwab/{step}", axum::routing::post(schwab_step))
        .route("/api/login/start", axum::routing::post(login_start))
        .route("/api/login/finish", axum::routing::post(login_finish))
        .route("/api/login/end", axum::routing::post(login_end))
        .fallback(|| async { not_found() })
        .layer(from_fn_with_state(app.clone(), owner_only))
        .route("/health", get(|| async { "ok" }))
        .layer(map_response(private))
        .with_state(app)
}
