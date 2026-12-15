//! A Bitcoin balance from an extended PUBLIC key: watch-only.
//!
//! Wallets use a fresh address for every payment, so this works the addresses
//! out from the key, both for receiving and for change, and looks until 20 in
//! a row were never used, which is the usual rule.

use crate::net::{Net, NetError};
use bitcoin::bip32::{ChildNumber, Xpub};
use bitcoin::secp256k1::Secp256k1;
use bitcoin::{Address, CompressedPublicKey, Network, base58};
use futures_util::future::try_join_all;
use serde::Deserialize;
use std::collections::HashMap;
use std::time::Duration;

const GAP: u32 = 20;
const MOST: u32 = 200;
const FRESH: Duration = Duration::from_secs(900);

#[derive(Debug, thiserror::Error)]
pub enum BitcoinError {
    #[error("BTC_XPUB contains a PRIVATE key — remove it immediately")]
    PrivateKey,
    #[error("BTC_XPUB has no recognisable xpub/ypub/zpub")]
    NoKey,
    #[error("Unsupported descriptor type (use a single-sig wallet)")]
    Descriptor,
    #[error("Could not derive public key")]
    Derive,
    #[error("blockchain.info returned incomplete data")]
    Incomplete,
    #[error(transparent)]
    Net(#[from] NetError),
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Legacy,
    Nested,
    Segwit,
}

pub struct Account {
    key: Xpub,
    kind: Kind,
}

/// The base58 text that follows a prefix like "xpub", with the prefix, if there are at least `min` characters of it.
fn find_key<'a>(text: &'a str, first: &str, rest: &str, min: usize) -> Option<&'a str> {
    let base58 = |c: char| c.is_ascii_alphanumeric() && !"0OIl".contains(c);
    text.match_indices(rest).find_map(|(i, _)| {
        let start = i.checked_sub(1)?;
        let tail = text.get(i + rest.len()..)?;
        let len = tail.find(|c| !base58(c)).unwrap_or(tail.len());
        (text.get(start..i).is_some_and(|c| first.contains(c)) && len >= min)
            .then(|| &text[start..i + rest.len() + len])
    })
}

impl Account {
    /// A bare extended public key, or a descriptor as wallets export it, like
    /// `wpkh([fingerprint/84'/0'/0']xpub.../0/*)#checksum`. A descriptor's
    /// wrapper decides the address type; otherwise the key's prefix does.
    pub fn parse(input: &str) -> Result<Self, BitcoinError> {
        let raw = input.trim();
        if find_key(raw, "xyzt", "prv", 20).is_some() {
            return Err(BitcoinError::PrivateKey);
        }
        let text = find_key(raw, "xyz", "pub", 100).ok_or(BitcoinError::NoKey)?;
        let lower = raw.to_ascii_lowercase();
        let wrapped = lower.find('(').is_some_and(|i| i > 0 && lower[..i].bytes().all(|b| b.is_ascii_lowercase()));
        let kind = if lower.starts_with("sh(wpkh(") {
            Kind::Nested
        } else if lower.starts_with("wpkh(") {
            Kind::Segwit
        } else if lower.starts_with("pkh(") {
            Kind::Legacy
        } else if wrapped {
            return Err(BitcoinError::Descriptor);
        } else {
            match &text[..1] {
                "z" => Kind::Segwit,
                "y" => Kind::Nested,
                _ => Kind::Legacy,
            }
        };
        let mut bytes = base58::decode_check(text).map_err(|_| BitcoinError::NoKey)?;
        // ypub and zpub are the same key as an xpub with another label in front.
        let label: [u8; 4] = bytes.get(..4).and_then(|b| b.try_into().ok()).ok_or(BitcoinError::NoKey)?;
        let expected = match &text[..1] {
            "z" => 0x04b2_4746,
            "y" => 0x049d_7cb2,
            _ => 0x0488_b21e,
        };
        if u32::from_be_bytes(label) != expected {
            return Err(BitcoinError::NoKey);
        }
        bytes[..4].copy_from_slice(&0x0488_b21e_u32.to_be_bytes());
        Ok(Self { key: Xpub::decode(&bytes).map_err(|_| BitcoinError::NoKey)?, kind })
    }

    /// `change` is 0 for receiving and 1 for change.
    pub fn address(&self, change: u32, index: u32) -> Result<String, BitcoinError> {
        let path = [ChildNumber::Normal { index: change }, ChildNumber::Normal { index }];
        let child = self.key.derive_pub(&Secp256k1::verification_only(), &path).map_err(|_| BitcoinError::Derive)?;
        let public = CompressedPublicKey(child.public_key);
        Ok(match self.kind {
            Kind::Legacy => Address::p2pkh(public, Network::Bitcoin),
            Kind::Nested => Address::p2shwpkh(&public, Network::Bitcoin),
            Kind::Segwit => Address::p2wpkh(&public, Network::Bitcoin),
        }
        .to_string())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Seen {
    pub sats: i64,
    pub used: bool,
}

/// Works through an account's addresses, up to 40 at a time.
pub struct Scan<'a> {
    account: &'a Account,
    start: u32,
    last_used: [i64; 2],
    done: [bool; 2],
    batch: Vec<(usize, u32, String)>,
    sats: i64,
}

impl<'a> Scan<'a> {
    pub fn new(account: &'a Account) -> Self {
        Self { account, start: 0, last_used: [-1; 2], done: [false; 2], batch: Vec::new(), sats: 0 }
    }

    /// The addresses to look up next. None once everything has been found.
    pub fn next_batch(&mut self) -> Result<Option<Vec<String>>, BitcoinError> {
        if self.start >= MOST || self.done == [true, true] {
            return Ok(None);
        }
        self.batch.clear();
        for chain in (0..2).filter(|c| !self.done[*c as usize]) {
            for index in self.start..self.start + GAP {
                self.batch.push((chain as usize, index, self.account.address(chain, index)?));
            }
        }
        Ok(Some(self.batch.iter().map(|(_, _, a)| a.clone()).collect()))
    }

    pub fn learn(&mut self, found: &HashMap<String, Seen>) -> Result<(), BitcoinError> {
        for (chain, index, address) in &self.batch {
            let seen = found.get(address).ok_or(BitcoinError::Incomplete)?;
            self.sats += seen.sats;
            if seen.used {
                self.last_used[*chain] = self.last_used[*chain].max(i64::from(*index));
            }
        }
        self.start += GAP;
        for chain in 0..2 {
            self.done[chain] = self.done[chain] || i64::from(self.start) - 1 - self.last_used[chain] >= i64::from(GAP);
        }
        Ok(())
    }

    pub fn bitcoins(&self) -> f64 {
        self.sats as f64 / 1e8
    }
}

async fn blockchain_info(net: &Net, addresses: &[String]) -> Result<HashMap<String, Seen>, BitcoinError> {
    #[derive(Deserialize)]
    struct Row {
        address: String,
        final_balance: i64,
        n_tx: i64,
    }
    #[derive(Deserialize)]
    struct Reply {
        #[serde(default)]
        addresses: Vec<Row>,
    }
    let url = format!("https://blockchain.info/multiaddr?active={}&n=0", addresses.join("%7C"));
    let reply: Reply = net.json(&url, &[], FRESH).await?;
    let out: HashMap<_, _> =
        reply.addresses.into_iter().map(|r| (r.address, Seen { sats: r.final_balance, used: r.n_tx > 0 })).collect();
    if out.len() == addresses.len() { Ok(out) } else { Err(BitcoinError::Incomplete) }
}

async fn mempool_one(net: &Net, address: &str) -> Result<(String, Seen), BitcoinError> {
    #[derive(Deserialize)]
    struct Stats {
        funded_txo_sum: i64,
        spent_txo_sum: i64,
        tx_count: i64,
    }
    #[derive(Deserialize)]
    struct Reply {
        chain_stats: Stats,
        mempool_stats: Stats,
    }
    let url = format!("https://mempool.space/api/address/{address}");
    let mut attempt = 0;
    let Reply { chain_stats: c, mempool_stats: m } = loop {
        match net.json(&url, &[], FRESH).await {
            Err(NetError::Status(_, 429)) if attempt < 2 => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(1_500 * attempt)).await;
            }
            answer => break answer?,
        }
    };
    let sats = c.funded_txo_sum - c.spent_txo_sum + m.funded_txo_sum - m.spent_txo_sum;
    Ok((address.to_owned(), Seen { sats, used: c.tx_count + m.tx_count > 0 }))
}

async fn lookup(net: &Net, addresses: &[String]) -> Result<HashMap<String, Seen>, BitcoinError> {
    match blockchain_info(net, addresses).await {
        Ok(found) => Ok(found),
        Err(e) => {
            eprintln!("[btc] {e}; falling back to mempool.space");
            let mut out = HashMap::new();
            for few in addresses.chunks(3) {
                out.extend(try_join_all(few.iter().map(|a| mempool_one(net, a))).await?);
            }
            Ok(out)
        }
    }
}

pub async fn balance(net: &Net, key: &str) -> Result<f64, BitcoinError> {
    let account = Account::parse(key)?;
    let mut scan = Scan::new(&account);
    while let Some(addresses) = scan.next_batch()? {
        scan.learn(&lookup(net, &addresses).await?)?;
    }
    Ok(scan.bitcoins())
}
