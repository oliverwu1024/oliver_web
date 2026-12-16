//! The saved private documents: in Upstash in production, or in the same local
//! folder the website uses on a developer's computer. Everything is encrypted
//! before it leaves here. Whether anything can be saved depends on the Upstash
//! token: with a read-only one this program can't change a thing.

use crate::boxes::{BoxError, Key};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

pub enum Place {
    Upstash { url: String, token: String },
    Folder(PathBuf),
}

pub struct Store {
    place: Place,
    key: Key,
    http: reqwest::Client,
    writable: AtomicBool,
    /// Stands in for Upstash's one-time keys when working from a folder.
    claimed: Mutex<HashSet<String>>,
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("invalid document name")]
    Name,
    #[error("saved data couldn't be reached")]
    Unreachable,
    #[error(transparent)]
    Box(#[from] BoxError),
    #[error("someone else is changing this, try again")]
    Busy,
    #[error("saved data has an unexpected shape")]
    Shape,
}

impl Store {
    pub fn new(place: Place, key: Key) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self { place, key, http, writable: AtomicBool::new(false), claimed: Mutex::default() })
    }

    /// A document, or None if it was never saved.
    pub async fn read<T: DeserializeOwned>(&self, name: &str) -> Result<Option<T>, StoreError> {
        let Some(sealed) = self.sealed(name).await? else { return Ok(None) };
        let plain = self.key.open(&sealed)?;
        serde_json::from_str(&plain).map(Some).map_err(|_| StoreError::Shape)
    }

    /// Locks something for the browser to hold on to, which only `unlock` can read.
    pub fn lock<T: Serialize>(&self, value: &T) -> Result<String, StoreError> {
        let plain = serde_json::to_string(value).map_err(|_| StoreError::Shape)?;
        Ok(self.key.seal(&plain)?)
    }

    pub fn unlock<T: DeserializeOwned>(&self, sealed: &str) -> Result<T, StoreError> {
        serde_json::from_str(&self.key.open(sealed)?).map_err(|_| StoreError::Shape)
    }

    /// Finds out whether saving works, by saving something harmless that disappears again.
    pub async fn check_writable(&self) -> bool {
        let works = match &self.place {
            Place::Folder(dir) => dir.is_dir(),
            Place::Upstash { .. } => {
                self.command(&json!(["SET", "portfolio:once:write-check", 1, "EX", 60])).await.is_ok()
            }
        };
        self.writable.store(works, Ordering::Relaxed);
        works
    }

    /// What `check_writable` last found.
    pub fn writable(&self) -> bool {
        self.writable.load(Ordering::Relaxed)
    }

    /// Replaces a document.
    pub async fn write<T: Serialize>(&self, name: &str, value: &T) -> Result<(), StoreError> {
        let name = fine(name)?;
        let plain = serde_json::to_string(value).map_err(|_| StoreError::Shape)?;
        let sealed = self.key.seal(&plain)?;
        match &self.place {
            Place::Folder(dir) => {
                // Written beside it and then swapped in, so a reader never finds half a file.
                static SAVES: AtomicU64 = AtomicU64::new(0);
                let count = SAVES.fetch_add(1, Ordering::Relaxed);
                let draft = dir.join(format!("{name}.{}-{count}.tmp", std::process::id()));
                let saved = async {
                    tokio::fs::write(&draft, sealed).await?;
                    tokio::fs::rename(&draft, dir.join(format!("{name}.json"))).await
                };
                saved.await.map_err(|_| StoreError::Unreachable)
            }
            Place::Upstash { .. } => {
                self.command(&json!(["SET", format!("portfolio:{name}:v1"), sealed])).await.map(|_| ())
            }
        }
    }

    /// True for the first caller with this key, here or on the website, and false for everyone after.
    pub async fn claim_once(&self, key: &str, seconds: u32) -> Result<bool, StoreError> {
        match &self.place {
            Place::Folder(_) => Ok(self.claimed.lock().unwrap_or_else(PoisonError::into_inner).insert(key.to_owned())),
            Place::Upstash { .. } => {
                let reply =
                    self.command(&json!(["SET", format!("portfolio:once:{key}"), 1, "NX", "EX", seconds])).await?;
                Ok(reply == "OK")
            }
        }
    }

    /// Runs `work` while nobody else, here or on the website, holds the same lock, so two
    /// changes can't overwrite each other. It's the lock in `lib/portfolio/once.ts`, which
    /// opens by itself after ten seconds: keep the work short.
    pub async fn with_lock<T, E: From<StoreError>>(
        &self,
        name: &str,
        work: impl Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        const LASTS_MS: u64 = 10_000;
        let key = format!("portfolio:lock:{name}");
        let mut mine = [0u8; 16];
        getrandom::fill(&mut mine).map_err(|_| StoreError::Busy)?;
        let mine: String = mine.iter().map(|b| format!("{b:02x}")).collect();
        let until = tokio::time::Instant::now() + Duration::from_millis(LASTS_MS);
        loop {
            let got = match &self.place {
                Place::Folder(_) => self.claimed.lock().unwrap_or_else(PoisonError::into_inner).insert(key.clone()),
                Place::Upstash { .. } => self.command(&json!(["SET", key, mine, "NX", "PX", LASTS_MS])).await? == "OK",
            };
            if got {
                break;
            }
            if tokio::time::Instant::now() > until {
                return Err(StoreError::Busy.into());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let done = work.await;
        match &self.place {
            Place::Folder(_) => {
                self.claimed.lock().unwrap_or_else(PoisonError::into_inner).remove(&key);
            }
            Place::Upstash { .. } => {
                // Only if it's still ours. If this fails, it opens by itself.
                const RELEASE: &str =
                    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
                let _ = self.command(&json!(["EVAL", RELEASE, 1, key, mine])).await;
            }
        }
        done
    }

    /// True for the real storage, false for a folder on a developer's computer.
    pub fn is_real(&self) -> bool {
        matches!(self.place, Place::Upstash { .. })
    }

    /// One Redis command. An error never includes the address or the token.
    async fn command(&self, command: &Value) -> Result<Value, StoreError> {
        let Place::Upstash { url, token } = &self.place else { return Err(StoreError::Unreachable) };
        let reply = self.http.post(url).bearer_auth(token).json(command).send().await;
        let reply = reply.and_then(reqwest::Response::error_for_status).map_err(|_| StoreError::Unreachable)?;
        let mut body: Value = reply.json().await.map_err(|_| StoreError::Unreachable)?;
        if body.get("error").is_some() {
            return Err(StoreError::Unreachable);
        }
        body.get_mut("result").map(Value::take).ok_or(StoreError::Unreachable)
    }

    /// The document as it is stored, still encrypted.
    pub async fn sealed(&self, name: &str) -> Result<Option<String>, StoreError> {
        let name = fine(name)?;
        match &self.place {
            Place::Folder(dir) => match tokio::fs::read_to_string(dir.join(format!("{name}.json"))).await {
                Ok(s) => Ok(Some(s)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(_) => Err(StoreError::Unreachable),
            },
            Place::Upstash { .. } => match self.command(&json!(["GET", format!("portfolio:{name}:v1")])).await? {
                Value::Null => Ok(None),
                Value::String(s) => Ok(Some(s)),
                _ => Err(StoreError::Shape),
            },
        }
    }
}

/// Anything that could leave the folder, or our part of the storage, is refused.
fn fine(name: &str) -> Result<&str, StoreError> {
    let ok = name.starts_with(|c: char| c.is_ascii_lowercase())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    if ok { Ok(name) } else { Err(StoreError::Name) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=";

    #[tokio::test]
    async fn reads_what_was_saved_and_refuses_odd_names() {
        let dir = std::env::temp_dir().join(format!("desk-server-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("folder");
        let sealed = Key::parse(KEY).expect("key").seal("[1,2]").expect("sealed");
        std::fs::write(dir.join("numbers.json"), sealed).expect("written");
        let store = Store::new(Place::Folder(dir.clone()), Key::parse(KEY).expect("key")).expect("store");
        assert_eq!(store.read::<Vec<u8>>("numbers").await.expect("read"), Some(vec![1, 2]));
        assert_eq!(store.read::<Vec<u8>>("missing").await.expect("read"), None);
        assert!(matches!(store.read::<String>("numbers").await, Err(StoreError::Shape)));
        for bad in ["../numbers", "/etc/passwd", "", "A", "a/b"] {
            assert!(matches!(store.read::<Vec<u8>>(bad).await, Err(StoreError::Name)), "{bad}");
            assert!(matches!(store.write(bad, &1).await, Err(StoreError::Name)), "{bad}");
        }
        assert!(!store.writable() && store.check_writable().await && store.writable());
        store.write("numbers", &[3]).await.expect("saved");
        assert_eq!(store.read::<Vec<u8>>("numbers").await.expect("read"), Some(vec![3]));
        assert!(!std::fs::read_to_string(dir.join("numbers.json")).expect("file").contains("[3]"));
        assert_eq!(
            (store.claim_once("a", 9).await.ok(), store.claim_once("a", 9).await.ok()),
            (Some(true), Some(false))
        );
        std::fs::remove_dir_all(dir).expect("cleaned up");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_reader_never_sees_a_half_saved_file() {
        let dir = std::env::temp_dir().join(format!("desk-server-half-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("folder");
        let store = Store::new(Place::Folder(dir.clone()), Key::parse(KEY).expect("key")).expect("store");
        let store = std::sync::Arc::new(store);
        store.write("numbers", &vec![0; 5_000]).await.expect("saved");
        let readers: Vec<_> = (0..3)
            .map(|_| {
                let store = store.clone();
                tokio::spawn(async move {
                    for _ in 0..300 {
                        assert!(store.read::<Vec<u32>>("numbers").await.expect("whole").is_some());
                    }
                })
            })
            .collect();
        while readers.iter().any(|r| !r.is_finished()) {
            store.write("numbers", &vec![1; 5_000]).await.expect("saved");
        }
        for r in readers {
            r.await.expect("every read was whole");
        }
        assert_eq!(std::fs::read_dir(&dir).expect("folder").count(), 1, "nothing left behind");
        std::fs::remove_dir_all(dir).expect("cleaned up");
    }
}
