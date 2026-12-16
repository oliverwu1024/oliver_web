//! The numbers Claude may talk about. All of them are worked out by our own
//! code. Claude only writes around them, so it never has to invent a price.
//! US dollars throughout, rounded to keep it short.

use crate::candles::Market;
use crate::hyperliquid::{self, Side};
use crate::insights::{CASH, Insights, Snapshot, Stable};
use crate::journal::{Buy, cost_basis};
use crate::names::{coin_of, is_etf};
use crate::text::fixed;
use serde::{Serialize, Serializer};
use std::collections::HashMap;

/// A rounded number, written without a needless ".0".
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Num(pub f64);

impl Serialize for Num {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        if self.0.fract() == 0.0 && self.0.abs() < 1e15 {
            s.serialize_i64(self.0 as i64)
        } else {
            s.serialize_f64(self.0)
        }
    }
}

fn round(v: f64, decimals: usize) -> Num {
    let size: f64 = fixed(v.abs(), decimals).parse().unwrap_or(0.0);
    Num(if v < 0.0 { -size } else { size })
}

fn maybe(v: Option<f64>, decimals: usize) -> Option<Num> {
    v.filter(|v| v.is_finite()).map(|v| round(v, decimals))
}

/// More decimals for what costs less than a dollar.
fn round_price(v: f64) -> Num {
    round(v, if v < 1.0 { 6 } else { 2 })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub as_of: String,
    pub melbourne_time: String,
    pub demo_data: bool,
    pub incomplete_sources: Vec<String>,
    pub net_worth: NetWorth,
    pub allocation: Vec<Share>,
    pub stock_positions: Vec<Stock>,
    /// One entry for each coin, whatever network it is on.
    pub stablecoins: Vec<Dollar>,
    pub trading_bot: Option<Bot>,
    pub defi_loans: Vec<Loan>,
    pub radar: Vec<Scored>,
    pub journal: Journal,
    pub risk: Risk,
    pub notes: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetWorth {
    pub assets_usd: Num,
    pub cash_and_stables_usd: Num,
    pub defi_debt_usd: Num,
    pub vs_all_time_high_pct: Option<Num>,
    pub change1d_pct: Option<Num>,
    pub change7d_pct: Option<Num>,
    pub change30d_pct: Option<Num>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    asset: String,
    value_usd: Num,
    weight_pct: Num,
    target_pct: Option<Num>,
    drift_pts: Option<Num>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stock {
    pub symbol: String,
    name: String,
    /// "ETF" or "company".
    pub r#type: &'static str,
    pct_of_etfs: Option<Num>,
    change_today_pct: Option<Num>,
    shares: Num,
    avg_cost_usd: Option<Num>,
    pub value_usd: Num,
    pnl_pct: Option<Num>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dollar {
    pub asset: String,
    value_usd: Num,
    price_usd: Option<Num>,
}

fn dollars(stables: &[Stable]) -> Vec<Dollar> {
    let mut coins: Vec<(String, f64, Option<f64>)> = Vec::new();
    for s in stables {
        let coin = coin_of(&s.symbol);
        match coins.iter_mut().find(|(c, ..)| *c == coin) {
            Some((_, value, price)) => {
                *value += s.value_usd;
                *price = price.or(s.price);
            }
            None => coins.push((coin, s.value_usd, s.price)),
        }
    }
    let one = |(asset, value, price)| Dollar { asset, value_usd: round(value, 0), price_usd: maybe(price, 4) };
    coins.into_iter().map(one).collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    account_usd: Num,
    pnl24h_usd: Num,
    pnl7d_usd: Num,
    pnl30d_usd: Num,
    return30d_pct: Option<Num>,
    open_positions: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loan {
    protocol: String,
    debt_usd: Num,
    collateral_usd: Num,
    loan_to_collateral_pct: Option<Num>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Level {
    pub price_usd: Num,
    below_now_pct: Num,
    basis: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scored {
    pub asset: String,
    pub name: String,
    pub market: Market,
    held: bool,
    on_watchlist: bool,
    pub price_usd: Num,
    pub dip_score: Num,
    pub zone: &'static str,
    rsi_daily: Option<Num>,
    rsi_weekly: Option<Num>,
    vs200d_ma_pct: Option<Num>,
    from1y_high_pct: Option<Num>,
    change7d_pct: Option<Num>,
    pub suggested_buy_levels: Vec<Level>,
    pub warnings: Vec<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    average_costs: Vec<AverageCost>,
    recent_buys: Vec<RecentBuy>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AverageCost {
    asset: String,
    quantity: Num,
    avg_cost_usd: Num,
    cost_usd: Num,
    pnl_pct: Option<Num>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentBuy {
    date: String,
    asset: String,
    cost_usd: Num,
    price_usd: Num,
    since_buy_pct: Option<Num>,
    thesis: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Risk {
    volatility1y_pct: Option<Num>,
    max_drawdown1y_pct: Option<Num>,
    current_drawdown_pct: Option<Num>,
    return1y_pct: Option<Num>,
    sharpe: Option<Num>,
    top1_pct: Num,
    effective_positions: Num,
}

/// How much net worth changed, in percent, against the last complete day at least this long ago.
fn change_since(days: &[Snapshot], back: i64, now: i64) -> Option<f64> {
    let whole: Vec<&Snapshot> = days.iter().filter(|s| !s.partial).collect();
    let latest = whole.last().filter(|_| whole.len() >= 2)?;
    let base = whole.iter().rev().find(|s| s.t <= now - back * 86_400_000)?;
    // Connecting the brokerage isn't a gain: leave stocks out until both days have them.
    let both = base.stocks.is_some() && latest.stocks.is_some();
    let worth = |s: &Snapshot| if both { s.total } else { s.total - s.stocks.unwrap_or(0.0) };
    let from = worth(base);
    (from > 0.0).then(|| (worth(latest) - from) / from * 100.0)
}

/// What each asset is of the whole, against its target. The largest target comes first.
fn shares(d: &Insights) -> Vec<Share> {
    let mut worth: Vec<(&str, f64)> = d.positions.iter().map(|p| (p.key.as_str(), p.value_usd.max(0.0))).collect();
    for key in d.targets.keys() {
        if worth.iter().all(|(k, _)| k != key) {
            worth.push((key, 0.0));
        }
    }
    let total: f64 = worth.iter().map(|(_, v)| v).sum();
    let target = |k: &str| d.targets.get(k).copied();
    worth.sort_by(|a, b| {
        let want = |k: &str| target(k).unwrap_or(-1.0);
        want(b.0).total_cmp(&want(a.0)).then(b.1.total_cmp(&a.1))
    });
    let one = |(key, value): (&str, f64)| {
        let now = if total > 0.0 { value / total * 100.0 } else { 0.0 };
        Share {
            asset: if key == CASH { "CASH (cash accounts + stablecoins)".into() } else { key.to_owned() },
            value_usd: round(value, 0),
            weight_pct: round(now, 1),
            target_pct: maybe(target(key), 1),
            drift_pts: maybe(target(key).map(|t| now - t), 1),
        }
    };
    worth.into_iter().map(one).collect()
}

/// Like "Wednesday, 16 December 2026 at 10:55 am".
pub fn melbourne_time(now: i64) -> String {
    let zoned = jiff::Timestamp::from_millisecond(now).ok().and_then(|t| t.in_tz("Australia/Melbourne").ok());
    let Some(z) = zoned else { return String::new() };
    let hour = if z.hour() % 12 == 0 { 12 } else { z.hour() % 12 };
    let half = if z.hour() < 12 { "am" } else { "pm" };
    format!("{} at {hour}:{:02} {half}", z.strftime("%A, %-d %B %Y"), z.minute())
}

/// Like 2026-12-16T10:55:00.000Z.
pub fn iso(ms: i64) -> String {
    let t = jiff::Timestamp::from_millisecond(ms).unwrap_or_default();
    format!("{}.{:03}Z", t.strftime("%Y-%m-%dT%H:%M:%S"), ms.rem_euclid(1_000))
}

/// The first `most` characters, counted like JavaScript, never half of one.
pub fn cut(s: &str, most: usize) -> &str {
    let mut size = 0;
    let end = s.char_indices().find(|(_, c)| {
        size += c.len_utf16();
        size > most
    });
    end.map_or(s, |(i, _)| &s[..i])
}

pub fn shape(
    d: &Insights,
    days: &[Snapshot],
    now: i64,
    buys: &[Buy],
    prices: &HashMap<String, f64>,
    bot: Option<&hyperliquid::Snapshot>,
) -> Context {
    let bot = bot.filter(|b| b.account_usd > 0.0);
    let held = d.stocks.as_deref().unwrap_or_default();
    let etf = |p: &crate::schwab::Position| is_etf(&p.symbol, &p.name, &p.asset_type);
    let in_etfs: f64 = held.iter().filter(|p| etf(p)).map(|p| p.value_usd.max(0.0)).sum();
    let stock = |p: &crate::schwab::Position| Stock {
        symbol: p.symbol.clone(),
        name: p.name.clone(),
        r#type: if etf(p) { "ETF" } else { "company" },
        pct_of_etfs: maybe((etf(p) && in_etfs > 0.0).then(|| p.value_usd / in_etfs * 100.0), 1),
        change_today_pct: maybe(
            p.day_change_usd.filter(|c| p.value_usd - c > 0.0).map(|c| c / (p.value_usd - c) * 100.0),
            1,
        ),
        shares: round(p.qty, 4),
        avg_cost_usd: maybe(p.avg_usd, 2),
        value_usd: round(p.value_usd, 0),
        pnl_pct: maybe(
            p.avg_usd.filter(|a| *a != 0.0 && p.qty > 0.0).map(|a| (p.value_usd / (a * p.qty) - 1.0) * 100.0),
            1,
        ),
    };
    let scored = |r: &crate::insights::Row| Scored {
        asset: r.symbol.clone(),
        name: r.name.clone(),
        market: r.market,
        held: r.held,
        on_watchlist: r.watched,
        price_usd: round_price(r.radar.price),
        dip_score: Num((r.radar.score + 0.5).floor()),
        zone: r.radar.label.text(),
        rsi_daily: maybe(r.radar.rsi_daily, 1),
        rsi_weekly: maybe(r.radar.rsi_weekly, 1),
        vs200d_ma_pct: maybe(r.radar.vs_sma200_pct, 1),
        from1y_high_pct: maybe(r.radar.drawdown1y_pct, 1),
        change7d_pct: maybe(r.radar.change7d_pct, 1),
        suggested_buy_levels: r
            .radar
            .levels
            .iter()
            .map(|l| Level {
                price_usd: round_price(l.price),
                below_now_pct: round(l.distance_pct, 1),
                basis: l.sources.join(", "),
            })
            .collect(),
        warnings: r.radar.flags.iter().map(|f| f.text()).collect(),
    };
    let bought = |b: &Buy| {
        let price = b.price * b.usd_rate;
        let since = prices.get(&format!("{}:{}", b.market, b.symbol)).map(|p| (p * b.qty / b.cost_usd() - 1.0) * 100.0);
        RecentBuy {
            date: b.date.clone(),
            asset: b.symbol.clone(),
            cost_usd: round(b.cost_usd(), 0),
            price_usd: round_price(price),
            since_buy_pct: maybe(since, 1),
            thesis: cut(&b.thesis, 300).to_owned(),
        }
    };
    let mut notes = vec![
        "Dip score 0–100: higher = more stretched to the downside = better moment to add. It is a timing aid, not a forecast.".to_owned(),
        if d.stocks.is_some() {
            "Stock positions come from the Schwab account. Its cash is counted in cash and stablecoins."
        } else {
            "Stock holdings are not connected, so the portfolio is crypto + cash. Stocks in the radar are on the watchlist."
        }
        .to_owned(),
    ];
    if bot.is_some() {
        notes.push("The trading bot (BOT in the allocation) runs its own strategy with leverage. Report how it is doing and any real danger; don't suggest trades for it or apply the long-only rules to it.".into());
    }
    if !d.stables.is_empty() {
        notes.push("Stablecoins are holdings too. Give them a line in the crypto part only when one has slipped from its dollar or there is real news about it, its issuer or stablecoin rules.".into());
    }
    notes.push(
        "The journal holds only the buys the investor logged, so it may not cover everything they own.".to_owned(),
    );
    notes.extend(d.unscored.iter().map(|u| format!("No radar for {}: {}", u.key, u.message)));
    let change = |back| maybe(change_since(days, back, now), 1);
    Context {
        as_of: iso(now),
        melbourne_time: melbourne_time(now),
        demo_data: d.demo,
        incomplete_sources: d.failing.clone(),
        net_worth: NetWorth {
            assets_usd: round(d.total_usd, 0),
            cash_and_stables_usd: round(d.cash_usd, 0),
            defi_debt_usd: round(d.debt_usd, 0),
            vs_all_time_high_pct: maybe(d.vs_peak_pct, 1),
            change1d_pct: change(1),
            change7d_pct: change(7),
            change30d_pct: change(30),
        },
        allocation: shares(d),
        stock_positions: held.iter().map(stock).collect(),
        stablecoins: dollars(&d.stables),
        trading_bot: bot.map(|b| Bot {
            account_usd: round(b.account_usd, 0),
            pnl24h_usd: round(b.performance.day.pnl_usd, 0),
            pnl7d_usd: round(b.performance.week.pnl_usd, 0),
            pnl30d_usd: round(b.performance.month.pnl_usd, 0),
            return30d_pct: maybe(b.performance.month.return_pct, 1),
            open_positions: b
                .positions
                .iter()
                .map(|p| {
                    let side = if p.side == Side::Long { "long" } else { "short" };
                    format!("{side} {} {}x, {} USD", p.coin, p.leverage, round(p.value_usd, 0).0)
                })
                .collect(),
        }),
        defi_loans: d
            .loans
            .iter()
            .map(|l| Loan {
                protocol: l.protocol.clone(),
                debt_usd: round(l.debt_usd, 0),
                collateral_usd: round(l.collateral_usd, 0),
                loan_to_collateral_pct: maybe(l.ltv_pct, 1),
            })
            .collect(),
        radar: d.rows.iter().map(scored).collect(),
        journal: Journal {
            average_costs: cost_basis(buys, prices)
                .into_iter()
                .map(|c| AverageCost {
                    asset: c.symbol,
                    quantity: round(c.qty, 6),
                    avg_cost_usd: round_price(c.avg_usd),
                    cost_usd: round(c.cost_usd, 0),
                    pnl_pct: maybe(c.pnl_pct, 1),
                })
                .collect(),
            recent_buys: buys.iter().take(15).map(bought).collect(),
        },
        risk: Risk {
            volatility1y_pct: maybe(d.risk.volatility_pct, 1),
            max_drawdown1y_pct: maybe(d.risk.max_drawdown_pct, 1),
            current_drawdown_pct: maybe(d.risk.current_drawdown_pct, 1),
            return1y_pct: maybe(d.risk.return_pct, 1),
            sharpe: maybe(d.risk.sharpe, 2),
            top1_pct: round(d.risk.top1_pct, 1),
            effective_positions: round(d.risk.effective_positions, 1),
        },
        notes,
    }
}
