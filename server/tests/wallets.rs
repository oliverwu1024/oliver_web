//! The wallet code against answers recorded from the TypeScript version.

mod common;

use common::same;
use desk_server::bitcoin::{Account, BitcoinError, Scan, Seen};
use desk_server::holdings::{Point, Range, SolanaReplies, add_up, demo, parse_wallets, tidy, zerion_holdings};
use desk_server::hyperliquid as hl;
use serde_json::{Value, json};

fn golden() -> Value {
    serde_json::from_str(include_str!("../fixtures/wallets.json")).expect("fixtures/wallets.json is valid")
}

fn list(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

#[test]
fn wallets_on_ethereum_and_solana() {
    let g = golden();
    let mut all: Vec<_> = list(&g["zerion"]["pages"]).iter().flat_map(|p| zerion_holdings("Rabby", p)).collect();
    let s = &g["solana"];
    let replies = SolanaReplies {
        lamports: s["lamports"].as_f64().expect("balance"),
        staked: list(&s["stakes"]).iter().filter_map(|a| a["account"]["lamports"].as_f64()).sum(),
        tokens: list(&s["tokens"]),
    };
    all.extend(replies.holdings("Phantom", &list(&s["jupiter"])));
    same("holdings", &g["wallets"]["holdings"], &json!(tidy(all, None)));

    let line = list(&g["zerion"]["points"])
        .iter()
        .map(|p| Point { t: p[0].as_f64().expect("time") * 1000.0, v: p[1].as_f64().expect("value") })
        .collect();
    same("history", &g["wallets"]["history"], &json!(add_up(&[line, Vec::new()])));
}

#[test]
fn placeholder_holdings() {
    let g = golden();
    for (range, word) in [(Range::Day, "1d"), (Range::Year, "1y")] {
        let (want, got) = (&g["demo"][word], demo(range, 1_797_330_600_000));
        same("holdings", &want["holdings"], &json!(got.holdings));
        same("values", &want["values"], &json!(got.history.iter().map(|h| h.v).collect::<Vec<_>>()));
        same("sources", &want["sources"], &json!(got.sources));
        assert!(got.demo);
    }
}

/// Every address asked about, in order, and the balance found.
fn run(key: &str, used: &Value) -> Result<(Vec<String>, f64), BitcoinError> {
    let account = Account::parse(key)?;
    let mut scan = Scan::new(&account);
    let mut asked = Vec::new();
    while let Some(batch) = scan.next_batch()? {
        let seen = |a: &String| {
            let sats = used[a].as_i64();
            (a.clone(), Seen { sats: sats.unwrap_or(0), used: sats.is_some() })
        };
        scan.learn(&batch.iter().map(seen).collect())?;
        asked.extend(batch);
    }
    Ok((asked, scan.bitcoins()))
}

#[test]
fn bitcoin_addresses_from_every_kind_of_key() {
    for case in list(&golden()["bitcoin"]) {
        let key = case["key"].as_str().expect("key");
        match run(key, &case["used"]) {
            Ok((asked, btc)) => {
                same(key, &case["asked"], &json!(asked));
                same(key, &case["btc"], &json!(btc));
            }
            Err(e) => {
                assert!(case["btc"].is_null(), "{key}: {e}");
                assert_eq!(matches!(e, BitcoinError::PrivateKey), key.contains("prv"), "{key}: {e}");
            }
        }
    }
}

#[test]
fn the_trading_bot() {
    let g = golden();
    let (g, want) = (&g["hyperliquid"], &g["hyperliquid"]["want"]);
    let fills = hl::parse_fills(&g["fills"]).expect("fills");
    let trades = hl::trades_from(&fills);
    same("performance", &want["performance"], &json!(hl::parse_performance(&g["portfolio"]).expect("performance")));
    same("positions", &want["positions"], &json!(hl::parse_positions(&g["state"]).expect("positions")));
    same("fills", &want["fills"], &json!(fills));
    same("trades", &want["trades"], &json!(trades));
    same("stats", &want["stats"], &json!(hl::stats(&trades)));
    same("orders", &want["orders"], &json!(hl::parse_orders(&g["orders"]).expect("orders")));
    same("funding", &want["funding"], &json!(hl::funding_total(&g["funding"]).expect("funding")));
    assert!(hl::parse_fills(&json!([{ "px": "lots" }])).is_err());
}

#[test]
fn wallet_lists() {
    let read = |s: &str| parse_wallets(s).into_iter().map(|w| (w.label, w.address)).collect::<Vec<_>>();
    let pair = |a: &str, b: &str| (a.to_owned(), b.to_owned());
    assert_eq!(
        read(" Main : 0xa, 0xb ,,X:,a:b:0xc"),
        [pair("Main", "0xa"), pair("Wallet 2", "0xb"), pair("a:b", "0xc")]
    );
    assert!(read("").is_empty());
}
