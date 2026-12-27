// Only opaque, high-entropy capability keys and sealed records cross this boundary.
export async function onRequestPost({ request, env: { DB } }) {
  const fail = () => new Response(null, { status: 400 });
  if (
    request.headers.get("Origin") !== new URL(request.url).origin ||
    request.headers.get("Content-Type") !== "application/json" ||
    Number(request.headers.get("Content-Length") ?? Infinity) > 24576
  )
    return fail();
  const data = await request.json().catch(() => null);
  if (
    !data ||
    !/^([a-f0-9]{64})$/.test(data.key) ||
    !["signal", "page"].includes(data.kind)
  )
    return fail();
  const { kind, key, body, rev } = data;
  const id =
    kind +
    ":" +
    Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
      ),
      (x) => x.toString(16).padStart(2, "0"),
    ).join("");
  const now = Math.floor(Date.now() / 1000);
  if (body !== undefined) {
    if (
      typeof body !== "string" ||
      body.length > (kind === "page" ? 256 : 22000) ||
      !/^[A-Za-z0-9+/=]+$/.test(body)
    )
      return fail();
    if (kind === "signal") {
      await DB.batch([
        DB.prepare("DELETE FROM records WHERE expires <= ?").bind(now),
        DB.prepare("INSERT OR REPLACE INTO records VALUES(?,?,1,?)").bind(
          id,
          body,
          now + 55,
        ),
      ]);
    } else {
      if (!Number.isSafeInteger(rev) || rev < 0) return fail();
      const result = await (
        rev === 0
          ? DB.prepare("INSERT OR IGNORE INTO records VALUES(?,?,1,NULL)").bind(
              id,
              body,
            )
          : DB.prepare(
              "UPDATE records SET body=?,rev=rev+1 WHERE id=? AND rev=?",
            ).bind(body, id, rev)
      ).run();
      if (!result.meta.changes) return new Response(null, { status: 409 });
    }
    return Response.json({ rev: kind === "page" ? rev + 1 : 1 });
  }
  const row = await DB.prepare(
    "SELECT body,rev FROM records WHERE id=? AND (expires IS NULL OR expires>?)",
  )
    .bind(id, now)
    .first();
  return Response.json(row ?? { rev: 0 }, {
    headers: { "Cache-Control": "no-store" },
  });
}
