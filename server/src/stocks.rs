//! The Stocks page, and what the Buy page shows about a stock. Reads only.

use crate::buying::{self, Scheduled};
use crate::candles::Market;
use crate::daily::daily;
use crate::fx::display;
use crate::insights;
use crate::names::is_etf;
use crate::order::{self, Record, Status};
use crate::place;
use crate::radar::radar;
use crate::schwab::{self, Account, Quote};
use crate::text::price;
use crate::web::App;
use jiff::civil::DateTime;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;

/// Orders are timed on the market's own clock, so the opening hours are the same wherever the owner is.
const NEW_YORK: &str = "America/New_York";
const MINUTE: i64 = 60_000;

/// The clock in New York, as a date-time field wants it: 2026-12-16T09:35.
pub fn local_stamp(t: i64) -> String {
    let zoned = jiff::Timestamp::from_millisecond(t).ok().and_then(|t| t.in_tz(NEW_YORK).ok());
    zoned.map(|z| z.strftime("%Y-%m-%dT%H:%M").to_string()).unwrap_or_default()
}

/// The other way. None if it is malformed, or a time that a clock change skips.
pub fn zoned(stamp: &str) -> Option<i64> {
    let at: DateTime = (stamp.len() == 16 && stamp.as_bytes()[10] == b'T').then(|| stamp.parse().ok())??;
    // When clocks go back, 1:30 happens twice. Like the website, take the first.
    let zone = jiff::tz::TimeZone::get(NEW_YORK).ok()?;
    let t = zone.to_ambiguous_zoned_datetime(at).earlier().ok()?.timestamp().as_millisecond();
    (local_stamp(t) == stamp).then_some(t)
}

/// Amounts in US dollars. None means Schwab didn't say.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    symbol: String,
    name: String,
    chartable: bool,
    etf: bool,
    qty: f64,
    price: Option<f64>,
    last_usd: Option<f64>,
    last_at: Option<f64>,
    regular_usd: Option<f64>,
    price_change: Option<f64>,
    price_change_pct: Option<f64>,
    value: f64,
    day_change: Option<f64>,
    day_change_pct: Option<f64>,
    cost: Option<f64>,
    gain: Option<f64>,
    gain_pct: Option<f64>,
}

pub fn position_rows(account: Option<&Account>, quotes: &HashMap<String, Quote>) -> Vec<Row> {
    let row = |p: &schwab::Position| {
        let quote = quotes.get(&p.symbol);
        // What Schwab valued each share at, which is what the totals use.
        let price = (p.chartable && p.qty > 0.0).then(|| p.value_usd / p.qty);
        let before = quote.and_then(|q| q.prev_close_usd);
        let cost = p.avg_usd.map(|a| a * p.qty);
        Row {
            symbol: p.symbol.clone(),
            name: p.name.clone(),
            chartable: p.chartable,
            etf: is_etf(&p.symbol, &p.name, &p.asset_type),
            qty: p.qty,
            price,
            last_usd: quote.map(|q| q.last_usd),
            last_at: quote.map(|q| q.last_at),
            regular_usd: quote.and_then(|q| q.regular_usd),
            price_change: price.zip(before).map(|(p, b)| p - b),
            price_change_pct: price.zip(before).map(|(p, b)| (p / b - 1.0) * 100.0),
            value: p.value_usd,
            day_change: p.day_change_usd,
            day_change_pct: p.day_change_usd.and_then(|d| {
                let started = p.value_usd - d;
                (started > 0.0).then(|| d / started * 100.0)
            }),
            cost,
            gain: cost.map(|c| p.value_usd - c),
            gain_pct: cost.filter(|c| *c > 0.0).map(|c| (p.value_usd / c - 1.0) * 100.0),
        }
    };
    account.into_iter().flat_map(|a| &a.positions).map(row).collect()
}

/// The owner's own order for their stocks, or an empty one.
pub fn listed(saved: Result<Option<Value>, crate::store::StoreError>) -> Value {
    saved.ok().flatten().filter(Value::is_object).unwrap_or_else(|| json!({ "companies": [], "etfs": [] }))
}

/// The Schwab account: positions, orders, and what the Buy page needs to know.
pub async fn page(app: &App, currency: &str, now: i64) -> Value {
    let (shown, b, orders, scheduled, watched, listed, list) = tokio::join!(
        display(&app.net, currency),
        schwab::brokerage(app),
        buying::sync(app, now),
        buying::scheduled(app),
        app.store.read::<Value>("watchlist"),
        app.store.read::<Value>("stock-order"),
        buying::order_list(app),
    );
    let orders: Vec<Record> = orders.unwrap_or_default();
    let list = list.ok().flatten();
    // The list's own orders, however many others came after, so its card can say how each went.
    let list_orders: Vec<&Record> = match &list {
        Some(l) => orders.iter().filter(|o| o.id.starts_with(&format!("{}-", l.id))).collect(),
        None => Vec::new(),
    };
    let scheduled: Vec<Scheduled> = scheduled.unwrap_or_default();
    let live = b.status == schwab::Status::Ok && b.data.is_some();
    let charted: Vec<&str> =
        b.data.iter().flat_map(|a| &a.positions).filter(|p| p.chartable).map(|p| p.symbol.as_str()).collect();
    let (session, quotes) =
        tokio::join!(async { if live { buying::next_session(app, now).await.ok().flatten() } else { None } }, async {
            // Times are a nicety. Without them the table still shows.
            let ask = live && !charted.is_empty();
            if ask { schwab::quotes(app, &charted).await.unwrap_or_default() } else { HashMap::new() }
        },);
    let times: Vec<Value> = session
        .iter()
        .flat_map(|s| {
            [
                ("Just after the open", s.start + 5 * MINUTE),
                ("An hour after the open", s.start + 60 * MINUTE),
                ("Before the close", s.end - 30 * MINUTE),
            ]
        })
        .filter(|(_, t)| *t > now + 2 * MINUTE)
        .map(|(label, t)| json!({ "label": label, "t": t, "stamp": local_stamp(t) }))
        .collect();
    let watching: Vec<Value> = match watched.ok().flatten() {
        Some(Value::Array(all)) => {
            all.into_iter().filter(|w| w["market"] == "stock").map(|w| w["symbol"].clone()).collect()
        }
        _ => Vec::new(),
    };
    let (most, most_today) = app.order_limits();
    let cash = b.data.as_ref().map_or(0.0, |a| a.cash_usd);
    json!({
        "currency": shown.currency,
        "perUsd": shown.per_usd,
        "status": b.status,
        "updatedAt": b.updated_at,
        "signInExpires": b.sign_in_expires,
        "pasteToFinish": !app.schwab_callback().ends_with("/api/schwab/callback"),
        "account": b.data.as_ref().map(|a| json!({ "totalUsd": a.total_usd, "cashUsd": a.cash_usd, "startUsd": a.start_usd })),
        "positions": position_rows(b.data.as_ref(), &quotes),
        "order": self::listed(listed),
        "orders": &orders[..orders.len().min(30)],
        "scheduled": scheduled,
        "orderListOrders": list_orders,
        "orderList": list,
        "buying": {
            "enabled": place::enabled(app),
            "watching": watching,
            "freeUsd": (cash - order::reserved(&orders) - buying::set_aside(&scheduled)).max(0.0),
            "scheduledUsd": buying::set_aside(&scheduled),
            "limitUsd": most,
            "leftTodayUsd": (most_today - order::spent_today(&orders, now) - buying::set_aside_on(&scheduled, now)).max(0.0),
            "marketOpen": session.is_some_and(|s| s.start <= now),
            "times": times,
        },
    })
}

/// Everything the Buy page shows about a stock.
pub async fn lookup(app: &App, typed: &str) -> Value {
    let Some(symbol) = order::parse_symbol(typed) else { return json!({ "error": order::NO_TICKER }) };
    let (found, b, d) =
        tokio::join!(daily(app, Market::Stock, &symbol), schwab::brokerage(app), insights::load(app, 30 * MINUTE));
    let candles = found.as_ref().map(|h| &h.candles[..]).unwrap_or_default();
    let Some(last) = candles.last() else {
        return json!({ "error": format!("Couldn't load {symbol}. Check the ticker.") });
    };
    let before = candles.len().checked_sub(2).map(|i| candles[i].c);
    let held = b.data.iter().flat_map(|a| &a.positions).find(|p| p.symbol == symbol);
    let dip =
        radar(candles).map(|r| json!({ "score": r.score, "label": r.label, "flags": r.flags, "levels": r.levels }));
    let closes: Vec<f64> = candles[candles.len().saturating_sub(126)..].iter().map(|c| c.c).collect();
    json!({
        "name": held.map_or(&symbol, |p| &p.name),
        "priceUsd": last.c,
        "changePct": before.map(|b| (last.c / b - 1.0) * 100.0),
        "closes": closes,
        "dip": dip,
        "held": held.map(|p| json!({ "shares": p.qty, "avgUsd": p.avg_usd, "valueUsd": p.value_usd })),
        "portfolioUsd": d.total_usd,
        "targetPct": d.targets.get(&symbol),
        "symbol": symbol,
    })
}

/// Like "Wed 16 Dec, 9:35 am", in New York.
/// A New York time as people say it: Wed 16 Dec, 9:35 am.
pub fn when(t: i64) -> String {
    let zoned = jiff::Timestamp::from_millisecond(t).ok().and_then(|t| t.in_tz(NEW_YORK).ok());
    let half = |h: i8| if h < 12 { "am" } else { "pm" };
    zoned.map(|z| format!("{} {}", z.strftime("%a %-d %b, %-I:%M"), half(z.hour()))).unwrap_or_default()
}

/// `/orders` in Telegram. Placing and cancelling only happen on the site.
pub fn orders_text(scheduled: &[Scheduled], orders: &[Record]) -> String {
    let list =
        |title: &str, lines: Vec<String>| (!lines.is_empty()).then(|| format!("**{title}**\n{}", lines.join("\n")));
    let later = scheduled.iter().map(|Scheduled { draft: d, .. }| {
        let at = d.run_at.map(when).unwrap_or_default();
        format!("- {}, {} order, {at}", order::describe(d), d.r#type.label().to_lowercase())
    });
    let waiting = orders.iter().filter(|o| o.is_open()).map(|o| {
        let unsure = if o.status == Status::Unknown { " ⚠️ unconfirmed, check Schwab" } else { "" };
        format!("- {} {} at {}{unsure}", crate::text::count(o.shares), o.symbol, price(o.price()))
    });
    let done = orders.iter().filter(|o| !o.is_open()).take(5).map(|o| {
        let at = when(o.placed_at);
        if o.filled_shares > 0.0 {
            format!("- ✅ {} {} at {}, {at}", crate::text::count(o.filled_shares), o.symbol, price(o.price()))
        } else {
            format!("- ❌ {}: {}, {at}", o.symbol, o.status.words())
        }
    });
    let parts: Vec<String> = [
        list("Scheduled, New York time", later.collect()),
        list("Waiting at Schwab", waiting.collect()),
        list("Recent, New York time", done.collect()),
    ]
    .into_iter()
    .flatten()
    .collect();
    if parts.is_empty() {
        return "No orders yet. You can place or schedule one on the Buy page.".into();
    }
    parts.join("\n\n")
}
