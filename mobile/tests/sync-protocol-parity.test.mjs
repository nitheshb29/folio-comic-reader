import test from "node:test";
import assert from "node:assert/strict";
import {
  derivePairingPin,
  deriveSharedSecret,
  isValidPairingCode,
  openMailboxPayload,
  parseControlMessage,
  reconcileBookProgress,
  resolvePortSymbol,
  sanitizeTitle,
  sealMailboxPayload,
} from "./reference-port.mjs";

const { fn: runSanitizeTitle } = resolvePortSymbol("sanitizeTitle", sanitizeTitle);
const { fn: runParseControl } = resolvePortSymbol("parseControlMessage", parseControlMessage);
const { fn: runValidPairCode } = resolvePortSymbol("isValidPairingCode", isValidPairingCode);
const { fn: runDerivePin } = resolvePortSymbol("derivePairingPin", derivePairingPin);
const { fn: runReconcile } = resolvePortSymbol("reconcileBookProgress", reconcileBookProgress);

const VALID_ID = "a".repeat(64);

test("pairing code format, SAS PIN derivation, and long-term secret derivation match web", () => {
  assert.equal(runValidPairCode("0123456789abcdef".repeat(3)), true);
  assert.equal(runValidPairCode("0123456789ABCDEF".repeat(3)), false);
  assert.equal(runValidPairCode("abc"), false);

  const pin = runDerivePin("v=0 offer", "v=0 answer");
  assert.match(pin, /^[0-9A-F]{6}$/);
  assert.equal(pin, runDerivePin("v=0 offer", "v=0 answer"));

  const s1 = deriveSharedSecret("a".repeat(48), "offer", "answer");
  const s2 = deriveSharedSecret("a".repeat(48), "offer", "answer2");
  assert.match(s1, /^[0-9a-f]{64}$/);
  assert.notEqual(s1, s2);
});

test("AES-256-GCM mailbox encryption binds key and revision in AAD", () => {
  const secret = "b".repeat(64);
  const sealed = sealMailboxPayload(secret, "page", VALID_ID, "12", 4);
  assert.equal(sealed.rev, 5);
  assert.equal(openMailboxPayload(secret, "page", VALID_ID, sealed.body, 5), "12");

  // Tampered revision or wrong secret must fail authentication.
  assert.throws(() => openMailboxPayload(secret, "page", VALID_ID, sealed.body, 4));
  assert.throws(() => openMailboxPayload("c".repeat(64), "page", VALID_ID, sealed.body, 5));
});

test("transfer control messages validate IDs, sizes, formats, and sanitize titles", () => {
  assert.equal(runSanitizeTitle("  Bad/Name:Vol*1?<>|\u0001  "), "Bad Name Vol 1");
  assert.equal(runSanitizeTitle("///"), "Untitled");
  assert.equal(runSanitizeTitle("x".repeat(220)).length, 180);

  const manifest = runParseControl(
    JSON.stringify({
      type: "manifest",
      books: [
        { id: VALID_ID, title: "Orbit/Vol 1", format: "CBZ", size: 1024 },
        { id: "../bad", title: "Bad", format: "CBZ", size: 1024 },
        { id: VALID_ID, title: "Huge", format: "CBZ", size: 2 * 1024 * 1024 * 1024 },
        { id: VALID_ID, title: "Zero", format: "PDF", size: 0 },
      ],
    }),
  );
  assert.deepEqual(manifest, {
    type: "manifest",
    books: [{ id: VALID_ID, title: "Orbit Vol 1", format: "CBZ", size: 1024 }],
  });

  assert.deepEqual(
    runParseControl(JSON.stringify({ type: "end", id: VALID_ID, sha256: VALID_ID.toUpperCase(), size: 10 })),
    { type: "end", id: VALID_ID, sha256: VALID_ID, size: 10 },
  );
  assert.equal(runParseControl("not json"), null);
  assert.equal(runParseControl(JSON.stringify({ type: "unknown" })), null);
});

test("progress reconciliation preserves auto-accept, conflict prompt, and reader deferral", () => {
  // Remote changed while local stayed at baseline -> silently accept remote
  assert.deepEqual(
    runReconcile({
      localIndex: 2,
      bookCount: 10,
      baseIndex: 2,
      baseRev: 1,
      remoteIndex: 5,
      remoteRev: 2,
      canPrompt: true,
      keepLocalOnConflict: true,
    }),
    { status: "accept-remote", finalIndex: 5, push: false },
  );

  // Local changed while remote stayed at baseline -> push local
  assert.deepEqual(
    runReconcile({
      localIndex: 4,
      bookCount: 10,
      baseIndex: 2,
      baseRev: 1,
      remoteIndex: 2,
      remoteRev: 1,
      canPrompt: true,
      keepLocalOnConflict: true,
    }),
    { status: "push-local", finalIndex: 4, push: true },
  );

  // Both changed while book is open or app hidden -> defer
  assert.deepEqual(
    runReconcile({
      localIndex: 4,
      bookCount: 10,
      baseIndex: 2,
      baseRev: 1,
      remoteIndex: 7,
      remoteRev: 2,
      canPrompt: false,
      keepLocalOnConflict: true,
    }),
    { status: "deferred" },
  );

  // Both changed when prompt allowed -> user choice wins
  assert.deepEqual(
    runReconcile({
      localIndex: 4,
      bookCount: 10,
      baseIndex: 2,
      baseRev: 1,
      remoteIndex: 7,
      remoteRev: 2,
      canPrompt: true,
      keepLocalOnConflict: true,
    }),
    { status: "push-local", finalIndex: 4, push: true },
  );
  assert.deepEqual(
    runReconcile({
      localIndex: 4,
      bookCount: 10,
      baseIndex: 2,
      baseRev: 1,
      remoteIndex: 7,
      remoteRev: 2,
      canPrompt: true,
      keepLocalOnConflict: false,
    }),
    { status: "accept-remote", finalIndex: 7, push: false },
  );
});
