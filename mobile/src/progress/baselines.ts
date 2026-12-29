import type {
  ProgressBaseline,
  ProgressBaselineStore,
  TextFileAdapter,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeBaseline(raw: unknown): ProgressBaseline | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.rev !== "number" ||
    !Number.isInteger(raw.rev) ||
    raw.rev < 0
  ) {
    return null;
  }
  if (
    typeof raw.page !== "number" ||
    !Number.isInteger(raw.page) ||
    raw.page < 0
  ) {
    return null;
  }
  return { rev: raw.rev, page: raw.page };
}

export function sanitizeBaselinesMap(
  raw: unknown,
): Record<string, ProgressBaseline> {
  if (!isRecord(raw)) return {};
  const result: Record<string, ProgressBaseline> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!key) continue;
    const sanitized = sanitizeBaseline(value);
    if (sanitized !== null) {
      result[key] = sanitized;
    }
  }
  return result;
}

/**
 * Pure-TS SHA-256 hex digest fallback when WebCrypto (`crypto.subtle`) is unavailable
 * (e.g. Hermes without polyfill) and the sync transport does not supply `digestSecret`.
 */
export async function sha256Hex(value: string): Promise<string> {
  const bytes = utf8Encode(value);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === "function") {
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    const digest = await subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  }
  return sha256BytesSync(bytes);
}

function utf8Encode(input: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(input);
  }
  const encoded = unescape(encodeURIComponent(input));
  const out = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) {
    out[i] = encoded.charCodeAt(i);
  }
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256BytesSync(data: Uint8Array): string {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Creates a serialized progress-sync baseline store backed by a `TextFileAdapter`.
 */
export function createBaselineStore(
  adapter: TextFileAdapter,
): ProgressBaselineStore & {
  getAll(): Promise<Record<string, ProgressBaseline>>;
  clear(): Promise<void>;
} {
  let cache: Record<string, ProgressBaseline> | null = null;
  let queue: Promise<void> = Promise.resolve();

  const runSerialized = <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const ensureLoaded = async (): Promise<Record<string, ProgressBaseline>> => {
    if (cache !== null) return cache;
    const text = await adapter.readText();
    if (text === null || text.trim() === "") {
      cache = {};
      return cache;
    }
    try {
      cache = sanitizeBaselinesMap(JSON.parse(text));
    } catch {
      cache = {};
    }
    return cache;
  };

  const persist = async (
    next: Record<string, ProgressBaseline>,
  ): Promise<void> => {
    await adapter.writeText(JSON.stringify(next));
    cache = next;
  };

  return {
    async get(key: string): Promise<ProgressBaseline | null> {
      return runSerialized(async () => {
        const map = await ensureLoaded();
        const found = map[key];
        return found ? { ...found } : null;
      });
    },

    async set(key: string, baseline: ProgressBaseline): Promise<void> {
      return runSerialized(async () => {
        const current = await ensureLoaded();
        const sanitized = sanitizeBaseline(baseline);
        if (!sanitized) {
          throw new Error("Invalid progress baseline.");
        }
        const next = { ...current, [key]: sanitized };
        await persist(next);
      });
    },

    async delete(key: string): Promise<void> {
      return runSerialized(async () => {
        const current = await ensureLoaded();
        if (!(key in current)) return;
        const next = { ...current };
        delete next[key];
        await persist(next);
      });
    },

    async getAll(): Promise<Record<string, ProgressBaseline>> {
      return runSerialized(async () => {
        const map = await ensureLoaded();
        const copy: Record<string, ProgressBaseline> = {};
        for (const [key, value] of Object.entries(map)) {
          copy[key] = { ...value };
        }
        return copy;
      });
    },

    async clear(): Promise<void> {
      return runSerialized(async () => {
        if (adapter.delete) {
          await adapter.delete();
        } else {
          await adapter.writeText("{}");
        }
        cache = {};
      });
    },
  };
}

/**
 * Creates an in-memory `ProgressBaselineStore` for unit tests.
 */
export function createMemoryBaselineStore(
  initial?: Record<string, ProgressBaseline>,
): ReturnType<typeof createBaselineStore> {
  let content: string | null = initial
    ? JSON.stringify(sanitizeBaselinesMap(initial))
    : null;
  return createBaselineStore({
    async readText() {
      return content;
    },
    async writeText(next) {
      content = next;
    },
    async delete() {
      content = null;
    },
  });
}
