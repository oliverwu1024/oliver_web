//! Briefs: Claude writes them from our numbers and the news. If it can't, a
//! plain one with only the numbers goes out, so a brief always arrives.

use crate::ai::{self, Deadline, Model, Source, Task, Unavailable, now_ms};
use crate::candles::Market;
use crate::context::{self, Context, cut, iso};
use crate::hyperliquid;
use crate::indices;
use crate::insights;
use crate::news::{self, Followed, headlines_for_ai, split_stocks};
use crate::store::StoreError;
use crate::telegram::Link;
use crate::text::{count, grouped};
use crate::web::App;
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::LazyLock;

const HOUR: i64 = 3_600_000;
const KEEP: usize = 90;
const MOST_CONTINUES: usize = 4;

/// What each brief is for, and how to write it. Written by the website's tests from its own
/// prompts (`lib/ai/briefs-shared.ts`), so the two can't drift apart.
#[derive(Deserialize)]
struct Prompts {
    system: String,
    mark: String,
    kinds: BTreeMap<String, Kind>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kind {
    pub label: String,
    task: String,
    web_searches: u32,
    focus: String,
    /// How much of the news is about stocks, 0 to 1.
    stock_share: f64,
}

static PROMPTS: LazyLock<Prompts> =
    LazyLock::new(|| serde_json::from_str(include_str!("../data/briefs.json")).expect("data/briefs.json is valid"));

pub fn kind(name: &str) -> Option<&'static Kind> {
    PROMPTS.kinds.get(name)
}

impl Kind {
    fn task(&self) -> Task {
        match self.task.as_str() {
            // The weekly and monthly ones look further and are few, so they get Opus. The daily ones are Sonnet.
            "brief-weekly" => Task { name: "brief-weekly", model: Model::Opus, effort: "high", max_tokens: 16_000 },
            "brief-monthly" => Task { name: "brief-monthly", model: Model::Opus, effort: "high", max_tokens: 16_000 },
            _ => Task { name: "brief-daily", model: Model::Sonnet, effort: "medium", max_tokens: 12_000 },
        }
    }
}

/// The title, the version for the site, and the one for Telegram.
#[derive(Debug, PartialEq)]
pub struct Parts {
    pub title: String,
    pub body: String,
    pub telegram: String,
}

pub fn split(text: &str, usual_title: &str) -> Parts {
    static START: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^#\s").expect("a fixed pattern is valid"));
    static TITLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#\s+(.+)\n?").expect("a fixed pattern is valid"));
    // Anything before the title is Claude thinking aloud.
    let text = START.find(text).map_or(text, |m| &text[m.start()..]);
    let (body, telegram) = text.split_once(PROMPTS.mark.as_str()).unwrap_or((text, ""));
    let (mut body, telegram) = (body.trim(), telegram.trim());
    let mut title = usual_title.to_owned();
    if let Some(m) = TITLE.captures(body) {
        title = cut(m[1].trim(), 120).to_owned();
        body = body[m[0].len()..].trim();
    }
    let telegram = if telegram.is_empty() {
        let plain = body.replace(['#', '*', '_', '`'], "");
        format!("{title}\n\n{}", cut(&plain, 900))
    } else {
        telegram.to_owned()
    };
    Parts { title, telegram: cut(&telegram, 3_500).to_owned(), body: body.to_owned() }
}

/// Only the numbers, for when Claude can't be used.
pub fn plain(label: &str, c: &Context) -> Parts {
    let money = |v: context::Num| format!("{}${}", if v.0 < 0.0 { "-" } else { "" }, grouped(v.0.abs(), 0));
    let pct = |v: Option<context::Num>| {
        v.map_or("n/a".to_owned(), |v| format!("{}{}%", if v.0 > 0.0 { "+" } else { "" }, count(v.0)))
    };
    let n = &c.net_worth;
    let mut lines = vec![
        "## Portfolio".to_owned(),
        format!(
            "- Assets **{}** (cash & stables {}, DeFi debt {})",
            money(n.assets_usd),
            money(n.cash_and_stables_usd),
            money(n.defi_debt_usd)
        ),
        format!(
            "- Change: 1d {} · 7d {} · 30d {} · vs record {}",
            pct(n.change1d_pct),
            pct(n.change7d_pct),
            pct(n.change30d_pct),
            pct(n.vs_all_time_high_pct)
        ),
        String::new(),
        "## Buy radar".to_owned(),
    ];
    for x in &c.radar {
        let mut line =
            format!("- **{}** ${} — score {} ({})", x.asset, grouped(x.price_usd.0, 3), count(x.dip_score.0), x.zone);
        if let Some(l) = x.suggested_buy_levels.first() {
            line += &format!(", next level ${}", grouped(l.price_usd.0, 3));
        }
        if !x.warnings.is_empty() {
            line += &format!(" ⚠ {}", x.warnings.join("; "));
        }
        lines.push(line);
    }
    if c.radar.is_empty() {
        lines.push("- No radar data".to_owned());
    }
    let near: Vec<String> = c
        .radar
        .iter()
        .filter(|x| x.dip_score.0 >= 55.0)
        .map(|x| format!("{} ({})", x.asset, count(x.dip_score.0)))
        .collect();
    let zone = if near.is_empty() {
        "Nothing in a buy zone right now.".to_owned()
    } else {
        format!("In a buy zone: {}", near.join(", "))
    };
    Parts {
        title: format!("{label} (numbers only)"),
        body: lines.join("\n"),
        telegram: format!(
            "{label}: {} ({} today)\n{zone}\nAI summary unavailable: numbers only.",
            money(n.assets_usd),
            pct(n.change1d_pct)
        ),
    }
}

/// What Claude is asked.
pub fn prompt(kind: &Kind, c: &Context, news: &[Value]) -> Result<String, serde_json::Error> {
    let mut parts = vec![
        format!("Write the \"{}\" brief. {}", kind.label, kind.focus),
        format!("Current time: {} (Melbourne).", c.melbourne_time),
    ];
    if c.demo_data {
        parts.push("Note: the holdings below are demo placeholders, not real money. Say so in one line.".to_owned());
    }
    parts.push(format!("<portfolio_json>\n{}\n</portfolio_json>", serde_json::to_string(c)?));
    if !news.is_empty() {
        parts.push(format!("<headlines>\n{}\n</headlines>", serde_json::to_string(news)?));
    }
    Ok(parts.join("\n\n"))
}

/// Adds what Claude needs to know besides the holdings.
pub async fn around(app: &App, d: &insights::Insights, now: i64) -> Context {
    let bot = async {
        match app.wallets().bot() {
            Some(w) => hyperliquid::snapshot(&app.net, w).await.ok(),
            None => None,
        }
    };
    let (days, (buys, prices), bot) = tokio::join!(insights::snapshots(app), crate::pages::journal_prices(app), bot,);
    context::shape(d, &days, now, &buys, &prices, bot.as_ref())
}

/// Codes the API uses when a search, or a script that searched, went wrong.
const SEARCH_CODES: [&str; 7] = [
    "max_uses_exceeded",
    "too_many_requests",
    "unavailable",
    "query_too_long",
    "invalid_tool_input",
    "request_too_large",
    "execution_time_exceeded",
];

/// One line for the log: how many web searches a brief ran, and what went wrong with any of them.
/// Error codes only, never what was searched or found.
pub fn search_report(content: &[Value]) -> String {
    let searches = content.iter().filter(|b| b["type"] == "server_tool_use" && b["name"] == "web_search").count();
    let mut problems = Vec::new();
    for b in content {
        let result = &b["content"];
        let kind = result["type"].as_str().unwrap_or_default();
        if kind.ends_with("_tool_result_error") {
            let tool = b["type"].as_str().unwrap_or("a tool").trim_end_matches("_tool_result");
            problems.push(format!("{tool}: {}", result["error_code"].as_str().unwrap_or("unknown")));
        } else if result["return_code"].as_i64().is_some_and(|code| code != 0) {
            // With dynamic filtering, Claude searches from a script. Going over the limit ends the whole script.
            let said = result["stderr"].as_str().unwrap_or_default();
            let code = SEARCH_CODES.iter().find(|c| said.contains(*c)).copied().unwrap_or("other error");
            problems.push(format!("search script failed: {code}"));
        }
    }
    if problems.is_empty() {
        format!("{searches} web searches, all fine")
    } else {
        format!("{searches} web searches, problems: {}", problems.join(", "))
    }
}

async fn write(app: &App, name: &str, kind: &Kind, c: &Context) -> Result<(Parts, Vec<Source>, f64), Unavailable> {
    ai::can_spend(app).await?; // before fetching news that nobody would read
    let follow = |x: &context::Scored| Followed { market: x.market, symbol: x.asset.clone(), name: x.name.clone() };
    let dollar =
        |s: &context::Dollar| Followed { market: Market::Crypto, symbol: s.asset.clone(), name: s.asset.clone() };
    let assets: Vec<Followed> = c.radar.iter().map(follow).chain(c.stablecoins.iter().map(dollar)).collect();
    let hours = if ["weekly", "monthly", "preview"].contains(&name) { 24 * 7 } else { 36 };
    let held: Vec<(&str, f64, bool)> =
        c.stock_positions.iter().map(|p| (p.symbol.as_str(), p.value_usd.0, p.r#type == "ETF")).collect();
    let stocks: Vec<(&str, &str)> =
        assets.iter().filter(|a| a.market == Market::Stock).map(|a| (a.symbol.as_str(), a.name.as_str())).collect();
    let news =
        headlines_for_ai(&news::news(&app.net, &assets, hours).await, kind.stock_share, &split_stocks(&held, &stocks));
    let mut question = prompt(kind, c, &news).map_err(|_| Unavailable("The numbers couldn't be written out".into()))?;
    if name == "asia" {
        let levels = indices::asian(&app.net).await;
        if !levels.is_empty() {
            let levels = serde_json::to_string(&levels)
                .map_err(|_| Unavailable("The index levels couldn't be written out".into()))?;
            question.push_str(&format!("\n\n<exchange_index_levels>\n{levels}\n</exchange_index_levels>"));
        }
    }

    // Claude searches directly, not from a script it writes to filter the results: a script that
    // crashes loses everything it found, so an index could go missing without a word.
    let tools = json!([{
        "type": "web_search_20260318", "name": "web_search", "max_uses": kind.web_searches, "allowed_callers": ["direct"],
    }]);
    let mut messages = vec![json!({ "role": "user", "content": question })];
    let (mut content, mut cost, mut container) = (Vec::new(), 0.0, None);
    let deadline = Deadline::start();
    for n in 0.. {
        let reply =
            ai::call(app, kind.task(), &PROMPTS.system, &messages, &tools, container.as_ref(), deadline).await?;
        cost += reply.cost_usd;
        content.extend(reply.content.iter().cloned());
        container = reply.container.or(container);
        // A long search pauses. Sending it back unchanged continues it.
        if reply.stop_reason != "pause_turn" || n >= MOST_CONTINUES {
            break;
        }
        messages.push(json!({ "role": "assistant", "content": reply.content }));
    }
    eprintln!("[brief:{name}] {}", search_report(&content));
    let text = ai::text_of(&content);
    if text.trim().is_empty() {
        return Err(Unavailable("Claude returned an empty brief".into()));
    }
    Ok((split(text.trim(), &kind.label), ai::sources_of(&content), cost))
}

async fn saved(app: &App) -> Result<Vec<Value>, StoreError> {
    Ok(app.store.read("briefs").await?.unwrap_or_default())
}

/// Writes one and keeps it. It isn't sent yet. Hold `app.writing` while calling this.
pub async fn generate(
    app: &App,
    name: &str,
    kind: &Kind,
    scheduled: bool,
) -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
    let now = now_ms();
    let holdings_age = if scheduled { HOUR } else { 0 };
    let c = around(app, &insights::load(app, holdings_age).await, now).await;
    let mut brief = json!({ "id": id()?, "createdAt": iso(now), "kind": name });
    if scheduled {
        brief["scheduled"] = true.into();
    }
    let (parts, rest) = match write(app, name, kind, &c).await {
        Ok((parts, sources, cost)) => (parts, json!({ "mode": "ai", "sources": sources, "costUsd": cost })),
        Err(why) => (
            plain(&kind.label, &c),
            json!({ "mode": "template", "sources": [], "costUsd": 0, "note": why.to_string() }),
        ),
    };
    let parts = json!({ "title": parts.title, "body": parts.body, "telegram": parts.telegram });
    for (k, v) in [parts, rest].iter().filter_map(Value::as_object).flatten() {
        brief[k] = v.clone();
    }
    let mut all = saved(app).await?;
    all.insert(0, brief.clone());
    all.truncate(KEEP);
    app.store.write("briefs", &all).await?;
    Ok(brief)
}

/// A random id, like the website's.
pub fn id() -> Result<String, getrandom::Error> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b)?;
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]))
}

/// Was this one written by the schedule within the last three hours?
fn recent(brief: &Value, name: &str, now: i64) -> bool {
    let written = brief["createdAt"].as_str().and_then(|t| t.parse::<jiff::Timestamp>().ok());
    brief["scheduled"] == true && brief["kind"] == name && written.is_some_and(|t| now - t.as_millisecond() < 3 * HOUR)
}

/// Writes and sends a scheduled brief. Safe to ask twice: a second call waits for the first,
/// sends a brief that was written but not delivered, and never pays for another one.
pub async fn run(app: &App, name: &str, kind: &Kind) -> Result<&'static str, Box<dyn std::error::Error + Send + Sync>> {
    let _one_at_a_time = app.writing.lock().await;
    let telegram = app.telegram().ok_or("Telegram isn't set up")?;
    let now = now_ms();
    let before = saved(app).await?.into_iter().find(|b| recent(b, name, now));
    if before.as_ref().is_some_and(|b| b["delivered"] == true) {
        return Ok("already-sent");
    }
    let brief = match before {
        Some(b) => b,
        None => generate(app, name, kind, true).await?,
    };
    let text = brief["telegram"].as_str().unwrap_or_default();
    // The one before the US market opens lands around midnight in Melbourne.
    let silent = name == "us-pre";
    telegram.send(text, silent, Some(Link { text: "Full brief", path: "/desk?page=briefs" })).await?;
    let mut all = saved(app).await?;
    for b in all.iter_mut().filter(|b| b["id"] == brief["id"]) {
        b["delivered"] = true.into();
    }
    app.store.write("briefs", &all).await?;
    Ok("sent")
}
