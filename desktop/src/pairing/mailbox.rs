use std::time::Duration;

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, OsRng, Payload, rand_core::RngCore},
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(super) fn random_code() -> String {
    let mut bytes = [0; 24];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn digest(input: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(input))
}

pub(super) fn valid_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Clone)]
pub(super) struct Mailbox {
    client: Client,
    endpoint: Url,
    origin: String,
}

#[derive(Serialize)]
struct Request<'a> {
    key: &'a str,
    kind: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rev: Option<u64>,
}

#[derive(Deserialize)]
struct Reply {
    rev: u64,
    body: Option<String>,
}

pub(super) struct Record {
    pub(super) rev: u64,
    pub(super) value: String,
}

impl Mailbox {
    pub(super) fn new(origin: &str) -> Result<Self> {
        let url = Url::parse(origin)?;
        ensure!(
            url.scheme() == "https"
                || (url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))),
            "Folio sync requires HTTPS"
        );
        Ok(Self {
            origin: url.origin().ascii_serialization(),
            endpoint: url.join("/api/sync")?,
            client: Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(Policy::none())
                .build()?,
        })
    }

    pub(super) async fn call(
        &self,
        secret: &str,
        kind: &str,
        slot: &str,
        value: Option<&str>,
        rev: Option<u64>,
    ) -> Result<Record> {
        let key = digest(format!("folio/access/{secret}/{kind}/{slot}"));
        let cipher = Aes256Gcm::new(&Sha256::digest(format!("folio/content/{secret}")));
        let body = value
            .map(|value| encrypt(&cipher, &key, rev.unwrap_or_default() + 1, value))
            .transpose()?;
        let reply = self
            .client
            .post(self.endpoint.clone())
            .header("Origin", &self.origin)
            .json(&Request {
                key: &key,
                kind,
                body,
                rev,
            })
            .send()
            .await
            .context("Could not reach the Folio sync service")?;
        ensure!(
            reply.status() != StatusCode::CONFLICT,
            "Changed on other device"
        );
        ensure!(
            reply.status().is_success(),
            "Sync unavailable ({})",
            reply.status()
        );
        let reply: Reply = reply.json().await?;
        let value = match reply.body {
            Some(body) if !body.is_empty() => decrypt(&cipher, &key, reply.rev, &body)?,
            _ => String::new(),
        };
        Ok(Record {
            rev: reply.rev,
            value,
        })
    }
}

fn encrypt(cipher: &Aes256Gcm, key: &str, revision: u64, value: &str) -> Result<String> {
    let mut iv = [0; 12];
    OsRng.fill_bytes(&mut iv);
    let associated = format!("{key}/{revision}");
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: value.as_bytes(),
                aad: associated.as_bytes(),
            },
        )
        .map_err(|_| anyhow::anyhow!("Could not encrypt sync record"))?;
    let mut record = iv.to_vec();
    record.extend(ciphertext);
    Ok(STANDARD.encode(record))
}

fn decrypt(cipher: &Aes256Gcm, key: &str, revision: u64, value: &str) -> Result<String> {
    let record = STANDARD.decode(value)?;
    ensure!(record.len() >= 28, "Truncated sync record");
    let (iv, ciphertext) = record.split_at(12);
    let associated = format!("{key}/{revision}");
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(iv),
            Payload {
                msg: ciphertext,
                aad: associated.as_bytes(),
            },
        )
        .map_err(|_| anyhow::anyhow!("Could not authenticate sync record"))?;
    String::from_utf8(plaintext).context("Invalid sync record")
}
