//! Headlines from publishers' public feeds. The text in them is untrusted:
//! it only ever becomes plain text, and links must be ordinary web addresses.

use crate::candles::Market;
use crate::context::iso;
use crate::names::{in_news, is_etf, is_stablecoin};
use crate::net::Net;
use futures_util::stream::{self, StreamExt};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::LazyLock;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Topic {
    Crypto,
    Markets,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Story {
    pub title: String,
    pub url: String,
    pub source: String,
    /// Unix milliseconds.
    pub time: i64,
    pub summary: String,
    pub topic: Topic,
    /// What it is about, of the things followed.
    pub assets: Vec<String>,
    /// The publisher allows showing it here and nothing else, so it must never be given to Claude.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub display_only: bool,
}

/// Something followed, which news can be about.
#[derive(Clone, Debug, Deserialize)]
pub struct Followed {
    pub market: Market,
    pub symbol: String,
    #[serde(default)]
    pub name: String,
}

fn pattern(p: &str) -> Regex {
    Regex::new(p).expect("a fixed pattern is valid")
}

static ENTITY: LazyLock<Regex> = LazyLock::new(|| pattern("(?i)&(#x[0-9a-f]+|#[0-9]+|[a-z]+);"));
static CDATA: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?s)<!\[CDATA\[(.*?)\]\]>"));
static TAG: LazyLock<Regex> = LazyLock::new(|| pattern("<[^>]*>"));
static ITEM: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?is)<item[\s>].*?</item>"));
/// Price tickers and converter pages that searches return as "news".
static JUNK: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)\b(exchange rate|live price|price history|price today|cash out|to USDC?\b.*\brate|how to buy|converter)\b",
    )
});

fn decode(s: &str) -> String {
    ENTITY
        .replace_all(s, |c: &regex::Captures| {
            let e = c[1].to_ascii_lowercase();
            let code = match e.strip_prefix('#') {
                None => {
                    let known = [("amp", "&"), ("lt", "<"), ("gt", ">"), ("quot", "\""), ("apos", "'"), ("nbsp", " ")];
                    return known
                        .iter()
                        .find(|(n, _)| *n == e)
                        .map_or_else(|| c[0].to_owned(), |(_, v)| (*v).to_owned());
                }
                Some(n) => n.strip_prefix('x').map_or_else(|| n.parse().ok(), |hex| u32::from_str_radix(hex, 16).ok()),
            };
            code.filter(|c| *c > 31).and_then(char::from_u32).map_or_else(|| " ".to_owned(), String::from)
        })
        .into_owned()
}

/// One field as plain text: no markup, no tags, single spaces.
fn field(item: &str, tag: &str) -> String {
    // The tags asked for are fixed words, so they are safe in a pattern.
    let find = pattern(&format!(r"(?is)<{tag}(?:\s[^>]*)?>(.*?)</{tag}>"));
    let Some(m) = find.captures(item) else { return String::new() };
    let raw = CDATA.replace_all(&m[1], "$1");
    let text = decode(&decode(&raw));
    TAG.replace_all(&text, " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The first `n` characters, counted the way JavaScript does.
fn cut(s: &str, n: usize) -> String {
    let mut used = 0;
    s.chars()
        .take_while(|c| {
            used += c.len_utf16();
            used <= n
        })
        .collect()
}

fn moment(s: &str) -> Option<i64> {
    let mail = jiff::fmt::rfc2822::parse(s).map(|z| z.timestamp());
    mail.or_else(|_| s.parse::<jiff::Timestamp>()).ok().map(|t| t.as_millisecond())
}

/// A web address without the parts that only track where a reader came from.
fn clean_link(raw: &str) -> Option<String> {
    let mut url = reqwest::Url::parse(raw).ok().filter(|u| matches!(u.scheme(), "http" | "https"))?;
    let tracks = |k: &str| k.starts_with("utm_") || k == "tsrc" || k == ".tsrc";
    if url.query_pairs().any(|(k, _)| tracks(&k)) {
        let keep: Vec<(String, String)> =
            url.query_pairs().filter(|(k, _)| !tracks(k)).map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        if keep.is_empty() {
            url.set_query(None);
        } else {
            url.query_pairs_mut().clear().extend_pairs(keep);
        }
    }
    Some(url.into())
}

pub fn parse_rss(xml: &str, source: &str, topic: Topic) -> Vec<Story> {
    ITEM.find_iter(xml)
        .filter_map(|m| {
            let item = m.as_str();
            let title = cut(&field(item, "title"), 200);
            let time = moment(&field(item, "pubDate"))?;
            let url = clean_link(&field(item, "link")).filter(|_| !title.is_empty())?;
            let summary = cut(&field(item, "description"), 300);
            let source = source.to_owned();
            Some(Story { title, url, source, time, summary, topic, assets: Vec::new(), display_only: false })
        })
        .collect()
}

/// Google News results: the real publisher is in <source>, and again at the end of the title.
pub fn parse_google(xml: &str, symbol: &str) -> Vec<Story> {
    let sources: Vec<String> = ITEM.find_iter(xml).map(|m| field(m.as_str(), "source")).collect();
    parse_rss(xml, "Google News", Topic::Crypto)
        .into_iter()
        .filter_map(|story| {
            let ends = |s: &&String| !s.is_empty() && story.title.ends_with(&format!(" - {s}"));
            let source = sources.iter().rev().filter(ends).max_by_key(|s| s.encode_utf16().count());
            let title = source.map_or(story.title.as_str(), |s| &story.title[..story.title.len() - s.len() - 3]);
            (!JUNK.is_match(title)).then(|| Story {
                title: title.to_owned(),
                source: source.cloned().unwrap_or_else(|| story.source.clone()),
                summary: String::new(),
                assets: vec![symbol.to_owned()],
                display_only: true,
                ..story.clone()
            })
        })
        .collect()
}

/// Whether a text names a coin, by ticker or by name. Capitals count, so
/// "Optimism" is the coin and "optimism" is the mood. Two-letter tickers could
/// be anything, so those need the name.
pub fn mentions(text: &str, asset: &Followed) -> bool {
    let symbol = asset.symbol.to_uppercase();
    let mut words: Vec<&str> = match in_news(&symbol) {
        Some(names) => names.iter().map(String::as_str).collect(),
        None if asset.name.encode_utf16().count() > 3 && asset.name != symbol => vec![&asset.name],
        None => Vec::new(),
    };
    if symbol.len() > 2 {
        words.push(&symbol);
    }
    let part_of_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    words.iter().any(|w| {
        let mut from = 0;
        while let Some(i) = text.get(from..).and_then(|t| t.find(w)).map(|i| i + from) {
            let (before, after) = (text[..i].chars().next_back(), text[i + w.len()..].chars().next());
            if !before.is_some_and(part_of_word) && !after.is_some_and(part_of_word) {
                return true;
            }
            from = i + text[i..].chars().next().map_or(1, char::len_utf8);
        }
        false
    })
}

/// Recent stories only, newest first, each one once, marked with what it is about.
pub fn merge(feeds: Vec<Vec<Story>>, assets: &[Followed], now: i64, max_hours: i64) -> Vec<Story> {
    const HOUR: i64 = 3_600_000;
    let add = |to: &mut Vec<String>, symbol: &str| {
        if !to.iter().any(|a| a == symbol) {
            to.push(symbol.to_owned());
        }
    };
    let mut keys: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut out: Vec<Story> = Vec::new();
    for story in feeds.into_iter().flatten() {
        if story.time < now - max_hours * HOUR || story.time > now + HOUR {
            continue;
        }
        let key: String = story.title.to_lowercase().chars().filter(char::is_ascii_alphanumeric).collect();
        if let Some(i) = keys.get(&key) {
            let seen = &mut out[*i];
            story.assets.iter().for_each(|a| add(&mut seen.assets, a));
            seen.display_only &= story.display_only; // also published openly
        } else {
            keys.insert(key, out.len());
            out.push(story);
        }
    }
    for story in &mut out {
        let text = format!("{} {}", story.title, story.summary);
        for coin in assets.iter().filter(|a| a.market == Market::Crypto && mentions(&text, a)) {
            add(&mut story.assets, &coin.symbol);
        }
    }
    out.sort_by_key(|s| std::cmp::Reverse(s.time));
    out
}

/// Takes turns: the first entry about each thing, then the second about each, and so on.
/// Gives places in the list. Expects the newest first.
fn turns(about: &[Vec<&str>], limit: usize) -> Vec<usize> {
    let mut queues = queues(about);
    let mut picked: Vec<usize> = Vec::new();
    while picked.len() < limit {
        let before = picked.len();
        for (_, q) in &mut queues {
            while q.front().is_some_and(|i| picked.contains(i)) {
                q.pop_front();
            }
            if picked.len() < limit
                && let Some(i) = q.pop_front()
            {
                picked.push(i);
            }
        }
        if picked.len() == before {
            break;
        }
    }
    picked
}

type Queue<'a> = (&'a str, VecDeque<usize>);

/// For each thing, the entries about it, in the order things were first mentioned.
fn queues<'a>(about: &[Vec<&'a str>]) -> Vec<Queue<'a>> {
    let mut out: Vec<Queue> = Vec::new();
    for (i, names) in about.iter().enumerate() {
        for a in names {
            match out.iter_mut().find(|(k, _)| k == a) {
                Some((_, q)) => q.push_back(i),
                None => out.push((a, [i].into())),
            }
        }
    }
    out
}

/// Like `turns`, but after everyone's first the room is split by weight. Something without a
/// weight gets that one, then only what is left over.
fn weighted(about: &[Vec<&str>], limit: usize, weights: &[(&str, f64)]) -> Vec<usize> {
    let weight = |a: &str| weights.iter().find(|(k, _)| *k == a).map_or(0.0, |(_, w)| *w);
    let mut queues = queues(about);
    let mut got: HashMap<&str, f64> = HashMap::new();
    let mut picked: Vec<usize> = Vec::new();
    while picked.len() < limit {
        for (_, q) in &mut queues {
            while q.front().is_some_and(|i| picked.contains(i)) {
                q.pop_front();
            }
        }
        queues.retain(|(_, q)| !q.is_empty());
        // How full its share is. Nobody has anything at first, so everyone starts with one.
        let full = |a: &str| match got.get(a) {
            None => 0.0,
            Some(n) if weight(a) > 0.0 => n / weight(a),
            Some(_) => f64::MAX,
        };
        let next = queues
            .iter_mut()
            .min_by(|(a, _), (b, _)| full(a).total_cmp(&full(b)).then(weight(b).total_cmp(&weight(a))));
        let Some(i) = next.and_then(|(_, q)| q.pop_front()) else { break };
        picked.push(i);
        for a in &about[i] {
            *got.entry(a).or_default() += 1.0; // a shared story counts for each
        }
    }
    picked
}

/// Which stories to take so that everything gets a turn. Expects newest first.
pub fn fair_share(stories: &[Story], limit: usize) -> Vec<&Story> {
    let about: Vec<Vec<&str>> = stories.iter().map(|s| s.assets.iter().map(String::as_str).collect()).collect();
    turns(&about, limit).into_iter().map(|i| &stories[i]).collect()
}

/// The stocks followed, as companies and ETFs. Each ETF has its part of the money held in ETFs, 0 to 1.
#[derive(Debug, PartialEq)]
pub struct Split<'a> {
    pub companies: Vec<&'a str>,
    pub etfs: Vec<(&'a str, f64)>,
}

/// `held` is symbol, value and whether it is an ETF. `followed` is symbol and name.
/// With no ETF held, they all count the same.
pub fn split_stocks<'a>(held: &[(&str, f64, bool)], followed: &[(&'a str, &'a str)]) -> Split<'a> {
    let known = |s: &str| held.iter().rfind(|(k, ..)| *k == s);
    let value = |s: &str| known(s).map_or(0.0, |(_, v, _)| v.max(0.0));
    let mut companies = Vec::new();
    let mut etfs = Vec::new();
    for (symbol, name) in followed {
        if known(symbol).map_or_else(|| is_etf(symbol, name, ""), |(.., etf)| *etf) {
            etfs.push(*symbol);
        } else {
            companies.push(*symbol);
        }
    }
    let total: f64 = etfs.iter().map(|s| value(s)).sum();
    let part = |s: &'a str| (s, if total > 0.0 { value(s) / total } else { 1.0 });
    Split { companies, etfs: etfs.into_iter().map(part).collect() }
}

/// A short mix for Claude: stories about the owner's assets, then the general picture.
/// `stock_share` splits both between stocks and crypto, because crypto sites publish far more.
/// The stock side is split again: half for companies in equal turns, half for ETFs by their part.
/// A side with too few stories gives its room to the other.
pub fn headlines_for_ai(all: &[Story], stock_share: f64, split: &Split) -> Vec<Value> {
    let company = |a: &str| split.companies.contains(&a);
    let stock = |a: &String| company(a) || split.etfs.iter().any(|(e, _)| e == a);
    // A general site's story about a coin alone is crypto news.
    let topic = |s: &Story| {
        if s.assets.is_empty() || s.assets.iter().any(stock) { s.topic } else { Topic::Crypto }
    };
    // Some publishers only allow showing their stories, so those never get this far.
    let allowed: Vec<&Story> = all.iter().filter(|s| !s.display_only).collect();
    let choose = |about_something: bool, total: usize| -> Vec<&Story> {
        let of = |t: Topic| -> Vec<&Story> {
            allowed.iter().copied().filter(|s| s.assets.is_empty() != about_something && topic(s) == t).collect()
        };
        let (markets, crypto) = (of(Topic::Markets), of(Topic::Crypto));
        let wanted = (total as f64 * stock_share + 0.5).floor() as usize;
        let room = markets.len().min(wanted.max(total.saturating_sub(crypto.len())));
        if !about_something {
            return markets.iter().take(room).chain(crypto.iter().take(total - room)).copied().collect();
        }
        // A story about a company and an ETF is company news.
        let (companies, funds): (Vec<&Story>, Vec<&Story>) =
            markets.into_iter().partition(|s| s.assets.iter().any(|a| company(a)));
        let for_funds = funds.len().min((room / 2).max(room.saturating_sub(companies.len())));
        let in_turns: Vec<Vec<&str>> = companies.iter().map(|s| about(s).filter(|a| company(a)).collect()).collect();
        let by_part: Vec<Vec<&str>> = funds.iter().map(|s| about(s).collect()).collect();
        let coins: Vec<Vec<&str>> = crypto.iter().map(|s| about(s).collect()).collect();
        let mut out: Vec<&Story> = turns(&in_turns, room - for_funds).into_iter().map(|i| companies[i]).collect();
        out.extend(weighted(&by_part, for_funds, &split.etfs).into_iter().map(|i| funds[i]));
        out.extend(turns(&coins, total - room).into_iter().map(|i| crypto[i]));
        out
    };
    let say = |s: &Story| {
        let mut one = json!({
            "headline": s.title, "source": s.source, "url": s.url, "time": iso(s.time), "summary": s.summary,
        });
        if !s.assets.is_empty() {
            one["yourAssets"] = json!(s.assets);
        }
        one
    };
    choose(true, 24).into_iter().chain(choose(false, 10)).map(say).collect()
}

fn about(s: &Story) -> impl Iterator<Item = &str> {
    s.assets.iter().map(String::as_str)
}

struct Feed {
    source: &'static str,
    url: String,
    topic: Topic,
    asset: Option<String>,
    google: bool,
}

/// Where to look for news about these.
fn feeds(assets: &[Followed]) -> Vec<Feed> {
    let cnbc = |id: u32| format!("https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id={id}");
    let open = [
        ("Decrypt", "https://decrypt.co/feed".to_owned(), Topic::Crypto),
        ("Cointelegraph", "https://cointelegraph.com/rss".to_owned(), Topic::Crypto),
        ("The Block", "https://www.theblock.co/rss.xml".to_owned(), Topic::Crypto),
        ("CNBC", cnbc(10_000_664), Topic::Markets),
        ("CNBC", cnbc(20_910_258), Topic::Markets),
        ("MarketWatch", "https://feeds.content.dowjones.io/public/rss/mw_bulletins".to_owned(), Topic::Markets),
        ("Federal Reserve", "https://www.federalreserve.gov/feeds/press_monetary.xml".to_owned(), Topic::Markets),
    ];
    let mut out: Vec<Feed> =
        open.into_iter().map(|(source, url, topic)| Feed { source, url, topic, asset: None, google: false }).collect();

    // Yahoo has real feeds for these coins. For smaller ones it returns unrelated stories.
    let on_yahoo = |a: &&Followed| a.market == Market::Stock || ["BTC", "ETH", "SOL"].contains(&a.symbol.as_str());
    out.extend(assets.iter().filter(on_yahoo).take(60).map(|a| {
        let (ticker, topic) = match a.market {
            Market::Stock => (a.symbol.replacen('.', "-", 1), Topic::Markets),
            Market::Crypto => (format!("{}-USD", a.symbol), Topic::Crypto),
        };
        let url = format!("https://feeds.finance.yahoo.com/rss/2.0/headline?s={ticker}&region=US&lang=en-US");
        Feed { source: "Yahoo Finance", url, topic, asset: Some(a.symbol.clone()), google: false }
    }));
    // Coins the sites above rarely cover.
    let searches = [("AVAX", "Avalanche%20AVAX%20crypto"), ("HYPE", "Hyperliquid%20HYPE")];
    for a in assets.iter().filter(|a| a.market == Market::Crypto) {
        let words = match searches.iter().find(|(s, _)| *s == a.symbol) {
            Some((_, words)) => (*words).to_owned(),
            None if is_stablecoin(&a.symbol) => format!("{}%20stablecoin", a.symbol),
            None => continue,
        };
        let url = format!("https://news.google.com/rss/search?q={words}%20when%3A3d&hl=en-US&gl=US&ceid=US:en");
        out.push(Feed {
            source: "Google News",
            url,
            topic: Topic::Crypto,
            asset: Some(a.symbol.clone()),
            google: true,
        });
    }
    out
}

/// News about these and the markets in general. One broken feed doesn't hide the others.
pub async fn news(net: &Net, assets: &[Followed], max_hours: i64) -> Vec<Story> {
    const ACCEPT: [(&str, &str); 1] = [("accept", "application/rss+xml, application/xml, text/xml")];
    let found: Vec<Vec<Story>> = stream::iter(feeds(assets))
        .map(|f| async move {
            let xml = match net.text(&f.url, &ACCEPT, Duration::from_secs(900)).await {
                Ok(xml) => xml,
                Err(e) => {
                    eprintln!("[news] {}: {e}", f.source);
                    return Vec::new();
                }
            };
            let Some(asset) = f.asset else { return parse_rss(&xml, f.source, f.topic) };
            if f.google {
                return parse_google(&xml, &asset);
            }
            let about = |s: Story| Story { assets: vec![asset.clone()], ..s };
            parse_rss(&xml, f.source, f.topic).into_iter().map(about).collect()
        })
        .buffered(8)
        .collect()
        .await;
    merge(found, assets, jiff::Timestamp::now().as_millisecond(), max_hours)
}

#[derive(Serialize)]
pub struct Page {
    stories: Vec<Story>,
    /// What there is news about, stocks first.
    assets: Vec<String>,
}

/// Enough stories for every filter on the page, without sending a thousand.
pub fn page(mut stories: Vec<Story>, followed: &[Followed]) -> Page {
    let mut named: Vec<String> = Vec::new();
    for a in stories.iter().flat_map(|s| &s.assets) {
        if !named.contains(a) {
            named.push(a.clone());
        }
    }
    let mut keep = vec![false; stories.len()];
    let mut mark = |most: usize, wanted: &dyn Fn(&Story) -> bool| {
        stories.iter().zip(&mut keep).filter(|(s, _)| wanted(s)).take(most).for_each(|(_, k)| *k = true);
    };
    for topic in [Topic::Crypto, Topic::Markets] {
        mark(60, &|s| s.topic == topic);
    }
    for a in &named {
        mark(50, &|s| s.assets.contains(a));
    }
    let mut kept = keep.into_iter();
    stories.retain(|_| kept.next().unwrap_or(false));
    stories.iter_mut().for_each(|s| s.display_only = false); // the page doesn't need to know

    let mut order: Vec<(bool, &str)> =
        followed.iter().map(|f| (f.market == Market::Crypto, f.symbol.as_str())).collect();
    order.sort_unstable();
    let mut assets: Vec<String> = Vec::new();
    for (_, symbol) in order {
        if named.iter().any(|n| n == symbol) && !assets.iter().any(|a| a == symbol) {
            assets.push(symbol.to_owned());
        }
    }
    Page { stories, assets }
}
