//! Daily bars for scores and latest prices.

use crate::candles::{History, Interval, Market, PriceError, now_seconds};
use crate::schedule::us_market_active;
use crate::schwab;
use crate::web::App;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

const HOUR: i64 = 3_600;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    #[serde(flatten)]
    history: History,
    saved_at: i64,
}

/// Coins come straight from the exchanges. Stocks are kept in storage, because the
/// free stock source allows only a few requests a minute. Schwab is asked first.
pub async fn daily(app: &App, market: Market, symbol: &str) -> Result<Arc<History>, PriceError> {
    if market == Market::Crypto {
        return app.prices.history(market, symbol, Interval::D1).await;
    }
    let doc = format!("stock-1d-{symbol}");
    let saved: Option<Saved> = app.store.read(&doc).await.ok().flatten();
    let now = now_seconds();
    let age = saved.as_ref().map_or(i64::MAX, |s| now - s.saved_at / 1000);
    let saved = saved.map(|s| Arc::new(s.history));
    // Without saving, every caller would ask again, so older bars have to do.
    let good_for = if app.store.writable() && us_market_active(now * 1000) { 54 * 60 } else { 3 * HOUR };
    if let Some(s) = &saved
        && age < good_for
    {
        return Ok(s.clone());
    }
    let from_schwab = schwab::daily_bars(&app.net.http, &app.store, symbol).await;
    let found = match from_schwab {
        Ok(candles) => Ok(Arc::new(History { candles, source: "Schwab".into() })),
        Err(_) => app.prices.history(market, symbol, Interval::D1).await,
    };
    match (found, saved) {
        (Ok(fresh), _) => {
            if app.store.writable() {
                let new = Saved { history: (*fresh).clone(), saved_at: now * 1000 };
                if let Err(e) = app.store.write(&doc, &new).await {
                    eprintln!("[daily] {e}");
                }
            }
            Ok(fresh)
        }
        (Err(_), Some(s)) if age < 5 * 24 * HOUR => Ok(s), // slightly old beats missing
        (missing, _) => missing,
    }
}

/// The same for several at once, in order, a few at a time so a price source isn't flooded.
pub async fn daily_all(app: &App, assets: &[(Market, String)]) -> Vec<Result<Arc<History>, PriceError>> {
    // Owned pairs, because a borrowed one can't cross into a request handler's task.
    stream::iter(assets.to_vec())
        .map(|(market, symbol)| async move { daily(app, market, &symbol).await })
        .buffered(3)
        .collect()
        .await
}
