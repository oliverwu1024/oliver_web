//! Buying, in two steps that only the owner can take. `review` checks an order
//! and keeps it here for 90 seconds. `confirm` checks it again and sends, or
//! schedules, exactly that one. The browser only ever holds its id, so nothing
//! it sends can change what is bought.
//!
//! The list of orders, the waiting list, the locks and the "only once" marks are
//! the ones the website uses, so it doesn't matter which of the two does a step.

use crate::briefs;
use crate::changes::log_fill;
use crate::context::iso;
use crate::order::{self, By, Draft, Form, Found, Record, Session, Status, Type};
use crate::order_list;
use crate::place::{self, Placed};
use crate::schwab::{self, SchwabError};
use crate::stocks::{local_stamp, zoned};
use crate::store::StoreError;
use crate::telegram::Link;
use crate::text::{grouped, money, price};
use crate::web::App;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

type Problem = Box<dyn std::error::Error + Send + Sync>;

const MINUTE: i64 = 60_000;
const DAY: i64 = 86_400_000;
const ORDERS: &str = "orders";
const SCHEDULED: &str = "scheduled-orders";
const TICKET: &str = "order-ticket";
const TICKET_MS: i64 = 90_000;
const MOST_SCHEDULED: usize = 40;
const KEEP: usize = 200;
/// A market order is stopped if the price rose by more than this since the review.
const MOST_RISE: f64 = 1.005;

fn page() -> Option<Link> {
    Some(Link { text: "Open orders", path: "/desk?page=orders" })
}

async fn tell(app: &App, text: &str) {
    if let Some(telegram) = app.telegram()
        && let Err(e) = telegram.send(text, false, page()).await
    {
        eprintln!("[orders] {e}");
    }
}

/// How much of something, with as many decimals as matter.
fn quantity(v: f64) -> String {
    grouped(
        v,
        if v >= 1_000.0 {
            2
        } else if v >= 1.0 {
            4
        } else {
            6
        },
    )
}

// --- The orders placed, and following them until they fill ---

pub async fn orders(app: &App) -> Result<Vec<Record>, StoreError> {
    Ok(app.store.read::<Option<Vec<Record>>>(ORDERS).await?.flatten().unwrap_or_default())
}

async fn put(app: &App, record: &Record) -> Result<(), StoreError> {
    let save = async {
        let mut all = orders(app).await?;
        all.retain(|o| o.id != record.id);
        all.insert(0, record.clone());
        all.sort_by_key(|o| std::cmp::Reverse(o.placed_at));
        let mut i = 0;
        all.retain(|o| {
            i += 1;
            i <= KEEP || o.is_open() // one that is still waiting is kept, however old
        });
        app.store.write(ORDERS, &all).await
    };
    app.store.with_lock("orders", save).await
}

/// Finds an order whose id never arrived, by what it was and when.
async fn find_lost(app: &App, hash: &str, o: &Record, taken: &HashSet<String>) -> Result<Option<Found>, SchwabError> {
    let (from, to) = (iso(o.placed_at - 5 * MINUTE), iso(o.placed_at + 10 * MINUTE));
    let path = format!(
        "/trader/v1/accounts/{hash}/orders?fromEnteredTime={}&toEnteredTime={}",
        from.replace(':', "%3A"),
        to.replace(':', "%3A")
    );
    let list: Vec<Value> = schwab::get(app, &path).await?;
    Ok(list.iter().filter_map(order::read_order).find(|s| {
        !taken.contains(&s.schwab_id)
            && s.symbol == o.symbol
            && s.shares == o.shares
            && s.entered_at.is_some_and(|t| (t - o.placed_at).abs() < 2 * MINUTE)
    }))
}

/// Writes a finished order in the journal and tells the owner, each only once.
async fn settled(app: &App, o: &Record) -> Result<(), Problem> {
    if o.filled_shares > 0.0 {
        log_fill(app, o).await?;
    }
    // An order list says how it all went in one message at the end.
    if o.id.starts_with("list-")
        || app.telegram().is_none()
        || !app.store.claim_once(&format!("order-message:{}", o.id), 30 * 86_400).await?
    {
        return Ok(());
    }
    let text = if o.filled_shares > 0.0 {
        format!(
            "✅ **Bought {} {}** at {} ({}). It's in your journal.",
            quantity(o.filled_shares),
            o.symbol,
            price(o.price()),
            money(o.filled_shares * o.price())
        )
    } else {
        let why = o.message.as_ref().map(|m| format!(" {m}")).unwrap_or_default();
        format!("❌ **Your {} order didn't go through** ({}).{why}", o.symbol, o.status.words())
    };
    tell(app, &text).await;
    Ok(())
}

async fn follow(app: &App, hash: &str, o: &Record, taken: &mut HashSet<String>, now: i64) -> Result<(), Problem> {
    let found = match &o.schwab_id {
        Some(id) if id.bytes().all(|b| b.is_ascii_digit()) => {
            order::read_order(&schwab::get(app, &format!("/trader/v1/accounts/{hash}/orders/{id}")).await?)
        }
        Some(_) => return Ok(()),
        None => find_lost(app, hash, o, taken).await?,
    };
    let next = match found {
        Some(f) => {
            taken.insert(f.schwab_id.clone());
            Record {
                schwab_id: Some(f.schwab_id),
                status: f.status,
                filled_shares: f.filled_shares,
                fill_price_usd: f.fill_price_usd,
                message: f.message,
                ..o.clone()
            }
        }
        None if o.schwab_id.is_none() && now - o.placed_at > 15 * MINUTE => Record {
            status: Status::NotPlaced,
            message: Some("Schwab has no record of this order.".into()),
            ..o.clone()
        },
        None => return Ok(()),
    };
    if !next.is_open() {
        settled(app, &next).await?; // before saving: if this fails, the next time tries again
    }
    Ok(put(app, &next).await?)
}

/// Brings every order that hasn't finished up to date. Safe to run as often as you like.
pub async fn sync(app: &App, now: i64) -> Result<Vec<Record>, StoreError> {
    let all = orders(app).await?;
    if !all.iter().any(Record::is_open) {
        return Ok(all);
    }
    let hash = match schwab::account_hash(app).await {
        Ok(h) => h,
        Err(e) => {
            eprintln!("[orders] {e}");
            return Ok(all);
        }
    };
    let mut taken: HashSet<String> = all.iter().filter_map(|o| o.schwab_id.clone()).collect();
    for o in all.iter().filter(|o| o.is_open()) {
        if let Err(e) = follow(app, &hash, o, &mut taken, now).await {
            eprintln!("[orders] {e}");
        }
    }
    orders(app).await
}

// --- The checks every order passes, at the review and again when it is sent ---

/// Regular hours on the New York date of `t`.
async fn session_on(app: &App, t: i64) -> Result<Option<Session>, Problem> {
    let day = order::new_york_day(t).ok_or("no such day")?;
    let calendar: Value = schwab::get(app, &format!("/marketdata/v1/markets?markets=equity&date={day}")).await?;
    Ok(order::regular_session(&calendar))
}

/// The session going on now, or the next one.
pub async fn next_session(app: &App, now: i64) -> Result<Option<Session>, Problem> {
    for d in 0..7 {
        if let Some(s) = session_on(app, now + d * DAY).await?.filter(|s| s.end > now) {
            return Ok(Some(s));
        }
    }
    Ok(None)
}

struct Checked {
    size: order::Size,
    ask_usd: f64,
    order: order::BuyOrder,
    hash: String,
    notes: Vec<String>,
}

/// `Stop` is a reason the owner should hear. An error is trouble reaching Schwab, which may pass.
enum Check {
    Stop(String),
    Good(Box<Checked>),
}

/// Checks a draft against live data. `later` is for reviewing an order that is sent later:
/// its cash and market hours are judged when it runs, so a shortfall is only a note.
async fn check(app: &App, d: &Draft, later: bool, now: i64) -> Result<Check, Problem> {
    let stop = |why: String| Ok(Check::Stop(why));
    if !place::enabled(app) {
        return stop("Buying is switched off.".into());
    }
    let b = schwab::brokerage(app).await;
    let account = match (b.status, b.data) {
        (schwab::Status::Ok, Some(a)) => a,
        (schwab::Status::Ok | schwab::Status::Error, _) => return Err("Schwab isn't responding".into()),
        _ => return stop("Sign in to Schwab first.".into()),
    };
    let path = format!("/marketdata/v1/quotes?symbols={}&fields=quote", d.symbol.replacen('.', "%2F", 1));
    let quote: Value = schwab::get(app, &path).await?;
    let ask_usd = order::ask_price(&quote, &d.symbol).ok_or_else(|| format!("Schwab has no price for {}", d.symbol))?;
    let last_usd = order::last_price(&quote, &d.symbol);
    if let Some(most) = d.max_price_usd.filter(|m| ask_usd > *m) {
        let (now, most) = (money(ask_usd), money(most));
        return stop(format!("{} is at {now}, above the {most} you set as the most you'd pay.", d.symbol));
    }
    if d.stop_usd.is_some_and(|s| s <= ask_usd) {
        let now = money(ask_usd);
        return stop(format!(
            "A buy stop has to be above the current price ({now}). To buy below it, use a limit order."
        ));
    }
    let mut size = order::size(d, ask_usd, last_usd);
    // Written so that a number that isn't one is refused too.
    if !(size.shares > 0.0 && size.amount_usd.is_finite()) {
        return stop("That amount is too small for this stock.".into());
    }
    let (most, most_today) = app.order_limits();
    if size.amount_usd > most {
        let (total, most) = (money(size.amount_usd), money(most));
        return stop(format!("That comes to {total}, over your limit of {most} per order."));
    }
    let orders = orders(app).await?;
    if !later {
        let left = (most_today - order::spent_today(&orders, now)).max(0.0);
        if size.amount_usd > left {
            return stop(format!("That's over your daily limit. You have {} left today.", money(left)));
        }
    }
    let mut notes = Vec::new();
    // An order being reviewed for later shares the cash with the ones already waiting for their time.
    // When one is sent, the others don't hold it back: they haven't spent anything yet.
    let waiting = if later { scheduled(app).await? } else { Vec::new() };
    let free = (account.cash_usd - order::reserved(&orders) - set_aside(&waiting)).max(0.0);
    let short = size.amount_usd > free;
    if short && !later {
        return stop(format!("That's more than your available Schwab cash ({}).", money(free)));
    }
    if short {
        let missing = money(size.amount_usd - free);
        let after = match waiting.len() {
            0 => String::new(),
            n => format!(", after {} set aside for {}", money(set_aside(&waiting)), scheduled_count(n)),
        };
        notes.push(format!(
            "You have {} available now{after}. Add at least {missing} before this runs, or it may be skipped.",
            money(free)
        ));
    }
    if let Some(at) = d.run_at.filter(|_| later) {
        let that_day = order::spent_today(&orders, at) + set_aside_on(&waiting, at);
        if that_day + size.amount_usd > most_today {
            notes.push(format!(
                "With the orders already set for that day ({}), this goes over your daily limit of {}. Whatever is over it that day will be skipped.",
                money(that_day),
                money(most_today)
            ));
        }
    }
    if d.r#type == Type::Market && !later {
        let calendar: Value = schwab::get(app, "/marketdata/v1/markets?markets=equity").await?;
        if !order::open_now(&calendar, now) {
            return stop("The US market is closed. Schedule this for when it opens, or use a limit order.".into());
        }
    }
    if d.r#type == Type::Limit && d.limit_usd.is_some_and(|l| l >= ask_usd) {
        let now = money(ask_usd);
        notes.push(format!("Your limit is at or above the current price ({now}), so this may fill straight away."));
    }
    let hash = schwab::account_hash(app).await?;
    let mut order = order::buy(d, size.shares);
    let mut preview = ask_schwab(app, &hash, &order).await?;
    // The price can move between our quote and Schwab's check. One step more, checked again.
    if !preview.accepted && d.by == By::Usd && order::under_smallest(&preview.messages) {
        size = size.one_more();
        order = order::buy(d, size.shares);
        preview = ask_schwab(app, &hash, &order).await?;
    }
    if size.topped_up {
        notes.push(format!(
            "Schwab needs a fractional order to be worth at least $1 at its own price, so this buys {} shares (about {}) instead of rounding down.",
            quantity(size.shares),
            money(size.amount_usd)
        ));
    } else if later && d.by == By::Usd && d.size < 2.0 {
        notes.push("The shares are worked out at the price when it's sent. If rounding down would leave it under Schwab's $1 minimum, it buys just enough more.".into());
    }
    // With too little cash for a later order, Schwab's refusal is expected and tells us nothing more.
    if !preview.accepted && !(later && short) {
        return stop(format!("Schwab won't accept this: {}", preview.messages.join(" ")));
    }
    if preview.accepted {
        notes.extend(preview.messages);
    }
    Ok(Check::Good(Box::new(Checked { size, ask_usd, order, hash, notes })))
}

fn scheduled_count(n: usize) -> String {
    format!("{n} scheduled order{}", if n == 1 { "" } else { "s" })
}

/// Schwab's opinion of an order, without placing it.
async fn ask_schwab(app: &App, hash: &str, order: &order::BuyOrder) -> Result<order::Verdict, Problem> {
    let (status, body) = schwab::preview(app, hash, order).await?;
    if status >= 500 {
        return Err("Schwab isn't responding".into());
    }
    Ok(order::read_preview(status, &body))
}

/// Why an order can't be sent at this time, or None if it can.
async fn check_time(app: &App, at: i64, now: i64) -> Result<Option<&'static str>, Problem> {
    if at < now + MINUTE {
        return Ok(Some("Pick a time at least a minute from now."));
    }
    if at > now + 7 * DAY {
        return Ok(Some("You can schedule up to 7 days ahead, because the Schwab login lasts 7 days."));
    }
    if schwab::sign_in_expiry(app).await?.is_none_or(|t| t < at + 30 * MINUTE) {
        return Ok(Some(
            "Your Schwab login runs out before then. Sign in again on the Orders page, then schedule this.",
        ));
    }
    Ok(match session_on(app, at).await? {
        None => Some("The US market is closed that day."),
        Some(s) if at < s.start || at > s.end - 5 * MINUTE => {
            Some("Pick a time while the US market is open, and at least 5 minutes before it closes.")
        }
        Some(_) => None,
    })
}

// --- Sending ---

const UNCLEAR: &str = "Schwab didn't confirm in time, so this order may or may not have gone through. Check your Schwab account before trying again.";

struct Sent {
    ok: bool,
    message: String,
    record: Record,
}

/// Sends one checked order, once for each id, and records it. The only caller of
/// `place_buy`. None if that id was already used, by anyone.
async fn submit(app: &App, id: &str, d: &Draft, c: &Checked, now: i64) -> Result<Option<Sent>, Problem> {
    if !app.store.claim_once(&format!("order:{id}"), 30 * 86_400).await? {
        return Ok(None);
    }
    let record = Record {
        id: id.to_owned(),
        schwab_id: None,
        symbol: d.symbol.clone(),
        r#type: Some(d.r#type),
        duration: Some(d.duration),
        shares: c.size.shares,
        amount_usd: c.size.amount_usd,
        est_price_usd: c.size.price_usd,
        reason: d.reason.clone(),
        placed_at: now,
        status: Status::Submitting,
        filled_shares: 0.0,
        fill_price_usd: None,
        message: None,
    };
    put(app, &record).await?; // first, so there is never an order that we have no trace of
    let done = |ok, message: String, record| Ok(Some(Sent { ok, message, record }));
    let (status, schwab_id) = match place::place_buy(app, &c.hash, &c.order).await {
        Ok(Placed::Yes(id)) => (Status::Working, id),
        Ok(Placed::Unknown) => (Status::Unknown, None),
        Ok(Placed::Refused(status, body)) => {
            let why = order::read_preview(status, &body).messages.join(" ");
            let record = Record { status: Status::Rejected, message: Some(why.clone()), ..record };
            if let Err(e) = put(app, &record).await {
                eprintln!("[order] {e}");
            }
            return done(false, format!("Schwab refused the order: {why}"), record);
        }
        // Nothing was sent. Don't leave it looking like it might have been.
        Err(e) => {
            let record = Record { status: Status::NotPlaced, message: Some(format!("{e}.")), ..record };
            put(app, &record).await?;
            return done(false, format!("{e}. Nothing was bought."), record);
        }
    };
    let sent = Record { status, schwab_id, ..record };
    let follow = async {
        put(app, &sent).await?;
        tokio::time::sleep(app.schwab.pause).await; // a market order usually fills at once
        sync(app, now).await
    };
    let now = match follow.await {
        Ok(all) => all.into_iter().find(|o| o.id == id).unwrap_or(sent),
        Err(e) => {
            eprintln!("[order] {e}");
            return done(false, UNCLEAR.into(), sent);
        }
    };
    let (ok, message) = match now.status {
        Status::Filled => (true, "Bought. It's in your journal.".into()),
        Status::Rejected | Status::Canceled | Status::NotPlaced => {
            let why = now.message.as_deref().unwrap_or_default();
            (false, format!("Schwab didn't fill the order. {why}").trim().to_owned())
        }
        Status::Unknown | Status::Submitting => (false, UNCLEAR.into()),
        Status::Working if d.r#type == Type::Market => {
            (true, "Order sent. You'll get a Telegram message when it fills.".into())
        }
        Status::Working => (
            true,
            "Order placed. It waits at Schwab until your price is reached, and you'll get a Telegram message when it fills."
                .into(),
        ),
    };
    done(ok, message, now)
}

// --- What the owner does on the page ---

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ticket {
    id: String,
    draft: Draft,
    shares: f64,
    price_usd: f64,
    amount_usd: f64,
    ask_usd: f64,
    expires: i64,
}

fn failed(e: &Problem) -> String {
    eprintln!("[order] {e}");
    format!("{e}.")
}

/// Checks an order and keeps it. Buys nothing.
pub async fn review(app: &App, form: &Value, now: i64) -> Value {
    let stop = |message: String| json!({ "step": "form", "message": message });
    match try_review(app, &Form::read(form), now).await {
        Ok(Ok((ticket, notes))) => json!({ "step": "review", "ticket": ticket, "notes": notes }),
        Ok(Err(why)) => stop(why),
        Err(e) => stop(failed(&e)),
    }
}

async fn try_review(app: &App, f: &Form, now: i64) -> Result<Result<(Ticket, Vec<String>), String>, Problem> {
    let run_at = if f.when == "later" {
        let Some(t) = zoned(f.run_at.get(..16).unwrap_or(&f.run_at)) else {
            return Ok(Err("Pick a date and time.".into()));
        };
        Some(t)
    } else {
        None
    };
    let draft = match order::parse_draft(f, run_at) {
        Ok(d) => d,
        Err(why) => return Ok(Err(why.into())),
    };
    if let Some(at) = run_at
        && let Some(why) = check_time(app, at, now).await?
    {
        return Ok(Err(why.into()));
    }
    let c = match check(app, &draft, run_at.is_some(), now).await? {
        Check::Stop(why) => return Ok(Err(why)),
        Check::Good(c) => c,
    };
    let ticket = Ticket {
        id: briefs::id()?,
        draft,
        shares: c.size.shares,
        price_usd: c.size.price_usd,
        amount_usd: c.size.amount_usd,
        ask_usd: c.ask_usd,
        expires: now + TICKET_MS,
    };
    app.store.write(TICKET, &ticket).await?;
    Ok(Ok((ticket, c.notes)))
}

fn answer(done: bool, ok: bool, message: impl Into<String>) -> Value {
    json!({ "done": done, "ok": ok, "message": message.into() })
}

/// Sends or schedules the order that was reviewed, by its id and nothing else.
pub async fn confirm(app: &App, id: &str, now: i64) -> Value {
    match try_confirm(app, id, now).await {
        Ok(a) => a,
        // Everything that can fail once an order is on its way is answered in `submit`, apart from
        // marking its id as used or saving it first. Neither of those has sent anything.
        Err(e) => answer(false, false, format!("{} Nothing was bought.", failed(&e))),
    }
}

async fn try_confirm(app: &App, id: &str, now: i64) -> Result<Value, Problem> {
    let stop = |message: String| Ok(answer(false, false, message));
    let t = app.store.read::<Option<Ticket>>(TICKET).await?.flatten();
    let Some(t) = t.filter(|t| t.id == id && now <= t.expires) else {
        return stop("This review has expired. Nothing was bought. Review it again.".into());
    };
    if let Some(at) = t.draft.run_at {
        if let Some(why) = check_time(app, at, now).await? {
            return stop(why.into());
        }
        if let Check::Stop(why) = check(app, &t.draft, true, now).await? {
            return stop(why);
        }
        let new = Scheduled { id: t.id, draft: t.draft, created_at: now, amount_usd: Some(t.amount_usd) };
        if !add_scheduled(app, new).await? {
            return stop(format!("You can have up to {MOST_SCHEDULED} scheduled orders."));
        }
        let when = local_stamp(at).replace('T', " at ");
        let said = format!("Scheduled for {when} New York time. You'll get a Telegram message either way.");
        return Ok(answer(true, true, said));
    }
    let c = match check(app, &t.draft, false, now).await? {
        Check::Stop(why) => return stop(format!("{why} Nothing was bought.")),
        Check::Good(c) => c,
    };
    if t.draft.r#type == Type::Market && c.ask_usd > t.ask_usd * MOST_RISE {
        return stop("The price has risen since you reviewed this. Nothing was bought. Review it again.".into());
    }
    Ok(match submit(app, &t.id, &t.draft, &c, now).await? {
        Some(s) => answer(true, s.ok, s.message),
        None => answer(false, false, "This order was already sent. Check your orders below."),
    })
}

/// Cancels an order that is waiting at Schwab.
pub async fn cancel(app: &App, id: &str, now: i64) -> Value {
    let work = async {
        let all = orders(app).await?;
        let waiting = all.iter().find(|o| o.id == id && o.status == Status::Working);
        let Some(at_schwab) = waiting.and_then(|o| o.schwab_id.as_deref()) else {
            return Ok(answer(false, false, "This order can't be cancelled from here."));
        };
        let ok = place::cancel(app, &schwab::account_hash(app).await?, at_schwab).await?;
        sync(app, now).await?;
        Ok(if ok {
            answer(true, true, "Cancellation sent to Schwab.")
        } else {
            answer(false, false, "Schwab couldn't cancel it. It may have just filled.")
        })
    };
    work.await.unwrap_or_else(|e: Problem| answer(false, false, failed(&e)))
}

// --- Orders for later ---

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scheduled {
    pub id: String,
    pub draft: Draft,
    pub created_at: i64,
    /// What it was estimated to cost when it was reviewed. Older ones don't have it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount_usd: Option<f64>,
}

impl Scheduled {
    /// Roughly what it will cost when it is sent.
    pub fn planned_usd(&self) -> f64 {
        self.amount_usd.unwrap_or_else(|| order::planned_usd(&self.draft))
    }
}

/// Cash the scheduled orders will need, so it isn't offered to anything else.
pub fn set_aside(list: &[Scheduled]) -> f64 {
    list.iter().map(Scheduled::planned_usd).sum()
}

/// What is scheduled for the New York trading day of `t`.
pub fn set_aside_on(list: &[Scheduled], t: i64) -> f64 {
    let day = order::new_york_day(t);
    let same = |s: &&Scheduled| day.is_some() && s.draft.run_at.and_then(order::new_york_day) == day;
    list.iter().filter(same).map(Scheduled::planned_usd).sum()
}

pub async fn scheduled(app: &App) -> Result<Vec<Scheduled>, StoreError> {
    Ok(app.store.read::<Option<Vec<Scheduled>>>(SCHEDULED).await?.flatten().unwrap_or_default())
}

/// False when the list is full. Only `confirm` adds to it.
async fn add_scheduled(app: &App, new: Scheduled) -> Result<bool, StoreError> {
    let add = async {
        let mut all = scheduled(app).await?;
        if all.iter().any(|s| s.id == new.id) {
            return Ok(true);
        }
        if all.len() >= MOST_SCHEDULED {
            return Ok(false);
        }
        all.push(new);
        all.sort_by_key(|s| s.draft.run_at);
        app.store.write(SCHEDULED, &all).await.map(|()| true)
    };
    app.store.with_lock("scheduled", add).await
}

/// Takes one off the list. Only one caller gets true, so cancelling and sending can't both win.
async fn take_scheduled(app: &App, id: &str) -> Result<bool, StoreError> {
    let take = async {
        let mut all = scheduled(app).await?;
        let before = all.len();
        all.retain(|s| s.id != id);
        if all.len() == before {
            return Ok(false);
        }
        app.store.write(SCHEDULED, &all).await.map(|()| true)
    };
    app.store.with_lock("scheduled", take).await
}

pub async fn cancel_scheduled(app: &App, id: &str) -> Value {
    match take_scheduled(app, id).await {
        Ok(true) => answer(true, true, "Cancelled."),
        _ => answer(false, false, "It's no longer on the list. It may have just been sent."),
    }
}

/// Sends everything that is due, then follows up on orders still waiting. It takes
/// no order from its caller: only what the owner confirmed is on the list.
/// Returns how many were handled.
pub async fn run_scheduled(app: &App, now: i64) -> Result<usize, Problem> {
    let mut handled = 0;
    for s in scheduled(app).await?.into_iter().filter(|s| s.draft.run_at.is_some_and(|t| t <= now)) {
        let what = order::describe(&s.draft);
        let skipped = |why: &str| format!("⏭️ **Skipped your scheduled order** for {what}. {why} Nothing was bought.");
        // Keep trying for the rest of that trading day, but never go on into another one.
        if s.draft.run_at.and_then(order::new_york_day) != order::new_york_day(now) {
            if take_scheduled(app, &s.id).await? {
                handled += 1;
                tell(app, &skipped("Schwab couldn't be reached before the market closed that day.")).await;
            }
            continue;
        }
        let c = match check(app, &s.draft, false, now).await {
            Ok(Check::Good(c)) => c,
            Ok(Check::Stop(why)) => {
                if take_scheduled(app, &s.id).await? {
                    handled += 1;
                    tell(app, &skipped(&why)).await;
                }
                continue;
            }
            Err(e) => {
                eprintln!("[scheduled] {e}"); // the next minute tries again, until the market closes
                continue;
            }
        };
        if !take_scheduled(app, &s.id).await? {
            continue; // it was cancelled, or someone else has it
        }
        handled += 1;
        let sent = match submit(app, &s.id, &s.draft, &c, now).await {
            Ok(Some(sent)) => sent,
            Ok(None) => continue,
            Err(e) => {
                eprintln!("[scheduled] {e}");
                tell(app, &skipped("It couldn't be saved first.")).await;
                continue;
            }
        };
        // `settled` has already told the owner about fills, and about refusals that came later.
        let bought = format!("{} shares, about {}", quantity(c.size.shares), money(c.size.amount_usd));
        let text = match sent.record.status {
            Status::Working if sent.ok => {
                format!("📨 **Sent your scheduled order** for {what} ({bought}). Waiting for it to fill.")
            }
            Status::Working | Status::Unknown | Status::Submitting => {
                format!("⚠️ **Your scheduled order for {what} is unconfirmed.** {}", sent.message)
            }
            _ if !sent.ok && sent.record.schwab_id.is_none() => {
                format!("❌ **Your scheduled order for {what} was refused.** {}", sent.message)
            }
            _ => continue,
        };
        tell(app, &text).await;
    }
    if orders(app).await?.iter().any(Record::is_open) {
        sync(app, now).await?;
    }
    Ok(handled)
}

// --- An order list from the AI chat, after the owner pressed Confirm ---

const LIST: &str = "order-list";
/// The most orders sent in one minute's run, a few seconds apart, so Schwab is never rushed.
const LIST_PER_MINUTE: usize = 8;
/// How long to wait for the list's orders to fill before going on without them.
const LIST_WAIT: i64 = 10 * MINUTE;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineState {
    Waiting,
    Sent,
    Skipped,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListLine {
    pub symbol: String,
    pub usd: f64,
    pub state: LineState,
    #[serde(default)]
    pub note: Option<String>,
    /// The order's id on this site, once it was sent.
    #[serde(default)]
    pub order_id: Option<String>,
}

/// A confirmed list being sent. The last one stays, finished, for the page to show.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRun {
    pub id: String,
    pub lines: Vec<ListLine>,
    pub rest_to: Option<String>,
    #[serde(default)]
    pub rest: Option<ListLine>,
    pub start_at: i64,
    pub confirmed_at: i64,
    #[serde(default)]
    pub last_sent_at: Option<i64>,
    #[serde(default)]
    pub finished_at: Option<i64>,
}

pub async fn order_list(app: &App) -> Result<Option<ListRun>, StoreError> {
    Ok(app.store.read::<Option<ListRun>>(LIST).await?.flatten())
}

fn starts(at: i64, now: i64) -> String {
    if at <= now { "now".into() } else { format!("{}, New York time", crate::stocks::when(at)) }
}

fn orders_count(n: usize) -> String {
    format!("{n} order{}", if n == 1 { "" } else { "s" })
}

/// Starts the list the owner checked in the chat, by its id and nothing else.
pub async fn confirm_list(app: &App, id: &str, now: i64) -> Value {
    let work = async {
        let ticket = app.store.read::<Option<order_list::Ticket>>(order_list::TICKET).await?.flatten();
        let Some(t) = ticket.filter(|t| t.id == id && now <= t.expires) else {
            return Ok(answer(
                false,
                false,
                "This list has expired or was replaced. Nothing was bought. Ask Claude to check it again.",
            ));
        };
        let start = async {
            if order_list(app).await?.is_some_and(|r| r.finished_at.is_none()) {
                return Ok::<_, StoreError>(false);
            }
            let waiting = |l: &order_list::Line| ListLine {
                symbol: l.symbol.clone(),
                usd: l.usd,
                state: LineState::Waiting,
                note: None,
                order_id: None,
            };
            let run = ListRun {
                id: t.id.clone(),
                lines: t.lines.iter().map(waiting).collect(),
                rest_to: t.rest_to.clone(),
                rest: None,
                start_at: t.start_at,
                confirmed_at: now,
                last_sent_at: None,
                finished_at: None,
            };
            app.store.write(LIST, &run).await?;
            app.store.write(order_list::TICKET, &Value::Null).await?;
            Ok(true)
        };
        if !app.store.with_lock("order-list", start).await? {
            return Ok(answer(
                false,
                false,
                "Another order list is still being sent. Stop it on the AI chat page, or wait for it to finish.",
            ));
        }
        // The chat it came from is kept now, until the owner deletes it.
        if let Err(e) = crate::chats::mark_ordered(app, &t.id).await {
            eprintln!("[order-list] {e}");
        }
        let total: f64 = t.lines.iter().map(|l| l.usd).sum();
        let rest = t.rest_to.as_ref().map(|s| format!(", then the rest of your cash to {s}")).unwrap_or_default();
        let when = starts(t.start_at, now);
        let n = orders_count(t.lines.len());
        tell(app, &format!("🧾 **Order list confirmed**: {n}, about {}{rest}. Starts {when}.", money(total))).await;
        Ok::<_, Problem>(answer(
            true,
            true,
            format!("Confirmed. {n} start {when}. You'll get a Telegram message when they're done."),
        ))
    };
    work.await.unwrap_or_else(|e| answer(false, false, format!("{} Nothing was bought.", failed(&e))))
}

/// Skips whatever hasn't been sent yet. Orders already at Schwab stay as they are.
pub async fn stop_list(app: &App, id: &str, now: i64) -> Value {
    let stop = async {
        let Some(mut run) = order_list(app).await?.filter(|r| r.id == id && r.finished_at.is_none()) else {
            return Ok::<_, StoreError>(None);
        };
        for l in run.lines.iter_mut().filter(|l| l.state == LineState::Waiting) {
            (l.state, l.note) = (LineState::Skipped, Some("You stopped the list.".into()));
        }
        if run.rest.is_none()
            && let Some(s) = &run.rest_to
        {
            run.rest = Some(skipped(s, 0.0, "You stopped the list."));
        }
        run.finished_at = Some(now);
        app.store.write(LIST, &run).await?;
        Ok(Some(run))
    };
    match app.store.with_lock("order-list", stop).await {
        Ok(Some(run)) => {
            let sent = run.lines.iter().filter(|l| l.state == LineState::Sent).count();
            tell(
                app,
                &format!(
                    "⏹️ **Order list stopped.** {sent} already sent stay as they are; nothing else will be bought."
                ),
            )
            .await;
            answer(true, true, format!("Stopped. {sent} already sent stay as they are."))
        }
        Ok(None) => answer(false, false, "That list isn't running."),
        Err(e) => answer(false, false, failed(&e.into())),
    }
}

fn skipped(symbol: &str, usd: f64, why: &str) -> ListLine {
    ListLine { symbol: symbol.to_owned(), usd, state: LineState::Skipped, note: Some(why.to_owned()), order_id: None }
}

/// Saves one line's outcome into the list as it is now. False if the list was stopped meanwhile.
async fn save_line(app: &App, id: &str, i: Option<usize>, line: ListLine, now: i64) -> Result<bool, StoreError> {
    let save = async {
        let Some(mut run) = order_list(app).await?.filter(|r| r.id == id && r.finished_at.is_none()) else {
            return Ok(false);
        };
        if line.state == LineState::Sent {
            run.last_sent_at = Some(now);
        }
        match i {
            Some(i) if i < run.lines.len() => run.lines[i] = line,
            Some(_) => return Ok(false),
            None => run.rest = Some(line),
        }
        app.store.write(LIST, &run).await?;
        Ok(true)
    };
    app.store.with_lock("order-list", save).await
}

/// Checks one order and sends it. The outcome is what the line says afterwards.
async fn send_line(app: &App, order_id: &str, d: &Draft, now: i64) -> Result<ListLine, Problem> {
    let line = |state, note: String| ListLine {
        symbol: d.symbol.clone(),
        usd: d.size,
        state,
        note: Some(note),
        order_id: (state == LineState::Sent).then(|| order_id.to_owned()),
    };
    let c = match check(app, d, false, now).await? {
        Check::Stop(why) => return Ok(line(LineState::Skipped, why)),
        Check::Good(c) => c,
    };
    Ok(match submit(app, order_id, d, &c, now).await? {
        // Only a clear refusal counts as not sent. An unclear answer may have bought, so it is never sent again.
        Some(sent) => {
            let refused =
                matches!(sent.record.status, Status::Rejected | Status::NotPlaced) && sent.record.schwab_id.is_none();
            line(if refused { LineState::Skipped } else { LineState::Sent }, sent.message)
        }
        None => line(LineState::Sent, "Already sent.".into()),
    })
}

/// Cash for the rest: what is in the account now, less orders still waiting and the
/// owner's other scheduled orders, and within the limits.
async fn rest_amount(app: &App, now: i64) -> Result<Option<f64>, Problem> {
    let b = schwab::brokerage(app).await;
    let Some(cash) = b.data.map(|a| a.cash_usd) else { return Ok(None) };
    let orders = orders(app).await?;
    let (most, most_today) = app.order_limits();
    let free = cash - order::reserved(&orders) - set_aside(&scheduled(app).await?);
    let left_today = most_today - order::spent_today(&orders, now);
    Ok(Some((free.min(most).min(left_today).max(0.0) * 100.0).floor() / 100.0))
}

/// Sends what is due of the confirmed list, a few at a time. Called every minute.
pub async fn run_list(app: &App, now: i64) -> Result<usize, Problem> {
    let Some(run) = order_list(app).await?.filter(|r| r.finished_at.is_none() && r.start_at <= now) else {
        return Ok(0);
    };
    // One run a minute, so two never send side by side.
    if !app.store.claim_once(&format!("order-list-tick:{}:{}", run.id, now / MINUTE), 55).await? {
        return Ok(0);
    }
    if order::new_york_day(now) != order::new_york_day(run.start_at) {
        let why = "The market closed before it was sent.";
        for (i, l) in run.lines.iter().enumerate().filter(|(_, l)| l.state == LineState::Waiting) {
            save_line(app, &run.id, Some(i), skipped(&l.symbol, l.usd, why), now).await?;
        }
        if run.rest.is_none()
            && let Some(s) = &run.rest_to
        {
            save_line(app, &run.id, None, skipped(s, 0.0, why), now).await?;
        }
        return finish(app, &run.id, now).await.map(|()| 1);
    }
    let mut sent = 0;
    for (i, l) in run.lines.iter().enumerate().filter(|(_, l)| l.state == LineState::Waiting) {
        if sent == LIST_PER_MINUTE {
            return Ok(sent);
        }
        if sent > 0 {
            tokio::time::sleep(app.schwab.pace).await;
        }
        let order_id = format!("{}-{i}", run.id);
        let line = match send_line(app, &order_id, &order_list::draft(&l.symbol, l.usd), now).await {
            Ok(line) => line,
            Err(e) => {
                eprintln!("[order-list] {e}"); // Schwab didn't answer: the next minute tries again
                return Ok(sent);
            }
        };
        if line.state == LineState::Sent {
            sent += 1;
        }
        if !save_line(app, &run.id, Some(i), line, now).await? {
            return Ok(sent); // stopped meanwhile
        }
    }
    let Some(run) = order_list(app).await?.filter(|r| r.finished_at.is_none()) else { return Ok(sent) };
    let all = orders(app).await?;
    let waiting = all.iter().any(|o| o.id.starts_with(&format!("{}-", run.id)) && o.is_open());
    let patient = run.last_sent_at.is_some_and(|t| now - t < LIST_WAIT);
    if waiting && patient {
        return Ok(sent); // the rest of the cash is only known once these have filled
    }
    if let (Some(symbol), None) = (&run.rest_to, &run.rest) {
        let line = match rest_amount(app, now).await? {
            None => skipped(symbol, 0.0, "Schwab's cash couldn't be read."),
            Some(usd) if usd < order::SMALLEST_USD => {
                skipped(symbol, usd, &format!("Only {} was left, under Schwab's $1 minimum.", money(usd)))
            }
            Some(usd) => {
                let order_id = format!("{}-rest", run.id);
                let mut line = send_line(app, &order_id, &order_list::draft(symbol, usd), now).await?;
                // The price can rise a little between our quote and Schwab's check: once, with a little less.
                let less = (usd * 0.98 * 100.0).floor() / 100.0;
                if line.state == LineState::Skipped && less >= order::SMALLEST_USD {
                    line = send_line(app, &format!("{order_id}-2"), &order_list::draft(symbol, less), now).await?;
                }
                line
            }
        };
        if line.state == LineState::Sent {
            sent += 1;
        }
        save_line(app, &run.id, None, line, now).await?;
        return Ok(sent); // the summary waits for this one to fill too
    }
    finish(app, &run.id, now).await?;
    Ok(sent.max(1))
}

/// Marks the list done and tells the owner how it went, in one message.
async fn finish(app: &App, id: &str, now: i64) -> Result<(), Problem> {
    let done = async {
        let Some(mut run) = order_list(app).await?.filter(|r| r.id == id && r.finished_at.is_none()) else {
            return Ok::<_, StoreError>(None);
        };
        run.finished_at = Some(now);
        app.store.write(LIST, &run).await?;
        Ok(Some(run))
    };
    let Some(run) = app.store.with_lock("order-list", done).await? else { return Ok(()) };
    let all = orders(app).await?;
    let record = |l: &ListLine| l.order_id.as_ref().and_then(|id| all.iter().find(|o| &o.id == id));
    let (mut bought, mut spent, mut lines) = (0, 0.0, Vec::new());
    for l in run.lines.iter().chain(run.rest.iter()) {
        match record(l) {
            Some(o) if o.filled_shares > 0.0 => {
                bought += 1;
                spent += o.filled_shares * o.price();
            }
            Some(o) if o.is_open() => lines.push(format!("- ⏳ {} is still waiting at Schwab", l.symbol)),
            Some(o) => lines.push(format!("- ❌ {}: {}", l.symbol, o.message.as_deref().unwrap_or(o.status.words()))),
            None => lines.push(format!("- ⏭️ {}: {}", l.symbol, l.note.as_deref().unwrap_or("skipped"))),
        }
    }
    let rest = match (&run.rest, run.rest.as_ref().and_then(record)) {
        (Some(l), Some(o)) if o.filled_shares > 0.0 => {
            format!(" The rest, {}, went to {}.", money(o.filled_shares * o.price()), l.symbol)
        }
        _ => String::new(),
    };
    let head = format!("🧾 **Order list done**: {bought} bought for {}.{rest} They're in your journal.", money(spent));
    let text = if lines.is_empty() { head } else { format!("{head}\n{}", lines.join("\n")) };
    tell(app, &text).await;
    Ok(())
}
