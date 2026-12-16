//! What Telegram should warn about, and when.
//!
//! Quiet by design: an alert is sent when something starts, then rests.

use crate::candles::Market;
use crate::holdings::{Holding, Kind};
use crate::hyperliquid::{self, Side};
use crate::radar::Flag;
use crate::text::{fixed, money, percent, price, signed_percent};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub buy_zone: bool,
    pub big_dip: bool,
    pub majors_dip_pct: f64,
    pub others_dip_pct: f64,
    pub loan: bool,
    pub loan_ltv_pct: f64,
    pub depeg: bool,
    pub depeg_below: f64,
    pub housekeeping: bool,
    pub bot_loss: bool,
    pub bot_loss_pct: f64,
    pub bot_liquidation: bool,
    pub bot_liquidation_pct: f64,
    /// Single price alerts, as they were saved.
    pub levels: Vec<Value>,
}

const MAX_LEVELS: usize = 20;

/// Saved settings, with anything missing or out of range put back to its usual value.
pub fn clean(saved: &Value) -> Settings {
    let on = |k: &str| saved[k].as_bool().unwrap_or(true);
    let number = |k: &str, min: f64, max: f64, usual: f64| {
        let v = saved[k].as_f64().or_else(|| saved[k].as_str()?.trim().parse().ok());
        v.filter(|n| (min..=max).contains(n)).unwrap_or(usual)
    };
    Settings {
        buy_zone: on("buyZone"),
        big_dip: on("bigDip"),
        majors_dip_pct: number("majorsDipPct", 1.0, 90.0, 10.0),
        others_dip_pct: number("othersDipPct", 1.0, 90.0, 20.0),
        loan: on("loan"),
        loan_ltv_pct: number("loanLtvPct", 5.0, 99.0, 65.0),
        depeg: on("depeg"),
        depeg_below: number("depegBelow", 0.5, 0.999, 0.99),
        housekeeping: on("housekeeping"),
        bot_loss: on("botLoss"),
        bot_loss_pct: number("botLossPct", 1.0, 100.0, 10.0),
        bot_liquidation: on("botLiquidation"),
        bot_liquidation_pct: number("botLiquidationPct", 1.0, 90.0, 10.0),
        levels: saved["levels"].as_array().map_or_else(Vec::new, |l| l.iter().take(MAX_LEVELS).cloned().collect()),
    }
}

/// A price the owner asked to hear about. It is sent once.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Level {
    pub id: String,
    pub market: Market,
    pub symbol: String,
    pub direction: String,
    pub price: f64,
    #[serde(default)]
    pub fired_at: Option<f64>,
}

impl Settings {
    /// The single price alerts that haven't been sent yet.
    pub fn waiting(&self) -> Vec<Level> {
        let levels = self.levels.iter().filter_map(|l| serde_json::from_value::<Level>(l.clone()).ok());
        levels.filter(|l| l.fired_at.is_none_or(|t| t == 0.0)).collect()
    }
}

/// What has been sent and seen so far.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    /// Assets that count as inside the strong buy zone.
    pub in_zone: BTreeMap<String, bool>,
    /// When each alert was last sent, in unix milliseconds.
    pub sent_at: BTreeMap<String, i64>,
    /// How many checks in a row each source has failed.
    pub failing: BTreeMap<String, u32>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Alert {
    pub key: String,
    pub text: String,
    /// Worth acting on now, like a loan close to liquidation.
    pub urgent: bool,
}

/// A scored asset, as far as alerts go.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scored {
    pub key: String,
    pub market: Market,
    pub score: f64,
    pub price: f64,
    /// The nearest price worth a limit order.
    pub level: Option<(f64, f64)>,
    pub flags: Vec<Flag>,
    pub change7d_pct: Option<f64>,
}

/// What is owed against what backs it, for one wallet, network and protocol.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Loan {
    pub key: String,
    pub protocol: String,
    pub debt_usd: f64,
    pub collateral_usd: f64,
    /// Empty when nothing was found that backs it.
    pub ltv_pct: Option<f64>,
}

pub fn loans(holdings: &[Holding]) -> Vec<Loan> {
    let mut all: Vec<Loan> = Vec::new();
    for h in holdings.iter().filter(|h| !matches!(h.kind, Kind::Wallet | Kind::Reward)) {
        let Some(protocol) = h.protocol.as_ref().filter(|p| !p.is_empty()) else { continue };
        let key = format!("{}:{}:{protocol}", h.wallet_label, h.chain);
        let at = all.iter().position(|l| l.key == key).unwrap_or_else(|| {
            let protocol = protocol.clone();
            all.push(Loan { key, protocol, debt_usd: 0.0, collateral_usd: 0.0, ltv_pct: None });
            all.len() - 1
        });
        if h.kind == Kind::Loan {
            all[at].debt_usd += h.value.abs();
        } else {
            all[at].collateral_usd += h.value.max(0.0);
        }
    }
    all.retain(|l| l.debt_usd >= 10.0);
    for l in &mut all {
        l.ltv_pct = (l.collateral_usd > 0.0).then(|| l.debt_usd / l.collateral_usd * 100.0);
    }
    all
}

pub struct Input {
    pub scored: Vec<Scored>,
    pub loans: Vec<Loan>,
    pub failing: Vec<String>,
    pub sign_in_expires: Option<i64>,
    pub stable_prices: Vec<(String, f64)>,
    /// By asset, like "crypto:BTC".
    pub level_prices: HashMap<String, f64>,
    pub month: String,
    pub spent_usd: f64,
    pub budget_usd: f64,
}

pub struct Outcome {
    pub alerts: Vec<Alert>,
    pub state: State,
    /// Ids of the single price alerts that are now done.
    pub fired: Vec<String>,
}

const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;
const ZONE_ENTER: f64 = 70.0;
/// Lower than the way in, so an asset hovering at 70 isn't announced again and again.
const ZONE_LEAVE: f64 = 62.0;
const FAILING_CHECKS: u32 = 6;

pub fn evaluate(x: &Input, settings: &Settings, before: &State, now: i64) -> Outcome {
    let mut state = State { in_zone: before.in_zone.clone(), ..State::default() };
    state.sent_at = before.sent_at.iter().filter(|(_, t)| now - **t < 60 * DAY).map(|(k, t)| (k.clone(), *t)).collect();
    let mut alerts = Vec::new();
    let sent_at = &mut state.sent_at;
    let mut fire = |key: String, rest: i64, urgent: bool, text: String| {
        if sent_at.get(&key).is_some_and(|t| now - t < rest) {
            return;
        }
        sent_at.insert(key.clone(), now);
        alerts.push(Alert { key, text, urgent });
    };

    for r in &x.scored {
        let stock = r.market == Market::Stock;
        let id = if stock { format!("stock:{}", r.key) } else { r.key.clone() }; // a coin can have the same ticker
        let was = state.in_zone.get(&id).copied().unwrap_or(false);
        let is = r.score >= if was { ZONE_LEAVE } else { ZONE_ENTER };
        state.in_zone.insert(id.clone(), is);
        if settings.buy_zone && is && !was {
            let score = (r.score + 0.5).floor();
            let mut text =
                format!("🎯 **{} entered the strong buy zone** (score {score}) at {}", r.key, price(r.price));
            if let Some((at, away)) = r.level {
                text += &format!("\nNext buy level {} ({})", price(at), signed_percent(away));
            }
            if !r.flags.is_empty() {
                text += &format!("\n⚠️ {}", r.flags.iter().map(|f| f.text()).collect::<Vec<_>>().join("; "));
            }
            fire(format!("zone:{id}"), 3 * DAY, false, text);
        }
        let major = stock || r.key == "BTC" || r.key == "ETH";
        let limit = if major { settings.majors_dip_pct } else { settings.others_dip_pct };
        if let Some(change) = r.change7d_pct.filter(|c| settings.big_dip && *c <= -limit) {
            let days = if stock { "trading days" } else { "days" };
            let text = format!("📉 **{} is down {} in 7 {days}**, now {}", r.key, percent(-change), price(r.price));
            fire(format!("dip:{id}"), 7 * DAY, false, text);
        }
    }

    for l in x.loans.iter().filter(|_| settings.loan) {
        let limit = settings.loan_ltv_pct;
        if let Some(ltv) = l.ltv_pct.filter(|p| *p >= limit) {
            let text = format!(
                "🚨 **{} loan is at {}% of its collateral** (your limit is {limit}%). Repay some or add collateral to stay clear of liquidation.",
                l.protocol,
                fixed(ltv, 0),
            );
            fire(format!("loan:{}", l.key), DAY, true, text);
        }
    }

    for (symbol, p) in x.stable_prices.iter().filter(|_| settings.depeg) {
        // Far below a dollar is bad data or a worthless lookalike, not a peg that is slipping.
        if *p < settings.depeg_below && *p >= 0.2 {
            let text = format!("🚨 **{symbol} is off its peg** at ${}", fixed(*p, 4));
            fire(format!("depeg:{symbol}"), DAY, true, text);
        }
    }

    let mut reached = Vec::new();
    let mut fired = Vec::new();
    for l in settings.waiting() {
        let Some(p) = x.level_prices.get(&format!("{}:{}", l.market.word(), l.symbol)) else { continue };
        if if l.direction == "below" { *p <= l.price } else { *p >= l.price } {
            let text = format!("🔔 **{} is {} {}**, now {}", l.symbol, l.direction, price(l.price), price(*p));
            reached.push(Alert { key: format!("level:{}", l.id), text, urgent: false });
            fired.push(l.id);
        }
    }

    let mut later = Vec::new(); // these come after the price alerts
    let mut fire_later = |key: String, rest: i64, text: String| {
        if state.sent_at.get(&key).is_none_or(|t| now - t >= rest) {
            state.sent_at.insert(key.clone(), now);
            later.push(Alert { key, text, urgent: false });
        }
    };
    for label in &x.failing {
        // A sign-in that ran out has its own message.
        if label == "Schwab" && x.sign_in_expires.unwrap_or(0) <= now {
            continue;
        }
        let n = before.failing.get(label).unwrap_or(&0) + 1;
        state.failing.insert(label.clone(), n);
        if settings.housekeeping && n >= FAILING_CHECKS {
            let text = format!("🔧 {label} hasn't loaded for the last {n} checks, so your totals are incomplete.");
            fire_later(format!("source:{label}"), 3 * DAY, text);
        }
    }
    if let Some(expires) = x.sign_in_expires.filter(|e| settings.housekeeping && e - now < DAY) {
        let (key, rest, text) = if expires <= now {
            (
                "expired",
                3 * DAY,
                "🔑 Your Schwab login has expired, so stock positions are frozen. Sign in again from the Stocks page.",
            )
        } else {
            (
                "soon",
                2 * DAY,
                "🔑 Your Schwab login runs out within a day (Schwab limits it to 7 days). Sign in again from the Stocks page.",
            )
        };
        fire_later(format!("schwab:{key}"), rest, text.to_owned());
    }
    let (usd, budget) = (x.spent_usd, x.budget_usd);
    if settings.housekeeping && budget > 0.0 && usd >= budget * 0.8 {
        let text = format!("🔧 AI spend is ${} of this month's ${budget} cap.", fixed(usd, 2));
        fire_later(format!("spend:{}", x.month), 32 * DAY, text);
    }
    alerts.extend(reached);
    alerts.extend(later);
    Outcome { alerts, state, fired }
}

// --- The trading bot ---

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Announced {
    /// How bad it was. Getting worse is announced straight away.
    pub step: i64,
    pub at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct BotState {
    pub sent: BTreeMap<String, Announced>,
}

pub fn evaluate_bot(
    account_usd: f64,
    day_pct: Option<f64>,
    day_usd: f64,
    positions: &[hyperliquid::Position],
    settings: &Settings,
    before: &BotState,
    now: i64,
) -> (Vec<String>, BotState) {
    let mut texts = Vec::new();
    let mut sent: BTreeMap<_, _> =
        before.sent.iter().filter(|(_, a)| now - a.at < DAY).map(|(k, a)| (k.clone(), *a)).collect();
    let mut raise = |key: String, step: i64, rest: i64, text: String| {
        if sent.get(&key).is_some_and(|a| step <= a.step && now - a.at < rest) {
            return;
        }
        sent.insert(key, Announced { step, at: now });
        texts.push(text);
    };
    if let Some(pct) = day_pct.filter(|p| settings.bot_loss && *p <= -settings.bot_loss_pct) {
        let text = format!(
            "🚨 **Your trading bot is down {} in 24 hours** ({}). Account now {}.",
            percent(-pct),
            money(day_usd),
            money(account_usd)
        );
        raise("loss".into(), (-pct / settings.bot_loss_pct).floor() as i64, DAY, text);
    }
    for p in positions.iter().filter(|p| settings.bot_liquidation && p.mark_usd > 0.0) {
        let Some(edge) = p.liquidation_usd.filter(|l| *l > 0.0) else { continue };
        let (side, gap) = match p.side {
            Side::Long => ("long", p.mark_usd - edge),
            Side::Short => ("short", edge - p.mark_usd),
        };
        // Past the liquidation price is no room at all, not safety.
        let room = (gap / p.mark_usd * 100.0).max(0.0);
        if room > settings.bot_liquidation_pct {
            continue;
        }
        let step = if room <= settings.bot_liquidation_pct / 2.0 { 2 } else { 1 };
        let text = format!(
            "🚨 **Bot's {} {side} is {} from liquidation.** Price {}, liquidation {}, {}× on {}.",
            p.coin,
            percent(room),
            price(p.mark_usd),
            price(edge),
            p.leverage,
            money(p.value_usd)
        );
        raise(format!("liquidation:{}:{side}", p.coin), step, 6 * HOUR, text);
    }
    (texts, BotState { sent })
}
