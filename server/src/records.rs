//! Net worth, saved every 6 hours, and the backup, weekly or when the owner asks.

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

/// A wallet copied from longer ago than this makes the record incomplete.
const OLD_COPY: i64 = 6 * 3_600_000;
/// One is kept for each of these: the worker saves every 6 hours, which is how often DeFi is read.
const SLOT: i64 = 6 * 3_600_000;
/// After this, one a day is enough. It covers the Quarter view.
const DETAIL: i64 = 92 * 24 * 3_600_000;
/// About 12 years.
const MOST: usize = 5_000;

#[derive(Debug, PartialEq)]
pub enum Taken {
    Saved { partial: bool },
    Skipped(&'static str),
}

/// Net worth from what was just read.
pub fn today(p: &Portfolio, cash: &Bank, stocks: &Brokerage, rates: HashMap<String, f64>, now: i64) -> Snapshot {
    let crypto: f64 = p.holdings.iter().map(|h| h.value).sum();
    let in_stocks = stocks.data.as_ref().map(|a| a.total_usd);
    let old =
        |s: &crate::holdings::Source| !s.ok || !s.notes.is_empty() || s.from.is_some_and(|from| now - from > OLD_COPY);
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

/// Adds it, or puts it in place of the one from the same 6 hours. A complete one is never
/// replaced by an incomplete one. Days that are old keep only their last complete record.
/// `addSnapshot` in `lib/portfolio/snapshot-shared.ts` does the same.
pub fn record(saved: &mut Vec<Snapshot>, new: Snapshot) -> Taken {
    let (now, partial) = (new.t, new.partial);
    let slot = |s: &Snapshot| s.t.div_euclid(SLOT);
    match saved.iter_mut().find(|s| slot(s) == slot(&new)) {
        Some(old) if partial && !old.partial => {
            return Taken::Skipped("The complete record from a moment ago was kept (sources failing now)");
        }
        Some(old) => *old = new,
        None => saved.push(new),
    }
    saved.sort_by_key(|s| s.t);
    let recent = |s: &Snapshot| now - s.t <= DETAIL;
    let mut daily: HashMap<String, (i64, bool)> = HashMap::new();
    for s in saved.iter().filter(|s| !recent(s)) {
        if !s.partial || daily.get(&s.date).is_none_or(|(_, partial)| *partial) {
            daily.insert(s.date.clone(), (s.t, s.partial));
        }
    }
    saved.retain(|s| recent(s) || daily.get(&s.date).is_some_and(|(t, _)| *t == s.t));
    saved.drain(..saved.len().saturating_sub(MOST));
    Taken::Saved { partial }
}

pub async fn take_snapshot(app: &App) -> Result<Taken, Problem> {
    let (p, cash, stocks, rates) = tokio::join!(
        read_wallets(app, Range::Day, false),
        bank(app),
        brokerage(app),
        usd_rates(&app.net, &CURRENCIES),
    );
    if p.demo {
        return Ok(Taken::Skipped("No real crypto data configured (demo mode)"));
    }
    let rates = rates.unwrap_or_else(|| HashMap::from([("USD".to_owned(), 1.0)]));
    let now = now_ms();
    // Its own record, and only when Schwab answered just now, so a stale copy never becomes a day.
    if stocks.status == crate::schwab::Status::Ok
        && let Some(account) = &stocks.data
    {
        crate::stock_history::record(app, account, now).await;
    }
    let new = today(&p, &cash, &stocks, rates, now);
    // Unreadable isn't the same as empty: saving over it would lose the whole history.
    let mut days: Vec<Snapshot> = app.store.read("snapshots").await?.unwrap_or_default();
    let taken = record(&mut days, new);
    if matches!(taken, Taken::Saved { .. }) {
        app.store.write("snapshots", &days).await?;
    }
    Ok(taken)
}

/// What can't be rebuilt. Sign-ins, remembered prices and chats are left out on purpose.
const BACKED_UP: [&str; 10] = [
    "cash",
    "snapshots",
    "journal",
    "briefs",
    "orders",
    "targets",
    "watchlist",
    "alerts",
    "stock-order",
    "stock-history",
];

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
