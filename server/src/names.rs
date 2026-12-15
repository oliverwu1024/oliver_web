//! Well-known names to browse. `data/names.json` is written by the website's
//! tests from `lib/market/popular-names.ts`, so the two can't drift apart.

use crate::candles::Market;
use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Deserialize)]
pub struct Item {
    pub symbol: String,
    pub name: String,
    /// CoinGecko's name for a coin.
    pub id: Option<String>,
}

#[derive(Deserialize)]
pub struct Group {
    pub group: String,
    pub items: Vec<Item>,
}

#[derive(Deserialize)]
struct Names {
    crypto: Vec<Group>,
    stock: Vec<Group>,
}

static NAMES: LazyLock<Names> =
    LazyLock::new(|| serde_json::from_str(include_str!("../data/names.json")).expect("data/names.json is valid"));

pub fn popular(market: Market) -> &'static [Group] {
    match market {
        Market::Crypto => &NAMES.crypto,
        Market::Stock => &NAMES.stock,
    }
}

/// A proper name for something that is only watched, where all we have is the ticker.
pub fn name_of(market: Market, symbol: &str, name: &str) -> String {
    let known = || popular(market).iter().flat_map(|g| &g.items).find(|i| i.symbol == symbol);
    if name == symbol { known().map_or(name, |i| &i.name).to_owned() } else { name.to_owned() }
}
