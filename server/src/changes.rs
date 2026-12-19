//! Everything the owner can change on the pages, apart from buying. Each
//! change is checked here again, whatever the page already checked. The rules
//! and messages are the website's own (`app/portfolio/*/actions.ts`).

use crate::ai::{Unavailable, now_ms};
use crate::alerts::{self, Settings};
use crate::briefs;
use crate::candles::{Market, clean_symbol};
use crate::chat::{self, Turn};
use crate::chats;
use crate::context::cut;
use crate::fx::CURRENCIES;
use crate::insights::Targets;
use crate::names::chart_symbol;
use crate::schedule::melbourne_date;
use crate::store::{Store, StoreError};
use crate::telegram::Link;
use crate::text::{count, fixed};
use crate::web::App;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Map, Value, json};
use std::time::Duration;

pub type Problem = Box<dyn std::error::Error + Send + Sync>;

/// Why something wasn't saved, in words for the owner. Anything else is a fault.
enum Refused {
    Owner(String),
    Fault(Problem),
}

impl From<StoreError> for Refused {
    fn from(e: StoreError) -> Self {
        Self::Fault(e.into())
    }
}

impl From<getrandom::Error> for Refused {
    fn from(e: getrandom::Error) -> Self {
        Self::Fault(e.into())
    }
}

fn refuse<T>(why: impl Into<String>) -> Result<T, Refused> {
    Err(Refused::Owner(why.into()))
}

/// What a page sent. Numbers count as text, the way a form would send them.
struct Form<'a>(&'a Value);

fn as_text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned).or_else(|| v.as_f64().map(count))
}

impl Form<'_> {
    fn all(&self, name: &str) -> Vec<String> {
        match &self.0[name] {
            Value::Array(list) => list.iter().take(60).filter_map(as_text).collect(),
            one => as_text(one).into_iter().collect(),
        }
    }

    fn text(&self, name: &str, most: usize) -> String {
        let first = self.all(name).into_iter().next().unwrap_or_default();
        cut(first.trim(), most).to_owned()
    }

    fn on(&self, name: &str) -> bool {
        self.text(name, 10) == "on"
    }
}

/// Reads a number the way JavaScript does: nothing at all is zero, and words never count.
pub fn number(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() {
        return Some(0.0);
    }
    let plain = s.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b));
    s.parse().ok().filter(|v: &f64| plain && v.is_finite())
}

fn without(s: &str, drop: &[char]) -> String {
    s.chars().filter(|c| !drop.contains(c) && !c.is_whitespace()).collect()
}

fn hundredths(v: f64) -> f64 {
    (v * 100.0 + 0.5).floor() / 100.0
}

// --- Bank accounts ---

const ACCOUNT_TYPES: [&str; 6] = ["Everyday", "Savings", "Term deposit", "Offset", "Brokerage cash", "Other"];

fn account(f: &Form) -> Result<Map<String, Value>, Refused> {
    let (bank, kind) = (f.text("bank", 60), f.text("type", 30));
    let currency = f.text("currency", 3).to_uppercase();
    let amount = number(&without(&f.text("amount", 30), &[',', '_'])).filter(|a| a.abs() < 1e12);
    if bank.is_empty() {
        return refuse("Bank is required.");
    }
    if !ACCOUNT_TYPES.contains(&kind.as_str()) {
        return refuse("Pick an account type.");
    }
    if !CURRENCIES.contains(&currency.as_str()) {
        return refuse("Unsupported currency.");
    }
    let Some(amount) = amount else { return refuse("Enter a valid amount.") };
    let fields = json!({
        "bank": bank, "name": f.text("name", 60), "note": f.text("note", 200), "type": kind, "currency": currency,
        "amount": hundredths(amount), "updatedAt": now_ms(),
    });
    Ok(fields.as_object().cloned().unwrap_or_default())
}

/// A saved list. Unreadable is a fault and not an empty list, because saving over it would lose everything.
async fn list(store: &Store, name: &str) -> Result<Vec<Value>, StoreError> {
    Ok(match store.read::<Value>(name).await? {
        Some(Value::Array(a)) => a,
        _ => Vec::new(),
    })
}

async fn add_account(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let mut new = account(f)?;
    let mut all = list(store, "cash").await?;
    if all.len() >= 100 {
        return refuse("Too many accounts.");
    }
    new.insert("id".into(), briefs::id()?.into());
    all.push(new.into());
    store.write("cash", &all).await?;
    Ok("Account added.".into())
}

async fn save_account(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let (id, new) = (f.text("id", 64), account(f)?);
    let mut all = list(store, "cash").await?;
    let Some(old) = all.iter_mut().find(|a| a["id"] == id.as_str()).and_then(Value::as_object_mut) else {
        return refuse("Account not found.");
    };
    old.extend(new);
    store.write("cash", &all).await?;
    Ok("Saved.".into())
}

/// Takes the entry with this id off a list. False if it wasn't there.
async fn remove(store: &Store, name: &str, id: &str) -> Result<bool, StoreError> {
    let mut all = list(store, name).await?;
    let before = all.len();
    all.retain(|x| x["id"] != id);
    if all.len() == before {
        return Ok(false);
    }
    store.write(name, &all).await?;
    Ok(true)
}

// --- The buy journal ---

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewBuy {
    pub market: Market,
    pub symbol: String,
    pub date: String,
    pub qty: f64,
    pub price: f64,
    pub fees: f64,
    pub currency: String,
    pub thesis: String,
}

/// What was typed, before any of it is trusted.
#[derive(Default)]
pub struct Typed {
    pub market: String,
    pub symbol: String,
    pub date: String,
    pub qty: String,
    pub price: String,
    pub fees: String,
    pub currency: String,
    pub thesis: String,
}

/// A typed ticker as it is stored: WETH becomes ETH. Dollar coins aren't investments, so they're refused.
pub fn stored_symbol(market: Market, raw: &str) -> Option<String> {
    let s = clean_symbol(raw)?;
    if market == Market::Crypto { chart_symbol(&s) } else { Some(s) }
}

pub fn market(word: &str) -> Option<Market> {
    match word {
        "crypto" => Some(Market::Crypto),
        "stock" => Some(Market::Stock),
        _ => None,
    }
}

pub fn parse_buy(t: &Typed, today: &str) -> Result<NewBuy, &'static str> {
    // Unlike an account's balance, nothing typed means nothing was said.
    let amount = |s: &str| number(&without(s, &['$', ',', '_'])).filter(|_| !s.trim().is_empty());
    let market = market(&t.market).ok_or("Pick crypto or stock.")?;
    let symbol = stored_symbol(market, &t.symbol).ok_or("Enter a valid ticker, like BTC or VOO.")?;
    let real = t.date.len() == 10 && t.date.parse::<jiff::civil::Date>().is_ok_and(|d| d.to_string() == t.date);
    if !real {
        return Err("Enter a valid date.");
    }
    if t.date.as_str() > today || t.date.as_str() < "2009-01-01" {
        return Err("The date can't be in the future.");
    }
    let qty = amount(&t.qty).filter(|q| *q > 0.0 && *q < 1e12).ok_or("Enter how much you bought.")?;
    let price = amount(&t.price).filter(|p| *p > 0.0 && *p < 1e9).ok_or("Enter the price you paid per unit.")?;
    let fees = if t.fees.trim().is_empty() { Some(0.0) } else { amount(&t.fees) };
    let fees = fees.filter(|f| (0.0..1e9).contains(f)).ok_or("Enter valid fees, or leave them empty.")?;
    if !CURRENCIES.contains(&t.currency.as_str()) {
        return Err("Unsupported currency.");
    }
    let (date, currency) = (t.date.clone(), t.currency.clone());
    Ok(NewBuy { market, symbol, date, qty, price, fees, currency, thesis: cut(t.thesis.trim(), 1_000).to_owned() })
}

/// US dollars for one unit of a currency on a past day. Weekends use the last business day.
async fn rate_on(app: &App, currency: &str, date: &str) -> Option<f64> {
    if currency == "USD" {
        return Some(1.0);
    }
    let url = format!("https://api.frankfurter.dev/v1/{date}?base={currency}&symbols=USD");
    let reply: Value = app.net.json(&url, &[], Duration::from_secs(86_400)).await.ok()?;
    reply["rates"]["USD"].as_f64().filter(|r| *r > 0.0)
}

const MAX_BUYS: usize = 1_000;

/// Adds a buy, or replaces the one with `id`. Some(reason) when it wasn't saved.
pub async fn put_buy(app: &App, buy: &NewBuy, id: Option<&str>) -> Result<Option<String>, Problem> {
    let mut all = list(&app.store, "journal").await?;
    let old = id.and_then(|id| all.iter().position(|b| b["id"] == id));
    if id.is_some() && old.is_none() {
        return Ok(Some("That buy no longer exists.".into()));
    }
    if id.is_none() && all.len() >= MAX_BUYS {
        return Ok(Some("The journal is full.".into()));
    }
    let Some(rate) = rate_on(app, &buy.currency, &buy.date).await else {
        let why = format!("No {} exchange rate for that day. Enter the price in USD instead.", buy.currency);
        return Ok(Some(why));
    };
    let old = old.map(|i| all.remove(i));
    let mut entry = serde_json::to_value(buy)?;
    entry["usdRate"] = json!(rate);
    entry["id"] = match &old {
        Some(b) => b["id"].clone(),
        None => briefs::id()?.into(),
    };
    entry["createdAt"] = old.map_or_else(|| now_ms().into(), |b| b["createdAt"].clone());
    all.push(entry);
    save_journal(app, all).await?;
    Ok(None)
}

async fn save_journal(app: &App, mut all: Vec<Value>) -> Result<(), StoreError> {
    // The latest first. Buys on the same day go by when they were written down.
    all.sort_by(|a, b| {
        let day = |x: &Value| x["date"].as_str().unwrap_or_default().to_owned();
        let at = |x: &Value| x["createdAt"].as_f64().unwrap_or(0.0);
        day(b).cmp(&day(a)).then(at(b).total_cmp(&at(a)))
    });
    app.store.write("journal", &all).await
}

/// Writes a filled order in the journal. Doing it twice changes nothing.
pub async fn log_fill(app: &App, o: &crate::order::Record) -> Result<(), Problem> {
    let mut all = list(&app.store, "journal").await?;
    if all.iter().any(|b| b["id"] == o.id.as_str()) {
        return Ok(());
    }
    all.push(json!({
        "id": o.id, "date": crate::schedule::melbourne_date(o.placed_at), "market": "stock", "symbol": o.symbol, "qty": o.filled_shares,
        "price": o.price(), "fees": 0, "currency": "USD", "usdRate": 1, "thesis": o.reason, "createdAt": now_ms(),
    }));
    Ok(save_journal(app, all).await?)
}

async fn save_buy(app: &App, f: &Form<'_>) -> Result<String, Refused> {
    let typed = Typed {
        market: f.text("market", 40),
        symbol: f.text("symbol", 40),
        date: f.text("date", 40),
        qty: f.text("qty", 40),
        price: f.text("price", 40),
        fees: f.text("fees", 40),
        currency: f.text("currency", 40),
        thesis: f.text("thesis", 1_000),
    };
    let buy = parse_buy(&typed, &melbourne_date(now_ms())).or_else(refuse)?;
    let id = Some(f.text("id", 64)).filter(|id| !id.is_empty());
    match put_buy(app, &buy, id.as_deref()).await.map_err(Refused::Fault)? {
        Some(why) => refuse(why),
        None if id.is_some() => Ok("Saved.".into()),
        None => Ok(format!("Logged {}.", buy.symbol)),
    }
}

// --- The watchlist ---

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Watched {
    pub market: Market,
    pub symbol: String,
    pub added_at: f64,
}

pub async fn watchlist(store: &Store) -> Result<Vec<Watched>, StoreError> {
    Ok(store.read("watchlist").await?.unwrap_or_default())
}

/// Adds to the list and gives the ticker as it was stored.
pub fn add_watch(list: &mut Vec<Watched>, market: Market, raw: &str) -> Result<String, String> {
    let Some(symbol) = stored_symbol(market, raw) else {
        return Err("Enter a valid ticker, like SOL or NVDA.".into());
    };
    if list.iter().any(|w| w.market == market && w.symbol == symbol) {
        return Err(format!("{symbol} is already on your watchlist."));
    }
    let same = list.iter().filter(|w| w.market == market).count();
    match market {
        Market::Stock if same >= 8 => return Err("You can watch up to 8 stocks on the free data plan.".into()),
        Market::Crypto if same >= 12 => return Err("You can watch up to 12 coins.".into()),
        _ => {}
    }
    list.push(Watched { market, symbol: symbol.clone(), added_at: now_ms() as f64 });
    Ok(symbol)
}

async fn watch(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let Some(market) = market(&f.text("market", 20)) else { return refuse("Pick crypto or stock.") };
    let mut list = watchlist(store).await?;
    let symbol = add_watch(&mut list, market, &f.text("symbol", 20)).or_else(refuse)?;
    store.write("watchlist", &list).await?;
    Ok(format!("Watching {symbol}."))
}

async fn unwatch(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let (market, symbol) = (market(&f.text("market", 20)), f.text("symbol", 20));
    let mut list = watchlist(store).await?;
    list.retain(|w| !(Some(w.market) == market && w.symbol == symbol));
    store.write("watchlist", &list).await?;
    Ok("Removed from your watchlist.".into())
}

// --- Alerts ---

const MAX_LEVELS: usize = 20;
/// The free stock source allows 8 requests a minute.
const MAX_STOCK_LEVELS: usize = 5;

async fn alert_settings(store: &Store) -> Result<Settings, StoreError> {
    Ok(alerts::clean(&store.read::<Value>("alerts").await?.unwrap_or_default()))
}

async fn save_alerts(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let before = alert_settings(store).await?;
    let mut new = json!({ "levels": before.levels });
    for k in ["buyZone", "bigDip", "loan", "depeg", "housekeeping", "botLoss", "botLiquidation"] {
        new[k] = f.on(k).into();
    }
    for k in ["majorsDipPct", "othersDipPct", "loanLtvPct", "depegBelow", "botLossPct", "botLiquidationPct"] {
        new[k] = f.text(k, 30).into();
    }
    store.write("alerts", &alerts::clean(&new)).await?;
    Ok("Alerts saved.".into())
}

async fn add_level(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let price = number(&f.text("price", 30)).filter(|p| *p > 0.0);
    let direction = Some(f.text("direction", 30)).filter(|d| d == "below" || d == "above");
    let (Some(symbol), Some(price), Some(market), Some(direction)) =
        (clean_symbol(&f.text("symbol", 30)), price, market(&f.text("market", 30)), direction)
    else {
        return refuse("Enter a ticker and a price above 0.");
    };
    let mut s = alert_settings(store).await?;
    let done = |l: &Value| l["firedAt"].as_f64().is_some_and(|t| t != 0.0);
    let (fired, active): (Vec<Value>, Vec<Value>) = s.levels.into_iter().partition(done);
    if active.len() >= MAX_LEVELS {
        return refuse(format!("You can have up to {MAX_LEVELS} price alerts."));
    }
    if market == Market::Stock && active.iter().filter(|l| l["market"] == "stock").count() >= MAX_STOCK_LEVELS {
        return refuse(format!("The free stock data plan allows up to {MAX_STOCK_LEVELS} stock price alerts."));
    }
    let new = json!({
        "id": briefs::id()?, "symbol": symbol, "market": market, "direction": direction, "price": price,
    });
    // The newest first. Ones already sent drop off the end once the list is full.
    s.levels = std::iter::once(new).chain(active).chain(fired).take(MAX_LEVELS).collect();
    store.write("alerts", &s).await?;
    Ok(format!("Added {symbol}."))
}

async fn remove_level(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let id = f.text("id", 64);
    let mut s = alert_settings(store).await?;
    s.levels.retain(|l| l["id"] != id.as_str());
    store.write("alerts", &s).await?;
    Ok("Removed.".into())
}

async fn test_message(app: &App) -> Result<String, Refused> {
    let Some(telegram) = app.telegram() else { return refuse("Telegram isn't set up yet.") };
    let link = Link { text: "Open alerts", path: "/desk?page=alerts" };
    match telegram.send("✅ Your portfolio can reach you here.", false, Some(link)).await {
        Ok(()) => Ok("Sent. Check Telegram.".into()),
        Err(e) => {
            eprintln!("[alerts] {e}");
            refuse("Telegram refused the message. Open your bot, press Start, then try again.")
        }
    }
}

// --- Target allocation ---

/// Saved as an object that keeps the order it was typed in.
struct InOrder<'a>(&'a Targets);

impl Serialize for InOrder<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_map(self.0.iter().map(|(k, v)| (k, v)))
    }
}

pub fn check_targets(keys: &[String], pcts: &[String]) -> Result<Targets, String> {
    if keys.len() > 40 || keys.len() != pcts.len() {
        return Err("Invalid form.".into());
    }
    let mut typed: Vec<(String, &str)> = Vec::new();
    for (key, pct) in keys.iter().zip(pcts) {
        let (key, pct) = (cut(key, 20).trim(), cut(pct, 10));
        if key.is_empty() && pct.trim().is_empty() {
            continue;
        }
        let key = if key.is_empty() { "(blank)" } else { key };
        match typed.iter_mut().find(|(k, _)| k == key) {
            Some(same) => same.1 = pct, // the same name twice: the last one counts
            None => typed.push((key.to_owned(), pct)),
        }
    }
    let mut out = Targets::new();
    for (typed, pct) in typed {
        let Some(key) = clean_symbol(&typed) else { return Err(format!("“{typed}” isn't a valid ticker.")) };
        let Some(pct) = number(pct).filter(|p| (0.0..=100.0).contains(p)) else {
            return Err(format!("{key}: enter a % between 0 and 100."));
        };
        if pct > 0.0 {
            match out.iter_mut().find(|(k, _)| *k == key) {
                Some((_, have)) => *have += hundredths(pct),
                None => out.push((key, hundredths(pct))),
            }
        }
    }
    if out.len() > 30 {
        return Err("At most 30 targets.".into());
    }
    let sum: f64 = out.iter().map(|(_, p)| p).sum();
    if !out.is_empty() && (sum - 100.0).abs() > 0.5 {
        return Err(format!("Targets add up to {}% — they need to total 100%.", fixed(sum, 1)));
    }
    Ok(out)
}

async fn save_targets(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let targets = check_targets(&f.all("key"), &f.all("pct")).or_else(refuse)?;
    store.write("targets", &InOrder(&targets)).await?;
    Ok(if targets.is_empty() { "Targets cleared." } else { "Targets saved." }.into())
}

// --- Claude ---

async fn write_brief(app: &App, f: &Form<'_>) -> Result<String, Refused> {
    let name = f.text("kind", 20);
    let Some(kind) = briefs::kind(&name) else { return refuse("Pick a brief type.") };
    let _one_at_a_time = app.writing.lock().await;
    let newest = list(&app.store, "briefs").await?.into_iter().next();
    let written = newest.and_then(|b| b["createdAt"].as_str()?.parse::<jiff::Timestamp>().ok());
    if written.is_some_and(|t| now_ms() - t.as_millisecond() < 60_000) {
        return refuse("A brief was just created. Wait a minute before the next one.");
    }
    let b = briefs::generate(app, &name, kind, false).await.map_err(Refused::Fault)?;
    Ok(if b["mode"] == "ai" {
        format!("{} brief ready (${}).", kind.label, fixed(b["costUsd"].as_f64().unwrap_or(0.0), 2))
    } else {
        format!("Saved a numbers-only brief: {}.", b["note"].as_str().unwrap_or_default())
    })
}

/// Tickers from a pasted list, however they are split up.
fn tickers(typed: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in typed.to_uppercase().split(|c: char| c.is_whitespace() || c == ',') {
        let s = word.replacen('/', ".", 1);
        let ok = (1..=20).contains(&s.len())
            && s.starts_with(|c: char| c.is_ascii_uppercase() || c.is_ascii_digit())
            && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'.' || b == b'-');
        if ok && !out.contains(&s) {
            out.push(s);
        }
    }
    out.truncate(100);
    out
}

/// The order the owner wants their stocks listed in.
async fn arrange(store: &Store, f: &Form<'_>) -> Result<String, Refused> {
    let etfs = tickers(&f.text("etfs", 5_000));
    let mut companies = tickers(&f.text("companies", 5_000));
    companies.retain(|s| !etfs.contains(s));
    store.write("stock-order", &json!({ "companies": companies, "etfs": etfs })).await?;
    Ok("Saved.".into())
}

/// A question with the earlier ones, from the Ask box.
async fn question(app: &App, body: &Value) -> Value {
    let turns: Vec<Turn> =
        body["turns"].as_array().into_iter().flatten().filter_map(|t| Turn::deserialize(t).ok()).collect();
    if turns.len() > 100 {
        return json!({ "ok": false, "message": "Invalid question." });
    }
    match chat::ask(app, &turns, 0, true).await {
        Ok(a) => json!({ "ok": true, "text": a.text, "sources": a.sources, "list": a.list }),
        Err(e) => {
            if e.is::<Unavailable>() {
                return json!({ "ok": false, "message": format!("{e}.") });
            }
            eprintln!("[ask] {e}");
            json!({ "ok": false, "message": "Something went wrong. Try again." })
        }
    }
}

/// Makes one change and says how it went. None if there is no change with this name.
pub async fn act(app: &App, name: &str, body: &Value) -> Result<Option<Value>, Problem> {
    let (f, store) = (Form(body), &app.store);
    let gone = |there: bool, why: &str| if there { Ok("Deleted.".to_owned()) } else { refuse(why) };
    let result = match name {
        "watch" => watch(store, &f).await,
        "unwatch" => unwatch(store, &f).await,
        "journal" => save_buy(app, &f).await,
        "journal-delete" => gone(remove(store, "journal", &f.text("id", 64)).await?, "That buy no longer exists."),
        "cash-add" => add_account(store, &f).await,
        "cash-save" => save_account(store, &f).await,
        "cash-delete" => gone(remove(store, "cash", &f.text("id", 64)).await?, "Account not found."),
        "alerts" => save_alerts(store, &f).await,
        "alert-add" => add_level(store, &f).await,
        "alert-remove" => remove_level(store, &f).await,
        "alert-test" => test_message(app).await,
        "targets" => save_targets(store, &f).await,
        "arrange" => arrange(store, &f).await,
        "brief" => write_brief(app, &f).await,
        "ask" => return Ok(Some(question(app, body).await)),
        "chat-send" => {
            let now = jiff::Timestamp::now().as_millisecond();
            let (id, said) = (f.text("id", 64), body["question"].as_str().unwrap_or_default().to_owned());
            return Ok(Some(chats::send(app, &id, &said, now).await.unwrap_or_else(|e| {
                if e.is::<Unavailable>() {
                    return json!({ "ok": false, "message": format!("{e}.") });
                }
                eprintln!("[chat] {e}");
                json!({ "ok": false, "message": "Something went wrong. Try again." })
            })));
        }
        "chat-delete" => {
            let now = jiff::Timestamp::now().as_millisecond();
            return chats::delete(app, &f.text("id", 64), now).await.map(Some);
        }
        _ => return Ok(None),
    };
    match result {
        Ok(message) => Ok(Some(json!({ "ok": true, "message": message }))),
        Err(Refused::Owner(message)) => Ok(Some(json!({ "ok": false, "message": message }))),
        Err(Refused::Fault(e)) => Err(e),
    }
}
