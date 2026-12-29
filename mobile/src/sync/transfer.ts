import type {
  BinaryChannel,
  ControlMessage,
  ManifestEntry,
  SupportedFormat,
  SyncBook,
  TransferStorage,
} from './types';

const CHUNK_SIZE = 16 * 1024;
const READ_BLOCK_SIZE = 256 * 1024;
const BUFFER_HIGH_WATER = 256 * 1024;
const BUFFER_LOW_WATER = 64 * 1024;
const BUFFER_POLL_MS = 50;
const PROGRESS_INTERVAL_MS = 250;
const READY_INTERVAL_MS = 1500;
const MAX_BOOK_SIZE = 1024 * 1024 * 1024;
const MAX_TITLE_LENGTH = 180;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SUPPORTED_FORMATS = new Set<string>(['CBZ', 'CBR', 'PDF']);

type ActiveReceive = {
  entry: ManifestEntry;
  sink: Awaited<ReturnType<TransferStorage['createReceiveSink']>>;
  received: number;
  lastProgressAt: number;
};

type ActiveSend = {
  id: string;
  controller: AbortController;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSupportedFormat(value: unknown): value is SupportedFormat {
  return typeof value === 'string' && SUPPORTED_FORMATS.has(value);
}

export function isValidBookId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SHA256_HEX_RE.test(value) &&
    !value.includes('/') &&
    !value.includes('\\')
  );
}

function isValidSize(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_BOOK_SIZE
  );
}

export function sanitizeTitle(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Untitled';
  return cleaned.length > MAX_TITLE_LENGTH
    ? cleaned.slice(0, MAX_TITLE_LENGTH).trim() || 'Untitled'
    : cleaned;
}

export function buildBookFileName(title: string, format: SupportedFormat): string {
  return `${sanitizeTitle(title)}.${format.toLowerCase()}`;
}

function parseManifestEntry(value: unknown): ManifestEntry | null {
  if (!isRecord(value)) return null;
  if (!isValidBookId(value.id)) return null;
  if (typeof value.title !== 'string') return null;
  if (!isSupportedFormat(value.format)) return null;
  if (!isValidSize(value.size)) return null;
  return {
    id: value.id,
    title: sanitizeTitle(value.title),
    format: value.format,
    size: value.size,
  };
}

export function parseControlMessage(raw: string): ControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') return null;

  switch (parsed.type) {
    case 'manifest': {
      if (!Array.isArray(parsed.books)) return null;
      const books: ManifestEntry[] = [];
      for (const item of parsed.books) {
        const entry = parseManifestEntry(item);
        if (entry !== null) books.push(entry);
      }
      return { type: 'manifest', books };
    }
    case 'request':
      if (!isValidBookId(parsed.id)) return null;
      return { type: 'request', id: parsed.id };
    case 'start': {
      const entry = parseManifestEntry(parsed);
      if (entry === null) return null;
      return {
        type: 'start',
        id: entry.id,
        title: entry.title,
        format: entry.format,
        size: entry.size,
      };
    }
    case 'end':
      if (
        !isValidBookId(parsed.id) ||
        typeof parsed.sha256 !== 'string' ||
        !SHA256_HEX_RE.test(parsed.sha256.toLowerCase()) ||
        !isValidSize(parsed.size)
      ) {
        return null;
      }
      return {
        type: 'end',
        id: parsed.id,
        sha256: parsed.sha256.toLowerCase(),
        size: parsed.size,
      };
    case 'error':
      if (!isValidBookId(parsed.id) || typeof parsed.reason !== 'string') {
        return null;
      }
      return { type: 'error', id: parsed.id, reason: parsed.reason };
    case 'ack':
      if (!isValidBookId(parsed.id) || typeof parsed.ok !== 'boolean') {
        return null;
      }
      return {
        type: 'ack',
        id: parsed.id,
        ok: parsed.ok,
        reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
      };
    default:
      return null;
  }
}

function toBookManifestEntry(book: SyncBook): ManifestEntry | null {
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

function createAbortError(message = 'Transfer aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

function normalizeBinary(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function formatProgress(verb: string, title: string, done: number, total: number): string {
  const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0;
  return `${verb} ${title} (${pct}%)`;
}

export function startTransfer(
  channel: BinaryChannel,
  storage: TransferStorage,
  status: (message: string) => void,
  onImported?: () => Promise<void>,
): { announce: () => void; close: () => void } {
  const sessionAbort = new AbortController();
  let closed = false;

  let hasAnnounced = false;
  let announcing = false;
  let announcePending = false;
  let receivedManifest = false;

  const importedIds = new Set<string>();
  const failedReceiveIds = new Set<string>();
  const queuedReceiveIds = new Set<string>();
  const receiveQueue: ManifestEntry[] = [];
  let activeRequest: ManifestEntry | null = null;
  let activeReceive: ActiveReceive | null = null;

  const sentIds = new Set<string>();
  const queuedSendIds = new Set<string>();
  const sendQueue: string[] = [];
  let activeSend: ActiveSend | null = null;
  let sendPumpRunning = false;

  let incomingChain: Promise<void> = Promise.resolve();
  let drainCleanup: (() => void) | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    channel.binaryType = 'arraybuffer';
  } catch {
    // Ignore if unsupported by channel implementation.
  }

  try {
    channel.bufferedAmountLowThreshold = BUFFER_LOW_WATER;
  } catch {
    // Ignore if unsupported by channel implementation.
  }

  const isOpen = (): boolean => !closed && channel.readyState === 'open';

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
    if ((channel.bufferedAmount ?? 0) <= BUFFER_LOW_WATER) {
      return Promise.resolve();
    }
    if (signal.aborted || !isOpen()) {
      return Promise.reject(createAbortError());
    }

    return new Promise<void>((resolve, reject) => {
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (err?: unknown): void => {
        if (finished) return;
        finished = true;
        channel.removeEventListener('bufferedamountlow', onLow);
        signal.removeEventListener('abort', onAbort);
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (drainCleanup === abortDrain) {
          drainCleanup = null;
        }
        if (err !== undefined) reject(err);
        else resolve();
      };

      const check = (): void => {
        if (signal.aborted || !isOpen()) {
          finish(createAbortError());
          return;
        }
        if ((channel.bufferedAmount ?? 0) <= BUFFER_LOW_WATER) {
          finish();
          return;
        }
        timer = setTimeout(check, BUFFER_POLL_MS);
      };

      const onLow = (): void => {
        if (signal.aborted || !isOpen()) {
          finish(createAbortError());
        } else if ((channel.bufferedAmount ?? 0) <= BUFFER_LOW_WATER) {
          finish();
        }
      };

      const onAbort = (): void => finish(createAbortError());
      const abortDrain = (): void => finish(createAbortError());

      drainCleanup = abortDrain;
      channel.addEventListener('bufferedamountlow', onLow);
      signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(check, BUFFER_POLL_MS);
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
      if (!sendControl({ type: 'request', id: next.id })) {
        activeRequest = null;
        return;
      }
      status(`Requesting ${next.title}…`);
      return;
    }
  };

  const handleManifest = async (books: ManifestEntry[]): Promise<void> => {
    if (closed) return;
    receivedManifest = true;
    if (readyTimer !== undefined) {
      clearTimeout(readyTimer);
      readyTimer = undefined;
    }
    if (!hasAnnounced && !announcing && isOpen()) {
      announce();
    }

    let localIds: Set<string>;
    try {
      const localBooks = await storage.listBooks();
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
      sendControl({ type: 'ack', id, ok: false, reason });
    }
    if (!closed) {
      status(`Couldn’t receive ${title} — ${reason}`);
      requestNextBook();
    }
  };

  const handleStart = async (
    msg: Extract<ControlMessage, { type: 'start' }>,
  ): Promise<void> => {
    if (closed) return;
    if (
      activeRequest === null ||
      activeRequest.id !== msg.id ||
      activeRequest.size !== msg.size ||
      activeRequest.format !== msg.format
    ) {
      sendControl({
        type: 'error',
        id: msg.id,
        reason: 'Unexpected or mismatched transfer metadata.',
      });
      return;
    }
    if (activeReceive !== null) {
      await abortActiveReceive();
    }

    const entry = activeRequest;
    try {
      const sink = await storage.createReceiveSink(entry.id);
      if (closed || activeRequest?.id !== entry.id) {
        await sink.dispose().catch(() => undefined);
        return;
      }
      activeReceive = {
        entry,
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
    raw: ArrayBuffer | ArrayBufferView | { arrayBuffer: () => Promise<ArrayBuffer> },
  ): Promise<void> => {
    if (closed || activeReceive === null) return;
    const current = activeReceive;

    let chunk: Uint8Array;
    try {
      if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
        chunk = normalizeBinary(raw);
      } else {
        chunk = new Uint8Array(await raw.arrayBuffer());
      }
    } catch (err) {
      if (activeReceive === current) {
        await failCurrentReceive(current.entry.id, current.entry.title, errorMessage(err), true);
      }
      return;
    }

    if (closed || activeReceive !== current) return;
    if (chunk.byteLength === 0) return;

    if (current.received + chunk.byteLength > current.entry.size) {
      await failCurrentReceive(
        current.entry.id,
        current.entry.title,
        'Received more data than expected.',
        true,
      );
      return;
    }

    try {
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
          formatProgress('Receiving', current.entry.title, current.received, current.entry.size),
        );
      }
    } catch (err) {
      if (activeReceive === current) {
        await failCurrentReceive(current.entry.id, current.entry.title, errorMessage(err), true);
      }
    }
  };

  const handleEnd = async (
    msg: Extract<ControlMessage, { type: 'end' }>,
  ): Promise<void> => {
    if (closed || activeReceive === null || activeReceive.entry.id !== msg.id) {
      return;
    }

    const current = activeReceive;
    const { entry, sink, received } = current;
    activeReceive = null;

    if (received !== entry.size || msg.size !== entry.size) {
      await sink.dispose().catch(() => undefined);
      failedReceiveIds.add(entry.id);
      if (activeRequest?.id === entry.id) activeRequest = null;
      const reason = 'File size did not match manifest.';
      sendControl({ type: 'ack', id: entry.id, ok: false, reason });
      if (!closed) {
        status(`Couldn’t receive ${entry.title} — ${reason}`);
        requestNextBook();
      }
      return;
    }

    if (msg.sha256 !== entry.id) {
      await sink.dispose().catch(() => undefined);
      failedReceiveIds.add(entry.id);
      if (activeRequest?.id === entry.id) activeRequest = null;
      const reason = 'Checksum verification failed.';
      sendControl({ type: 'ack', id: entry.id, ok: false, reason });
      if (!closed) {
        status(`Couldn’t receive ${entry.title} — ${reason}`);
        requestNextBook();
      }
      return;
    }

    let imported = false;
    try {
      status(`Verifying ${entry.title}…`);
      const fileName = buildBookFileName(entry.title, entry.format);
      const finalized = await sink.verifyAndFinalize(fileName, entry.id, entry.size);
      if (sessionAbort.signal.aborted || closed) {
        throw createAbortError();
      }
      status(`Importing ${entry.title}…`);
      await storage.importReceivedBook(finalized.uri, finalized.name, entry);
      if (sessionAbort.signal.aborted || closed) {
        throw createAbortError();
      }
      imported = true;
      importedIds.add(entry.id);
      sendControl({ type: 'ack', id: entry.id, ok: true });
      status(`Received ${entry.title}`);
    } catch (err) {
      if (isAbortError(err) || closed) {
        return;
      }
      failedReceiveIds.add(entry.id);
      const reason = errorMessage(err);
      sendControl({ type: 'ack', id: entry.id, ok: false, reason });
      status(`Couldn’t receive ${entry.title} — ${reason}`);
    } finally {
      await sink.dispose().catch(() => undefined);
      if (activeRequest?.id === entry.id) {
        activeRequest = null;
      }
    }

    if (imported && !closed && onImported) {
      try {
        await onImported();
      } catch (err) {
        if (!closed) {
          status(`Received ${entry.title}, refresh failed — ${errorMessage(err)}`);
        }
      }
    }

    if (!closed) {
      requestNextBook();
    }
  };

  const handlePeerError = async (
    msg: Extract<ControlMessage, { type: 'error' }>,
  ): Promise<void> => {
    if (activeSend?.id === msg.id) {
      activeSend.controller.abort(createAbortError(msg.reason));
    }
    if (activeRequest?.id === msg.id || activeReceive?.entry.id === msg.id) {
      const title = activeReceive?.entry.title ?? activeRequest?.title ?? 'book';
      await failCurrentReceive(msg.id, title, msg.reason, false);
    }
  };

  const handleAck = (msg: Extract<ControlMessage, { type: 'ack' }>): void => {
    if (!msg.ok && activeSend?.id === msg.id) {
      activeSend.controller.abort(createAbortError(msg.reason ?? 'Peer rejected transfer.'));
    }
  };

  const sendBook = async (id: string): Promise<void> => {
    if (!isOpen()) return;
    const transferAbort = new AbortController();
    const onSessionAbort = (): void => {
      transferAbort.abort(createAbortError());
    };
    sessionAbort.signal.addEventListener('abort', onSessionAbort, { once: true });
    activeSend = { id, controller: transferAbort };

    let title = 'book';
    sentIds.add(id);
    let readHandle: Awaited<ReturnType<TransferStorage['openReadHandle']>> | null = null;
    try {
      const books = await storage.listBooks();
      if (transferAbort.signal.aborted) throw createAbortError();
      const book = books.find((item) => item.id === id);
      if (book === undefined) {
        sendControl({ type: 'error', id, reason: 'Book is no longer available locally.' });
        return;
      }
      const meta = toBookManifestEntry(book);
      if (meta === null) {
        sendControl({ type: 'error', id, reason: 'Book metadata is unsupported for transfer.' });
        return;
      }
      title = meta.title;

      readHandle = await storage.openReadHandle(book);
      if (transferAbort.signal.aborted) throw createAbortError();
      if (!isValidSize(readHandle.size) || readHandle.size !== meta.size) {
        sendControl({ type: 'error', id, reason: 'Book file size is invalid for transfer.' });
        return;
      }

      const fileSha256 = (await readHandle.sha256()).toLowerCase();
      if (transferAbort.signal.aborted) throw createAbortError();
      if (fileSha256 !== id) {
        sendControl({
          type: 'error',
          id,
          reason: 'Local file checksum did not match library id.',
        });
        status(`Couldn’t send ${meta.title} — checksum mismatch`);
        return;
      }

      if (
        !sendControl({
          type: 'start',
          id: meta.id,
          title: meta.title,
          format: meta.format,
          size: readHandle.size,
        })
      ) {
        return;
      }
      status(`Sending ${meta.title}…`);

      let offset = 0;
      let lastProgressAt = Date.now();
      while (offset < readHandle.size) {
        if (transferAbort.signal.aborted || !isOpen()) {
          throw createAbortError();
        }
        const toRead = Math.min(READ_BLOCK_SIZE, readHandle.size - offset);
        const block = await readHandle.readBlock(offset, toRead);
        if (transferAbort.signal.aborted || !isOpen()) {
          throw createAbortError();
        }
        if (block.byteLength === 0) {
          throw new Error('Unexpected end of local file.');
        }

        let pos = 0;
        while (pos < block.byteLength) {
          if (transferAbort.signal.aborted || !isOpen()) {
            throw createAbortError();
          }
          if ((channel.bufferedAmount ?? 0) >= BUFFER_HIGH_WATER) {
            await waitForBufferDrain(transferAbort.signal);
          }
          if (transferAbort.signal.aborted || !isOpen()) {
            throw createAbortError();
          }
          const len = Math.min(CHUNK_SIZE, block.byteLength - pos);
          const chunk = block.subarray(pos, pos + len);
          channel.send(chunk);
          pos += len;
          offset += len;

          const now = Date.now();
          if (now - lastProgressAt >= PROGRESS_INTERVAL_MS || offset === readHandle.size) {
            lastProgressAt = now;
            status(formatProgress('Sending', meta.title, offset, readHandle.size));
          }
        }
      }

      if (transferAbort.signal.aborted) throw createAbortError();
      if (sendControl({ type: 'end', id, sha256: fileSha256, size: offset })) {
        status(`Sent ${meta.title}`);
      }
    } catch (err) {
      if (isAbortError(err) || closed || !isOpen()) {
        return;
      }
      const reason = errorMessage(err);
      sendControl({ type: 'error', id, reason });
      status(`Couldn’t send ${title} — ${reason}`);
    } finally {
      sessionAbort.signal.removeEventListener('abort', onSessionAbort);
      if (readHandle !== null) {
        await readHandle.close().catch(() => undefined);
      }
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
    if (closed || sentIds.has(id) || activeSend?.id === id || queuedSendIds.has(id)) {
      return;
    }
    queuedSendIds.add(id);
    sendQueue.push(id);
    pumpSendQueue();
  };

  const processMessage = async (data: unknown): Promise<void> => {
    if (closed) return;
    if (typeof data === 'string') {
      if (data === 'folio-ready') return;
      const msg = parseControlMessage(data);
      if (msg === null) return;
      switch (msg.type) {
        case 'manifest':
          await handleManifest(msg.books);
          break;
        case 'request':
          handleRequest(msg.id);
          break;
        case 'start':
          await handleStart(msg);
          break;
        case 'end':
          await handleEnd(msg);
          break;
        case 'error':
          await handlePeerError(msg);
          break;
        case 'ack':
          handleAck(msg);
          break;
      }
      return;
    }

    if (
      data instanceof ArrayBuffer ||
      ArrayBuffer.isView(data) ||
      (typeof data === 'object' &&
        data !== null &&
        'arrayBuffer' in data &&
        typeof (data as { arrayBuffer?: unknown }).arrayBuffer === 'function')
    ) {
      await handleBinary(
        data as ArrayBuffer | ArrayBufferView | { arrayBuffer: () => Promise<ArrayBuffer> },
      );
    }
  };

  const onMessage = (event: { data: unknown }): void => {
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

  const ready = (event: { data: unknown }): void => {
    if (event.data === 'folio-ready') {
      announce();
    }
  };

  const scheduleReady = (): void => {
    if (closed || !isOpen() || receivedManifest) return;
    try {
      channel.send('folio-ready');
    } catch {
      return;
    }
    readyTimer = setTimeout(scheduleReady, READY_INTERVAL_MS);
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

    if (readyTimer !== undefined) {
      clearTimeout(readyTimer);
      readyTimer = undefined;
    }

    channel.removeEventListener('message', ready);
    channel.removeEventListener('open', onOpen);
    channel.removeEventListener('message', onMessage);
    channel.removeEventListener('close', onClose);
    channel.removeEventListener('error', onError);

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
    scheduleReady();
    pumpSendQueue();
  };

  const onClose = (): void => {
    shutdown('Transfer interrupted — connection closed');
  };

  const onError = (): void => {
    if (closed) return;
    if (channel.readyState === 'closing' || channel.readyState === 'closed') {
      shutdown('Transfer interrupted — connection error');
    } else {
      status('Connection error during transfer');
    }
  };

  const announce = (): void => {
    if (closed) return;
    if (channel.readyState === 'closing' || channel.readyState === 'closed') {
      shutdown('Transfer interrupted — connection closed');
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
          const localBooks = await storage.listBooks();
          if (closed || !isOpen()) return;
          const manifest: ManifestEntry[] = [];
          for (const book of localBooks) {
            const entry = toBookManifestEntry(book);
            if (entry !== null) manifest.push(entry);
          }
          if (sendControl({ type: 'manifest', books: manifest })) {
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
    shutdown('Transfer canceled');
  };

  if (channel.readyState === 'closing' || channel.readyState === 'closed') {
    closed = true;
    return { announce, close };
  }

  channel.addEventListener('message', ready);
  channel.addEventListener('open', onOpen);
  channel.addEventListener('message', onMessage);
  channel.addEventListener('close', onClose);
  channel.addEventListener('error', onError);

  if (channel.readyState === 'open') {
    scheduleReady();
    queueMicrotask(() => {
      if (!closed && !hasAnnounced && !announcing) {
        announce();
      }
    });
  }

  return { announce, close };
}
