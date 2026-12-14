import type { Track } from '../types';

export interface QueueEntry extends Track { queueId: string }
// Queue identities survive WebView recreation. A per-session prefix prevents
// new entries from reusing the identities restored from an earlier session.
const sessionId = globalThis.crypto?.randomUUID?.()
  ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
let sequence = 0;
export const queueEntry = (track: Track): QueueEntry => ({ ...track, queueId: `q-${sessionId}-${++sequence}` });
export const initialQueue = (tracks: Track[], start = 0): QueueEntry[] =>
  tracks.slice(Math.max(0, start), Math.max(0, start) + 150).map(queueEntry);
export function shuffled<T>(items: T[], random = Math.random): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
export function insertQueue(queue: QueueEntry[], currentId: string | null, tracks: Track[], mode: 'next' | 'end' | 'between', random = Math.random) {
  const result = [...queue];
  const start = Math.max(0, result.findIndex(t => t.queueId === currentId) + 1);
  if (mode === 'next') result.splice(start, 0, ...tracks.map(queueEntry));
  else if (mode === 'end') result.push(...tracks.map(queueEntry));
  else for (const track of tracks) {
    const position = Math.min(result.length, start + Math.floor(random() * (result.length - start + 1)));
    result.splice(position, 0, queueEntry(track));
  }
  return result;
}
export function moveQueue(queue: QueueEntry[], from: number, to: number) {
  if (from < 0 || to < 0 || from >= queue.length || to >= queue.length) return queue;
  const result = [...queue];
  const [entry] = result.splice(from, 1);
  result.splice(to, 0, entry);
  return result;
}
export function nextEntry(queue: QueueEntry[], id: string | null, repeat: 'off' | 'all' | 'one', ended = false) {
  const index = queue.findIndex(t => t.queueId === id);
  if (ended && repeat === 'one' && index >= 0) return queue[index];
  return queue[index + 1] ?? (repeat === 'all' ? queue[0] : undefined);
}
// Entries contain metadata only. Retain a short history when manually extended;
// never drop upcoming songs. Repeat-all retains its cycle.
export function trimHistory(queue: QueueEntry[], currentId: string, repeat: 'off' | 'all' | 'one') {
  const index = queue.findIndex(t => t.queueId === currentId);
  return queue.length > 150 && index > 25 && repeat !== 'all' ? queue.slice(index - 25) : queue;
}
