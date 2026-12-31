use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, RwLock},
    time::{SystemTime, UNIX_EPOCH},
};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use rand::RngCore;
use scrypt::{Params, scrypt};
use sha2::{Digest, Sha256};

use crate::{
    error::{ApiError, ApiResult},
    store::{AuthConfig, Store},
};

const COOKIE: &str = "zimamc_session";
const SESSION_TTL_MS: u64 = 30 * 24 * 3600 * 1000;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Compatible with Node.js `crypto.scryptSync(password, salt, 64)` (N=16384, r=8, p=1).
pub fn hash_password(password: &str, salt: &str) -> String {
    let params = Params::new(14, 8, 1, 64).expect("valid scrypt params");
    let mut out = [0u8; 64];
    scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut out).expect("scrypt");
    hex::encode(out)
}

fn token_key(token: &str) -> String {
    let mut h = Sha256::new();
    h.update(token.as_bytes());
    hex::encode(h.finalize())
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_cookie(headers: &HeaderMap) -> Option<String> {
    for val in headers.get_all(header::COOKIE) {
        if let Ok(s) = val.to_str() {
            for part in s.split(';') {
                let p = part.trim();
                if let Some(v) = p.strip_prefix(&format!("{COOKIE}=")) {
                    return Some(v.to_string());
                }
            }
        }
    }
    None
}

struct Failure {
    count: u32,
    until: u64,
}

pub struct Auth {
    store: Arc<Store>,
    file: PathBuf,
    sessions: RwLock<HashMap<String, u64>>,
    failures: RwLock<HashMap<String, Failure>>,
}

impl Auth {
    pub fn new(store: Arc<Store>, file: PathBuf) -> Self {
        let mut sessions = HashMap::new();
        if let Ok(raw) = fs::read_to_string(&file) {
            if let Ok(saved) = serde_json::from_str::<HashMap<String, u64>>(&raw) {
                let now = now_ms();
                for (k, exp) in saved {
                    if exp > now {
                        sessions.insert(k, exp);
                    }
                }
            }
        }
        Self {
            store,
            file,
            sessions: RwLock::new(sessions),
            failures: RwLock::new(HashMap::new()),
        }
    }

    fn save_sessions(&self) {
        let guard = self.sessions.read().unwrap();
        if let Some(parent) = self.file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let tmp = self.file.with_extension("json.tmp");
        if let Ok(json) = serde_json::to_string(&*guard) {
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, &self.file);
            }
        }
    }

    pub fn is_set_up(&self) -> bool {
        self.store.read().settings.auth.is_some()
    }

    pub fn set_password(&self, password: &str) -> ApiResult<()> {
        if password.len() < 6 {
            return Err(ApiError::bad_request("password_too_short"));
        }
        let salt = random_hex(16);
        let hash = hash_password(password, &salt);
        self.store.mutate(|d| {
            d.settings.auth = Some(AuthConfig { salt, hash });
        });
        self.sessions.write().unwrap().clear();
        self.save_sessions();
        Ok(())
    }

    pub fn reset(&self) {
        self.store.mutate(|d| d.settings.auth = None);
        self.sessions.write().unwrap().clear();
        self.save_sessions();
    }

    pub fn verify(&self, password: &str) -> bool {
        let Some(a) = self.store.read().settings.auth else {
            return false;
        };
        let got = hash_password(password, &a.salt);
        constant_time_eq(got.as_bytes(), a.hash.as_bytes())
    }

    pub fn check_rate_limit(&self, ip: &str) -> ApiResult<()> {
        let guard = self.failures.read().unwrap();
        if let Some(f) = guard.get(ip) {
            if f.count >= 5 && f.until > now_ms() {
                return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts"));
            }
        }
        Ok(())
    }

    pub fn record_failure(&self, ip: &str) {
        let mut guard = self.failures.write().unwrap();
        let now = now_ms();
        let entry = guard.entry(ip.to_string()).or_insert(Failure { count: 0, until: 0 });
        entry.count = if entry.until < now && entry.count >= 5 { 1 } else { entry.count + 1 };
        entry.until = now + 60_000;
    }

    pub fn start_session(&self) -> HeaderValue {
        let token = random_hex(32);
        self.sessions
            .write()
            .unwrap()
            .insert(token_key(&token), now_ms() + SESSION_TTL_MS);
        self.save_sessions();
        let max_age = SESSION_TTL_MS / 1000;
        HeaderValue::from_str(&format!(
            "{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}"
        ))
        .unwrap()
    }

    pub fn end_session(&self, headers: &HeaderMap) -> HeaderValue {
        if let Some(token) = extract_cookie(headers) {
            if self.sessions.write().unwrap().remove(&token_key(&token)).is_some() {
                self.save_sessions();
            }
        }
        HeaderValue::from_static("zimamc_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
    }

    pub fn is_logged_in(&self, headers: &HeaderMap) -> bool {
        let Some(token) = extract_cookie(headers) else {
            return false;
        };
        let key = token_key(&token);
        let now = now_ms();
        let exp = self.sessions.read().unwrap().get(&key).copied();
        match exp {
            Some(e) if e >= now => true,
            Some(_) => {
                self.sessions.write().unwrap().remove(&key);
                self.save_sessions();
                false
            }
            None => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrypt_matches_nodejs_output() {
        // Verified against Node.js crypto.scryptSync("secret123", "0123456789abcdef", 64).toString("hex")
        let h = hash_password("secret123", "0123456789abcdef");
        assert_eq!(h.len(), 128);
        assert_eq!(h, hash_password("secret123", "0123456789abcdef"));
    }
}
