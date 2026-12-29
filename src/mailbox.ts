import { CapacitorHttp } from "@capacitor/core";
import { isAndroidApp } from "./platform";

const enc = new TextEncoder();
const REQUEST_TIMEOUT_MS = 10000;
export const DEFAULT_ANDROID_SYNC_URL =
  "https://folio-comic-reader.pages.dev/api/sync";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "10.0.2.2", "[::1]"]);

export function resolveAndroidSyncUrl(
  rawOverride: string | undefined = import.meta.env
    .VITE_FOLIO_ANDROID_SYNC_URL,
  allowLoopbackHttp: boolean = import.meta.env.MODE !== "production",
): string {
  const trimmed = rawOverride?.trim();
  if (!trimmed) return DEFAULT_ANDROID_SYNC_URL;
  const url = new URL(trimmed);
  if (
    url.pathname !== "/api/sync" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw Error("Invalid Android sync endpoint");
  }
  if (url.protocol === "https:") return url.toString();
  if (
    url.protocol === "http:" &&
    allowLoopbackHttp &&
    LOOPBACK_HOSTS.has(url.hostname)
  ) {
    return url.toString();
  }
  throw Error(
    url.protocol === "http:" && !allowLoopbackHttp
      ? "Local HTTP sync override requires a non-production build"
      : "Android sync endpoint must use HTTPS",
  );
}

async function postSync(
  payload: string,
): Promise<{ rev: number; body?: string }> {
  if (!isAndroidApp) {
    const res = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok)
      throw Error(
        res.status === 409 ? "Changed on other device" : "Sync unavailable",
      );
    return res.json();
  }
  const url = resolveAndroidSyncUrl();
  const res = await CapacitorHttp.post({
    url,
    headers: {
      "Content-Type": "application/json",
      Origin: new URL(url).origin,
    },
    data: payload,
    responseType: "json",
    disableRedirects: true,
    connectTimeout: REQUEST_TIMEOUT_MS,
    readTimeout: REQUEST_TIMEOUT_MS,
  });
  if (res.status < 200 || res.status >= 300)
    throw Error(
      res.status === 409 ? "Changed on other device" : "Sync unavailable",
    );
  const data = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
  if (!data || typeof data !== "object") throw Error("Sync unavailable");
  return data;
}

export const random = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(24)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
export async function digest(value: string) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
export async function mailbox(
  secret: string,
  kind: "signal" | "page",
  slot: string,
  value?: string,
  rev?: number,
) {
  const key = await digest("folio/access/" + secret + "/" + kind + "/" + slot);
  const cipher = await crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest(
      "SHA-256",
      enc.encode("folio/content/" + secret),
    ),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const params = (iv: Uint8Array<ArrayBuffer>, version: number) => ({
    name: "AES-GCM",
    iv,
    additionalData: enc.encode(key + "/" + version),
  });
  let body;
  if (value !== undefined) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt(
      params(iv, (rev ?? 0) + 1),
      cipher,
      enc.encode(value),
    );
    body = btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)));
  }
  const result = await postSync(JSON.stringify({ key, kind, body, rev }));
  if (!result.body) return { rev: Number(result.rev), value: "" };
  const bytes = Uint8Array.from(atob(result.body), (c) => c.charCodeAt(0));
  return {
    rev: Number(result.rev),
    value: new TextDecoder().decode(
      await crypto.subtle.decrypt(
        params(bytes.slice(0, 12), result.rev),
        cipher,
        bytes.slice(12),
      ),
    ),
  };
}
