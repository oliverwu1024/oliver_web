//! The encrypted boxes everything private is stored in:
//! `<version>.<iv>.<tag>.<ciphertext>`, base64 parts, AES-256-GCM. The same
//! format as `lib/portfolio/box.mjs`, so both versions can read each other's.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;

/// The version that means "locked with DATA_ENCRYPTION_KEY".
pub const VERSION: &str = "v2";
const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;

/// Never says what was inside, or anything about the key.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum BoxError {
    #[error("the encryption key must be 32 bytes, in base64")]
    Key,
    #[error("unrecognised stored data format")]
    Format,
    #[error("the key is wrong or the stored data was changed")]
    Locked,
}

pub struct Key(Aes256Gcm);

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Key([hidden])")
    }
}

impl Key {
    pub fn parse(base64: &str) -> Result<Self, BoxError> {
        let bytes = STANDARD.decode(base64.trim()).map_err(|_| BoxError::Key)?;
        Aes256Gcm::new_from_slice(&bytes).map(Self).map_err(|_| BoxError::Key)
    }

    pub fn open(&self, sealed: &str) -> Result<String, BoxError> {
        let parts: Vec<&str> = sealed.split('.').collect();
        let [VERSION, iv, tag, data] = parts[..] else {
            return Err(BoxError::Format);
        };
        let decode = |s: &str| STANDARD.decode(s).map_err(|_| BoxError::Format);
        let (iv, tag, mut data) = (decode(iv)?, decode(tag)?, decode(data)?);
        let iv: [u8; IV_BYTES] = iv.try_into().map_err(|_| BoxError::Format)?;
        if tag.len() != TAG_BYTES {
            return Err(BoxError::Format);
        }
        data.extend(tag);
        let plain = self.0.decrypt(&Nonce::from(iv), data.as_slice()).map_err(|_| BoxError::Locked)?;
        String::from_utf8(plain).map_err(|_| BoxError::Format)
    }

    pub fn seal(&self, plain: &str) -> Result<String, BoxError> {
        let mut iv = [0u8; IV_BYTES];
        getrandom::fill(&mut iv).map_err(|_| BoxError::Locked)?;
        let mut data = self.0.encrypt(&Nonce::from(iv), plain.as_bytes()).map_err(|_| BoxError::Locked)?;
        let tag = data.split_off(data.len() - TAG_BYTES);
        Ok([VERSION, &STANDARD.encode(iv), &STANDARD.encode(tag), &STANDARD.encode(data)].join("."))
    }
}
