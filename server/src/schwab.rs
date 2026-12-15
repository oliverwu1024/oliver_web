//! Reads from Schwab, using the sign-in the website keeps.
//!
//! Only one program may renew that sign-in: renewing replaces the saved token,
//! and a second program with the old one would be locked out. So this part
//! uses the saved token while it lasts and never renews it. It can only GET.

use crate::candles::now_seconds;
use crate::market::Candle;
use crate::store::{Store, StoreError};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

const HOST: &str = "https://api.schwabapi.com";

#[derive(Debug, thiserror::Error)]
pub enum SchwabError {
    #[error("Not signed in to Schwab")]
    SignedOut,
    #[error("The Schwab sign-in has to be renewed by the website first")]
    Waiting,
    #[error("Schwab didn't answer")]
    Silent,
    #[error("Schwab responded {0}")]
    Status(u16),
    #[error("Schwab sent something unexpected")]
    Shape,
    #[error(transparent)]
    Store(#[from] StoreError),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tokens {
    access: String,
    access_expires: i64,
    connected_at: i64,
    #[serde(default)]
    rejected: bool,
}

/// GET `path`, which must start with a slash and never holds anything typed by a person.
pub async fn get<T: DeserializeOwned>(http: &reqwest::Client, store: &Store, path: &str) -> Result<T, SchwabError> {
    let saved: Option<Tokens> = store.read::<Option<Tokens>>("schwab-tokens").await?.flatten();
    let t = saved.filter(|t| !t.rejected).ok_or(SchwabError::SignedOut)?;
    if now_seconds() >= t.access_expires / 1000 - 15 {
        return Err(SchwabError::Waiting);
    }
    let request = http.get(format!("{HOST}{path}")).bearer_auth(t.access).timeout(Duration::from_secs(15));
    let reply = request.send().await.map_err(|_| SchwabError::Silent)?;
    if !reply.status().is_success() {
        return Err(SchwabError::Status(reply.status().as_u16()));
    }
    reply.json().await.map_err(|_| SchwabError::Shape)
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
pub async fn quotes(
    http: &reqwest::Client,
    store: &Store,
    symbols: &[&str],
) -> Result<HashMap<String, Quote>, SchwabError> {
    let list = symbols.iter().map(|s| s.replace('.', "%2F")).collect::<Vec<_>>().join("%2C");
    let path = format!("/marketdata/v1/quotes?symbols={list}&fields=quote%2Cextended%2Cregular");
    Ok(parse_quotes(&get(http, store, &path).await?))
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
pub async fn daily_bars(http: &reqwest::Client, store: &Store, symbol: &str) -> Result<Vec<Candle>, SchwabError> {
    let symbol = symbol.replacen('.', "%2F", 1);
    let path = format!(
        "/marketdata/v1/pricehistory?symbol={symbol}&periodType=year&period=5&frequencyType=daily&frequency=1&needExtendedHoursData=false"
    );
    parse_history(&get(http, store, &path).await?).ok_or(SchwabError::Shape)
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
}

/// Adds up every account. Strict on purpose: a missing number is an error, never a
/// silent zero, because these feed net worth. Account numbers are dropped here.
pub fn parse_accounts(body: &Value) -> Option<Account> {
    let accounts = body.as_array().filter(|a| !a.is_empty())?;
    let mut found: Vec<(Position, Option<f64>)> = Vec::new();
    let mut total_usd = 0.0;
    for entry in accounts {
        let account = &entry["securitiesAccount"];
        total_usd += account["currentBalances"]["liquidationValue"].as_f64()?;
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
    Some(Account { positions, cash_usd, total_usd })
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
}

impl Brokerage {
    /// Whether the numbers are from an earlier time.
    pub fn stale(&self) -> bool {
        matches!(self.status, Status::Expired | Status::Error)
    }
}

const SIGN_IN_MS: i64 = 7 * 86_400_000;
const HOUR_MS: i64 = 3_600_000;

/// The account now. If Schwab can't be read, the last known positions, so net
/// worth doesn't seem to collapse each time the weekly sign-in runs out.
///
/// This part is never given Schwab's app keys, so it can't renew or start a
/// sign-in. Whether Schwab is set up at all shows from what the website saved.
pub async fn brokerage(http: &reqwest::Client, store: &Store) -> Brokerage {
    let nothing = |status| Brokerage { data: None, status, sign_in_expires: None };
    let tokens = match store.read::<Option<Tokens>>("schwab-tokens").await {
        Ok(Some(Some(tokens))) => tokens,
        Ok(None) => return nothing(Status::Off), // nobody ever signed in
        _ => return nothing(Status::Disconnected),
    };
    let expires = if tokens.rejected { 0 } else { tokens.connected_at + SIGN_IN_MS };
    let sign_in_expires = Some(expires);
    let now = now_seconds() * 1_000;
    let mut waiting = false;
    if now < expires {
        match get::<Value>(http, store, "/trader/v1/accounts?fields=positions").await {
            Ok(body) => match parse_accounts(&body) {
                Some(data) => return Brokerage { data: Some(data), status: Status::Ok, sign_in_expires },
                None => eprintln!("[schwab] the account reply was incomplete"),
            },
            Err(SchwabError::Waiting) => waiting = true,
            Err(e) => eprintln!("[schwab] {e}"),
        }
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Saved {
        data: Account,
        updated_at: i64,
    }
    let saved = store.read::<Option<Saved>>("schwab-positions").await.ok().flatten().flatten();
    // Between the website's visits its token runs out. What it saved within the hour is still good.
    let recent = waiting && saved.as_ref().is_some_and(|s| now - s.updated_at < HOUR_MS);
    let status = match () {
        () if now >= expires => Status::Expired,
        () if recent => Status::Ok,
        () => Status::Error,
    };
    Brokerage { data: saved.map(|s| s.data), status, sign_in_expires }
}
