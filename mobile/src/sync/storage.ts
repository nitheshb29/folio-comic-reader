import { randomUUID } from 'expo-crypto';
import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import { digestHex, isValidBoundSecret } from './mailbox';
import type {
  ManifestEntry,
  PairRecord,
  ReceiveSink,
  SyncBook,
  TransferStorage,
} from './types';

const SYNC_DIR_NAME = 'folio-sync';
const PAIRED_FILE_NAME = 'paired.json';
const TRANSFER_TMP_DIR = 'folio-transfer-tmp';
const TRANSFER_READY_DIR = 'folio-transfer-ready';
const WRITE_BATCH_SIZE = 256 * 1024;

function getSyncDir(): Directory {
  const dir = new Directory(Paths.document, SYNC_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

export function loadSavedPairing(): PairRecord | null {
  try {
    const file = new File(getSyncDir(), PAIRED_FILE_NAME);
    if (!file.exists) return null;
    const raw = file.textSync();
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      'secret' in parsed &&
      'host' in parsed &&
      typeof parsed.secret === 'string' &&
      isValidBoundSecret(parsed.secret) &&
      typeof parsed.host === 'boolean'
    ) {
      return { secret: parsed.secret, host: parsed.host };
    }
    return null;
  } catch {
    return null;
  }
}

export function savePairing(pair: PairRecord | null): void {
  const dir = getSyncDir();
  const file = new File(dir, PAIRED_FILE_NAME);
  if (pair === null) {
    if (file.exists) {
      file.delete();
    }
    return;
  }
  if (!isValidBoundSecret(pair.secret)) {
    throw new Error('Invalid pairing secret.');
  }
  file.create({ intermediates: true, overwrite: true });
  file.write(JSON.stringify(pair));
}

export type StoredPositionRecord = {
  rev: number;
  index: number;
};

export async function loadProgressMap(
  secret: string,
): Promise<Record<string, StoredPositionRecord>> {
  try {
    const prefix = (await digestHex(secret)).slice(0, 20);
    const file = new File(getSyncDir(), `paired-position-${prefix}.json`);
    if (!file.exists) return {};
    const parsed = JSON.parse(await file.text()) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, StoredPositionRecord>;
  } catch {
    return {};
  }
}

export async function saveProgressMap(
  secret: string,
  records: Record<string, StoredPositionRecord>,
): Promise<void> {
  const prefix = (await digestHex(secret)).slice(0, 20);
  const file = new File(getSyncDir(), `paired-position-${prefix}.json`);
  file.create({ intermediates: true, overwrite: true });
  file.write(JSON.stringify(records));
}

export function createExpoReceiveSink(id: string): ReceiveSink {
  const tmpDir = new Directory(Paths.cache, TRANSFER_TMP_DIR);
  if (!tmpDir.exists) {
    tmpDir.create({ intermediates: true, idempotent: true });
  }
  const tempFile = new File(tmpDir, `${id}-${randomUUID()}.part`);
  tempFile.create({ intermediates: true, overwrite: true });

  let handle: FileHandle | null = tempFile.open(FileMode.ReadWrite);
  let readyDir: Directory | null = null;
  let stagedFile: File | null = null;
  let closed = false;
  let disposed = false;

  let pending: Uint8Array[] = [];
  let pendingBytes = 0;

  const flush = async (): Promise<void> => {
    if (pendingBytes === 0 || handle === null) return;
    let payload: Uint8Array;
    if (pending.length === 1) {
      payload = pending[0];
    } else {
      payload = new Uint8Array(pendingBytes);
      let offset = 0;
      for (const part of pending) {
        payload.set(part, offset);
        offset += part.byteLength;
      }
    }
    pending = [];
    pendingBytes = 0;
    await handle.writeBytes(payload);
  };

  const closeHandle = (): void => {
    if (handle !== null && !closed) {
      closed = true;
      try {
        handle.close();
      } catch {
        // Ignore close errors during cleanup.
      }
    }
    handle = null;
  };

  return {
    async write(chunk: Uint8Array): Promise<void> {
      if (disposed || closed || handle === null) {
        throw new Error('Receive stream is no longer writable.');
      }
      pending.push(chunk);
      pendingBytes += chunk.byteLength;
      if (pendingBytes >= WRITE_BATCH_SIZE) {
        await flush();
      }
    },

    async verifyAndFinalize(
      fileName: string,
      expectedId: string,
      expectedSize: number,
    ): Promise<{ uri: string; name: string }> {
      if (disposed || handle === null) {
        throw new Error('Receive stream is closed.');
      }
      await flush();
      closeHandle();

      const info = tempFile.info();
      if (!info.exists || info.size !== expectedSize) {
        throw new Error('File size did not match manifest.');
      }

      const actualSha256 = (await tempFile.digest('SHA-256')).toLowerCase();
      if (actualSha256 !== expectedId) {
        throw new Error('Checksum verification failed.');
      }

      readyDir = new Directory(Paths.cache, TRANSFER_READY_DIR, randomUUID());
      readyDir.create({ intermediates: true, idempotent: true });
      stagedFile = new File(readyDir, fileName);
      await tempFile.move(stagedFile, { overwrite: true });
      return { uri: stagedFile.uri, name: fileName };
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      pending = [];
      pendingBytes = 0;
      closeHandle();
      try {
        if (tempFile.exists) tempFile.delete();
      } catch {
        // Best-effort cleanup.
      }
      try {
        if (stagedFile && stagedFile.exists) stagedFile.delete();
      } catch {
        // Best-effort cleanup.
      }
      try {
        if (readyDir && readyDir.exists) readyDir.delete();
      } catch {
        // Best-effort cleanup.
      }
    },
  };
}

export function createExpoTransferStorage(
  getBooks: () => SyncBook[],
  onImport: (uri: string, name: string) => Promise<void>,
): TransferStorage {
  return {
    async listBooks(): Promise<SyncBook[]> {
      return getBooks();
    },

    async createReceiveSink(id: string): Promise<ReceiveSink> {
      return createExpoReceiveSink(id);
    },

    async openReadHandle(book: SyncBook) {
      const file = new File(book.uri);
      const info = file.info();
      if (!info.exists || typeof info.size !== 'number' || info.size <= 0) {
        throw new Error('Book file is missing from local storage.');
      }
      const size = info.size;
      const handle = file.open(FileMode.ReadOnly);
      return {
        size,
        async sha256(): Promise<string> {
          return (await file.digest('SHA-256')).toLowerCase();
        },
        async readBlock(offset: number, length: number): Promise<Uint8Array> {
          handle.offset = offset;
          return await handle.readBytes(length);
        },
        async close(): Promise<void> {
          try {
            handle.close();
          } catch {
            // Ignore close errors.
          }
        },
      };
    },

    async importReceivedBook(
      uri: string,
      name: string,
      _entry: ManifestEntry,
    ): Promise<void> {
      await onImport(uri, name);
    },
  };
}
