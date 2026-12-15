//! One asset's chart, dip score and buying levels: `GET /api/desk/asset`.

use crate::candles::{History, Interval, Market, PriceError, Prices, clean_symbol, now_seconds};
use crate::indicators::{atr, closes, last, resistance, sma, supports};
use crate::journal::{Buy, cost_basis};
use crate::market::{Candle, DAY};
use crate::radar::{Radar, radar};
use crate::store::Store;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

/// How much history the chart shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Range {
    #[serde(rename = "1d")]
    Day,
    #[serde(rename = "1w")]
    Week,
    #[serde(rename = "1m")]
    Month,
    #[serde(rename = "3m")]
    Quarter,
    #[serde(rename = "6m")]
    HalfYear,
    Ytd,
    #[serde(rename = "1y")]
    Year,
    #[serde(rename = "5y")]
    FiveYears,
    #[serde(rename = "10y")]
    TenYears,
    Max,
}

impl Range {
    /// A bar size that gives a readable number of bars.
    fn interval(self) -> Interval {
        match self {
            Self::Day => Interval::M15,
            Self::Week => Interval::H1,
            Self::Month => Interval::H4,
            Self::Quarter | Self::HalfYear | Self::Ytd | Self::Year => Interval::D1,
            Self::FiveYears | Self::TenYears | Self::Max => Interval::W1,
        }
    }

    /// Where it starts, in unix seconds. None shows everything.
    fn start(self, now: i64) -> Option<i64> {
        let days = match self {
            Self::Day => 1,
            Self::Week => 7,
            Self::Month => 30,
            Self::Quarter => 91,
            Self::HalfYear => 182,
            Self::Year => 365,
            Self::FiveYears => 5 * 365,
            Self::TenYears => 10 * 365,
            Self::Max => return None,
            Self::Ytd => {
                let year = jiff::Timestamp::from_second(now).ok()?.in_tz("UTC").ok()?.first_of_year().ok()?;
                return Some(year.start_of_day().ok()?.timestamp().as_second());
            }
        };
        Some(now - days * DAY)
    }
}

#[derive(Debug, Deserialize)]
pub struct Query {
    market: String,
    symbol: String,
    range: Option<String>,
    bars: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Level {
    price_usd: f64,
    away_pct: f64,
    why: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dip {
    score: f64,
    zone: &'static str,
    notes: Vec<&'static str>,
    rsi_daily: Option<f64>,
    rsi_weekly: Option<f64>,
    vs200_pct: Option<f64>,
    from_high_pct: Option<f64>,
    levels: Vec<Level>,
}

impl From<Radar> for Dip {
    fn from(r: Radar) -> Self {
        Self {
            score: r.score,
            zone: r.label.text(),
            notes: r.flags.iter().map(|f| f.text()).collect(),
            rsi_daily: r.rsi_daily,
            rsi_weekly: r.rsi_weekly,
            vs200_pct: r.vs_sma200_pct,
            from_high_pct: r.drawdown1y_pct,
            levels: r
                .levels
                .into_iter()
                .map(|l| Level { price_usd: l.price, away_pct: l.distance_pct, why: l.sources.join(", ") })
                .collect(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct More {
    vs50_pct: Option<f64>,
    daily_move_pct: Option<f64>,
    support: Option<f64>,
    resistance: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paid {
    qty: f64,
    avg_usd: f64,
    /// When each buy was made, in unix seconds.
    buys: Vec<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    market: Market,
    symbol: String,
    range: Range,
    interval: Interval,
    source: String,
    from: Option<i64>,
    candles: Vec<Candle>,
    price_usd: f64,
    range_pct: Option<f64>,
    more: More,
    dip: Option<Dip>,
    journal: Option<Paid>,
    watched: bool,
}

#[derive(Deserialize)]
struct Watched {
    market: Market,
    symbol: String,
}

#[derive(Deserialize)]
struct Logged {
    date: String,
    #[serde(flatten)]
    buy: Buy,
}

#[derive(Debug, thiserror::Error)]
pub enum AssetError {
    #[error("That isn't a valid request")]
    Request,
    #[error(transparent)]
    Prices(#[from] PriceError),
    #[error("No price history for this one")]
    Empty,
}

fn word<T: serde::de::DeserializeOwned>(s: &str) -> Option<T> {
    serde_json::from_value(serde_json::Value::String(s.to_owned())).ok()
}

/// Daily bars for a stock, as the website last saved them. It refreshes these at least every three hours while in use.
async fn saved_daily(store: &Store, symbol: &str) -> Option<Arc<History>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Saved {
        #[serde(flatten)]
        history: History,
        saved_at: i64,
    }
    let saved: Saved = store.read(&format!("stock-1d-{symbol}")).await.ok()??;
    (now_seconds() - saved.saved_at / 1000 < 3 * 3_600).then(|| Arc::new(saved.history))
}

pub async fn asset(prices: &Prices, store: &Store, q: &Query) -> Result<Asset, AssetError> {
    let market: Market = word(&q.market).ok_or(AssetError::Request)?;
    let symbol = clean_symbol(&q.symbol).ok_or(AssetError::Request)?;
    let range = q.range.as_deref().and_then(word).unwrap_or(Range::Quarter);
    let interval = q.bars.as_deref().and_then(word).unwrap_or(range.interval());

    let daily = async {
        if market == Market::Stock
            && let Some(saved) = saved_daily(store, &symbol).await
        {
            return Ok(saved);
        }
        prices.history(market, &symbol, Interval::D1).await
    };
    let chart = async {
        if interval == Interval::D1 { Ok(None) } else { prices.history(market, &symbol, interval).await.map(Some) }
    };
    // The journal and watchlist are extras: the chart still shows if they can't be read.
    let (daily, chart, logged, watchlist) =
        tokio::join!(daily, chart, store.read::<Vec<Logged>>("journal"), store.read::<Vec<Watched>>("watchlist"));
    let daily = daily?;
    let chart = chart?.unwrap_or_else(|| daily.clone());
    let price_usd = chart.candles.last().ok_or(AssetError::Empty)?.c;

    let from = range.start(now_seconds());
    let first = chart.candles.iter().find(|c| from.is_none_or(|f| c.t >= f));
    let market_name = if market == Market::Crypto { "crypto" } else { "stock" };
    let mine: Vec<Logged> = logged
        .ok()
        .flatten()
        .unwrap_or_default()
        .into_iter()
        .filter(|l| l.buy.market == market_name && l.buy.symbol == symbol)
        .collect();
    let buys = mine
        .iter()
        .filter_map(|l| Some(l.date.parse::<jiff::civil::Date>().ok()?.in_tz("UTC").ok()?.timestamp().as_second()))
        .collect();
    let owned: Vec<Buy> = mine.into_iter().map(|l| l.buy).collect();

    Ok(Asset {
        range_pct: first.map(|f| (price_usd / f.o - 1.0) * 100.0),
        more: more(&daily.candles),
        // Always from daily bars, whatever the chart shows.
        dip: radar(&daily.candles).map(Dip::from),
        journal: cost_basis(&owned, &HashMap::new()).pop().map(|c| Paid { qty: c.qty, avg_usd: c.avg_usd, buys }),
        watched: watchlist.ok().flatten().unwrap_or_default().iter().any(|w| w.market == market && w.symbol == symbol),
        source: chart.source.clone(),
        candles: chart.candles.clone(),
        market,
        symbol,
        range,
        interval,
        from,
        price_usd,
    })
}

fn more(daily: &[Candle]) -> More {
    let price = daily.last().map_or(0.0, |c| c.c);
    More {
        vs50_pct: last(&sma(&closes(daily), 50)).filter(|a| *a != 0.0).map(|a| (price - a) / a * 100.0),
        daily_move_pct: last(&atr(daily, 14)).map(|a| a / price * 100.0),
        support: supports(daily, 5, 0.015, 1).first().map(|l| l.price),
        resistance: resistance(daily, 5, 0.015).map(|l| l.price),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_start_where_they_should() {
        let now = 1_797_330_600; // 15 December 2026, 10:30 UTC
        assert_eq!(Range::Ytd.start(now), Some(1_767_225_600)); // 1 January, midnight UTC
        assert_eq!(Range::Week.start(now), Some(now - 7 * DAY));
        assert_eq!(Range::Max.start(now), None);
    }

    #[test]
    fn unknown_words_are_refused() {
        assert_eq!(word::<Range>("3m"), Some(Range::Quarter));
        assert_eq!(word::<Range>("ytd"), Some(Range::Ytd));
        assert_eq!(word::<Interval>("4h"), Some(Interval::H4));
        assert_eq!(word::<Market>("bond"), None);
        assert_eq!(word::<Range>("Quarter"), None);
    }
}
