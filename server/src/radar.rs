//! The dip score: 0 to 100 for someone who buys and holds. Higher means the
//! price is more stretched to the downside. It never says to sell.

use crate::indicators::{adx, atr, bollinger, closes, fibonacci, last, rsi, sma, supports};
use crate::market::{Candle, WEEK, WEEK_OFFSET, aggregate};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Label {
    Strong,
    Accumulate,
    Neutral,
    Wait,
}

impl Label {
    pub fn of(score: f64) -> Self {
        match score {
            s if s >= 70.0 => Self::Strong,
            s if s >= 55.0 => Self::Accumulate,
            s if s >= 35.0 => Self::Neutral,
            _ => Self::Wait,
        }
    }

    pub fn text(self) -> &'static str {
        match self {
            Self::Strong => "Strong buy zone",
            Self::Accumulate => "Accumulate",
            Self::Neutral => "Neutral",
            Self::Wait => "Extended — wait",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Flag {
    Downtrend,
    CapitulationVolume,
    NewListing,
    ShortHistory,
}

impl Flag {
    pub fn text(self) -> &'static str {
        match self {
            Self::Downtrend => "Strong downtrend — scale in gradually",
            Self::CapitulationVolume => "Heavy selling volume — possible capitulation",
            Self::NewListing => "Under 200 days of history",
            Self::ShortHistory => "Too little history for a reliable score",
        }
    }
}

/// A price below today's worth a limit order.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuyLevel {
    pub price: f64,
    /// Percent below the current price, as a negative number.
    pub distance_pct: f64,
    /// What points at this price. More is stronger.
    pub sources: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Component {
    pub key: &'static str,
    pub label: &'static str,
    pub value: f64,
    /// 0 for no sign of a dip, 1 for the strongest.
    pub score: f64,
    pub weight: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Radar {
    pub score: f64,
    pub label: Label,
    pub price: f64,
    pub components: Vec<Component>,
    pub levels: Vec<BuyLevel>,
    pub flags: Vec<Flag>,
    pub rsi_daily: Option<f64>,
    pub rsi_weekly: Option<f64>,
    pub vs_sma200_pct: Option<f64>,
    pub drawdown1y_pct: Option<f64>,
    pub change7d_pct: Option<f64>,
}

const MIN_BARS: usize = 30;
/// Levels closer together than this are the same level.
const SAME_LEVEL: f64 = 0.015;
const MAX_LEVELS: usize = 3;
const MAX_DEPTH_PCT: f64 = 40.0;

fn mean(v: &[f64]) -> f64 {
    v.iter().sum::<f64>() / v.len() as f64
}

fn merge_levels(mut found: Vec<(f64, String)>, price: f64) -> Vec<BuyLevel> {
    found.retain(|(p, _)| *p > 0.0 && *p < price);
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut groups: Vec<(Vec<f64>, Vec<String>)> = Vec::new();
    for (p, source) in found {
        match groups.last_mut() {
            Some((prices, sources)) if (p - mean(prices)).abs() / mean(prices) <= SAME_LEVEL => {
                prices.push(p);
                if !sources.contains(&source) {
                    sources.push(source);
                }
            }
            _ => groups.push((vec![p], vec![source])),
        }
    }
    groups
        .into_iter()
        .map(|(prices, sources)| {
            let p = mean(&prices);
            BuyLevel { price: p, distance_pct: (p - price) / price * 100.0, sources }
        })
        .collect()
}

/// Limit prices below today's: past support, retracements of the last year's
/// swing, the lower Bollinger band and the 200-day average. Where several
/// agree ranks first. Returned nearest first.
fn buy_levels(daily: &[Candle], price: f64) -> Vec<BuyLevel> {
    let close = closes(daily);
    let mut found: Vec<(f64, String)> =
        supports(daily, 5, 0.015, 6).into_iter().map(|s| (s.price, format!("Support ×{}", s.touches))).collect();
    for (ratio, p) in fibonacci(daily, 365).unwrap_or_default() {
        if (0.382..=0.786).contains(&ratio) {
            found.push((p, format!("Fib {ratio}")));
        }
    }
    found.extend(last(&bollinger(&close, 20, 2.0).lower).map(|p| (p, "Lower Bollinger".into())));
    found.extend(last(&sma(&close, 200)).map(|p| (p, "200-day MA".into())));

    let mut levels = merge_levels(found, price);
    levels.retain(|l| l.distance_pct >= -MAX_DEPTH_PCT);
    levels.sort_by(|a, b| b.sources.len().cmp(&a.sources.len()).then(b.price.total_cmp(&a.price)));
    levels.truncate(MAX_LEVELS);
    levels.sort_by(|a, b| b.price.total_cmp(&a.price));
    levels
}

/// Score an asset from its daily bars, ideally two years or more of them.
pub fn radar(daily: &[Candle]) -> Option<Radar> {
    let n = daily.len();
    if n < MIN_BARS {
        return None;
    }
    let close = closes(daily);
    let price = close[n - 1];
    let weekly = aggregate(daily, WEEK, WEEK_OFFSET);
    let from = |average: Option<f64>| average.filter(|a| *a != 0.0).map(|a| (price - a) / a * 100.0);

    let rsi_daily = last(&rsi(&close, 14));
    let rsi_weekly = if weekly.len() >= 20 { last(&rsi(&closes(&weekly), 14)) } else { None };
    let vs50 = from(last(&sma(&close, 50)));
    let vs_sma200_pct = from(last(&sma(&close, 200)));
    let percent_b = last(&bollinger(&close, 20, 2.0).percent_b);
    let high = daily[n - n.min(365)..].iter().map(|c| c.h).fold(f64::NEG_INFINITY, f64::max);
    let drawdown1y_pct = (high > 0.0).then(|| (price - high) / high * 100.0);
    let atr_pct = last(&atr(daily, 14)).map(|a| a / price * 100.0);
    let change7d_pct = (n > 7).then(|| (price - close[n - 8]) / close[n - 8] * 100.0);
    // The week's move in "expected weekly moves": below -2 is an unusually hard drop.
    let move7 = change7d_pct.zip(atr_pct.filter(|a| *a != 0.0)).map(|(r, a)| r / (a * 7f64.sqrt()));

    // Each reading becomes 0 to 1. The comment says where it reaches each end.
    type Reading = (&'static str, &'static str, Option<f64>, fn(f64) -> f64, f64);
    let readings: [Reading; 7] = [
        ("rsiD", "Daily RSI", rsi_daily, |v| (60.0 - v) / 40.0, 0.2), // 60, 20
        ("rsiW", "Weekly RSI", rsi_weekly, |v| (60.0 - v) / 35.0, 0.15), // 60, 25
        ("vs200", "vs 200-day MA %", vs_sma200_pct, |v| -v / 30.0, 0.2), // at it, 30% below
        ("vs50", "vs 50-day MA %", vs50, |v| -v / 15.0, 0.1),         // at it, 15% below
        ("pctB", "Bollinger %B", percent_b, |v| (0.5 - v) / 0.5, 0.1), // middle, lower band
        ("dd1y", "From 1y high %", drawdown1y_pct, |v| -v / 60.0, 0.15), // at it, 60% below
        ("move7", "7-day move (ATR units)", move7, |v| -v / 2.0, 0.1), // flat, -2
    ];
    let components: Vec<Component> = readings
        .into_iter()
        .filter_map(|(key, label, value, score, weight)| {
            let value = value.filter(|v| v.is_finite())?;
            Some(Component { key, label, value, score: score(value).clamp(0.0, 1.0), weight })
        })
        .collect();
    let weight: f64 = components.iter().map(|c| c.weight).sum();
    let weighted: f64 = components.iter().map(|c| c.score * c.weight).sum();
    let score = if weight > 0.0 { (weighted / weight * 100.0 + 0.5).floor() } else { 0.0 };

    let mut flags = Vec::new();
    if n < 200 {
        flags.push(if n < 60 { Flag::ShortHistory } else { Flag::NewListing });
    }
    let trend = adx(daily, 14);
    if let (Some(strength), Some(up), Some(down), Some(vs)) =
        (last(&trend.adx), last(&trend.plus_di), last(&trend.minus_di), vs_sma200_pct)
        && strength > 30.0
        && down > up
        && vs < 0.0
    {
        flags.push(Flag::Downtrend);
    }
    if n >= 57 {
        let volume = |from: usize, to: usize| daily[from..to].iter().map(|c| c.v).sum::<f64>() / (to - from) as f64;
        let (recent, usual) = (volume(n - 7, n), volume(n - 57, n - 7));
        if usual > 0.0 && recent / usual > 1.5 && change7d_pct.is_some_and(|r| r < 0.0) {
            flags.push(Flag::CapitulationVolume);
        }
    }

    Some(Radar {
        score,
        label: Label::of(score),
        price,
        components,
        levels: buy_levels(daily, price),
        flags,
        rsi_daily,
        rsi_weekly,
        vs_sma200_pct,
        drawdown1y_pct,
        change7d_pct,
    })
}
