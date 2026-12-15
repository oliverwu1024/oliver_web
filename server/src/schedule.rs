//! When the briefs are written, the same times as `worker/schedule.mjs`.
//! Each is anchored to the clock of its own market, so daylight saving needs no handling.

use crate::text::money;
use jiff::tz::TimeZone;
use serde::Serialize;

struct Job {
    name: &'static str,
    zone: &'static str,
    at: (i8, i8),
    /// Sunday is 0. Empty means every day.
    days: &'static [i8],
    day_of_month: Option<i8>,
}

const WEEKDAYS: &[i8] = &[1, 2, 3, 4, 5];

const fn weekly(name: &'static str, zone: &'static str, at: (i8, i8), days: &'static [i8]) -> Job {
    Job { name, zone, at, days, day_of_month: None }
}

const BRIEFS: [Job; 7] = [
    weekly("US close", "America/New_York", (16, 30), WEEKDAYS),
    weekly("Asia session", "Asia/Tokyo", (10, 30), WEEKDAYS),
    weekly("US pre-market", "America/New_York", (8, 30), WEEKDAYS),
    weekly("Weekend crypto", "Australia/Melbourne", (9, 0), &[0, 6]),
    weekly("Week ahead", "Australia/Melbourne", (8, 30), &[1]),
    weekly("Weekly review", "Australia/Melbourne", (18, 0), &[0]),
    Job { name: "Monthly report", zone: "Australia/Melbourne", at: (18, 0), days: &[], day_of_month: Some(1) },
];

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Event {
    /// Unix milliseconds.
    pub t: i64,
    pub kind: &'static str,
    pub text: String,
}

const HALF_HOUR: i64 = 30 * 60_000;

/// The next few briefs after `now` (unix milliseconds). All of them run on the hour or half hour.
pub fn next_briefs(now: i64, count: usize) -> Vec<Event> {
    let zones: Vec<Option<TimeZone>> = BRIEFS.iter().map(|b| TimeZone::get(b.zone).ok()).collect();
    let first = (now.div_euclid(HALF_HOUR) + 1) * HALF_HOUR;
    let mut out = Vec::new();
    for t in (0..8 * 48).map(|i| first + i * HALF_HOUR) {
        if out.len() >= count {
            break;
        }
        let Ok(moment) = jiff::Timestamp::from_millisecond(t) else { break };
        for (b, zone) in BRIEFS.iter().zip(&zones) {
            let Some(zone) = zone else { continue };
            let local = moment.to_zoned_datetime(zone.clone());
            let due = (local.hour(), local.minute()) == b.at
                && (b.days.is_empty() || b.days.contains(&local.weekday().to_sunday_zero_offset()))
                && b.day_of_month.is_none_or(|d| d == local.day());
            if due {
                out.push(Event { t, kind: "brief", text: format!("{} brief", b.name) });
            }
        }
    }
    out.truncate(count);
    out
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    symbol: String,
    by: String,
    size: f64,
    limit_usd: Option<f64>,
    run_at: i64,
}

/// An order waiting for its time, as it was saved.
#[derive(serde::Deserialize)]
pub struct Waiting {
    draft: Draft,
}

impl Waiting {
    fn event(&self) -> Event {
        let d = &self.draft;
        let what = if d.by == "usd" { format!("{} of", money(d.size)) } else { d.size.to_string() };
        let at_most = d.limit_usd.map(|l| format!(" at {} or less", money(l))).unwrap_or_default();
        Event { t: d.run_at, kind: "order", text: format!("Buy {what} {}{at_most}", d.symbol) }
    }
}

/// The next few things that will happen on their own.
pub fn coming_up(now: i64, orders: &[Waiting], sign_in_expires: Option<i64>) -> Vec<Event> {
    const NOTICE: i64 = 3 * 86_400_000;
    let mut out = next_briefs(now, 3);
    out.extend(orders.iter().map(Waiting::event));
    if let Some(t) = sign_in_expires.filter(|t| *t > now && *t - now < NOTICE) {
        out.push(Event { t, kind: "signin", text: "Schwab sign-in runs out".to_owned() });
    }
    out.sort_by_key(|e| e.t);
    out.truncate(6);
    out
}

/// Today in Melbourne, like 2026-12-16.
pub fn melbourne_date(now: i64) -> String {
    let zoned = jiff::Timestamp::from_millisecond(now).ok().and_then(|t| t.in_tz("Australia/Melbourne").ok());
    zoned.map(|z| z.date().to_string()).unwrap_or_default()
}

/// The hour on the clock in Melbourne, 0 to 23.
pub fn melbourne_hour(now: i64) -> i8 {
    let zoned = jiff::Timestamp::from_millisecond(now).ok().and_then(|t| t.in_tz("Australia/Melbourne").ok());
    zoned.map_or(12, |z| z.hour())
}

/// Roughly US trading hours, with time for the day's last bar to settle.
pub fn us_market_active(now: i64) -> bool {
    let zoned = jiff::Timestamp::from_millisecond(now).ok().and_then(|t| t.in_tz("America/New_York").ok());
    zoned.is_some_and(|z| {
        let minutes = i32::from(z.hour()) * 60 + i32::from(z.minute());
        z.weekday().to_monday_zero_offset() < 5 && (570..1_050).contains(&minutes)
    })
}
