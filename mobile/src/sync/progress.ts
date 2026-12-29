import { mailboxCall, type MailboxOptions } from './mailbox';
import { loadProgressMap, saveProgressMap, type StoredPositionRecord } from './storage';
import type { ProgressConflict, ProgressSyncResult, SyncProgressPosition } from './types';

export type SyncProgressOptions = {
  secret: string;
  positions: SyncProgressPosition[];
  openBookId?: string;
  mailboxOptions?: MailboxOptions;
  loadMap?: (secret: string) => Promise<Record<string, StoredPositionRecord>>;
  saveMap?: (secret: string, map: Record<string, StoredPositionRecord>) => Promise<void>;
  resolveConflict?: (conflict: ProgressConflict) => Promise<boolean>;
};

export async function syncReadingProgress(
  options: SyncProgressOptions,
): Promise<ProgressSyncResult> {
  const { secret, positions, openBookId, mailboxOptions } = options;
  const loadMap = options.loadMap ?? loadProgressMap;
  const saveMap = options.saveMap ?? saveProgressMap;

  const stored = await loadMap(secret);
  const updates: { id: string; index: number }[] = [];
  const conflicts: ProgressConflict[] = [];
  let pending = false;

  for (const pos of positions) {
    if (!/^[0-9a-f]{64}$/.test(pos.id) || !Number.isInteger(pos.index) || pos.index < 0 || pos.index >= pos.count) {
      continue;
    }

    const base = stored[pos.id] ?? { rev: 0, index: 0 };
    const remote = await mailboxCall(secret, 'page', pos.id, undefined, undefined, mailboxOptions);
    const remoteIndex = remote.rev ? Number(remote.value) : 0;
    if (!Number.isInteger(remoteIndex) || remoteIndex < 0 || remoteIndex >= pos.count) {
      throw new Error('Invalid page position from sync service.');
    }

    let finalIndex = pos.index;
    let finalRev = remote.rev;

    if (remoteIndex !== pos.index) {
      const localChanged = base.index !== pos.index;
      if (remote.rev !== base.rev) {
        if (openBookId === pos.id) {
          pending = true;
          continue;
        }
        if (!localChanged) {
          finalIndex = remoteIndex;
          updates.push({ id: pos.id, index: remoteIndex });
        } else if (options.resolveConflict) {
          const keepLocal = await options.resolveConflict({
            id: pos.id,
            title: pos.title,
            local: pos.index,
            remote: remoteIndex,
          });
          if (!keepLocal) {
            finalIndex = remoteIndex;
            updates.push({ id: pos.id, index: remoteIndex });
          }
        } else {
          conflicts.push({
            id: pos.id,
            title: pos.title,
            local: pos.index,
            remote: remoteIndex,
          });
          pending = true;
          continue;
        }
      }

      if (finalIndex !== remoteIndex) {
        finalRev = (
          await mailboxCall(
            secret,
            'page',
            pos.id,
            String(finalIndex),
            remote.rev,
            mailboxOptions,
          )
        ).rev;
      }
    }

    stored[pos.id] = { index: finalIndex, rev: finalRev };
  }

  await saveMap(secret, stored);

  return {
    status: pending
      ? 'Progress pending · Return to library to reconcile'
      : 'Progress synced',
    updates,
    conflicts,
  };
}
