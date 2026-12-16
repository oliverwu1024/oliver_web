//! Work that runs on a schedule. The site calls these, so each job runs either
//! there or here and never in both places (`lib/desk/rust-jobs.ts`).

use crate::alerts::{self, BotState, Input, Outcome, Scored, Settings, State};
use crate::candles::{Interval, Market};
use crate::daily::daily;
use crate::hyperliquid;
use crate::insights::{self, Insights};
use crate::schedule::{melbourne_date, melbourne_hour};
use crate::telegram::Link;
use crate::web::App;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};

/// Holdings change slowly and their source limits requests. Prices are always new.
const HOLDINGS_MAX_AGE_MS: i64 = 2 * 3_600_000;

type Problem = Box<dyn std::error::Error + Send + Sync>;

async fn last_price(app: &App, market: Market, symbol: &str) -> Option<f64> {
    let history = match market {
        Market::Crypto => app.prices.history(market, symbol, Interval::H1).await,
        Market::Stock => daily(app, market, symbol).await,
    };
    history.ok()?.candles.last().map(|c| c.c)
}

async fn settings(app: &App) -> Result<Settings, Problem> {
    Ok(alerts::clean(&app.store.read::<Value>("alerts").await?.unwrap_or_default()))
}

/// The assets as alerts see them.
fn scored(d: &Insights) -> Vec<Scored> {
    let one = |r: &insights::Row| Scored {
        key: r.symbol.clone(),
        market: r.market,
        score: r.radar.score,
        price: r.radar.price,
        level: r.radar.levels.first().map(|l| (l.price, l.distance_pct)),
        flags: r.radar.flags.clone(),
        change7d_pct: r.radar.change7d_pct,
    };
    d.rows.iter().map(one).collect()
}

async fn check(app: &App, settings: &Settings, before: &State, now: i64) -> (Outcome, bool) {
    let d = insights::load(app, HOLDINGS_MAX_AGE_MS).await;
    let mut stable_prices = Vec::new();
    for insights::Stable { symbol, price, .. } in &d.stables {
        let price = last_price(app, Market::Crypto, symbol).await.or(*price);
        stable_prices.extend(price.map(|p| (symbol.clone(), p)));
    }
    let mut level_prices = HashMap::new();
    let wanted: BTreeSet<_> = settings.waiting().into_iter().map(|l| (l.market == Market::Stock, l.symbol)).collect();
    for (stock, symbol) in wanted {
        let market = if stock { Market::Stock } else { Market::Crypto };
        if let Some(p) = last_price(app, market, &symbol).await {
            level_prices.insert(format!("{}:{symbol}", market.word()), p);
        }
    }
    let month: String = melbourne_date(now).chars().take(7).collect();
    let used: Value = app.store.read("ai-usage").await.ok().flatten().unwrap_or_default();
    let input = Input {
        scored: scored(&d),
        stable_prices,
        level_prices,
        spent_usd: used["usd"].as_f64().filter(|_| used["month"] == month.as_str()).unwrap_or(0.0),
        budget_usd: app.budget_usd(),
        month,
        loans: d.loans,
        failing: d.failing,
        sign_in_expires: d.sign_in_expires,
    };
    (alerts::evaluate(&input, settings, before, now), d.demo)
}

/// Everything that would be announced if nothing had been sent before. Sends and saves nothing.
pub async fn would_alert(app: &App, now: i64) -> Result<Value, Problem> {
    let settings = settings(app).await?;
    Ok(json!({ "alerts": check(app, &settings, &State::default(), now).await.0.alerts }))
}

/// The hourly check. Everything new goes out as one message. Returns how many alerts it held.
pub async fn run_alerts(app: &App, now: i64) -> Result<usize, Problem> {
    let telegram = app.telegram().ok_or("Telegram isn't set up")?;
    let settings = settings(app).await?;
    let before = app.store.read::<State>("alert-state").await?.unwrap_or_default();
    let (Outcome { alerts, state, fired }, demo) = check(app, &settings, &before, now).await;
    if !alerts.is_empty() {
        let hour = melbourne_hour(now);
        let silent = !(7..22).contains(&hour) && !alerts.iter().any(|a| a.urgent);
        let text = alerts.iter().map(|a| a.text.as_str()).collect::<Vec<_>>().join("\n\n");
        let text = if demo { format!("(Demo holdings)\n\n{text}") } else { text };
        telegram.send(&text, silent, Some(Link { text: "Open radar", path: "/desk?page=radar" })).await?;
    }
    // Only after the message is out: if sending failed, the next check tries again.
    app.store.write("alert-state", &state).await?;
    if !fired.is_empty() {
        // Read again, because the owner may have changed something meanwhile.
        let mut saved = app.store.read::<Value>("alerts").await?.unwrap_or_default();
        for level in saved["levels"].as_array_mut().into_iter().flatten() {
            if level["id"].as_str().is_some_and(|id| fired.iter().any(|f| f == id)) {
                level["firedAt"] = now.into();
            }
        }
        app.store.write("alerts", &saved).await?;
    }
    Ok(alerts.len())
}

/// Every five minutes. It warns, and can't close a position. Always makes a sound.
pub async fn run_bot(app: &App, now: i64) -> Result<usize, Problem> {
    let telegram = app.telegram().ok_or("Telegram isn't set up")?;
    let wallets = app.wallets();
    let Some(wallet) = wallets.bot() else { return Ok(0) };
    let bot = hyperliquid::snapshot(&app.net, wallet).await?;
    let day = &bot.performance.day;
    // An empty account that lost money today was wiped out, which is exactly when to speak up.
    if bot.account_usd <= 0.0 && bot.positions.is_empty() && day.pnl_usd >= 0.0 {
        return Ok(0);
    }
    let settings = settings(app).await?;
    let before = app.store.read::<BotState>("bot-alert-state").await?.unwrap_or_default();
    let (texts, state) =
        alerts::evaluate_bot(bot.account_usd, day.return_pct, day.pnl_usd, &bot.positions, &settings, &before, now);
    if texts.is_empty() {
        return Ok(0);
    }
    telegram.send(&texts.join("\n\n"), false, Some(Link { text: "Open bot page", path: "/desk?page=bot" })).await?;
    app.store.write("bot-alert-state", &state).await?; // after sending, so a failed message is tried again
    Ok(texts.len())
}
