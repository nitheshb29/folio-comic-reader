import { AppState } from 'react-native';
import {
  DEFAULT_SYNC_ORIGIN,
  defaultMailboxCrypto,
  digestHex,
  isValidInviteCode,
  mailboxCall,
  randomInviteCode,
  type MailboxCrypto,
  type MailboxOptions,
} from './mailbox';
import { loadSavedPairing, savePairing } from './storage';
import { startTransfer } from './transfer';
import type {
  BinaryChannel,
  PairRecord,
  PeerConnectionFactory,
  PeerConnectionLike,
  TransferStorage,
} from './types';

const PAIRING_TTL_MS = 300_000;
const ICE_GATHER_WAIT_MS = 3_500;
const ANSWER_TIMEOUT_MS = 35_000;
const CHANNEL_OPEN_WAIT_MS = 15_000;
const RETRY_DELAY_MS = 3_000;
const APPROVAL_RESEND_MS = 650;
const STUN_SERVERS = [{ urls: 'stun:stun.cloudflare.com:3478' }];

export type PairMode = 'setup' | 'invite' | 'confirm' | 'paired';

export type PairSessionState = {
  mode: PairMode;
  status: string;
  inviteCode: string;
  pin: string;
  approvalSent: boolean;
  paired: PairRecord | null;
  webrtcAvailable: boolean;
};

export type PairSessionOptions = {
  storage: TransferStorage;
  origin?: string;
  createPeerConnection?: PeerConnectionFactory;
  mailboxOptions?: MailboxOptions;
  loadPaired?: () => PairRecord | null;
  savePaired?: (pair: PairRecord | null) => void;
  onImported?: () => Promise<void>;
  onStateChange?: (state: PairSessionState) => void;
};

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function resolvePeerConnectionFactory(
  override?: PeerConnectionFactory,
): PeerConnectionFactory | null {
  if (override) return override;
  const candidate = (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection;
  if (typeof candidate === 'function') {
    const Ctor = candidate as new (config: {
      iceServers: { urls: string | string[] }[];
    }) => PeerConnectionLike;
    return (config) => new Ctor(config);
  }
  return null;
}

async function gatherDescription(
  peer: PeerConnectionLike,
  desc: { type: string; sdp: string },
): Promise<string> {
  await peer.setLocalDescription(desc);
  const steps = Math.ceil(ICE_GATHER_WAIT_MS / 100);
  for (let i = 0; i < steps && peer.iceGatheringState !== 'complete'; i++) {
    await delay(100);
  }
  const sdp = peer.localDescription?.sdp;
  if (!sdp) {
    throw new Error('No local WebRTC description.');
  }
  return sdp;
}

export class PairSession {
  private readonly storage: TransferStorage;
  private readonly mailboxOptions: MailboxOptions;
  private readonly cryptoImpl: MailboxCrypto;
  private readonly peerFactory: PeerConnectionFactory | null;
  private readonly loadPairedFn: () => PairRecord | null;
  private readonly savePairedFn: (pair: PairRecord | null) => void;
  private readonly onImported?: () => Promise<void>;
  private readonly onStateChange?: (state: PairSessionState) => void;

  private epoch = 0;
  private saved: PairRecord | null = null;
  private pc: PeerConnectionLike | undefined;
  private transfer: ReturnType<typeof startTransfer> | undefined;
  private approveHandler: (() => void) | null = null;
  private foreground = true;
  private appStateSub: { remove: () => void } | null = null;
  private disposed = false;

  private state: PairSessionState;

  constructor(options: PairSessionOptions) {
    this.storage = options.storage;
    this.mailboxOptions = {
      origin: options.origin ?? DEFAULT_SYNC_ORIGIN,
      ...options.mailboxOptions,
    };
    this.cryptoImpl = this.mailboxOptions.cryptoImpl ?? defaultMailboxCrypto;
    this.peerFactory = resolvePeerConnectionFactory(options.createPeerConnection);
    this.loadPairedFn = options.loadPaired ?? loadSavedPairing;
    this.savePairedFn = options.savePaired ?? savePairing;
    this.onImported = options.onImported;
    this.onStateChange = options.onStateChange;

    this.saved = this.loadPairedFn();
    this.foreground = AppState.currentState !== 'background';
    this.appStateSub = AppState.addEventListener('change', (nextState) => {
      this.foreground = nextState !== 'background';
    });

    this.state = {
      mode: this.saved ? 'paired' : 'setup',
      status: this.saved ? 'Paired · Waiting for other device' : '',
      inviteCode: '',
      pin: '',
      approvalSent: false,
      paired: this.saved,
      webrtcAvailable: this.peerFactory !== null,
    };
  }

  getState(): PairSessionState {
    return this.state;
  }

  start(): void {
    this.emitState();
    if (this.saved) {
      if (this.peerFactory) {
        this.connect(this.saved, false);
      } else {
        this.setStatus(
          'Paired · Direct transfer requires a development build with react-native-webrtc.',
        );
      }
    }
  }

  host(): void {
    if (this.disposed) return;
    if (!this.peerFactory) {
      this.setStatus(
        'Direct pairing requires a development build with react-native-webrtc.',
      );
      return;
    }
    const secret = randomInviteCode(this.cryptoImpl);
    this.connect({ secret, host: true }, true);
  }

  join(rawCode: string): boolean {
    if (this.disposed) return false;
    const secret = rawCode.trim().toLowerCase();
    if (!isValidInviteCode(secret)) {
      this.setStatus('Check the pairing code and try again.');
      return false;
    }
    if (!this.peerFactory) {
      this.setStatus(
        'Direct pairing requires a development build with react-native-webrtc.',
      );
      return false;
    }
    this.connect({ secret, host: false }, true);
    return true;
  }

  approve(): void {
    if (this.disposed || this.state.mode !== 'confirm' || this.state.approvalSent) {
      return;
    }
    this.approveHandler?.();
  }

  cancel(): void {
    if (this.disposed) return;
    this.reset(this.saved ? 'Paired · Waiting for other device' : 'Pairing canceled');
  }

  reconnect(): void {
    if (this.disposed || !this.saved) return;
    if (!this.peerFactory) {
      this.setStatus(
        'Direct transfer requires a development build with react-native-webrtc.',
      );
      return;
    }
    this.connect(this.saved, false);
  }

  unlink(): void {
    if (this.disposed) return;
    this.saved = null;
    this.savePairedFn(null);
    this.reset('');
  }

  announce(): void {
    this.transfer?.announce();
  }

  setStatus(status: string): void {
    this.patchState({ status });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch++;
    this.approveHandler = null;
    this.transfer?.close();
    this.transfer = undefined;
    try {
      this.pc?.close();
    } catch {
      // Ignore close errors on teardown.
    }
    this.pc = undefined;
    this.appStateSub?.remove();
    this.appStateSub = null;
  }

  private patchState(partial: Partial<PairSessionState>): void {
    this.state = { ...this.state, ...partial };
    this.emitState();
  }

  private emitState(): void {
    this.onStateChange?.(this.state);
  }

  private reset(statusMessage?: string): void {
    this.epoch++;
    this.approveHandler = null;
    this.transfer?.close();
    this.transfer = undefined;
    try {
      this.pc?.close();
    } catch {
      // Ignore peer close errors.
    }
    this.pc = undefined;

    this.patchState({
      mode: this.saved ? 'paired' : 'setup',
      inviteCode: '',
      pin: '',
      approvalSent: false,
      paired: this.saved,
      status:
        statusMessage !== undefined
          ? statusMessage
          : this.saved
            ? 'Paired · Waiting for other device'
            : '',
    });
  }

  private connect(initialPair: PairRecord, initialFlow: boolean): void {
    const factory = this.peerFactory;
    if (!factory) return;

    this.reset();
    const run = this.epoch;
    let pair = initialPair;
    let initial = initialFlow;
    const end = Date.now() + PAIRING_TTL_MS;

    if (initial && pair.host) {
      this.patchState({
        mode: 'invite',
        inviteCode: pair.secret,
        pin: '',
        approvalSent: false,
      });
    }

    const current = () => !this.disposed && this.epoch === run;

    const loop = async () => {
      let lastOffer = '';
      while (current()) {
        if (initial && Date.now() > end) {
          if (current()) {
            this.reset('Pairing expired. Create a new code.');
          }
          return;
        }
        if (!this.foreground) {
          await delay(1500);
          continue;
        }

        const peer = factory({ iceServers: STUN_SERVERS });
        this.pc = peer;

        try {
          if (current()) {
            this.setStatus('Waiting for the other device…');
          }

          let channel: BinaryChannel | undefined;
          let offer = '';
          let answer = '';

          peer.ondatachannel = (event) => {
            if (event?.channel) {
              channel = event.channel;
            }
          };

          if (pair.host) {
            channel = peer.createDataChannel('folio');
            offer = await gatherDescription(peer, await peer.createOffer());
            if (!current()) return;
            await mailboxCall(
              pair.secret,
              'signal',
              'offer',
              offer,
              undefined,
              this.mailboxOptions,
            );
            const offerId = await digestHex(offer, this.cryptoImpl);
            const until = Date.now() + ANSWER_TIMEOUT_MS;
            while (current() && Date.now() < until) {
              await delay(2400);
              if (!current()) return;
              const msg = (
                await mailboxCall(
                  pair.secret,
                  'signal',
                  'answer',
                  undefined,
                  undefined,
                  this.mailboxOptions,
                )
              ).value;
              if (!msg) continue;
              let data: { id?: unknown; answer?: unknown };
              try {
                data = JSON.parse(msg) as { id?: unknown; answer?: unknown };
              } catch {
                continue;
              }
              if (data.id !== offerId || typeof data.answer !== 'string') continue;
              answer = data.answer;
              await peer.setRemoteDescription({ type: 'answer', sdp: answer });
              break;
            }
          } else {
            while (current() && (!initial || Date.now() < end)) {
              offer = (
                await mailboxCall(
                  pair.secret,
                  'signal',
                  'offer',
                  undefined,
                  undefined,
                  this.mailboxOptions,
                )
              ).value;
              if (offer && offer !== lastOffer) break;
              await delay(3000);
            }
            if (!current() || !offer || offer === lastOffer) continue;
            lastOffer = offer;
            await peer.setRemoteDescription({ type: 'offer', sdp: offer });
            answer = await gatherDescription(peer, await peer.createAnswer());
            if (!current()) return;
            const offerId = await digestHex(offer, this.cryptoImpl);
            await mailboxCall(
              pair.secret,
              'signal',
              'answer',
              JSON.stringify({ id: offerId, answer }),
              undefined,
              this.mailboxOptions,
            );
          }

          if (!answer) continue;

          const openSteps = Math.ceil(CHANNEL_OPEN_WAIT_MS / 100);
          for (let i = 0; i < openSteps && current() && channel?.readyState !== 'open'; i++) {
            await delay(100);
          }
          if (!current()) return;
          if (!channel || channel.readyState !== 'open') {
            throw new Error('Connection failed');
          }

          const ch = channel;
          if (initial) {
            const pin = (await digestHex(offer + answer, this.cryptoImpl))
              .slice(0, 6)
              .toUpperCase();
            if (!current()) return;

            let mine = false;
            let theirs = false;

            const onApprovalMsg = (event: { data?: unknown }) => {
              if (event?.data === 'approved') {
                theirs = true;
              }
            };
            ch.addEventListener('message', onApprovalMsg);

            const sendApproval = () => {
              if (!current() || ch.readyState !== 'open') return;
              try {
                ch.send('approved');
              } catch {
                // Handled by readyState loop below.
              }
            };

            let resendTimer: ReturnType<typeof setInterval> | undefined;
            this.approveHandler = () => {
              if (mine || !current()) return;
              mine = true;
              sendApproval();
              resendTimer = setInterval(sendApproval, APPROVAL_RESEND_MS);
              this.patchState({
                approvalSent: true,
                status: `Waiting for confirmation · ${pin}`,
              });
            };

            this.patchState({
              mode: 'confirm',
              inviteCode: '',
              pin,
              approvalSent: false,
              status: `Confirm only if both devices show ${pin}`,
            });

            try {
              while (
                current() &&
                (!mine || !theirs) &&
                ch.readyState === 'open' &&
                Date.now() < end
              ) {
                await delay(80);
              }
            } finally {
              this.approveHandler = null;
              if (resendTimer !== undefined) {
                clearInterval(resendTimer);
              }
              ch.removeEventListener('message', onApprovalMsg);
            }

            if (!current()) return;
            if (!mine || !theirs) {
              this.reset(
                Date.now() >= end
                  ? 'Pairing expired. Create a new code.'
                  : 'Pairing interrupted. Start again.',
              );
              return;
            }

            const boundSecret = await digestHex(
              pair.secret + offer + answer,
              this.cryptoImpl,
            );
            if (!current()) return;
            const bound: PairRecord = { secret: boundSecret, host: pair.host };
            this.saved = bound;
            this.savePairedFn(bound);
            pair = bound;
            initial = false;
            this.patchState({
              mode: 'paired',
              inviteCode: '',
              pin: '',
              approvalSent: false,
              paired: bound,
            });
          }

          if (!current()) return;
          this.setStatus('Connected · Checking library');
          this.transfer = startTransfer(
            ch,
            this.storage,
            (message) => {
              if (current()) this.setStatus(message);
            },
            this.onImported,
          );

          while (
            current() &&
            ch.readyState === 'open' &&
            peer.connectionState !== 'failed' &&
            peer.connectionState !== 'closed'
          ) {
            await delay(700);
          }
        } catch {
          if (current()) {
            this.setStatus(
              'Could not connect. Keep both devices open on the same Wi-Fi. Retrying…',
            );
          }
        } finally {
          if (current()) {
            this.transfer?.close();
            this.transfer = undefined;
          }
          try {
            peer.close();
          } catch {
            // Ignore close errors.
          }
          if (this.pc === peer) {
            this.pc = undefined;
          }
        }

        if (current()) {
          await delay(RETRY_DELAY_MS);
        }
      }
    };

    void loop().catch(() => {
      if (current()) {
        this.setStatus('Direct sync unavailable. Try reconnecting.');
      }
    });
  }
}
