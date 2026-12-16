//! What was paid, from the buy journal.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Buy {
    pub market: String,
    pub symbol: String,
    pub qty: f64,
    pub price: f64,
    pub fees: f64,
    /// US dollars for one unit of the buy's currency, on the day.
    pub usd_rate: f64,
    /// Like 2026-12-16.
    #[serde(default)]
    pub date: String,
    /// Why it was bought, in the owner's words.
    #[serde(default)]
    pub thesis: String,
}

impl Buy {
    pub fn cost_usd(&self) -> f64 {
        (self.qty * self.price + self.fees) * self.usd_rate
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub id: String,
    pub market: String,
    pub symbol: String,
    pub qty: f64,
    pub cost_usd: f64,
    pub avg_usd: f64,
    pub price_usd: Option<f64>,
    pub value_usd: Option<f64>,
    pub pnl_usd: Option<f64>,
    pub pnl_pct: Option<f64>,
}

/// Average cost, fees included, and profit so far. The largest cost comes first.
pub fn cost_basis(buys: &[Buy], prices: &HashMap<String, f64>) -> Vec<Cost> {
    let mut out: Vec<Cost> = Vec::new();
    for b in buys {
        let id = format!("{}:{}", b.market, b.symbol);
        let i = out.iter().position(|c| c.id == id).unwrap_or_else(|| {
            out.push(Cost {
                price_usd: prices.get(&id).copied(),
                id,
                market: b.market.clone(),
                symbol: b.symbol.clone(),
                qty: 0.0,
                cost_usd: 0.0,
                avg_usd: 0.0,
                value_usd: None,
                pnl_usd: None,
                pnl_pct: None,
            });
            out.len() - 1
        });
        out[i].qty += b.qty;
        out[i].cost_usd += b.cost_usd();
    }
    for c in &mut out {
        c.avg_usd = c.cost_usd / c.qty;
        c.value_usd = c.price_usd.map(|p| p * c.qty);
        c.pnl_usd = c.value_usd.map(|v| v - c.cost_usd);
        c.pnl_pct = c.pnl_usd.map(|p| p / c.cost_usd * 100.0);
    }
    out.sort_by(|a, b| b.cost_usd.total_cmp(&a.cost_usd));
    out
}
