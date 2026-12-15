//! What Telegram should warn about.

use serde::Serialize;
use serde_json::Value;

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
