//! The answers behind each page, in the shapes of `lib/desk/types.ts`.

use crate::asset::Dip;
use crate::candles::Market;
use crate::daily::{daily, daily_all};
use crate::fx::{Display, display, usd_rates};
use crate::holdings::{Holding, Point, Range, older_copies};
use crate::insights::{self, Insights, Position, Unscored};
use crate::journal::{Buy, Cost, cost_basis};
use crate::names::{name_of, popular};
use crate::news::{self, Followed, Story};
use crate::overview::{self, Overview};
use crate::radar::Flag;
use crate::radar::radar;
use crate::schedule::{Event, melbourne_date, next_briefs};
use crate::schedule::{Waiting, coming_up};
use crate::store::StoreError;
use crate::web::App;
use crate::{alerts, hyperliquid, risk, schwab, text};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::collections::HashMap;
use std::time::Duration;

fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}

/// A saved list. One that was never saved is empty.
async fn list(app: &App, name: &str) -> Result<Vec<Value>, StoreError> {
    Ok(match app.store.read::<Value>(name).await? {
        Some(Value::Array(a)) => a,
        _ => Vec::new(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cash {
    currency: String,
    per_usd: f64,
    /// Each account as it was saved, with `valueUsd` added.
    accounts: Vec<Value>,
    total_usd: f64,
    problem: Option<String>,
}

/// The bank accounts and what they come to.
pub struct Bank {
    pub accounts: Vec<Value>,
    pub total_usd: f64,
    /// Why the total is too low, if it is.
    pub problem: Option<String>,
}

pub async fn bank(app: &App) -> Bank {
    let (accounts, total_usd, problem) = match list(app, "cash").await {
        Ok(a) => value_cash(app, a).await,
        Err(_) => (Vec::new(), 0.0, Some("The saved accounts couldn't be read".to_owned())),
    };
    Bank { accounts, total_usd, problem }
}

pub async fn cash(app: &App, currency: &str) -> Cash {
    let (shown, bank) = tokio::join!(display(&app.net, currency), bank(app));
    let Bank { accounts, total_usd, problem } = bank;
    Cash { currency: shown.currency, per_usd: shown.per_usd, accounts, total_usd, problem }
}

async fn value_cash(app: &App, mut accounts: Vec<Value>) -> (Vec<Value>, f64, Option<String>) {
    let currencies: Vec<String> =
        accounts.iter().map(|a| a["currency"].as_str().unwrap_or_default().to_owned()).collect();
    let wanted: Vec<&str> = currencies.iter().map(String::as_str).collect();
    let found = usd_rates(&app.net, &wanted).await;
    let mut problem = found.is_none().then(|| "FX rates unavailable".to_owned());
    let rates = found.unwrap_or_else(|| HashMap::from([("USD".to_owned(), 1.0)]));
    let mut total = 0.0;
    let mut missing: Vec<&str> = Vec::new();
    for (a, currency) in accounts.iter_mut().zip(&currencies) {
        let value = rates.get(currency).zip(a["amount"].as_f64()).map(|(r, amount)| amount * r);
        total += value.unwrap_or(0.0);
        if value.is_none() && !missing.contains(&currency.as_str()) {
            missing.push(currency);
        }
        a["valueUsd"] = json!(value);
    }
    if !missing.is_empty() && problem.is_none() {
        problem = Some(format!("No FX rate for {}", missing.join(", ")));
    }
    (accounts, total, problem)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    currency: String,
    per_usd: f64,
    buys: Vec<Value>,
    costs: Vec<Cost>,
    /// The latest price in US dollars, by asset, like "crypto:BTC".
    prices: HashMap<String, f64>,
    today: String,
}

/// The latest price of everything in the journal.
async fn latest_prices(app: &App, buys: &[Buy]) -> HashMap<String, f64> {
    let mut assets: Vec<(Market, String)> = Vec::new();
    for b in buys {
        let market = if b.market == "stock" { Market::Stock } else { Market::Crypto };
        if !assets.iter().any(|(m, s)| *m == market && *s == b.symbol) {
            assets.push((market, b.symbol.clone()));
        }
    }
    let found = daily_all(app, &assets).await;
    assets
        .iter()
        .zip(found)
        .filter_map(|((m, s), h)| Some((format!("{}:{s}", m.word()), h.ok()?.candles.last().map(|c| c.c)?)))
        .collect()
}

/// The buys and the latest prices, or nothing if they can't be read.
pub async fn journal_prices(app: &App) -> (Vec<Buy>, HashMap<String, f64>) {
    let buys: Vec<Buy> = app.store.read("journal").await.ok().flatten().unwrap_or_default();
    let prices = latest_prices(app, &buys).await;
    (buys, prices)
}

pub async fn journal(app: &App, currency: &str) -> Result<Journal, StoreError> {
    let (Display { currency, per_usd }, buys) = tokio::join!(display(&app.net, currency), list(app, "journal"));
    let buys = buys?;
    let parsed: Vec<Buy> =
        buys.iter().map(|b| Buy::deserialize(b).map_err(|_| StoreError::Shape)).collect::<Result<_, _>>()?;
    let prices = latest_prices(app, &parsed).await;
    let costs = cost_basis(&parsed, &prices);
    Ok(Journal { currency, per_usd, buys, costs, prices, today: melbourne_date(now_ms()) })
}

pub async fn alert_settings(app: &App) -> Result<Value, StoreError> {
    let saved = app.store.read::<Value>("alerts").await?.unwrap_or(Value::Null);
    Ok(json!({ "settings": alerts::clean(&saved), "telegram": app.telegram().is_some() }))
}

#[derive(Serialize)]
pub struct Briefs {
    list: Vec<Value>,
    latest: Option<Value>,
    spend: Value,
    next: Vec<Event>,
    ai: bool,
}

pub async fn briefs(app: &App) -> Result<Briefs, StoreError> {
    let (briefs, usage) = tokio::join!(list(app, "briefs"), app.store.read::<Value>("ai-usage"));
    let briefs = briefs?;
    let now = now_ms();
    // Spending starts again each month, Melbourne time.
    let used = usage.ok().flatten().filter(|u| u["month"].as_str() == melbourne_date(now).get(..7));
    let used = used.unwrap_or_else(|| json!({ "usd": 0, "calls": 0 }));
    Ok(Briefs {
        list: briefs
            .iter()
            .map(|b| json!({ "id": b["id"], "kind": b["kind"], "createdAt": b["createdAt"], "title": b["title"] }))
            .collect(),
        latest: briefs.into_iter().next(),
        spend: json!({ "usd": used["usd"], "budget": app.budget_usd(), "calls": used["calls"] }),
        next: next_briefs(now, 3),
        ai: app.claude.is_some(),
    })
}

pub async fn brief(app: &App, id: &str) -> Result<Option<Value>, StoreError> {
    Ok(list(app, "briefs").await?.into_iter().find(|b| b["id"].as_str() == Some(id)))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Watching {
    market: Market,
    symbol: String,
    name: String,
    price_usd: Option<f64>,
    score: Option<f64>,
    zone: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Priced {
    symbol: &'static str,
    name: &'static str,
    price_usd: Option<f64>,
    change_pct: Option<f64>,
}

#[derive(Serialize)]
struct Shelf {
    market: Market,
    title: &'static str,
    items: Vec<Priced>,
}

#[derive(Serialize)]
pub struct Markets {
    watching: Vec<Watching>,
    groups: Vec<Shelf>,
}

type Moves = HashMap<String, (f64, Option<f64>)>;

async fn coin_moves(app: &App) -> Moves {
    let wallets = app.wallets();
    #[derive(Deserialize)]
    struct Row {
        id: String,
        current_price: Option<f64>,
        price_change_percentage_24h: Option<f64>,
    }
    let coins = || popular(Market::Crypto).iter().flat_map(|g| &g.items);
    let ids: Vec<&str> = coins().filter_map(|i| i.id.as_deref()).collect();
    let url = format!("https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids={}", ids.join(","));
    let key = wallets.coingecko_key.as_deref().map(|k| ("x-cg-demo-api-key", k));
    let rows: Vec<Row> = match app.net.json(&url, key.as_slice(), Duration::from_secs(120)).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[markets] {e}"); // the names still show without prices
            return Moves::new();
        }
    };
    coins()
        .filter_map(|i| {
            let row = rows.iter().find(|r| Some(r.id.as_str()) == i.id.as_deref())?;
            let price = row.current_price.filter(|p| *p != 0.0)?;
            Some((i.symbol.clone(), (price, row.price_change_percentage_24h)))
        })
        .collect()
}

async fn stock_moves(app: &App) -> Moves {
    let symbols: Vec<&str> = popular(Market::Stock).iter().flat_map(|g| &g.items).map(|i| i.symbol.as_str()).collect();
    match schwab::quotes(app, &symbols).await {
        Ok(q) => q.into_iter().map(|(s, q)| (s, (q.last_usd, q.change_pct))).collect(),
        Err(e) => {
            eprintln!("[markets] {e}");
            Moves::new()
        }
    }
}

pub async fn markets(app: &App) -> Result<Markets, StoreError> {
    #[derive(Deserialize)]
    struct Watched {
        market: Market,
        symbol: String,
    }
    let (watched, coins, stocks) =
        tokio::join!(app.store.read::<Vec<Watched>>("watchlist"), coin_moves(app), stock_moves(app));
    let watching = join_all(watched?.unwrap_or_default().into_iter().map(|Watched { market, symbol }| async move {
        let found = daily(app, market, &symbol).await.ok();
        let dip = found.as_ref().and_then(|h| radar(&h.candles));
        Watching {
            name: name_of(market, &symbol, &symbol),
            price_usd: found.as_ref().and_then(|h| h.candles.last()).map(|c| c.c),
            score: dip.as_ref().map(|d| d.score),
            zone: dip.map(|d| d.label.text()),
            market,
            symbol,
        }
    }))
    .await;
    let shelves = |market: Market, moves: Moves| {
        popular(market)
            .iter()
            .map(|g| Shelf {
                market,
                title: &g.group,
                items: g
                    .items
                    .iter()
                    .map(|i| {
                        let m = moves.get(&i.symbol);
                        let (price_usd, change_pct) = (m.map(|m| m.0), m.and_then(|m| m.1));
                        Priced { symbol: &i.symbol, name: &i.name, price_usd, change_pct }
                    })
                    .collect(),
            })
            .collect::<Vec<_>>()
    };
    let mut groups = shelves(Market::Crypto, coins);
    groups.extend(shelves(Market::Stock, stocks));
    Ok(Markets { watching, groups })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Crypto {
    currency: String,
    updated_at: i64,
    range: Range,
    holdings: Vec<Holding>,
    history: Vec<Point>,
    notices: Vec<String>,
}

/// Every wallet and DeFi holding, in the currency shown.
pub async fn crypto(app: &App, currency: &str, range: Range) -> Crypto {
    let (p, shown, days) =
        tokio::join!(insights::read_wallets(app, range, false), display(&app.net, currency), insights::snapshots(app),);
    let k = shown.per_usd;
    let mut notices = Vec::new();
    if p.demo {
        notices.push("These are placeholder holdings until your wallets are set up.".to_owned());
    }
    let failed: Vec<&str> = p.sources.iter().filter(|s| !s.ok).map(|s| s.label.as_str()).collect();
    if !failed.is_empty() {
        notices.push(format!("{} didn't load, so the totals are too low for now.", failed.join(", ")));
    }
    notices.extend(older_copies(&p));
    let holding = |h: Holding| Holding {
        price: h.price.map(|p| p * k),
        value: h.value * k,
        change24h_abs: h.change24h_abs.map(|c| c * k),
        ..h
    };
    let history = overview::crypto_history(&p, &days, &shown.currency, k);
    Crypto {
        currency: shown.currency,
        updated_at: p.updated_at,
        range,
        holdings: p.holdings.into_iter().map(holding).collect(),
        history,
        notices,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotPage {
    bot: Option<hyperliquid::Bot>,
    currency: String,
    per_usd: f64,
}

pub async fn bot(app: &App, currency: &str) -> Result<BotPage, hyperliquid::BotError> {
    let wallets = app.wallets();
    let found = async {
        match wallets.bot() {
            Some(w) => hyperliquid::bot(&app.net, w).await.map(Some),
            None => Ok(None),
        }
    };
    let (bot, shown) = tokio::join!(found, display(&app.net, currency));
    Ok(BotPage { bot: bot?, currency: shown.currency, per_usd: shown.per_usd })
}

pub async fn overview(app: &App, currency: &str) -> Overview {
    const DAY_MS: i64 = 86_400_000;
    let waiting = async { app.store.read::<Vec<Waiting>>("scheduled-orders").await.ok().flatten().unwrap_or_default() };
    let (crypto, bank, shown, snapshots, brokerage, waiting, order) = tokio::join!(
        insights::read_wallets(app, Range::Day, false),
        bank(app),
        display(&app.net, currency),
        insights::snapshots(app),
        schwab::brokerage(app),
        waiting,
        app.store.read::<Value>("stock-order"),
    );
    let now = now_ms();
    overview::build(overview::Inputs {
        order: crate::stocks::listed(order),
        coming: coming_up(now, &waiting, brokerage.sign_in_expires),
        today: melbourne_date(now),
        yesterday: melbourne_date(now - DAY_MS),
        currency: shown.currency,
        per_usd: shown.per_usd,
        crypto,
        bank,
        brokerage,
        snapshots,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Score {
    #[serde(flatten)]
    dip: Dip,
    market: Market,
    symbol: String,
    name: String,
    price_usd: f64,
    held: bool,
    watched: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Radar {
    currency: String,
    per_usd: f64,
    scores: Vec<Score>,
    unscored: Vec<Unscored>,
    positions: Vec<Position>,
    targets: BTreeMap<String, f64>,
    risk: risk::Report,
    total_usd: f64,
    cash_usd: f64,
    debt_usd: f64,
    vs_peak_pct: Option<f64>,
    has_bot: bool,
    notices: Vec<String>,
    ai: bool,
}

pub fn radar_page(d: Insights, shown: Display, ai: bool) -> Radar {
    let mut notices = Vec::new();
    if d.demo {
        notices.push("These are placeholder holdings until your wallets are set up.".to_owned());
    }
    if !d.failing.is_empty() {
        notices.push(format!("{} didn't load, so these numbers are incomplete.", d.failing.join(", ")));
    }
    let score = |r: insights::Row| Score {
        name: name_of(r.market, &r.symbol, &r.name),
        price_usd: r.radar.price,
        dip: r.radar.into(),
        market: r.market,
        symbol: r.symbol,
        held: r.held,
        watched: r.watched,
    };
    Radar {
        currency: shown.currency,
        per_usd: shown.per_usd,
        scores: d.rows.into_iter().map(score).collect(),
        unscored: d.unscored,
        has_bot: d.positions.iter().any(|p| p.key == crate::holdings::BOT),
        positions: d.positions,
        targets: d.targets,
        risk: d.risk,
        total_usd: d.total_usd,
        cash_usd: d.cash_usd,
        debt_usd: d.debt_usd,
        vs_peak_pct: d.vs_peak_pct,
        notices,
        ai,
    }
}

pub async fn radar_scores(app: &App, currency: &str) -> Radar {
    let (d, shown) = tokio::join!(insights::load(app, 0), display(&app.net, currency));
    radar_page(d, shown, app.claude.is_some())
}

#[derive(Serialize)]
pub struct Idea {
    market: Market,
    symbol: String,
    name: String,
    score: f64,
    zone: &'static str,
    text: String,
}

/// The best scores, each with one plain sentence.
pub fn ideas_from(d: &Insights) -> Vec<Idea> {
    let idea = |r: &insights::Row| {
        let mut text = match r.radar.levels.first() {
            Some(l) => {
                format!("First buying level {}, {}% below.", text::price(l.price), text::fixed(l.distance_pct.abs(), 1))
            }
            None => "No clear buying level below the price.".to_owned(),
        };
        if r.radar.flags.contains(&Flag::Downtrend) {
            text.push_str(" Still falling, so go in steps.");
        }
        let name = name_of(r.market, &r.symbol, &r.name);
        Idea {
            market: r.market,
            symbol: r.symbol.clone(),
            name,
            score: r.radar.score,
            zone: r.radar.label.text(),
            text,
        }
    };
    d.rows.iter().take(3).map(idea).collect()
}

/// For pages where holdings from a few minutes ago will do.
const RECENT_MS: i64 = 10 * 60_000;

pub async fn ideas(app: &App) -> Vec<Idea> {
    ideas_from(&insights::load(app, RECENT_MS).await)
}

async fn followed(app: &App) -> Vec<Followed> {
    insights::followed(&insights::load(app, RECENT_MS).await)
}

const THREE_DAYS: i64 = 72;

pub async fn news_page(app: &App) -> news::Page {
    let assets = followed(app).await;
    news::page(news::news(&app.net, &assets, THREE_DAYS).await, &assets)
}

#[derive(Serialize)]
pub struct Headline {
    title: String,
    url: String,
    source: String,
    time: i64,
    assets: Vec<String>,
}

impl From<&Story> for Headline {
    fn from(s: &Story) -> Self {
        let Story { title, url, source, time, assets, .. } = s.clone();
        Self { title, url, source, time, assets }
    }
}

/// A few stories about everything followed.
pub async fn headlines(app: &App) -> Vec<Headline> {
    let all = news::news(&app.net, &followed(app).await, THREE_DAYS).await;
    news::fair_share(&all, 6).into_iter().map(Headline::from).collect()
}

/// A few stories about one thing, from the last week.
pub async fn headlines_about(app: &App, market: Market, symbol: String) -> Vec<Headline> {
    let one = [Followed { market, symbol, name: String::new() }];
    let all = news::news(&app.net, &one, 7 * 24).await;
    all.iter().filter(|s| !s.assets.is_empty()).take(6).map(Headline::from).collect()
}
