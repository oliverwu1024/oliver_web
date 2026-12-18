//! Public market data for the demo on the site: real daily prices and real headlines for a
//! fixed list of well-known names. Nothing here comes from, or depends on, what the owner
//! holds or follows, so the demo can show it to anyone.

use crate::candles::Market;
use crate::daily::daily_all;
use crate::market::Candle;
use crate::news::{Followed, Story, news};
use crate::web::App;
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::{Arc, LazyLock};
use tokio::sync::Mutex;

/// Fixed on purpose. It must never be built from the owner's holdings, watchlist or alerts.
pub const ASSETS: [(Market, &str, &str); 20] = [
    (Market::Stock, "VT", "Vanguard Total World Stock ETF"),
    (Market::Stock, "VGT", "Vanguard Information Technology ETF"),
    (Market::Stock, "MSFT", "Microsoft"),
    (Market::Stock, "NVDA", "NVIDIA"),
    (Market::Stock, "JNJ", "Johnson & Johnson"),
    (Market::Stock, "BND", "Vanguard Total Bond Market ETF"),
    (Market::Stock, "IWM", "iShares Russell 2000 ETF"),
    (Market::Stock, "UNP", "Union Pacific"),
    (Market::Stock, "XOM", "Exxon Mobil"),
    (Market::Stock, "DIS", "Walt Disney"),
    (Market::Stock, "KO", "Coca-Cola"),
    (Market::Crypto, "BTC", "Bitcoin"),
    (Market::Crypto, "ETH", "Ethereum"),
    (Market::Crypto, "SOL", "Solana"),
    (Market::Crypto, "LINK", "Chainlink"),
    (Market::Crypto, "AVAX", "Avalanche"),
    (Market::Crypto, "ADA", "Cardano"),
    (Market::Crypto, "UNI", "Uniswap"),
    (Market::Crypto, "AAVE", "Aave"),
    (Market::Crypto, "USDC", "USD Coin"),
];

const HOUR_MS: i64 = 3_600_000;
/// Rebuilt at most this often. Daily bars barely change within it.
const GOOD_FOR_MS: i64 = 12 * HOUR_MS;
/// About three years: enough for every chart range the demo offers but the longest.
const DAYS_KEPT: usize = 1_100;
/// News older than this isn't news.
const NEWS_HOURS: i64 = 72;

/// Daily bars as [t, o, h, l, c, v], to keep the file small.
type Bar = [f64; 6];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Unix milliseconds.
    pub built_at: i64,
    /// By "market:symbol". A name the sources didn't answer for is left out, and the demo makes up its own.
    pub bars: BTreeMap<String, Vec<Bar>>,
    pub news: Vec<Story>,
}

/// Six significant figures, like the sources give, so the file stays small.
fn short(v: f64) -> f64 {
    if v == 0.0 || !v.is_finite() {
        return v;
    }
    let scale = 10f64.powi(5 - v.abs().log10().floor() as i32);
    (v * scale).round() / scale
}

fn bar(c: &Candle) -> Bar {
    [c.t as f64, short(c.o), short(c.h), short(c.l), short(c.c), c.v.round()]
}

fn id(market: Market, symbol: &str) -> String {
    format!("{}:{symbol}", market.word())
}

/// Kept in memory, not in storage: the server runs as one copy, and after a restart the
/// first visitor's request builds it again. Locked, so a burst of visitors asks the sources once.
static KEPT: LazyLock<Mutex<Option<Snapshot>>> = LazyLock::new(|| Mutex::new(None));

async fn build(app: &App, now: i64) -> Snapshot {
    let wanted: Vec<(Market, String)> = ASSETS.iter().map(|(m, s, _)| (*m, (*s).to_owned())).collect();
    let followed: Vec<Followed> = ASSETS
        .iter()
        .map(|(m, s, n)| Followed { market: *m, symbol: (*s).to_owned(), name: (*n).to_owned() })
        .collect();
    let (histories, stories) = tokio::join!(daily_all(app, &wanted), news(&app.net, &followed, NEWS_HOURS));
    let mut bars = BTreeMap::new();
    for ((market, symbol), found) in wanted.iter().zip(histories) {
        match found {
            Ok(h) => {
                let skip = h.candles.len().saturating_sub(DAYS_KEPT);
                bars.insert(id(*market, symbol), h.candles[skip..].iter().map(bar).collect());
            }
            Err(e) => eprintln!("[demo] {symbol}: {e}"),
        }
    }
    // Only stories a publisher lets anyone see.
    let news = stories.into_iter().filter(|s| !s.display_only).collect();
    Snapshot { built_at: now, bars, news }
}

/// The kept snapshot while it is fresh, otherwise a new one. An old one beats none.
/// The work runs on its own, so a visitor who stops waiting doesn't stop it halfway.
pub async fn market(app: Arc<App>, now: i64) -> Option<Snapshot> {
    let work = tokio::spawn(async move {
        let mut kept = KEPT.lock().await;
        if let Some(s) = kept.as_ref().filter(|s| now - s.built_at < GOOD_FOR_MS) {
            return Some(s.clone());
        }
        let new = build(&app, now).await;
        if !new.bars.is_empty() {
            *kept = Some(new);
        }
        kept.clone()
    });
    work.await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_is_fixed_and_has_no_repeats() {
        let mut ids: Vec<String> = ASSETS.iter().map(|(m, s, _)| id(*m, s)).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), ASSETS.len());
    }

    #[test]
    fn bars_keep_their_order() {
        let c = Candle { t: 86_400, o: 1.0, h: 2.0, l: 0.5, c: 1.5, v: 10.0 };
        assert_eq!(bar(&c), [86_400.0, 1.0, 2.0, 0.5, 1.5, 10.0]);
    }

    #[test]
    fn prices_keep_six_figures() {
        assert_eq!(short(132.456_789), 132.457);
        assert_eq!(short(84_213.77), 84_213.8);
        assert_eq!(short(0.512_345_6), 0.512_346);
        assert_eq!(short(0.0), 0.0);
    }
}
