//! Asian index levels read from the exchanges' own public quotes, for the Asia brief. Web search
//! kept missing the TAIEX, KOSPI and Hang Seng, so Claude gets these the way it gets the portfolio's numbers.

use crate::net::Net;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

const TWSE: &str = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_t00.tw&json=1&delay=0";
const NAVER: &str = "https://polling.finance.naver.com/api/realtime/domestic/index/KOSPI";
const NAVER_HSI: &str = "https://polling.finance.naver.com/api/realtime/worldstock/index/.HSI";
const FRESH: Duration = Duration::from_secs(60);

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexLevel {
    pub name: &'static str,
    pub level: f64,
    pub change: f64,
    pub change_pct: f64,
    /// Local time of the last trade, like "2026-12-22 11:32 Taipei".
    pub as_of: String,
    /// Whether the market is trading now, when the source says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub market_open: Option<bool>,
    pub source: &'static str,
}

/// A number the exchange sent as text, with thousands separators allowed.
fn number(v: &Value) -> Option<f64> {
    let n: f64 = v.as_str()?.replace(',', "").trim().parse().ok()?;
    n.is_finite().then_some(n)
}

/// Digits only, so nothing from the reply but a date and time reaches the prompt.
fn digits(v: &Value, len: usize) -> Option<&str> {
    v.as_str().filter(|s| s.len() == len && s.bytes().all(|b| b.is_ascii_digit()))
}

const fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// The TAIEX from the Taiwan Stock Exchange's quote: `z` is the last level, `y` the previous close.
/// Before the first trade of the day `z` is "-", and there is nothing to report yet.
pub fn taiex(body: &Value) -> Option<IndexLevel> {
    let q = body["msgArray"].as_array()?.iter().find(|q| q["c"] == "t00")?;
    let (level, previous) = (number(&q["z"])?, number(&q["y"])?);
    if level <= 0.0 || previous <= 0.0 {
        return None;
    }
    let (date, time) = (digits(&q["d"], 8)?, q["t"].as_str().filter(|t| t.len() == 8)?);
    if !time.bytes().all(|b| b.is_ascii_digit() || b == b':') {
        return None;
    }
    Some(IndexLevel {
        name: "TAIEX",
        level,
        change: round2(level - previous),
        change_pct: round2((level / previous - 1.0) * 100.0),
        as_of: format!("{}-{}-{} {} Taipei", &date[..4], &date[4..6], &date[6..], &time[..5]),
        market_open: None,
        source: "Taiwan Stock Exchange",
    })
}

/// KOSPI from Naver Finance's quote.
pub fn kospi(body: &Value) -> Option<IndexLevel> {
    naver(body, ("itemCode", "KOSPI"), "KOSPI", "Seoul")
}

/// The Hang Seng from Naver Finance's quote, which runs 15 minutes behind Hong Kong.
pub fn hang_seng(body: &Value) -> Option<IndexLevel> {
    naver(body, ("symbolCode", "HSI"), "Hang Seng", "Hong Kong")
}

/// Naver's quotes at home and abroad share a format, but name the index in different fields.
fn naver(body: &Value, (field, code): (&str, &str), name: &'static str, city: &str) -> Option<IndexLevel> {
    let q = body["datas"].as_array()?.iter().find(|q| q[field] == code)?;
    let level = number(&q["closePriceRaw"])?;
    let at = q["localTradedAt"].as_str()?;
    let at = at.get(..16).filter(|s| s.bytes().all(|b| b.is_ascii_digit() || b"-:T".contains(&b)))?;
    (level > 0.0).then(|| IndexLevel {
        name,
        level,
        change: number(&q["compareToPreviousClosePriceRaw"]).unwrap_or(0.0),
        change_pct: number(&q["fluctuationsRatioRaw"]).unwrap_or(0.0),
        as_of: format!("{} {city}", at.replace('T', " ")),
        market_open: q["marketStatus"].as_str().map(|s| s == "OPEN"),
        source: "Naver Finance",
    })
}

/// Whatever the sources give within a few seconds. One that fails is left out, and the brief
/// then searches for that index as before.
pub async fn asian(net: &Net) -> Vec<IndexLevel> {
    let ask = |url: &'static str, read: fn(&Value) -> Option<IndexLevel>, name: &'static str| async move {
        match tokio::time::timeout(Duration::from_secs(8), net.json::<Value>(url, &[], FRESH)).await {
            Ok(Ok(body)) => read(&body).or_else(|| {
                eprintln!("[indices] {name}: no level in the reply");
                None
            }),
            Ok(Err(e)) => {
                eprintln!("[indices] {name}: {e}");
                None
            }
            Err(_) => {
                eprintln!("[indices] {name}: took too long");
                None
            }
        }
    };
    let (t, k, h) =
        tokio::join!(ask(TWSE, taiex, "TAIEX"), ask(NAVER, kospi, "KOSPI"), ask(NAVER_HSI, hang_seng, "Hang Seng"));
    [t, k, h].into_iter().flatten().collect()
}
