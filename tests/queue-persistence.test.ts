import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../src/types';
import { initialQueue, insertQueue } from '../src/services/queue';
import {
  MAX_PERSISTED_QUEUE_ENTRIES, QUEUE_STORAGE_KEY, readQueueSnapshot,
  restoreQueueSnapshot, saveQueueSnapshot,
  type PersistedQueueSnapshot, type QueueStateSnapshot,
} from '../src/services/queuePersistence';

const tracks = Array.from({ length: 3 }, (_, id) => ({
  id, title: `Track ${id}`, path: `/music/${id}.mp3`,
  lyrics: 'Long lyrics which must not be persisted', cover_path: '/covers/large.jpg',
} as Track));

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

function snapshot(): PersistedQueueSnapshot {
  return {
    version: 1,
    entries: [{ queueId: 'q-old-1', trackId: 1 }, { queueId: 'q-old-2', trackId: 1 }, { queueId: 'q-old-3', trackId: 2 }],
    currentQueueId: 'q-old-2', repeatMode: 'all', shuffleEnabled: true,
  };
}

function state(): QueueStateSnapshot {
  const queue = initialQueue([tracks[1], tracks[1], tracks[2]]);
  return { queue, currentQueueId: queue[1].queueId, repeatMode: 'all', shuffleEnabled: true };
}

afterEach(() => vi.unstubAllGlobals());

describe('persistencia de la cola', () => {
  it('recupera orden, duplicados e identidad con metadatos actuales de la biblioteca', () => {
    const storage = memoryStorage();
    const original = state();
    expect(saveQueueSnapshot(original, storage)).toBe(true);
    const library = tracks.map(track => ({ ...track, title: `Updated ${track.id}` }));
    const restored = restoreQueueSnapshot(library, readQueueSnapshot(storage));
    expect(restored).toEqual({ ...original, queue: original.queue.map(entry => ({ ...entry, title: `Updated ${entry.id}` })) });
    expect(restored!.queue[0]).not.toBe(restored!.queue[1]);
    expect(restored!.queue[0].queueId).not.toBe(restored!.queue[1].queueId);
  });

  it('guarda exclusivamente IDs y modos sin letras, rutas ni portadas', () => {
    const storage = memoryStorage();
    const original = state();
    saveQueueSnapshot(original, storage);
    const serialized = storage.getItem(QUEUE_STORAGE_KEY)!;
    expect(JSON.parse(serialized)).toEqual({
      version: 1, entries: original.queue.map(entry => ({ queueId: entry.queueId, trackId: entry.id })),
      currentQueueId: original.currentQueueId, repeatMode: 'all', shuffleEnabled: true,
    });
    expect(serialized).not.toMatch(/lyrics|cover|path|title|Long lyrics/);
  });

  it('descarta pistas eliminadas sin saltar a otra canción automáticamente', () => {
    const restored = restoreQueueSnapshot([tracks[2]], snapshot());
    expect(restored!.queue.map(entry => entry.id)).toEqual([2]);
    expect(restored!.currentQueueId).toBeNull();
    expect(restored!.repeatMode).toBe('all');
    expect(restored!.shuffleEnabled).toBe(true);
  });

  it('conserva una cola vacía guardada y los tres modos de repetición', () => {
    const storage = memoryStorage();
    for (const repeatMode of ['off', 'all', 'one'] as const) {
      const empty = { queue: [], currentQueueId: null, repeatMode, shuffleEnabled: false };
      expect(saveQueueSnapshot(empty, storage)).toBe(true);
      expect(restoreQueueSnapshot(tracks, readQueueSnapshot(storage))).toEqual(empty);
    }
  });

  it('acepta currentQueueId desconocido como selección vacía', () => {
    expect(restoreQueueSnapshot(tracks, { ...snapshot(), currentQueueId: 'missing' })!.currentQueueId).toBeNull();
  });

  it('rechaza JSON corrupto, versiones y campos inválidos', () => {
    const storage = memoryStorage();
    const invalid: unknown[] = [
      null, [], {}, { ...snapshot(), version: 2 }, { ...snapshot(), entries: {} },
      { ...snapshot(), repeatMode: 'random' }, { ...snapshot(), shuffleEnabled: 'false' },
      { ...snapshot(), currentQueueId: 42 }, { ...snapshot(), currentQueueId: '' },
      { ...snapshot(), entries: [null] },
      ...[-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null].map(trackId => ({
        ...snapshot(), entries: [{ queueId: 'valid', trackId }],
      })),
      ...['', ' '.repeat(2), ' q-leading', 'q-\ncontrol', 'q'.repeat(161), 1, null].map(queueId => ({
        ...snapshot(), entries: [{ queueId, trackId: 1 }],
      })),
      { ...snapshot(), entries: [{ queueId: 'same', trackId: 1 }, { queueId: 'same', trackId: 2 }] },
    ];
    for (const value of invalid) {
      storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(value));
      expect(readQueueSnapshot(storage), JSON.stringify(value)).toBeNull();
    }
    for (const value of ['{bad', '', 'x'.repeat(4_000_001)]) {
      storage.setItem(QUEUE_STORAGE_KEY, value);
      expect(readQueueSnapshot(storage)).toBeNull();
    }
  });

  it('tolera almacenamiento ausente, bloqueado o sin espacio', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readQueueSnapshot()).toBeNull();
    expect(restoreQueueSnapshot(tracks)).toBeNull();
    expect(saveQueueSnapshot(state())).toBe(false);
    const unavailable = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
    };
    expect(readQueueSnapshot(unavailable)).toBeNull();
    expect(saveQueueSnapshot(state(), unavailable)).toBe(false);
  });

  it('limita a 10000 entradas y no sobrescribe un guardado válido con uno inválido', () => {
    const storage = memoryStorage();
    const large = state();
    large.queue = Array.from({ length: MAX_PERSISTED_QUEUE_ENTRIES }, (_, index) => ({ ...tracks[0], queueId: `q-limit-${index}` }));
    large.currentQueueId = large.queue.at(-1)!.queueId;
    expect(saveQueueSnapshot(large, storage)).toBe(true);
    expect(readQueueSnapshot(storage)!.entries).toHaveLength(MAX_PERSISTED_QUEUE_ENTRIES);
    const previous = storage.getItem(QUEUE_STORAGE_KEY);
    large.queue.push({ ...tracks[1], queueId: 'q-extra' });
    expect(saveQueueSnapshot(large, storage)).toBe(false);
    expect(storage.getItem(QUEUE_STORAGE_KEY)).toBe(previous);
    const tooLarge = { ...snapshot(), entries: large.queue.map(entry => ({ queueId: entry.queueId, trackId: entry.id })) };
    storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(tooLarge));
    expect(readQueueSnapshot(storage)).toBeNull();
  });

  it('nuevas inserciones no colisionan con IDs antiguos ni de otra sesión', async () => {
    const storage = memoryStorage();
    const firstSession = state();
    saveQueueSnapshot(firstSession, storage);
    vi.resetModules();
    const newSession = await import('../src/services/queue');
    const restored = restoreQueueSnapshot(tracks, readQueueSnapshot(storage))!;
    const extended = newSession.insertQueue(restored.queue, restored.currentQueueId, [tracks[1]], 'end');
    expect(new Set(extended.map(entry => entry.queueId)).size).toBe(extended.length);
    expect(extended.slice(0, -1)).toEqual(firstSession.queue);
    const legacy = [{ ...tracks[0], queueId: 'q-1' }];
    expect(insertQueue(legacy, 'q-1', [tracks[0]], 'end')[1].queueId).not.toBe('q-1');
  });
});
