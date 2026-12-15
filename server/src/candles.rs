//! Price history from free public sources. Crypto: Coinbase, then Kraken.
//! Stocks: whatever the TypeScript side saved from Schwab, then Twelve Data.

use crate::market::{Candle, DAY, WEEK, WEEK_OFFSET, aggregate};
use futures_util::future::join_all;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, PoisonError, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, OnceCell};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Market {
    Crypto,
    Stock,
}

impl Market {
    pub fn word(self) -> &'static str {
        match self {
            Self::Crypto => "crypto",
            Self::Stock => "stock",
        }
    }
}

/// How long one bar covers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Interval {
    #[serde(rename = "15m")]
    M15,
    #[serde(rename = "1h")]
    H1,
    #[serde(rename = "4h")]
    H4,
    #[serde(rename = "1d")]
    D1,
    #[serde(rename = "1w")]
    W1,
}

impl Interval {
    pub fn seconds(self) -> i64 {
        match self {
            Self::M15 => 900,
            Self::H1 => 3_600,
            Self::H4 => 4 * 3_600,
            Self::D1 => DAY,
            Self::W1 => WEEK,
        }
    }

    /// How long an answer stays fresh enough to reuse.
    fn fresh(self) -> Duration {
        Duration::from_secs(match self {
            Self::M15 => 120,
            Self::H1 => 300,
            Self::H4 => 600,
            Self::D1 => 1_800,
            Self::W1 => 3_600,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct History {
    pub candles: Vec<Candle>,
    pub source: String,
}

#[derive(Clone, Debug, thiserror::Error)]
#[error("{0}")]
pub struct PriceError(String);

fn fail(message: impl Into<String>) -> PriceError {
    PriceError(message.into())
}

/// Tickers like BTC, BRK.B or RDS-A. Anything else is refused before a request is built from it.
pub fn clean_symbol(raw: &str) -> Option<String> {
    let s = raw.trim().to_ascii_uppercase();
    let ok = (1..=15).contains(&s.len())
        && s.starts_with(|c: char| c.is_ascii_alphanumeric())
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    ok.then_some(s)
}

type Answer = Arc<OnceCell<Result<Arc<History>, PriceError>>>;
type Cache = HashMap<(String, Interval), (Instant, Answer)>;

/// Fetches and remembers price history. Two requests for the same thing share one fetch.
pub struct Prices {
    http: reqwest::Client,
    twelve_data_key: RwLock<Option<String>>,
    cache: Mutex<Cache>,
}

impl Prices {
    pub fn new() -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("portfolio-dashboard")
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self { http, twelve_data_key: RwLock::default(), cache: Mutex::new(Cache::new()) })
    }

    pub fn set_twelve_data_key(&self, key: Option<String>) {
        *self.twelve_data_key.write().unwrap_or_else(PoisonError::into_inner) = key;
    }

    /// Forget every price, so the next ones are new.
    pub async fn forget(&self) {
        self.cache.lock().await.clear();
    }

    /// `symbol` must have been through `clean_symbol`.
    pub async fn history(&self, market: Market, symbol: &str, interval: Interval) -> Result<Arc<History>, PriceError> {
        let key = (format!("{market:?}:{symbol}"), interval);
        let answer = {
            let mut cache = self.cache.lock().await;
            cache.retain(|(_, i), (at, _)| at.elapsed() < i.fresh());
            cache.entry(key.clone()).or_insert_with(|| (Instant::now(), Answer::default())).1.clone()
        };
        let result = answer
            .get_or_init(|| async {
                match market {
                    Market::Crypto => self.crypto(symbol, interval).await,
                    Market::Stock => self.twelve_data(symbol, interval).await,
                }
                .map(Arc::new)
            })
            .await
            .clone();
        if result.is_err() {
            // Failures aren't remembered, unless someone has already started a new fetch.
            let mut cache = self.cache.lock().await;
            if cache.get(&key).is_some_and(|(_, a)| Arc::ptr_eq(a, &answer)) {
                cache.remove(&key);
            }
        }
        result
    }

    async fn crypto(&self, symbol: &str, interval: Interval) -> Result<History, PriceError> {
        // Kraken has weekly bars back to about 2013 in one request. For the rest, Coinbase lists more coins.
        let order = if interval == Interval::W1 { ["Kraken", "Coinbase"] } else { ["Coinbase", "Kraken"] };
        let mut first_error = None;
        for source in order {
            let found = match source {
                "Kraken" => self.kraken(symbol, interval).await,
                _ => self.coinbase(symbol, interval).await,
            };
            match found.and_then(|candles| still_trading(&candles, interval, source, symbol).map(|()| candles)) {
                Ok(candles) => return Ok(History { candles, source: source.into() }),
                Err(e) => {
                    eprintln!("[candles] {source} {symbol} {interval:?}: {e}");
                    first_error.get_or_insert(e);
                }
            }
        }
        Err(first_error.unwrap_or_else(|| fail("No price source")))
    }

    async fn get<T: DeserializeOwned>(&self, request: reqwest::RequestBuilder, host: &str) -> Result<T, PriceError> {
        // Errors name the host only: a full address could carry more than it should.
        let reply = request.send().await.map_err(|_| fail(format!("{host} didn't answer")))?;
        let status = reply.status();
        if !status.is_success() {
            return Err(fail(format!("{host} responded {}", status.as_u16())));
        }
        reply.json().await.map_err(|_| fail(format!("{host} sent something unexpected")))
    }

    async fn coinbase(&self, symbol: &str, interval: Interval) -> Result<Vec<Candle>, PriceError> {
        type Row = (i64, f64, f64, f64, f64, f64); // time, low, high, open, close, volume
        const PER_PAGE: i64 = 300;
        // Coinbase has no 4-hour or weekly bars, so those are added up from smaller ones.
        let (base, pages) = match interval {
            Interval::M15 => (900, 2),
            Interval::H1 => (3_600, 2),
            Interval::H4 => (3_600, 4),
            Interval::D1 => (DAY, 4),
            Interval::W1 => (DAY, 13),
        };
        let host = "api.exchange.coinbase.com";
        let newest = (now_seconds() / base + 1) * base;
        let fetches = (0..pages).map(|page| {
            let end = newest - page * PER_PAGE * base;
            let query = [("granularity", base.to_string()), ("start", iso(end - PER_PAGE * base)), ("end", iso(end))];
            self.get::<Vec<Row>>(
                self.http.get(format!("https://{host}/products/{symbol}-USD/candles")).query(&query),
                host,
            )
        });
        let mut rows = Vec::new();
        for (page, found) in join_all(fetches).await.into_iter().enumerate() {
            match found {
                Ok(r) => rows.extend(r),
                Err(e) if page == 0 => return Err(e),
                Err(_) => {} // young coins have no older pages
            }
        }
        if rows.is_empty() {
            return Err(fail(format!("Coinbase has no {symbol}-USD market")));
        }
        let candles = in_order(rows.into_iter().map(|(t, l, h, o, c, v)| Candle { t, o, h, l, c, v }));
        Ok(match interval {
            Interval::H4 => aggregate(&candles, interval.seconds(), 0),
            Interval::W1 => aggregate(&candles, WEEK, WEEK_OFFSET),
            _ => candles,
        })
    }

    async fn kraken(&self, symbol: &str, interval: Interval) -> Result<Vec<Candle>, PriceError> {
        #[derive(Deserialize)]
        struct Reply {
            #[serde(default)]
            error: Vec<String>,
            #[serde(default)]
            result: HashMap<String, serde_json::Value>,
        }
        type Row = (i64, String, String, String, String, String, String, i64);
        let name = match symbol {
            "BTC" => "XBT",
            "DOGE" => "XDG",
            other => other,
        };
        let query = [("pair", format!("{name}USD")), ("interval", (interval.seconds() / 60).to_string())];
        let request = self.http.get("https://api.kraken.com/0/public/OHLC").query(&query);
        let reply: Reply = self.get(request, "api.kraken.com").await?;
        if let Some(e) = reply.error.first() {
            return Err(fail(format!("Kraken: {e}")));
        }
        let rows = reply.result.into_iter().find(|(k, _)| k != "last").map(|(_, v)| v);
        let rows: Vec<Row> = rows
            .and_then(|v| serde_json::from_value(v).ok())
            .filter(|r: &Vec<Row>| !r.is_empty())
            .ok_or_else(|| fail(format!("Kraken has no {name}USD market")))?;
        rows.into_iter()
            .map(|(t, o, h, l, c, _, v, _)| {
                Some(Candle { t, o: num(&o)?, h: num(&h)?, l: num(&l)?, c: num(&c)?, v: num(&v)? })
            })
            .collect::<Option<_>>()
            .ok_or_else(|| fail("Kraken sent a price that isn't a number"))
    }

    async fn twelve_data(&self, symbol: &str, interval: Interval) -> Result<History, PriceError> {
        #[derive(Deserialize)]
        struct Row {
            datetime: String,
            open: String,
            high: String,
            low: String,
            close: String,
            volume: Option<String>,
        }
        #[derive(Deserialize)]
        struct Reply {
            message: Option<String>,
            values: Option<Vec<Row>>,
        }
        let key = self.twelve_data_key.read().unwrap_or_else(PoisonError::into_inner).clone();
        let Some(key) = key else {
            return Err(fail("Stock charts need TWELVEDATA_API_KEY"));
        };
        let size = match interval {
            Interval::M15 => "15min",
            Interval::H1 => "1h",
            Interval::H4 => "4h",
            Interval::D1 => "1day",
            Interval::W1 => "1week",
        };
        let host = "api.twelvedata.com";
        let query =
            [("symbol", symbol), ("interval", size), ("outputsize", "1000"), ("timezone", "UTC"), ("order", "asc")];
        // The key goes in a header, so it can't end up in a logged address.
        let request = self
            .http
            .get(format!("https://{host}/time_series"))
            .query(&query)
            .header("authorization", format!("apikey {key}"));
        let reply: Reply = self.get(request, host).await.map_err(|e| match e.0.rsplit(' ').next() {
            Some("404") => fail("Twelve Data doesn't know this ticker"),
            Some("429") => fail("Twelve Data's free plan allows 8 requests a minute, so try again shortly"),
            _ => e,
        })?;
        let rows =
            reply.values.ok_or_else(|| fail(format!("Twelve Data: {}", reply.message.unwrap_or("no data".into()))))?;
        let candles: Option<Vec<Candle>> = rows
            .iter()
            .map(|r| {
                Some(Candle {
                    t: utc_seconds(&r.datetime)?,
                    o: num(&r.open)?,
                    h: num(&r.high)?,
                    l: num(&r.low)?,
                    c: num(&r.close)?,
                    v: r.volume.as_deref().map_or(Some(0.0), num)?,
                })
            })
            .collect();
        let candles = candles.ok_or_else(|| fail("Twelve Data sent something that isn't a price"))?;
        Ok(History { candles: in_order(candles), source: "Twelve Data".into() })
    }
}

pub fn now_seconds() -> i64 {
    jiff::Timestamp::now().as_second()
}

fn num(s: &str) -> Option<f64> {
    s.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn iso(seconds: i64) -> String {
    jiff::Timestamp::from_second(seconds).map(|t| t.to_string()).unwrap_or_default()
}

/// "2026-12-14" or "2026-12-14 15:30:00", which are already UTC.
fn utc_seconds(stamp: &str) -> Option<i64> {
    let at = stamp
        .parse::<jiff::civil::DateTime>()
        .or_else(|_| stamp.parse::<jiff::civil::Date>().map(|d| d.at(0, 0, 0, 0)))
        .ok()?;
    Some(at.in_tz("UTC").ok()?.timestamp().as_second())
}

/// Oldest first, with one bar for each moment. The last one given wins.
fn in_order(candles: impl IntoIterator<Item = Candle>) -> Vec<Candle> {
    candles.into_iter().map(|c| (c.t, c)).collect::<BTreeMap<_, _>>().into_values().collect()
}

/// A delisted market keeps answering with flat bars that nothing traded in, so
/// what counts is the last bar with any volume.
fn still_trading(candles: &[Candle], interval: Interval, source: &str, symbol: &str) -> Result<(), PriceError> {
    let newest = candles.iter().rev().find(|c| c.v > 0.0).map_or(0, |c| c.t);
    if now_seconds() - newest > (3 * interval.seconds()).max(7 * DAY) {
        return Err(fail(format!("{source} has no recent {symbol} trades")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(t: i64, v: f64) -> Candle {
        Candle { t, o: 1.0, h: 1.0, l: 1.0, c: 1.0, v }
    }

    #[test]
    fn symbols_are_checked_before_use() {
        assert_eq!(clean_symbol(" brk.b "), Some("BRK.B".into()));
        for bad in ["", "../x", "A B", "a?b=c", ".A", "AAAAAAAAAAAAAAAA", "BTC/USD", "É"] {
            assert_eq!(clean_symbol(bad), None, "{bad}");
        }
    }

    #[test]
    fn reads_both_kinds_of_date() {
        assert_eq!(utc_seconds("2026-12-14"), Some(1_797_206_400));
        assert_eq!(utc_seconds("2026-12-14 15:30:00"), Some(1_797_262_200));
        assert_eq!(utc_seconds("yesterday"), None);
        assert_eq!(iso(1_797_206_400), "2026-12-14T00:00:00Z");
    }

    #[test]
    fn keeps_one_bar_for_each_moment() {
        let bars = in_order([bar(3, 1.0), bar(1, 1.0), bar(3, 9.0)]);
        assert_eq!(bars.iter().map(|b| (b.t, b.v)).collect::<Vec<_>>(), [(1, 1.0), (3, 9.0)]);
    }

    #[test]
    fn a_market_nobody_trades_in_is_dead() {
        let now = now_seconds();
        let check = |bars: &[Candle]| still_trading(bars, Interval::D1, "X", "Y").is_ok();
        assert!(check(&[bar(now - DAY, 5.0), bar(now, 0.0)]));
        assert!(!check(&[bar(now - 400 * DAY, 5.0), bar(now, 0.0)]));
        assert!(!check(&[]));
    }
}
