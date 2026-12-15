//! Splitting new money across targets, for someone who never sells: whatever is
//! furthest under target comes first, leaning toward assets in a dip.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Holding {
    pub key: String,
    pub value_usd: f64,
    #[serde(default)]
    pub dip_score: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub key: String,
    pub amount_usd: f64,
    /// Share of the portfolio after this buy, percent.
    pub after_pct: f64,
    pub target_pct: f64,
    pub dip_score: Option<f64>,
}

/// Half weight at score 0, full at 50, one and a half at 100. No score counts as 50.
fn lean(score: Option<f64>) -> f64 {
    score.map_or(1.0, |s| 0.5 + s.clamp(0.0, 100.0) / 100.0)
}

fn cents(v: f64) -> f64 {
    (v * 100.0 + 0.5).floor() / 100.0
}

struct Target<'a> {
    key: &'a str,
    pct: f64,
    value: f64,
    score: Option<f64>,
    weight: f64,
    /// Dollars still missing to reach the target.
    gap: f64,
    got: f64,
}

/// `targets` in the order they were saved, in percent.
pub fn plan(amount_usd: f64, holdings: &[Holding], targets: &[(String, f64)], use_tilt: bool) -> Vec<Line> {
    const TINY: f64 = 1e-9;
    if amount_usd.is_nan() || amount_usd <= 0.0 {
        return Vec::new();
    }
    let total: f64 = holdings.iter().map(|h| h.value_usd.max(0.0)).sum::<f64>() + amount_usd;
    let mut rows: Vec<Target> = targets
        .iter()
        .filter(|(_, pct)| *pct > 0.0)
        .map(|(key, pct)| {
            let mine = || holdings.iter().filter(|h| h.key == *key);
            let value = mine().map(|h| h.value_usd.max(0.0)).sum::<f64>();
            let score = mine().filter_map(|h| h.dip_score).next_back();
            let weight = if use_tilt { lean(score) } else { 1.0 };
            Target { key, pct: *pct, value, score, weight, gap: (pct / 100.0 * total - value).max(0.0), got: 0.0 }
        })
        .collect();

    // Fill the gaps in proportion to their size and the lean, never past a target.
    let mut left = amount_usd;
    for _ in 0..=rows.len() {
        let sum: f64 = rows.iter().filter(|r| r.gap - r.got > TINY).map(|r| (r.gap - r.got) * r.weight).sum();
        if left <= TINY || sum <= 0.0 {
            break;
        }
        let mut spent = 0.0;
        for r in rows.iter_mut().filter(|r| r.gap - r.got > TINY) {
            let room = r.gap - r.got;
            let give = room.min(left * (room * r.weight) / sum);
            r.got += give;
            spent += give;
        }
        left -= spent;
    }
    // Every target met: spread the rest by target.
    if left > TINY {
        let sum: f64 = rows.iter().map(|r| r.pct * r.weight).sum();
        for r in &mut rows {
            r.got += left * r.pct * r.weight / sum;
        }
    }

    let mut lines: Vec<(f64, &Target)> = rows.iter().map(|r| (cents(r.got), r)).filter(|(a, _)| *a > 0.0).collect();
    // Rounding can leave a cent over. It goes to the first of the largest lines.
    let diff = cents(amount_usd - lines.iter().map(|(a, _)| a).sum::<f64>());
    if diff != 0.0 {
        let most = lines.iter().map(|(a, _)| *a).fold(0.0, f64::max);
        if let Some(line) = lines.iter_mut().find(|(a, _)| *a == most) {
            line.0 = cents(line.0 + diff);
        }
    }
    lines.sort_by(|a, b| b.0.total_cmp(&a.0));
    lines
        .into_iter()
        .map(|(amount_usd, r)| Line {
            key: r.key.to_owned(),
            amount_usd,
            after_pct: (r.value + amount_usd) / total * 100.0,
            target_pct: r.pct,
            dip_score: r.score,
        })
        .collect()
}
