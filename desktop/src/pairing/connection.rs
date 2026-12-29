use std::{path::PathBuf, sync::Arc, time::Duration};

use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use tokio::{
    sync::{mpsc, watch},
    time::{self, Instant},
};
use webrtc::{
    api::APIBuilder,
    data_channel::{
        RTCDataChannel, data_channel_message::DataChannelMessage,
        data_channel_state::RTCDataChannelState,
    },
    ice_transport::ice_server::RTCIceServer,
    peer_connection::{
        RTCPeerConnection, configuration::RTCConfiguration,
        sdp::session_description::RTCSessionDescription,
    },
};

use super::{
    Book, Event, Events, ImportOutcome, Paired,
    mailbox::{Mailbox, digest},
    transfer,
};

#[derive(Deserialize, Serialize)]
struct Answer {
    id: String,
    answer: String,
}

struct Connection {
    channel: Arc<RTCDataChannel>,
    messages: mpsc::Receiver<DataChannelMessage>,
    offer: String,
    answer: String,
}

pub(super) struct Session {
    pub(super) pair: Paired,
    pub(super) initial: bool,
    pub(super) directory: PathBuf,
    pub(super) library: watch::Receiver<Vec<Book>>,
    pub(super) approval: watch::Receiver<Option<String>>,
    pub(super) cancel: watch::Receiver<()>,
    pub(super) imports: mpsc::UnboundedReceiver<ImportOutcome>,
    pub(super) enrolled: mpsc::UnboundedSender<(u64, Paired)>,
    pub(super) generation: u64,
    pub(super) events: Events,
}

impl Session {
    pub(super) async fn run(mut self, mailbox: Mailbox) {
        let deadline = Instant::now() + Duration::from_secs(300);
        let mut last_offer = String::new();
        let mut cancel = self.cancel.clone();
        loop {
            if self.initial && Instant::now() >= deadline {
                self.events.status("Pairing expired. Create a new code.");
                return;
            }
            self.events.status("Waiting for the other device…");
            let peer = APIBuilder::new()
                .build()
                .new_peer_connection(RTCConfiguration {
                    ice_servers: vec![RTCIceServer {
                        urls: vec!["stun:stun.cloudflare.com:3478".to_owned()],
                        ..Default::default()
                    }],
                    ..Default::default()
                })
                .await;
            let Ok(peer) = peer else {
                self.events.status("Could not start direct pairing.");
                return;
            };
            let run = tokio::select! {
                _ = cancel.changed() => None,
                result = self.connect(&mailbox, &peer, &mut last_offer, deadline) => Some(result),
            };
            let _ = peer.close().await;
            match run {
                None => return,
                Some(Err(_)) if self.initial && self.approval.borrow().is_some() => {
                    self.events
                        .status("Pairing interrupted. Create a new code.");
                    return;
                }
                Some(Err(_)) => self.events.status(
                    "Could not connect. Keep both devices open on the same Wi-Fi. Retrying…",
                ),
                Some(Ok(())) => self.events.status("Waiting for the other device…"),
            }
            tokio::select! {
                _ = cancel.changed() => return,
                _ = time::sleep(Duration::from_secs(3)) => {}
            }
        }
    }

    async fn connect(
        &mut self,
        mailbox: &Mailbox,
        peer: &RTCPeerConnection,
        last_offer: &mut String,
        deadline: Instant,
    ) -> Result<()> {
        let limit = if self.initial {
            deadline.min(Instant::now() + Duration::from_secs(80))
        } else {
            Instant::now() + Duration::from_secs(80)
        };
        let mut connected =
            time::timeout_at(limit, signal(mailbox, peer, &self.pair, last_offer)).await??;
        if self.initial {
            let pin = digest(&format!("{}{}", connected.offer, connected.answer))[..6]
                .to_ascii_uppercase();
            self.events.emit(Event::Confirmation(pin.clone()));
            self.events
                .status(format!("Confirm only if both devices show {pin}"));
            time::timeout_at(
                deadline,
                approve(&mut connected, &mut self.approval, &self.events, &pin),
            )
            .await??;
            self.pair.secret = digest(format!(
                "{}{}{}",
                self.pair.secret, connected.offer, connected.answer
            ));
            self.initial = false;
            self.enrolled.send((self.generation, self.pair.clone()))?;
        }
        self.events.status("Connected. Checking library…");
        transfer::run(
            peer,
            connected.channel,
            connected.messages,
            self.library.clone(),
            &mut self.imports,
            &self.directory,
            &self.events,
        )
        .await
    }
}

fn subscribe(channel: &RTCDataChannel, messages: mpsc::Sender<DataChannelMessage>) {
    channel.on_message(Box::new(move |message| {
        let messages = messages.clone();
        Box::pin(async move {
            let _ = messages.send(message).await;
        })
    }));
}

async fn signal(
    mailbox: &Mailbox,
    peer: &RTCPeerConnection,
    pair: &Paired,
    last_offer: &mut String,
) -> Result<Connection> {
    let (message_tx, messages) = mpsc::channel(64);
    let (channel, offer, answer) = if pair.host {
        let channel = peer.create_data_channel("folio", None).await?;
        subscribe(&channel, message_tx);
        let offer = gather(peer, peer.create_offer(None).await?).await?;
        mailbox
            .call(&pair.secret, "signal", "offer", Some(&offer), None)
            .await?;
        let offer_id = digest(&offer);
        let answer = time::timeout(Duration::from_secs(35), async {
            loop {
                time::sleep(Duration::from_millis(2_400)).await;
                let record = mailbox
                    .call(&pair.secret, "signal", "answer", None, None)
                    .await?;
                if let Ok(answer) = serde_json::from_str::<Answer>(&record.value) {
                    if answer.id == offer_id {
                        return Ok::<_, anyhow::Error>(answer.answer);
                    }
                }
            }
        })
        .await??;
        peer.set_remote_description(RTCSessionDescription::answer(answer.clone())?)
            .await?;
        (channel, offer, answer)
    } else {
        let (channel_tx, mut channel_rx) = mpsc::channel(1);
        peer.on_data_channel(Box::new(move |channel| {
            let channel_tx = channel_tx.clone();
            let message_tx = message_tx.clone();
            Box::pin(async move {
                if channel.label() == "folio" {
                    subscribe(&channel, message_tx);
                    let _ = channel_tx.try_send(channel);
                }
            })
        }));
        let offer = loop {
            let record = mailbox
                .call(&pair.secret, "signal", "offer", None, None)
                .await?;
            if !record.value.is_empty() && &record.value != last_offer {
                last_offer.clone_from(&record.value);
                break record.value;
            }
            time::sleep(Duration::from_secs(3)).await;
        };
        peer.set_remote_description(RTCSessionDescription::offer(offer.clone())?)
            .await?;
        let answer = gather(peer, peer.create_answer(None).await?).await?;
        let response = serde_json::to_string(&Answer {
            id: digest(&offer),
            answer: answer.clone(),
        })?;
        mailbox
            .call(&pair.secret, "signal", "answer", Some(&response), None)
            .await?;
        let channel = time::timeout(Duration::from_secs(18), channel_rx.recv())
            .await?
            .ok_or_else(|| anyhow::anyhow!("Data channel was not created"))?;
        (channel, offer, answer)
    };
    time::timeout(Duration::from_secs(15), async {
        while channel.ready_state() != RTCDataChannelState::Open {
            ensure!(
                channel.ready_state() != RTCDataChannelState::Closed,
                "Data channel closed"
            );
            time::sleep(Duration::from_millis(75)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    Ok(Connection {
        channel,
        messages,
        offer,
        answer,
    })
}

async fn gather(peer: &RTCPeerConnection, description: RTCSessionDescription) -> Result<String> {
    let mut gathered = peer.gathering_complete_promise().await;
    peer.set_local_description(description).await?;
    let _ = time::timeout(Duration::from_millis(3_500), gathered.recv()).await;
    peer.local_description()
        .await
        .map(|description| description.sdp)
        .ok_or_else(|| anyhow::anyhow!("No local WebRTC description"))
}

async fn approve(
    connection: &mut Connection,
    approval: &mut watch::Receiver<Option<String>>,
    events: &Events,
    pin: &str,
) -> Result<()> {
    let mut their_approval = false;
    let mut sent = false;
    let mut tick = time::interval(Duration::from_millis(650));
    loop {
        let mine = approval.borrow_and_update().as_deref() == Some(pin);
        if mine && sent && their_approval {
            return Ok(());
        }
        tokio::select! {
            changed = approval.changed() => {
                changed?;
            }
            next = connection.messages.recv() => {
                let message = next.ok_or_else(|| anyhow::anyhow!("Pairing disconnected"))?;
                if message.is_string && &message.data[..] == b"approved" {
                    their_approval = true;
                }
            }
            _ = tick.tick() => {
                ensure!(connection.channel.ready_state() == RTCDataChannelState::Open, "Pairing disconnected");
                if mine || approval.borrow().as_deref() == Some(pin) {
                    connection.channel.send_text("approved").await?;
                    if !sent {
                        events.status(format!("Waiting for confirmation · {pin}"));
                        sent = true;
                    }
                }
            }
        }
    }
}
