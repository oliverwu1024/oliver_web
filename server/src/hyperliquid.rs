//! The trading bot's account. Hyperliquid answers these questions to anyone
//! who knows the address: no key, and no way to trade.

use crate::holdings::Wallet;
use crate::net::{Net, NetError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Debug, thiserror::Error)]
pub enum BotError {
    #[error("Unexpected number from Hyperliquid")]
    Number,
    #[error("Hyperliquid's reply had no history")]
    NoHistory,
    #[error("Hyperliquid is limiting requests, try again in a minute")]
    Busy,
    #[error("Hyperliquid responded {0}")]
    Status(u16),
    #[error("Hyperliquid didn't answer")]
    Silent,
}

impl From<BotError> for String {
    fn from(e: BotError) -> Self {
        e.to_string()
    }
}

/// Their numbers arrive as text.
fn num(v: &Value) -> Result<f64, BotError> {
    let n = v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()));
    n.filter(|n| n.is_finite()).ok_or(BotError::Number)
}

fn word(v: &Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), str::to_owned)
}

fn rows(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

type Line = Vec<(i64, f64)>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Performance {
    pub value: Line,
    pub pnl: Line,
    pub pnl_usd: f64,
    pub volume_usd: f64,
    /// Leaves out deposits and withdrawals, in percent.
    pub return_pct: Option<f64>,
    pub max_drawdown_pct: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Periods {
    pub day: Performance,
    pub week: Performance,
    pub month: Performance,
    pub all_time: Performance,
}

/// Chains the profit of each step against the balance it started from, so
/// adding or removing money doesn't count as performance.
fn returns(value: &Line, pnl: &Line) -> (Option<f64>, Option<f64>) {
    let (mut index, mut peak, mut worst, mut steps) = (1.0_f64, 1.0_f64, 0.0_f64, 0);
    for i in 1..value.len().min(pnl.len()) {
        let start = value[i - 1].1;
        if start < 1.0 {
            continue;
        }
        index *= (1.0 + (pnl[i].1 - pnl[i - 1].1) / start).max(0.0);
        peak = peak.max(index);
        worst = worst.min(index / peak - 1.0);
        steps += 1;
    }
    if steps == 0 { (None, None) } else { (Some((index - 1.0) * 100.0), Some(worst * 100.0)) }
}

pub fn parse_performance(body: &Value) -> Result<Periods, BotError> {
    let line = |v: &Value| -> Result<Line, BotError> {
        rows(v).iter().map(|p| Ok((num(&p[0])? as i64, num(&p[1])?))).collect()
    };
    let period = |name: &str| -> Result<Performance, BotError> {
        let d = rows(body).iter().rfind(|e| e[0].as_str() == Some(name)).ok_or(BotError::NoHistory)?;
        let d = &d[1];
        let (value, pnl) = (line(&d["accountValueHistory"])?, line(&d["pnlHistory"])?);
        let (return_pct, max_drawdown_pct) = returns(&value, &pnl);
        let pnl_usd = pnl.last().map_or(0.0, |p| p.1) - pnl.first().map_or(0.0, |p| p.1);
        Ok(Performance { value, pnl, pnl_usd, volume_usd: num(&d["vlm"])?, return_pct, max_drawdown_pct })
    };
    Ok(Periods { day: period("day")?, week: period("week")?, month: period("month")?, all_time: period("allTime")? })
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Long,
    Short,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub coin: String,
    pub side: Side,
    pub size: f64,
    pub entry_usd: f64,
    pub mark_usd: f64,
    pub value_usd: f64,
    pub pnl_usd: f64,
    /// Profit on the margin used, in percent.
    pub roe_pct: f64,
    pub leverage: f64,
    pub liquidation_usd: Option<f64>,
    /// Above zero means received.
    pub funding_usd: f64,
}

const EPS: f64 = 1e-9;

pub fn parse_positions(body: &Value) -> Result<Vec<Position>, BotError> {
    let mut out = rows(&body["assetPositions"])
        .iter()
        .map(|e| {
            let p = &e["position"];
            let size = num(&p["szi"])?;
            let value_usd = num(&p["positionValue"])?;
            let liquidation = &p["liquidationPx"];
            Ok(Position {
                coin: word(&p["coin"]),
                side: if size >= 0.0 { Side::Long } else { Side::Short },
                size: size.abs(),
                entry_usd: num(&p["entryPx"])?,
                mark_usd: if size.abs() > EPS { value_usd / size.abs() } else { 0.0 },
                value_usd,
                pnl_usd: num(&p["unrealizedPnl"])?,
                roe_pct: num(&p["returnOnEquity"])? * 100.0,
                leverage: num(&p["leverage"]["value"])?,
                liquidation_usd: if liquidation.is_null() { None } else { Some(num(liquidation)?) },
                funding_usd: 0.0 - num(&p["cumFunding"]["sinceOpen"])?, // they count what was paid
            })
        })
        .collect::<Result<Vec<_>, BotError>>()?;
    out.sort_by(|a, b| b.value_usd.total_cmp(&a.value_usd));
    Ok(out)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fill {
    pub id: String,
    pub coin: String,
    pub buy: bool,
    pub price: f64,
    pub size: f64,
    /// The position just before this fill, below zero when short.
    pub before: f64,
    pub time: i64,
    pub action: String,
    /// Before fees.
    pub closed_pnl_usd: f64,
    pub fee_usd: f64,
}

/// Newest first, as they send them.
pub fn parse_fills(body: &Value) -> Result<Vec<Fill>, BotError> {
    rows(body)
        .iter()
        .map(|f| {
            let price = num(&f["px"])?;
            let fee = num(&f["fee"])?;
            // Spot trades can charge the fee in the coin itself.
            let in_dollars = f["feeToken"].as_str().unwrap_or("USDC").trim().starts_with("USD");
            Ok(Fill {
                id: word(&f["tid"]),
                coin: word(&f["coin"]),
                buy: f["side"].as_str() == Some("B"),
                price,
                size: num(&f["sz"])?,
                before: num(&f["startPosition"])?,
                time: num(&f["time"])? as i64,
                action: word(&f["dir"]),
                closed_pnl_usd: num(&f["closedPnl"])?,
                fee_usd: if in_dollars { fee } else { fee * price },
            })
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trade {
    pub coin: String,
    pub side: Side,
    pub opened_at: i64,
    pub closed_at: i64,
    /// The most that was held, at the average entry price.
    pub size_usd: f64,
    /// After fees, before funding.
    pub net_usd: f64,
    pub fees_usd: f64,
}

struct Open {
    trade: Trade,
    cost: f64,
    size: f64,
}

/// Round trips: from holding nothing to holding nothing again, coin by coin.
/// A fill that turns long into short ends one trade and starts the next.
/// Trades that began before the oldest fill are left out, since their cost isn't known.
pub fn trades_from(fills: &[Fill]) -> Vec<Trade> {
    let mut by_coin: Vec<(&str, Vec<&Fill>)> = Vec::new();
    for f in fills.iter().rev() {
        match by_coin.iter_mut().find(|(c, _)| *c == f.coin) {
            Some((_, list)) => list.push(f),
            None => by_coin.push((&f.coin, vec![f])),
        }
    }
    let mut out = Vec::new();
    for (_, mut left) in by_coin {
        let mut open: Option<Open> = None;
        let mut position: Option<f64> = None;
        while !left.is_empty() {
            // Fills in the same millisecond come in no reliable order, so follow the position instead.
            let follows = position.and_then(|p| {
                let room = EPS * p.abs().max(1.0) * 1e3;
                left.iter().position(|f| f.time == left[0].time && (f.before - p).abs() < room)
            });
            let f = left.remove(follows.unwrap_or(0));
            let delta = if f.buy { f.size } else { -f.size };
            let after = f.before + delta;
            let flat = |v: f64| v.abs() < f.size * 1e-6;
            let start = |size: f64, fee: f64| Open {
                trade: Trade {
                    coin: f.coin.clone(),
                    side: if delta > 0.0 { Side::Long } else { Side::Short },
                    opened_at: f.time,
                    closed_at: f.time,
                    size_usd: size * f.price,
                    net_usd: -fee,
                    fees_usd: fee,
                },
                cost: size * f.price,
                size,
            };
            let finish = |open: Option<Open>, fee: f64| {
                open.map(|o| Trade {
                    closed_at: f.time,
                    net_usd: o.trade.net_usd + f.closed_pnl_usd - fee,
                    fees_usd: o.trade.fees_usd + fee,
                    ..o.trade
                })
            };
            if flat(f.before) {
                open = Some(start(f.size, f.fee_usd));
            } else if f.before * after < 0.0 && !flat(after) {
                let closing = f.before.abs() / f.size;
                out.extend(finish(open.take(), f.fee_usd * closing));
                open = Some(start(after.abs(), f.fee_usd * (1.0 - closing)));
            } else if flat(after) {
                out.extend(finish(open.take(), f.fee_usd));
            } else if let Some(o) = &mut open {
                o.trade.net_usd += f.closed_pnl_usd - f.fee_usd;
                o.trade.fees_usd += f.fee_usd;
                if f.before * delta > 0.0 {
                    o.cost += f.size * f.price;
                    o.size += f.size;
                } else {
                    o.cost *= 1.0 - f.size / o.size;
                    o.size -= f.size;
                }
                o.trade.size_usd = o.trade.size_usd.max(o.cost);
            }
            position = Some(if flat(after) { 0.0 } else { after });
        }
    }
    out.sort_by_key(|t| std::cmp::Reverse(t.closed_at));
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoinStats {
    coin: String,
    count: usize,
    win_rate_pct: f64,
    net_usd: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub count: usize,
    pub win_rate_pct: Option<f64>,
    /// Dollars won for each dollar lost.
    pub profit_factor: Option<f64>,
    avg_win_usd: Option<f64>,
    avg_loss_usd: Option<f64>,
    net_usd: f64,
    fees_usd: f64,
    by_coin: Vec<CoinStats>,
}

pub fn stats(trades: &[Trade]) -> Stats {
    let sum = |t: &[&Trade]| t.iter().fold(0.0, |a, x| a + x.net_usd);
    let (wins, losses): (Vec<&Trade>, Vec<&Trade>) = trades.iter().partition(|t| t.net_usd > 0.0);
    let share = |part: usize, all: usize| part as f64 / all as f64 * 100.0;
    let (won, lost) = (sum(&wins), -sum(&losses));
    let mut by_coin: Vec<CoinStats> = Vec::new();
    for t in trades {
        if by_coin.iter().any(|c| c.coin == t.coin) {
            continue;
        }
        let of: Vec<&Trade> = trades.iter().filter(|x| x.coin == t.coin).collect();
        by_coin.push(CoinStats {
            coin: t.coin.clone(),
            count: of.len(),
            win_rate_pct: share(of.iter().filter(|x| x.net_usd > 0.0).count(), of.len()),
            net_usd: sum(&of),
        });
    }
    by_coin.sort_by(|a, b| b.net_usd.total_cmp(&a.net_usd));
    Stats {
        count: trades.len(),
        win_rate_pct: (!trades.is_empty()).then(|| share(wins.len(), trades.len())),
        profit_factor: (lost > 0.0).then(|| won / lost),
        avg_win_usd: (!wins.is_empty()).then(|| won / wins.len() as f64),
        avg_loss_usd: (!losses.is_empty()).then(|| -lost / losses.len() as f64),
        net_usd: trades.iter().fold(0.0, |a, t| a + t.net_usd),
        fees_usd: trades.iter().fold(0.0, |a, t| a + t.fees_usd),
        by_coin,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Order {
    id: String,
    coin: String,
    buy: bool,
    size: f64,
    price_usd: f64,
    #[serde(rename = "type")]
    kind: String,
    reduce_only: bool,
    placed_at: i64,
}

pub fn parse_orders(body: &Value) -> Result<Vec<Order>, BotError> {
    rows(body)
        .iter()
        .map(|o| {
            let trigger = o["isTrigger"].as_bool() == Some(true) && num(&o["triggerPx"])? > 0.0;
            Ok(Order {
                id: word(&o["oid"]),
                coin: word(&o["coin"]),
                buy: o["side"].as_str() == Some("B"),
                size: num(&o["sz"])?,
                price_usd: num(if trigger { &o["triggerPx"] } else { &o["limitPx"] })?,
                kind: word(&o["orderType"]),
                reduce_only: o["reduceOnly"].as_bool() == Some(true),
                placed_at: num(&o["timestamp"])? as i64,
            })
        })
        .collect()
}

pub fn funding_total(body: &Value) -> Result<f64, BotError> {
    rows(body).iter().try_fold(0.0, |a, e| Ok(a + num(&e["delta"]["usdc"])?))
}

async fn info(net: &Net, what: &str, user: &str, fresh: u64, start: Option<i64>) -> Result<Value, BotError> {
    let mut body = json!({ "type": what, "user": user });
    if let Some(s) = start {
        body["startTime"] = json!(s);
    }
    net.post("https://api.hyperliquid.xyz/info", &body.to_string(), Duration::from_secs(fresh)).await.map_err(|e| {
        match e {
            NetError::Status(_, 429) => BotError::Busy,
            NetError::Status(_, code) => BotError::Status(code),
            _ => BotError::Silent,
        }
    })
}

/// Bots often sign with an "API wallet", whose own account is always empty. This follows it to the real one.
async fn account(net: &Net, w: &Wallet) -> Result<String, BotError> {
    let role = info(net, "userRole", &w.address, 86_400, None).await?;
    let real = role["data"]["user"].as_str().filter(|_| role["role"].as_str() == Some("agent"));
    Ok(real.unwrap_or(&w.address).to_owned())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub account_usd: f64,
    pub performance: Periods,
    pub positions: Vec<Position>,
}

/// Their own total. Adding the parts up would count some dollars twice.
fn total(p: &Periods) -> f64 {
    p.day.value.last().map_or(0.0, |v| v.1)
}

/// Balance, profit and positions only.
pub async fn snapshot(net: &Net, w: &Wallet) -> Result<Snapshot, BotError> {
    let user = account(net, w).await?;
    let (portfolio, state) =
        tokio::try_join!(info(net, "portfolio", &user, 60, None), info(net, "clearinghouseState", &user, 30, None))?;
    let performance = parse_performance(&portfolio)?;
    Ok(Snapshot { account_usd: total(&performance), performance, positions: parse_positions(&state)? })
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    label: String,
    /// The last 4 characters, enough to recognise the wallet.
    address_end: String,
    pub account_usd: f64,
    pub performance: Periods,
    pub positions: Vec<Position>,
    orders: Vec<Order>,
    fills: Vec<Fill>,
    trades: Vec<Trade>,
    pub stats: Stats,
    funding_usd: f64,
    /// There is more history than they share.
    truncated: bool,
    pub unused: bool,
}

pub async fn bot(net: &Net, w: &Wallet) -> Result<Bot, BotError> {
    const MOST_FILLS: usize = 2_000;
    const HOUR: i64 = 3_600_000;
    const SHOWN: usize = 30;
    let user = account(net, w).await?;
    // Rounded to the hour, so the remembered answer can be used again.
    let week_ago = jiff::Timestamp::now().as_millisecond() / HOUR * HOUR - 7 * 24 * HOUR;
    let (portfolio, state, fills, orders, funding) = tokio::try_join!(
        info(net, "portfolio", &user, 60, None),
        info(net, "clearinghouseState", &user, 30, None),
        info(net, "userFills", &user, 60, None),
        info(net, "frontendOpenOrders", &user, 60, None),
        info(net, "userFunding", &user, 600, Some(week_ago)),
    )?;
    let performance = parse_performance(&portfolio)?;
    let positions = parse_positions(&state)?;
    let mut fills = parse_fills(&fills)?;
    let mut trades = trades_from(&fills);
    let account_usd = total(&performance);
    let never = performance.all_time.value.iter().all(|v| v.1 == 0.0);
    let unused = account_usd == 0.0 && fills.is_empty() && positions.is_empty() && never;
    let (stats, truncated) = (stats(&trades), fills.len() >= MOST_FILLS);
    fills.truncate(SHOWN);
    trades.truncate(SHOWN);
    Ok(Bot {
        label: w.label.clone(),
        address_end: user.get(user.len().saturating_sub(4)..).unwrap_or_default().to_owned(),
        account_usd,
        performance,
        positions,
        orders: parse_orders(&orders)?,
        fills,
        trades,
        stats,
        funding_usd: funding_total(&funding)?,
        truncated,
        unused,
    })
}
