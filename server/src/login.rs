//! Signing in with GitHub, for the one owner, and the list of who is signed in.
//!
//! The browser only ever talks to the website. It passes on two steps: `start`
//! gives the GitHub address to go to, and `finish` turns GitHub's one-time code
//! into a session. The list holds a fingerprint of each session, never the
//! session itself, and the website checks visitors against it
//! (`lib/desk/session.ts`).

use crate::ai::now_ms;
use crate::telegram::SITE;
use crate::web::App;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use bitcoin::hashes::{Hash, sha256};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use subtle::ConstantTimeEq;

const DOC: &str = "sessions";
pub const SESSION_SECONDS: i64 = 12 * 3600;
/// How long someone may take on GitHub's page.
const START_MS: i64 = 10 * 60_000;
/// Signing in again and again drops the oldest.
const MOST: usize = 10;

type Problem = Box<dyn std::error::Error + Send + Sync>;

/// What signing in needs. The secret comes from this program's environment, and
/// the two ids, which aren't secret, from the website's settings.
pub struct GitHub {
    pub client: String,
    pub secret: String,
    /// The number of the only account that may sign in. Names can change, numbers can't.
    pub owner: String,
    /// A pretend GitHub on this computer, for trying things out.
    pub test_host: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Session {
    /// SHA-256 of what the browser holds.
    pub id: String,
    pub github: String,
    pub until: i64,
}

/// Kept, locked, in the browser while its owner is on GitHub's page.
#[derive(Serialize, Deserialize)]
struct Started {
    login_state: String,
    verifier: String,
    until: i64,
}

#[derive(Serialize)]
pub struct Start {
    pub url: String,
    pub started: String,
}

#[derive(Deserialize)]
pub struct Finish {
    pub code: String,
    pub state: String,
    pub started: String,
}

#[derive(Debug, PartialEq)]
pub enum Finished {
    /// What the browser keeps.
    In(String),
    Refused(&'static str),
}

fn random() -> Result<String, Problem> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "no random numbers")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn fingerprint(session: &str) -> String {
    sha256::Hash::hash(session.as_bytes()).to_string()
}

impl GitHub {
    fn callback(&self) -> String {
        let site = if self.test_host.is_some() { "http://localhost:3001" } else { SITE };
        format!("{site}/api/auth/callback/github")
    }

    fn site(&self) -> &str {
        self.test_host.as_deref().unwrap_or("https://github.com")
    }

    fn api(&self) -> &str {
        self.test_host.as_deref().unwrap_or("https://api.github.com")
    }

    /// The account's number. The token is only used for this and then forgotten.
    async fn who(&self, http: &reqwest::Client, code: &str, verifier: &str) -> Result<String, Problem> {
        let form = [
            ("client_id", self.client.as_str()),
            ("client_secret", &self.secret),
            ("code", code),
            ("redirect_uri", &self.callback()),
            ("code_verifier", verifier),
        ];
        let ask = http.post(format!("{}/login/oauth/access_token", self.site()));
        let ask = ask.header("accept", "application/json").json(&std::collections::HashMap::from(form));
        let reply = ask.timeout(Duration::from_secs(10)).send().await.map_err(|_| "GitHub didn't answer")?;
        let reply: Value = reply.json().await.map_err(|_| "GitHub sent something unexpected")?;
        let Some(token) = reply["access_token"].as_str() else {
            // One of GitHub's fixed words, like "incorrect_client_credentials".
            let why =
                reply["error"].as_str().unwrap_or("no reason").chars().filter(|c| c.is_ascii_lowercase() || *c == '_');
            return Err(format!("GitHub refused the code: {}", why.take(60).collect::<String>()).into());
        };
        let ask = http.get(format!("{}/user", self.api())).bearer_auth(token).header("user-agent", "desk-server");
        let reply = ask.timeout(Duration::from_secs(10)).send().await.and_then(reqwest::Response::error_for_status);
        let user: Value = reply
            .map_err(|_| "GitHub didn't say who it is")?
            .json()
            .await
            .map_err(|_| "GitHub sent something unexpected")?;
        Ok(user["id"].as_u64().ok_or("GitHub sent no account number")?.to_string())
    }
}

pub fn start(app: &App, github: &GitHub) -> Result<Start, Problem> {
    let (state, verifier) = (random()?, random()?);
    let challenge = URL_SAFE_NO_PAD.encode(sha256::Hash::hash(verifier.as_bytes()).to_byte_array());
    let url = reqwest::Url::parse_with_params(
        &format!("{}/login/oauth/authorize", github.site()),
        [
            ("client_id", github.client.as_str()),
            ("redirect_uri", &github.callback()),
            ("state", &state),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ],
    )?;
    let started = Started { login_state: state, verifier, until: now_ms() + START_MS };
    Ok(Start { url: url.into(), started: app.store.lock(&started)? })
}

/// An error means something is broken. Someone who isn't the owner is `Refused`.
pub async fn finish(app: &App, github: &GitHub, x: &Finish) -> Result<Finished, Problem> {
    let Ok(started) = app.store.unlock::<Started>(&x.started) else {
        return Ok(Finished::Refused("it wasn't started here"));
    };
    if now_ms() >= started.until {
        return Ok(Finished::Refused("it took too long"));
    }
    if !bool::from(started.login_state.as_bytes().ct_eq(x.state.as_bytes())) {
        return Ok(Finished::Refused("it belongs to another sign-in"));
    }
    let who = github.who(&app.net.http, &x.code, &started.verifier).await?;
    if who != github.owner {
        return Ok(Finished::Refused("another account"));
    }
    let session = random()?;
    let new = Session { id: fingerprint(&session), github: who, until: now_ms() + SESSION_SECONDS * 1000 };
    change(app, |all| all.push(new)).await?;
    Ok(Finished::In(session))
}

pub async fn end(app: &App, session: &str) -> Result<(), Problem> {
    let id = fingerprint(session);
    change(app, |all| all.retain(|s| s.id != id)).await
}

/// One change at a time, and anything that ran out is dropped on the way.
async fn change(app: &App, how: impl FnOnce(&mut Vec<Session>)) -> Result<(), Problem> {
    let _one_at_a_time = app.signing_in.lock().await;
    let mut all: Vec<Session> = app.store.read(DOC).await?.unwrap_or_default();
    all.retain(|s| s.until > now_ms());
    how(&mut all);
    all.drain(..all.len().saturating_sub(MOST));
    Ok(app.store.write(DOC, &all).await?)
}
