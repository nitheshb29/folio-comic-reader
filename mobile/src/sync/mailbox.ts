import {
  AESEncryptionKey,
  AESSealedData,
  CryptoDigestAlgorithm,
  CryptoEncoding,
  aesDecryptAsync,
  aesEncryptAsync,
  digest,
  digestStringAsync,
  getRandomBytes,
} from 'expo-crypto';

export const DEFAULT_SYNC_ORIGIN = 'https://folio-comic-reader.pages.dev';

const HEX_48_RE = /^[a-f0-9]{48}$/;
const HEX_64_RE = /^[a-f0-9]{64}$/;
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export interface MailboxCrypto {
  randomBytes(count: number): Uint8Array;
  sha256Hex(value: string): Promise<string>;
  sha256Bytes(value: string): Promise<Uint8Array>;
  seal(keyBytes: Uint8Array, aad: string, plaintext: string): Promise<string>;
  unseal(keyBytes: Uint8Array, aad: string, encoded: string): Promise<string>;
}

export type MailboxOptions = {
  origin?: string;
  fetchImpl?: typeof fetch;
  cryptoImpl?: MailboxCrypto;
  timeoutMs?: number;
};

export type MailboxRecord = {
  rev: number;
  value: string;
};

export function encodeUtf8(value: string): Uint8Array<ArrayBuffer> {
  if (typeof TextEncoder !== 'undefined') {
    const encoded = new TextEncoder().encode(value);
    const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    out.set(encoded);
    return out;
  }
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

export function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++] & 0x3f;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | b1);
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++] & 0x3f;
      const b2 = bytes[i++] & 0x3f;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | (b1 << 6) | b2);
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++] & 0x3f;
      const b2 = bytes[i++] & 0x3f;
      const b3 = bytes[i++] & 0x3f;
      const cp = ((b0 & 0x07) << 18) | (b1 << 12) | (b2 << 6) | b3;
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    } else {
      throw new Error('Invalid UTF-8 payload.');
    }
  }
  return out;
}

export function base64ToBytes(encoded: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(encoded, 'base64'));
  }
  const clean = encoded.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = BASE64_CHARS.indexOf(clean[i]);
    const b = BASE64_CHARS.indexOf(clean[i + 1]);
    const c = i + 2 < clean.length ? BASE64_CHARS.indexOf(clean[i + 2]) : 0;
    const d = i + 3 < clean.length ? BASE64_CHARS.indexOf(clean[i + 3]) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      throw new Error('Invalid base64 payload.');
    }
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    out[pos++] = (triple >>> 16) & 0xff;
    if (i + 2 < clean.length) out[pos++] = (triple >>> 8) & 0xff;
    if (i + 3 < clean.length) out[pos++] = triple & 0xff;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function isValidInviteCode(value: string): boolean {
  return HEX_48_RE.test(value);
}

export function isValidBoundSecret(value: string): boolean {
  return HEX_64_RE.test(value);
}

export function validateSyncOrigin(rawOrigin: string): { origin: string; endpoint: string } {
  const parsed = new URL(rawOrigin);
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('Folio sync requires HTTPS.');
  }
  const origin = parsed.origin;
  const endpoint = new URL('/api/sync', origin).toString();
  return { origin, endpoint };
}

export const defaultMailboxCrypto: MailboxCrypto = {
  randomBytes(count: number): Uint8Array {
    return getRandomBytes(count);
  },

  async sha256Hex(value: string): Promise<string> {
    return (
      await digestStringAsync(CryptoDigestAlgorithm.SHA256, value, {
        encoding: CryptoEncoding.HEX,
      })
    ).toLowerCase();
  },

  async sha256Bytes(value: string): Promise<Uint8Array> {
    const raw = await digest(CryptoDigestAlgorithm.SHA256, encodeUtf8(value));
    return new Uint8Array(raw);
  },

  async seal(keyBytes: Uint8Array, aad: string, plaintext: string): Promise<string> {
    const key = await AESEncryptionKey.import(keyBytes);
    const sealed = await aesEncryptAsync(encodeUtf8(plaintext), key, {
      nonce: { length: 12 },
      tagLength: 16,
      additionalData: encodeUtf8(aad),
    });
    return await sealed.combined('base64');
  },

  async unseal(keyBytes: Uint8Array, aad: string, encoded: string): Promise<string> {
    const combined = base64ToBytes(encoded);
    if (combined.byteLength < 28) {
      throw new Error('Truncated sync record.');
    }
    const key = await AESEncryptionKey.import(keyBytes);
    const sealed = AESSealedData.fromCombined(combined, {
      ivLength: 12,
      tagLength: 16,
    });
    const plaintext = await aesDecryptAsync(sealed, key, {
      output: 'bytes',
      additionalData: encodeUtf8(aad),
    });
    return decodeUtf8(plaintext);
  },
};

export function randomInviteCode(cryptoImpl: MailboxCrypto = defaultMailboxCrypto): string {
  return bytesToHex(cryptoImpl.randomBytes(24));
}

export async function digestHex(
  value: string,
  cryptoImpl: MailboxCrypto = defaultMailboxCrypto,
): Promise<string> {
  return cryptoImpl.sha256Hex(value);
}

export async function mailboxCall(
  secret: string,
  kind: 'signal' | 'page',
  slot: string,
  value?: string,
  rev?: number,
  options: MailboxOptions = {},
): Promise<MailboxRecord> {
  const cryptoImpl = options.cryptoImpl ?? defaultMailboxCrypto;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10000;
  const { origin, endpoint } = validateSyncOrigin(options.origin ?? DEFAULT_SYNC_ORIGIN);

  const key = await cryptoImpl.sha256Hex(`folio/access/${secret}/${kind}/${slot}`);
  const contentKey = await cryptoImpl.sha256Bytes(`folio/content/${secret}`);

  let body: string | undefined;
  if (value !== undefined) {
    body = await cryptoImpl.seal(contentKey, `${key}/${(rev ?? 0) + 1}`, value);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: JSON.stringify({ key, kind, body, rev }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new Error(res.status === 409 ? 'Changed on other device' : 'Sync unavailable');
  }

  const result = (await res.json()) as { rev?: unknown; body?: unknown };
  const resultRev = Number(result.rev ?? 0);
  if (!result.body || typeof result.body !== 'string') {
    return { rev: resultRev, value: '' };
  }

  const decrypted = await cryptoImpl.unseal(
    contentKey,
    `${key}/${resultRev}`,
    result.body,
  );
  return {
    rev: resultRev,
    value: decrypted,
  };
}
