//! Native client for Folio's two-device pairing, encrypted page mailbox, and WebRTC transfer.

mod connection;
mod mailbox;
mod progress;
mod transfer;

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, mpsc as std_mpsc},
    thread,
};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use tokio::{
    runtime,
    sync::{mpsc, watch},
    task::JoinHandle,
};

use connection::Session;
use mailbox::{Mailbox, random_code, valid_hex};
use progress::ProgressCommand;

#[derive(Clone, Serialize, Deserialize)]
pub struct Paired {
    pub secret: String,
    pub host: bool,
}

#[derive(Clone)]
pub struct Book {
    pub id: String,
    pub title: String,
    pub format: String,
    pub path: PathBuf,
    pub size: u64,
}

#[derive(Clone)]
pub struct Position {
    pub id: String,
    pub index: usize,
    pub count: usize,
}

pub enum Command {
    Host,
    Join(String),
    Approve(String),
    Reconnect,
    Unlink,
    Cancel,
    UpdateLibrary(Vec<Book>),
    SyncProgress {
        books: Vec<Position>,
        open: Option<String>,
    },
    ResolveProgress {
        id: String,
        keep_local: bool,
    },
    ProgressApplied {
        id: String,
        receipt: u64,
        applied: bool,
    },
    ImportResult {
        path: PathBuf,
        error: Option<String>,
    },
}

pub enum Event {
    Status(String),
    Invite(String),
    Confirmation(String),
    Bound(Option<Paired>),
    Received {
        id: String,
        file: Arc<NamedTempFile>,
        title: String,
    },
    Progress {
        id: String,
        previous: usize,
        index: usize,
        receipt: u64,
    },
    Conflict {
        id: String,
        local: usize,
        remote: usize,
    },
    ProgressStatus(String),
}

pub struct Pairing {
    command_tx: mpsc::UnboundedSender<Command>,
    event_rx: std_mpsc::Receiver<Event>,
}

impl Pairing {
    pub fn new(origin: &str, data_dir: &Path, bound: Option<Paired>) -> Result<Self> {
        let mailbox = Mailbox::new(origin)?;
        let data_dir = data_dir.to_owned();
        let transfers = data_dir.join("pair-transfers");
        fs::create_dir_all(&transfers)?;
        let runtime = runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let (command_tx, commands) = mpsc::unbounded_channel();
        let (event_tx, event_rx) = std_mpsc::channel();
        let (library, _) = watch::channel(Vec::new());
        let (snapshots, _) = watch::channel(Snapshot::default());
        thread::Builder::new()
            .name("folio-pairing".into())
            .spawn(move || {
                let worker = Worker {
                    mailbox,
                    data_dir,
                    transfers,
                    library,
                    snapshots,
                    events: Events(event_tx),
                    bound: bound.filter(|pair| valid_hex(&pair.secret, 64)),
                    connection: None,
                    progress: None,
                    generation: 0,
                };
                runtime.block_on(worker.run(commands));
            })?;
        Ok(Self {
            command_tx,
            event_rx,
        })
    }

    pub fn send(&self, command: Command) {
        let _ = self.command_tx.send(command);
    }

    pub fn try_recv(&self) -> Option<Event> {
        self.event_rx.try_recv().ok()
    }
}

#[derive(Clone)]
struct Events(std_mpsc::Sender<Event>);

impl Events {
    fn emit(&self, event: Event) {
        let _ = self.0.send(event);
    }

    fn status(&self, message: impl Into<String>) {
        self.emit(Event::Status(message.into()));
    }
}

#[derive(Clone, Default)]
struct Snapshot {
    books: Vec<Position>,
    open: Option<String>,
}

struct ImportOutcome {
    path: PathBuf,
    error: Option<String>,
}

struct LiveConnection {
    cancel: watch::Sender<()>,
    approval: watch::Sender<Option<String>>,
    imports: mpsc::UnboundedSender<ImportOutcome>,
}

impl Drop for LiveConnection {
    fn drop(&mut self) {
        self.cancel.send_replace(());
    }
}

struct ProgressTask {
    task: JoinHandle<()>,
    commands: mpsc::UnboundedSender<ProgressCommand>,
}

impl Drop for ProgressTask {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Worker {
    mailbox: Mailbox,
    data_dir: PathBuf,
    transfers: PathBuf,
    library: watch::Sender<Vec<Book>>,
    snapshots: watch::Sender<Snapshot>,
    events: Events,
    bound: Option<Paired>,
    connection: Option<LiveConnection>,
    progress: Option<ProgressTask>,
    generation: u64,
}

impl Worker {
    async fn run(mut self, mut commands: mpsc::UnboundedReceiver<Command>) {
        let (enrolled_tx, mut enrolled) = mpsc::unbounded_channel();
        if let Some(pair) = self.bound.clone() {
            self.start_progress(pair.clone());
            self.connect(pair, false, enrolled_tx.clone());
        }
        loop {
            tokio::select! {
                command = commands.recv() => {
                    let Some(command) = command else { return; };
                    self.handle(command, &enrolled_tx);
                }
                completed = enrolled.recv() => {
                    let Some((generation, pair)) = completed else { return; };
                    if generation == self.generation {
                        self.bound = Some(pair.clone());
                        self.events.emit(Event::Bound(Some(pair.clone())));
                        self.start_progress(pair);
                    }
                }
            }
        }
    }

    fn handle(&mut self, command: Command, enrolled: &mpsc::UnboundedSender<(u64, Paired)>) {
        match command {
            Command::Host if self.bound.is_none() => {
                let secret = random_code();
                self.events.emit(Event::Invite(secret.clone()));
                self.connect(Paired { secret, host: true }, true, enrolled.clone());
            }
            Command::Join(secret) if self.bound.is_none() => {
                let secret = secret.trim().to_owned();
                if valid_hex(&secret, 48) {
                    self.connect(
                        Paired {
                            secret,
                            host: false,
                        },
                        true,
                        enrolled.clone(),
                    );
                } else {
                    self.events.status("Check the pairing code and try again.");
                }
            }
            Command::Reconnect => {
                if let Some(pair) = self.bound.clone() {
                    self.connect(pair, false, enrolled.clone());
                }
            }
            Command::Approve(pin) => {
                if let Some(connection) = &self.connection {
                    connection.approval.send_replace(Some(pin));
                }
            }
            Command::Cancel if self.bound.is_none() => {
                self.disconnect();
                self.events.status("Pairing canceled");
            }
            Command::Unlink => {
                self.disconnect();
                self.progress = None;
                self.bound = None;
                self.events.emit(Event::Bound(None));
                self.events.emit(Event::ProgressStatus(String::new()));
                self.events.status("Devices unlinked");
            }
            Command::UpdateLibrary(books) => {
                self.library.send_replace(books);
            }
            Command::SyncProgress { books, open } => {
                self.snapshots.send_replace(Snapshot { books, open });
            }
            Command::ResolveProgress { id, keep_local } => {
                if let Some(progress) = &self.progress {
                    let _ = progress
                        .commands
                        .send(ProgressCommand::Resolve { id, keep_local });
                }
            }
            Command::ProgressApplied {
                id,
                receipt,
                applied,
            } => {
                if let Some(progress) = &self.progress {
                    let _ = progress.commands.send(ProgressCommand::Applied {
                        id,
                        receipt,
                        applied,
                    });
                }
            }
            Command::ImportResult { path, error } => {
                if let Some(connection) = &self.connection {
                    let _ = connection.imports.send(ImportOutcome { path, error });
                }
            }
            _ => {}
        }
    }

    fn disconnect(&mut self) {
        self.connection = None;
        self.generation = self.generation.wrapping_add(1);
    }

    fn connect(
        &mut self,
        pair: Paired,
        initial: bool,
        enrolled: mpsc::UnboundedSender<(u64, Paired)>,
    ) {
        self.disconnect();
        let (cancel, cancelled) = watch::channel(());
        let (approval, approvals) = watch::channel(None);
        let (imports, outcomes) = mpsc::unbounded_channel();
        let session = Session {
            pair,
            initial,
            directory: self.transfers.clone(),
            library: self.library.subscribe(),
            approval: approvals,
            cancel: cancelled,
            imports: outcomes,
            enrolled,
            generation: self.generation,
            events: self.events.clone(),
        };
        tokio::spawn(session.run(self.mailbox.clone()));
        self.connection = Some(LiveConnection {
            cancel,
            approval,
            imports,
        });
    }

    fn start_progress(&mut self, pair: Paired) {
        let events = self.events.clone();
        let mailbox = self.mailbox.clone();
        let directory = self.data_dir.clone();
        let snapshots = self.snapshots.subscribe();
        let (commands, progress_commands) = mpsc::unbounded_channel();
        let task = tokio::spawn(async move {
            progress::run(
                mailbox,
                pair,
                &directory,
                snapshots,
                progress_commands,
                events,
            )
            .await;
        });
        self.progress = Some(ProgressTask { task, commands });
    }
}
