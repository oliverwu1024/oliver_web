//! What an order is: reading the form, sizing it, and reading Schwab's replies.
//! Nothing here talks to anyone. Buy only: there is no way to express a sale.

use crate::context::{Num, cut};
use crate::text::{count, fixed, money};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Type {
    Market,
    Limit,
    Stop,
    StopLimit,
}

impl Type {
    fn parse(word: &str) -> Option<Self> {
        [("MARKET", Self::Market), ("LIMIT", Self::Limit), ("STOP", Self::Stop), ("STOP_LIMIT", Self::StopLimit)]
            .into_iter()
            .find_map(|(w, t)| (w == word).then_some(t))
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Market => "Market",
            Self::Limit => "Limit",
            Self::Stop => "Stop",
            Self::StopLimit => "Stop limit",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Usd,
    Shares,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Duration {
    #[serde(rename = "DAY")]
    Day,
    /// Until it is cancelled.
    #[serde(rename = "GTC")]
    UntilCancelled,
}

/// What the owner asked for, before any live price is involved.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub symbol: String,
    pub r#type: Type,
    /// Dollars, turned into shares at the live or limit price, or shares.
    pub by: By,
    pub size: f64,
    pub limit_usd: Option<f64>,
    pub stop_usd: Option<f64>,
    /// Market orders never last longer than the day.
    pub duration: Duration,
    /// When to send it, in unix milliseconds. None is now.
    pub run_at: Option<i64>,
    /// Only for a market order that is sent later: skip it above this. None buys at any price.
    pub max_price_usd: Option<f64>,
    pub reason: String,
}

/// The form as it was typed. Anything else that was sent is ignored.
#[derive(Clone, Debug, Default)]
pub struct Form {
    pub symbol: String,
    pub r#type: String,
    pub by: String,
    pub size: String,
    pub limit: String,
    pub stop: String,
    pub duration: String,
    pub max_price: String,
    pub reason: String,
    pub when: String,
    pub run_at: String,
}

impl Form {
    /// Text and numbers only, and no longer than makes sense.
    pub fn read(body: &Value) -> Self {
        let get = |name: &str| match &body[name] {
            Value::String(s) => cut(s, 1000).to_owned(),
            Value::Number(n) => n.as_f64().map(count).unwrap_or_default(),
            _ => String::new(),
        };
        Self {
            symbol: get("symbol"),
            r#type: get("type"),
            by: get("by"),
            size: get("size"),
            limit: get("limit"),
            stop: get("stop"),
            duration: get("duration"),
            max_price: get("maxPrice"),
            reason: get("reason"),
            when: get("when"),
            run_at: get("runAt"),
        }
    }
}

/// A plain positive decimal with up to this many places. "5e3" and "-1" aren't.
fn decimal(typed: &str, places: usize) -> Option<f64> {
    let t = typed.trim();
    let t = t.strip_prefix('$').unwrap_or(t).replace(',', "");
    let (whole, part) = t.split_once('.').map_or((t.as_str(), None), |(w, p)| (w, Some(p)));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let ok = digits(whole) && part.is_none_or(|p| digits(p) && p.len() <= places);
    t.parse::<f64>().ok().filter(|v| ok && v.is_finite() && *v > 0.0)
}

pub fn parse_symbol(typed: &str) -> Option<String> {
    let s = typed.trim().to_uppercase();
    let (ticker, class) = s.split_once('.').map_or((s.as_str(), None), |(t, c)| (t, Some(c)));
    let ok = (1..=6).contains(&ticker.len())
        && ticker.starts_with(|c: char| c.is_ascii_uppercase())
        && ticker.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        && class.is_none_or(|c| c.len() == 1 && c.bytes().all(|b| b.is_ascii_uppercase()));
    ok.then_some(s)
}

pub const NO_TICKER: &str = "Enter a US stock or ETF ticker, like VOO.";

/// The order, or what is wrong with the form.
pub fn parse_draft(f: &Form, run_at: Option<i64>) -> Result<Draft, &'static str> {
    const TOO_FINE: &str = "Prices of $1 or more can only have 2 decimals.";
    let symbol = parse_symbol(&f.symbol).ok_or(NO_TICKER)?;
    let kind = Type::parse(&f.r#type).ok_or("Pick an order type.")?;
    let (by, size) = match f.by.as_str() {
        "usd" => {
            let size = decimal(&f.size, 2).filter(|v| *v >= 1.0);
            (By::Usd, size.ok_or("Enter an amount of at least $1.")?)
        }
        "shares" => (By::Shares, decimal(&f.size, 4).ok_or("Enter how many shares, with up to 4 decimals.")?),
        _ => return Err("Choose dollars or shares."),
    };
    let price = |typed: &str, missing| {
        let v = decimal(typed, 4).ok_or(missing)?;
        if v >= 1.0 && v != (v * 100.0 + 0.5).floor() / 100.0 { Err(TOO_FINE) } else { Ok(v) }
    };
    let limit_usd = match kind {
        Type::Limit | Type::StopLimit => Some(price(&f.limit, "Enter a limit price.")?),
        _ => None,
    };
    let stop_usd = match kind {
        Type::Stop | Type::StopLimit => Some(price(&f.stop, "Enter a stop price.")?),
        _ => None,
    };
    if limit_usd.zip(stop_usd).is_some_and(|(limit, stop)| limit < stop) {
        return Err("The limit should be at or above the stop, or the order may never fill.");
    }
    let capped = run_at.is_some() && kind == Type::Market && !f.max_price.trim().is_empty();
    let max_price_usd = match capped {
        true => Some(decimal(&f.max_price, 4).ok_or("Enter a valid highest price, or leave it empty.")?),
        false => None,
    };
    let lasts = kind != Type::Market && f.duration == "GTC";
    Ok(Draft {
        symbol,
        r#type: kind,
        by,
        size,
        limit_usd,
        stop_usd,
        duration: if lasts { Duration::UntilCancelled } else { Duration::Day },
        run_at,
        max_price_usd,
        reason: cut(f.reason.trim(), 1000).to_owned(),
    })
}

/// Rounded down to 4 decimals, so the cost never goes over the amount.
pub fn shares_for(amount_usd: f64, price_usd: f64) -> f64 {
    (amount_usd / price_usd * 10_000.0 + 1e-6).floor() / 10_000.0
}

/// The least Schwab takes for a fractional order, in dollars at its own price.
pub const SMALLEST_USD: f64 = 1.0;
/// The finest share count Schwab takes.
pub const STEP: f64 = 0.0001;

/// The fewest shares, to 4 decimals, worth at least `SMALLEST_USD` at this price.
fn least_shares(price_usd: f64) -> f64 {
    (SMALLEST_USD / price_usd * 10_000.0 - 1e-6).ceil() / 10_000.0
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    pub shares: f64,
    pub price_usd: f64,
    pub amount_usd: f64,
    /// More shares than the amount rounds down to, so that Schwab's $1 minimum is met.
    pub topped_up: bool,
}

impl Size {
    fn of(shares: f64, price_usd: f64, topped_up: bool) -> Self {
        Self { shares, price_usd, amount_usd: (shares * price_usd * 100.0 + 0.5).floor() / 100.0, topped_up }
    }

    /// One step more, for when Schwab still found it under $1.
    pub fn one_more(self) -> Self {
        Self::of(((self.shares + STEP) * 10_000.0).round() / 10_000.0, self.price_usd, true)
    }
}

/// Limit and stop orders are sized at their own price. Schwab values a market order
/// at the last trade, which can be under the ask, so a dollar order that rounds down
/// to under $1 at the lower of the two buys just enough more to reach it.
pub fn size(d: &Draft, ask_usd: f64, last_usd: Option<f64>) -> Size {
    let price_usd = d.limit_usd.or(d.stop_usd).unwrap_or(ask_usd);
    if d.by == By::Shares {
        return Size::of(d.size, price_usd, false);
    }
    let shares = shares_for(d.size, price_usd);
    let valued_at = match (d.r#type, last_usd) {
        (Type::Market, Some(last)) if last > 0.0 => last.min(ask_usd),
        _ => price_usd,
    };
    if shares * valued_at < SMALLEST_USD - 1e-9 {
        return Size::of(least_shares(valued_at), price_usd, true);
    }
    Size::of(shares, price_usd, false)
}

/// Roughly what a draft costs without a live price: the dollars, or the shares at their
/// own price. A market order for shares has none, so it counts for nothing here.
pub fn planned_usd(d: &Draft) -> f64 {
    match d.by {
        By::Usd => d.size.max(SMALLEST_USD),
        By::Shares => d.limit_usd.or(d.stop_usd).map_or(0.0, |p| d.size * p),
    }
}

/// A scheduled order, as far as its cost goes. Read from the same list `buying.rs` keeps.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Planned {
    pub draft: Draft,
    #[serde(default)]
    pub amount_usd: Option<f64>,
}

impl Planned {
    /// Roughly what it will cost when it is sent.
    pub fn usd(&self) -> f64 {
        self.amount_usd.unwrap_or_else(|| planned_usd(&self.draft))
    }

    /// Whether it is sent on the New York trading day of `t`.
    pub fn on_day(&self, t: i64) -> bool {
        let day = new_york_day(t);
        day.is_some() && self.draft.run_at.and_then(new_york_day) == day
    }
}

/// Schwab's refusal of a fractional order worth under $1.
pub fn under_smallest(messages: &[String]) -> bool {
    messages.iter().any(|m| m.contains("minimum of $1"))
}

// --- What is sent to Schwab ---

/// The only thing that can be instructed.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
enum Instruction {
    #[serde(rename = "BUY")]
    Buy,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Instrument {
    symbol: String,
    #[serde(rename = "assetType")]
    asset_type: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Leg {
    instruction: Instruction,
    quantity: Num,
    instrument: Instrument,
}

/// Made by `buy` and nowhere else, so every order is a single buy of shares.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuyOrder {
    order_type: Type,
    session: &'static str,
    duration: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    price: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stop_price: Option<String>,
    order_strategy_type: &'static str,
    order_leg_collection: [Leg; 1],
}

pub fn buy(d: &Draft, shares: f64) -> BuyOrder {
    let text = |v: f64| fixed(v, if v >= 1.0 { 2 } else { 4 });
    BuyOrder {
        order_type: d.r#type,
        session: "NORMAL",
        duration: if d.duration == Duration::UntilCancelled { "GOOD_TILL_CANCEL" } else { "DAY" },
        price: d.limit_usd.map(text),
        stop_price: d.stop_usd.map(text),
        order_strategy_type: "SINGLE",
        order_leg_collection: [Leg {
            instruction: Instruction::Buy,
            quantity: Num(shares),
            instrument: Instrument { symbol: d.symbol.replacen('.', "/", 1), asset_type: "EQUITY" },
        }],
    }
}

// --- What Schwab says ---

/// The last trade, which is what Schwab values a market order at.
pub fn last_price(body: &Value, symbol: &str) -> Option<f64> {
    body[symbol.replacen('.', "/", 1)]["quote"]["lastPrice"].as_f64().filter(|v| *v > 0.0)
}

/// Roughly what a market buy would pay: the ask, or the last trade while the market is closed.
pub fn ask_price(body: &Value, symbol: &str) -> Option<f64> {
    let quote = &body[symbol.replacen('.', "/", 1)]["quote"];
    ["askPrice", "lastPrice"].iter().filter_map(|k| quote[k].as_f64()).find(|v| *v > 0.0)
}

fn hide(text: &str) -> String {
    #[expect(clippy::unwrap_used, reason = "a fixed pattern, and a test runs it")]
    static LONG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\b(?:\d{8,}|[0-9A-F]{32,})\b").unwrap());
    LONG.replace_all(text, "[hidden]").into_owned()
}

/// A copy that is safe to show, without anything that identifies the account.
pub fn redact(v: &Value) -> Value {
    let private = |k: &str| {
        let k = k.to_lowercase();
        ["account", "hash", "userid", "customer"].iter().any(|w| k.contains(w))
    };
    match v {
        Value::Array(all) => all.iter().map(redact).collect(),
        Value::Object(all) => {
            let one = |(k, x): (&String, &Value)| {
                let plain = !x.is_object() && !x.is_array();
                (k.clone(), if plain && private(k) { "[hidden]".into() } else { redact(x) })
            };
            Value::Object(all.iter().map(one).collect::<Map<_, _>>())
        }
        Value::String(s) => hide(s).into(),
        other => other.clone(),
    }
}

/// Every sentence meant for a person, wherever Schwab put it.
fn sentences(v: &Value, out: &mut Vec<String>) {
    const SAID: [&str; 6] = ["message", "activitymessage", "detail", "title", "error", "error_description"];
    const LISTS: [&str; 5] = ["errors", "rejects", "warns", "alerts", "reviews"];
    match v {
        Value::Array(all) => {
            for x in all {
                match x {
                    Value::String(s) => out.push(s.clone()),
                    other => sentences(other, out),
                }
            }
        }
        Value::Object(all) => {
            for (k, x) in all {
                let k = k.to_lowercase();
                match x {
                    Value::String(s) if SAID.contains(&k.as_str()) => out.push(s.clone()),
                    // A list of plain words somewhere else isn't a message.
                    Value::Array(a) if !LISTS.contains(&k.as_str()) && a.iter().all(Value::is_string) => {}
                    _ => sentences(x, out),
                }
            }
        }
        _ => {}
    }
}

fn has_rejects(v: &Value) -> bool {
    match v {
        Value::Array(all) => all.iter().any(has_rejects),
        Value::Object(all) => all.iter().any(|(k, x)| match x {
            Value::Array(a) if k.eq_ignore_ascii_case("rejects") => !a.is_empty(),
            _ => has_rejects(x),
        }),
        _ => false,
    }
}

#[derive(Debug, PartialEq)]
pub struct Verdict {
    pub accepted: bool,
    pub messages: Vec<String>,
}

/// Accepted only on success with a reply that lists no rejects. Anything
/// unfamiliar counts as refused, so support is never claimed by mistake.
pub fn read_preview(status: u16, body: &Value) -> Verdict {
    let said_something = body.as_object().is_some_and(|b| !b.is_empty());
    let accepted = (200..300).contains(&status) && said_something && !has_rejects(body);
    let mut found = Vec::new();
    sentences(&redact(body), &mut found);
    let mut messages: Vec<String> = Vec::new();
    for m in found.iter().map(|m| m.trim()).filter(|m| !m.is_empty()) {
        if messages.len() < 8 && !messages.iter().any(|x| x == m) {
            messages.push(m.to_owned());
        }
    }
    if messages.is_empty() && !accepted {
        messages.push(format!("Schwab responded {status}"));
    }
    Verdict { accepted, messages }
}

/// Unix milliseconds. Schwab writes offsets both as -05:00 and as +0000.
fn moment(v: &Value) -> Option<i64> {
    v.as_str()?.parse::<jiff::Timestamp>().ok().map(|t| t.as_millisecond())
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Session {
    pub start: i64,
    pub end: i64,
    #[serde(rename = "isOpen")]
    pub is_open: bool,
}

/// Regular trading hours in a market calendar, or None on a holiday or weekend.
pub fn regular_session(body: &Value) -> Option<Session> {
    let markets = body["equity"].as_object()?;
    markets.values().find_map(|m| {
        let hours = m["sessionHours"]["regularMarket"].as_array()?;
        hours.iter().find_map(|w| {
            let (start, end) = (moment(&w["start"])?, moment(&w["end"])?);
            (start < end).then_some(Session { start, end, is_open: m["isOpen"] == true })
        })
    })
}

/// Whether Schwab says the regular session is open right now. Covers holidays and early closes.
pub fn open_now(body: &Value, now: i64) -> bool {
    regular_session(body).is_some_and(|s| s.is_open && s.start <= now && now < s.end)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    /// Saved, and about to be sent.
    Submitting,
    /// Sent, but the answer was lost. It may or may not exist.
    Unknown,
    Working,
    Filled,
    Rejected,
    Canceled,
    NotPlaced,
}

impl Status {
    pub fn words(self) -> &'static str {
        match self {
            Self::Submitting => "submitting",
            Self::Unknown => "unknown",
            Self::Working => "working",
            Self::Filled => "filled",
            Self::Rejected => "rejected",
            Self::Canceled => "canceled",
            Self::NotPlaced => "not placed",
        }
    }
}

/// One order placed from here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    /// Schwab's own id, once it is known.
    pub schwab_id: Option<String>,
    pub symbol: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#type: Option<Type>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<Duration>,
    pub shares: f64,
    pub amount_usd: f64,
    pub est_price_usd: f64,
    pub reason: String,
    pub placed_at: i64,
    pub status: Status,
    pub filled_shares: f64,
    pub fill_price_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl Record {
    pub fn is_open(&self) -> bool {
        matches!(self.status, Status::Submitting | Status::Unknown | Status::Working)
    }

    /// What it filled at, or else what was expected.
    pub fn price(&self) -> f64 {
        self.fill_price_usd.unwrap_or(self.est_price_usd)
    }
}

pub fn new_york_day(t: i64) -> Option<jiff::civil::Date> {
    jiff::Timestamp::from_millisecond(t).ok()?.in_tz("America/New_York").ok().map(|z| z.date())
}

/// Dollars already committed today. An order with an unclear outcome counts as placed.
pub fn spent_today(orders: &[Record], now: i64) -> f64 {
    let today = new_york_day(now);
    let counts = |o: &&Record| new_york_day(o.placed_at) == today && (o.is_open() || o.filled_shares > 0.0);
    orders.iter().filter(counts).map(|o| o.amount_usd).sum()
}

/// Cash already promised to orders that are still waiting.
pub fn reserved(orders: &[Record]) -> f64 {
    let left = |o: &Record| o.amount_usd * (1.0 - (o.filled_shares / o.shares).min(1.0));
    orders.iter().filter(|o| o.is_open()).map(left).sum()
}

/// An order as Schwab has it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub schwab_id: String,
    pub symbol: String,
    pub shares: f64,
    pub entered_at: Option<i64>,
    pub status: Status,
    pub filled_shares: f64,
    pub fill_price_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// None if it isn't a recognisable buy.
pub fn read_order(body: &Value) -> Option<Found> {
    let leg = &body["orderLegCollection"][0];
    if leg["instruction"] != "BUY" {
        return None;
    }
    let symbol = leg["instrument"]["symbol"].as_str()?.replacen('/', ".", 1);
    let shares = leg["quantity"].as_f64()?;
    let schwab_id = match &body["orderId"] {
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        _ => return None,
    };
    let status = match body["status"].as_str() {
        Some("FILLED") => Status::Filled,
        Some("REJECTED") => Status::Rejected,
        Some("CANCELED" | "EXPIRED" | "REPLACED") => Status::Canceled,
        _ => Status::Working,
    };
    let (mut shares_bought, mut cost) = (0.0, 0.0);
    for activity in body["orderActivityCollection"].as_array().into_iter().flatten() {
        for e in activity["executionLegs"].as_array().into_iter().flatten() {
            if let Some((q, p)) = e["quantity"].as_f64().zip(e["price"].as_f64()) {
                shares_bought += q;
                cost += q * p;
            }
        }
    }
    let said = body["statusDescription"].as_str().filter(|s| !s.is_empty());
    Some(Found {
        schwab_id,
        symbol,
        shares,
        entered_at: moment(&body["enteredTime"]),
        status,
        filled_shares: body["filledQuantity"].as_f64().unwrap_or(0.0),
        fill_price_usd: (shares_bought > 0.0).then(|| cost / shares_bought),
        message: said.map(|s| cut(&hide(s), 300).to_owned()),
    })
}

/// In a few words, like "$50.00 of VOO at $600.00 or less".
pub fn describe(d: &Draft) -> String {
    let what = if d.by == By::Usd { format!("{} of", money(d.size)) } else { count(d.size) };
    let most = d.limit_usd.map(|l| format!(" at {} or less", money(l))).unwrap_or_default();
    format!("{what} {}{most}", d.symbol)
}
