import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeAudioBridge, type NativeAudioSnapshot } from '../src/services/nativeAudio';

const mock = vi.hoisted(() => ({ invoke: vi.fn(), channel: null as unknown as { onmessage: (state: unknown) => void } }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mock.invoke,
  Channel: class { onmessage = (_value: unknown) => {}; constructor() { mock.channel = this; } },
}));
const snapshot: NativeAudioSnapshot = { position: 0, duration: 10, playing: false, ended: false };

beforeEach(() => {
  mock.invoke.mockReset().mockImplementation(async (command: string) => command === 'native_audio_subscribe' ? undefined : snapshot);
});

describe('native playback bridge', () => {
  it('keeps service playback during initial empty hydration and restores the native queue', async () => {
    const engine = new NativeAudioBridge(vi.fn(), vi.fn());
    engine.setQueue([], null, 'off');
    expect(mock.invoke).not.toHaveBeenCalled();
    mock.invoke.mockImplementation(async (command: string) => command === 'native_audio_subscribe' ? undefined : {
      ...snapshot, entries: [{ path: '/native.wav', queueEntryId: 'native' }], queueEntryId: 'native', repeat: 'all', playing: true,
    });
    const restored = await engine.restoreQueue();
    expect(restored.currentEntryId).toBe('native');
    expect(restored.entries).toHaveLength(1);
    engine.setQueue(restored.entries, restored.currentEntryId, restored.repeat);
    engine.setQueue([], null, 'off');
    await engine.resume();
    const queues = mock.invoke.mock.calls.filter(call => call[1]?.payload?.action === 'queue');
    expect(queues).toHaveLength(1);
    expect(queues[0][1].payload.entries).toEqual([]);
  });
  it('serializes queue before play and preserves the selected duplicate occurrence', async () => {
    const engine = new NativeAudioBridge(vi.fn(), vi.fn());
    engine.setQueue([{ path: '/song.wav', queueEntryId: 'first' }, { path: '/song.wav', queueEntryId: 'second' }], 'second', 'all');
    await engine.play('/song.wav');
    const calls = mock.invoke.mock.calls.filter(call => call[0] === 'native_audio_command').map(call => call[1].payload);
    expect(calls.map(call => call.action)).toEqual(['queue', 'play']);
    expect(calls[1].currentEntryId).toBe('second');
    expect(calls[0].repeat).toBe('all');
  });

  it('reports transitions while paused/buffering and distinguishes duplicate paths', async () => {
    const state = vi.fn();
    const engine = new NativeAudioBridge(state, vi.fn());
    await engine.resume();
    mock.channel.onmessage({ ...snapshot, path: '/song.wav', queueEntryId: 'a' });
    expect(state.mock.lastCall?.[1]).toBe(true);
    mock.channel.onmessage({ ...snapshot, path: '/song.wav', queueEntryId: 'b' });
    expect(state.mock.lastCall?.[1]).toBe(true);
    mock.channel.onmessage({ ...snapshot, path: '/song.wav', queueEntryId: 'b', playing: true });
    expect(state.mock.lastCall?.[1]).toBe(false);
  });

  it('deduplicates end and error notifications without blocking later commands', async () => {
    const state = vi.fn(); const error = vi.fn();
    const engine = new NativeAudioBridge(state, error);
    await engine.resume();
    const ended = { ...snapshot, ended: true, error: 'Archivo ilegible' };
    mock.channel.onmessage(ended);
    expect(state.mock.lastCall?.[2]).toBe(true);
    mock.channel.onmessage(ended);
    expect(state.mock.lastCall?.[2]).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    mock.invoke.mockRejectedValueOnce(new Error('Interrupción'));
    await expect(engine.resume()).rejects.toThrow('Interrupción');
    await engine.resume();
  });

  it('normalizes URI artwork and ignores Track-only metadata when avoiding a restored queue echo', async () => {
    const engine = new NativeAudioBridge(vi.fn(), vi.fn());
    const native = { ...snapshot, queueRevision: 8, queueEntryId: 'track:1', path: '/music/una canción.wav', repeat: 'all', entries: [{ path: 'file:///music/una%20canci%C3%B3n.wav', queueEntryId: 'track:1', title: 'Una canción', cover_path: 'file:///covers/a%20b.jpg' }] };
    mock.invoke.mockImplementation(async (command: string) => command === 'native_audio_subscribe' ? undefined : native);
    const restored = await engine.restoreQueue();
    engine.setQueue(restored.entries.map(entry => ({ ...entry, id: 1, lyrics: 'Unrelated', synced: true, duration: 180, cover_path: '/covers/a b.jpg' })), restored.currentEntryId, restored.repeat);
    await engine.resume();
    expect(mock.invoke.mock.calls.filter(call => call[1]?.payload?.action === 'queue')).toHaveLength(0);
    expect(restored.entries[0].path).toBe('/music/una canción.wav');
  });

  it('reports a changed queue revision even when the selected identity and path stay the same', async () => {
    const state = vi.fn();
    const engine = new NativeAudioBridge(state, vi.fn());
    await engine.resume();
    const current = { ...snapshot, queueRevision: 1, path: '/song.wav', queueEntryId: 'a' };
    mock.channel.onmessage(current);
    mock.channel.onmessage({ ...current, queueRevision: 2 });
    expect(state.mock.lastCall?.[1]).toBe(false);
    expect(state.mock.lastCall?.[3]).toBe(true);
    mock.channel.onmessage({ ...current, queueRevision: 2, position: 5 });
    expect(state.mock.lastCall?.[3]).toBe(false);
    const before = state.mock.calls.length;
    mock.channel.onmessage({ ...current, path: '/outdated.wav' });
    expect(state.mock.calls).toHaveLength(before);
    expect(engine.snapshot.queueRevision).toBe(2);
    expect(engine.snapshot.path).toBe('/song.wav');
  });

  it('does not forward library extras to the native audio queue', async () => {
    const engine = new NativeAudioBridge(vi.fn(), vi.fn());
    engine.setQueue([{ path: '/song.wav', queueEntryId: 'a', lyrics: 'private lyrics', id: 7 } as any], 'a', 'off');
    await engine.play('/song.wav');
    const entries = mock.invoke.mock.calls.find(call => call[1]?.payload?.action === 'queue')![1].payload.entries;
    expect(entries).toEqual([{ path: '/song.wav', queueEntryId: 'a', title: 'song', artist: null, album: null, cover_path: null }]);
  });
});
