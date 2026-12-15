//! Daily bars for scores and latest prices.

use crate::candles::{History, Interval, Market, PriceError, Prices, now_seconds};
use crate::store::Store;
use futures_util::stream::{self, StreamExt};
use serde::Deserialize;
use std::sync::Arc;

const HOUR: i64 = 3_600;

/// Coins come straight from the exchanges. Stocks use what the website last
/// saved from Schwab: it refreshes these at least every three hours while in
/// use, and the free stock source allows only a few requests a minute.
pub async fn daily(prices: &Prices, store: &Store, market: Market, symbol: &str) -> Result<Arc<History>, PriceError> {
    if market == Market::Crypto {
        return prices.history(market, symbol, Interval::D1).await;
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Saved {
        #[serde(flatten)]
        history: History,
        saved_at: i64,
    }
    let saved: Option<Saved> = store.read(&format!("stock-1d-{symbol}")).await.ok().flatten();
    let age = saved.as_ref().map_or(i64::MAX, |s| now_seconds() - s.saved_at / 1000);
    let saved = saved.map(|s| Arc::new(s.history));
    if let Some(s) = &saved
        && age < 3 * HOUR
    {
        return Ok(s.clone());
    }
    match (prices.history(market, symbol, Interval::D1).await, saved) {
        (Err(_), Some(s)) if age < 5 * 24 * HOUR => Ok(s), // slightly old beats missing
        (answer, _) => answer,
    }
}

/// The same for several at once, in order, a few at a time so a price source isn't flooded.
pub async fn daily_all(
    prices: &Prices,
    store: &Store,
    assets: &[(Market, String)],
) -> Vec<Result<Arc<History>, PriceError>> {
    // Owned pairs, because a borrowed one can't cross into a request handler's task.
    stream::iter(assets.to_vec())
        .map(|(market, symbol)| async move { daily(prices, store, market, &symbol).await })
        .buffered(3)
        .collect()
        .await
}
