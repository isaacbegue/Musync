import type { Track } from '../types';
import type { QueueEntry } from './queue';

export const QUEUE_STORAGE_KEY = 'musync:queue:v1';
export const MAX_PERSISTED_QUEUE_ENTRIES = 10_000;
const MAX_SNAPSHOT_LENGTH = 4_000_000;
const MAX_QUEUE_ID_LENGTH = 160;

type RepeatMode = 'off' | 'all' | 'one';
type QueueStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface QueueStateSnapshot {
  queue: QueueEntry[];
  currentQueueId: string | null;
  repeatMode: RepeatMode;
  shuffleEnabled: boolean;
}

export interface PersistedQueueSnapshot {
  version: 1;
  entries: { queueId: string; trackId: number }[];
  currentQueueId: string | null;
  repeatMode: RepeatMode;
  shuffleEnabled: boolean;
}

function defaultStorage(): QueueStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function validQueueId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
    && value.length <= MAX_QUEUE_ID_LENGTH && value.trim() === value
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function validateSnapshot(value: unknown): PersistedQueueSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<PersistedQueueSnapshot>;
  if (candidate.version !== 1 || !Array.isArray(candidate.entries)
    || candidate.entries.length > MAX_PERSISTED_QUEUE_ENTRIES
    || !['off', 'all', 'one'].includes(candidate.repeatMode as string)
    || typeof candidate.shuffleEnabled !== 'boolean'
    || !(candidate.currentQueueId === null || validQueueId(candidate.currentQueueId))) return null;

  const seen = new Set<string>();
  const entries: PersistedQueueSnapshot['entries'] = [];
  for (const entry of candidate.entries) {
    if (!entry || typeof entry !== 'object' || !validQueueId(entry.queueId)
      || !Number.isSafeInteger(entry.trackId) || entry.trackId < 0 || seen.has(entry.queueId)) return null;
    seen.add(entry.queueId);
    entries.push({ queueId: entry.queueId, trackId: entry.trackId });
  }
  return {
    version: 1,
    entries,
    currentQueueId: candidate.currentQueueId !== null && seen.has(candidate.currentQueueId)
      ? candidate.currentQueueId : null,
    repeatMode: candidate.repeatMode as RepeatMode,
    shuffleEnabled: candidate.shuffleEnabled,
  };
}

/** Corrupt, unavailable or oversized storage never prevents opening the player. */
export function readQueueSnapshot(storage: QueueStorage | undefined = defaultStorage()): PersistedQueueSnapshot | null {
  try {
    const serialized = storage?.getItem(QUEUE_STORAGE_KEY);
    if (!serialized || serialized.length > MAX_SNAPSHOT_LENGTH) return null;
    return validateSnapshot(JSON.parse(serialized));
  } catch { return null; }
}

/** Store identities and playback modes only; library metadata stays in its database. */
export function saveQueueSnapshot(
  state: QueueStateSnapshot,
  storage: QueueStorage | undefined = defaultStorage(),
): boolean {
  if (!storage || state.queue.length > MAX_PERSISTED_QUEUE_ENTRIES) return false;
  const snapshot = validateSnapshot({
    version: 1,
    entries: state.queue.map(entry => ({ queueId: entry.queueId, trackId: entry.id })),
    currentQueueId: state.currentQueueId,
    repeatMode: state.repeatMode,
    shuffleEnabled: state.shuffleEnabled,
  });
  if (!snapshot) return false;
  try {
    storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(snapshot));
    return true;
  } catch { return false; }
}

/** Resolve against fresh metadata after loading the library. This never starts playback. */
export function restoreQueueSnapshot(
  library: Track[],
  snapshot: PersistedQueueSnapshot | null = readQueueSnapshot(),
): QueueStateSnapshot | null {
  const validated = validateSnapshot(snapshot);
  if (!validated) return null;
  const byId = new Map(library.map(track => [track.id, track]));
  const queue: QueueEntry[] = [];
  for (const entry of validated.entries) {
    const track = byId.get(entry.trackId);
    if (track) queue.push({ ...track, queueId: entry.queueId });
  }
  return {
    queue,
    currentQueueId: queue.some(entry => entry.queueId === validated.currentQueueId)
      ? validated.currentQueueId : null,
    repeatMode: validated.repeatMode,
    shuffleEnabled: validated.shuffleEnabled,
  };
}
