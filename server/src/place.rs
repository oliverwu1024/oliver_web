//! THE ONLY CODE THAT SPENDS MONEY. Reached solely from `buying.rs`, for an
//! order the owner confirmed on the site, either right away or at the time they
//! chose. A test checks that nothing else calls it.

use crate::order::BuyOrder;
use crate::schwab::{SchwabError, is_account_hash, token};
use crate::web::App;
use serde_json::Value;
use std::time::Duration;

/// Off unless ORDERS_ENABLED is 1 on this server, and never with the real Schwab from a developer's computer.
pub fn enabled(app: &App) -> bool {
    app.schwab.buying && app.schwab.keys.is_some() && (app.store.is_real() || app.schwab.pretend)
}

pub enum Placed {
    Yes(Option<String>),
    Refused(u16, Value),
    /// It broke midway, so it may or may not exist at Schwab.
    Unknown,
}

/// A connection of its own that never repeats a request by itself.
fn once() -> Result<reqwest::Client, SchwabError> {
    let client = reqwest::Client::builder().retry(reqwest::retry::never()).redirect(reqwest::redirect::Policy::none());
    client.build().map_err(|_| SchwabError::Silent)
}

/// Sends one order, once. Never tried again here: a repeat could buy twice.
/// An error means nothing was sent.
pub async fn place_buy(app: &App, hash: &str, order: &BuyOrder) -> Result<Placed, SchwabError> {
    if !enabled(app) || !is_account_hash(hash) {
        return Err(SchwabError::NoKeys);
    }
    let client = once()?;
    let token = token(app, None).await?; // first, so a problem with the sign-in can't leave an order in doubt
    let url = format!("{}/trader/v1/accounts/{hash}/orders", app.schwab.host);
    let request = client.post(url).bearer_auth(token).header("accept", "application/json").json(order);
    let Ok(reply) = request.timeout(Duration::from_secs(20)).send().await else { return Ok(Placed::Unknown) };
    let status = reply.status().as_u16();
    Ok(match status {
        200..300 => {
            let place = reply.headers().get("location").and_then(|l| l.to_str().ok());
            let id = place.and_then(|l| l.trim_end_matches('/').rsplit_once("/orders/")).map(|(_, id)| id);
            Placed::Yes(id.filter(|id| is_id(id)).map(str::to_owned))
        }
        408 => Placed::Unknown,
        400..500 => Placed::Refused(status, reply.json().await.unwrap_or_default()),
        _ => Placed::Unknown,
    })
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())
}

/// Asks Schwab to cancel an order. True if it agreed, though it may still have filled first.
pub async fn cancel(app: &App, hash: &str, id: &str) -> Result<bool, SchwabError> {
    if !is_account_hash(hash) || !is_id(id) {
        return Err(SchwabError::Shape);
    }
    let url = format!("{}/trader/v1/accounts/{hash}/orders/{id}", app.schwab.host);
    let request = once()?.delete(url).bearer_auth(token(app, None).await?).timeout(Duration::from_secs(15));
    Ok(request.send().await.map_err(|_| SchwabError::Silent)?.status().is_success())
}
