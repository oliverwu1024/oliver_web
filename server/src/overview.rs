//! The first page: net worth, what it is made of, and what moved.

use crate::candles::Market;
use crate::holdings::{BOT, Holding, Kind, Point, Portfolio, older_copies};
use crate::insights::Snapshot;
use crate::names::{coin_of, is_etf, is_stablecoin};
use crate::pages::Bank;
use crate::schedule::Event;
use crate::schwab::{Brokerage, Status};
use serde::Serialize;
use serde_json::{Value, json};

pub struct Inputs {
    pub crypto: Portfolio,
    pub bank: Bank,
    pub brokerage: Brokerage,
    pub snapshots: Vec<Snapshot>,
    pub currency: String,
    pub per_usd: f64,
    /// In Melbourne, like 2026-12-16.
    pub today: String,
    pub yesterday: String,
    pub coming: Vec<Event>,
    /// How the owner wants stocks listed.
    pub order: Value,
}

#[derive(Clone, Serialize)]
struct Part {
    symbol: String,
    wallet: String,
    chain: String,
    kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    protocol: Option<String>,
    qty: f64,
    value: f64,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Line {
    Asset,
    Cash,
    Stables,
    Bot,
    Debt,
}

/// One line of the page. Fields that don't apply to it are left out, and
/// `null` means the number isn't known.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    id: String,
    kind: Line,
    name: String,
    value: f64,
    /// How much its price moved it in the last day.
    #[serde(rename = "move")]
    moved: Option<f64>,
    move_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    market: Option<Market>,
    #[serde(skip_serializing_if = "Option::is_none")]
    symbol: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chartable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    etf: Option<bool>,
    /// Unknown when wrapped and staked versions are mixed, since one count would mislead.
    #[serde(skip_serializing_if = "Option::is_none")]
    qty: Option<Option<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    avg_usd: Option<Option<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gain: Option<Option<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gain_pct: Option<Option<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<Vec<Part>>,
}

impl Row {
    /// Amounts are in US dollars until the very end.
    fn new(id: &str, kind: Line, name: &str) -> Self {
        Self {
            id: id.to_owned(),
            kind,
            name: name.to_owned(),
            value: 0.0,
            moved: None,
            move_pct: None,
            market: None,
            symbol: None,
            icon_url: None,
            chartable: None,
            etf: None,
            qty: None,
            avg_usd: None,
            gain: None,
            gain_pct: None,
            parts: None,
        }
    }

    fn include(&mut self, h: &Holding) {
        self.value += h.value;
        if let Some(c) = h.change24h_abs {
            self.moved = Some(self.moved.unwrap_or(0.0) + c);
        }
        self.parts.get_or_insert_default().push(Part {
            symbol: h.symbol.clone(),
            wallet: h.wallet_label.clone(),
            chain: h.chain.clone(),
            kind: h.kind,
            protocol: h.protocol.clone(),
            qty: h.quantity,
            value: h.value,
        });
    }
}

fn pct_of(moved: f64, now: f64) -> Option<f64> {
    let before = now - moved;
    (before != 0.0).then(|| moved / before.abs() * 100.0)
}

/// The line with this id, added at the end if it isn't there yet.
fn line<'a>(rows: &'a mut Vec<Row>, id: &str, kind: Line, name: &str) -> &'a mut Row {
    let i = rows.iter().position(|r| r.id == id).unwrap_or_else(|| {
        rows.push(Row::new(id, kind, name));
        rows.len() - 1
    });
    &mut rows[i]
}

fn crypto_rows(p: &Portfolio) -> Vec<Row> {
    let mut rows = Vec::new();
    for h in &p.holdings {
        if h.unclaimed() {
            continue;
        } else if h.kind == Kind::Loan || h.value < 0.0 {
            line(&mut rows, "debt", Line::Debt, "Loans").include(h);
        } else if h.symbol == BOT {
            line(&mut rows, "bot", Line::Bot, "Trading bot").include(h);
        } else {
            let symbol = coin_of(&h.symbol);
            let kind = if is_stablecoin(&symbol) { Line::Stables } else { Line::Asset };
            let row = line(&mut rows, &format!("crypto:{symbol}"), kind, &symbol);
            row.include(h);
            (row.market, row.chartable) = (Some(Market::Crypto), Some(true));
            // The coin itself names the line. A wrapped version only does if it's all there is.
            if h.symbol.to_uppercase() == symbol || row.name == symbol {
                row.name = if h.name.is_empty() { symbol.clone() } else { h.name.clone() };
                row.icon_url = h.icon_url.clone();
            }
            row.symbol = Some(symbol);
        }
    }
    for r in rows.iter_mut().filter(|r| matches!(r.kind, Line::Asset | Line::Stables)) {
        let parts = r.parts.as_deref().unwrap_or_default();
        let same = parts.windows(2).all(|w| w[0].symbol.to_uppercase() == w[1].symbol.to_uppercase());
        r.qty = Some(same.then(|| parts.iter().map(|p| p.qty).sum()));
    }
    rows
}

fn stock_rows(b: &Brokerage) -> impl Iterator<Item = Row> {
    b.data.iter().flat_map(|a| &a.positions).map(|p| {
        let cost = p.avg_usd.map(|a| a * p.qty);
        let name = if p.name.is_empty() { &p.symbol } else { &p.name };
        Row {
            market: Some(Market::Stock),
            symbol: Some(p.symbol.clone()),
            chartable: Some(p.chartable),
            etf: Some(is_etf(&p.symbol, &p.name, &p.asset_type)),
            value: p.value_usd,
            moved: p.day_change_usd,
            qty: Some(Some(p.qty)),
            avg_usd: Some(p.avg_usd),
            gain: Some(cost.map(|c| p.value_usd - c)),
            gain_pct: Some(cost.filter(|c| *c > 0.0).map(|c| (p.value_usd / c - 1.0) * 100.0)),
            ..Row::new(&format!("stock:{}", p.symbol), Line::Asset, name)
        }
    })
}

/// The one or two names that explain more than half of the day's move, biggest first.
pub fn top_movers(moves: &[(&str, f64)], total: f64) -> Vec<String> {
    let sign = |v: f64| if v == 0.0 { 0.0 } else { v.signum() };
    let mut same: Vec<_> = moves.iter().filter(|(_, m)| sign(*m) == sign(total)).collect();
    same.sort_by(|a, b| b.1.abs().total_cmp(&a.1.abs()));
    let all = same.iter().fold(0.0, |a, (_, m)| a + m.abs());
    if all == 0.0 {
        return Vec::new();
    }
    let enough = (1..=2.min(same.len())).find(|n| same[..*n].iter().map(|(_, m)| m.abs()).sum::<f64>() / all > 0.5);
    same[..enough.unwrap_or(0)].iter().map(|(name, _)| (*name).to_owned()).collect()
}

#[derive(Serialize)]
struct Class {
    key: &'static str,
    label: &'static str,
    value: f64,
    pct: f64,
}

#[derive(Serialize)]
struct Day {
    t: i64,
    date: String,
    total: f64,
    crypto: f64,
    stocks: f64,
    cash: f64,
    partial: bool,
}

/// Change since an earlier day, including money added or spent.
#[derive(Serialize)]
struct Since {
    label: String,
    change: f64,
    pct: Option<f64>,
    partial: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    currency: String,
    updated_at: i64,
    demo: bool,
    net: f64,
    #[serde(rename = "move")]
    moved: f64,
    move_pct: Option<f64>,
    movers: Vec<String>,
    since: Option<Since>,
    classes: Vec<Class>,
    rows: Vec<Row>,
    order: Value,
    history: Vec<Day>,
    cash: Vec<Value>,
    notices: Vec<String>,
    schwab: Status,
    coming: Vec<Event>,
}

/// Everything held, less loans.
fn net(held: &[Holding]) -> f64 {
    held.iter().fold(0.0, |a, h| a + h.value.max(0.0)) + held.iter().fold(0.0, |a, h| a + h.value.min(0.0))
}

/// That day's own rate, so a currency's later moves don't change the past.
fn rate_then(s: &Snapshot, currency: &str, now: f64) -> f64 {
    s.rates.get(currency).filter(|r| **r != 0.0).map_or(now, |r| 1.0 / r)
}

/// What all crypto was worth: wallets, DeFi and the trading bot, less loans.
/// It comes from our own records, because the wallet source's own history leaves
/// DeFi out, so taking money out of DeFi looked like a gain. The last point is now.
pub fn crypto_history(p: &Portfolio, days: &[Snapshot], currency: &str, per_usd: f64) -> Vec<Point> {
    if p.demo {
        return p.history.iter().map(|h| Point { t: h.t, v: h.v * per_usd }).collect();
    }
    let first = p.updated_at - p.range.days() * 86_400_000;
    // Records with a missing source would look like a crash, so they're left out.
    let whole = days.iter().filter(|s| !s.partial && s.t >= first && s.t < p.updated_at);
    let mut line: Vec<Point> =
        whole.map(|s| Point { t: s.t as f64, v: s.crypto * rate_then(s, currency, per_usd) }).collect();
    line.push(Point { t: p.updated_at as f64, v: net(&p.holdings) * per_usd });
    line
}

pub fn build(x: Inputs) -> Overview {
    let k = x.per_usd;
    let account = x.brokerage.data.as_ref();
    let account_cash = account.map_or(0.0, |a| a.cash_usd);
    let cash_usd = x.bank.total_usd + account_cash;
    let drafts: Vec<Row> = stock_rows(&x.brokerage).chain(crypto_rows(&x.crypto)).collect();
    let sum = |want: &dyn Fn(&Row) -> bool| drafts.iter().filter(|r| want(r)).fold(0.0, |a, r| a + r.value);
    let of = |kind: Line| sum(&|r: &Row| r.kind == kind);
    let market = |m: Market| sum(&|r: &Row| r.kind == Line::Asset && r.market == Some(m));

    // Everything gets its own line, however small.
    let shown = |kind: Line| {
        let mut rows: Vec<Row> = drafts.iter().filter(|r| r.kind == kind).cloned().collect();
        rows.sort_by(|a, b| b.value.total_cmp(&a.value));
        rows
    };
    let mut lines = shown(Line::Asset);
    if !x.bank.accounts.is_empty() || account_cash != 0.0 {
        lines.push(Row { value: cash_usd, ..Row::new("cash", Line::Cash, "Cash") });
    }
    for kind in [Line::Stables, Line::Bot, Line::Debt] {
        lines.extend(shown(kind));
    }
    for r in &mut lines {
        r.move_pct = r.moved.and_then(|m| pct_of(m, r.value));
        r.moved = r.moved.map(|m| m * k);
        r.value *= k;
        r.gain = r.gain.map(|g| g.map(|g| g * k));
        if let Some(parts) = &mut r.parts {
            parts.iter_mut().for_each(|p| p.value *= k);
            parts.sort_by(|a, b| b.value.abs().total_cmp(&a.value.abs()));
        }
    }

    let held = &x.crypto.holdings;
    let in_wallets = net(held);
    let stocks_usd = account.map_or(0.0, |a| a.total_usd);
    let net_usd = in_wallets + x.bank.total_usd + stocks_usd;
    let moved_usd = held.iter().fold(0.0, |a, h| a + h.change24h_abs.unwrap_or(0.0))
        + account.iter().flat_map(|a| &a.positions).fold(0.0, |a, p| a + p.day_change_usd.unwrap_or(0.0));

    let stables = of(Line::Stables);
    let split = [
        ("stocks", "Stocks", market(Market::Stock)),
        ("crypto", "Crypto", market(Market::Crypto)),
        ("cash", if stables > 0.0 { "Cash and stablecoins" } else { "Cash" }, cash_usd.max(0.0) + stables),
        ("bot", "Trading bot", of(Line::Bot)),
    ];
    let owned = split.iter().fold(0.0, |a, (_, _, v)| a + v.max(0.0));

    let day = |s: &Snapshot| {
        let k = rate_then(s, &x.currency, k);
        let stocks = s.stocks.unwrap_or(0.0) * k;
        Day {
            t: s.t,
            date: s.date.clone(),
            total: s.total * k,
            crypto: s.crypto * k,
            stocks,
            cash: s.cash * k,
            partial: s.partial,
        }
    };
    let since = x.snapshots.iter().rev().find(|s| s.date < x.today).map(|s| {
        let before = day(s);
        // The day Schwab is first connected isn't a gain, so compare without stocks.
        let change = (net_usd - if s.stocks.is_some() { 0.0 } else { stocks_usd }) * k - before.total;
        Since {
            label: if s.date == x.yesterday { "yesterday".to_owned() } else { s.date.clone() },
            change,
            pct: (before.total != 0.0).then(|| change / before.total.abs() * 100.0),
            partial: s.partial,
        }
    });

    let mut notices = Vec::new();
    if x.crypto.demo {
        notices.push("The crypto numbers are placeholders until your wallets are set up.".to_owned());
    }
    let failed: Vec<&str> = x.crypto.sources.iter().filter(|s| !s.ok).map(|s| s.label.as_str()).collect();
    if !failed.is_empty() {
        notices.push(format!("{} didn't load, so the total is too low for now.", failed.join(", ")));
    }
    notices.extend(older_copies(&x.crypto));
    if let Some(p) = &x.bank.problem {
        notices.push(format!("Some cash is missing from the total: {p}."));
    }
    match x.brokerage.status {
        Status::Expired => notices
            .push("Your Schwab sign-in has run out, so stock values are from the last time it worked.".to_owned()),
        Status::Error => {
            notices.push("Schwab isn't responding, so stock values are from the last time it worked.".to_owned());
        }
        _ => {}
    }

    let mut cash: Vec<Value> = x
        .bank
        .accounts
        .iter()
        .map(|a| {
            let names: Vec<&str> = ["bank", "name"].iter().filter_map(|n| a[n].as_str()).filter(|n| !n.is_empty()).collect();
            let value = a["valueUsd"].as_f64().map(|v| v * k);
            json!({ "id": a["id"], "name": names.join(", "), "currency": a["currency"], "amount": a["amount"], "value": value })
        })
        .collect();
    if account_cash != 0.0 {
        cash.push(json!({ "id": "schwab", "name": "Schwab", "currency": "USD", "amount": account_cash, "value": account_cash * k }));
    }
    let moves: Vec<(&str, f64)> = lines.iter().filter_map(|r| Some((r.name.as_str(), r.moved?))).collect();

    Overview {
        updated_at: x.crypto.updated_at,
        demo: x.crypto.demo,
        net: net_usd * k,
        moved: moved_usd * k,
        move_pct: pct_of(moved_usd, net_usd),
        movers: top_movers(&moves, moved_usd),
        since,
        classes: split
            .into_iter()
            .filter(|(_, _, v)| *v > 0.0)
            .map(|(key, label, v)| Class { key, label, value: v * k, pct: v / owned * 100.0 })
            .collect(),
        history: x.snapshots.iter().map(day).collect(),
        rows: lines,
        order: x.order,
        cash,
        notices,
        schwab: x.brokerage.status,
        coming: x.coming,
        currency: x.currency,
    }
}
