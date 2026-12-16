//! The day's net worth, and the backup, weekly or when the owner asks.

use crate::ai::now_ms;
use crate::context::iso;
use crate::fx::{CURRENCIES, usd_rates};
use crate::holdings::{Portfolio, Range};
use crate::insights::{Snapshot, read_wallets};
use crate::pages::{Bank, bank};
use crate::schedule::melbourne_date;
use crate::schwab::{Brokerage, brokerage};
use crate::web::App;
use serde_json::{Value, json};
use std::collections::HashMap;

type Problem = Box<dyn std::error::Error + Send + Sync>;

/// A wallet copied from longer ago than this makes the day incomplete.
const OLD_COPY: i64 = 6 * 3_600_000;
/// About 13 years.
const MOST_DAYS: usize = 5_000;

#[derive(Debug, PartialEq)]
pub enum Taken {
    Saved { partial: bool },
    Skipped(&'static str),
}

/// Today's net worth from what was just read.
pub fn today(p: &Portfolio, cash: &Bank, stocks: &Brokerage, rates: HashMap<String, f64>, now: i64) -> Snapshot {
    let crypto: f64 = p.holdings.iter().map(|h| h.value).sum();
    let in_stocks = stocks.data.as_ref().map(|a| a.total_usd);
    let old = |s: &crate::holdings::Source| !s.ok || s.from.is_some_and(|from| now - from > OLD_COPY);
    Snapshot {
        date: melbourne_date(now),
        t: now,
        crypto,
        cash: cash.total_usd,
        stocks: in_stocks,
        total: crypto + cash.total_usd + in_stocks.unwrap_or(0.0),
        partial: p.sources.iter().any(old) || cash.problem.is_some() || stocks.stale(),
        rates,
    }
}

/// Adds the day, or replaces it. A complete day is never replaced by an incomplete one.
pub fn record(days: &mut Vec<Snapshot>, new: Snapshot) -> Taken {
    let partial = new.partial;
    match days.iter_mut().find(|d| d.date == new.date) {
        Some(old) if partial && !old.partial => {
            return Taken::Skipped("Today's complete snapshot kept (sources failing now)");
        }
        Some(old) => *old = new,
        None => days.push(new),
    }
    days.drain(..days.len().saturating_sub(MOST_DAYS));
    Taken::Saved { partial }
}

pub async fn take_snapshot(app: &App) -> Result<Taken, Problem> {
    let (p, cash, stocks, rates) = tokio::join!(
        read_wallets(app, Range::Day, false),
        bank(app),
        brokerage(&app.net.http, &app.store),
        usd_rates(&app.net, &CURRENCIES),
    );
    if p.demo {
        return Ok(Taken::Skipped("No real crypto data configured (demo mode)"));
    }
    let rates = rates.unwrap_or_else(|| HashMap::from([("USD".to_owned(), 1.0)]));
    let new = today(&p, &cash, &stocks, rates, now_ms());
    // Unreadable isn't the same as empty: saving over it would lose the whole history.
    let mut days: Vec<Snapshot> = app.store.read("snapshots").await?.unwrap_or_default();
    days.sort_by(|a, b| a.date.cmp(&b.date));
    let taken = record(&mut days, new);
    if matches!(taken, Taken::Saved { .. }) {
        app.store.write("snapshots", &days).await?;
    }
    Ok(taken)
}

/// What can't be rebuilt. Sign-ins, remembered prices and chats are left out on purpose.
const BACKED_UP: [&str; 9] =
    ["cash", "snapshots", "journal", "briefs", "orders", "targets", "watchlist", "alerts", "stock-order"];

/// Sends the saved documents, still encrypted, to the owner's Telegram: a copy that survives
/// losing the database. `scripts/open-backup.mjs` opens it.
pub async fn send_backup(app: &App) -> Result<&'static str, Problem> {
    let telegram = app.telegram().ok_or("Telegram isn't set up")?;
    let mut documents = serde_json::Map::new();
    for name in BACKED_UP {
        if let Some(sealed) = app.store.sealed(name).await? {
            if !sealed.starts_with("v2.") {
                return Ok("rotate-first"); // locked with the old key, which the owner has no copy of
            }
            documents.insert(name.to_owned(), Value::String(sealed));
        }
    }
    if documents.is_empty() {
        return Ok("nothing-to-save");
    }
    let (now, date) = (now_ms(), melbourne_date(now_ms()));
    let file = json!({ "format": "portfolio-backup", "version": 1, "createdAt": iso(now), "documents": documents });
    let caption = format!("🔒 Backup, {date}. It only opens with your DATA_ENCRYPTION_KEY.");
    telegram.send_file(&format!("portfolio-backup-{date}.json"), file.to_string(), &caption).await?;
    Ok("sent")
}
