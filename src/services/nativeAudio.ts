import { Channel, invoke } from '@tauri-apps/api/core';
import type { EqualizerSettings } from '../types';

export type NativeQueueEntry = {
  path: string; title?: string | null; artist?: string | null; album?: string | null;
  cover_path?: string | null; queueEntryId?: string;
};
export type NativeAudioSnapshot = {
  path?: string | null; queueEntryId?: string | null; position: number; duration: number;
  playing: boolean; ended: boolean; error?: string | null; frequencyData?: number[];
  entries?: NativeQueueEntry[]; repeat?: 'off' | 'one' | 'all';
  queueRevision?: number;
};
export type NativeQueueState = {
  entries: NativeQueueEntry[]; currentEntryId: string | null; repeat: 'off' | 'one' | 'all';
  playing: boolean; position: number; duration: number; queueRevision?: number;
};

export function nativeFilePath(path: string): string {
  if (!path.startsWith('file:')) return path;
  try { const url = new URL(path); return decodeURIComponent(url.pathname); } catch { return path; }
}
function normalizedEntries(entries: NativeQueueEntry[]): NativeQueueEntry[] {
  return entries.map((entry, index) => {
    const path = nativeFilePath(entry.path);
    return { path, queueEntryId: entry.queueEntryId ?? `${index}:${path}`,
      title: entry.title ?? path.split('/').pop()?.replace(/\.[^.]*$/, '') ?? '',
      artist: entry.artist ?? null, album: entry.album ?? null,
      cover_path: entry.cover_path ? nativeFilePath(entry.cover_path) : null };
  });
}

export function isNativeAndroid(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && /Android/i.test(navigator.userAgent);
}

/** Serialize commands so playlist edits cannot overtake a play/seek request.
 * A Channel receives the current native snapshot after returning from the
 * background; Media3 progresses the playlist without JavaScript timers. */
export class NativeAudioBridge {
  private ready: Promise<void> | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private channel: Channel<NativeAudioSnapshot> | null = null;
  private currentEntryId: string | null = null;
  private lastError = '';
  private wasEnded = false;
  private queueInitialized = false;
  private queueEntries: NativeQueueEntry[] | null = null;
  private queueRepeat: NativeQueueState['repeat'] = 'off';
  private queueSignature: string | null = null;
  snapshot: NativeAudioSnapshot = { position: 0, duration: 0, playing: false, ended: false };

  private readonly onState: (state: NativeAudioSnapshot, trackChanged: boolean, ended: boolean, queueChanged: boolean) => void;
  private readonly onError: (error: Error) => void;
  constructor(onState: (state: NativeAudioSnapshot, trackChanged: boolean, ended: boolean, queueChanged: boolean) => void,
    onError: (error: Error) => void) {
    this.onState = onState;
    this.onError = onError;
  }

  private accept = (state: NativeAudioSnapshot): void => {
    // A command reply may arrive after a newer channel event from Media3.
    if (state.queueRevision !== undefined && this.snapshot.queueRevision !== undefined && state.queueRevision < this.snapshot.queueRevision) return;
    const queueChanged = state.queueRevision !== undefined && state.queueRevision !== this.snapshot.queueRevision;
    const changed = !!state.path && (state.path !== this.snapshot.path || state.queueEntryId !== this.snapshot.queueEntryId);
    const ended = state.ended && !this.wasEnded;
    this.wasEnded = state.ended;
    this.snapshot = state;
    this.currentEntryId = state.queueEntryId ?? null;
    if (state.entries) {
      this.queueInitialized = true;
      this.queueEntries = normalizedEntries(state.entries);
      this.queueRepeat = state.repeat ?? 'off';
    } else if (queueChanged) this.queueEntries = null;
    this.queueSignature = this.queueEntries ? JSON.stringify([this.queueEntries, this.currentEntryId, this.queueRepeat]) : null;
    this.onState(state, changed, ended, queueChanged);
    if (state.error && state.error !== this.lastError) this.onError(new Error(state.error));
    this.lastError = state.error || '';
  };

  private initialize(): Promise<void> {
    if (!this.ready) {
      this.channel = new Channel<NativeAudioSnapshot>();
      this.channel.onmessage = this.accept;
      this.ready = invoke<void>('native_audio_subscribe', { onEvent: this.channel }).catch(error => {
        this.ready = null;
        throw error;
      });
    }
    return this.ready;
  }

  private command(payload: Record<string, unknown>): Promise<NativeAudioSnapshot> {
    const task = this.tail.catch(() => {}).then(async () => {
      await this.initialize();
      const result = await invoke<NativeAudioSnapshot>('native_audio_command', { payload });
      this.accept(result);
      return result;
    });
    this.tail = task;
    return task;
  }

  private send(payload: Record<string, unknown>): void {
    void this.command(payload).catch(error => this.onError(new Error(String(error))));
  }

  setQueue(entries: NativeQueueEntry[], currentEntryId: string | null, repeat: 'off' | 'one' | 'all'): void {
    // A recreated WebView initially has empty React state. Preserve the service
    // until the UI has hydrated its first real queue; later clears are explicit.
    if (!this.queueInitialized && entries.length === 0) return;
    this.queueInitialized = true;
    this.currentEntryId = currentEntryId;
    const normalized = normalizedEntries(entries);
    const signature = JSON.stringify([normalized, currentEntryId, repeat]);
    if (signature === this.queueSignature) return;
    this.queueEntries = normalized;
    this.queueRepeat = repeat;
    this.queueSignature = signature;
    void this.command({ action: 'queue', entries: normalized, currentEntryId, repeat }).catch(error => {
      if (this.queueSignature === signature) this.queueSignature = null;
      this.onError(new Error(String(error)));
    });
  }
  play(path: string): Promise<void> { return this.command({ action: 'play', path, currentEntryId: this.currentEntryId }).then(() => {}); }
  pause(): void { this.send({ action: 'pause' }); }
  resume(): Promise<void> { return this.command({ action: 'resume' }).then(() => {}); }
  seek(seconds: number): void { this.send({ action: 'seek', seconds }); }
  setVolume(volume: number): void { this.send({ action: 'volume', volume }); }
  setSettings(settings: EqualizerSettings): void { this.send({ action: 'settings', settings }); }
  stop(): void { this.send({ action: 'stop' }); }
  async restoreQueue(): Promise<NativeQueueState> {
    const result = await this.command({ action: 'snapshot' });
    return { entries: normalizedEntries(result.entries || []), currentEntryId: result.queueEntryId || null,
      repeat: result.repeat || 'off', playing: result.playing, position: result.position, duration: result.duration, queueRevision: result.queueRevision };
  }
  getFrequencyData(): Uint8Array { return Uint8Array.from(this.snapshot.frequencyData || Array(128).fill(0)); }
}
