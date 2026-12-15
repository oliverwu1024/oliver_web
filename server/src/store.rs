//! Reads the saved private documents: from Upstash in production, or from the
//! same local folder the website uses on a developer's computer. Everything
//! there is encrypted. This part can't write.

use crate::boxes::{BoxError, Key};
use serde::de::DeserializeOwned;
use std::path::PathBuf;
use std::time::Duration;

pub enum Place {
    Upstash { url: String, token: String },
    Folder(PathBuf),
}

pub struct Store {
    place: Place,
    key: Key,
    http: reqwest::Client,
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("invalid document name")]
    Name,
    #[error("saved data couldn't be reached")]
    Unreachable,
    #[error(transparent)]
    Box(#[from] BoxError),
    #[error("saved data has an unexpected shape")]
    Shape,
}

impl Store {
    pub fn new(place: Place, key: Key) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self { place, key, http })
    }

    /// A document, or None if it was never saved.
    pub async fn read<T: DeserializeOwned>(&self, name: &str) -> Result<Option<T>, StoreError> {
        let Some(sealed) = self.sealed(name).await? else { return Ok(None) };
        let plain = self.key.open(&sealed)?;
        serde_json::from_str(&plain).map(Some).map_err(|_| StoreError::Shape)
    }

    async fn sealed(&self, name: &str) -> Result<Option<String>, StoreError> {
        let fine = name.starts_with(|c: char| c.is_ascii_lowercase())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
        if !fine {
            return Err(StoreError::Name);
        }
        match &self.place {
            Place::Folder(dir) => match tokio::fs::read_to_string(dir.join(format!("{name}.json"))).await {
                Ok(s) => Ok(Some(s)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(_) => Err(StoreError::Unreachable),
            },
            Place::Upstash { url, token } => {
                #[derive(serde::Deserialize)]
                struct Reply {
                    result: Option<String>,
                }
                let request = self.http.post(url).bearer_auth(token).json(&["GET", &format!("portfolio:{name}:v1")]);
                let reply = request.send().await.and_then(reqwest::Response::error_for_status);
                let reply: Reply =
                    reply.map_err(|_| StoreError::Unreachable)?.json().await.map_err(|_| StoreError::Unreachable)?;
                Ok(reply.result)
            }
        }
    }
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
        }
        std::fs::remove_dir_all(dir).expect("cleaned up");
    }
}
