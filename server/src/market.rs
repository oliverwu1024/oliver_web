//! Price bars.

use serde::{Deserialize, Serialize};

/// One bar. `t` is when it opened, in unix seconds (UTC).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Candle {
    pub t: i64,
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
    pub v: f64,
}

pub const DAY: i64 = 86_400;
pub const WEEK: i64 = 7 * DAY;
/// Weeks start on Monday at 00:00 UTC. The unix epoch was a Thursday.
pub const WEEK_OFFSET: i64 = 4 * DAY;

/// Merge consecutive bars into buckets of `seconds`, aligned to `offset`.
pub fn aggregate(candles: &[Candle], seconds: i64, offset: i64) -> Vec<Candle> {
    let mut out: Vec<Candle> = Vec::new();
    for c in candles {
        let bucket = (c.t - offset).div_euclid(seconds) * seconds + offset;
        match out.last_mut() {
            Some(cur) if cur.t == bucket => {
                cur.h = cur.h.max(c.h);
                cur.l = cur.l.min(c.l);
                cur.c = c.c;
                cur.v += c.v;
            }
            _ => out.push(Candle { t: bucket, ..*c }),
        }
    }
    out
}
