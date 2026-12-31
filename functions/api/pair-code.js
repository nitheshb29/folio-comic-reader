const headers = { "Cache-Control": "no-store" };
const empty = (status) => new Response(null, { status, headers });
const json = (value) => Response.json(value, { headers });

export async function onRequestPost({ request, env: { DB } }) {
  if (
    request.headers.get("Origin") !== new URL(request.url).origin ||
    request.headers.get("Content-Type") !== "application/json" ||
    Number(request.headers.get("Content-Length") ?? Infinity) > 256
  )
    return empty(400);

  const data = await request.json().catch(() => null);
  const ip = request.headers.get("CF-Connecting-IP");
  if (!data || !ip) return empty(400);

  const now = Math.floor(Date.now() / 1000);
  const window = Math.floor(now / 300);
  const windowEnd = (window + 1) * 300;
  const create =
    typeof data.invite === "string" && /^[a-f0-9]{48}$/.test(data.invite);
  const redeem = typeof data.code === "string" && /^[0-9]{6}$/.test(data.code);
  if (create === redeem) return empty(400);

  const action = create ? "create" : "redeem";
  const rateKey = action + ":" + window + ":" + ip;
  const [, limit] = await DB.batch([
    DB.prepare("DELETE FROM pairing_limits WHERE expires <= ?").bind(now),
    DB.prepare(
      "INSERT INTO pairing_limits VALUES (?, 1, ?) ON CONFLICT(id) DO UPDATE SET hits = hits + 1 WHERE hits < ?",
    ).bind(rateKey, windowEnd, create ? 5 : 10),
  ]);
  if (!limit.meta.changes) return empty(429);

  if (redeem) {
    const row = await DB.prepare(
      "DELETE FROM pairing_codes WHERE code = ? AND expires > ? RETURNING invite",
    )
      .bind(data.code, now)
      .first();
    return row ? json({ invite: row.invite }) : empty(404);
  }

  await DB.prepare("DELETE FROM pairing_codes WHERE expires <= ?")
    .bind(now)
    .run();
  for (let attempt = 0; attempt < 5; attempt++) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0];
    if (value >= 4294000000) continue;
    const code = String(value % 1000000).padStart(6, "0");
    const created = await DB.prepare(
      "INSERT OR IGNORE INTO pairing_codes VALUES (?, ?, ?)",
    )
      .bind(code, data.invite, now + 300)
      .run();
    if (created.meta.changes) return json({ code });
  }
  return empty(503);
}
