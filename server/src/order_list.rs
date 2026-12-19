//! A list of dollar buys, drafted in the AI chat. This only checks the list and keeps
//! it for the owner to confirm: nothing here can buy, and Claude can reach it. The
//! owner's Confirm and the sending are in `buying.rs`.

use crate::order::{self, By, Draft, Duration, Record, Type};
use crate::schwab;
use crate::text::money;
use crate::web::App;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The most lines one list may have.
pub const MOST_LINES: usize = 25;
/// Where the list waits for the owner's Confirm, and for how long.
pub const TICKET: &str = "order-list-ticket";
const TICKET_MS: i64 = 15 * 60_000;
const MINUTE: i64 = 60_000;
const DAY: i64 = 86_400_000;
/// The same documents `buying.rs` keeps, read here only.
const ORDERS: &str = "orders";
const SCHEDULED: &str = "scheduled-orders";

type Problem = Box<dyn std::error::Error + Send + Sync>;

/// One buy in the list, in dollars.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub symbol: String,
    pub usd: f64,
}

/// What the owner confirms: exactly these, then the rest of the cash, from `start_at`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    pub id: String,
    pub lines: Vec<Line>,
    pub rest_to: Option<String>,
    pub start_at: i64,
    pub expires: i64,
}

/// A market order for dollars, as the list sends each line.
pub fn draft(symbol: &str, usd: f64) -> Draft {
    Draft {
        symbol: symbol.to_owned(),
        r#type: Type::Market,
        by: By::Usd,
        size: usd,
        limit_usd: None,
        stop_usd: None,
        duration: Duration::Day,
        run_at: None,
        max_price_usd: None,
        reason: "From an order list in the AI chat".into(),
    }
}

/// What Claude asked for, checked. A line that can't be read is left out with a reason.
#[derive(Debug, PartialEq)]
pub struct Asked {
    pub lines: Vec<Line>,
    pub left_out: Vec<(String, String)>,
    pub rest_to: Option<String>,
}

/// Reads the tool's input. Everything in it comes from Claude, so all of it is checked.
pub fn read(input: &Value) -> Result<Asked, String> {
    let rows = input["orders"].as_array().ok_or("orders must be a list")?;
    if rows.is_empty() {
        return Err("The list is empty.".into());
    }
    if rows.len() > MOST_LINES {
        return Err(format!("A list can have up to {MOST_LINES} orders. Split it in two."));
    }
    let (mut lines, mut left_out) = (Vec::<Line>::new(), Vec::new());
    for row in rows {
        let typed = row["symbol"].as_str().unwrap_or_default();
        let Some(symbol) = order::parse_symbol(typed) else {
            left_out.push((typed.chars().take(20).collect(), "isn't a ticker".to_owned()));
            continue;
        };
        let usd = row["usd"].as_f64().filter(|v| v.is_finite()).unwrap_or(0.0);
        if usd < 1.0 || (usd * 100.0).round() / 100.0 != usd {
            left_out.push((symbol, "needs a dollar amount of at least $1, in cents".to_owned()));
            continue;
        }
        match lines.iter_mut().find(|l| l.symbol == symbol) {
            Some(same) => same.usd = ((same.usd + usd) * 100.0).round() / 100.0,
            None => lines.push(Line { symbol, usd }),
        }
    }
    let rest_to = match input["rest_to"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(typed) => Some(order::parse_symbol(typed).ok_or_else(|| format!("{typed} isn't a ticker"))?),
    };
    Ok(Asked { lines, left_out, rest_to })
}

/// When the list should start: now if the market is open long enough, otherwise
/// five minutes after the next open.
async fn start_time(app: &App, now: i64) -> Result<Option<i64>, Problem> {
    for d in 0..7 {
        let Some(day) = order::new_york_day(now + d * DAY) else { continue };
        let calendar: Value = schwab::get(app, &format!("/marketdata/v1/markets?markets=equity&date={day}")).await?;
        let Some(s) = order::regular_session(&calendar) else { continue };
        if now < s.end - 15 * MINUTE {
            return Ok(Some(now.max(s.start + 5 * MINUTE)));
        }
    }
    Ok(None)
}

/// Checks the list against Schwab, keeps it for the owner's Confirm, and says what the page shows.
pub async fn prepare(app: &App, input: &Value, now: i64) -> Result<Value, Problem> {
    // A new draft replaces the last one, even if this one fails, so only the newest can be confirmed.
    app.store.write(TICKET, &Value::Null).await?;
    let asked = match read(input) {
        Ok(a) => a,
        Err(why) => return Ok(json!({ "error": why })),
    };
    let mut wanted: Vec<String> = asked.lines.iter().map(|l| l.symbol.clone()).collect();
    wanted.extend(asked.rest_to.clone());
    let list = wanted.iter().map(|s| s.replacen('.', "%2F", 1)).collect::<Vec<_>>().join("%2C");
    let quotes: Value = schwab::get(app, &format!("/marketdata/v1/quotes?symbols={list}&fields=quote")).await?;
    let (most, most_today) = app.order_limits();

    let mut rows = Vec::new();
    let mut good = Vec::new();
    for l in &asked.lines {
        let Some(ask) = order::ask_price(&quotes, &l.symbol) else {
            rows.push(json!({ "symbol": l.symbol, "usd": l.usd, "problem": "Schwab doesn't know this ticker, so it's left out" }));
            continue;
        };
        if l.usd > most {
            let why = format!("Over your limit of {} per order, so it's left out", money(most));
            rows.push(json!({ "symbol": l.symbol, "usd": l.usd, "problem": why }));
            continue;
        }
        let size = order::size(&draft(&l.symbol, l.usd), ask, order::last_price(&quotes, &l.symbol));
        rows.push(json!({
            "symbol": l.symbol, "usd": l.usd, "priceUsd": ask, "shares": size.shares,
            "costUsd": size.amount_usd, "toppedUp": size.topped_up,
        }));
        good.push(l.clone());
    }
    for (what, why) in &asked.left_out {
        rows.push(json!({ "symbol": what, "usd": null, "problem": format!("{what} {why}, so it's left out") }));
    }
    let rest_to = asked.rest_to.filter(|s| order::ask_price(&quotes, s).is_some());
    let rest_unknown = input["rest_to"].as_str().is_some_and(|s| !s.trim().is_empty()) && rest_to.is_none();

    let total: f64 = rows.iter().filter_map(|r| r["costUsd"].as_f64()).sum();
    let b = schwab::brokerage(app).await;
    let orders: Vec<Record> = app.store.read(ORDERS).await?.unwrap_or_default();
    let planned: Vec<order::Planned> = app.store.read(SCHEDULED).await?.unwrap_or_default();
    let set_aside: f64 = planned.iter().map(order::Planned::usd).sum();
    let cash = b.data.as_ref().map(|a| a.cash_usd);
    let free = cash.map(|c| (c - order::reserved(&orders) - set_aside).max(0.0));
    let start_at = start_time(app, now).await?;

    let mut warnings = Vec::new();
    if rest_unknown {
        warnings.push("Schwab doesn't know the ticker for the rest of the cash, so that step is left out.".to_owned());
    }
    if let Some(f) = free.filter(|f| total > *f) {
        warnings.push(format!(
            "These come to {}, more than the {} available, so the last ones will be skipped unless you add cash first.",
            money(total),
            money(f)
        ));
    }
    if let Some(at) = start_at {
        let that_day = order::spent_today(&orders, at)
            + planned.iter().filter(|p| p.on_day(at)).map(order::Planned::usd).sum::<f64>();
        if that_day + total > most_today {
            warnings.push(format!(
                "With what is already set for that day, this goes over your daily limit of {}. Whatever is over it will be skipped.",
                money(most_today)
            ));
        }
    }
    let Some(start_at) = start_at else {
        return Ok(json!({ "error": "The US market isn't open in the next week, so this can't be set up now." }));
    };
    if good.is_empty() {
        return Ok(json!({ "rows": rows, "warnings": warnings, "error": "Nothing in the list can be bought." }));
    }
    let id = format!("list-{}", crate::briefs::id()?);
    let ticket = Ticket { id: id.clone(), lines: good, rest_to: rest_to.clone(), start_at, expires: now + TICKET_MS };
    app.store.write(TICKET, &ticket).await?;
    let rest = rest_to.map(|s| {
        let after = free.map(|f| (f - total).max(0.0));
        json!({ "symbol": s, "estimateUsd": after.map(|a| (a * 100.0).floor() / 100.0) })
    });
    Ok(json!({
        "id": id,
        "rows": rows,
        "rest": rest,
        "totalUsd": (total * 100.0).round() / 100.0,
        "cashUsd": cash,
        "freeUsd": free,
        "setAsideUsd": set_aside,
        "startAt": start_at,
        "startsNow": start_at <= now,
        "expires": ticket.expires,
        "warnings": warnings,
        "note": "Shown to the investor with a Confirm button. Nothing is bought until they press it.",
    }))
}
