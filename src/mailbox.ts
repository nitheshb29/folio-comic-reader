const enc = new TextEncoder();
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
  const res = await fetch("/api/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, kind, body, rev }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok)
    throw Error(
      res.status === 409 ? "Changed on other device" : "Sync unavailable",
    );
  const result = await res.json();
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
