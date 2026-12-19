//! The one place that talks to Claude. Each call checks the month's budget
//! first and records what it cost afterwards. There is no Rust version of
//! Anthropic's own library, so this speaks to the API directly, with the same
//! requests as `lib/ai/client.ts`.

use crate::schedule::melbourne_date;
use crate::store::Store;
use crate::text::fixed;
use crate::web::App;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

/// The site waits five minutes for a job. Give up earlier, to have time to save and send something.
const LONGEST: Duration = Duration::from_secs(240);
const TRIES: u32 = 3;

/// Why Claude can't be used right now, in words the owner will read.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct Unavailable(pub String);

/// When a whole job has to be done.
#[derive(Clone, Copy)]
pub struct Deadline(Instant);

impl Deadline {
    pub fn start() -> Self {
        Self(Instant::now() + LONGEST)
    }

    fn left(self) -> Duration {
        self.0.saturating_duration_since(Instant::now())
    }
}

/// The key, and where Claude is. Only tests change the second.
pub struct Claude {
    pub key: String,
    pub host: String,
}

impl Claude {
    pub fn new(key: String) -> Self {
        Self { key, host: "https://api.anthropic.com".into() }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Usage {
    /// Like 2026-12, in Melbourne.
    pub month: String,
    pub usd: f64,
    pub calls: u32,
    pub by_task: BTreeMap<String, f64>,
}

/// What was spent this month. Spending starts again on the first.
pub async fn usage(store: &Store, now: i64) -> Usage {
    let month: String = melbourne_date(now).chars().take(7).collect();
    let saved: Option<Usage> = store.read("ai-usage").await.ok().flatten();
    saved.filter(|u| u.month == month).unwrap_or(Usage { month, ..Usage::default() })
}

/// Which Claude a task uses. Opus where depth or money matters, Sonnet for routine work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Model {
    Opus,
    Sonnet,
}

impl Model {
    pub fn id(self) -> &'static str {
        match self {
            Self::Opus => "claude-opus-5-5",
            Self::Sonnet => "claude-sonnet-5-5",
        }
    }

    /// List prices in dollars per million tokens: input, output, 5-minute cache write, cache read.
    fn prices(self) -> [f64; 4] {
        match self {
            Self::Opus => [4.0, 20.0, 5.0, 0.2],
            Self::Sonnet => [2.0, 10.0, 2.5, 0.1],
        }
    }

    /// Dollars for one call. Web searches are $10 per 1,000 on both.
    pub fn cost_usd(self, used: &Value) -> f64 {
        let n = |v: &Value| v.as_f64().unwrap_or(0.0);
        let [input, output, write, read] = self.prices();
        let per_million = n(&used["input_tokens"]) * input
            + n(&used["output_tokens"]) * output
            + n(&used["cache_creation_input_tokens"]) * write
            + n(&used["cache_read_input_tokens"]) * read;
        per_million / 1e6 + n(&used["server_tool_use"]["web_search_requests"]) * 0.01
    }
}

/// Dollars for one call, at Opus 5.5's list prices.
pub fn cost_usd(used: &Value) -> f64 {
    Model::Opus.cost_usd(used)
}

pub fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}

pub async fn can_spend(app: &App) -> Result<&Claude, Unavailable> {
    let claude = app.claude.as_ref().ok_or_else(|| Unavailable("ANTHROPIC_API_KEY is not set".into()))?;
    let (used, budget) = (usage(&app.store, now_ms()).await.usd, app.budget_usd());
    if used >= budget {
        return Err(Unavailable(format!("Monthly AI budget reached (${} of ${budget})", fixed(used, 2))));
    }
    Ok(claude)
}

#[derive(Clone, Copy)]
pub struct Task {
    pub name: &'static str,
    pub model: Model,
    pub effort: &'static str,
    pub max_tokens: u32,
}

pub struct Reply {
    /// The blocks as they came. They have to go back unchanged to continue a turn.
    pub content: Vec<Value>,
    pub stop_reason: String,
    pub container: Option<Value>,
    pub cost_usd: f64,
}

/// One request. Callers loop while Claude isn't finished.
pub async fn call(
    app: &App,
    task: Task,
    system: &str,
    messages: &[Value],
    tools: &Value,
    container: Option<&Value>,
    deadline: Deadline,
) -> Result<Reply, Unavailable> {
    let claude = can_spend(app).await?;
    let mut body = json!({
        "model": task.model.id(),
        "max_tokens": task.max_tokens,
        // A request that is declined gets a second chance on another model, inside the same call.
        "fallbacks": "default",
        "output_config": { "effort": task.effort },
        "system": [{ "type": "text", "text": system, "cache_control": { "type": "ephemeral" } }],
        "messages": messages,
        "tools": tools,
    });
    if let Some(c) = container {
        body["container"] = c.clone();
    }
    let mut reply = ask(app, claude, &body, deadline).await.inspect_err(|e| eprintln!("[ai] {}: {e}", task.name))?;
    let cost_usd = task.model.cost_usd(&reply["usage"]);
    if let Err(e) = record(&app.store, task.name, cost_usd).await {
        eprintln!("[ai] could not record usage: {e}");
    }
    let stop_reason = reply["stop_reason"].as_str().unwrap_or_default().to_owned();
    if stop_reason == "refusal" {
        return Err(Unavailable("Claude declined this request".into()));
    }
    let Value::Array(content) = reply["content"].take() else {
        return Err(Unavailable("Claude sent something unexpected".into()));
    };
    let container = Some(reply["container"]["id"].take()).filter(|c| !c.is_null());
    Ok(Reply { content, stop_reason, container, cost_usd })
}

/// Tries again when Claude is busy or the line drops, as long as there is time.
async fn ask(app: &App, claude: &Claude, body: &Value, deadline: Deadline) -> Result<Value, Unavailable> {
    let mut problem = Unavailable("Claude took too long".into());
    for n in 0..TRIES {
        let wait = Duration::from_millis(if n == 0 { 0 } else { 500 << n });
        if deadline.left() <= wait {
            break;
        }
        tokio::time::sleep(wait).await;
        let request = app
            .net
            .http
            .post(format!("{}/v1/messages", claude.host))
            .header("x-api-key", &claude.key)
            .header("anthropic-version", "2023-06-01")
            .header("anthropic-beta", "server-side-fallback-2026-07-01")
            .timeout(deadline.left())
            .json(body);
        let reply = match request.send().await {
            Ok(r) => r,
            Err(e) if e.is_timeout() => return Err(Unavailable("Claude took too long".into())),
            Err(_) => {
                problem = Unavailable("Claude couldn't be reached".into());
                continue;
            }
        };
        let status = reply.status();
        if status.is_success() {
            return reply.json().await.map_err(|_| Unavailable("Claude's reply broke off".into()));
        }
        // Says what was wrong with the request. It never repeats the key.
        let said: Value = reply.json().await.unwrap_or_default();
        eprintln!("[ai] {}: {}", status.as_u16(), said["error"]["message"].as_str().unwrap_or("no reason given"));
        problem = Unavailable(format!("Claude API error {}", status.as_u16()));
        if !(status.is_server_error() || [408, 409, 429].contains(&status.as_u16())) {
            break;
        }
    }
    Err(problem)
}

async fn record(store: &Store, task: &str, usd: f64) -> Result<(), crate::store::StoreError> {
    let mut used = usage(store, now_ms()).await;
    used.usd += usd;
    used.calls += 1;
    *used.by_task.entry(task.to_owned()).or_default() += usd;
    store.write("ai-usage", &used).await
}

/// All the text of a reply.
pub fn text_of(content: &[Value]) -> String {
    content.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Source {
    pub title: String,
    pub url: String,
}

/// The web pages it cited, each once, in the order they came up.
pub fn sources_of(content: &[Value]) -> Vec<Source> {
    let mut out: Vec<Source> = Vec::new();
    let cited = content.iter().filter(|b| b["type"] == "text").filter_map(|b| b["citations"].as_array()).flatten();
    for c in cited.filter(|c| c["type"] == "web_search_result_location") {
        let Some(url) = c["url"].as_str().filter(|u| u.starts_with("https://") || u.starts_with("http://")) else {
            continue;
        };
        if out.iter().all(|s| s.url != url) {
            let host = || url.split('/').nth(2).unwrap_or(url).to_owned();
            out.push(Source { title: c["title"].as_str().map_or_else(host, str::to_owned), url: url.to_owned() });
        }
    }
    out.truncate(12);
    out
}
