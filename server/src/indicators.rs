//! Technical indicators. Every series lines up with its input bar for bar, and
//! `None` marks the first bars, where there isn't enough history yet.
//!
//! Only what the server itself needs: the chart draws the rest in the browser.

use crate::market::Candle;

pub type Series = Vec<Option<f64>>;

pub fn closes(c: &[Candle]) -> Vec<f64> {
    c.iter().map(|x| x.c).collect()
}

/// The last value there is.
pub fn last(s: &[Option<f64>]) -> Option<f64> {
    s.iter().rev().find_map(|v| *v)
}

/// Simple moving average.
pub fn sma(values: &[f64], n: usize) -> Series {
    let mut sum = 0.0;
    (0..values.len())
        .map(|i| {
            sum += values[i];
            if i >= n {
                sum -= values[i - n];
            }
            (i + 1 >= n).then(|| sum / n as f64)
        })
        .collect()
}

/// Wilder's smoothing, started with a simple average of the first `n` values.
fn wilder(values: &[Option<f64>], n: usize) -> Series {
    let mut prev: Option<f64> = None;
    let (mut seed, mut seeds) = (0.0, 0);
    values
        .iter()
        .map(|v| {
            let v = (*v)?;
            match prev {
                Some(p) => prev = Some((p * (n as f64 - 1.0) + v) / n as f64),
                None => {
                    seed += v;
                    seeds += 1;
                    if seeds == n {
                        prev = Some(seed / n as f64);
                    }
                }
            }
            prev
        })
        .collect()
}

/// Wilder's RSI.
pub fn rsi(values: &[f64], n: usize) -> Series {
    let moves = |up: bool| -> Series {
        (0..values.len())
            .map(|i| {
                let change = values[i] - values[i.checked_sub(1)?];
                Some(if up { change } else { -change }.max(0.0))
            })
            .collect()
    };
    let (gains, losses) = (wilder(&moves(true), n), wilder(&moves(false), n));
    gains
        .iter()
        .zip(&losses)
        .map(|(g, l)| {
            let (g, l) = ((*g)?, (*l)?);
            Some(match (g == 0.0, l == 0.0) {
                (true, true) => 50.0,
                (false, true) => 100.0,
                _ => 100.0 - 100.0 / (1.0 + g / l),
            })
        })
        .collect()
}

pub struct Bollinger {
    pub lower: Series,
    /// Where the price sits between the bands: 0 at the lower one, 1 at the upper.
    pub percent_b: Series,
}

pub fn bollinger(values: &[f64], n: usize, mult: f64) -> Bollinger {
    let mut lower = Vec::with_capacity(values.len());
    let mut percent_b = Vec::with_capacity(values.len());
    for (i, mean) in sma(values, n).into_iter().enumerate() {
        let Some(m) = mean else {
            lower.push(None);
            percent_b.push(None);
            continue;
        };
        let squares: f64 = values[i + 1 - n..=i].iter().map(|v| (v - m).powi(2)).sum();
        let sd = (squares / n as f64).sqrt(); // of the whole population, as Bollinger defined it
        let (up, low) = (m + mult * sd, m - mult * sd);
        let width = up - low;
        lower.push(Some(low));
        percent_b.push(Some(if width == 0.0 { 0.5 } else { (values[i] - low) / width }));
    }
    Bollinger { lower, percent_b }
}

fn true_range(c: &[Candle]) -> Vec<f64> {
    (0..c.len())
        .map(|i| {
            let range = c[i].h - c[i].l;
            match i.checked_sub(1) {
                None => range,
                Some(p) => range.max((c[i].h - c[p].c).abs()).max((c[i].l - c[p].c).abs()),
            }
        })
        .collect()
}

/// Wilder's average true range.
pub fn atr(c: &[Candle], n: usize) -> Series {
    wilder(&true_range(c).into_iter().map(Some).collect::<Series>(), n)
}

pub struct Adx {
    pub adx: Series,
    pub plus_di: Series,
    pub minus_di: Series,
}

/// How strong a trend is, and which way it points.
pub fn adx(c: &[Candle], n: usize) -> Adx {
    let directional = |up: bool| -> Series {
        (0..c.len())
            .map(|i| {
                let p = i.checked_sub(1)?;
                let (rise, fall) = (c[i].h - c[p].h, c[p].l - c[i].l);
                let (this, other) = if up { (rise, fall) } else { (fall, rise) };
                Some(if this > other && this > 0.0 { this } else { 0.0 })
            })
            .collect()
    };
    let mut ranges: Series = true_range(c).into_iter().map(Some).collect();
    if let Some(first) = ranges.first_mut() {
        *first = None;
    }
    let range = wilder(&ranges, n);
    let di = |up: bool| -> Series {
        wilder(&directional(up), n)
            .iter()
            .zip(&range)
            .map(|(d, t)| match (d, t) {
                (Some(d), Some(t)) if *t != 0.0 => Some(100.0 * d / t),
                _ => None,
            })
            .collect()
    };
    let (plus_di, minus_di) = (di(true), di(false));
    let dx: Series = plus_di
        .iter()
        .zip(&minus_di)
        .map(|(p, m)| {
            let (p, m) = ((*p)?, (*m)?);
            Some(if p + m == 0.0 { 0.0 } else { 100.0 * (p - m).abs() / (p + m) })
        })
        .collect();
    Adx { adx: wilder(&dx, n), plus_di, minus_di }
}

pub const FIB_RATIOS: [f64; 7] = [0.0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0];

/// Retracement prices, with their ratios, of the widest swing in the last `lookback` bars.
pub fn fibonacci(c: &[Candle], lookback: usize) -> Option<Vec<(f64, f64)>> {
    let win = &c[c.len().saturating_sub(lookback)..];
    if win.len() < 2 {
        return None;
    }
    let (mut hi, mut lo) = (0, 0);
    for (i, x) in win.iter().enumerate() {
        if x.h > win[hi].h {
            hi = i;
        }
        if x.l < win[lo].l {
            lo = i;
        }
    }
    let (high, low) = (win[hi].h, win[lo].l);
    Some(
        FIB_RATIOS
            .iter()
            .map(|r| (*r, if lo < hi { high - (high - low) * r } else { low + (high - low) * r }))
            .collect(),
    )
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Level {
    pub price: f64,
    pub touches: u32,
}

/// Prices where the market turned before, lowest first. A turn is a bar whose
/// low (or high) is the furthest of the `k` bars either side. Turns within
/// `tolerance` of each other count as one level.
fn turning_points(c: &[Candle], k: usize, tolerance: f64) -> Vec<Level> {
    if c.len() <= 2 * k {
        return Vec::new();
    }
    let mut turns: Vec<f64> = Vec::new();
    for i in k..c.len() - k {
        let win = &c[i - k..=i + k];
        if win.iter().all(|x| c[i].l <= x.l) {
            turns.push(c[i].l);
        }
        if win.iter().all(|x| c[i].h >= x.h) {
            turns.push(c[i].h);
        }
    }
    turns.sort_by(f64::total_cmp);

    let mut groups: Vec<(f64, u32)> = Vec::new(); // sum, count
    for price in turns {
        match groups.last_mut() {
            Some((sum, n)) if (price - *sum / f64::from(*n)).abs() / (*sum / f64::from(*n)) <= tolerance => {
                *sum += price;
                *n += 1;
            }
            _ => groups.push((price, 1)),
        }
    }
    groups.into_iter().map(|(sum, n)| Level { price: sum / f64::from(n), touches: n }).collect()
}

/// Levels at or below the latest close, nearest first.
pub fn supports(c: &[Candle], k: usize, tolerance: f64, max: usize) -> Vec<Level> {
    let Some(latest) = c.last() else { return Vec::new() };
    turning_points(c, k, tolerance).into_iter().rev().filter(|l| l.price <= latest.c).take(max).collect()
}

/// The nearest level above the latest close.
pub fn resistance(c: &[Candle], k: usize, tolerance: f64) -> Option<Level> {
    let latest = c.last()?;
    turning_points(c, k, tolerance).into_iter().find(|l| l.price > latest.c)
}
