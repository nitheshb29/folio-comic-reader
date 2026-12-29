export type SupportedFormat = 'CBZ' | 'CBR' | 'PDF';

export type PairRecord = {
  secret: string;
  host: boolean;
};

export type SyncBook = {
  id: string;
  title: string;
  format: string;
  size: number;
  uri: string;
};

export type ManifestEntry = {
  id: string;
  title: string;
  format: SupportedFormat;
  size: number;
};

export type ControlMessage =
  | { type: 'manifest'; books: ManifestEntry[] }
  | { type: 'request'; id: string }
  | {
      type: 'start';
      id: string;
      title: string;
      format: SupportedFormat;
      size: number;
    }
  | { type: 'end'; id: string; sha256: string; size: number }
  | { type: 'error'; id: string; reason: string }
  | { type: 'ack'; id: string; ok: boolean; reason?: string };

export type DataChannelReadyState = 'connecting' | 'open' | 'closing' | 'closed';

export interface BinaryChannel {
  readonly readyState: DataChannelReadyState;
  readonly bufferedAmount: number;
  binaryType?: string;
  bufferedAmountLowThreshold?: number;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
  close?: () => void;
}

export interface SessionDescriptionLike {
  type: 'offer' | 'answer' | string;
  sdp: string;
}

export interface PeerConnectionLike {
  readonly iceGatheringState: string;
  readonly connectionState: string;
  readonly localDescription: { sdp?: string } | null;
  ondatachannel: ((event: { channel: BinaryChannel }) => void) | null;
  createDataChannel(label: string): BinaryChannel;
  createOffer(): Promise<SessionDescriptionLike>;
  createAnswer(): Promise<SessionDescriptionLike>;
  setLocalDescription(desc: SessionDescriptionLike): Promise<void>;
  setRemoteDescription(desc: SessionDescriptionLike): Promise<void>;
  close(): void;
}

export type PeerConnectionFactory = (config: {
  iceServers: { urls: string | string[] }[];
}) => PeerConnectionLike;

export type SyncProgressPosition = {
  id: string;
  title?: string;
  index: number;
  count: number;
};

export type ProgressConflict = {
  id: string;
  title?: string;
  local: number;
  remote: number;
};

export type ProgressSyncResult = {
  status: string;
  updates: { id: string; index: number }[];
  conflicts: ProgressConflict[];
};

export interface ReceiveSink {
  write(chunk: Uint8Array): Promise<void>;
  verifyAndFinalize(
    fileName: string,
    expectedId: string,
    expectedSize: number,
  ): Promise<{ uri: string; name: string }>;
  dispose(): Promise<void>;
}

export interface TransferStorage {
  listBooks(): Promise<SyncBook[]>;
  createReceiveSink(id: string): Promise<ReceiveSink>;
  openReadHandle(book: SyncBook): Promise<{
    size: number;
    sha256(): Promise<string>;
    readBlock(offset: number, length: number): Promise<Uint8Array>;
    close(): Promise<void>;
  }>;
  importReceivedBook(uri: string, name: string, entry: ManifestEntry): Promise<void>;
}

export type ScannerRenderProps = {
  onScanned: (data: string) => void;
  onCancel: () => void;
};

export type PairScreenProps = {
  onClose: () => void;
  onImport: (uri: string, name: string) => Promise<void>;
  books?: SyncBook[];
  origin?: string;
  renderScanner?: (props: ScannerRenderProps) => React.ReactNode;
  createPeerConnection?: PeerConnectionFactory;
  onPairedChange?: (paired: PairRecord | null) => void;
};
