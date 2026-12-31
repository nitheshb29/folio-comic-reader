const api = "https://www.googleapis.com/drive/v3";
const uploadApi = "https://www.googleapis.com/upload/drive/v3/files";
export const driveEndpoint = "/api/drive";

export type DrivePosition = { index: number; updated: number };
export type DriveFile = {
  id: string;
  name: string;
  appProperties?: Record<string, string>;
};

const fileFields = "id,name,appProperties";

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function check(response: Response) {
  if (response.ok) return response;
  const body = await response.json().catch(() => null);
  const reason = body?.error?.errors?.[0]?.reason;
  if (reason === "storageQuotaExceeded")
    throw new Error(
      "Google Drive is full. Free up space in Drive and try again.",
    );
  if (response.status === 401)
    throw new Error("Google Drive session expired. Reconnect and try again.");
  throw new Error(
    `Google Drive request failed (${response.status}). Try again.`,
  );
}

type DriveSession = { configured: boolean; token?: string; expiresIn?: number };
export async function driveSession(
  action: "session" | "disconnect" = "session",
): Promise<DriveSession> {
  const response = await fetch(`${driveEndpoint}?action=${action}`, {
    method: "POST",
    headers: { "X-Folio-Drive": "1" },
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404 || response.status === 405)
    return { configured: false };
  if (!response.ok)
    throw new Error("Google Drive sign-in is temporarily unavailable.");
  return response.json();
}

export class DriveApi {
  constructor(private token: string) {}

  private request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    return fetch(api + path, { ...init, headers }).then(check);
  }

  async account(): Promise<string> {
    const response = await this.request("/about?fields=user(permissionId)", {
      signal: AbortSignal.timeout(10000),
    });
    const { user } = await response.json();
    if (typeof user?.permissionId !== "string" || !user.permissionId)
      throw new Error("Google Drive account could not be identified.");
    return user.permissionId;
  }

  async list(query: string, signal: AbortSignal): Promise<DriveFile[]> {
    const params = new URLSearchParams({
      q: `trashed = false and 'me' in owners and ${query}`,
      fields: `nextPageToken,files(${fileFields})`,
      pageSize: "100",
      spaces: "drive",
    });
    const files: DriveFile[] = [];
    do {
      const result = await this.request(`/files?${params}`, { signal });
      const page = await result.json();
      files.push(...page.files);
      if (!page.nextPageToken) break;
      params.set("pageToken", page.nextPageToken);
    } while (true);
    return files;
  }

  books(signal: AbortSignal, bookId?: string) {
    return this.list(
      bookId
        ? `appProperties has { key='folioBook' and value='${bookId}' }`
        : "appProperties has { key='folioKind' and value='comic-v1' }",
      signal,
    );
  }

  async folder(signal: AbortSignal) {
    const folders = await this.list(
      "mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='folioKind' and value='library-v1' }",
      signal,
    );
    if (folders.length) return folders[0].id;
    const response = await this.request("/files?fields=id", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Folio Comics",
        mimeType: "application/vnd.google-apps.folder",
        appProperties: { folioKind: "library-v1" },
      }),
    });
    return (await response.json()).id as string;
  }

  async upload(
    file: File,
    name: string,
    folder: string,
    appProperties: Record<string, string>,
    signal: AbortSignal,
    onProgress: (percent: number) => void,
  ) {
    const response = await fetch(`${uploadApi}?uploadType=resumable`, {
      method: "POST",
      signal,
      headers: {
        ...authHeaders(this.token),
        "Content-Type": "application/json",
        "X-Upload-Content-Type": "application/octet-stream",
        "X-Upload-Content-Length": String(file.size),
      },
      body: JSON.stringify({ name, parents: [folder], appProperties }),
    }).then(check);
    const location = response.headers.get("Location");
    if (!location || !location.startsWith(`${uploadApi}?`))
      throw new Error("Google Drive did not return an upload session.");

    const chunkSize = 8 * 1024 * 1024;
    for (let offset = 0; offset < file.size;) {
      const end = Math.min(offset + chunkSize, file.size);
      const chunk = await fetch(location, {
        method: "PUT",
        signal,
        headers: {
          ...authHeaders(this.token),
          "Content-Type": "application/octet-stream",
          "Content-Range": `bytes ${offset}-${end - 1}/${file.size}`,
        },
        body: file.slice(offset, end),
      });
      if (chunk.status !== 308) {
        await check(chunk);
        if (end === file.size) return;
        throw new Error("Google Drive ended the upload early.");
      }
      const range = /^bytes=0-(\d+)$/.exec(chunk.headers.get("Range") ?? "");
      const next = range ? Number(range[1]) + 1 : 0;
      if (next <= offset || next > end || next >= file.size)
        throw new Error(
          "Google Drive could not confirm the uploaded data. Try again.",
        );
      offset = next;
      onProgress(Math.floor((offset * 100) / file.size));
    }
  }

  download(file: DriveFile, signal: AbortSignal) {
    return this.request(`/files/${encodeURIComponent(file.id)}?alt=media`, {
      signal,
    });
  }

  async savePosition(
    fileId: string,
    key: string,
    position: DrivePosition,
    signal: AbortSignal,
  ) {
    await this.request(`/files/${encodeURIComponent(fileId)}?fields=id`, {
      method: "PATCH",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appProperties: { [key]: `${position.updated}:${position.index}` },
      }),
    });
  }
}

export function driveBookId(file: DriveFile) {
  const id = file.appProperties?.folioBook;
  return id && /^[\da-f]{64}$/.test(id) ? id : undefined;
}

export function latestPosition(files: DriveFile[]) {
  let latest: DrivePosition | undefined;
  for (const file of files) {
    for (const [key, value] of Object.entries(file.appProperties ?? {})) {
      if (!key.startsWith("page_") || !/^\d+:\d+$/.test(value)) continue;
      const [updated, index] = value.split(":").map(Number);
      if (
        Number.isSafeInteger(updated) &&
        Number.isSafeInteger(index) &&
        (!latest ||
          updated > latest.updated ||
          (updated === latest.updated && index > latest.index))
      )
        latest = { updated, index };
    }
  }
  return latest;
}
