//! Names for things: what to browse, what counts as a dollar coin, and which
//! coins are the same thing in another form. `data/names.json` is written by
//! the website's tests from its own lists, so the two can't drift apart.

use crate::candles::Market;
use regex::Regex;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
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
#[serde(rename_all = "camelCase")]
struct Names {
    crypto: Vec<Group>,
    stock: Vec<Group>,
    stablecoins: HashSet<String>,
    aliases: HashMap<String, String>,
    stable_aliases: HashMap<String, String>,
    in_news: HashMap<String, Vec<String>>,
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

pub fn is_stablecoin(symbol: &str) -> bool {
    NAMES.stablecoins.contains(&symbol.to_uppercase())
}

/// The ticker a token is charted under: wrapped and staked versions count as the coin itself. None for stablecoins.
pub fn chart_symbol(symbol: &str) -> Option<String> {
    let s = symbol.to_uppercase();
    if NAMES.stablecoins.contains(&s) { None } else { Some(NAMES.aliases.get(&s).cloned().unwrap_or(s)) }
}

/// The coin a held token belongs to, stablecoins included. It names the coin's page and its news.
pub fn coin_of(symbol: &str) -> String {
    let s = symbol.to_uppercase();
    NAMES.stable_aliases.get(&s).cloned().or_else(|| chart_symbol(&s)).unwrap_or(s)
}

/// What headlines call a coin instead of its ticker.
pub fn in_news(symbol: &str) -> Option<&'static [String]> {
    NAMES.in_news.get(symbol).map(Vec::as_slice)
}

/// Schwab usually says what is a fund. Watched stocks only have a ticker and a name.
pub fn is_etf(symbol: &str, name: &str, asset_type: &str) -> bool {
    static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bETFs?\b").expect("a fixed pattern is valid"));
    let listed = NAMES.stock.iter().filter(|g| g.group == "Index ETFs").flat_map(|g| &g.items);
    ["ETF", "COLLECTIVE_INVESTMENT"].contains(&asset_type)
        || ["IBIT", "ETHA"].contains(&symbol)
        || listed.into_iter().any(|i| i.symbol == symbol)
        || WORD.is_match(name)
}
