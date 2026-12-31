const endpoint = "/api/drive";
const scope = "https://www.googleapis.com/auth/drive.file";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function cookie(url, name, value, age) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `folio_drive_${name}=${value}; Path=${endpoint}; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
}

function readCookie(request, name) {
  const prefix = `folio_drive_${name}=`;
  return request.headers
    .get("Cookie")
    ?.split(/;\s*/)
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

function json(body, status = 200, setCookie) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (setCookie) headers.append("Set-Cookie", setCookie);
  return Response.json(body, { status, headers });
}

function redirect(location, cookies = []) {
  const headers = new Headers({
    Location: location,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return new Response(null, { status: 303, headers });
}

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function decode(value) {
  return Uint8Array.from(
    atob(value.replaceAll("-", "+").replaceAll("_", "/")),
    (char) => char.charCodeAt(0),
  );
}

async function sessionKey(env) {
  const key = decode(env.DRIVE_SESSION_KEY);
  if (key.length !== 32) throw new Error("Invalid Drive session key");
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function sessionCookie(url, env, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await sessionKey(env),
    encoder.encode(token),
  );
  return cookie(
    url,
    "session",
    `${encode(iv)}.${encode(new Uint8Array(encrypted))}`,
    60 * 60 * 24 * 180,
  );
}

async function readSession(request, env) {
  const session = readCookie(request, "session");
  if (!session) return;
  try {
    const [iv, encrypted] = session.split(".");
    return decoder.decode(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decode(iv) },
        await sessionKey(env),
        decode(encrypted),
      ),
    );
  } catch {
    return;
  }
}

function requestToken(env, fields) {
  return fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      ...fields,
      client_id: env.DRIVE_CLIENT_ID,
      client_secret: env.DRIVE_CLIENT_SECRET,
    }),
  });
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const clearSession = cookie(url, "session", "", 0);
  const configured = Boolean(
    env.DRIVE_CLIENT_ID && env.DRIVE_CLIENT_SECRET && env.DRIVE_SESSION_KEY,
  );

  if (request.method === "POST") {
    if (
      request.headers.get("Origin") !== url.origin ||
      request.headers.get("X-Folio-Drive") !== "1"
    ) {
      return json({ error: "Invalid request origin." }, 403);
    }
    if (action === "disconnect") return json({}, 200, clearSession);
    if (action !== "session") return json({}, 404);
    if (!configured) return json({ configured: false });
    const refreshToken = await readSession(request, env);
    if (!refreshToken) return json({ configured: true });

    try {
      const response = await requestToken(env, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });
      const tokens = await response.json();
      if (tokens.error === "invalid_grant")
        return json({ configured: true }, 200, clearSession);
      if (!response.ok || !tokens.access_token || !tokens.expires_in) {
        return json(
          { error: "Google Drive sign-in is temporarily unavailable." },
          502,
        );
      }
      const renewed = tokens.refresh_token
        ? await sessionCookie(url, env, tokens.refresh_token)
        : undefined;
      return json(
        {
          configured: true,
          token: tokens.access_token,
          expiresIn: tokens.expires_in,
        },
        200,
        renewed,
      );
    } catch {
      return json(
        { error: "Google Drive sign-in is temporarily unavailable." },
        502,
      );
    }
  }

  if (request.method !== "GET") return json({}, 405);
  if (!configured) return redirect("/?drive=unavailable");
  const callback = new URL(`${endpoint}?action=callback`, url.origin).href;

  if (action === "connect") {
    const state = encode(crypto.getRandomValues(new Uint8Array(32)));
    const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    auth.search = new URLSearchParams({
      client_id: env.DRIVE_CLIENT_ID,
      redirect_uri: callback,
      response_type: "code",
      scope,
      access_type: "offline",
      prompt: "consent select_account",
      state,
    }).toString();
    return redirect(auth.href, [cookie(url, "state", state, 600)]);
  }

  if (action !== "callback") return json({}, 404);
  const clearState = cookie(url, "state", "", 0);
  const state = readCookie(request, "state");
  const code = url.searchParams.get("code");
  if (!state || state !== url.searchParams.get("state") || !code) {
    return redirect("/?drive=failed", [clearState]);
  }
  try {
    const response = await requestToken(env, {
      grant_type: "authorization_code",
      code,
      redirect_uri: callback,
    });
    const tokens = await response.json();
    if (
      response.ok &&
      tokens.refresh_token &&
      tokens.scope?.split(" ").includes(scope)
    ) {
      return redirect("/?drive=connected", [
        clearState,
        await sessionCookie(url, env, tokens.refresh_token),
      ]);
    }
  } catch {
    // Return a status to the app without exposing OAuth credentials or errors.
  }
  return redirect("/?drive=failed", [clearState]);
}
