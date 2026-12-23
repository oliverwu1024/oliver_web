//! Everything owned, targeted or watched, scored and weighed: what the radar,
//! the buy ideas and the news are made from.
//!
//! Holdings are grouped by what they track, so WETH and stETH count as ETH.
//! Stablecoins and bank accounts are one cash position. Debt is reported, not
//! taken off.

use crate::alerts::{Loan, loans};
use crate::candles::{History, Market};
use crate::daily::daily_all;
use crate::holdings::{BOT, Copy, Kind, Portfolio, Range, Saved, portfolio};
use crate::market::Candle;
use crate::names::{chart_symbol, coin_of, is_stablecoin, popular};
use crate::news::Followed;
use crate::radar::{Radar, radar};
use crate::risk;
use crate::schwab::{Brokerage, brokerage};
use crate::web::App;
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

pub const CASH: &str = "CASH";
const MIN_USD: f64 = 10.0;

/// Coins under that are dust, or junk someone sent. Stocks were all bought on purpose, however little.
fn counts(value: f64, stock: bool) -> bool {
    value >= if stock { 0.0 } else { MIN_USD }
}

/// Always scored, however little of them is held.
const CORE: [&str; 5] = ["BTC", "ETH", "SOL", "AVAX", "HYPE"];

/// Net worth as it was saved, every 6 hours, in US dollars.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    /// In Melbourne, like 2026-12-16.
    pub date: String,
    pub t: i64,
    pub crypto: f64,
    pub cash: f64,
    /// None before Schwab was connected.
    pub stocks: Option<f64>,
    pub total: f64,
    /// Something couldn't be read that day, so the totals are too low.
    pub partial: bool,
    /// US dollars for one unit of each currency on that day.
    #[serde(default)]
    pub rates: HashMap<String, f64>,
}

pub async fn snapshots(app: &App) -> Vec<Snapshot> {
    let mut all: Vec<Snapshot> = app.store.read("snapshots").await.ok().flatten().unwrap_or_default();
    all.sort_by_key(|s| s.t);
    all
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Watched {
    pub market: Market,
    pub symbol: String,
}

/// A saved object's entries, in the order they were written.
struct Entries(Vec<(String, Value)>);

impl<'de> Deserialize<'de> for Entries {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Read;
        impl<'de> Visitor<'de> for Read {
            type Value = Entries;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut m: M) -> Result<Entries, M::Error> {
                let mut out = Vec::new();
                while let Some(entry) = m.next_entry()? {
                    out.push(entry);
                }
                Ok(Entries(out))
            }
        }
        d.deserialize_map(Read)
    }
}

pub type Targets = Vec<(String, f64)>;

/// Saved targets, or none if they don't make sense.
fn clean_targets(saved: Entries) -> Option<Targets> {
    let mut out = Targets::new();
    for (key, v) in saved.0 {
        let key = crate::candles::clean_symbol(&key)?;
        let pct = v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()).filter(|p| (0.0..=100.0).contains(p))?;
        if pct > 0.0 {
            add(&mut out, &key, (pct * 100.0 + 0.5).floor() / 100.0);
        }
    }
    let sum: f64 = out.iter().map(|(_, p)| p).sum();
    (out.is_empty() || (out.len() <= 30 && (sum - 100.0).abs() <= 0.5)).then_some(out)
}

pub fn parse_targets(json: &str) -> Targets {
    serde_json::from_str(json).ok().and_then(clean_targets).unwrap_or_default()
}

async fn targets(app: &App) -> Targets {
    app.store.read::<Entries>("targets").await.ok().flatten().and_then(clean_targets).unwrap_or_default()
}

/// Adds to an entry, keeping the order things were first seen in.
fn add(list: &mut Vec<(String, f64)>, key: &str, v: f64) {
    match list.iter_mut().find(|(k, _)| k == key) {
        Some((_, have)) => *have += v,
        None => list.push((key.to_owned(), v)),
    }
}

/// What the answer is worked out from.
pub struct Inputs {
    pub crypto: Portfolio,
    /// In bank accounts.
    pub cash_usd: f64,
    pub targets: Targets,
    pub snapshots: Vec<Snapshot>,
    pub watchlist: Vec<Watched>,
    pub brokerage: Brokerage,
    /// Tickers the owner listed as stocks, held or not.
    pub listed_stocks: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub key: String,
    pub value_usd: f64,
    /// Not there at all for cash, and empty for what can't be scored.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dip_score: Option<Option<f64>>,
}

pub struct Row {
    pub radar: Radar,
    pub symbol: String,
    pub market: Market,
    pub name: String,
    pub held: bool,
    pub watched: bool,
}

#[derive(Serialize)]
pub struct Unscored {
    pub key: String,
    pub message: String,
}

pub struct Stable {
    pub symbol: String,
    pub value_usd: f64,
    /// What the wallet source says.
    pub price: Option<f64>,
}

pub struct Insights {
    pub positions: Vec<Position>,
    /// The best score first.
    pub rows: Vec<Row>,
    pub unscored: Vec<Unscored>,
    pub risk: risk::Report,
    pub targets: BTreeMap<String, f64>,
    /// The same, in the order they were typed.
    pub target_list: Targets,
    pub total_usd: f64,
    pub cash_usd: f64,
    pub debt_usd: f64,
    pub vs_peak_pct: Option<f64>,
    pub failing: Vec<String>,
    pub demo: bool,
    pub loans: Vec<Loan>,
    /// Each stablecoin worth keeping count of.
    pub stables: Vec<Stable>,
    pub sign_in_expires: Option<i64>,
    /// None when no brokerage is connected.
    pub stocks: Option<Vec<crate::schwab::Position>>,
}

/// Holdings sorted out, and what to fetch prices for.
pub struct Plan {
    inputs: Inputs,
    value: Vec<(String, f64)>,
    names: HashMap<String, String>,
    wallet_price: HashMap<String, f64>,
    /// Key to ticker. They differ when a coin has the same ticker.
    stocks: HashMap<String, String>,
    assets: Vec<(Market, String)>,
    cash_usd: f64,
    debt_usd: f64,
    /// Symbol, value and price.
    stables: Vec<(String, f64, Option<f64>)>,
}

impl Plan {
    pub fn new(inputs: Inputs) -> Self {
        let mut value: Vec<(String, f64)> = Vec::new();
        let mut names: HashMap<String, String> = HashMap::new();
        let mut wallet_price = HashMap::new();
        let mut unscored: HashSet<String> = HashSet::new(); // options, bonds and the bot: counted, not scored
        let (mut stables, mut debt_usd) = (0.0, 0.0);
        let mut coins: Vec<(String, f64, Option<f64>)> = Vec::new();
        for h in &inputs.crypto.holdings {
            if h.unclaimed() {
                continue;
            } else if h.kind == Kind::Loan || h.value < 0.0 {
                debt_usd += h.value.min(0.0);
            } else if is_stablecoin(&h.symbol) {
                stables += h.value;
                let symbol = h.symbol.to_uppercase();
                match coins.iter_mut().find(|(s, ..)| *s == symbol) {
                    Some((_, v, p)) => {
                        *v += h.value;
                        *p = p.or(h.price);
                    }
                    None => coins.push((symbol, h.value, h.price)),
                }
            } else if h.symbol == BOT {
                value.retain(|(k, _)| k != BOT);
                value.push((BOT.to_owned(), h.value));
                names.insert(BOT.to_owned(), h.name.clone());
                unscored.insert(BOT.to_owned());
            } else if let Some(key) = chart_symbol(&h.symbol) {
                add(&mut value, &key, h.value);
                // Only the coin itself: wrapped and staked versions trade at another price.
                let itself = h.symbol.to_uppercase() == key;
                if let Some(p) = h.price.filter(|p| itself && *p != 0.0) {
                    wallet_price.insert(key.clone(), p);
                }
                if itself || !names.contains_key(&key) {
                    names.insert(key, h.name.clone());
                }
            }
        }
        let account = inputs.brokerage.data.as_ref();
        let account_cash = account.map_or(0.0, |a| a.cash_usd);
        let cash_usd = inputs.cash_usd + stables + account_cash.max(0.0);
        debt_usd += account_cash.min(0.0); // margin

        // Stocks sit next to the coins. If both use a ticker, the stock's key gets a suffix.
        let mut stocks: HashMap<String, String> = HashMap::new();
        for p in account.iter().flat_map(|a| &a.positions).filter(|p| p.value_usd > 0.0) {
            let taken = value.iter().any(|(k, _)| *k == p.symbol) && !stocks.contains_key(&p.symbol);
            let key = if taken { format!("{}-STOCK", p.symbol) } else { p.symbol.clone() };
            match value.iter_mut().find(|(k, _)| *k == key) {
                Some((_, v)) => *v = p.value_usd,
                None => value.push((key.clone(), p.value_usd)),
            }
            names.insert(key.clone(), p.name.clone());
            if p.chartable {
                stocks.insert(key, p.symbol.clone());
            } else {
                unscored.insert(key);
            }
        }

        // Score everything held, everything targeted, and the watchlist.
        let counted = |(k, v): &&(String, f64)| counts(*v, stocks.contains_key(k)) && !unscored.contains(k);
        let held = value.iter().filter(counted).map(|(k, _)| k.as_str());
        // A target can outlive its holding. These say whether such a ticker was a stock.
        let sold_stock = |key: &str| {
            let known = || popular(Market::Stock).iter().flat_map(|g| &g.items).any(|i| i.symbol == key);
            !value.iter().any(|(k, _)| k == key) && (inputs.listed_stocks.iter().any(|s| s == key) || known())
        };
        let targeted = inputs.targets.iter().map(|(k, _)| k.as_str()).filter(|k| *k != CASH);
        let watched = inputs.watchlist.iter().filter(|w| w.market == Market::Crypto).map(|w| w.symbol.as_str());
        let mut assets: Vec<(Market, String)> = Vec::new();
        for key in held.chain(targeted).chain(CORE).chain(watched) {
            if !assets.iter().any(|(_, k)| k == key) {
                let market = if stocks.contains_key(key) || sold_stock(key) { Market::Stock } else { Market::Crypto };
                assets.push((market, key.to_owned()));
            }
        }
        for w in inputs.watchlist.iter().filter(|w| w.market == Market::Stock) {
            if stocks.values().any(|s| *s == w.symbol) {
                continue;
            }
            // A targeted ticker that is also a watched stock means the stock.
            let owned = value.iter().any(|(k, _)| *k == w.symbol);
            match assets.iter_mut().find(|(_, k)| *k == w.symbol && !owned) {
                Some(target) => target.0 = Market::Stock,
                None => assets.push((Market::Stock, w.symbol.clone())),
            }
        }
        Self { inputs, value, names, wallet_price, stocks, assets, cash_usd, debt_usd, stables: coins }
    }

    fn ticker<'a>(&'a self, key: &'a str) -> &'a str {
        self.stocks.get(key).map_or(key, String::as_str)
    }

    /// What daily prices are needed for, in the order `finish` expects them.
    pub fn wanted(&self) -> Vec<(Market, String)> {
        self.assets.iter().map(|(m, k)| (*m, self.ticker(k).to_owned())).collect()
    }

    pub fn finish(self, found: Vec<Result<Arc<History>, String>>, now_ms: i64) -> Insights {
        let value_of = |key: &str| self.value.iter().find(|(k, _)| k == key).map(|(_, v)| *v);
        let mut bars: HashMap<&str, Vec<Candle>> = HashMap::new();
        let mut scores: HashMap<&str, f64> = HashMap::new();
        let mut rows = Vec::new();
        let mut unscored = Vec::new();
        for ((market, key), found) in self.assets.iter().zip(found) {
            let mut skip = |message: &str| unscored.push(Unscored { key: key.clone(), message: message.to_owned() });
            let history = match found {
                Ok(h) => h,
                Err(e) => {
                    skip(&e);
                    continue;
                }
            };
            let candles = &history.candles;
            // Two coins can share a ticker. If the exchange's price is far from the
            // wallet's, it is another coin and its chart would mislead.
            let in_wallet = self
                .wallet_price
                .get(key)
                .filter(|_| *market == Market::Crypto && !self.inputs.crypto.demo)
                .zip(candles.last().map(|c| c.c).filter(|c| *c != 0.0));
            if in_wallet.is_some_and(|(held, close)| (close / held - 1.0).abs() > 0.25) {
                skip("Exchange price doesn't match your token (probably another asset with the same ticker)");
                continue;
            }
            let held_value = value_of(key);
            // A watched stock can share its ticker with a coin that is held. It isn't that coin.
            let own = *market == Market::Crypto || self.stocks.contains_key(key);
            if own && held_value.is_some() {
                bars.insert(key, candles.clone());
            }
            let Some(radar) = radar(candles) else {
                skip("Not enough price history");
                continue;
            };
            if own || held_value.is_none() {
                scores.insert(key, radar.score);
            }
            let symbol = self.ticker(key).to_owned();
            let listed = self.inputs.watchlist.iter().any(|w| w.market == *market && w.symbol == symbol);
            rows.push(Row {
                name: self.names.get(key).filter(|_| own).unwrap_or(key).clone(),
                held: held_value.is_some_and(|v| own && v > 0.0 && counts(v, self.stocks.contains_key(key))),
                watched: listed || (*market == Market::Crypto && CORE.contains(&symbol.as_str())),
                market: *market,
                symbol,
                radar,
            });
        }
        rows.sort_by(|a, b| b.radar.score.total_cmp(&a.radar.score));

        let score = |k: &String| Some(scores.get(k.as_str()).copied());
        let mut positions: Vec<Position> = self
            .value
            .iter()
            .filter(|(_, v)| *v > 0.0)
            .map(|(k, v)| Position { key: k.clone(), value_usd: *v, dip_score: score(k) })
            .collect();
        if self.cash_usd > 0.0 {
            positions.push(Position { key: CASH.to_owned(), value_usd: self.cash_usd, dip_score: None });
        }
        // The bot has no price history to measure. Counting it as calm cash would hide risk.
        let weighed: Vec<risk::Position> = positions
            .iter()
            .filter(|p| p.key != BOT)
            .map(|p| risk::Position {
                key: p.key.clone(),
                value_usd: p.value_usd,
                daily: bars.remove(p.key.as_str()).unwrap_or_default(),
            })
            .collect();

        let totals: Vec<f64> = self.inputs.snapshots.iter().filter(|s| !s.partial).map(|s| s.total).collect();
        let peak = totals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let failed = self.inputs.crypto.sources.iter().filter(|s| !s.ok).map(|s| s.label.clone());
        let schwab = self.inputs.brokerage.stale().then(|| "Schwab".to_owned());
        Insights {
            risk: risk::report(&weighed, now_ms),
            total_usd: positions.iter().map(|p| p.value_usd).sum(),
            positions,
            rows,
            unscored,
            vs_peak_pct: totals.last().filter(|_| peak != 0.0).map(|t| (t - peak) / peak * 100.0),
            failing: failed.chain(schwab).collect(),
            demo: self.inputs.crypto.demo,
            loans: loans(&self.inputs.crypto.holdings),
            stables: self
                .stables
                .into_iter()
                .filter(|(_, v, _)| *v >= MIN_USD)
                .map(|(symbol, value_usd, price)| Stable { symbol, value_usd, price })
                .collect(),
            sign_in_expires: self.inputs.brokerage.sign_in_expires,
            stocks: self.inputs.brokerage.data.map(|a| a.positions),
            targets: self.inputs.targets.iter().cloned().collect(),
            target_list: self.inputs.targets,
            cash_usd: self.cash_usd,
            debt_usd: self.debt_usd,
        }
    }
}

/// Everything in every wallet, now. What was read is saved for the next time a source
/// refuses to answer, and so that nobody has to ask again soon.
pub async fn read_wallets(app: &App, range: Range, history: bool) -> Portfolio {
    let saved = saved_wallets(app).await;
    let (found, fresh) = portfolio(&app.net, &app.wallets(), &saved, range, history, app.store.writable()).await;
    if app.store.writable() {
        tokio::join!(merge(app, "wallets-last", fresh.wallets), merge(app, "wallets-defi", fresh.defi));
    }
    found
}

/// Only a convenience: if saving fails, the numbers are still right.
async fn merge(app: &App, name: &str, new: HashMap<String, Copy>) {
    if new.is_empty() {
        return;
    }
    // Unreadable isn't the same as empty: replacing it could lose the other wallets.
    let Ok(all) = app.store.read::<HashMap<String, Copy>>(name).await else { return };
    let mut all = all.unwrap_or_default();
    all.extend(new);
    if let Err(e) = app.store.write(name, &all).await {
        eprintln!("[{name}] {e}");
    }
}

/// Everything scored, and the stablecoins held, as things there can be news about.
pub fn followed(d: &Insights) -> Vec<Followed> {
    let mut stables: Vec<String> = Vec::new();
    for s in &d.stables {
        let coin = coin_of(&s.symbol);
        if !stables.contains(&coin) {
            stables.push(coin);
        }
    }
    let scored = d.rows.iter().map(|r| Followed { market: r.market, symbol: r.symbol.clone(), name: r.name.clone() });
    scored.chain(stables.into_iter().map(|s| Followed { market: Market::Crypto, name: s.clone(), symbol: s })).collect()
}

/// Earlier copies of the wallets, for when a source refuses to answer.
async fn saved_wallets(app: &App) -> Saved {
    let read = |name| app.store.read(name);
    let (copies, defi, whole) =
        tokio::join!(read("wallets-last"), read("wallets-defi"), app.store.read("holdings-cache"));
    Saved {
        copies: copies.ok().flatten().unwrap_or_default(),
        defi: defi.ok().flatten().unwrap_or_default(),
        whole: whole.ok().flatten(),
    }
}

/// The wallets now, or as the website last saved them if that was within `max_age_ms`.
async fn wallets(app: &App, max_age_ms: i64) -> Portfolio {
    if max_age_ms > 0 {
        let saved: Option<Portfolio> = app.store.read("holdings-cache").await.ok().flatten();
        let now = jiff::Timestamp::now().as_millisecond();
        if let Some(p) = saved.filter(|p| now - p.updated_at < max_age_ms) {
            return p;
        }
    }
    let fresh = read_wallets(app, Range::Day, false).await;
    // Never keep placeholders or an incomplete set of wallets.
    let complete = !fresh.demo
        && fresh.sources.iter().all(|s| s.ok && s.notes.is_empty() && (s.from.is_none() || s.part.is_some()));
    if max_age_ms > 0
        && complete
        && app.store.writable()
        && let Err(e) = app.store.write("holdings-cache", &fresh).await
    {
        eprintln!("[holdings-cache] {e}");
    }
    fresh
}

pub async fn load(app: &App, max_age_ms: i64) -> Insights {
    let watchlist = async { app.store.read::<Vec<Watched>>("watchlist").await.ok().flatten().unwrap_or_default() };
    let (crypto, bank, targets, snapshots, watchlist, brokerage, order) = tokio::join!(
        wallets(app, max_age_ms),
        crate::pages::bank(app),
        targets(app),
        snapshots(app),
        watchlist,
        brokerage(app),
        app.store.read::<serde_json::Value>("stock-order"),
    );
    let order = order.ok().flatten().unwrap_or_default();
    let tickers = |part: &str| order[part].as_array().cloned().unwrap_or_default();
    let listed_stocks = [tickers("companies"), tickers("etfs")].concat();
    let listed_stocks = listed_stocks.iter().filter_map(|s| s.as_str().map(str::to_owned)).collect();
    let plan =
        Plan::new(Inputs { crypto, cash_usd: bank.total_usd, targets, snapshots, watchlist, brokerage, listed_stocks });
    let found = daily_all(app, &plan.wanted()).await;
    let found = found.into_iter().map(|f| f.map_err(|e| e.to_string())).collect();
    plan.finish(found, jiff::Timestamp::now().as_millisecond())
}
