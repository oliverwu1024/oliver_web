//! Numbers as text, exactly as the website's JavaScript writes them.

/// Rounds a plain decimal like "12.345", with a half going up.
fn round(digits: &str, decimals: usize) -> String {
    let (whole, part) = digits.split_once('.').unwrap_or((digits, ""));
    let up = part.as_bytes().get(decimals).is_some_and(|d| *d >= b'5');
    let mut out: Vec<u8> = whole.bytes().chain(part.bytes().chain(std::iter::repeat(b'0')).take(decimals)).collect();
    if up {
        let nines = out.iter().rev().take_while(|d| **d == b'9').count();
        let at = out.len() - nines;
        out[at..].fill(b'0');
        match at.checked_sub(1) {
            Some(i) => out[i] += 1,
            None => out.insert(0, b'1'),
        }
    }
    let mut out = String::from_utf8(out).unwrap_or_default();
    if decimals > 0 {
        out.insert(out.len() - decimals, '.');
    }
    out
}

/// A fixed number of decimals, for numbers from zero up. Like `toFixed`, it goes by the number's exact value.
pub fn fixed(v: f64, decimals: usize) -> String {
    round(&format!("{v:.60}"), decimals)
}

/// US dollars, like $1,234.50. Formatting goes by the number as written, so 1.005 becomes $1.01.
pub fn money(v: f64) -> String {
    let digits = round(&v.abs().to_string(), 2);
    let whole = digits.len() - 3;
    let mut out = String::from(if v < 0.0 { "-$" } else { "$" });
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && i < whole && (whole - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A price: cents from a dollar up, and four meaningful digits below that.
pub fn price(v: f64) -> String {
    if v >= 1.0 {
        return money(v);
    }
    let digits = v.max(0.0).to_string();
    let zeros = digits.bytes().skip(2).take_while(|d| *d == b'0').count();
    let rounded = round(&digits, zeros + 4);
    format!("${}", rounded.trim_end_matches('0').trim_end_matches('.'))
}

/// A percentage, like 12.30% or −12.30%.
pub fn percent(v: f64) -> String {
    format!("{}{}%", if v < 0.0 { "−" } else { "" }, fixed(v.abs(), 2))
}

/// A percentage with its direction, like +12.30%.
pub fn signed_percent(v: f64) -> String {
    format!("{}{}%", if v >= 0.0 { "+" } else { "−" }, fixed(v.abs(), 2))
}

/// Like JavaScript's `toLocaleString`: commas, and up to this many decimals. For numbers from zero up.
pub fn grouped(v: f64, most: usize) -> String {
    let digits = round(&v.to_string(), most);
    let (whole, part) = digits.split_once('.').unwrap_or((&digits, ""));
    let mut out = String::new();
    for (i, c) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    let part = part.trim_end_matches('0');
    if part.is_empty() { out } else { format!("{out}.{part}") }
}

/// A number as short as it can be written.
pub fn count(v: f64) -> String {
    if v == 0.0 { "0".to_owned() } else { v.to_string() }
}
