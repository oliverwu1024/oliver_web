//! Saved conversations from the AI chat page. One without orders is deleted 12
//! hours after it began. One where the owner confirmed an order list is kept until
//! the owner deletes it, and can't be deleted while any of its orders is unfinished.

use crate::ai::Source;
use crate::buying;
use crate::chat::{self, Role, Turn};
use crate::context::cut;
use crate::store::StoreError;
use crate::web::App;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const DOC: &str = "chats";
/// How long a chat without orders is kept, from when it began.
pub const KEEP_MS: i64 = 12 * 3_600_000;
/// The most chats kept at once. The oldest without orders go first.
const MOST_CHATS: usize = 60;
/// The most messages one chat keeps. Claude only ever reads the last few.
const MOST_TURNS: usize = 80;

type Problem = Box<dyn std::error::Error + Send + Sync>;

/// One message, as the page shows it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Said {
    pub role: Role,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Source>,
    /// An order list Claude checked in this answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// The owner confirmed an order list here, so only the owner may delete it.
    #[serde(default)]
    pub ordered: bool,
    pub turns: Vec<Said>,
}

impl Chat {
    /// The ids of the order lists Claude checked in this chat.
    fn lists(&self) -> impl Iterator<Item = &str> {
        self.turns.iter().filter_map(|t| t.list.as_ref()?["id"].as_str())
    }

    fn expired(&self, now: i64) -> bool {
        !self.ordered && now - self.created_at > KEEP_MS
    }
}

async fn read(app: &App) -> Result<Vec<Chat>, StoreError> {
    Ok(app.store.read::<Option<Vec<Chat>>>(DOC).await?.flatten().unwrap_or_default())
}

/// The chats still kept, with the expired ones removed from the store.
async fn kept(app: &App, now: i64) -> Result<Vec<Chat>, StoreError> {
    let all = read(app).await?;
    if !all.iter().any(|c| c.expired(now)) {
        return Ok(all);
    }
    let prune = async {
        let mut all = read(app).await?;
        all.retain(|c| !c.expired(now));
        app.store.write(DOC, &all).await?;
        Ok(all)
    };
    app.store.with_lock("chats", prune).await
}

/// Whether any order from this chat's lists is still being sent or waiting to fill.
async fn unfinished(app: &App, chat: &Chat) -> Result<bool, StoreError> {
    let lists: Vec<&str> = chat.lists().collect();
    if lists.is_empty() {
        return Ok(false);
    }
    if buying::order_list(app).await?.is_some_and(|r| r.finished_at.is_none() && lists.contains(&r.id.as_str())) {
        return Ok(true);
    }
    let orders = buying::orders(app).await?;
    Ok(orders.iter().any(|o| o.is_open() && lists.iter().any(|l| o.id.starts_with(&format!("{l}-")))))
}

/// The list of chats for the side of the page, or one chat with its messages.
pub async fn page(app: &App, id: Option<&str>, now: i64) -> Result<Value, StoreError> {
    let all = kept(app, now).await?;
    if let Some(id) = id {
        return Ok(match all.into_iter().find(|c| c.id == id) {
            Some(c) => {
                let locked = c.ordered && unfinished(app, &c).await?;
                json!({ "chat": c, "locked": locked })
            }
            None => json!({ "chat": null }),
        });
    }
    let mut list = Vec::new();
    for c in &all {
        let locked = c.ordered && unfinished(app, c).await?;
        list.push(json!({
            "id": c.id, "title": c.title, "createdAt": c.created_at, "updatedAt": c.updated_at,
            "ordered": c.ordered, "locked": locked,
            "expiresAt": (!c.ordered).then_some(c.created_at + KEEP_MS),
        }));
    }
    Ok(json!({ "chats": list, "keepHours": KEEP_MS / 3_600_000 }))
}

fn title_of(question: &str) -> String {
    let first = question.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("New chat");
    let short = cut(first, 60);
    if short.len() < first.len() { format!("{}…", short.trim_end()) } else { short.to_owned() }
}

/// One question in a chat, a new one if `id` is empty. Saves the question and the answer together.
pub async fn send(app: &App, id: &str, question: &str, now: i64) -> Result<Value, Problem> {
    let question = cut(question.trim(), chat::MAX_QUESTION).to_owned();
    if question.is_empty() {
        return Ok(json!({ "ok": false, "message": "Ask a question first." }));
    }
    let all = kept(app, now).await?;
    let earlier = match id {
        "" => None,
        id => match all.iter().find(|c| c.id == id) {
            Some(c) => Some(c.clone()),
            None => return Ok(json!({ "ok": false, "message": "That chat has been deleted. Start a new one." })),
        },
    };
    let mut turns: Vec<Turn> =
        earlier.iter().flat_map(|c| &c.turns).map(|t| Turn { role: t.role, text: t.text.clone() }).collect();
    turns.push(Turn { role: Role::User, text: question.clone() });
    let answer = chat::ask(app, &turns, 0, true).await?;

    let save = async {
        let mut all = read(app).await?;
        let mut chat = match earlier {
            Some(c) => all.iter().find(|x| x.id == c.id).cloned().unwrap_or(c),
            None => Chat {
                id: crate::briefs::id().map_err(|_| StoreError::Shape)?,
                title: title_of(&question),
                created_at: now,
                updated_at: now,
                ordered: false,
                turns: Vec::new(),
            },
        };
        chat.turns.push(Said { role: Role::User, text: question.clone(), sources: Vec::new(), list: None });
        chat.turns.push(Said { role: Role::Assistant, text: answer.text, sources: answer.sources, list: answer.list });
        let over = chat.turns.len().saturating_sub(MOST_TURNS);
        chat.turns.drain(..over);
        chat.updated_at = now;
        all.retain(|c| c.id != chat.id);
        all.insert(0, chat.clone());
        // Too many: the oldest without orders go first. Ones with orders are only ever deleted by the owner.
        while all.len() > MOST_CHATS {
            match all.iter().rposition(|c| !c.ordered) {
                Some(i) => drop(all.remove(i)),
                None => break,
            }
        }
        app.store.write(DOC, &all).await?;
        Ok::<_, StoreError>(chat)
    };
    let chat = app.store.with_lock("chats", save).await?;
    Ok(json!({ "ok": true, "chat": chat }))
}

/// Deletes a chat the owner chose. Refused while any of its orders is unfinished.
pub async fn delete(app: &App, id: &str, now: i64) -> Result<Value, Problem> {
    let all = kept(app, now).await?;
    let Some(chat) = all.iter().find(|c| c.id == id) else {
        return Ok(json!({ "ok": false, "message": "That chat is already gone." }));
    };
    if chat.ordered && unfinished(app, chat).await? {
        return Ok(
            json!({ "ok": false, "message": "Its orders aren't all done yet. You can delete it once every order has filled, been skipped or been cancelled." }),
        );
    }
    let remove = async {
        let mut all = read(app).await?;
        all.retain(|c| c.id != id);
        app.store.write(DOC, &all).await
    };
    app.store.with_lock("chats", remove).await?;
    Ok(json!({ "ok": true, "message": "Deleted." }))
}

/// Marks the chat an order list came from as one with orders, so it is kept. Called by the owner's Confirm.
pub async fn mark_ordered(app: &App, list_id: &str) -> Result<(), StoreError> {
    let mark = async {
        let mut all = read(app).await?;
        let Some(chat) = all.iter_mut().find(|c| c.lists().any(|l| l == list_id)) else { return Ok(()) };
        if chat.ordered {
            return Ok(());
        }
        chat.ordered = true;
        app.store.write(DOC, &all).await
    };
    app.store.with_lock("chats", mark).await
}
