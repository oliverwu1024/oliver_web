//! Every answer recorded from the TypeScript version, reproduced here.

use desk_server::{alerts, allocation, boxes, journal, market::Candle, radar, risk, schedule, schwab};
use serde_json::{Value, json};
use std::collections::HashMap;

fn golden() -> Value {
    serde_json::from_str(include_str!("../fixtures/golden.json")).expect("fixtures/golden.json is valid")
}

/// Same shape and text, and numbers equal to within rounding in the last digits.
fn same(path: &str, want: &Value, got: &Value) {
    match (want, got) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (a.as_f64().unwrap_or(f64::NAN), b.as_f64().unwrap_or(f64::NAN));
            let room = 1e-9 * a.abs().max(b.abs()).max(1e-6);
            assert!((a - b).abs() <= room, "{path}: TypeScript says {a}, Rust says {b}");
        }
        (Value::Array(a), Value::Array(b)) => {
            assert_eq!(a.len(), b.len(), "{path}: different lengths\n{want}\n{got}");
            for (i, (a, b)) in a.iter().zip(b).enumerate() {
                same(&format!("{path}[{i}]"), a, b);
            }
        }
        (Value::Object(a), Value::Object(b)) => {
            assert!(a.keys().eq(b.keys()), "{path}: different fields\n{want}\n{got}");
            for (k, v) in a {
                same(&format!("{path}.{k}"), v, &b[k]);
            }
        }
        _ => assert_eq!(want, got, "{path}"),
    }
}

fn parse<T: serde::de::DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).expect("recorded input has the expected shape")
}

#[test]
fn dip_scores_levels_and_flags() {
    let g = golden();
    let all: HashMap<String, Vec<Candle>> = parse(&g["candles"]);
    assert!(all.len() > 7);
    for (name, candles) in all {
        same(&name, &g["radar"][&name], &json!(radar::radar(&candles)));
    }
}

#[test]
fn risk_of_a_mix() {
    let g = golden();
    for (i, case) in g["risk"].as_array().expect("cases").iter().enumerate() {
        let positions: Vec<risk::Position> = case["positions"]
            .as_array()
            .expect("positions")
            .iter()
            .map(|p| {
                let mut p = p.clone();
                let candles = p["series"].as_str().map(|s| g["candles"][s].clone());
                p["daily"] = candles.unwrap_or_else(|| json!([]));
                parse(&p)
            })
            .collect();
        same(&format!("mix {i}"), &case["report"], &json!(risk::report(&positions, g["now"].as_i64().expect("now"))));
    }
}

#[test]
fn plans_for_new_money() {
    for (i, case) in golden()["plans"].as_array().expect("cases").iter().enumerate() {
        let holdings: Vec<allocation::Holding> = parse(&case["positions"]);
        let targets: Vec<(String, f64)> = parse(&case["targets"]);
        let amount = case["amount"].as_f64().expect("amount");
        let lines = allocation::plan(amount, &holdings, &targets, case["tilt"] == true);
        same(&format!("plan {i}"), &case["lines"], &json!(lines));
        let spent: f64 = lines.iter().map(|l| l.amount_usd).sum();
        assert!(lines.is_empty() || (spent - amount).abs() < 1e-6, "plan {i} spends {spent} of {amount}");
    }
}

#[test]
fn average_costs() {
    for (i, case) in golden()["journals"].as_array().expect("cases").iter().enumerate() {
        let buys: Vec<journal::Buy> = parse(&case["buys"]);
        same(&format!("journal {i}"), &case["costs"], &json!(journal::cost_basis(&buys, &parse(&case["prices"]))));
    }
}

#[test]
fn opens_boxes_locked_by_typescript() {
    let b = &golden()["box"];
    let text = |k: &str| b[k].as_str().expect("text").to_owned();
    let key = boxes::Key::parse(&text("key")).expect("key");
    assert_eq!(key.open(&text("sealed")), Ok(text("plain")));
}

#[test]
fn boxes_refuse_wrong_keys_and_changes() {
    use base64::Engine;
    let key = |byte| boxes::Key::parse(&base64::engine::general_purpose::STANDARD.encode([byte; 32])).expect("key");
    let sealed = key(7).seal("private").expect("sealed");
    assert_eq!(key(7).open(&sealed).as_deref(), Ok("private"));
    assert_ne!(key(7).seal("private").expect("sealed"), sealed, "never the same box twice");
    assert_eq!(key(8).open(&sealed), Err(boxes::BoxError::Locked));
    let (start, data) = sealed.rsplit_once('.').expect("parts");
    let other = if data.starts_with('A') { "B" } else { "A" };
    assert!(key(7).open(&format!("{start}.{other}{}", &data[1..])).is_err());
    for bad in ["", "v2", "v1.a.b.c", "v2.a.b", "v2....", "v2.AAAA.AAAA.AAAA", "v2.a.b.c.d"] {
        assert_eq!(key(7).open(bad), Err(boxes::BoxError::Format), "{bad}");
    }
    assert!(boxes::Key::parse("c2hvcnQ=").is_err());
    assert_eq!(format!("{:?}", key(7)), "Key([hidden])");
}

/// Writes the box that `test/golden.test.ts` opens, if it isn't there yet.
#[test]
fn leaves_a_box_for_typescript() {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/rust-box.json");
    let (key, plain) = ("CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=", "from Rust: ₿ 🎈");
    if !std::path::Path::new(file).exists() {
        let sealed = boxes::Key::parse(key).expect("key").seal(plain).expect("sealed");
        std::fs::write(file, format!("{}\n", json!({ "key": key, "plain": plain, "sealed": sealed })))
            .expect("written");
    }
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(file).expect("readable")).expect("valid");
    let sealed = saved["sealed"].as_str().expect("text");
    assert_eq!(boxes::Key::parse(key).expect("key").open(sealed).as_deref(), Ok(plain));
}

#[test]
fn next_briefs_across_daylight_saving() {
    for case in golden()["briefs"].as_array().expect("cases") {
        let now = case["now"].as_i64().expect("time");
        same(&format!("briefs after {now}"), &case["next"], &json!(schedule::next_briefs(now, 8)));
    }
}

#[test]
fn saved_alert_settings() {
    for case in golden()["alerts"].as_array().expect("cases") {
        same(&format!("alerts {}", case["saved"]), &case["clean"], &json!(alerts::clean(&case["saved"])));
    }
}

#[test]
fn schwab_quotes() {
    let g = golden();
    same("quotes", &g["quotes"]["parsed"], &json!(schwab::parse_quotes(&g["quotes"]["body"])));
}
