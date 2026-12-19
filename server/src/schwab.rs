//! Schwab: the sign-in, and reading the account and prices.
//!
//! The owner signs in on Schwab's own site, and only a one-time code comes back.
//! An access token lasts 30 minutes and is renewed here or on the website,
//! whichever needs it first. They take turns through a shared lock, so one never
//! renews while the other is. After 7 days Schwab wants a new sign-in.
//!
//! Nothing here can place or cancel an order. That is in `place.rs`.

use crate::market::Candle;
use crate::order::BuyOrder;
use crate::store::StoreError;
use crate::web::App;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

const DOC: &str = "schwab-tokens";
const POSITIONS: &str = "schwab-positions";

/// How to reach Schwab.
pub struct Access {
    /// The app's key and secret. Without them this part uses what the website renewed.
    pub keys: Option<(String, String)>,
    pub host: String,
    /// A pretend Schwab on this computer, where nothing is real.
    pub pretend: bool,
    /// The master switch for buying, off unless it is set on this server.
    pub buying: bool,
    /// How long to wait for a market order to fill before answering.
    pub pause: Duration,
    /// Time between the orders of a list, so Schwab is never rushed.
    pub pace: Duration,
}

impl Default for Access {
    fn default() -> Self {
        let host = "https://api.schwabapi.com".to_owned();
        Self {
            keys: None,
            host,
            pretend: false,
            buying: false,
            pause: Duration::from_millis(1_500),
            pace: Duration::from_secs(4),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SchwabError {
    #[error("Schwab sign-in has expired")]
    SignedOut,
    #[error("The Schwab sign-in has to be renewed by the website first")]
    Waiting,
    #[error("Schwab isn't set up")]
    NoKeys,
    #[error("Schwab didn't answer")]
    Silent,
    #[error("Schwab responded {0}")]
    Status(u16),
    #[error("Schwab sent something unexpected")]
    Shape,
    #[error("Ordering works with exactly one Schwab account for now")]
    Accounts,
    #[error(transparent)]
    Store(#[from] StoreError),
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tokens {
    access: String,
    access_expires: i64,
    refresh: String,
    connected_at: i64,
    /// Schwab refused to renew it. Only a new sign-in helps.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    rejected: bool,
}

fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}

async fn saved(app: &App) -> Result<Option<Tokens>, StoreError> {
    Ok(app.store.read::<Option<Tokens>>(DOC).await?.flatten())
}

/// Where Schwab sends the owner to sign in.
pub fn sign_in_address(app: &App, state: &str) -> Option<String> {
    let (id, _) = app.schwab.keys.as_ref()?;
    let query =
        [("response_type", "code"), ("client_id", id), ("redirect_uri", &app.schwab_callback()), ("state", state)];
    let url = format!("{}/v1/oauth/authorize", app.schwab.host);
    reqwest::Url::parse_with_params(&url, query).ok().map(Into::into)
}

#[derive(Deserialize)]
struct Granted {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
}

/// None if Schwab refused. Must finish well within the ten seconds a lock lasts.
async fn ask_for_tokens(app: &App, form: &[(&str, &str)]) -> Result<Option<Granted>, SchwabError> {
    let (id, secret) = app.schwab.keys.as_ref().ok_or(SchwabError::NoKeys)?;
    let body = reqwest::Url::parse_with_params("http://form.invalid", form).map_err(|_| SchwabError::Shape)?;
    let request = app.net.http.post(format!("{}/v1/oauth/token", app.schwab.host)).basic_auth(id, Some(secret));
    let request = request.header("content-type", "application/x-www-form-urlencoded");
    let request = request.body(body.query().unwrap_or_default().to_owned()).timeout(Duration::from_secs(7));
    let reply = request.send().await.map_err(|_| SchwabError::Silent)?;
    match reply.status().as_u16() {
        400 | 401 => Ok(None),
        200..300 => reply.json().await.map(Some).map_err(|_| SchwabError::Shape),
        other => Err(SchwabError::Status(other)),
    }
}

/// Swaps the one-time code for tokens. False if Schwab refused it: codes last only seconds.
pub async fn finish_sign_in(app: &App, code: &str) -> Result<bool, SchwabError> {
    let callback = app.schwab_callback();
    let form = [("grant_type", "authorization_code"), ("code", code), ("redirect_uri", &callback)];
    let Some(Granted { access_token, refresh_token: Some(refresh), expires_in }) = ask_for_tokens(app, &form).await?
    else {
        return Ok(false);
    };
    let now = now_ms();
    let access_expires = now + expires_in.unwrap_or(1_800) * 1_000;
    let new = Tokens { access: access_token, access_expires, refresh, connected_at: now, rejected: false };
    app.store.write(DOC, &new).await?;
    Ok(true)
}

/// Forgets the sign-in and the positions read with it.
pub async fn disconnect(app: &App) -> Result<(), StoreError> {
    app.store.write(DOC, &Value::Null).await?;
    app.store.write(POSITIONS, &Value::Null).await
}

/// A token that works now, renewed if needed. `refused` is one that Schwab just turned down.
pub(crate) async fn token(app: &App, refused: Option<&str>) -> Result<String, SchwabError> {
    let good = |t: Option<Tokens>| {
        t.filter(|t| !t.rejected && now_ms() < t.connected_at + SIGN_IN_MS).ok_or(SchwabError::SignedOut)
    };
    let fresh = |t: &Tokens, spare: i64| now_ms() < t.access_expires - spare && refused != Some(t.access.as_str());
    let t = good(saved(app).await?)?;
    if fresh(&t, 120_000) {
        return Ok(t.access);
    }
    if app.schwab.keys.is_none() {
        return if fresh(&t, 15_000) { Ok(t.access) } else { Err(SchwabError::Waiting) };
    }
    let renew = async {
        // Someone may have renewed it while we waited for our turn.
        let t = good(saved(app).await?)?;
        if fresh(&t, 120_000) {
            return Ok(t.access);
        }
        let form = [("grant_type", "refresh_token"), ("refresh_token", t.refresh.as_str())];
        let Some(new) = ask_for_tokens(app, &form).await? else {
            app.store.write(DOC, &Tokens { rejected: true, ..t }).await?;
            return Err(SchwabError::SignedOut);
        };
        // The 7 days count from the sign-in, not from this.
        let next = Tokens {
            access: new.access_token,
            access_expires: now_ms() + new.expires_in.unwrap_or(1_800) * 1_000,
            refresh: new.refresh_token.unwrap_or(t.refresh),
            ..t
        };
        app.store.write(DOC, &next).await?;
        Ok(next.access)
    };
    app.store.with_lock("schwab-sign-in", renew).await
}

/// GET `path`, which must start with a slash and never holds anything typed by a person.
pub async fn get<T: DeserializeOwned>(app: &App, path: &str) -> Result<T, SchwabError> {
    let mut refused: Option<String> = None;
    loop {
        let token = token(app, refused.as_deref()).await?;
        let request = app.net.http.get(format!("{}{path}", app.schwab.host)).bearer_auth(&token);
        let reply = request.timeout(Duration::from_secs(15)).send().await.map_err(|_| SchwabError::Silent)?;
        match reply.status().as_u16() {
            200..300 => return reply.json().await.map_err(|_| SchwabError::Shape),
            401 if refused.is_none() && app.schwab.keys.is_some() => refused = Some(token), // cut short: renew once
            other => return Err(SchwabError::Status(other)),
        }
    }
}

/// Schwab's own id for an account in an order's address. Never anything else.
pub(crate) fn is_account_hash(hash: &str) -> bool {
    (16..=128).contains(&hash.len()) && hash.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub async fn account_hash(app: &App) -> Result<String, SchwabError> {
    let accounts: Vec<Value> = get(app, "/trader/v1/accounts/accountNumbers").await?;
    let [only] = &accounts[..] else { return Err(SchwabError::Accounts) };
    let hash = only["hashValue"].as_str().filter(|h| is_account_hash(h));
    hash.map(str::to_owned).ok_or(SchwabError::Shape)
}

/// Asks Schwab to check an order WITHOUT placing it. The address is fixed, so this can't buy.
pub async fn preview(app: &App, hash: &str, order: &BuyOrder) -> Result<(u16, Value), SchwabError> {
    if !is_account_hash(hash) {
        return Err(SchwabError::Shape);
    }
    let mut refused: Option<String> = None;
    loop {
        let token = token(app, refused.as_deref()).await?;
        let url = format!("{}/trader/v1/accounts/{hash}/previewOrder", app.schwab.host);
        let request = app.net.http.post(url).bearer_auth(&token).json(order).timeout(Duration::from_secs(15));
        let reply = request.send().await.map_err(|_| SchwabError::Silent)?;
        let status = reply.status().as_u16();
        if status == 401 && refused.is_none() {
            refused = Some(token);
            continue;
        }
        return Ok((status, reply.json().await.unwrap_or_default()));
    }
}

/// When and at what price a stock last traded.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    /// The last trade in any session, including extended and overnight hours.
    pub last_usd: f64,
    /// Unix milliseconds.
    pub last_at: f64,
    pub regular_usd: Option<f64>,
    /// Worked out from Schwab's own dollar change.
    pub prev_close_usd: Option<f64>,
    pub change_pct: Option<f64>,
}

/// Symbols without a price or a time are left out.
pub fn parse_quotes(body: &Value) -> HashMap<String, Quote> {
    let above_zero = |v: &Value| v.as_f64().filter(|n| *n > 0.0);
    let mut out = HashMap::new();
    for (symbol, q) in body.as_object().into_iter().flatten() {
        let trades = [
            (&q["quote"]["lastPrice"], &q["quote"]["tradeTime"]),
            (&q["extended"]["lastPrice"], &q["extended"]["tradeTime"]),
            (&q["regular"]["regularMarketLastPrice"], &q["regular"]["regularMarketTradeTime"]),
        ];
        let newest = trades
            .into_iter()
            .filter_map(|(p, t)| Some((above_zero(p)?, above_zero(t)?)))
            .reduce(|a, b| if b.1 > a.1 { b } else { a });
        let Some((last_usd, last_at)) = newest else { continue };
        let prev_close_usd = above_zero(&q["quote"]["lastPrice"])
            .zip(q["quote"]["netChange"].as_f64())
            .map(|(price, change)| price - change)
            .filter(|p| *p > 0.0);
        let quote = Quote {
            last_usd,
            last_at,
            regular_usd: above_zero(&q["regular"]["regularMarketLastPrice"]),
            prev_close_usd,
            change_pct: prev_close_usd.map(|p| (last_usd / p - 1.0) * 100.0),
        };
        out.insert(symbol.replace('/', "."), quote);
    }
    out
}

/// Letters and digits only, plus the dot in BRK.B, which Schwab writes as a slash.
pub async fn quotes(app: &App, symbols: &[&str]) -> Result<HashMap<String, Quote>, SchwabError> {
    let list = symbols.iter().map(|s| s.replace('.', "%2F")).collect::<Vec<_>>().join("%2C");
    let path = format!("/marketdata/v1/quotes?symbols={list}&fields=quote%2Cextended%2Cregular");
    Ok(parse_quotes(&get(app, &path).await?))
}

/// Daily bars stamped at midnight UTC, like the other sources' daily bars.
pub fn parse_history(body: &Value) -> Option<Vec<Candle>> {
    let rows = body["candles"].as_array().filter(|r| !r.is_empty())?;
    let mut days = BTreeMap::new();
    for r in rows {
        let t = (r["datetime"].as_f64()? / 86_400_000.0).floor() as i64 * 86_400;
        let price = |k: &str| r[k].as_f64();
        let bar = Candle {
            t,
            o: price("open")?,
            h: price("high")?,
            l: price("low")?,
            c: price("close")?,
            v: price("volume").unwrap_or(0.0),
        };
        days.insert(t, bar);
    }
    Some(days.into_values().collect())
}

/// Five years of daily bars. `symbol` must have been through `clean_symbol`.
pub async fn daily_bars(app: &App, symbol: &str) -> Result<Vec<Candle>, SchwabError> {
    let symbol = symbol.replacen('.', "%2F", 1);
    let path = format!(
        "/marketdata/v1/pricehistory?symbol={symbol}&periodType=year&period=5&frequencyType=daily&frequency=1&needExtendedHoursData=false&endDate={}",
        now_ms() // without an end, Schwab stops at the business day before
    );
    parse_history(&get(app, &path).await?).ok_or(SchwabError::Shape)
}

// --- The account ---

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub symbol: String,
    pub name: String,
    pub asset_type: String,
    pub qty: f64,
    /// Average cost per share.
    pub avg_usd: Option<f64>,
    pub value_usd: f64,
    pub day_change_usd: Option<f64>,
    /// Shares and ETFs have a chart and a dip score. Options and bonds don't.
    pub chartable: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub positions: Vec<Position>,
    /// The account's total less its positions. Below zero on margin.
    pub cash_usd: f64,
    pub total_usd: f64,
    /// The account's value at the last close, as Schwab counts it. None if any account
    /// didn't say. The total less this is Schwab's own day change, cash included.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_usd: Option<f64>,
}

/// Adds up every account. Strict on purpose: a missing number is an error, never a
/// silent zero, because these feed net worth. Account numbers are dropped here.
pub fn parse_accounts(body: &Value) -> Option<Account> {
    let accounts = body.as_array().filter(|a| !a.is_empty())?;
    let mut found: Vec<(Position, Option<f64>)> = Vec::new();
    let mut total_usd = 0.0;
    let mut start_usd = Some(0.0);
    for entry in accounts {
        let account = &entry["securitiesAccount"];
        total_usd += account["currentBalances"]["liquidationValue"].as_f64()?;
        start_usd = start_usd.zip(account["initialBalances"]["liquidationValue"].as_f64()).map(|(a, b)| a + b);
        for p in account["positions"].as_array().into_iter().flatten() {
            let symbol = p["instrument"]["symbol"].as_str().unwrap_or_default().trim().replacen('/', ".", 1);
            if symbol.is_empty() {
                return None;
            }
            let qty = p["longQuantity"].as_f64()? - p["shortQuantity"].as_f64().unwrap_or(0.0);
            let value_usd = p["marketValue"].as_f64()?;
            let day = p["currentDayProfitLoss"].as_f64();
            let avg_usd = p["averagePrice"].as_f64();
            let cost = avg_usd.map(|a| a * qty);
            if let Some((seen, seen_cost)) = found.iter_mut().find(|(s, _)| s.symbol == symbol) {
                seen.qty += qty;
                seen.value_usd += value_usd;
                *seen_cost = seen_cost.zip(cost).map(|(a, b)| a + b);
                seen.day_change_usd = seen.day_change_usd.zip(day).map(|(a, b)| a + b);
                continue;
            }
            let asset_type = p["instrument"]["assetType"].as_str().unwrap_or("OTHER").to_owned();
            let ticker = symbol.len() <= 10
                && symbol.starts_with(|c: char| c.is_ascii_uppercase())
                && symbol.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'.' || b == b'-');
            let name = p["instrument"]["description"].as_str().filter(|d| !d.is_empty()).unwrap_or(&symbol).to_owned();
            let chartable = ticker && ["EQUITY", "ETF", "COLLECTIVE_INVESTMENT"].contains(&asset_type.as_str());
            found.push((
                Position { symbol, name, asset_type, qty, avg_usd, value_usd, day_change_usd: day, chartable },
                cost,
            ));
        }
    }
    let mut positions: Vec<Position> = found
        .into_iter()
        .map(|(p, cost)| Position { avg_usd: cost.filter(|_| p.qty != 0.0).map(|c| c / p.qty), ..p })
        .collect();
    positions.sort_by(|a, b| b.value_usd.total_cmp(&a.value_usd));
    let cash_usd = total_usd - positions.iter().map(|p| p.value_usd).sum::<f64>();
    Some(Account { positions, cash_usd, total_usd, start_usd })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// No app key is set up.
    Off,
    Disconnected,
    Expired,
    Error,
    Ok,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brokerage {
    /// Empty until the account has loaded once. From the last time it worked unless the status is Ok.
    pub data: Option<Account>,
    pub status: Status,
    pub sign_in_expires: Option<i64>,
    /// When `data` was read, in unix milliseconds.
    #[serde(default)]
    pub updated_at: Option<i64>,
}

impl Brokerage {
    /// Whether the numbers are from an earlier time.
    pub fn stale(&self) -> bool {
        matches!(self.status, Status::Expired | Status::Error)
    }
}

const SIGN_IN_MS: i64 = 7 * 86_400_000;
const HOUR_MS: i64 = 3_600_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    data: Account,
    updated_at: i64,
}

/// When the sign-in runs out. None if nobody ever signed in.
pub async fn sign_in_expiry(app: &App) -> Result<Option<i64>, StoreError> {
    Ok(saved(app).await?.map(|t| if t.rejected { 0 } else { t.connected_at + SIGN_IN_MS }))
}

/// The account now. If Schwab can't be read, the last known positions, so net
/// worth doesn't seem to collapse each time the weekly sign-in runs out.
pub async fn brokerage(app: &App) -> Brokerage {
    let nothing = |status| Brokerage { data: None, status, sign_in_expires: None, updated_at: None };
    let expires = match sign_in_expiry(app).await {
        Ok(Some(t)) => t,
        // Without the app's keys, whether Schwab is set up shows from what the website saved.
        Ok(None) if app.schwab.keys.is_none() && !matches!(app.store.sealed(DOC).await, Ok(Some(_))) => {
            return nothing(Status::Off);
        }
        _ => return nothing(Status::Disconnected),
    };
    let sign_in_expires = Some(expires);
    let now = now_ms();
    let mut waiting = false;
    if now < expires {
        match get::<Value>(app, "/trader/v1/accounts?fields=positions").await {
            Ok(body) => match parse_accounts(&body) {
                Some(data) => {
                    let new = Saved { data, updated_at: now };
                    if app.schwab.keys.is_some()
                        && app.store.writable()
                        && let Err(e) = app.store.write(POSITIONS, &new).await
                    {
                        eprintln!("[schwab] {e}");
                    }
                    return Brokerage {
                        data: Some(new.data),
                        status: Status::Ok,
                        sign_in_expires,
                        updated_at: Some(now),
                    };
                }
                None => eprintln!("[schwab] the account reply was incomplete"),
            },
            Err(SchwabError::Waiting) => waiting = true,
            Err(SchwabError::SignedOut) => {
                let old = app.store.read::<Option<Saved>>(POSITIONS).await.ok().flatten().flatten();
                let updated_at = old.as_ref().map(|s| s.updated_at);
                return Brokerage { data: old.map(|s| s.data), status: Status::Expired, sign_in_expires, updated_at };
            }
            Err(e) => eprintln!("[schwab] {e}"),
        }
    }
    let saved = app.store.read::<Option<Saved>>(POSITIONS).await.ok().flatten().flatten();
    // Between the website's visits its token runs out. What it saved within the hour is still good.
    let recent = waiting && saved.as_ref().is_some_and(|s| now - s.updated_at < HOUR_MS);
    let status = match () {
        () if now >= expires => Status::Expired,
        () if recent => Status::Ok,
        () => Status::Error,
    };
    let updated_at = saved.as_ref().map(|s| s.updated_at);
    Brokerage { data: saved.map(|s| s.data), status, sign_in_expires, updated_at }
}
