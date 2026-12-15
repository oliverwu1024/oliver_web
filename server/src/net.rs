//! Reads public web addresses, and remembers the answers for a while.

use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, OnceCell};

#[derive(Clone, Debug, thiserror::Error)]
pub enum NetError {
    #[error("{0} didn't answer")]
    Silent(String),
    #[error("{0} responded {1}")]
    Status(String, u16),
    #[error("{0} sent something unexpected")]
    Shape(String),
}

type Answer = Arc<OnceCell<Result<Arc<str>, NetError>>>;

pub struct Net {
    pub http: reqwest::Client,
    cache: Mutex<HashMap<String, (Instant, Answer)>>,
}

fn host(url: &str) -> String {
    url.split('/').nth(2).unwrap_or("The address").to_owned()
}

impl Net {
    pub fn new() -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent("portfolio-dashboard")
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self { http, cache: Mutex::default() })
    }

    /// The reply as text. Asking again within `fresh` gives the same one, and two askers share one request.
    /// Keys belong in `headers`: addresses are remembered and can show up in logs.
    pub async fn text(&self, url: &str, headers: &[(&str, &str)], fresh: Duration) -> Result<Arc<str>, NetError> {
        let now = Instant::now();
        let answer = {
            let mut cache = self.cache.lock().await;
            cache.retain(|_, (until, _)| *until > now);
            cache.entry(url.to_owned()).or_insert_with(|| (now + fresh, Answer::default())).1.clone()
        };
        let result = answer.get_or_init(|| self.fetch(url, headers)).await.clone();
        if result.is_err() {
            // Failures aren't remembered, unless someone has already started a new request.
            let mut cache = self.cache.lock().await;
            if cache.get(url).is_some_and(|(_, a)| Arc::ptr_eq(a, &answer)) {
                cache.remove(url);
            }
        }
        result
    }

    async fn fetch(&self, url: &str, headers: &[(&str, &str)]) -> Result<Arc<str>, NetError> {
        let mut request = self.http.get(url);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let reply = request.send().await.map_err(|_| NetError::Silent(host(url)))?;
        if !reply.status().is_success() {
            return Err(NetError::Status(host(url), reply.status().as_u16()));
        }
        reply.text().await.map(Arc::from).map_err(|_| NetError::Shape(host(url)))
    }

    pub async fn json<T: DeserializeOwned>(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        fresh: Duration,
    ) -> Result<T, NetError> {
        let text = self.text(url, headers, fresh).await?;
        serde_json::from_str(&text).map_err(|_| NetError::Shape(host(url)))
    }
}
