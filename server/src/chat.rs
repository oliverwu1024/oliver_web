//! Answers questions about the portfolio, for the AI chat page and Telegram. Every
//! tool only reads. There is deliberately none that changes data or orders anything.
//! On the page, Claude can also check a list of buys for the owner to confirm; that
//! keeps the list and nothing more, and only the owner's own Confirm sends it.

use crate::ai::{self, Deadline, Model, Source, Task};
use crate::allocation::{self, plan};
use crate::asset::word;
use crate::briefs;
use crate::candles::{Interval, Market, clean_symbol};
use crate::context::{cut, melbourne_time};
use crate::daily::daily;
use crate::indicators::{atr, bollinger, closes, last, resistance, rsi, sma, supports};
use crate::insights::{self, Insights};
use crate::market::Candle;
use crate::news::{Split, headlines_for_ai, news};
use crate::order_list;
use crate::radar::radar;
use crate::web::App;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::LazyLock;

const MOST_STEPS: usize = 8;
const MOST_TURNS: usize = 12;
pub const MAX_QUESTION: usize = 2_000;
/// The AI chat page handles order lists, so it gets Opus. Telegram questions are Sonnet.
const PAGE: Task = Task { name: "chat", model: Model::Opus, effort: "medium", max_tokens: 8_000 };
const TELEGRAM: Task = Task { name: "chat-telegram", model: Model::Sonnet, effort: "medium", max_tokens: 8_000 };

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Turn {
    pub role: Role,
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

pub struct Answer {
    pub text: String,
    pub sources: Vec<Source>,
    /// The order list Claude checked last in this answer, for the page to show with Confirm.
    pub list: Option<Value>,
}

/// Written by the website's tests from its own prompt and tools (`lib/ai/chat.ts`).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Prompts {
    system: String,
    tools: Value,
    /// For the AI chat page, which can also check order lists.
    order_system: String,
    order_tool: Value,
}

static PROMPTS: LazyLock<Prompts> =
    LazyLock::new(|| serde_json::from_str(include_str!("../data/chat.json")).expect("data/chat.json is valid"));

type Problem = Box<dyn std::error::Error + Send + Sync>;

/// Where a price sits against its own history.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Technicals {
    pub price: f64,
    pub change_pct: Option<f64>,
    pub rsi14: Option<f64>,
    sma50: Option<f64>,
    sma200: Option<f64>,
    vs_sma50_pct: Option<f64>,
    pub vs_sma200_pct: Option<f64>,
    percent_b: Option<f64>,
    atr_pct: Option<f64>,
    drawdown1y_pct: Option<f64>,
    support: Option<f64>,
    resistance: Option<f64>,
}

pub fn technicals(c: &[Candle], interval: Interval) -> Option<Technicals> {
    let close = closes(c);
    let price = *close.last()?;
    let before = close.len().checked_sub(2).map(|i| close[i]).filter(|p| *p != 0.0);
    let average = |n| last(&sma(&close, n));
    let against = |a: Option<f64>| a.filter(|a| *a != 0.0).map(|a| (price - a) / a * 100.0);
    let year = (365.0 * 86_400.0 / interval.seconds() as f64 + 0.5).floor() as usize;
    let near = if interval == Interval::W1 { 3 } else { 5 };
    let high = c[c.len().saturating_sub(year)..].iter().map(|x| x.h).fold(f64::NEG_INFINITY, f64::max);
    Some(Technicals {
        price,
        change_pct: before.map(|p| (price - p) / p * 100.0),
        rsi14: last(&rsi(&close, 14)),
        sma50: average(50),
        sma200: average(200),
        vs_sma50_pct: against(average(50)),
        vs_sma200_pct: against(average(200)),
        percent_b: last(&bollinger(&close, 20, 2.0).percent_b),
        atr_pct: last(&atr(c, 14)).map(|a| a / price * 100.0),
        drawdown1y_pct: (c.len() as f64 >= year as f64 * 0.9 && high > 0.0).then(|| (price - high) / high * 100.0),
        support: supports(c, near, 0.015, 1).first().map(|l| l.price),
        resistance: resistance(c, near, 0.015).map(|l| l.price),
    })
}

/// New money split by the saved targets.
pub fn split_money(d: &Insights, amount: f64, lean: bool) -> Vec<allocation::Line> {
    let held: Vec<allocation::Holding> = d
        .positions
        .iter()
        .map(|p| allocation::Holding { key: p.key.clone(), value_usd: p.value_usd, dip_score: p.dip_score.flatten() })
        .collect();
    plan(amount, &held, &d.target_list, lean)
}

/// Runs one tool. What it is asked comes from Claude, so all of it is checked again.
async fn run(
    app: &App,
    d: &mut Option<Insights>,
    age: i64,
    name: &str,
    input: &Value,
    lists: bool,
) -> Result<Value, Problem> {
    if name == "draft_order_list" {
        if !lists {
            return Err("Order lists can only be made on the AI chat page".into());
        }
        return order_list::prepare(app, input, ai::now_ms()).await;
    }
    // The portfolio is loaded once for each question.
    if ["get_portfolio", "plan_deploy", "get_headlines"].contains(&name) && d.is_none() {
        *d = Some(insights::load(app, age).await);
    }
    let loaded = d.as_ref().ok_or("The portfolio didn't load");
    match name {
        "get_portfolio" => Ok(serde_json::to_value(briefs::around(app, loaded?, ai::now_ms()).await)?),
        "get_indicators" => {
            const INVALID: &str = "Invalid symbol, market or interval";
            let symbol = clean_symbol(input["symbol"].as_str().unwrap_or_default()).ok_or(INVALID)?;
            let market: Market = word(input["market"].as_str().unwrap_or_default()).ok_or(INVALID)?;
            let interval = match &input["interval"] {
                Value::Null => Interval::D1,
                v => word(v.as_str().unwrap_or_default()).filter(|i| *i != Interval::M15).ok_or(INVALID)?,
            };
            let days = daily(app, market, &symbol).await?;
            let chart = match interval {
                Interval::D1 => days.clone(),
                _ => app.prices.history(market, &symbol, interval).await?,
            };
            let dip = radar(&days.candles);
            Ok(json!({
                "symbol": symbol,
                "market": market,
                "interval": interval,
                "indicators": technicals(&chart.candles, interval),
                "dipScore": dip.as_ref().map(|r| r.score),
                "zone": dip.as_ref().map(|r| r.label),
                "warnings": dip.as_ref().map(|r| r.flags.clone()).unwrap_or_default(),
                "suggestedBuyLevels": dip.map(|r| r.levels).unwrap_or_default(),
            }))
        }
        "plan_deploy" => {
            let amount = input["amount_usd"].as_f64().filter(|a| *a > 0.0 && *a <= 1e7);
            let amount = amount.ok_or("amount_usd must be between 0 and 10,000,000")?;
            let d = loaded?;
            if d.target_list.is_empty() {
                return Ok(
                    json!({ "error": "No target allocation saved yet. The investor can set one on the Radar page, under Invest new money." }),
                );
            }
            let lean = input["lean_to_dips"] != false;
            Ok(json!({ "amountUsd": amount, "plan": split_money(d, amount, lean) }))
        }
        "get_headlines" => {
            let assets = insights::followed(loaded?);
            // Half stocks and half coins here, with everything in equal turns.
            let names = assets.iter().filter(|a| a.market == Market::Stock).map(|a| a.symbol.as_str()).collect();
            let even = Split { companies: names, etfs: Vec::new() };
            Ok(headlines_for_ai(&news(&app.net, &assets, 72).await, 0.5, &even).into())
        }
        "get_recent_briefs" => {
            let all: Vec<Value> = app.store.read("briefs").await?.unwrap_or_default();
            let short = |b: &Value| {
                let text = cut(b["body"].as_str().unwrap_or_default(), 4_000);
                json!({ "kind": b["kind"], "createdAt": b["createdAt"], "title": b["title"], "text": text })
            };
            Ok(all.iter().take(4).map(short).collect())
        }
        other => Err(format!("Unknown tool {other}").into()),
    }
}

/// The latest turns, starting with one of the owner's.
pub fn messages(turns: &[Turn]) -> Vec<Value> {
    let said: Vec<&Turn> = turns.iter().filter(|t| !t.text.trim().is_empty()).collect();
    let recent = &said[said.len().saturating_sub(MOST_TURNS)..];
    let first = recent.iter().position(|t| t.role == Role::User).unwrap_or(recent.len());
    let one = |t: &&Turn| {
        let most = if t.role == Role::User { MAX_QUESTION } else { 8_000 };
        json!({ "role": t.role, "content": cut(t.text.trim(), most) })
    };
    recent[first..].iter().map(one).collect()
}

/// `age` is how old holdings may be, in milliseconds. Prices are always new.
/// `lists` is for the AI chat page, where Claude can also check an order list for the owner to confirm.
pub async fn ask(app: &App, turns: &[Turn], age: i64, lists: bool) -> Result<Answer, Problem> {
    let mut messages = messages(turns);
    let Some(last) = messages.last_mut().filter(|m| m["role"] == "user") else {
        return Err("Ask a question first".into());
    };
    // The time goes with the question and not in the instructions, so those stay the same and cost less.
    let question = last["content"].as_str().unwrap_or_default();
    last["content"] = format!("{question}\n\n(Asked {}, Melbourne time.)", melbourne_time(ai::now_ms())).into();

    let (system, tools) = if lists {
        let mut tools = PROMPTS.tools.as_array().cloned().unwrap_or_default();
        tools.insert(tools.len().saturating_sub(1), PROMPTS.order_tool.clone()); // web search stays last
        (&PROMPTS.order_system, Value::Array(tools))
    } else {
        (&PROMPTS.system, PROMPTS.tools.clone())
    };
    let deadline = Deadline::start();
    let (mut d, mut container, mut list) = (None, None, None);
    for _ in 0..MOST_STEPS {
        let task = if lists { PAGE } else { TELEGRAM };
        let reply = ai::call(app, task, system, &messages, &tools, container.as_ref(), deadline).await?;
        container = reply.container.or(container);
        match reply.stop_reason.as_str() {
            "pause_turn" => messages.push(json!({ "role": "assistant", "content": reply.content })),
            "tool_use" => {
                let mut results = Vec::new();
                for b in reply.content.iter().filter(|b| b["type"] == "tool_use") {
                    let name = b["name"].as_str().unwrap_or_default();
                    let mut result = json!({ "type": "tool_result", "tool_use_id": b["id"] });
                    match run(app, &mut d, age, name, &b["input"], lists).await {
                        Ok(v) => {
                            if name == "draft_order_list" {
                                list = v["id"].is_string().then(|| v.clone());
                            }
                            result["content"] = v.to_string().into();
                        }
                        Err(e) => {
                            result["is_error"] = true.into();
                            result["content"] = e.to_string().into();
                        }
                    }
                    results.push(result);
                }
                messages.push(json!({ "role": "assistant", "content": reply.content }));
                messages.push(json!({ "role": "user", "content": results }));
            }
            _ => {
                let text = ai::text_of(&reply.content).trim().to_owned();
                let nothing = "I couldn't come up with an answer. Try rephrasing the question.";
                return Ok(Answer {
                    text: if text.is_empty() { nothing.into() } else { text },
                    sources: ai::sources_of(&reply.content),
                    list,
                });
            }
        }
    }
    let text = "That took too many steps to work out. Try a narrower question.".to_owned();
    Ok(Answer { text, sources: Vec::new(), list: None })
}
