//! What the owner can ask the Telegram bot. Anyone else is ignored without a
//! reply. Nothing here can place or cancel an order: `/orders` only lists them.

use crate::ai::{Unavailable, now_ms};
use crate::alerts::{self, Settings};
use crate::candles::{Interval, Market, clean_symbol};
use crate::changes::{Typed, add_watch, number, parse_buy, put_buy, stored_symbol, watchlist};
use crate::chat::{self, MAX_QUESTION, Role, Turn, split_money, technicals};
use crate::context::{Context, cut};
use crate::daily::daily;
use crate::hyperliquid::{self, Bot, Performance, Side};
use crate::insights::{self, Insights};
use crate::journal::{Buy, cost_basis};
use crate::market::Candle;
use crate::news::{Followed, Story, fair_share, news};
use crate::radar::{Flag, radar};
use crate::records;
use crate::schedule::melbourne_date;
use crate::telegram::{Link, Telegram};
use crate::text::{count, fixed, money, price, signed_percent};
use crate::web::App;
use crate::{briefs, buying, stocks};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

type Problem = Box<dyn std::error::Error + Send + Sync>;

const HOUR: i64 = 3_600_000;
/// How long a conversation is remembered.
const CHAT_IDLE: i64 = 2 * HOUR;

const COMMANDS: [(&str, &str); 14] = [
    ("brief", "Latest brief, or /brief preview for a new one"),
    ("radar", "Dip scores and buy levels"),
    ("price", "/price BTC or /price AAPL"),
    ("news", "Headlines on your assets, or /news NVDA"),
    ("deploy", "/deploy 1000 splits new money (USD)"),
    ("bot", "How the trading bot is doing"),
    ("orders", "Scheduled, waiting and recent stock orders"),
    ("bought", "/bought 0.01 BTC 45000 why I bought (USD)"),
    ("journal", "Average cost and profit per asset"),
    ("watch", "/watch NVDA follows it, /unwatch stops"),
    ("networth", "Net worth and recent change"),
    ("alerts", "What I'm watching"),
    ("backup", "A locked copy of your saved data"),
    ("new", "Start a fresh conversation"),
];
const KINDS: [&str; 7] = ["us-close", "asia", "us-pre", "weekend", "preview", "weekly", "monthly"];

pub fn help() -> String {
    let lines: Vec<String> = COMMANDS.iter().map(|(c, about)| format!("/{c} — {about}")).collect();
    format!("Ask me anything about your portfolio or the markets, or use:\n\n{}", lines.join("\n"))
}

/// The text of a private message from the owner. None for everyone and everything else.
pub fn owner_text(update: &Value, owner: &str) -> Option<String> {
    let m = &update["message"];
    let is_owner = |id: &Value| id.as_i64().is_some_and(|id| id.to_string() == owner);
    let ok = m["from"]["is_bot"] != true
        && is_owner(&m["from"]["id"])
        && is_owner(&m["chat"]["id"])
        && m["chat"]["type"] == "private";
    let text = m["text"].as_str().map(str::trim).filter(|t| ok && !t.is_empty())?;
    Some(text.to_owned())
}

pub fn radar_text(d: &Insights) -> String {
    let one = |r: &insights::Row| {
        let score = (r.radar.score + 0.5).floor();
        let mut text = format!("**{}** {}: {score} · {}", r.symbol, price(r.radar.price), r.radar.label.text());
        if !r.radar.levels.is_empty() {
            let levels: Vec<String> = r.radar.levels.iter().map(|l| price(l.price)).collect();
            text += &format!("\nBuy levels: {}", levels.join(", "));
        }
        if r.radar.flags.contains(&Flag::Downtrend) {
            text += &format!("\n⚠️ {}", Flag::Downtrend.text());
        }
        text
    };
    if d.rows.is_empty() {
        return "No radar data right now.".into();
    }
    d.rows.iter().take(15).map(one).collect::<Vec<_>>().join("\n\n")
}

/// None when there is too little to go by.
pub fn price_text(symbol: &str, market: Market, bars: &[Candle]) -> Option<String> {
    let t = technicals(bars, Interval::D1)?;
    let today = t.change_pct.map(|c| format!(" ({} today)", signed_percent(c))).unwrap_or_default();
    let mut lines = vec![format!("**{symbol}** ({}) {}{today}", market.word(), price(t.price))];
    let dip = radar(bars);
    if let Some(r) = &dip {
        lines.push(format!("Dip score {} · {}", (r.score + 0.5).floor(), r.label.text()));
    }
    if let Some(rsi) = t.rsi14 {
        let vs = t.vs_sma200_pct.map(|v| format!(" · {} vs 200-day average", signed_percent(v)));
        lines.push(format!("RSI {}{}", fixed(rsi, 0), vs.unwrap_or_default()));
    }
    if let Some(r) = dip.filter(|r| !r.levels.is_empty()) {
        let levels: Vec<String> = r.levels.iter().map(|l| price(l.price)).collect();
        lines.push(format!("Buy levels: {}", levels.join(", ")));
    }
    Some(lines.join("\n"))
}

pub fn news_text(stories: &[&Story], about_one: bool) -> String {
    if stories.is_empty() {
        return "No recent headlines.".into();
    }
    let one = |s: &&Story| {
        let title = s.title.replace(['[', ']'], "");
        let url = s.url.replace('(', "%28").replace(')', "%29");
        let about = if about_one { String::new() } else { format!(", {}", s.assets.join(", ")) };
        format!("- [{title}]({url}) ({}{about})", s.source)
    };
    stories.iter().map(one).collect::<Vec<_>>().join("\n\n")
}

pub fn deploy_text(d: &Insights, typed: &str) -> String {
    let Some(amount) = number(&typed.replace(['$', ','], "")).filter(|a| *a > 0.0 && *a <= 1e7) else {
        return "Try /deploy 1000 (in USD)".into();
    };
    if d.target_list.is_empty() {
        return "Set your target allocation on the Radar page, under Invest new money, first, then I can split new money.".into();
    }
    let lines: Vec<String> = split_money(d, amount, true)
        .iter()
        .filter(|l| l.amount_usd >= 0.01)
        .map(|l| {
            let (after, target) = (fixed(l.after_pct, 1), count(l.target_pct));
            format!("- {}: {} → {after}% (target {target}%)", l.key, money(l.amount_usd))
        })
        .collect();
    format!("**Splitting {}**\n{}", money(amount), lines.join("\n"))
}

pub fn networth_text(c: &Context) -> String {
    let n = &c.net_worth;
    let pct = |v: Option<crate::context::Num>| v.map_or("n/a".to_owned(), |v| signed_percent(v.0));
    let (debt, mut lines) = (n.defi_debt_usd.0, Vec::new());
    if c.demo_data {
        lines.push("(Demo holdings)".to_owned());
    }
    lines.push(format!("**Net worth {}**", money(n.assets_usd.0 + debt)));
    let owed = if debt == 0.0 { String::new() } else { format!(" · DeFi debt {}", money(debt)) };
    lines.push(format!("Cash & stables {}{owed}", money(n.cash_and_stables_usd.0)));
    lines.push(format!("1d {} · 7d {} · 30d {}", pct(n.change1d_pct), pct(n.change7d_pct), pct(n.change30d_pct)));
    if !c.incomplete_sources.is_empty() {
        lines.push(format!("⚠️ Not loaded: {}", c.incomplete_sources.join(", ")));
    }
    lines.join("\n")
}

pub fn journal_text(buys: &[Buy], prices: &HashMap<String, f64>) -> String {
    if buys.is_empty() {
        return "Your journal is empty. Log a buy with /bought 0.01 BTC 45000 why I bought".into();
    }
    let one = |c: crate::journal::Cost| {
        let now = match (c.price_usd, c.pnl_pct, c.pnl_usd) {
            (Some(now), Some(pct), Some(usd)) => {
                format!(", now {}: {} ({})", price(now), signed_percent(pct), money(usd))
            }
            _ => " (no current price)".to_owned(),
        };
        format!("**{}** avg {}{now}", c.symbol, price(c.avg_usd))
    };
    cost_basis(buys, prices).into_iter().map(one).collect::<Vec<_>>().join("\n")
}

pub fn bot_text(d: &Bot) -> String {
    if d.unused {
        return "The bot hasn't been funded or traded on Hyperliquid yet.".into();
    }
    let signed = |v: f64| format!("{}{}", if v > 0.0 { "+" } else { "" }, money(v));
    let line = |name: &str, p: &Performance| {
        let pct = p.return_pct.map(|r| format!(" ({})", signed_percent(r))).unwrap_or_default();
        format!("{name} {}{pct}", signed(p.pnl_usd))
    };
    let p = &d.performance;
    let s = &d.stats;
    let trades = match s.win_rate_pct {
        Some(won) if s.count > 0 => {
            let ratio = s.profit_factor.map(|f| format!(", won ÷ lost {}×", fixed(f, 2))).unwrap_or_default();
            format!("{} trades, {}% won{ratio}", s.count, fixed(won, 0))
        }
        _ => "No completed trades yet.".into(),
    };
    let open = |p: &hyperliquid::Position| {
        let side = if p.side == Side::Long { "long" } else { "short" };
        let edge = p.liquidation_usd.map(|l| format!(", liquidation at {} (now {})", price(l), price(p.mark_usd)));
        format!("- {side} {} {}×: {}{}", p.coin, count(p.leverage), signed(p.pnl_usd), edge.unwrap_or_default())
    };
    let open = if d.positions.is_empty() {
        "No open positions.".to_owned()
    } else {
        format!("**Open**\n{}", d.positions.iter().map(open).collect::<Vec<_>>().join("\n"))
    };
    [
        format!("**Trading bot {}**", money(d.account_usd)),
        [line("24h", &p.day), line("7d", &p.week), line("30d", &p.month)].join("\n"),
        trades,
        open,
    ]
    .join("\n\n")
}

pub fn alerts_text(s: &Settings) -> String {
    let n = |v: f64| count(v);
    let rules = [
        (s.buy_zone, "an asset entering the strong buy zone".to_owned()),
        (
            s.big_dip,
            format!(
                "BTC, ETH or a stock down {}% in 7 days (other coins {}%)",
                n(s.majors_dip_pct),
                n(s.others_dip_pct)
            ),
        ),
        (s.loan, format!("a DeFi loan above {}% of its collateral", n(s.loan_ltv_pct))),
        (s.depeg, format!("a stablecoin below ${}", n(s.depeg_below))),
        (s.bot_loss, format!("the trading bot down {}% in 24 hours (checked every 5 minutes)", n(s.bot_loss_pct))),
        (
            s.bot_liquidation,
            format!("the bot within {}% of a liquidation (checked every 5 minutes)", n(s.bot_liquidation_pct)),
        ),
        (s.housekeeping, "data sources failing, or AI spend near the cap".to_owned()),
    ];
    let mut on: Vec<String> = rules.into_iter().filter(|(on, _)| *on).map(|(_, text)| text).collect();
    on.extend(s.waiting().iter().map(|l| format!("{} {} {}", l.symbol, l.direction, price(l.price))));
    if on.is_empty() {
        return "All alerts are off.".into();
    }
    format!("I check every hour for:\n{}", on.iter().map(|x| format!("- {x}")).collect::<Vec<_>>().join("\n"))
}

/// Takes "stock" or "crypto" out of the words, if it is there.
fn named_market<'a>(words: &[&'a str]) -> (Option<Market>, Vec<&'a str>) {
    let market = |w: &str| match w.to_lowercase().as_str() {
        "stock" => Some(Market::Stock),
        "crypto" => Some(Market::Crypto),
        _ => None,
    };
    let named = words.iter().find_map(|w| market(w));
    (named, words.iter().copied().filter(|w| market(w).is_none()).collect())
}

/// Which market a ticker belongs to: the one named, or else the first that knows it.
async fn find_market<'a>(app: &App, words: &[&'a str]) -> Option<(Market, &'a str)> {
    let (named, rest) = named_market(words);
    let symbol = rest.first().copied().unwrap_or_default();
    if let Some(market) = named {
        return Some((market, symbol));
    }
    for market in [Market::Crypto, Market::Stock] {
        if let Some(s) = stored_symbol(market, symbol)
            && daily(app, market, &s).await.is_ok()
        {
            return Some((market, symbol));
        }
    }
    None
}

async fn price_of(app: &App, words: &[&str]) -> String {
    let (named, rest) = named_market(words);
    let Some(symbol) = rest.first().and_then(|s| clean_symbol(s)) else {
        return "Try /price BTC, /price AAPL or /price stock COIN".into();
    };
    for market in named.map_or(vec![Market::Crypto, Market::Stock], |m| vec![m]) {
        if let Ok(bars) = daily(app, market, &symbol).await
            && let Some(text) = price_text(&symbol, market, &bars.candles)
        {
            return text;
        }
    }
    format!("I couldn't find a price for {symbol}.")
}

async fn headlines(app: &App, words: &[&str]) -> String {
    let (assets, hours) = if let Some(typed) = words.first() {
        let found = find_market(app, words).await.and_then(|(m, s)| Some((m, stored_symbol(m, s)?)));
        let Some((market, symbol)) = found else { return format!("I couldn't find {}.", typed.to_uppercase()) };
        (vec![Followed { market, symbol, name: String::new() }], 24 * 7)
    } else {
        (insights::followed(&insights::load(app, HOUR).await), 72)
    };
    news_text(&fair_share(&news(&app.net, &assets, hours).await, 10), !words.is_empty())
}

async fn bought(app: &App, words: &[&str]) -> Result<String, Problem> {
    const USAGE: &str = "Try /bought 0.01 BTC 45000 why I bought. The price is per unit in USD; for another currency or date, use the Journal page.";
    let first = words.first().map(|w| w.to_lowercase());
    let named = first.is_some_and(|w| w == "stock" || w == "crypto");
    let (market, rest) = words.split_at(usize::from(named));
    let [qty, symbol, paid, why @ ..] = rest else { return Ok(USAGE.into()) };
    let Some((market, _)) = find_market(app, &[market, &[*symbol]].concat()).await else {
        return Ok(format!("I couldn't find {}. Nothing was logged.", symbol.to_uppercase()));
    };
    let today = melbourne_date(now_ms());
    let typed = Typed {
        market: market.word().into(),
        symbol: (*symbol).into(),
        date: today.clone(),
        qty: (*qty).into(),
        price: (*paid).into(),
        currency: "USD".into(),
        thesis: why.join(" "),
        ..Typed::default()
    };
    let buy = match parse_buy(&typed, &today) {
        Ok(buy) => buy,
        Err(why) => return Ok(format!("{why} Nothing was logged.\n\n{USAGE}")),
    };
    if let Some(why) = put_buy(app, &buy, None).await? {
        return Ok(why);
    }
    let total = money(buy.qty * buy.price);
    Ok(format!(
        "✅ Logged: {} {} ({}) at {}, {total} in total.",
        count(buy.qty),
        buy.symbol,
        market.word(),
        price(buy.price)
    ))
}

async fn watch(app: &App, words: &[&str]) -> Result<String, Problem> {
    let mut list = watchlist(&app.store).await?;
    let Some(typed) = words.first() else {
        let names: Vec<&str> = list.iter().map(|w| w.symbol.as_str()).collect();
        return Ok(if names.is_empty() {
            "Your watchlist is empty. Try /watch NVDA".into()
        } else {
            format!("Watching: {}", names.join(", "))
        });
    };
    let Some((market, symbol)) = find_market(app, words).await else {
        return Ok(format!("I couldn't find {}.", typed.to_uppercase()));
    };
    match add_watch(&mut list, market, symbol) {
        Err(why) => Ok(why),
        Ok(symbol) => {
            app.store.write("watchlist", &list).await?;
            Ok(format!("👀 Watching {symbol} ({}). It's now in your radar, alerts and briefs.", market.word()))
        }
    }
}

async fn unwatch(app: &App, typed: &str) -> Result<String, Problem> {
    let mut list = watchlist(&app.store).await?;
    let before = list.len();
    list.retain(|w| Some(&w.symbol) != stored_symbol(w.market, typed).as_ref());
    let name = typed.to_uppercase();
    if list.len() == before {
        return Ok(format!("{} isn't on your watchlist.", if name.is_empty() { "That" } else { &name }));
    }
    app.store.write("watchlist", &list).await?;
    Ok(format!("Stopped watching {name}."))
}

/// Said after the file, or instead of it.
fn backup_text(status: &str) -> &'static str {
    match status {
        "sent" => {
            "Backup sent. Keep the file and your DATA_ENCRYPTION_KEY in different places, because you need both to open it."
        }
        "nothing-to-save" => "There is nothing saved to back up yet.",
        _ => "I can't make a backup yet. Some saved data is still locked with the old key.",
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Conversation {
    t: i64,
    turns: Vec<Turn>,
}

async fn converse(app: &App, text: &str) -> Result<String, Problem> {
    let saved: Option<Conversation> = app.store.read("telegram-chat").await.ok().flatten();
    let mut turns = saved.filter(|c| now_ms() - c.t < CHAT_IDLE).unwrap_or_default().turns;
    turns.push(Turn { role: Role::User, text: cut(text, MAX_QUESTION).to_owned() });
    let answer = chat::ask(app, &turns, HOUR, false).await?.text;
    turns.push(Turn { role: Role::Assistant, text: answer.clone() });
    turns.drain(..turns.len().saturating_sub(10));
    app.store.write("telegram-chat", &Conversation { t: now_ms(), turns }).await?;
    Ok(answer)
}

/// What to send back, and the button under it.
async fn answer(app: &App, telegram: &Telegram, text: &str) -> Result<(String, Option<Link>), Problem> {
    let mut words = text.split_whitespace();
    let head = words.next().unwrap_or_default();
    let words: Vec<&str> = words.collect();
    let Some(command) = head.strip_prefix('/') else { return Ok((converse(app, text).await?, None)) };
    let link = |text, path| Some(Link { text, path });
    let command = command.split('@').next().unwrap_or_default().to_lowercase();
    Ok(match command.as_str() {
        "start" => {
            let list: Vec<Value> = COMMANDS.iter().map(|(c, d)| json!({ "command": c, "description": d })).collect();
            if let Err(e) = telegram.call("setMyCommands", &json!({ "commands": list })).await {
                eprintln!("[telegram] {e}");
            }
            (format!("Hi! {}", help()), None)
        }
        "help" => (help(), None),
        "brief" => {
            let name = words.first().map(|w| w.to_lowercase());
            let brief = match name.as_deref().map(|n| (n, briefs::kind(n))) {
                Some((name, Some(kind))) => {
                    let _one_at_a_time = app.writing.lock().await;
                    briefs::generate(app, name, kind, false).await?
                }
                Some((_, None)) => return Ok((format!("Pick one of: {}", KINDS.join(", ")), None)),
                None => {
                    let all: Vec<Value> = app.store.read("briefs").await?.unwrap_or_default();
                    match all.into_iter().next() {
                        Some(b) => b,
                        None => return Ok((format!("No briefs yet. Try /brief {}", KINDS[0]), None)),
                    }
                }
            };
            (brief["telegram"].as_str().unwrap_or_default().to_owned(), link("Full brief", "/desk?page=briefs"))
        }
        "radar" => (radar_text(&insights::load(app, HOUR).await), link("Open radar", "/desk?page=radar")),
        "price" => (price_of(app, &words).await, None),
        "news" => (headlines(app, &words).await, link("All news", "/desk?page=news")),
        "deploy" => {
            let typed = words.first().copied().unwrap_or_default();
            (deploy_text(&insights::load(app, HOUR).await, typed), None)
        }
        "bot" => {
            let text = match app.wallets().bot() {
                Some(w) => bot_text(&hyperliquid::bot(&app.net, w).await?),
                None => "No bot wallet is set up.".into(),
            };
            (text, link("Open bot page", "/desk?page=bot"))
        }
        "orders" => {
            let scheduled = buying::scheduled(app).await?;
            let orders = buying::sync(app, now_ms()).await?;
            (stocks::orders_text(&scheduled, &orders), link("Open orders", "/desk?page=orders"))
        }
        "bought" => (bought(app, &words).await?, None),
        "journal" => {
            let (buys, prices) = crate::pages::journal_prices(app).await;
            (journal_text(&buys, &prices), link("Open journal", "/desk?page=journal"))
        }
        "watch" => (watch(app, &words).await?, None),
        "unwatch" => (unwatch(app, words.first().copied().unwrap_or_default()).await?, None),
        "networth" => {
            let d = insights::load(app, HOUR).await;
            (networth_text(&briefs::around(app, &d, now_ms()).await), None)
        }
        "alerts" => {
            let saved: Value = app.store.read("alerts").await?.unwrap_or_default();
            (alerts_text(&alerts::clean(&saved)), link("Change alerts", "/desk?page=alerts"))
        }
        "backup" => (backup_text(records::send_backup(app).await?).into(), None),
        "new" => {
            app.store.write("telegram-chat", &Conversation::default()).await?;
            ("Fresh start. What would you like to know?".into(), None)
        }
        _ => (format!("I don't know that command.\n\n{}", help()), None),
    })
}

/// Handles one message. "ignored" when it isn't from the owner.
pub async fn handle(app: &App, update: &Value) -> Result<&'static str, Problem> {
    let telegram = app.telegram().ok_or("Telegram isn't set up")?;
    let Some(text) = owner_text(update, telegram.owner()) else { return Ok("ignored") };
    let work = async {
        let (text, link) = answer(app, &telegram, &text).await?;
        telegram.send(&text, false, link).await?;
        Ok::<(), Problem>(())
    };
    let done = tokio::select! {
        done = work => done,
        () = telegram.typing() => Ok(()), // never finishes
    };
    if let Err(e) = done {
        eprintln!("[telegram] {e}");
        let sorry = if e.is::<Unavailable>() {
            format!("I can't answer that right now: {e}.")
        } else {
            "Something went wrong. Try again in a minute.".into()
        };
        telegram.send(&sorry, false, None).await?;
    }
    Ok("ok")
}
