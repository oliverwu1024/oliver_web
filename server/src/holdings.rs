//! What is in the wallets: holdings and their value over time.

use crate::bitcoin;
use crate::hyperliquid;
use crate::net::{Net, NetError};
use crate::solana_defi::Tracker;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures_util::future::try_join_all;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::time::Duration;

/// The bot's exchange account shows up as one holding under this name. It is a balance, not a coin.
pub const BOT: &str = "BOT";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Wallet,
    Deposit,
    Staked,
    Locked,
    Reward,
    Loan,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Holding {
    pub id: String,
    pub symbol: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    pub chain: String,
    /// The name the owner chose, never the address.
    pub wallet_label: String,
    pub kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    pub quantity: f64,
    pub price: Option<f64>,
    /// US dollars, below zero for debt.
    pub value: f64,
    pub change24h_abs: Option<f64>,
    pub change24h_pct: Option<f64>,
}

impl Holding {
    /// Listed so that it can be seen, but not part of any total.
    pub fn unclaimed(&self) -> bool {
        self.kind == Kind::Reward && self.value == 0.0
    }
}

/// A value at a moment, in unix milliseconds.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub t: f64,
    pub v: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Range {
    #[serde(rename = "1d")]
    Day,
    #[serde(rename = "1w")]
    Week,
    #[serde(rename = "1m")]
    Month,
    #[serde(rename = "3m")]
    Quarter,
    #[serde(rename = "1y")]
    Year,
}

impl Range {
    pub fn parse(word: &str) -> Option<Self> {
        serde_json::from_value(Value::String(word.to_owned())).ok()
    }

    pub fn days(self) -> i64 {
        match self {
            Self::Day => 1,
            Self::Week => 7,
            Self::Month => 30,
            Self::Quarter => 90,
            Self::Year => 365,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Source {
    pub label: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Set when the source failed and this is an earlier copy: when that was taken, in unix milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<i64>,
    /// "defi" when only the DeFi positions are from `from`, and the rest is current.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
    /// What is missing even though the source answered, in whole sentences.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Portfolio {
    pub holdings: Vec<Holding>,
    pub history: Vec<Point>,
    pub range: Range,
    pub sources: Vec<Source>,
    pub demo: bool,
    /// Unix milliseconds.
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Wallet {
    pub label: String,
    pub address: String,
}

/// Reads "Label:address,Label 2:address2".
pub fn parse_wallets(raw: &str) -> Vec<Wallet> {
    let entries = raw.split(',').map(str::trim).filter(|e| !e.is_empty());
    entries
        .enumerate()
        .map(|(i, entry)| {
            let (label, address) = entry.rsplit_once(':').unwrap_or(("", entry));
            let label = if label.trim().is_empty() { format!("Wallet {}", i + 1) } else { label.trim().to_owned() };
            Wallet { label, address: address.trim().to_owned() }
        })
        .filter(|w| !w.address.is_empty())
        .collect()
}

/// Where the wallets are and how to ask about them.
#[derive(Default)]
pub struct Settings {
    pub zerion_key: Option<String>,
    pub coingecko_key: Option<String>,
    pub solana_rpc: Option<String>,
    /// Reads Solana's DeFi apps. Without it they are left out.
    pub solana_tracker_key: Option<String>,
    /// Jupiter answers without a key too, only less often.
    pub jupiter_key: Option<String>,
    pub evm: Vec<Wallet>,
    pub solana: Vec<Wallet>,
    pub bitcoin: Vec<Wallet>,
    /// The label of the wallet the trading bot uses.
    pub bot_label: Option<String>,
}

impl Settings {
    /// `get` finds a setting by the name it has on the website.
    pub fn read(get: impl Fn(&str) -> Option<String>) -> Self {
        let wallets = |name| parse_wallets(&get(name).unwrap_or_default());
        Self {
            zerion_key: get("ZERION_API_KEY"),
            coingecko_key: get("COINGECKO_API_KEY"),
            solana_rpc: get("SOLANA_RPC_URL"),
            solana_tracker_key: get("SOLANA_TRACKER_API_KEY"),
            jupiter_key: get("JUPITER_API_KEY"),
            evm: wallets("EVM_WALLETS"),
            solana: wallets("SOLANA_WALLETS"),
            bitcoin: wallets("BTC_XPUB"),
            bot_label: get("HYPERLIQUID_WALLET"),
        }
    }

    pub fn bot(&self) -> Option<&Wallet> {
        let want = self.bot_label.as_deref().unwrap_or("tradebot").to_lowercase();
        let hex =
            |a: &str| a.strip_prefix("0x").is_some_and(|h| h.len() == 40 && h.bytes().all(|b| b.is_ascii_hexdigit()));
        self.evm.iter().find(|w| w.label.to_lowercase() == want).filter(|w| hex(&w.address))
    }
}

/// The day's change in dollars, from a value and the day's change in percent.
fn day_change(value: f64, pct: Option<f64>) -> Option<f64> {
    pct.map(|p| value - value / (1.0 + p / 100.0))
}

// --- Zerion: Ethereum and the networks like it ---

const ZERION: &str = "https://api.zerion.io/v1";
/// The free plan is limited per second, day and month.
const ZERION_FRESH: Duration = Duration::from_secs(900);

async fn zerion(net: &Net, key: &str, url: &str) -> Result<Value, String> {
    let auth = format!("Basic {}", STANDARD.encode(format!("{key}:")));
    let headers = [("authorization", auth.as_str()), ("accept", "application/json")];
    let mut answer = net.json(url, &headers, ZERION_FRESH).await;
    if matches!(answer, Err(NetError::Status(_, 429))) {
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        answer = net.json(url, &headers, ZERION_FRESH).await;
    }
    answer.map_err(|e| match e {
        NetError::Status(_, 429) => "Zerion rate limit reached".to_owned(),
        NetError::Status(_, code) => format!("Zerion responded {code}"),
        other => other.to_string(),
    })
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

/// One page of positions.
pub fn zerion_holdings(label: &str, page: &Value) -> Vec<Holding> {
    let shown = |p: &&Value| p["attributes"]["flags"]["displayable"].as_bool() != Some(false);
    page["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(shown)
        .map(|p| {
            let a = &p["attributes"];
            let token = &a["fungible_info"];
            let kind = serde_json::from_value(a["position_type"].clone()).unwrap_or(Kind::Deposit);
            let sign = if kind == Kind::Loan { -1.0 } else { 1.0 };
            let protocol = text(&a["protocol"]).or_else(|| text(&a["application_metadata"]["name"]));
            Holding {
                id: format!("{label}:{}", p["id"].as_str().unwrap_or_default()),
                symbol: text(&token["symbol"]).unwrap_or("?".into()),
                name: text(&token["name"]).or_else(|| text(&a["name"])).unwrap_or("Unknown".into()),
                icon_url: text(&token["icon"]["url"]),
                chain: text(&p["relationships"]["chain"]["data"]["id"]).unwrap_or("unknown".into()),
                wallet_label: label.to_owned(),
                kind,
                protocol: protocol.filter(|_| kind != Kind::Wallet),
                quantity: a["quantity"]["float"].as_f64().unwrap_or(0.0),
                price: a["price"].as_f64(),
                value: a["value"].as_f64().unwrap_or(0.0) * sign,
                change24h_abs: a["changes"]["absolute_1d"].as_f64().map(|c| c * sign),
                change24h_pct: a["changes"]["percent_1d"].as_f64(),
            }
        })
        .collect()
}

/// `part` is "only_simple" for coins in the wallet, or "only_complex" for what is in DeFi.
async fn evm_positions(net: &Net, key: &str, w: &Wallet, part: &str) -> Result<Vec<Holding>, String> {
    let mut found = Vec::new();
    let mut next = Some(format!(
        "{ZERION}/wallets/{}/positions/?filter[positions]={part}&filter[trash]=only_non_trash&currency=usd&sort=value",
        w.address
    ));
    for _ in 0..10 {
        // Our key goes along with each request, so never follow a link to somewhere else.
        let Some(url) = next.take().filter(|u| u.starts_with(ZERION)) else { break };
        let page = zerion(net, key, &url).await?;
        found.extend(zerion_holdings(&w.label, &page));
        next = text(&page["links"]["next"]);
    }
    Ok(found)
}

async fn evm_wallet(
    net: &Net,
    key: &str,
    w: &Wallet,
    recent: Option<Vec<Holding>>,
    defi: Option<&Copy>,
    range: Option<Range>,
) -> Result<Found, String> {
    // The address becomes part of the path, so only let through what an address looks like.
    if !w.address.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') {
        return Err("That isn't a wallet address".to_owned());
    }
    let mut found = Found::default();
    let known = recent.is_some();
    found.reused = known;
    found.holdings = recent.unwrap_or_default();
    if !known {
        found.holdings = evm_positions(net, key, w, "only_simple").await?;
        // DeFi counts against a small monthly allowance, so what the website read a few hours ago will do.
        found.holdings.extend(match defi {
            Some(copy) => copy.holdings.clone(),
            None => evm_positions(net, key, w, "only_complex").await?,
        });
        found.defi_from = defi.map(|c| c.at);
    }
    if let Some(range) = range {
        let period = match range {
            Range::Day => "day",
            Range::Week => "week",
            Range::Month => "month",
            Range::Quarter => "3months",
            Range::Year => "year",
        };
        let url = format!("{ZERION}/wallets/{}/charts/{period}?currency=usd", w.address);
        if let Ok(chart) = zerion(net, key, &url).await {
            found.history = pairs(&chart["data"]["attributes"]["points"], 1_000.0, 1.0);
        }
    }
    Ok(found)
}

/// Reads [[time, value], …].
fn pairs(list: &Value, time_by: f64, value_by: f64) -> Vec<Point> {
    let pair = |p: &Value| Some(Point { t: p[0].as_f64()? * time_by, v: p[1].as_f64()? * value_by });
    list.as_array().into_iter().flatten().filter_map(pair).collect()
}

// --- Solana, straight from the chain, with prices from Jupiter ---

const SOL: &str = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAMS: [&str; 2] =
    ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const STAKE_PROGRAM: &str = "Stake11111111111111111111111111111111111111";
const SOLANA_FRESH: Duration = Duration::from_secs(300);
const SOLANA_WAIT: Duration = Duration::from_millis(1_500);
/// Without a key, one question every two seconds is allowed.
const JUPITER_WAIT: Duration = Duration::from_millis(2_500);
/// Each wallet takes four requests, and the free server allows only so many at once.
const SOLANA_WALLETS_AT_ONCE: usize = 2;
/// What an unverified token must have behind it to count, in dollars.
const MIN_LIQUIDITY: f64 = 10_000.0;

/// What the chain said about one wallet.
#[derive(Default)]
pub struct SolanaReplies {
    pub lamports: f64,
    pub staked: f64,
    /// One reply for each token program.
    pub tokens: Vec<Value>,
}

impl SolanaReplies {
    /// Tokens held, in the order they were first seen.
    fn balances(&self) -> Vec<(String, f64)> {
        let mut out: Vec<(String, f64)> = Vec::new();
        for account in self.tokens.iter().filter_map(|t| t["value"].as_array()).flatten() {
            let info = &account["account"]["data"]["parsed"]["info"];
            let amount = info["tokenAmount"]["uiAmount"].as_f64().unwrap_or(0.0);
            let Some(mint) = info["mint"].as_str().filter(|_| amount > 0.0) else { continue };
            match out.iter_mut().find(|(m, _)| m == mint) {
                Some((_, have)) => *have += amount,
                None => out.push((mint.to_owned(), amount)),
            }
        }
        out
    }

    /// `jupiter` is what it knows about each token. Scam tokens are common here
    /// and their prices mean nothing, so only verified or well-traded ones count.
    pub fn holdings(&self, label: &str, jupiter: &[Value]) -> Vec<Holding> {
        let about: HashMap<&str, &Value> = jupiter.iter().filter_map(|t| Some((t["id"].as_str()?, t))).collect();
        let make = |mint: &str, quantity: f64, kind: Kind, protocol: Option<&str>| {
            let token = about.get(mint).copied().unwrap_or(&Value::Null);
            let price = token["usdPrice"].as_f64();
            let value = price.map_or(0.0, |p| quantity * p);
            let pct = token["stats24h"]["priceChange"].as_f64();
            let (symbol, name) = if mint == SOL {
                ("SOL".to_owned(), "Solana".to_owned())
            } else {
                let short = || format!("{}…", mint.chars().take(4).collect::<String>());
                (text(&token["symbol"]).unwrap_or_else(short), text(&token["name"]).unwrap_or("Unknown token".into()))
            };
            Holding {
                id: format!("{label}:{}:{mint}", json!(kind).as_str().unwrap_or_default()),
                symbol,
                name,
                icon_url: text(&token["icon"]),
                chain: "solana".to_owned(),
                wallet_label: label.to_owned(),
                kind,
                protocol: protocol.map(str::to_owned),
                quantity,
                price,
                value,
                change24h_abs: day_change(value, pct),
                change24h_pct: pct,
            }
        };
        let real = |mint: &str| {
            about.get(mint).is_some_and(|t| {
                t["audit"]["isSus"].as_bool() != Some(true)
                    && (t["isVerified"].as_bool() == Some(true)
                        || t["liquidity"].as_f64().unwrap_or(0.0) >= MIN_LIQUIDITY)
            })
        };
        let mut out = Vec::new();
        if self.lamports > 0.0 {
            out.push(make(SOL, self.lamports / 1e9, Kind::Wallet, None));
        }
        if self.staked > 0.0 {
            out.push(make(SOL, self.staked / 1e9, Kind::Staked, Some("Native staking")));
        }
        let tokens = self.balances();
        out.extend(tokens.iter().filter(|(m, _)| real(m)).map(|(m, q)| make(m, *q, Kind::Wallet, None)));
        out
    }
}

async fn solana_ask(net: &Net, rpc: &str, method: &str, params: Value) -> Result<Value, String> {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string();
    let mut reply = net.post(rpc, &body, SOLANA_FRESH).await;
    if matches!(reply, Err(NetError::Status(_, 429))) {
        // The free server counts requests over a few seconds, so a short wait is usually enough.
        tokio::time::sleep(SOLANA_WAIT).await;
        reply = net.post(rpc, &body, SOLANA_FRESH).await;
    }
    let reply: Value = reply.map_err(|e| match e {
        NetError::Status(_, code) => format!("Solana RPC responded {code}"),
        _ => "Solana RPC didn't answer".to_owned(),
    })?;
    match &reply["error"] {
        Value::Null => Ok(reply["result"].clone()),
        e => Err(format!("Solana RPC error: {}", e["message"].as_str().unwrap_or("unknown"))),
    }
}

/// What Jupiter knows about up to 100 tokens.
async fn jupiter_tokens(net: &Net, key: Option<&str>, mints: &[&str]) -> Result<Vec<Value>, String> {
    let url = format!("https://api.jup.ag/tokens/v2/search?query={}", mints.join(","));
    let headers: Vec<(&str, &str)> = key.iter().map(|k| ("x-api-key", *k)).collect();
    let mut found = net.json(&url, &headers, SOLANA_FRESH).await;
    if matches!(found, Err(NetError::Status(_, 429))) {
        tokio::time::sleep(JUPITER_WAIT).await;
        found = net.json(&url, &headers, SOLANA_FRESH).await;
    }
    found.map_err(|e| match e {
        NetError::Status(_, code) => format!("Jupiter responded {code}"),
        other => other.to_string(),
    })
}

/// What is staked straight from the wallet, whichever app was used. None if it couldn't be checked.
async fn staked_lamports(net: &Net, rpc: &str, w: &Wallet) -> Option<f64> {
    // Accounts this wallet may withdraw from. Some servers refuse the question.
    let filter = json!({ "memcmp": { "offset": 44, "bytes": w.address } });
    let options = json!({ "encoding": "base64", "dataSlice": { "offset": 0, "length": 0 }, "filters": [filter] });
    let found = solana_ask(net, rpc, "getProgramAccounts", json!([STAKE_PROGRAM, options])).await;
    let found = found.inspect_err(|e| eprintln!("[staking] {e}")).ok()?;
    Some(found.as_array()?.iter().filter_map(|a| a["account"]["lamports"].as_f64()).sum())
}

async fn solana_wallet(net: &Net, rpc: &str, jupiter_key: Option<&str>, w: &Wallet) -> Result<Found, String> {
    let ask = |method: &'static str, params: Value| solana_ask(net, rpc, method, params);
    let tokens = try_join_all(TOKEN_PROGRAMS.map(|program| {
        ask("getTokenAccountsByOwner", json!([w.address, { "programId": program }, { "encoding": "jsonParsed" }]))
    }));
    let (lamports, staked, tokens) =
        tokio::join!(ask("getBalance", json!([w.address])), staked_lamports(net, rpc, w), tokens);
    let lamports = lamports?["value"].as_f64().ok_or("Solana RPC sent no balance")?;
    let replies = SolanaReplies { lamports, staked: staked.unwrap_or(0.0), tokens: tokens? };

    let balances = replies.balances();
    let mints: Vec<&str> = std::iter::once(SOL).chain(balances.iter().map(|(m, _)| m.as_str())).collect();
    let mut known: Vec<Value> = Vec::new();
    for hundred in mints.chunks(100) {
        known.extend(jupiter_tokens(net, jupiter_key, hundred).await?);
    }
    let mut found = Found { holdings: replies.holdings(&w.label, &known), ..Found::default() };
    if staked.is_none() {
        found.notes.push(format!("Staked SOL in {} couldn't be checked, so any you have is missing.", w.label));
    }
    Ok(found)
}

/// Adds what the wallet has in DeFi apps, and answers with a copy to save if it was just read.
async fn add_solana_defi(
    found: &mut Found,
    tracker: &Tracker<'_>,
    w: &Wallet,
    saved: Option<Copy>,
    keeps: bool,
    now: i64,
) -> Option<Copy> {
    // Tokens in the wallet have ids that end in the token's own address.
    let start = format!("{}:wallet:", w.label);
    let held: Vec<&str> =
        found.holdings.iter().filter_map(|h| h.id.strip_prefix(&start)).filter(|m| *m != SOL).collect();
    let (copy, new) = tracker.read(&w.label, &w.address, &held, saved, keeps, now).await;
    found.holdings.retain(|h| h.id.strip_prefix(&start).is_none_or(|m| !copy.receipts.iter().any(|r| r == m)));
    found.holdings.extend(copy.holdings.iter().cloned());
    if copy.at == 0 {
        found.notes.push(format!("{}'s DeFi positions couldn't be read, so any you have are missing.", w.label));
    } else {
        found.defi_from = Some(copy.at);
    }
    new.then_some(copy)
}

// --- Bitcoin ---

const BITCOIN_ICON: &str = "https://assets.coingecko.com/coins/images/1/small/bitcoin.png";
const PRICE_FRESH: Duration = Duration::from_secs(300);

async fn bitcoin_wallets(net: &Net, s: &Settings, range: Option<Range>) -> Result<Found, String> {
    let key: Vec<(&str, &str)> = s.coingecko_key.iter().map(|k| ("x-cg-demo-api-key", k.as_str())).collect();
    let price_url =
        "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true";
    let named = |e: NetError| match e {
        NetError::Status(_, code) => format!("CoinGecko responded {code}"),
        other => other.to_string(),
    };
    let balances = try_join_all(s.bitcoin.iter().map(|w| bitcoin::balance(net, &w.address)));
    let past = async {
        let Some(range) = range else { return Value::Null };
        let url = format!(
            "https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days={}",
            range.days()
        );
        net.json::<Value>(&url, &key, PRICE_FRESH).await.unwrap_or_default()
    };
    let (balances, price, past) = tokio::join!(balances, net.json::<Value>(price_url, &key, PRICE_FRESH), past);
    let (balances, price) = (balances.map_err(|e| e.to_string())?, price.map_err(named)?);
    let usd = price["bitcoin"]["usd"].as_f64().ok_or("CoinGecko returned no BTC price")?;
    let pct = price["bitcoin"]["usd_24h_change"].as_f64();
    let holdings = s.bitcoin.iter().zip(&balances).map(|(w, quantity)| {
        let value = quantity * usd;
        Holding {
            id: format!("btc:{}", w.label),
            symbol: "BTC".into(),
            name: "Bitcoin".into(),
            icon_url: Some(BITCOIN_ICON.into()),
            chain: "bitcoin".into(),
            wallet_label: w.label.clone(),
            kind: Kind::Wallet,
            protocol: None,
            quantity: *quantity,
            price: Some(usd),
            value,
            change24h_abs: day_change(value, pct),
            change24h_pct: pct,
        }
    });
    // Close enough: today's balance at each day's price.
    Ok(Found {
        holdings: holdings.collect(),
        history: pairs(&past["prices"], 1.0, balances.iter().sum()),
        ..Found::default()
    })
}

// --- The trading bot's account ---

const EXCHANGE: &str = "Hyperliquid";
const EXCHANGE_ICON: &str = "https://coin-images.coingecko.com/asset_platforms/images/243/small/hyperliquid.png";

async fn bot_account(net: &Net, w: &Wallet) -> Result<Found, String> {
    let s = hyperliquid::snapshot(net, w).await?;
    if s.account_usd <= 0.0 {
        return Ok(Found::default());
    }
    let holding = Holding {
        id: "hyperliquid".into(),
        symbol: BOT.into(),
        name: "Trading bot account".into(),
        icon_url: Some(EXCHANGE_ICON.into()),
        chain: "hyperliquid".into(),
        wallet_label: w.label.clone(),
        kind: Kind::Deposit,
        protocol: Some(EXCHANGE.into()),
        quantity: 1.0,
        price: Some(s.account_usd),
        value: s.account_usd,
        change24h_abs: Some(s.performance.day.pnl_usd),
        change24h_pct: s.performance.day.return_pct,
    };
    Ok(Found { holdings: vec![holding], ..Found::default() })
}

// --- All of it together ---

#[derive(Default)]
struct Found {
    holdings: Vec<Holding>,
    history: Vec<Point>,
    /// When the DeFi part was read, if the website read it.
    defi_from: Option<i64>,
    /// Taken from a recent copy, not read just now.
    reused: bool,
    /// What is missing, in whole sentences.
    notes: Vec<String>,
}

/// Adds several lines up on one grid. It starts where every line has begun,
/// and each one counts with its last known value.
pub fn add_up(lines: &[Vec<Point>]) -> Vec<Point> {
    const STEPS: usize = 150;
    let mut lines: Vec<Vec<Point>> = lines.iter().filter(|l| !l.is_empty()).cloned().collect();
    for l in &mut lines {
        l.sort_by(|a, b| a.t.total_cmp(&b.t));
    }
    let start = lines.iter().map(|l| l[0].t).fold(f64::NEG_INFINITY, f64::max);
    let end = lines.iter().map(|l| l[l.len() - 1].t).fold(f64::NEG_INFINITY, f64::max);
    if lines.is_empty() || end <= start {
        return Vec::new();
    }
    let mut at = vec![0; lines.len()];
    (0..STEPS)
        .map(|i| {
            let t = start + (end - start) * i as f64 / (STEPS - 1) as f64;
            let mut v = 0.0;
            for (line, at) in lines.iter().zip(&mut at) {
                while *at + 1 < line.len() && line[*at + 1].t <= t {
                    *at += 1;
                }
                v += line[*at].v;
            }
            Point { t, v }
        })
        .collect()
}

/// Says which wallets show an earlier copy because their source wouldn't answer, and what is missing.
pub fn older_copies(p: &Portfolio) -> Vec<String> {
    let say = |s: &Source| {
        let minutes = ((p.updated_at - s.from?) as f64 / 60_000.0).round().max(1.0);
        let ago = if minutes < 90.0 {
            format!("{minutes} min")
        } else if minutes < 2880.0 {
            format!("{} hr", (minutes / 60.0).round())
        } else {
            format!("{} days", (minutes / 1440.0).round())
        };
        if s.part.is_some() {
            return Some(format!(
                "{}'s DeFi positions are from {ago} ago. Coins in the wallet are up to date.",
                s.label
            ));
        }
        Some(format!("{} isn't answering right now, so it shows what was there {ago} ago.", s.label))
    };
    p.sources.iter().flat_map(|s| say(s).into_iter().chain(s.notes.iter().cloned())).collect()
}

/// A wallet as it was last read.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Copy {
    pub at: i64,
    /// When it was last asked for, even if that was refused. Only kept for DeFi.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tried: Option<i64>,
    pub holdings: Vec<Holding>,
    /// Solana tokens in the wallet that stand for one of these positions, so they aren't counted again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub receipts: Vec<String>,
    /// Solana tokens known to be only tokens.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub plain: Vec<String>,
}

/// What the website saved, by wallet, like "evm:Main".
#[derive(Default)]
pub struct Saved {
    pub copies: HashMap<String, Copy>,
    /// DeFi positions, read less often, by the wallet's name. Solana's start with "solana:".
    pub defi: HashMap<String, Copy>,
    /// The last complete portfolio, from before copies were kept.
    pub whole: Option<Portfolio>,
}

impl Saved {
    /// The newest copy of one wallet, if it is younger than `max_age_ms`.
    fn copy(&self, id: &str, now: i64, max_age_ms: i64) -> Option<Copy> {
        let (kind, label) = id.split_once(':')?;
        let mine = |h: &&Holding| {
            let chain = if ["solana", "bitcoin"].contains(&h.chain.as_str()) { h.chain.as_str() } else { "evm" };
            h.symbol != BOT && kind == chain && label.split(", ").any(|l| l == h.wallet_label)
        };
        let whole = self
            .whole
            .as_ref()
            .filter(|p| !p.demo && p.sources.iter().all(|s| s.from.is_none() && s.notes.is_empty()))
            .map(|p| Copy {
                at: p.updated_at,
                holdings: p.holdings.iter().filter(mine).cloned().collect(),
                ..Copy::default()
            });
        let copies = [self.copies.get(id).cloned(), whole.filter(|c| !c.holdings.is_empty())];
        copies.into_iter().flatten().max_by_key(|c| c.at).filter(|c| now - c.at < max_age_ms)
    }
}

/// What was just read, to be saved.
#[derive(Default)]
pub struct Fresh {
    pub wallets: HashMap<String, Copy>,
    pub defi: HashMap<String, Copy>,
}

/// Coins are read often, DeFi a few times a day: see lib/portfolio/defi.ts.
fn defi_due(copy: &Copy, now: i64) -> bool {
    let tried = copy.tried.unwrap_or(0);
    (now - copy.at >= DEFI_EVERY_MS || tried == 0) && now - tried >= HOUR_MS
}

const HOUR_MS: i64 = 3_600_000;
/// The website reads DeFi at least this often. Older than this, its source must have refused.
const DEFI_EVERY_MS: i64 = 6 * HOUR_MS;
const DEFI_GOOD_FOR_MS: i64 = 35 * 24 * HOUR_MS;
/// Older than this, a wallet counts as missing.
const GOOD_FOR_MS: i64 = 7 * 24 * HOUR_MS;

/// Everything in every wallet. `range` also asks for its value over time.
/// A wallet that can't be read is named in `sources`, and the rest still count.
/// `keeps` says that what is returned as fresh will be saved. Without that, DeFi is only
/// asked for when there is no copy at all, so a limited allowance isn't spent for nothing.
pub async fn portfolio(
    net: &Net,
    s: &Settings,
    saved: &Saved,
    range: Range,
    with_history: bool,
    keeps: bool,
) -> (Portfolio, Fresh) {
    let now = jiff::Timestamp::now().as_millisecond();
    let history = with_history.then_some(range);
    let zerion_key = s.zerion_key.as_deref().filter(|_| !s.evm.is_empty());
    if zerion_key.is_none() && s.solana.is_empty() && s.bitcoin.is_empty() {
        return (demo(range, now), Fresh::default());
    }

    // Zerion is asked about one wallet at a time, because of its limits.
    let evm = async {
        let mut out = Vec::new();
        let mut fresh = Fresh::default();
        for w in zerion_key.iter().flat_map(|_| &s.evm) {
            // The website shares this source's daily limit, so its copy from the last hour will do.
            let recent = saved.copy(&format!("evm:{}", w.label), now, HOUR_MS).map(|c| c.holdings);
            let mut defi = saved.defi.get(&w.label).filter(|c| now - c.at < DEFI_GOOD_FOR_MS).cloned();
            if recent.is_none() && keeps {
                // From before DeFi was kept apart.
                defi = defi.or_else(|| {
                    let mut old = saved.copy(&format!("evm:{}", w.label), now, GOOD_FOR_MS)?;
                    old.holdings.retain(|h| h.kind != Kind::Wallet);
                    Some(old)
                });
                if defi.as_ref().is_none_or(|c| defi_due(c, now)) {
                    let asked = evm_positions(net, zerion_key.unwrap_or_default(), w, "only_complex").await;
                    defi = match asked {
                        Ok(holdings) => Some(Copy { at: now, tried: Some(now), holdings, ..Copy::default() }),
                        Err(e) => {
                            eprintln!("[wallets-defi] {e}");
                            defi.map(|c| Copy { tried: Some(now), ..c })
                        }
                    };
                    fresh.defi.extend(defi.clone().map(|c| (w.label.clone(), c)));
                }
            }
            out.push((
                "evm",
                w.label.clone(),
                evm_wallet(net, zerion_key.unwrap_or_default(), w, recent, defi.as_ref(), history).await,
            ));
        }
        (out, fresh)
    };
    let rpc = s.solana_rpc.as_deref().unwrap_or("https://api.mainnet-beta.solana.com");
    let tracker = s.solana_tracker_key.as_deref().map(|key| Tracker::new(net, key));
    let read_solana = async |w: &Wallet| {
        let mut found = match solana_wallet(net, rpc, s.jupiter_key.as_deref(), w).await {
            Ok(found) => found,
            Err(e) => return (Err(e), None),
        };
        let Some(tracker) = &tracker else { return (Ok(found), None) };
        // A copy from time zero only says when we last tried.
        let before = saved.defi.get(&format!("solana:{}", w.label));
        let before = before.filter(|c| c.at == 0 || now - c.at < GOOD_FOR_MS).cloned();
        let copy = add_solana_defi(&mut found, tracker, w, before, keeps, now).await;
        (Ok(found), copy)
    };
    let each: Vec<_> = s.solana.iter().map(read_solana).collect();
    let solana = stream::iter(each).buffered(SOLANA_WALLETS_AT_ONCE).collect::<Vec<_>>();
    let bitcoin = async {
        let labels: Vec<&str> = s.bitcoin.iter().map(|w| w.label.as_str()).collect();
        if labels.is_empty() {
            None
        } else {
            Some(("bitcoin", labels.join(", "), bitcoin_wallets(net, s, history).await))
        }
    };
    let bot = async {
        match s.bot() {
            Some(w) => Some(("bot", EXCHANGE.to_owned(), bot_account(net, w).await)),
            None => None,
        }
    };
    let ((evm, mut fresh), solana, bitcoin, bot) = tokio::join!(evm, solana, bitcoin, bot);
    let solana: Vec<_> = s
        .solana
        .iter()
        .zip(solana)
        .map(|(w, (found, copy))| {
            fresh.defi.extend(copy.map(|c| (format!("solana:{}", w.label), c)));
            ("solana", w.label.clone(), found)
        })
        .collect();

    let mut holdings = Vec::new();
    let mut lines = Vec::new();
    let mut sources = Vec::new();
    for (kind, label, found) in evm.into_iter().chain(solana).chain(bitcoin).chain(bot) {
        let mut from = None;
        let mut part = None;
        let mut missing = false;
        let mut notes = Vec::new();
        let message = match found {
            Ok(f) => {
                let current = !f.reused && f.notes.is_empty() && f.defi_from.is_none_or(|at| now - at < DEFI_EVERY_MS);
                if current && kind != "bot" {
                    let copy = Copy { at: now, holdings: f.holdings.clone(), ..Copy::default() };
                    fresh.wallets.insert(format!("{kind}:{label}"), copy);
                }
                holdings.extend(f.holdings);
                lines.push(f.history);
                notes = f.notes;
                if let Some(at) = f.defi_from.filter(|at| now - at >= DEFI_EVERY_MS) {
                    from = Some(at);
                    part = Some("defi".to_owned());
                }
                None
            }
            Err(e) => {
                eprintln!("[portfolio] a wallet failed: {e}");
                match saved.copy(&format!("{kind}:{label}"), now, GOOD_FOR_MS) {
                    Some(copy) => {
                        holdings.extend(copy.holdings);
                        from = Some(copy.at);
                    }
                    None => missing = true,
                }
                Some(e)
            }
        };
        sources.push(Source { label, ok: !missing, message, from, part, notes });
    }
    let found = Portfolio {
        holdings: tidy(holdings, s.bot().map(|w| w.label.as_str())),
        history: add_up(&lines),
        range,
        sources,
        demo: false,
        updated_at: now,
    };
    (found, fresh)
}

/// Largest first, with plain ids in place of the sources' own, which can contain addresses.
pub fn tidy(mut holdings: Vec<Holding>, bot_label: Option<&str>) -> Vec<Holding> {
    // If a wallet source ever starts reporting the bot's account too, keep theirs and drop ours.
    let theirs = holdings.iter().any(|h| {
        h.symbol != BOT
            && Some(h.wallet_label.as_str()) == bot_label
            && (h.chain == "hyperliquid"
                || h.protocol.as_ref().is_some_and(|p| p.to_lowercase().contains("hyperliquid")))
    });
    if theirs {
        holdings.retain(|h| h.symbol != BOT);
    }
    holdings.sort_by(|a, b| b.value.abs().total_cmp(&a.value.abs()));
    for (i, h) in holdings.iter_mut().enumerate() {
        h.id = format!("h{i}");
    }
    holdings
}

/// Made-up holdings, clearly named as such, for when no wallet is set up.
pub fn demo(range: Range, now: i64) -> Portfolio {
    type Row = (&'static str, &'static str, &'static str, &'static str, Kind, &'static str, f64, f64, f64);
    const ROWS: [Row; 13] = [
        ("ETH", "Ethereum", "ethereum", "Rabby 1", Kind::Wallet, "", 4.2, 3650.0, 2.1),
        ("USDC", "USD Coin", "base", "Rabby 1", Kind::Wallet, "", 3200.0, 1.0, 0.0),
        ("ARB", "Arbitrum", "arbitrum", "Rabby 1", Kind::Wallet, "", 2500.0, 0.82, -3.4),
        ("wstETH", "Wrapped stETH", "ethereum", "Rabby 2", Kind::Deposit, "Aave V3", 3.1, 4380.0, 2.0),
        ("USDC", "USD Coin", "ethereum", "Rabby 2", Kind::Loan, "Aave V3", 5000.0, 1.0, 0.0),
        ("ETH", "Ethereum", "arbitrum", "Rabby 2", Kind::Deposit, "Uniswap V3", 1.3, 3650.0, 2.1),
        ("USDC", "USD Coin", "arbitrum", "Rabby 2", Kind::Deposit, "Uniswap V3", 4700.0, 1.0, 0.0),
        ("AERO", "Aerodrome", "base", "Rabby 2", Kind::Reward, "Aerodrome", 410.0, 1.05, 5.6),
        ("SOL", "Solana", "solana", "Phantom", Kind::Wallet, "", 38.0, 182.0, 4.2),
        ("JUP", "Jupiter", "solana", "Phantom", Kind::Wallet, "", 1800.0, 0.91, -1.7),
        ("JitoSOL", "Jito Staked SOL", "solana", "Solflare", Kind::Staked, "Jito", 25.0, 221.0, 4.1),
        ("USDC", "USD Coin", "solana", "Solflare", Kind::Deposit, "Kamino", 2600.0, 1.0, 0.0),
        ("BTC", "Bitcoin", "bitcoin", "Blue", Kind::Wallet, "", 0.42, 98500.0, 1.3),
    ];
    let holdings: Vec<Holding> = ROWS
        .iter()
        .enumerate()
        .map(|(i, (symbol, name, chain, label, kind, protocol, quantity, price, pct))| {
            let value = quantity * price * if *kind == Kind::Loan { -1.0 } else { 1.0 };
            Holding {
                id: format!("demo-{i}"),
                symbol: (*symbol).into(),
                name: (*name).into(),
                icon_url: None,
                chain: (*chain).into(),
                wallet_label: (*label).into(),
                kind: *kind,
                protocol: (!protocol.is_empty()).then(|| (*protocol).into()),
                quantity: *quantity,
                price: Some(*price),
                value,
                change24h_abs: day_change(value, Some(*pct)),
                change24h_pct: Some(*pct),
            }
        })
        .collect();

    const POINTS: usize = 120;
    let total: f64 = holdings.iter().map(|h| h.value).sum();
    let mut seed: u64 = 2 * 7_919 + 17;
    let swing = if range.days() > 30 { 0.03 } else { 0.008 };
    let mut level = 1.0;
    let walk: Vec<f64> = (0..POINTS)
        .map(|_| {
            seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
            level *= 1.0 + (seed as f64 / 4_294_967_296.0 - 0.47) * swing;
            level
        })
        .collect();
    let span = (range.days() * 86_400_000) as f64;
    let history = walk.iter().enumerate().map(|(i, w)| Point {
        t: now as f64 - span + span * i as f64 / (POINTS - 1) as f64,
        v: w * total / walk[POINTS - 1],
    });
    Portfolio {
        history: history.collect(),
        holdings,
        range,
        sources: vec![Source {
            part: None,
            label: "Demo data".into(),
            ok: true,
            message: Some("Placeholder values — add API keys to see real holdings".into()),
            from: None,
            notes: Vec::new(),
        }],
        demo: true,
        updated_at: now,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn solana_is_asked_once_more_when_it_is_too_busy() {
        use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
        use std::sync::{Arc, atomic::AtomicUsize, atomic::Ordering::Relaxed};
        /// Too busy for the first `busy` questions.
        async fn answer(busy: usize) -> (Result<Value, String>, usize) {
            let asked = Arc::new(AtomicUsize::new(0));
            let reply = move |State(asked): State<Arc<AtomicUsize>>| async move {
                if asked.fetch_add(1, Relaxed) < busy {
                    return Err(StatusCode::TOO_MANY_REQUESTS);
                }
                Ok(Json(json!({ "result": 7 })))
            };
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("port");
            let rpc = format!("http://{}", listener.local_addr().expect("address"));
            let app = Router::new().route("/", post(reply)).with_state(asked.clone());
            tokio::spawn(axum::serve(listener, app).into_future());
            let got = solana_ask(&Net::new().expect("client"), &rpc, "getBalance", json!([])).await;
            (got, asked.load(Relaxed))
        }
        assert_eq!(answer(1).await, (Ok(json!(7)), 2));
        assert_eq!(answer(9).await, (Err("Solana RPC responded 429".into()), 2));
    }

    #[test]
    fn earlier_copies_are_for_one_wallet_and_not_too_old() {
        let now = 1_797_330_600_000;
        let all = demo(Range::Day, now - 2 * HOUR_MS);
        let whole = Portfolio { demo: false, ..all.clone() };
        let saved = Saved { whole: Some(whole.clone()), ..Saved::default() };
        let symbols = |id: &str, age| saved.copy(id, now, age).map(|c| c.holdings.len());
        assert_eq!(symbols("evm:Rabby 1", 3 * HOUR_MS), Some(3));
        assert_eq!(symbols("solana:Rabby 1", 3 * HOUR_MS), None); // the same name on another network
        assert_eq!(symbols("bitcoin:Blue, Other", 3 * HOUR_MS), Some(1));
        assert_eq!(symbols("evm:Rabby 1", HOUR_MS), None); // too old
        // A newer copy wins, and placeholders never count.
        let copy = Copy { at: now - HOUR_MS, ..Copy::default() };
        let newer = Saved { copies: [("evm:Rabby 1".to_owned(), copy)].into(), whole: Some(whole), ..Saved::default() };
        assert_eq!(newer.copy("evm:Rabby 1", now, 24 * HOUR_MS).map(|c| c.at), Some(now - HOUR_MS));
        assert!(Saved { whole: Some(all), ..Saved::default() }.copy("evm:Rabby 1", now, 24 * HOUR_MS).is_none());
    }

    #[tokio::test]
    async fn staking_that_cannot_be_checked_is_said_and_not_hidden() {
        use axum::{Json, Router, http::StatusCode, routing::post};
        let reply = async |Json(q): Json<Value>| match q["method"].as_str() {
            Some("getProgramAccounts") => Err(StatusCode::FORBIDDEN),
            _ => Ok(Json(json!({ "result": { "value": [] } }))),
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("port");
        let rpc = format!("http://{}", listener.local_addr().expect("address"));
        tokio::spawn(axum::serve(listener, Router::new().route("/", post(reply))).into_future());
        let net = Net::new().expect("client");
        let w = Wallet { label: "Main".into(), address: "abc".into() };
        assert_eq!(staked_lamports(&net, &rpc, &w).await, None);

        let mut p = demo(Range::Day, 1_797_330_600_000);
        p.sources[0].notes.push("Staked SOL is missing.".into());
        assert_eq!(older_copies(&p), ["Staked SOL is missing."]);
    }
}
