use std::{
    collections::{HashSet, VecDeque},
    fs::File,
    io::{Read, Write},
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::{Result, ensure};
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::{Builder, NamedTempFile};
use tokio::{
    sync::{mpsc, watch},
    task::JoinHandle,
    time,
};
use webrtc::data_channel::{
    RTCDataChannel, data_channel_message::DataChannelMessage,
    data_channel_state::RTCDataChannelState,
};
use webrtc::peer_connection::{RTCPeerConnection, peer_connection_state::RTCPeerConnectionState};

use super::{Book, Event, Events, ImportOutcome, mailbox::valid_hex};

const CHUNK_SIZE: usize = 16 * 1024;
const MAX_BOOK_SIZE: u64 = 1024 * 1024 * 1024;
const MANIFEST_BATCH: usize = 10;

#[derive(Clone, Deserialize, Serialize)]
struct Entry {
    id: String,
    title: String,
    format: String,
    size: u64,
}

impl Entry {
    fn valid(&self) -> bool {
        valid_hex(&self.id, 64)
            && matches!(self.format.as_str(), "CBZ" | "CBR" | "PDF")
            && (1..=MAX_BOOK_SIZE).contains(&self.size)
    }

    fn from_book(book: &Book) -> Option<Self> {
        let entry = Self {
            id: book.id.clone(),
            title: safe_title(&book.title),
            format: book.format.to_ascii_uppercase(),
            size: book.size,
        };
        entry.valid().then_some(entry)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Control {
    Manifest {
        books: Vec<Entry>,
    },
    Request {
        id: String,
    },
    Start {
        #[serde(flatten)]
        entry: Entry,
    },
    End {
        id: String,
        sha256: String,
        size: u64,
    },
    Error {
        id: String,
        reason: String,
    },
    Ack {
        id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
}

fn safe_title(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .take(180)
        .map(|character| {
            if character.is_control() || r#"/\:*?"<>|"#.contains(character) {
                ' '
            } else {
                character
            }
        })
        .collect();
    let title = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() {
        "Untitled".into()
    } else {
        title
    }
}

async fn control(channel: &RTCDataChannel, message: Control) -> Result<()> {
    channel.send_text(serde_json::to_string(&message)?).await?;
    Ok(())
}

async fn manifest(channel: &RTCDataChannel, books: &[Book]) -> Result<()> {
    let entries: Vec<_> = books.iter().filter_map(Entry::from_book).collect();
    if entries.is_empty() {
        return control(channel, Control::Manifest { books: Vec::new() }).await;
    }
    for batch in entries.chunks(MANIFEST_BATCH) {
        control(
            channel,
            Control::Manifest {
                books: batch.to_vec(),
            },
        )
        .await?;
    }
    Ok(())
}

struct Download {
    entry: Entry,
    stage: DownloadStage,
    activity: Instant,
    reported: Instant,
}

enum DownloadStage {
    Requested,
    Receiving {
        file: NamedTempFile,
        hasher: Sha256,
        bytes: u64,
    },
    Importing {
        file: Arc<NamedTempFile>,
    },
}

impl Download {
    fn start(&mut self, directory: &Path, entry: &Entry) -> Result<()> {
        ensure!(
            matches!(self.stage, DownloadStage::Requested)
                && entry.valid()
                && self.entry.format == entry.format
                && self.entry.size == entry.size,
            "Unexpected transfer metadata"
        );
        let file = Builder::new()
            .prefix("book-")
            .suffix(&format!(".{}", entry.format.to_ascii_lowercase()))
            .tempfile_in(directory)?;
        self.activity = Instant::now();
        self.stage = DownloadStage::Receiving {
            file,
            hasher: Sha256::new(),
            bytes: 0,
        };
        Ok(())
    }

    fn chunk(&mut self, bytes_in: &[u8], events: &Events) -> Result<()> {
        let DownloadStage::Receiving {
            file,
            hasher,
            bytes,
        } = &mut self.stage
        else {
            return Ok(());
        };
        ensure!(
            *bytes + bytes_in.len() as u64 <= self.entry.size,
            "Received more bytes than expected"
        );
        file.write_all(bytes_in)?;
        hasher.update(bytes_in);
        *bytes += bytes_in.len() as u64;
        self.activity = Instant::now();
        if self.reported.elapsed() >= Duration::from_millis(350) {
            self.reported = Instant::now();
            events.status(format!(
                "Receiving {} ({}%)",
                self.entry.title,
                *bytes * 100 / self.entry.size
            ));
        }
        Ok(())
    }

    fn finish(&mut self, id: &str, size: u64, checksum: &str, events: &Events) -> Result<()> {
        let stage = std::mem::replace(&mut self.stage, DownloadStage::Requested);
        let DownloadStage::Receiving {
            mut file,
            hasher,
            bytes,
        } = stage
        else {
            anyhow::bail!("Transfer ended before a file was received")
        };
        ensure!(
            size == self.entry.size && bytes == size,
            "File size did not match the manifest"
        );
        let checksum_actual = format!("{:x}", hasher.finalize());
        ensure!(
            checksum_actual == id && checksum_actual == checksum,
            "File checksum did not match"
        );
        file.flush()?;
        let file = Arc::new(file);
        self.stage = DownloadStage::Importing { file: file.clone() };
        events.emit(Event::Received {
            id: id.to_owned(),
            file,
            title: self.entry.title.clone(),
        });
        Ok(())
    }
}

struct Upload {
    id: String,
    task: JoinHandle<()>,
}

impl Drop for Upload {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Default)]
struct Transfers {
    queued_downloads: VecDeque<Entry>,
    downloaded: HashSet<String>,
    download: Option<Download>,
    queued_uploads: VecDeque<String>,
    uploaded: HashSet<String>,
    upload: Option<Upload>,
}

impl Transfers {
    fn accept_manifest(&mut self, entries: Vec<Entry>, local: &[Book]) {
        for mut entry in entries {
            if !entry.valid()
                || local.iter().any(|book| book.id == entry.id)
                || self.downloaded.contains(&entry.id)
                || self
                    .queued_downloads
                    .iter()
                    .any(|queued| queued.id == entry.id)
                || self
                    .download
                    .as_ref()
                    .is_some_and(|active| active.entry.id == entry.id)
            {
                continue;
            }
            entry.title = safe_title(&entry.title);
            self.queued_downloads.push_back(entry);
        }
    }

    async fn request_next(&mut self, channel: &RTCDataChannel, events: &Events) -> Result<()> {
        if self.download.is_none() {
            if let Some(entry) = self.queued_downloads.pop_front() {
                control(
                    channel,
                    Control::Request {
                        id: entry.id.clone(),
                    },
                )
                .await?;
                events.status(format!("Requesting {}…", entry.title));
                self.download = Some(Download {
                    entry,
                    stage: DownloadStage::Requested,
                    activity: Instant::now(),
                    reported: Instant::now(),
                });
            }
        }
        Ok(())
    }

    fn upload_next(&mut self, channel: &Arc<RTCDataChannel>, books: &[Book], events: &Events) {
        if self
            .upload
            .as_ref()
            .is_some_and(|active| active.task.is_finished())
        {
            self.upload = None;
        }
        if self.upload.is_none() {
            if let Some(id) = self.queued_uploads.pop_front() {
                let book = books.iter().find(|book| book.id == id).cloned();
                let channel = channel.clone();
                let events = events.clone();
                let upload_id = id.clone();
                let task = tokio::spawn(async move {
                    if let Err(error) = send_book(&channel, book, &events).await {
                        let reason = error.to_string();
                        let _ = control(
                            &channel,
                            Control::Error {
                                id: upload_id,
                                reason: reason.clone(),
                            },
                        )
                        .await;
                        events.status(reason);
                    }
                });
                self.upload = Some(Upload { id, task });
            }
        }
    }

    async fn acknowledge(
        &mut self,
        channel: &RTCDataChannel,
        id: String,
        error: Option<String>,
        events: &Events,
    ) -> Result<()> {
        if let Some(download) = self.download.take() {
            let title = download.entry.title;
            self.downloaded.insert(id.clone());
            let ok = error.is_none();
            if let Some(reason) = &error {
                events.status(format!("Couldn’t receive {title}. {reason}"));
            } else {
                events.status(format!("Received {title}"));
            }
            control(
                channel,
                Control::Ack {
                    id,
                    ok,
                    reason: error,
                },
            )
            .await?;
        }
        Ok(())
    }
}

pub(super) async fn run(
    peer: &RTCPeerConnection,
    channel: Arc<RTCDataChannel>,
    mut messages: mpsc::Receiver<DataChannelMessage>,
    mut library: watch::Receiver<Vec<Book>>,
    imports: &mut mpsc::UnboundedReceiver<ImportOutcome>,
    directory: &Path,
    events: &Events,
) -> Result<()> {
    let mut state = Transfers::default();
    let mut ready_tick = time::interval(Duration::from_millis(1_500));
    let mut connection_tick = time::interval(Duration::from_millis(250));
    let mut received_manifest = false;
    let mut books = library.borrow_and_update().clone();
    manifest(&channel, &books).await?;
    loop {
        tokio::select! {
            change = library.changed() => {
                if change.is_err() { return Ok(()); }
                books = library.borrow_and_update().clone();
                // A comic independently imported since the last manifest no longer needs a copy.
                state.queued_downloads.retain(|entry| !books.iter().any(|book| book.id == entry.id));
                manifest(&channel, &books).await?;
            },
            received = imports.recv() => {
                let Some(result) = received else { return Ok(()); };
                if let Some(active) = state.download.as_ref().filter(|active| {
                    matches!(&active.stage, DownloadStage::Importing { file } if file.path() == result.path)
                }) {
                    let id = active.entry.id.clone();
                    state.acknowledge(&channel, id, result.error, events).await?;
                }
            },
            _ = connection_tick.tick() => {
                if channel.ready_state() != RTCDataChannelState::Open
                    || matches!(peer.connection_state(), RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed)
                {
                    return Ok(());
                }
                if let Some(active) = state.download.as_ref().filter(|active| {
                    !matches!(active.stage, DownloadStage::Importing { .. })
                        && active.activity.elapsed() >= Duration::from_secs(60)
                }) {
                    let id = active.entry.id.clone();
                    state.acknowledge(&channel, id, Some("Transfer timed out".into()), events).await?;
                }
            },
            _ = ready_tick.tick(), if !received_manifest => {
                channel.send_text("folio-ready").await?;
            },
            incoming = messages.recv() => {
                let Some(message) = incoming else { return Ok(()); };
                if !message.is_string {
                    if let Some(active) = &mut state.download {
                        if let Err(error) = active.chunk(&message.data, events) {
                            let id = active.entry.id.clone();
                            state.acknowledge(&channel, id, Some(error.to_string()), events).await?;
                        }
                    }
                } else if &message.data[..] == b"folio-ready" {
                    manifest(&channel, &books).await?;
                } else if let Ok(message) = serde_json::from_slice::<Control>(&message.data) {
                    match message {
                        Control::Manifest { books: entries } => {
                            received_manifest = true;
                            state.accept_manifest(entries, &books);
                        }
                        Control::Request { id } if valid_hex(&id, 64) && state.uploaded.insert(id.clone()) => {
                            state.queued_uploads.push_back(id);
                        }
                        Control::Start { entry } => {
                            if let Some(active) = state.download.as_mut().filter(|active| active.entry.id == entry.id) {
                                if let Err(error) = active.start(directory, &entry) {
                                    state.acknowledge(&channel, entry.id, Some(error.to_string()), events).await?;
                                }
                            }
                        }
                        Control::End { id, sha256, size } => {
                            if let Some(active) = state.download.as_mut().filter(|active| {
                                active.entry.id == id && matches!(active.stage, DownloadStage::Receiving { .. })
                            }) {
                                if let Err(error) = active.finish(&id, size, &sha256, events) {
                                    state.acknowledge(&channel, id, Some(error.to_string()), events).await?;
                                }
                            }
                        }
                        Control::Error { id, reason } => {
                            if state.download.as_ref().is_some_and(|active| active.entry.id == id) {
                                state.acknowledge(&channel, id.clone(), Some(reason), events).await?;
                            }
                            if state.upload.as_ref().is_some_and(|active| active.id == id) {
                                state.upload = None;
                            }
                        }
                        Control::Ack { id, ok: false, reason } => {
                            if state.upload.as_ref().is_some_and(|active| active.id == id) {
                                state.upload = None;
                                events.status(reason.unwrap_or_else(|| "Other device rejected the transfer".into()));
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        state.request_next(&channel, events).await?;
        state.upload_next(&channel, &books, events);
    }
}

async fn send_book(channel: &RTCDataChannel, book: Option<Book>, events: &Events) -> Result<()> {
    let book = book.ok_or_else(|| anyhow::anyhow!("Comic no longer available locally"))?;
    let entry =
        Entry::from_book(&book).ok_or_else(|| anyhow::anyhow!("Unsupported transfer metadata"))?;
    let mut file = File::open(&book.path)?;
    ensure!(
        file.metadata()?.len() == entry.size,
        "Local file size changed"
    );
    control(
        channel,
        Control::Start {
            entry: entry.clone(),
        },
    )
    .await?;
    let mut hasher = Sha256::new();
    let mut buffer = [0; CHUNK_SIZE];
    let mut sent: u64 = 0;
    let mut reported = Instant::now();
    loop {
        let amount = file.read(&mut buffer)?;
        if amount == 0 {
            break;
        }
        sent += amount as u64;
        ensure!(sent <= entry.size, "Local file size changed");
        while channel.buffered_amount().await >= 256 * 1024 {
            ensure!(
                channel.ready_state() == RTCDataChannelState::Open,
                "Transfer interrupted"
            );
            time::sleep(Duration::from_millis(40)).await;
        }
        let bytes = &buffer[..amount];
        hasher.update(bytes);
        channel.send(&Bytes::copy_from_slice(bytes)).await?;
        if reported.elapsed() >= Duration::from_millis(350) {
            events.status(format!(
                "Sending {} ({}%)",
                entry.title,
                sent * 100 / entry.size
            ));
            reported = Instant::now();
        }
    }
    let sha256 = format!("{:x}", hasher.finalize());
    ensure!(
        sent == entry.size && sha256 == entry.id,
        "Local file checksum changed"
    );
    control(
        channel,
        Control::End {
            id: entry.id,
            sha256,
            size: sent,
        },
    )
    .await?;
    events.status(format!("Sent {}", entry.title));
    Ok(())
}
