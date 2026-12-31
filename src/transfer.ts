import { createSHA256 } from "hash-wasm";
import {
  compatibilityMode,
  getFile,
  importBook,
  listBooks,
  type Book,
} from "./storage";

type Hasher = Awaited<ReturnType<typeof createSHA256>>;

type SupportedFormat = "CBZ" | "CBR" | "PDF";

type ManifestEntry = {
  id: string;
  title: string;
  format: SupportedFormat;
  size: number;
};

type ControlMessage =
  | { type: "manifest"; books: ManifestEntry[] }
  | { type: "request"; id: string }
  | {
      type: "start";
      id: string;
      title: string;
      format: SupportedFormat;
      size: number;
    }
  | { type: "end"; id: string; sha256: string; size: number }
  | { type: "error"; id: string; reason: string }
  | { type: "ack"; id: string; ok: boolean; reason?: string };

interface ReceiveSink {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  finalize(fileName: string, mimeType: string): Promise<File>;
  dispose(): Promise<void>;
}

type ActiveReceive = {
  entry: ManifestEntry;
  hasher: Hasher;
  sink: ReceiveSink;
  received: number;
  lastProgressAt: number;
};

type ActiveSend = {
  id: string;
  controller: AbortController;
};

const CHUNK_SIZE = 16 * 1024;
const READ_BLOCK_SIZE = 256 * 1024;
const OPFS_WRITE_BATCH_SIZE = 256 * 1024;
const BLOB_BATCH_SIZE = 2 * 1024 * 1024;
const BUFFER_HIGH_WATER = 256 * 1024;
const BUFFER_LOW_WATER = 64 * 1024;
const BUFFER_POLL_MS = 50;
const PROGRESS_INTERVAL_MS = 250;
const MAX_BOOK_SIZE = 1024 * 1024 * 1024;
const MAX_TITLE_LENGTH = 180;
const TEMP_DIR_NAME = ".folio-transfer-tmp";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const SUPPORTED_FORMATS = new Set<string>(["CBZ", "CBR", "PDF"]);
const MIME_BY_FORMAT: Record<SupportedFormat, string> = {
  CBZ: "application/vnd.comicbook+zip",
  CBR: "application/vnd.comicbook-rar",
  PDF: "application/pdf",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSupportedFormat(value: unknown): value is SupportedFormat {
  return typeof value === "string" && SUPPORTED_FORMATS.has(value);
}

function isValidBookId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SHA256_HEX_RE.test(value) &&
    !value.includes("/") &&
    !value.includes("\\")
  );
}

function isValidSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_BOOK_SIZE
  );
}

function sanitizeTitle(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Untitled";
  return cleaned.length > MAX_TITLE_LENGTH
    ? cleaned.slice(0, MAX_TITLE_LENGTH).trim() || "Untitled"
    : cleaned;
}

function buildFileName(title: string, format: SupportedFormat): string {
  return `${sanitizeTitle(title)}.${format.toLowerCase()}`;
}

function parseManifestEntry(value: unknown): ManifestEntry | null {
  if (!isRecord(value)) return null;
  if (!isValidBookId(value.id)) return null;
  if (typeof value.title !== "string") return null;
  if (!isSupportedFormat(value.format)) return null;
  if (!isValidSize(value.size)) return null;
  return {
    id: value.id,
    title: sanitizeTitle(value.title),
    format: value.format,
    size: value.size,
  };
}

function parseControlMessage(raw: string): ControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== "string") return null;

  switch (parsed.type) {
    case "manifest": {
      if (!Array.isArray(parsed.books)) return null;
      const books: ManifestEntry[] = [];
      for (const item of parsed.books) {
        const entry = parseManifestEntry(item);
        if (entry !== null) books.push(entry);
      }
      return { type: "manifest", books };
    }
    case "request":
      if (!isValidBookId(parsed.id)) return null;
      return { type: "request", id: parsed.id };
    case "start": {
      const entry = parseManifestEntry(parsed);
      if (entry === null) return null;
      return {
        type: "start",
        id: entry.id,
        title: entry.title,
        format: entry.format,
        size: entry.size,
      };
    }
    case "end":
      if (
        !isValidBookId(parsed.id) ||
        typeof parsed.sha256 !== "string" ||
        !SHA256_HEX_RE.test(parsed.sha256.toLowerCase()) ||
        !isValidSize(parsed.size)
      ) {
        return null;
      }
      return {
        type: "end",
        id: parsed.id,
        sha256: parsed.sha256.toLowerCase(),
        size: parsed.size,
      };
    case "error":
      if (!isValidBookId(parsed.id) || typeof parsed.reason !== "string") {
        return null;
      }
      return { type: "error", id: parsed.id, reason: parsed.reason };
    case "ack":
      if (!isValidBookId(parsed.id) || typeof parsed.ok !== "boolean") {
        return null;
      }
      return {
        type: "ack",
        id: parsed.id,
        ok: parsed.ok,
        reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
      };
    default:
      return null;
  }
}

function toBookManifestEntry(book: Book): ManifestEntry | null {
  if (!isValidBookId(book.id)) return null;
  const format = book.format.toUpperCase();
  if (!isSupportedFormat(format)) return null;
  if (!isValidSize(book.size)) return null;
  return {
    id: book.id,
    title: sanitizeTitle(book.title),
    format,
    size: book.size,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return true;
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    err.name === "AbortError"
  );
}

function createAbortError(message = "Transfer aborted."): DOMException {
  return new DOMException(message, "AbortError");
}

function createBlobSink(): ReceiveSink {
  let pending: Uint8Array<ArrayBuffer>[] = [];
  let pendingBytes = 0;
  let parts: Blob[] = [];

  const flush = (): void => {
    if (pending.length === 0) return;
    parts.push(new Blob(pending));
    pending = [];
    pendingBytes = 0;
  };

  return {
    async write(chunk: Uint8Array<ArrayBuffer>): Promise<void> {
      pending.push(chunk);
      pendingBytes += chunk.byteLength;
      if (pendingBytes >= BLOB_BATCH_SIZE) {
        flush();
      }
    },
    async finalize(fileName: string, mimeType: string): Promise<File> {
      flush();
      const file = new File(parts, fileName, { type: mimeType });
      parts = [];
      return file;
    },
    async dispose(): Promise<void> {
      pending = [];
      pendingBytes = 0;
      parts = [];
    },
  };
}

export async function createReceiveSink(id: string): Promise<ReceiveSink> {
  if (
    compatibilityMode ||
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.getDirectory !== "function" ||
    typeof FileSystemFileHandle === "undefined" ||
    typeof FileSystemFileHandle.prototype.createWritable !== "function"
  ) {
    return createBlobSink();
  }

  let dir: FileSystemDirectoryHandle | null = null;
  let tempName = "";
  let handle: FileSystemFileHandle | null = null;
  let writable: FileSystemWritableFileStream | null = null;
  let closed = false;
  let disposed = false;

  try {
    const root = await navigator.storage.getDirectory();
    dir = await root.getDirectoryHandle(TEMP_DIR_NAME, { create: true });
    tempName = `${id}-${crypto.randomUUID()}`;
    handle = await dir.getFileHandle(tempName, { create: true });
    writable = await handle.createWritable();
  } catch {
    if (dir !== null && tempName) {
      await dir.removeEntry(tempName).catch(() => undefined);
    }
    return createBlobSink();
  }

  let pending: Uint8Array<ArrayBuffer>[] = [];
  let pendingBytes = 0;

  const flush = async (): Promise<void> => {
    if (pendingBytes === 0 || writable === null) return;
    let payload: Uint8Array<ArrayBuffer>;
    if (pending.length === 1) {
      payload = pending[0];
    } else {
      payload = new Uint8Array(new ArrayBuffer(pendingBytes));
      let offset = 0;
      for (const part of pending) {
        payload.set(part, offset);
        offset += part.byteLength;
      }
    }
    pending = [];
    pendingBytes = 0;
    await writable.write(payload);
  };

  const cleanup = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    pending = [];
    pendingBytes = 0;
    if (writable !== null && !closed) {
      closed = true;
      await writable.abort().catch(() => undefined);
    }
    writable = null;
    if (dir !== null && tempName) {
      await dir.removeEntry(tempName).catch(() => undefined);
    }
    handle = null;
    dir = null;
  };

  return {
    async write(chunk: Uint8Array<ArrayBuffer>): Promise<void> {
      if (disposed || closed || writable === null) {
        throw new Error("Receive stream is no longer writable.");
      }
      pending.push(chunk);
      pendingBytes += chunk.byteLength;
      if (pendingBytes >= OPFS_WRITE_BATCH_SIZE) {
        await flush();
      }
    },
    async finalize(): Promise<File> {
      if (disposed || writable === null || handle === null) {
        throw new Error("Receive stream is closed.");
      }
      await flush();
      await writable.close();
      closed = true;
      writable = null;
      // Keep the native OPFS File so Safari reads directly from the disk file.
      return await handle.getFile();
    },
    dispose: cleanup,
  };
}

function normalizeBinary(
  data: ArrayBuffer | ArrayBufferView,
): Uint8Array<ArrayBuffer> {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
  copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return copy;
}

function formatProgress(
  verb: string,
  title: string,
  done: number,
  total: number,
): string {
  const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0;
  return `${verb} ${title} (${pct}%)`;
}

export function startTransfer(
  channel: RTCDataChannel,
  status: (message: string) => void,
  refresh: () => Promise<void>,
): { announce: () => void; close: () => void } {
  const sessionAbort = new AbortController();
  let closed = false;

  let hasAnnounced = false;
  let announcing = false;
  let announcePending = false;

  const importedIds = new Set<string>();
  const failedReceiveIds = new Set<string>();
  const queuedReceiveIds = new Set<string>();
  const receiveQueue: ManifestEntry[] = [];
  let activeRequest: ManifestEntry | null = null;
  let activeReceive: ActiveReceive | null = null;

  const sentIds = new Set<string>();
  const awaitingImport = new Map<string, string>();
  const queuedSendIds = new Set<string>();
  const sendQueue: string[] = [];
  let activeSend: ActiveSend | null = null;
  let sendPumpRunning = false;

  let incomingChain: Promise<void> = Promise.resolve();
  let drainCleanup: (() => void) | null = null;

  try {
    channel.binaryType = "arraybuffer";
  } catch {
    // Some non-standard/mock channels may not allow setting binaryType.
  }

  try {
    channel.bufferedAmountLowThreshold = BUFFER_LOW_WATER;
  } catch {
    // Ignore if unsupported by the channel implementation.
  }

  const isOpen = (): boolean => !closed && channel.readyState === "open";

  const sendControl = (message: ControlMessage): boolean => {
    if (!isOpen()) return false;
    try {
      channel.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  };

  const waitForBufferDrain = (signal: AbortSignal): Promise<void> => {
    if (channel.bufferedAmount <= BUFFER_LOW_WATER) {
      return Promise.resolve();
    }
    if (signal.aborted || !isOpen()) {
      return Promise.reject(createAbortError());
    }

    return new Promise<void>((resolve, reject) => {
      let finished = false;
      let timer: number | undefined;

      const finish = (err?: unknown): void => {
        if (finished) return;
        finished = true;
        channel.removeEventListener("bufferedamountlow", onLow);
        signal.removeEventListener("abort", onAbort);
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (drainCleanup === abortDrain) {
          drainCleanup = null;
        }
        if (err !== undefined) {
          reject(err);
        } else {
          resolve();
        }
      };

      const check = (): void => {
        if (signal.aborted || !isOpen()) {
          finish(createAbortError());
          return;
        }
        if (channel.bufferedAmount <= BUFFER_LOW_WATER) {
          finish();
          return;
        }
        timer = window.setTimeout(check, BUFFER_POLL_MS);
      };

      const onLow = (): void => {
        if (signal.aborted || !isOpen()) {
          finish(createAbortError());
        } else if (channel.bufferedAmount <= BUFFER_LOW_WATER) {
          finish();
        }
      };

      const onAbort = (): void => {
        finish(createAbortError());
      };

      const abortDrain = (): void => {
        finish(createAbortError());
      };

      drainCleanup = abortDrain;
      channel.addEventListener("bufferedamountlow", onLow);
      signal.addEventListener("abort", onAbort, { once: true });
      timer = window.setTimeout(check, BUFFER_POLL_MS);
    });
  };

  const abortActiveReceive = async (): Promise<void> => {
    const current = activeReceive;
    activeReceive = null;
    if (current !== null) {
      await current.sink.dispose().catch(() => undefined);
    }
  };

  const requestNextBook = (): void => {
    if (!isOpen() || activeRequest !== null || activeReceive !== null) return;
    while (receiveQueue.length > 0) {
      const next = receiveQueue.shift()!;
      queuedReceiveIds.delete(next.id);
      if (importedIds.has(next.id) || failedReceiveIds.has(next.id)) {
        continue;
      }
      activeRequest = next;
      if (!sendControl({ type: "request", id: next.id })) {
        activeRequest = null;
        return;
      }
      status(`Requesting ${next.title}…`);
      return;
    }
  };

  let receivedManifest = false;
  const handleManifest = async (books: ManifestEntry[]): Promise<void> => {
    if (closed) return;
    receivedManifest = true;
    if (!hasAnnounced && !announcing && isOpen()) {
      announce();
    }

    let localIds: Set<string>;
    try {
      const localBooks = await listBooks();
      if (closed) return;
      localIds = new Set(localBooks.map((book) => book.id));
    } catch (err) {
      if (!closed) {
        status(`Couldn’t read local library — ${errorMessage(err)}`);
      }
      return;
    }

    const seenInManifest = new Set<string>();
    for (const entry of books) {
      if (seenInManifest.has(entry.id)) continue;
      seenInManifest.add(entry.id);
      if (
        localIds.has(entry.id) ||
        importedIds.has(entry.id) ||
        failedReceiveIds.has(entry.id) ||
        activeRequest?.id === entry.id ||
        activeReceive?.entry.id === entry.id ||
        queuedReceiveIds.has(entry.id)
      ) {
        continue;
      }
      queuedReceiveIds.add(entry.id);
      receiveQueue.push(entry);
    }

    requestNextBook();
  };

  const failCurrentReceive = async (
    id: string,
    title: string,
    reason: string,
    notifyPeer: boolean,
  ): Promise<void> => {
    await abortActiveReceive();
    failedReceiveIds.add(id);
    if (activeRequest?.id === id) {
      activeRequest = null;
    }
    if (notifyPeer) {
      sendControl({ type: "ack", id, ok: false, reason });
    }
    if (!closed) {
      status(`Couldn’t receive ${title} — ${reason}`);
      requestNextBook();
    }
  };

  const handleStart = async (
    msg: Extract<ControlMessage, { type: "start" }>,
  ): Promise<void> => {
    if (closed) return;
    if (
      activeRequest === null ||
      activeRequest.id !== msg.id ||
      activeRequest.size !== msg.size ||
      activeRequest.format !== msg.format
    ) {
      sendControl({
        type: "error",
        id: msg.id,
        reason: "Unexpected or mismatched transfer metadata.",
      });
      return;
    }
    if (activeReceive !== null) {
      await abortActiveReceive();
    }

    const entry = activeRequest;
    try {
      const hasher = await createSHA256();
      hasher.init();
      const sink = await createReceiveSink(entry.id);
      if (closed || activeRequest?.id !== entry.id) {
        await sink.dispose().catch(() => undefined);
        return;
      }
      activeReceive = {
        entry,
        hasher,
        sink,
        received: 0,
        lastProgressAt: Date.now(),
      };
      status(`Receiving ${entry.title}…`);
    } catch (err) {
      await failCurrentReceive(entry.id, entry.title, errorMessage(err), true);
    }
  };

  const handleBinary = async (
    raw: ArrayBuffer | ArrayBufferView | Blob,
  ): Promise<void> => {
    if (closed || activeReceive === null) return;
    const current = activeReceive;

    let chunk: Uint8Array<ArrayBuffer>;
    try {
      if (raw instanceof Blob) {
        chunk = new Uint8Array(await raw.arrayBuffer());
      } else {
        chunk = normalizeBinary(raw);
      }
    } catch (err) {
      if (activeReceive === current) {
        await failCurrentReceive(
          current.entry.id,
          current.entry.title,
          errorMessage(err),
          true,
        );
      }
      return;
    }

    if (closed || activeReceive !== current) return;
    if (chunk.byteLength === 0) return;

    if (current.received + chunk.byteLength > current.entry.size) {
      await failCurrentReceive(
        current.entry.id,
        current.entry.title,
        "Received more data than expected.",
        true,
      );
      return;
    }

    try {
      current.hasher.update(chunk);
      await current.sink.write(chunk);
      if (closed || activeReceive !== current) return;
      current.received += chunk.byteLength;
      const now = Date.now();
      if (
        now - current.lastProgressAt >= PROGRESS_INTERVAL_MS ||
        current.received === current.entry.size
      ) {
        current.lastProgressAt = now;
        status(
          formatProgress(
            "Receiving",
            current.entry.title,
            current.received,
            current.entry.size,
          ),
        );
      }
    } catch (err) {
      if (activeReceive === current) {
        await failCurrentReceive(
          current.entry.id,
          current.entry.title,
          errorMessage(err),
          true,
        );
      }
    }
  };

  const handleEnd = async (
    msg: Extract<ControlMessage, { type: "end" }>,
  ): Promise<void> => {
    if (closed || activeReceive === null || activeReceive.entry.id !== msg.id) {
      return;
    }

    const current = activeReceive;
    const { entry, hasher, sink, received } = current;
    activeReceive = null;

    if (received !== entry.size || msg.size !== entry.size) {
      await sink.dispose().catch(() => undefined);
      failedReceiveIds.add(entry.id);
      if (activeRequest?.id === entry.id) activeRequest = null;
      const reason = "File size did not match manifest.";
      sendControl({ type: "ack", id: entry.id, ok: false, reason });
      if (!closed) {
        status(`Couldn’t receive ${entry.title} — ${reason}`);
        requestNextBook();
      }
      return;
    }

    status(`Verifying ${entry.title}…`);
    const digest = hasher.digest("hex").toLowerCase();
    if (digest !== entry.id || digest !== msg.sha256) {
      await sink.dispose().catch(() => undefined);
      failedReceiveIds.add(entry.id);
      if (activeRequest?.id === entry.id) activeRequest = null;
      const reason = "Checksum verification failed.";
      sendControl({ type: "ack", id: entry.id, ok: false, reason });
      if (!closed) {
        status(`Couldn’t receive ${entry.title} — ${reason}`);
        requestNextBook();
      }
      return;
    }

    let imported = false;
    try {
      const fileName = buildFileName(entry.title, entry.format);
      const mimeType = MIME_BY_FORMAT[entry.format];
      const file = await sink.finalize(fileName, mimeType);
      sessionAbort.signal.throwIfAborted();
      status(`Importing ${entry.title}…`);
      const book = await importBook(file, sessionAbort.signal, fileName);
      if (book.id !== entry.id) {
        throw new Error("Imported book checksum did not match expected id.");
      }
      imported = true;
      importedIds.add(entry.id);
      sendControl({ type: "ack", id: entry.id, ok: true });
      status(`Received ${entry.title}`);
    } catch (err) {
      if (isAbortError(err) || closed) {
        return;
      }
      failedReceiveIds.add(entry.id);
      const reason = errorMessage(err);
      sendControl({ type: "ack", id: entry.id, ok: false, reason });
      status(`Couldn’t import ${entry.title} — ${reason}`);
    } finally {
      await sink.dispose().catch(() => undefined);
      if (activeRequest?.id === entry.id) {
        activeRequest = null;
      }
    }

    if (imported && !closed) {
      try {
        await refresh();
      } catch (err) {
        if (!closed) {
          status(
            `Received ${entry.title}, refresh failed — ${errorMessage(err)}`,
          );
        }
      }
    }

    if (!closed) {
      requestNextBook();
    }
  };

  const handlePeerError = async (
    msg: Extract<ControlMessage, { type: "error" }>,
  ): Promise<void> => {
    if (activeSend?.id === msg.id) {
      activeSend.controller.abort(createAbortError(msg.reason));
    }
    if (activeRequest?.id === msg.id || activeReceive?.entry.id === msg.id) {
      const title =
        activeReceive?.entry.title ?? activeRequest?.title ?? "book";
      await failCurrentReceive(msg.id, title, msg.reason, false);
    }
  };

  const handleAck = (msg: Extract<ControlMessage, { type: "ack" }>): void => {
    const title = awaitingImport.get(msg.id);
    if (title !== undefined) {
      awaitingImport.delete(msg.id);
      if (msg.ok) {
        status(`Sent ${title}`);
      } else {
        status(`Other device couldn’t import ${title} — ${msg.reason ?? "Import failed."}`);
      }
      return;
    }
    if (!msg.ok && activeSend?.id === msg.id) {
      activeSend.controller.abort(
        createAbortError(msg.reason ?? "Peer rejected transfer."),
      );
    }
  };

  const sendBook = async (id: string): Promise<void> => {
    if (!isOpen()) return;
    const transferAbort = new AbortController();
    const onSessionAbort = (): void => {
      transferAbort.abort(sessionAbort.signal.reason ?? createAbortError());
    };
    sessionAbort.signal.addEventListener("abort", onSessionAbort, {
      once: true,
    });
    activeSend = { id, controller: transferAbort };

    let title = "book";
    sentIds.add(id);
    try {
      const books = await listBooks();
      transferAbort.signal.throwIfAborted();
      const book = books.find((item) => item.id === id);
      if (book === undefined) {
        sendControl({
          type: "error",
          id,
          reason: "Book is no longer available locally.",
        });
        return;
      }
      const meta = toBookManifestEntry(book);
      if (meta === null) {
        sendControl({
          type: "error",
          id,
          reason: "Book metadata is unsupported for transfer.",
        });
        return;
      }
      title = meta.title;

      const file = await getFile(id);
      transferAbort.signal.throwIfAborted();
      if (!isValidSize(file.size)) {
        sendControl({
          type: "error",
          id,
          reason: "Book file size is invalid for transfer.",
        });
        return;
      }

      const hasher = await createSHA256();
      hasher.init();
      transferAbort.signal.throwIfAborted();

      if (
        !sendControl({
          type: "start",
          id: meta.id,
          title: meta.title,
          format: meta.format,
          size: file.size,
        })
      ) {
        return;
      }
      status(`Sending ${meta.title}…`);

      let offset = 0;
      let lastProgressAt = Date.now();
      while (offset < file.size) {
        transferAbort.signal.throwIfAborted();
        if (!isOpen()) {
          throw createAbortError();
        }
        const blockEnd = Math.min(file.size, offset + READ_BLOCK_SIZE);
        const blockBuffer = await file.slice(offset, blockEnd).arrayBuffer();
        transferAbort.signal.throwIfAborted();

        let pos = 0;
        while (pos < blockBuffer.byteLength) {
          transferAbort.signal.throwIfAborted();
          if (!isOpen()) {
            throw createAbortError();
          }
          if (channel.bufferedAmount >= BUFFER_HIGH_WATER) {
            await waitForBufferDrain(transferAbort.signal);
          }
          transferAbort.signal.throwIfAborted();
          if (!isOpen()) {
            throw createAbortError();
          }
          const len = Math.min(CHUNK_SIZE, blockBuffer.byteLength - pos);
          const chunk = new Uint8Array(blockBuffer, pos, len);
          hasher.update(chunk);
          channel.send(chunk);
          pos += len;
          offset += len;

          const now = Date.now();
          if (
            now - lastProgressAt >= PROGRESS_INTERVAL_MS ||
            offset === file.size
          ) {
            lastProgressAt = now;
            status(formatProgress("Sending", meta.title, offset, file.size));
          }
        }
      }

      transferAbort.signal.throwIfAborted();
      const digest = hasher.digest("hex").toLowerCase();
      if (digest !== id) {
        sendControl({
          type: "error",
          id,
          reason: "Local file checksum did not match library id.",
        });
        status(`Couldn’t send ${meta.title} — checksum mismatch`);
        return;
      }

      if (sendControl({ type: "end", id, sha256: digest, size: offset })) {
        awaitingImport.set(id, meta.title);
        status(`Waiting for the other device to import ${meta.title}…`);
      }
    } catch (err) {
      if (isAbortError(err) || closed || !isOpen()) {
        return;
      }
      const reason = errorMessage(err);
      sendControl({ type: "error", id, reason });
      status(`Couldn’t send ${title} — ${reason}`);
    } finally {
      sessionAbort.signal.removeEventListener("abort", onSessionAbort);
      if (activeSend?.controller === transferAbort) {
        activeSend = null;
      }
    }
  };

  const pumpSendQueue = (): void => {
    if (sendPumpRunning || closed || !isOpen()) return;
    sendPumpRunning = true;
    void (async () => {
      try {
        while (!closed && isOpen() && sendQueue.length > 0) {
          const id = sendQueue.shift()!;
          queuedSendIds.delete(id);
          if (sentIds.has(id)) continue;
          await sendBook(id);
        }
      } finally {
        sendPumpRunning = false;
        if (!closed && isOpen() && sendQueue.length > 0) {
          pumpSendQueue();
        }
      }
    })();
  };

  const handleRequest = (id: string): void => {
    if (
      closed ||
      sentIds.has(id) ||
      activeSend?.id === id ||
      queuedSendIds.has(id)
    ) {
      return;
    }
    queuedSendIds.add(id);
    sendQueue.push(id);
    pumpSendQueue();
  };

  const processMessage = async (data: unknown): Promise<void> => {
    if (closed) return;
    if (typeof data === "string") {
      const msg = parseControlMessage(data);
      if (msg === null) return;
      switch (msg.type) {
        case "manifest":
          await handleManifest(msg.books);
          break;
        case "request":
          handleRequest(msg.id);
          break;
        case "start":
          await handleStart(msg);
          break;
        case "end":
          await handleEnd(msg);
          break;
        case "error":
          await handlePeerError(msg);
          break;
        case "ack":
          handleAck(msg);
          break;
      }
      return;
    }

    if (
      data instanceof ArrayBuffer ||
      ArrayBuffer.isView(data) ||
      data instanceof Blob
    ) {
      await handleBinary(data);
    }
  };

  const onMessage = (event: MessageEvent<unknown>): void => {
    if (closed) return;
    const data = event.data;
    incomingChain = incomingChain
      .then(() => processMessage(data))
      .catch((err: unknown) => {
        if (!closed && !isAbortError(err)) {
          status(`Transfer error — ${errorMessage(err)}`);
        }
      });
  };

  const shutdown = (reason?: string): void => {
    if (closed) return;
    const hadActive = activeSend !== null || activeReceive !== null;
    closed = true;
    announcePending = false;
    receiveQueue.length = 0;
    queuedReceiveIds.clear();
    activeRequest = null;
    sendQueue.length = 0;
    queuedSendIds.clear();

    channel.removeEventListener("message", ready);
    channel.removeEventListener("open", onOpen);
    channel.removeEventListener("message", onMessage);
    channel.removeEventListener("close", onClose);
    channel.removeEventListener("error", onError);

    drainCleanup?.();
    activeSend?.controller.abort(createAbortError(reason));
    activeSend = null;
    sessionAbort.abort(createAbortError(reason));
    void abortActiveReceive();

    if (hadActive && reason !== undefined) {
      status(reason);
    }
  };

  const onOpen = (): void => {
    if (closed) return;
    if (announcePending || !hasAnnounced) {
      announce();
    }
    pumpSendQueue();
  };

  const onClose = (): void => {
    shutdown("Transfer interrupted — connection closed");
  };

  const onError = (): void => {
    if (closed) return;
    if (channel.readyState === "closing" || channel.readyState === "closed") {
      shutdown("Transfer interrupted — connection error");
    } else {
      status("Connection error during transfer");
    }
  };

  const announce = (): void => {
    if (closed) return;
    if (channel.readyState === "closing" || channel.readyState === "closed") {
      shutdown("Transfer interrupted — connection closed");
      return;
    }
    if (!isOpen()) {
      announcePending = true;
      return;
    }
    if (announcing) {
      announcePending = true;
      return;
    }

    announcing = true;
    announcePending = false;
    void (async () => {
      try {
        do {
          announcePending = false;
          const localBooks = await listBooks();
          if (closed || !isOpen()) return;
          const manifest: ManifestEntry[] = [];
          for (const book of localBooks) {
            const entry = toBookManifestEntry(book);
            if (entry !== null) manifest.push(entry);
          }
          if (sendControl({ type: "manifest", books: manifest })) {
            hasAnnounced = true;
          }
        } while (announcePending && !closed && isOpen());
      } catch (err) {
        if (!closed) {
          status(`Couldn’t announce library — ${errorMessage(err)}`);
        }
      } finally {
        announcing = false;
      }
    })();
  };

  const close = (): void => {
    shutdown("Transfer canceled");
  };

  if (channel.readyState === "closing" || channel.readyState === "closed") {
    closed = true;
    return { announce, close };
  }

  // A peer can finish approval after the first manifest was sent.
  // Re-announce on its ready signal and repeat the signal until we hear back.
  const ready = (e: MessageEvent) => {
    if (e.data === "folio-ready") announce();
  };
  const sendReady = () => {
    if (closed || !isOpen() || receivedManifest) return;
    channel.send("folio-ready");
    setTimeout(sendReady, 1500);
  };
  channel.addEventListener("message", ready);
  channel.addEventListener("open", onOpen);
  sendReady();
  channel.addEventListener("message", onMessage);
  channel.addEventListener("close", onClose);
  channel.addEventListener("error", onError);

  if (channel.readyState === "open") {
    queueMicrotask(() => {
      if (!closed && !hasAnnounced && !announcing) {
        announce();
      }
    });
  }

  return { announce, close };
}
