use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use tokio::{
    sync::{mpsc, watch},
    time,
};

use super::{
    Event, Events, Paired, Position, Snapshot,
    mailbox::{Mailbox, digest, valid_hex},
};

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
struct Revision {
    rev: u64,
    index: usize,
}

#[derive(Clone, Copy)]
struct Conflict {
    local: usize,
    remote: Revision,
}

#[derive(Default)]
struct State {
    revisions: BTreeMap<String, Revision>,
    conflicts: BTreeMap<String, Conflict>,
    choices: BTreeMap<String, (Conflict, bool)>,
    pending_updates: BTreeMap<String, PendingUpdate>,
}

struct PendingUpdate {
    receipt: u64,
    revision: Revision,
}

static NEXT_RECEIPT: AtomicU64 = AtomicU64::new(1);

pub(super) enum ProgressCommand {
    Resolve {
        id: String,
        keep_local: bool,
    },
    Applied {
        id: String,
        receipt: u64,
        applied: bool,
    },
}

pub(super) async fn run(
    mailbox: Mailbox,
    paired: Paired,
    directory: &Path,
    mut snapshots: watch::Receiver<Snapshot>,
    mut commands: mpsc::UnboundedReceiver<ProgressCommand>,
    events: Events,
) {
    let path = directory.join(format!(
        "paired-position-{}.json",
        &digest(&paired.secret)[..20]
    ));
    let mut state = State {
        revisions: fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default(),
        ..State::default()
    };
    let mut tick = time::interval(Duration::from_secs(45));
    tick.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {},
            change = snapshots.changed() => {
                if change.is_err() { return; }
                time::sleep(Duration::from_millis(650)).await;
            },
            received = commands.recv() => {
                match received {
                    Some(ProgressCommand::Resolve { id, keep_local }) => {
                        if let Some(conflict) = state.conflicts.get(&id).copied() {
                            state.choices.insert(id, (conflict, keep_local));
                        }
                    }
                    Some(ProgressCommand::Applied { id, receipt, applied }) => {
                        let Some(update) = state.pending_updates.get(&id).filter(|update| update.receipt == receipt) else {
                            continue;
                        };
                        let revision = update.revision;
                        state.pending_updates.remove(&id);
                        if !applied {
                            continue;
                        }
                        state.revisions.insert(id.clone(), revision);
                        state.conflicts.remove(&id);
                        state.choices.remove(&id);
                    }
                    None => return,
                }
            }
        };
        let current = snapshots.borrow_and_update().clone();
        let result = reconcile(&mailbox, &paired, &current, &mut state, &events).await;
        let saved = (|| -> Result<()> {
            let mut file = tempfile::NamedTempFile::new_in(directory)?;
            serde_json::to_writer(file.as_file_mut(), &state.revisions)?;
            file.flush()?;
            file.persist(&path)?;
            Ok(())
        })();
        let status = match (result, saved) {
            (Ok(false), Ok(())) => "Progress synced",
            (Ok(true), Ok(())) => "Progress pending. Return to the library to reconcile.",
            _ => "Progress pending. Folio will retry.",
        };
        events.emit(Event::ProgressStatus(status.into()));
    }
}

async fn reconcile(
    mailbox: &Mailbox,
    paired: &Paired,
    snapshot: &Snapshot,
    state: &mut State,
    events: &Events,
) -> Result<bool> {
    let mut pending = false;
    for position in &snapshot.books {
        let Position { id, index, count } = position;
        if !valid_hex(id, 64) || *index >= *count {
            continue;
        }
        if state.pending_updates.contains_key(id) {
            pending = true;
            continue;
        }
        let base = state.revisions.get(id).copied().unwrap_or_default();
        let record = mailbox.call(&paired.secret, "page", id, None, None).await?;
        let remote = Revision {
            rev: record.rev,
            index: if record.rev == 0 {
                0
            } else {
                record.value.parse()?
            },
        };
        ensure!(remote.index < *count, "Invalid page position");
        let mut current = Revision {
            rev: remote.rev,
            index: *index,
        };
        if remote.index != *index {
            if remote.rev != base.rev {
                if snapshot.open.as_ref() == Some(id) {
                    pending = true;
                    continue;
                }
                if base.index == *index {
                    current.index = remote.index;
                } else if let Some((_, keep_local)) =
                    state.choices.get(id).filter(|(conflict, _)| {
                        conflict.local == *index && conflict.remote.rev == remote.rev
                    })
                {
                    if !keep_local {
                        current.index = remote.index;
                    }
                } else {
                    let conflict = Conflict {
                        local: *index,
                        remote,
                    };
                    if state.conflicts.get(id).is_none_or(|existing| {
                        existing.local != *index || existing.remote.rev != remote.rev
                    }) {
                        events.emit(Event::Conflict {
                            id: id.clone(),
                            local: *index,
                            remote: remote.index,
                        });
                    }
                    state.conflicts.insert(id.clone(), conflict);
                    pending = true;
                    continue;
                }
            }
            if current.index != *index {
                // The reader may have opened or changed pages since this snapshot.
                // Preserve the previous revision until the library confirms the save.
                let receipt = NEXT_RECEIPT.fetch_add(1, Ordering::Relaxed);
                state.pending_updates.insert(
                    id.clone(),
                    PendingUpdate {
                        receipt,
                        revision: current,
                    },
                );
                events.emit(Event::Progress {
                    id: id.clone(),
                    previous: *index,
                    index: current.index,
                    receipt,
                });
                pending = true;
                continue;
            }
            if current.index != remote.index {
                current.rev = mailbox
                    .call(
                        &paired.secret,
                        "page",
                        id,
                        Some(&current.index.to_string()),
                        Some(remote.rev),
                    )
                    .await?
                    .rev;
            }
        }
        state.conflicts.remove(id);
        state.choices.remove(id);
        state.revisions.insert(id.clone(), current);
    }
    Ok(pending)
}
