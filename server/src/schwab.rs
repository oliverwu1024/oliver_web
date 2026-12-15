//! Reads from Schwab, using the sign-in the website keeps.
//!
//! Only one program may renew that sign-in: renewing replaces the saved token,
//! and a second program with the old one would be locked out. So this part
//! uses the saved token while it lasts and never renews it. It can only GET.

use crate::candles::now_seconds;
use crate::store::{Store, StoreError};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::collections::HashMap;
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
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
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
