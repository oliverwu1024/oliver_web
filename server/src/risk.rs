//! Risk of today's mix over the last year: "if I had held this all along".
//! Adding or spending money doesn't distort it, unlike the net worth history.

use crate::market::{Candle, DAY};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub key: String,
    pub value_usd: f64,
    /// Empty for cash: no return and no risk.
    #[serde(default)]
    pub daily: Vec<Candle>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRisk {
    pub key: String,
    pub weight_pct: f64,
    pub volatility_pct: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Correlation {
    pub keys: Vec<String>,
    pub matrix: Vec<Vec<Option<f64>>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub volatility_pct: Option<f64>,
    pub max_drawdown_pct: Option<f64>,
    pub current_drawdown_pct: Option<f64>,
    pub return_pct: Option<f64>,
    pub sharpe: Option<f64>,
    pub sortino: Option<f64>,
    pub per_asset: Vec<AssetRisk>,
    pub correlation: Correlation,
    pub top1_pct: f64,
    pub top3_pct: f64,
    /// How many equal holdings this mix behaves like.
    pub effective_positions: f64,
    pub days: usize,
}

/// A year, for Sharpe and Sortino.
const RISK_FREE: f64 = 0.04;
/// Crypto trades every day. Stocks keep Friday's price over the weekend.
const PERIODS: f64 = 365.0;
const MIN_DAYS: usize = 30;

fn stdev(xs: &[f64]) -> f64 {
    if xs.len() < 2 {
        return 0.0;
    }
    let m = xs.iter().sum::<f64>() / xs.len() as f64;
    (xs.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (xs.len() - 1) as f64).sqrt()
}

/// How closely two assets move together, over the days both have a return.
fn correlate(a: &[Option<f64>], b: &[Option<f64>]) -> Option<f64> {
    let pairs: Vec<(f64, f64)> = a.iter().zip(b).filter_map(|(x, y)| x.zip(*y)).collect();
    if pairs.len() < 20 {
        return None;
    }
    let n = pairs.len() as f64;
    let (ma, mb) = (pairs.iter().map(|p| p.0).sum::<f64>() / n, pairs.iter().map(|p| p.1).sum::<f64>() / n);
    let (mut cov, mut va, mut vb) = (0.0, 0.0, 0.0);
    for (x, y) in pairs {
        cov += (x - ma) * (y - mb);
        va += (x - ma).powi(2);
        vb += (y - mb).powi(2);
    }
    (va != 0.0 && vb != 0.0).then(|| cov / (va * vb).sqrt())
}

/// Daily returns over `window` days up to today. None until the asset has a price.
fn returns(daily: &[Candle], today: i64, window: i64) -> Vec<Option<f64>> {
    if daily.is_empty() {
        return vec![Some(0.0); window as usize];
    }
    let mut next = 0;
    let mut price: Option<f64> = None;
    let mut prices = (0..=window).map(|i| {
        let day = today - (window - i) * DAY;
        while next < daily.len() && daily[next].t.div_euclid(DAY) * DAY <= day {
            price = Some(daily[next].c);
            next += 1;
        }
        price
    });
    let mut before = prices.next().flatten();
    prices
        .map(|now| {
            let r = before.zip(now).filter(|(a, _)| *a > 0.0).map(|(a, b)| b / a - 1.0);
            before = now;
            r
        })
        .collect()
}

pub fn report(positions: &[Position], now_ms: i64) -> Report {
    const WINDOW: i64 = 365;
    let live: Vec<&Position> = positions.iter().filter(|p| p.value_usd > 0.0).collect();
    let total: f64 = live.iter().map(|p| p.value_usd).sum();
    let weights: Vec<f64> = live.iter().map(|p| p.value_usd / total).collect();
    let mut ranked = weights.clone();
    ranked.sort_by(|a, b| b.total_cmp(a));
    let squares: f64 = weights.iter().map(|w| w * w).sum();

    let today = now_ms.div_euclid(1000).div_euclid(DAY) * DAY;
    let moves: Vec<Vec<Option<f64>>> = live.iter().map(|p| returns(&p.daily, today, WINDOW)).collect();

    let per_asset = live
        .iter()
        .zip(&moves)
        .zip(&weights)
        .map(|((p, rs), w)| {
            let known: Vec<f64> = rs.iter().copied().flatten().collect();
            let volatility_pct = if p.daily.is_empty() {
                Some(0.0)
            } else {
                (known.len() > 20).then(|| stdev(&known) * PERIODS.sqrt() * 100.0)
            };
            AssetRisk { key: p.key.clone(), weight_pct: w * 100.0, volatility_pct }
        })
        .collect();

    // Only days on which everything has a return, so a young asset shortens the window.
    let mix: Vec<f64> = (0..WINDOW as usize)
        .filter_map(|day| moves.iter().zip(&weights).map(|(rs, w)| rs[day].map(|r| w * r)).sum())
        .collect();

    let mut out = Report {
        volatility_pct: None,
        max_drawdown_pct: None,
        current_drawdown_pct: None,
        return_pct: None,
        sharpe: None,
        sortino: None,
        per_asset,
        correlation: correlations(&live, &moves),
        top1_pct: ranked.first().copied().unwrap_or(0.0) * 100.0,
        top3_pct: ranked.iter().take(3).sum::<f64>() * 100.0,
        effective_positions: if squares > 0.0 { 1.0 / squares } else { 0.0 },
        days: mix.len(),
    };
    if mix.len() < MIN_DAYS {
        return out;
    }
    let sd = stdev(&mix);
    let (mut equity, mut peak, mut worst) = (1.0f64, 1.0f64, 0.0f64);
    for r in &mix {
        equity *= 1.0 + r;
        peak = peak.max(equity);
        worst = worst.min(equity / peak - 1.0);
    }
    let excess = mix.iter().sum::<f64>() / mix.len() as f64 * PERIODS - RISK_FREE;
    let downside = (mix.iter().map(|r| r.min(0.0).powi(2)).sum::<f64>() / mix.len() as f64).sqrt();
    out.volatility_pct = Some(sd * PERIODS.sqrt() * 100.0);
    out.max_drawdown_pct = Some(worst * 100.0);
    out.current_drawdown_pct = Some((equity / peak - 1.0) * 100.0);
    out.return_pct = Some((equity - 1.0) * 100.0);
    out.sharpe = (sd > 0.0).then(|| excess / (sd * PERIODS.sqrt()));
    out.sortino = (downside > 0.0).then(|| excess / (downside * PERIODS.sqrt()));
    out
}

/// Between the six largest assets that have a price history.
fn correlations(live: &[&Position], moves: &[Vec<Option<f64>>]) -> Correlation {
    let mut top: Vec<usize> = (0..live.len()).filter(|i| !live[*i].daily.is_empty()).collect();
    top.sort_by(|a, b| live[*b].value_usd.total_cmp(&live[*a].value_usd));
    top.truncate(6);
    Correlation {
        keys: top.iter().map(|i| live[*i].key.clone()).collect(),
        matrix: top
            .iter()
            .map(|a| top.iter().map(|b| if a == b { Some(1.0) } else { correlate(&moves[*a], &moves[*b]) }).collect())
            .collect(),
    }
}
