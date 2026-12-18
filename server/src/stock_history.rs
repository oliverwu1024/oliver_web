//! The Stocks page's chart: what the shares were worth each day against what they cost.
//!
//! The past is rebuilt from Schwab's transactions: every buy, sell and reinvested dividend,
//! valued at that day's closing prices. From the day this went live, each day's own numbers
//! are recorded too, and they win over the rebuilt ones. Investments only, never cash.

use crate::candles::Market;
use crate::daily::daily_all;
use crate::schwab::{self, Account, SchwabError};
use crate::stocks::local_stamp;
use crate::web::App;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

const RECORDED: &str = "stock-history";
const REBUILT: &str = "stock-history-rebuilt";
const HOUR_MS: i64 = 3_600_000;
/// Transactions and closing prices barely change within a day.
const REBUILD_AFTER_MS: i64 = 20 * HOUR_MS;
/// Schwab answers for at most a year at a time. Five is more than this account will need.
const YEARS_BACK: i64 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Day {
    /// US dollars.
    pub value: f64,
    pub cost: f64,
}

/// A change to one holding, on a New York trading date.
#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    pub date: String,
    pub symbol: String,
    pub shares: f64,
    /// Dollars paid when opening. Selling takes away its share of the cost instead.
    pub paid: f64,
    pub opening: bool,
}

/// Buys, sells and reinvested dividends, oldest first. Fees and cash movements are left out.
pub fn changes(transactions: &[Value]) -> Vec<Change> {
    let mut out = Vec::new();
    for t in transactions {
        if !matches!(t["type"].as_str(), Some("TRADE" | "RECEIVE_AND_DELIVER")) {
            continue;
        }
        let Some(date) = t["tradeDate"].as_str().filter(|d| d.len() >= 10).map(|d| d[..10].to_owned()) else {
            continue;
        };
        for item in t["transferItems"].as_array().into_iter().flatten() {
            let Some(effect) = item["positionEffect"].as_str() else { continue }; // fees have none
            let symbol = item["instrument"]["symbol"].as_str().unwrap_or_default().trim().replacen('/', ".", 1);
            let (Some(shares), false) = (item["amount"].as_f64(), symbol.is_empty()) else { continue };
            out.push(Change {
                date: date.clone(),
                symbol,
                shares: shares.abs(),
                paid: item["cost"].as_f64().unwrap_or(0.0).abs(),
                opening: effect == "OPENING",
            });
        }
    }
    out.sort_by(|a, b| a.date.cmp(&b.date));
    out
}

/// Each trading day from the first change up to (not including) `until`: the shares held at the
/// end of it, valued at its closes. A day without a close for something uses its last one.
/// `closes` are by symbol, as (New York date, close), oldest first.
pub fn rebuild(changes: &[Change], closes: &HashMap<String, Vec<(String, f64)>>, until: &str) -> BTreeMap<String, Day> {
    let Some(first) = changes.first().map(|c| c.date.clone()) else { return BTreeMap::new() };
    // Trading days are the days any held name has a close.
    let mut days: Vec<&String> =
        closes.values().flatten().map(|(d, _)| d).filter(|d| **d >= first && d.as_str() < until).collect();
    days.sort();
    days.dedup();
    let mut held: HashMap<&str, (f64, f64)> = HashMap::new(); // shares, cost
    let mut next = 0;
    let mut out = BTreeMap::new();
    for day in days {
        while let Some(c) = changes.get(next).filter(|c| c.date <= *day) {
            let (shares, cost) = held.entry(c.symbol.as_str()).or_insert((0.0, 0.0));
            if c.opening {
                *shares += c.shares;
                *cost += c.paid;
            } else if *shares > 0.0 {
                let sold = c.shares.min(*shares);
                *cost -= *cost * sold / *shares;
                *shares -= sold;
            }
            next += 1;
        }
        let close = |symbol: &str| {
            closes.get(symbol).and_then(|all| all.iter().take_while(|(d, _)| d <= day).last().map(|(_, c)| *c))
        };
        let mut today = Day { value: 0.0, cost: 0.0 };
        for (symbol, (shares, cost)) in &held {
            if *shares <= 1e-9 {
                continue;
            }
            // Something with no price at all is counted at what it cost.
            today.value += close(symbol).map_or(*cost, |c| c * shares);
            today.cost += cost;
        }
        out.insert(day.clone(), today);
    }
    out
}

/// The account's shares now, as the Stocks page counts them.
pub fn now_of(account: &Account) -> Day {
    let value = account.positions.iter().map(|p| p.value_usd).sum();
    let cost = account.positions.iter().filter_map(|p| p.avg_usd.map(|a| a * p.qty)).sum();
    Day { value, cost }
}

/// New York's date for a moment, like "2026-12-18".
fn ny_date(t: i64) -> String {
    local_stamp(t).chars().take(10).collect()
}

/// Saves today's numbers, on weekdays. Called with every net worth snapshot, so the last one
/// of a New York day is what stays.
pub async fn record(app: &App, account: &Account, now: i64) {
    let weekday = jiff::Timestamp::from_millisecond(now)
        .ok()
        .and_then(|t| t.in_tz("America/New_York").ok())
        .is_some_and(|z| !matches!(z.weekday(), jiff::civil::Weekday::Saturday | jiff::civil::Weekday::Sunday));
    if !weekday || !app.store.writable() {
        return;
    }
    let Ok(saved) = app.store.read::<BTreeMap<String, Day>>(RECORDED).await else { return }; // unreadable isn't empty
    let mut days = saved.unwrap_or_default();
    days.insert(ny_date(now), now_of(account));
    if let Err(e) = app.store.write(RECORDED, &days).await {
        eprintln!("[stock history] {e}");
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rebuilt {
    built_at: i64,
    days: BTreeMap<String, Day>,
}

async fn transactions(app: &App, now: i64) -> Result<Vec<Value>, SchwabError> {
    let hash = schwab::account_hash(app).await?;
    let mut all = Vec::new();
    for year in 0..YEARS_BACK {
        let end = now - year * 365 * 24 * HOUR_MS;
        let start = end - 364 * 24 * HOUR_MS;
        let stamp = |t: i64| {
            jiff::Timestamp::from_millisecond(t)
                .map(|t| t.strftime("%Y-%m-%dT%H:%M:%S.000Z").to_string())
                .unwrap_or_default()
        };
        let path = format!(
            "/trader/v1/accounts/{hash}/transactions?startDate={}&endDate={}&types=TRADE,RECEIVE_AND_DELIVER",
            stamp(start),
            stamp(end)
        );
        let found: Vec<Value> = schwab::get(app, &path).await?;
        if found.is_empty() {
            break; // before the account opened
        }
        all.extend(found);
    }
    Ok(all)
}

async fn rebuilt(app: &App, now: i64) -> Option<BTreeMap<String, Day>> {
    let saved: Option<Rebuilt> = app.store.read(REBUILT).await.ok().flatten();
    if let Some(s) = saved.as_ref().filter(|s| now - s.built_at < REBUILD_AFTER_MS) {
        return Some(s.days.clone());
    }
    let fresh = async {
        let found = changes(&transactions(app, now).await.ok()?);
        let mut symbols: Vec<String> = found.iter().map(|c| c.symbol.clone()).collect();
        symbols.sort();
        symbols.dedup();
        let wanted: Vec<(Market, String)> = symbols.iter().map(|s| (Market::Stock, s.clone())).collect();
        let mut closes = HashMap::new();
        for (symbol, history) in symbols.iter().zip(daily_all(app, &wanted).await) {
            let Ok(h) = history else { continue };
            // Daily bars are stamped at midnight UTC on their trading date.
            let days = h.candles.iter().map(|c| (ny_date(c.t * 1000 + 12 * HOUR_MS), c.c)).collect();
            closes.insert(symbol.clone(), days);
        }
        Some(rebuild(&found, &closes, &ny_date(now)))
    };
    match fresh.await {
        Some(days) => {
            if app.store.writable()
                && let Err(e) = app.store.write(REBUILT, &Rebuilt { built_at: now, days: days.clone() }).await
            {
                eprintln!("[stock history] {e}");
            }
            Some(days)
        }
        None => saved.map(|s| s.days), // an old one beats none
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    /// New York date, or the moment for the last point.
    pub date: String,
    pub value: f64,
    pub cost: f64,
}

/// Every day there is, recorded days over rebuilt ones, ending with right now.
pub fn merge(
    rebuilt: BTreeMap<String, Day>,
    recorded: BTreeMap<String, Day>,
    now: Option<(String, Day)>,
) -> Vec<Point> {
    let mut days = rebuilt;
    days.extend(recorded);
    if let Some((date, day)) = now {
        days.insert(date, day);
    }
    days.into_iter().map(|(date, d)| Point { date, value: d.value, cost: d.cost }).collect()
}

pub async fn page(app: &App, account: Option<&Account>, now: i64) -> Vec<Point> {
    let (rebuilt, recorded) = tokio::join!(rebuilt(app, now), app.store.read::<BTreeMap<String, Day>>(RECORDED));
    let live = account.map(|a| (ny_date(now), now_of(a)));
    merge(rebuilt.unwrap_or_default(), recorded.ok().flatten().unwrap_or_default(), live)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn trade(date: &str, symbol: &str, effect: &str, shares: f64, cost: f64) -> Value {
        json!({ "type": "TRADE", "tradeDate": format!("{date}T14:00:00+0000"), "transferItems": [
            { "instrument": { "symbol": "CURRENCY_USD", "assetType": "CURRENCY" }, "amount": 0, "cost": 0, "feeType": "COMMISSION" },
            { "instrument": { "symbol": symbol, "assetType": "EQUITY" }, "amount": shares, "cost": cost, "positionEffect": effect },
        ]})
    }

    fn closes(rows: &[(&str, &[(&str, f64)])]) -> HashMap<String, Vec<(String, f64)>> {
        rows.iter().map(|(s, d)| ((*s).to_owned(), d.iter().map(|(a, c)| ((*a).to_owned(), *c)).collect())).collect()
    }

    #[test]
    fn buys_and_sells_follow_the_shares_and_their_cost() {
        let t = [
            trade("2026-07-02", "AAA", "OPENING", 10.0, -1000.0),
            json!({ "type": "DIVIDEND_OR_INTEREST", "tradeDate": "2026-07-02T00:00:00+0000", "transferItems": [] }),
            trade("2026-07-03", "BRK/B", "OPENING", 1.0, -500.0),
            trade("2026-07-06", "AAA", "CLOSING", -4.0, 480.0),
        ];
        let found = changes(&t);
        assert_eq!(found.len(), 3);
        assert_eq!(found[1].symbol, "BRK.B");
        let c = closes(&[
            ("AAA", &[("2026-07-01", 90.0), ("2026-07-02", 100.0), ("2026-07-03", 110.0), ("2026-07-06", 120.0)]),
            ("BRK.B", &[("2026-07-03", 510.0)]),
        ]);
        let days = rebuild(&found, &c, "2026-07-07");
        // Nothing before the first buy.
        assert_eq!(days.keys().collect::<Vec<_>>(), ["2026-07-02", "2026-07-03", "2026-07-06"]);
        assert_eq!(days["2026-07-02"], Day { value: 1000.0, cost: 1000.0 });
        assert_eq!(days["2026-07-03"], Day { value: 1100.0 + 510.0, cost: 1500.0 });
        // Selling 4 of 10 takes 40% of the cost away; BRK.B keeps its last close.
        assert_eq!(days["2026-07-06"], Day { value: 6.0 * 120.0 + 510.0, cost: 600.0 + 500.0 });
    }

    #[test]
    fn today_is_left_to_the_live_numbers() {
        let found = changes(&[trade("2026-07-02", "AAA", "OPENING", 1.0, -10.0)]);
        let days = rebuild(&found, &closes(&[("AAA", &[("2026-07-02", 11.0), ("2026-07-03", 12.0)])]), "2026-07-03");
        assert_eq!(days.len(), 1);
    }

    #[test]
    fn recorded_days_win_and_now_comes_last() {
        let d = |v: f64| Day { value: v, cost: 1.0 };
        let rebuilt = BTreeMap::from([("2026-07-02".to_owned(), d(1.0)), ("2026-07-03".to_owned(), d(2.0))]);
        let recorded = BTreeMap::from([("2026-07-03".to_owned(), d(3.0))]);
        let all = merge(rebuilt, recorded, Some(("2026-07-06".to_owned(), d(4.0))));
        assert_eq!(all.iter().map(|p| p.value).collect::<Vec<_>>(), [1.0, 3.0, 4.0]);
    }

    #[test]
    fn nothing_bought_means_no_days() {
        assert!(rebuild(&[], &closes(&[("AAA", &[("2026-07-02", 1.0)])]), "2027-01-01").is_empty());
    }
}
