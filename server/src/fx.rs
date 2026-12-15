//! Exchange rates, and the currency amounts are shown in.

use crate::net::Net;
use serde::Deserialize;
use std::collections::HashMap;
use std::time::Duration;

pub const CURRENCIES: [&str; 11] = ["USD", "AUD", "TWD", "EUR", "GBP", "CNY", "HKD", "SGD", "JPY", "NZD", "CAD"];
const HOUR: Duration = Duration::from_secs(3_600);

/// What the owner picked. `per_usd` turns US dollars into it.
#[derive(Clone, Debug, PartialEq)]
pub struct Display {
    pub currency: String,
    pub per_usd: f64,
}

#[derive(Deserialize)]
struct Reply {
    result: Option<String>,
    #[serde(default)]
    rates: HashMap<String, f64>,
}

/// US dollars for one unit of each currency. The European Central Bank's daily
/// rates first; a second source covers those it doesn't publish, like TWD.
/// None if not one of the currencies asked for has a rate.
pub async fn usd_rates(net: &Net, wanted: &[&str]) -> Option<HashMap<String, f64>> {
    let mut out = HashMap::from([("USD".to_owned(), 1.0)]);
    let need: Vec<&str> = wanted.iter().copied().filter(|c| *c != "USD").collect();
    if need.is_empty() {
        return Some(out);
    }
    if let Ok(ecb) = net.json::<Reply>("https://api.frankfurter.dev/v1/latest?base=USD", &[], HOUR).await {
        out.extend(ecb.rates.into_iter().filter(|(_, r)| *r > 0.0).map(|(c, r)| (c, 1.0 / r)));
    }
    if need.iter().any(|c| !out.contains_key(*c))
        && let Ok(other) = net.json::<Reply>("https://open.er-api.com/v6/latest/USD", &[], HOUR).await
        && other.result.as_deref() == Some("success")
    {
        for c in &need {
            if let Some(r) = other.rates.get(*c).filter(|r| **r > 0.0) {
                out.entry((*c).to_owned()).or_insert(1.0 / r);
            }
        }
    }
    need.iter().any(|c| out.contains_key(*c)).then_some(out)
}

/// The currency in the page's `pf_ccy` cookie, or US dollars.
pub fn chosen(cookies: &str) -> &'static str {
    let picked = cookies.split(';').find_map(|c| c.trim().strip_prefix("pf_ccy=")).unwrap_or("").to_ascii_uppercase();
    CURRENCIES.into_iter().find(|c| *c == picked).unwrap_or("USD")
}

/// Falls back to US dollars when there is no rate, so an amount is never shown under the wrong name.
pub async fn display(net: &Net, currency: &str) -> Display {
    let rate = usd_rates(net, &[currency]).await.and_then(|r| r.get(currency).copied());
    match rate {
        Some(r) => Display { currency: currency.to_owned(), per_usd: 1.0 / r },
        None => Display { currency: "USD".to_owned(), per_usd: 1.0 },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_currencies_are_accepted() {
        assert_eq!(chosen("a=1; pf_ccy=aud; b=2"), "AUD");
        for odd in ["", "pf_ccy=", "pf_ccy=XYZ", "xpf_ccy=AUD", "pf_ccy=AUD,EUR"] {
            assert_eq!(chosen(odd), "USD", "{odd}");
        }
    }
}
