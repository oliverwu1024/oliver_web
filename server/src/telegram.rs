//! Messages to the owner's Telegram, and only ever to the owner.

use regex::{Captures, Regex};
use reqwest::multipart::{Form, Part};
use serde_json::{Value, json};
use std::sync::LazyLock;
use std::time::Duration;

pub const SITE: &str = "https://oliverwu1024.dev";
/// Telegram allows 4096. The formatting added later needs some of that.
const MOST: usize = 3_500;

pub struct Telegram {
    http: reqwest::Client,
    token: String,
    owner: String,
    /// Where Telegram is. Only tests change it.
    pub host: String,
}

/// Never includes the address, which contains the bot's token.
#[derive(Debug, thiserror::Error)]
pub enum TelegramError {
    #[error("Telegram {method}: network error")]
    Network { method: &'static str },
    #[error("Telegram {code}: {reason}")]
    Refused { code: u16, reason: String },
}

/// A button under the message that opens a page of the site.
pub struct Link {
    pub text: &'static str,
    pub path: &'static str,
}

impl Telegram {
    /// None unless the owner's id is a plain number. In a private chat, the chat has the same id.
    pub fn new(http: reqwest::Client, token: String, owner: String) -> Option<Self> {
        let ok = !owner.is_empty() && owner.bytes().all(|b| b.is_ascii_digit());
        ok.then(|| Self { http, token, owner, host: "https://api.telegram.org".into() })
    }

    pub fn owner(&self) -> &str {
        &self.owner
    }

    /// Shows "typing…" for as long as it runs. Telegram clears it after five seconds.
    pub async fn typing(&self) {
        loop {
            let _ = self.call("sendChatAction", &json!({ "chat_id": self.owner, "action": "typing" })).await;
            tokio::time::sleep(Duration::from_millis(4_500)).await;
        }
    }

    pub async fn send_file(&self, name: &str, content: String, caption: &str) -> Result<(), TelegramError> {
        const METHOD: &str = "sendDocument";
        let network = |_| TelegramError::Network { method: METHOD };
        let file = Part::text(content).file_name(name.to_owned()).mime_str("application/json").map_err(network)?;
        let form = Form::new()
            .text("chat_id", self.owner.clone())
            .text("caption", caption.to_owned())
            .text("disable_notification", "true")
            .part("document", file);
        let url = format!("{}/bot{}/{METHOD}", self.host, self.token);
        let request = self.http.post(url).multipart(form).timeout(Duration::from_secs(60));
        let reply = request.send().await.map_err(network)?;
        if reply.status().is_success() {
            return Ok(());
        }
        Err(TelegramError::Refused { code: reply.status().as_u16(), reason: "the file wasn't accepted".into() })
    }

    pub async fn call(&self, method: &'static str, body: &Value) -> Result<(), TelegramError> {
        let url = format!("{}/bot{}/{method}", self.host, self.token);
        let request = self.http.post(url).json(body).timeout(Duration::from_secs(15));
        let reply = request.send().await.map_err(|_| TelegramError::Network { method })?;
        if reply.status().is_success() {
            return Ok(());
        }
        let code = reply.status().as_u16();
        let said: Value = reply.json().await.unwrap_or_default();
        let reason = said["description"].as_str().unwrap_or("request failed").to_owned();
        Err(TelegramError::Refused { code, reason })
    }

    /// Simple markdown, in as many messages as it needs. The last one gets the button.
    pub async fn send(&self, markdown: &str, silent: bool, link: Option<Link>) -> Result<(), TelegramError> {
        let parts = split(markdown, MOST);
        for (i, part) in parts.iter().enumerate() {
            let mut message = json!({
                "chat_id": self.owner, "disable_notification": silent, "link_preview_options": { "is_disabled": true },
            });
            if let Some(l) = link.as_ref().filter(|_| i + 1 == parts.len()) {
                let button = json!({ "text": l.text, "url": format!("{SITE}{}", l.path) });
                message["reply_markup"] = json!({ "inline_keyboard": [[button]] });
            }
            let mut styled = message.clone();
            styled["text"] = html(part).into();
            styled["parse_mode"] = "HTML".into();
            match self.call("sendMessage", &styled).await {
                // It didn't like the formatting, so send it plain.
                Err(TelegramError::Refused { code: 400, .. }) => {
                    message["text"] = part.as_str().into();
                    self.call("sendMessage", &message).await?;
                }
                other => other?,
            }
        }
        Ok(())
    }
}

#[expect(clippy::unwrap_used, reason = "fixed patterns, and a test runs them all")]
fn pattern(p: &str) -> Regex {
    Regex::new(p).unwrap()
}

/// Our simple markdown as the little HTML Telegram accepts. Everything else is escaped.
pub fn html(markdown: &str) -> String {
    static HEADING: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\s*#{1,6}\s+(.*)$"));
    static BULLET: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(\s*)[-*]\s+"));
    static LINK: LazyLock<Regex> = LazyLock::new(|| pattern(r"\[([^\]]+)\]\((https?://[^\s)]+)\)"));
    static BOLD: LazyLock<Regex> = LazyLock::new(|| pattern(r"\*\*(.+?)\*\*"));
    static CODE: LazyLock<Regex> = LazyLock::new(|| pattern(r"`([^`]+)`"));
    let line = |raw: &str| {
        let plain = match HEADING.captures(raw) {
            Some(h) => format!("**{}**", h[1].replace("**", "")),
            None => BULLET.replace(raw, |c: &Captures| format!("{}• ", &c[1])).into_owned(),
        };
        let safe = plain.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
        let safe = LINK.replace_all(&safe, r#"<a href="$2">$1</a>"#);
        let safe = BOLD.replace_all(&safe, "<b>$1</b>");
        CODE.replace_all(&safe, "<code>$1</code>").into_owned()
    };
    markdown.split('\n').map(line).collect::<Vec<_>>().join("\n")
}

/// Splits at line breaks where it can. Happens before formatting, so a tag is never cut in half.
/// Telegram counts like JavaScript does, where most emoji are two long.
pub fn split(text: &str, most: usize) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    let (mut part, mut size) = (String::new(), 0);
    let mut put = |piece: &str, long: usize| {
        if !part.is_empty() && size + 1 + long > most {
            parts.push(std::mem::take(&mut part));
            size = 0;
        }
        if !part.is_empty() {
            part.push('\n');
            size += 1;
        }
        part.push_str(piece);
        size += long;
    };
    for line in text.split('\n') {
        let (mut piece, mut long) = (String::new(), 0);
        for c in line.chars() {
            if long + c.len_utf16() > most {
                put(&piece, long);
                piece.clear();
                long = 0;
            }
            piece.push(c);
            long += c.len_utf16();
        }
        put(&piece, long);
    }
    if !part.trim().is_empty() {
        parts.push(part);
    }
    parts
}
