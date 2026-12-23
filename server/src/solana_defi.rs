//! What a Solana wallet has lent, borrowed or put in pools. The money sits inside each app,
//! so the chain's own list of tokens doesn't show it. Solana Tracker reads the apps for us.

use crate::holdings::{Copy, Holding, Kind};
use crate::net::{Net, NetError};
use serde_json::Value;
use std::collections::HashSet;
use std::time::Duration;

const TRACKER: &str = "https://data.solanatracker.io";
const FRESH: Duration = Duration::from_secs(300);
/// The free plan allows 2,500 requests a month. Two wallets every hour take about 1,500.
const EVERY_MS: i64 = 3_600_000;
const PAGES: usize = 3;
/// Read straight from the chain already.
const NATIVE_STAKING: &str = "native-stake";

/// Where Solana Tracker is, and our key for it.
pub struct Tracker<'a> {
    net: &'a Net,
    key: &'a str,
    base: &'a str,
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

/// One page of positions. Rewards that haven't been claimed are listed with no value,
/// so they show up without adding to the total.
pub fn positions(label: &str, page: &Value) -> Vec<Holding> {
    let mut out = Vec::new();
    for p in page["positions"].as_array().into_iter().flatten() {
        if p["platform"].as_str() == Some(NATIVE_STAKING) {
            continue;
        }
        let category = p["category"].as_str().unwrap_or_default();
        let protocol = text(&p["name"]).or_else(|| text(&p["platform"]));
        let mut add = |asset: &Value, kind: Kind| {
            let mint = asset["mint"].as_str().unwrap_or_default();
            let token = &page["tokens"][mint];
            let symbol =
                text(&token["symbol"]).unwrap_or_else(|| format!("{}…", mint.chars().take(4).collect::<String>()));
            let usd = asset["usd"].as_f64().unwrap_or(0.0).abs();
            out.push(Holding {
                id: format!("{label}:{}:{}", p["id"].as_str().unwrap_or_default(), out.len()),
                name: text(&token["name"]).unwrap_or_else(|| symbol.clone()),
                symbol,
                icon_url: text(&token["image"]),
                chain: "solana".to_owned(),
                wallet_label: label.to_owned(),
                kind,
                protocol: protocol.clone(),
                quantity: asset["amount"].as_f64().unwrap_or(0.0),
                price: asset["priceUsd"].as_f64(),
                value: match kind {
                    Kind::Loan => -usd,
                    Kind::Reward => 0.0,
                    _ => usd,
                },
                change24h_abs: None,
                change24h_pct: None,
            });
        };
        for asset in p["assets"].as_array().into_iter().flatten() {
            add(
                asset,
                match (asset["role"].as_str(), category) {
                    (Some("borrowed"), _) => Kind::Loan,
                    (_, "rewards") => Kind::Reward,
                    (Some("staked"), _) | (_, "staking") => Kind::Staked,
                    _ => Kind::Deposit,
                },
            );
        }
        for reward in p["claimable"].as_array().into_iter().flatten() {
            add(reward, Kind::Reward);
        }
    }
    out
}

/// Every token in the pages of a wallet's token list. None if this doesn't look like one,
/// because a token missing from it is taken to stand for a deposit.
fn listed(pages: &[Value]) -> Option<HashSet<&str>> {
    let mut all = HashSet::new();
    for page in pages {
        all.extend(page["holdings"].as_array()?.iter().filter_map(|h| h["mint"].as_str()));
    }
    (!all.is_empty()).then_some(all)
}

impl<'a> Tracker<'a> {
    pub fn new(net: &'a Net, key: &'a str) -> Self {
        Self { net, key, base: TRACKER }
    }

    /// Every page of one list about a wallet.
    async fn pages(&self, address: &str, list: &str) -> Result<Vec<Value>, String> {
        // The address becomes part of the path, so only let through what an address looks like.
        if address.is_empty() || !address.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err("That isn't a wallet address".to_owned());
        }
        let first = format!("{}/v2/wallet/{address}/{list}?limit=500", self.base);
        let mut url = first.clone();
        let mut found = Vec::new();
        for _ in 0..PAGES {
            let page: Value = self.net.json(&url, &[("x-api-key", self.key)], FRESH).await.map_err(|e| match e {
                NetError::Status(_, 401 | 403) => "Solana Tracker refused the key".to_owned(),
                NetError::Status(_, 429) => "Solana Tracker's limit is reached".to_owned(),
                NetError::Status(_, code) => format!("Solana Tracker responded {code}"),
                other => other.to_string(),
            })?;
            let more = page["hasNextPage"].as_bool() == Some(true);
            let next = text(&page["nextCursor"]).filter(|_| more);
            found.push(page);
            let Some(next) = next else { return Ok(found) };
            let safe = next.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_=.".contains(&b));
            if !safe {
                break;
            }
            url = format!("{first}&cursor={next}");
        }
        Err(format!("Solana Tracker's list of {list} is too long"))
    }

    /// The wallet's positions: the saved ones if they are recent, or else new ones.
    /// `held` are the tokens we count in the wallet itself. The second answer says whether to save the first.
    /// A copy from time zero means they have never been read.
    pub async fn read(
        &self,
        label: &str,
        address: &str,
        held: &[&str],
        saved: Option<Copy>,
        keeps: bool,
        now: i64,
    ) -> (Copy, bool) {
        if let Some(copy) = saved.as_ref().filter(|c| !keeps || now - c.tried.unwrap_or(0) < EVERY_MS) {
            return (copy.clone(), false);
        }
        let before = Copy { tried: Some(now), ..saved.unwrap_or_default() };
        let found = match self.pages(address, "positions").await {
            Ok(pages) => pages.iter().flat_map(|p| positions(label, p)).collect::<Vec<_>>(),
            Err(e) => {
                eprintln!("[solana-defi] {e}");
                return (before, true);
            }
        };
        let mut copy = Copy { at: now, holdings: found, ..before };
        if copy.holdings.is_empty() {
            copy.receipts.clear();
        } else if held.iter().any(|m| !copy.plain.iter().any(|p| p == m)) {
            // Some apps hand out a token that stands for the deposit. Counting both would double it.
            // Their list of tokens leaves those out. It is only asked for when a token is new to us.
            match self.pages(address, "tokens").await {
                Ok(pages) => match listed(&pages) {
                    Some(listed) => {
                        let (plain, receipts) =
                            held.iter().map(|m| (*m).to_owned()).partition(|m| listed.contains(m.as_str()));
                        (copy.plain, copy.receipts) = (plain, receipts);
                    }
                    None => eprintln!("[solana-defi] Solana Tracker sent no tokens"),
                },
                Err(e) => eprintln!("[solana-defi] {e}"),
            }
        } else {
            copy.receipts.clear();
        }
        (copy, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::{Path, State};
    use axum::http::StatusCode;
    use axum::{Json, Router, routing::get};
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    const WALLET: &str = "CN8w8cuh87gZYjhpaPxbD78GTrBmUKmVysqgsC9uYu9i";

    /// In the shape of the examples in Solana Tracker's documentation.
    fn page() -> Value {
        let asset = |mint: &str, role: &str, amount: f64, price: f64| {
            let sign = if role == "borrowed" { -1.0 } else { 1.0 };
            json!({ "mint": mint, "role": role, "amount": amount, "priceUsd": price, "usd": amount * price * sign })
        };
        let position = |platform: &str, category: &str, name: &str, assets: Value, claimable: Value| {
            json!({ "id": format!("{platform}-{name}"), "platform": platform, "category": category, "name": name,
                "assets": assets, "claimable": claimable })
        };
        json!({
            "positions": [
                position("kamino", "lending", "Kamino Lend",
                    json!([asset("sol", "supplied", 10.0, 100.0), asset("usdc", "borrowed", 300.0, 1.0)]),
                    json!([{ "mint": "usdc", "amount": 5.0, "priceUsd": 1.0, "usd": 5.0 }])),
                position("orca", "liquidity", "Orca Whirlpool",
                    json!([asset("sol", "liquidity", 1.0, 100.0), asset("new", "liquidity", 50.0, 2.0)]), json!([])),
                position("native-stake", "staking", "Stake", json!([asset("sol", "staked", 7.0, 100.0)]), json!([])),
            ],
            "tokens": { "sol": { "name": "Solana", "symbol": "SOL" }, "usdc": { "name": "USD Coin", "symbol": "USDC" } },
            "nextCursor": null, "hasNextPage": false,
        })
    }

    #[test]
    fn loans_count_against_the_total_and_unclaimed_rewards_not_at_all() {
        let found = positions("Main", &page());
        let seen: Vec<_> = found.iter().map(|h| (h.symbol.as_str(), h.kind, h.value)).collect();
        let want = [
            ("SOL", Kind::Deposit, 1000.0),
            ("USDC", Kind::Loan, -300.0),
            ("USDC", Kind::Reward, 0.0),
            ("SOL", Kind::Deposit, 100.0),
            ("new…", Kind::Deposit, 100.0),
        ];
        assert_eq!(seen, want); // native staking isn't here: the chain has told us already
        assert!(found[2].unclaimed() && found[2].quantity == 5.0);
        assert_eq!(found[0].protocol.as_deref(), Some("Kamino Lend"));
        assert_eq!(found.iter().map(|h| h.value).sum::<f64>(), 900.0);
    }

    type Asked = Arc<Mutex<Vec<String>>>;

    /// A stand-in for Solana Tracker. `up` says whether it answers.
    async fn stand_in(up: bool) -> (String, Asked) {
        let asked = Asked::default();
        let reply = move |State(asked): State<Asked>, Path((wallet, list)): Path<(String, String)>| async move {
            assert_eq!(wallet, WALLET);
            asked.lock().expect("list").push(list.clone());
            match (up, list.as_str()) {
                (false, _) => Err(StatusCode::SERVICE_UNAVAILABLE),
                (_, "positions") => Ok(Json(page())),
                _ => Ok(Json(json!({ "holdings": [{ "mint": "jup" }], "hasNextPage": false }))),
            }
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("port");
        let base = format!("http://{}", listener.local_addr().expect("address"));
        let app = Router::new().route("/v2/wallet/{wallet}/{list}", get(reply)).with_state(asked.clone());
        tokio::spawn(axum::serve(listener, app).into_future());
        (base, asked)
    }

    #[tokio::test]
    async fn asks_once_an_hour_and_finds_tokens_that_stand_for_a_deposit() {
        let (base, asked) = stand_in(true).await;
        let net = Net::new().expect("client");
        let tracker = Tracker { net: &net, key: "k", base: &base };
        let now = 1_797_330_600_000;
        let (first, new) = tracker.read("Main", WALLET, &["jup", "receipt"], None, true, now).await;
        assert!(new);
        assert_eq!((first.at, first.holdings.len()), (now, 5));
        assert_eq!((&first.plain, &first.receipts), (&vec!["jup".to_owned()], &vec!["receipt".to_owned()]));
        assert_eq!(*asked.lock().expect("list"), ["positions", "tokens"]);

        let soon = now + EVERY_MS - 1;
        let (same, new) = tracker.read("Main", WALLET, &["jup"], Some(first.clone()), true, soon).await;
        assert!(!new && same.at == now);
        // Someone who can't save the answer uses the copy, however old.
        let (_, new) = tracker.read("Main", WALLET, &["jup"], Some(first.clone()), false, now + 9 * EVERY_MS).await;
        assert!(!new);
        assert_eq!(asked.lock().expect("list").len(), 2);

        // Later, with only known tokens, one question is enough.
        net.forget().await;
        let (later, new) = tracker.read("Main", WALLET, &["jup"], Some(first), true, now + EVERY_MS).await;
        assert!(new && later.at == now + EVERY_MS && later.receipts.is_empty());
        assert_eq!(asked.lock().expect("list").len(), 3);
    }

    #[tokio::test]
    async fn keeps_the_last_copy_when_it_fails_and_waits_before_asking_again() {
        let (base, asked) = stand_in(false).await;
        let net = Net::new().expect("client");
        let tracker = Tracker { net: &net, key: "k", base: &base };
        let now = 1_797_330_600_000;
        let old = Copy { at: now - 2 * EVERY_MS, holdings: positions("Main", &page()), ..Copy::default() };
        let (kept, new) = tracker.read("Main", WALLET, &[], Some(old.clone()), true, now).await;
        assert!(new);
        assert_eq!((kept.at, kept.tried, kept.holdings.len()), (old.at, Some(now), 5));
        // Never read at all: that must be possible to tell from having nothing.
        let (never, _) = tracker.read("Main", WALLET, &[], None, true, now).await;
        assert_eq!((never.at, never.tried), (0, Some(now)));
        let before = asked.lock().expect("list").len();
        tracker.read("Main", WALLET, &[], Some(never), true, now + 60_000).await;
        assert_eq!(asked.lock().expect("list").len(), before);
        assert!(tracker.pages("../other", "tokens").await.is_err());
    }
}
