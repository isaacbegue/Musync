import type { EqualizerSettings } from '../types';
import { adjustedNormalizationGain, normalizerControls, boostGain, canBuffer, createSafetyCurve, finiteClamp, MAX_DECODED_BYTES, MAX_ENCODED_BYTES, normalizationGain } from './audioDsp.ts';
import { isNativeAndroid, NativeAudioBridge, type NativeQueueEntry, type NativeQueueState } from './nativeAudio.ts';

export const EQ_FREQUENCIES = [60, 250, 1000, 4000, 12000];
export const EQ_PRESETS: Record<string, number[]> = {
  'Plano': [0, 0, 0, 0, 0], 'Rock': [4, 2, -1, 3, 5], 'Pop': [-1, 2, 4, 2, -1],
  'Bass Boost': [7, 4, 1, 0, 0], 'Vocal': [-2, 1, 5, 3, -1],
  'Electrónica': [5, 3, 0, 2, 4], 'Acústico': [3, 2, 1, 2, 3],
};

type PreparedTrack = { path: string; buffer: AudioBuffer; gain: number };
type ScheduledTrack = PreparedTrack & { source: AudioBufferSourceNode; startsAt: number };
const defaultSettings: EqualizerSettings = { enabled: false, bands: [0, 0, 0, 0, 0], normalize: false, boost: false, preset: 'Plano' };

/** Two-buffer playback with sample-clock scheduling; long/unsupported files stream.
 * Gapless depends on decoding support, accurate encoder padding, and the next
 * buffer being ready before the boundary. No crossfade is applied to the music.
 */
export class AudioEngine {
  private native: NativeAudioBridge | null = null;
  private audioCtx: AudioContext | null = null;
  private readonly audioElement: HTMLAudioElement;
  private inputNode: GainNode | null = null;
  private normalizationNode: GainNode | null = null;
  private normalizerNode: DynamicsCompressorNode | null = null;
  private filterNodes: BiquadFilterNode[] = [];
  private boostNode: GainNode | null = null;
  private masterGainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private currentVolume = 1;
  private settings: EqualizerSettings = { ...defaultSettings, bands: [...defaultSettings.bands] };
  private currentPath = '';
  private currentDuration: number | null | undefined;
  private mode: 'buffer' | 'stream' = 'stream';
  private playing = false;
  private activeBuffer: PreparedTrack | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private startedAt = 0;
  private offset = 0;
  private preparedNext: PreparedTrack | null = null;
  private scheduledNext: ScheduledTrack | null = null;
  private nextPath: string | null = null;
  private preloadAbort: AbortController | null = null;
  private playAbort: AbortController | null = null;
  private playRequest = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private onTimeUpdateCallback: ((time: number, duration: number) => void) | null = null;
  private onEndedCallback: (() => void) | null = null;
  private onTrackChangeCallback: ((path: string, queueEntryId?: string) => void) | null = null;
  private onQueueChangeCallback: (() => void) | null = null;
  private onErrorCallback: ((error: Error) => void) | null = null;
  private onPlaybackStateCallback: ((playing: boolean) => void) | null = null;
  public uiSoundsEnabled = true;

  constructor() {
    if (isNativeAndroid()) this.native = new NativeAudioBridge((state, changed, ended, queueChanged) => {
      this.currentPath = state.path || '';
      // Block React's outgoing queue effect before publishing track/progress changes.
      if (queueChanged) this.onQueueChangeCallback?.();
      if (changed && state.path) this.onTrackChangeCallback?.(state.path, state.queueEntryId || undefined);
      this.setPlaying(state.playing);
      this.onTimeUpdateCallback?.(state.position, state.duration);
      if (ended) this.onEndedCallback?.();
    }, error => this.onErrorCallback?.(error));
    this.audioElement = new Audio();
    this.audioElement.crossOrigin = 'anonymous';
    this.audioElement.preload = 'auto';
    this.audioElement.addEventListener('timeupdate', () => {
      if (this.mode === 'stream') this.emitProgress();
    });
    this.audioElement.addEventListener('loadedmetadata', () => {
      if (this.mode === 'stream') this.emitProgress();
    });
    this.audioElement.addEventListener('ended', () => {
      if (this.mode !== 'stream') return;
      this.setPlaying(false);
      this.onEndedCallback?.();
    });
    this.audioElement.addEventListener('error', () => {
      if (this.mode !== 'stream' || !this.playing) return;
      this.setPlaying(false);
      this.onErrorCallback?.(new Error(this.audioElement.error?.message || 'No se pudo leer o decodificar este archivo de audio.'));
    });
  }

  private initContext(): AudioContext {
    if (this.audioCtx) return this.audioCtx;
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) throw new Error('Este dispositivo no dispone de Web Audio.');
    // A fixed sample rate bounds decoded memory (stereo six minutes ≈121MiB).
    // The renderer resamples to the actual output device when needed.
    const ctx = new AudioContextClass({ sampleRate: 44100, latencyHint: 'playback' });
    this.audioCtx = ctx;
    this.inputNode = ctx.createGain();
    this.normalizationNode = ctx.createGain();
    this.normalizerNode = ctx.createDynamicsCompressor();
    this.normalizerNode.attack.value = 0.01;
    this.normalizerNode.release.value = 0.3;
    this.filterNodes = EQ_FREQUENCIES.map((frequency, index) => {
      const filter = ctx.createBiquadFilter();
      filter.type = index === 0 ? 'lowshelf' : index === 4 ? 'highshelf' : 'peaking';
      filter.frequency.value = frequency;
      filter.Q.value = 1;
      return filter;
    });
    this.boostNode = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0;
    limiter.release.value = 0.05;
    const guard = ctx.createWaveShaper();
    guard.curve = createSafetyCurve();
    // Avoid oversampling filter overshoot after the final sample guard.
    guard.oversample = 'none';
    this.masterGainNode = ctx.createGain();
    this.masterGainNode.gain.value = this.currentVolume;
    this.analyserNode = ctx.createAnalyser();
    this.analyserNode.fftSize = 256;
    this.analyserNode.smoothingTimeConstant = 0.8;
    // Reset pre-init element volume: master gain is the single volume control.
    this.audioElement.volume = 1;
    const mediaSource = ctx.createMediaElementSource(this.audioElement);
    mediaSource.connect(this.inputNode);
    const chain: AudioNode[] = [this.inputNode, this.normalizationNode, this.normalizerNode,
      ...this.filterNodes, this.boostNode, limiter, guard, this.masterGainNode, this.analyserNode, ctx.destination];
    for (let index = 0; index < chain.length - 1; index++) chain[index].connect(chain[index + 1]);
    this.applySettings();
    return ctx;
  }

  private getAudioSrc(path: string): string {
    return `http://127.0.0.1:4040/api/stream?path=${encodeURIComponent(path)}`;
  }

  private async decodeTrack(path: string, duration: number | null | undefined, signal: AbortSignal): Promise<PreparedTrack | null> {
    if (!canBuffer(duration)) return null;
    const response = await fetch(this.getAudioSrc(path), { signal });
    if (!response.ok) throw new Error(`No se pudo cargar el audio (${response.status}).`);
    const length = Number(response.headers.get('content-length'));
    if (length > MAX_ENCODED_BYTES) {
      await response.body?.cancel();
      return null;
    }
    // Do not trust Content-Length alone: chunked responses are bounded too.
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_ENCODED_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    if (signal.aborted) throw new DOMException('Reproducción reemplazada', 'AbortError');
    const bytes = new Uint8Array(total);
    let position = 0;
    for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
    const buffer = await this.initContext().decodeAudioData(bytes.buffer);
    if (signal.aborted) throw new DOMException('Reproducción reemplazada', 'AbortError');
    if (buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT > MAX_DECODED_BYTES) return null;
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
    return { path, buffer, gain: normalizationGain(channels) };
  }

  public async play(path: string, duration?: number | null): Promise<void> {
    if (!path) throw new Error('La canción no tiene una ruta válida.');
    if (this.native) return this.native.play(path);
    const request = ++this.playRequest;
    this.playAbort?.abort();
    this.playAbort = new AbortController();
    const signal = this.playAbort.signal;
    const cached = this.preparedNext?.path === path ? this.preparedNext : null;
    this.preloadAbort?.abort();
    this.preloadAbort = null;
    this.preparedNext = null;
    this.nextPath = null;
    this.stopSources();
    this.audioElement.pause();
    this.audioElement.removeAttribute('src');
    this.audioElement.load();
    this.activeBuffer = null;
    this.offset = 0;
    this.currentPath = path;
    this.currentDuration = duration;
    this.mode = 'stream';
    this.setPlaying(false);
    const ctx = this.initContext();
    if (ctx.state === 'suspended') await ctx.resume();
    let prepared: PreparedTrack | null = cached;
    try { prepared ??= await this.decodeTrack(path, duration, signal); }
    catch (error) {
      if (signal.aborted) throw error;
      // Streaming can still decode formats or sources rejected by decodeAudioData.
      console.info('[Musync Audio] Usando streaming:', error);
    }
    if (request !== this.playRequest || signal.aborted) throw new DOMException('Reproducción reemplazada', 'AbortError');
    if (prepared) {
      this.mode = 'buffer';
      this.activeBuffer = prepared;
      this.applySettings();
      this.startBuffer(0);
      this.setPlaying(true);
      this.scheduleNext();
    } else {
      this.mode = 'stream';
      this.applySettings();
      this.audioElement.src = this.getAudioSrc(path);
      await this.audioElement.play();
      if (request !== this.playRequest) throw new DOMException('Reproducción reemplazada', 'AbortError');
      this.setPlaying(true);
    }
    this.emitProgress();
  }

  /** Prepare just the next occurrence, including repeat-one of the same path. */
  public async preload(path: string | null, duration?: number | null): Promise<void> {
    if (this.native) return; // Media3 buffers subsequent queue entries itself.
    if (path === this.nextPath && (this.preparedNext || this.preloadAbort)) return;
    this.nextPath = path;
    this.preloadAbort?.abort();
    this.preloadAbort = null;
    this.cancelScheduledNext();
    this.preparedNext = null;
    if (!path || !canBuffer(duration)) return;
    const controller = new AbortController();
    this.preloadAbort = controller;
    try {
      // Repeating a track can share its immutable decoded data.
      const prepared = this.activeBuffer?.path === path ? this.activeBuffer : await this.decodeTrack(path, duration, controller.signal);
      if (controller.signal.aborted || path !== this.nextPath) return;
      this.preparedNext = prepared;
      this.scheduleNext();
    } catch (error) {
      if (!controller.signal.aborted) console.info('[Musync Audio] Precarga no disponible; la siguiente usará reproducción normal.', error);
    } finally {
      if (this.preloadAbort === controller) this.preloadAbort = null;
    }
  }

  private createBufferSource(track: PreparedTrack, startsAt: number, offset = 0): AudioBufferSourceNode {
    const ctx = this.initContext();
    const source = ctx.createBufferSource();
    source.buffer = track.buffer;
    source.connect(this.inputNode!);
    source.onended = () => this.bufferEnded(source);
    source.start(startsAt, offset);
    return source;
  }

  private startBuffer(offset: number): void {
    if (!this.activeBuffer) return;
    const ctx = this.initContext();
    this.offset = finiteClamp(offset, 0, this.activeBuffer.buffer.duration);
    this.startedAt = ctx.currentTime;
    this.currentSource = this.createBufferSource(this.activeBuffer, this.startedAt, this.offset);
  }

  private scheduleNext(): void {
    if (this.mode !== 'buffer' || !this.playing || !this.activeBuffer || !this.preparedNext || this.scheduledNext || !this.currentSource) return;
    const ctx = this.initContext();
    const startsAt = this.startedAt + this.activeBuffer.buffer.duration - this.offset;
    if (startsAt <= ctx.currentTime) return;
    const next = this.preparedNext;
    this.scheduledNext = { ...next, startsAt, source: this.createBufferSource(next, startsAt) };
    // Normalization must change on the same audio clock as the next source.
    if (this.normalizationNode && this.settings.normalize) this.normalizationNode.gain.setValueAtTime(adjustedNormalizationGain(next.gain, this.settings), startsAt);
  }

  private bufferEnded(source: AudioBufferSourceNode): void {
    if (source !== this.currentSource) return;
    source.disconnect();
    const next = this.scheduledNext;
    if (next) {
      this.currentSource = next.source;
      this.activeBuffer = { path: next.path, buffer: next.buffer, gain: next.gain };
      this.currentPath = next.path;
      this.currentDuration = next.buffer.duration;
      this.startedAt = next.startsAt;
      this.offset = 0;
      this.scheduledNext = null;
      this.preparedNext = null;
      this.nextPath = null;
      this.onTrackChangeCallback?.(next.path);
      this.emitProgress();
    } else {
      this.currentSource = null;
      this.offset = this.activeBuffer?.buffer.duration ?? 0;
      this.setPlaying(false);
      this.emitProgress();
      this.onEndedCallback?.();
    }
  }

  private cancelScheduledNext(): void {
    const next = this.scheduledNext;
    if (next) {
      next.source.onended = null;
      next.source.stop();
      next.source.disconnect();
      this.scheduledNext = null;
    }
    if (this.normalizationNode && this.audioCtx) {
      this.normalizationNode.gain.cancelScheduledValues(this.audioCtx.currentTime);
      this.normalizationNode.gain.setValueAtTime(this.settings.normalize ? adjustedNormalizationGain(this.activeBuffer?.gain ?? 1, this.settings) : 1, this.audioCtx.currentTime);
    }
  }

  private stopSources(): void {
    this.cancelScheduledNext();
    if (this.currentSource) {
      this.currentSource.onended = null;
      this.currentSource.stop();
      this.currentSource.disconnect();
      this.currentSource = null;
    }
  }

  private setPlaying(playing: boolean): void {
    this.playing = playing;
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
    if (playing && this.mode === 'buffer') this.ticker = setInterval(() => this.emitProgress(), 200);
    this.onPlaybackStateCallback?.(playing);
  }

  public pause(): void {
    if (this.native) { this.native.pause(); return; }
    // Also invalidate a play request still fetching/decoding the selected track.
    this.playRequest++;
    this.playAbort?.abort();
    if (this.mode === 'buffer') {
      this.offset = this.getPosition();
      this.stopSources();
    }
    this.audioElement.pause();
    this.setPlaying(false);
    this.emitProgress();
  }

  public async resume(): Promise<void> {
    if (this.native) return this.native.resume();
    const ctx = this.initContext();
    if (ctx.state === 'suspended') await ctx.resume();
    if (this.playing) return;
    if (this.mode === 'buffer' && this.activeBuffer) {
      this.startBuffer(this.offset >= this.activeBuffer.buffer.duration ? 0 : this.offset);
      this.setPlaying(true);
      this.scheduleNext();
    } else if (this.currentPath && !this.audioElement.getAttribute('src')) {
      await this.play(this.currentPath, this.currentDuration);
    } else {
      await this.audioElement.play();
      this.setPlaying(true);
    }
  }

  public seek(seconds: number): void {
    if (!Number.isFinite(seconds)) return;
    if (this.native) { this.native.seek(seconds); return; }
    const position = finiteClamp(seconds, 0, this.getDuration() || Infinity);
    if (this.mode === 'buffer') {
      this.stopSources();
      this.offset = position;
      if (this.playing) { this.startBuffer(position); this.scheduleNext(); }
    } else {
      try { this.audioElement.currentTime = position; }
      catch { /* Some media elements reject seek until metadata is available. */ }
    }
    this.emitProgress();
  }

  public getPosition(): number {
    if (this.native) return this.native.snapshot.position;
    if (this.mode === 'buffer') return Math.min(this.getDuration(), this.offset + (this.playing && this.audioCtx ? this.audioCtx.currentTime - this.startedAt : 0));
    return Number.isFinite(this.audioElement.currentTime) ? this.audioElement.currentTime : 0;
  }

  public getDuration(): number {
    if (this.native) return this.native.snapshot.duration;
    const duration = this.mode === 'buffer' ? this.activeBuffer?.buffer.duration : this.audioElement.duration;
    return duration && Number.isFinite(duration) ? duration : 0;
  }

  public getPlaybackMode(): 'buffer' | 'stream' | 'native' { return this.native ? 'native' : this.mode; }
  public isNative(): boolean { return this.native !== null; }
  public restoreNativeQueue(): Promise<NativeQueueState | null> {
    return this.native ? this.native.restoreQueue() : Promise.resolve(null);
  }
  public setQueue(entries: NativeQueueEntry[], currentEntryId: string | null, repeat: 'off' | 'one' | 'all'): void {
    this.native?.setQueue(entries, currentEntryId, repeat);
  }
  public getFrequencyData(): Uint8Array | null {
    if (this.native) return this.native.getFrequencyData();
    if (!this.analyserNode) return null;
    const data = new Uint8Array(this.analyserNode.frequencyBinCount);
    this.analyserNode.getByteFrequencyData(data);
    return data;
  }

  private emitProgress(): void { this.onTimeUpdateCallback?.(this.getPosition(), this.getDuration()); }

  public setVolume(volume: number): void {
    this.currentVolume = finiteClamp(volume, 0, 1, this.currentVolume);
    if (this.native) this.native.setVolume(this.currentVolume);
    if (this.masterGainNode && this.audioCtx) {
      this.masterGainNode.gain.cancelScheduledValues(this.audioCtx.currentTime);
      this.masterGainNode.gain.setTargetAtTime(this.currentVolume, this.audioCtx.currentTime, 0.005);
    }
  }

  public setEqualizerSettings(settings: EqualizerSettings): void {
    this.settings = { ...settings, ...normalizerControls(settings), bands: EQ_FREQUENCIES.map((_, index) => finiteClamp(settings.bands[index], -12, 12, 0)) };
    if (this.native) { this.native.setSettings(this.settings); return; }
    // Settings may load before the first user gesture. Do not create/resume audio.
    if (this.audioCtx) this.applySettings();
  }

  private applySettings(): void {
    const ctx = this.audioCtx;
    if (!ctx || !this.normalizerNode || !this.normalizationNode || !this.boostNode) return;
    this.filterNodes.forEach((filter, index) => filter.gain.setTargetAtTime(this.settings.enabled ? this.settings.bands[index] : 0, ctx.currentTime, 0.015));
    this.normalizationNode.gain.cancelScheduledValues(ctx.currentTime);
    this.normalizationNode.gain.setValueAtTime(this.settings.normalize && this.mode === 'buffer' ? adjustedNormalizationGain(this.activeBuffer?.gain ?? 1, this.settings) : 1, ctx.currentTime);
    if (this.scheduledNext) this.normalizationNode.gain.setValueAtTime(this.settings.normalize ? adjustedNormalizationGain(this.scheduledNext.gain, this.settings) : 1, this.scheduledNext.startsAt);
    // Streaming has no full-track RMS analysis: use gentle dynamic compression.
    const controls = normalizerControls(this.settings);
    const amount = controls.normalizationIntensity / 100;
    const dynamic = this.settings.normalize && amount > 0;
    if (dynamic && this.mode === 'stream') this.normalizationNode.gain.setValueAtTime(Math.pow(10, controls.quietGainDb * amount / 20), ctx.currentTime);
    this.normalizerNode.threshold.value = dynamic ? -controls.loudReductionDb : 0;
    this.normalizerNode.knee.value = dynamic ? 18 : 0;
    this.normalizerNode.ratio.value = dynamic ? 1 + 5 * amount * controls.loudReductionDb / 24 : 1;
    this.boostNode.gain.setTargetAtTime(boostGain(this.settings.normalize, this.settings.boost), ctx.currentTime, 0.015);
  }

  public getAnalyser(): AnalyserNode | null {
    // Visualizers can render before playback without waking the audio hardware.
    return this.analyserNode;
  }

  public onTimeUpdate(callback: (time: number, duration: number) => void): () => void {
    this.onTimeUpdateCallback = callback;
    return () => { if (this.onTimeUpdateCallback === callback) this.onTimeUpdateCallback = null; };
  }
  public onEnded(callback: () => void): () => void {
    this.onEndedCallback = callback;
    return () => { if (this.onEndedCallback === callback) this.onEndedCallback = null; };
  }
  public onTrackChange(callback: (path: string, queueEntryId?: string) => void): () => void {
    this.onTrackChangeCallback = callback;
    return () => { if (this.onTrackChangeCallback === callback) this.onTrackChangeCallback = null; };
  }
  public onQueueChange(callback: () => void): () => void {
    this.onQueueChangeCallback = callback;
    return () => { if (this.onQueueChangeCallback === callback) this.onQueueChangeCallback = null; };
  }
  public onError(callback: (error: Error) => void): () => void {
    this.onErrorCallback = callback;
    return () => { if (this.onErrorCallback === callback) this.onErrorCallback = null; };
  }
  public onPlaybackStateChange(callback: (playing: boolean) => void): () => void {
    this.onPlaybackStateCallback = callback;
    return () => { if (this.onPlaybackStateCallback === callback) this.onPlaybackStateCallback = null; };
  }

  public playUiSound(type: 'click' | 'toggle' | 'tab'): void {
    if (!this.uiSoundsEnabled) return;
    try {
      const ctx = this.initContext();
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.connect(gain);
      // The music's volume and mute also apply to interface sounds.
      gain.connect(this.masterGainNode!);
      const now = ctx.currentTime;
      const duration = type === 'toggle' ? 0.06 : 0.04;
      oscillator.type = type === 'toggle' ? 'triangle' : 'sine';
      oscillator.frequency.setValueAtTime(type === 'click' ? 800 : 450, now);
      oscillator.frequency.exponentialRampToValueAtTime(type === 'click' ? 300 : 750, now + duration);
      gain.gain.setValueAtTime(0.035, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(now);
      oscillator.stop(now + duration);
    } catch { /* UI sound effects are optional. */ }
  }

  public dispose(): void {
    this.native?.stop();
    this.pause();
    this.preloadAbort?.abort();
    this.preparedNext = null;
    this.activeBuffer = null;
    this.audioElement.removeAttribute('src');
    this.audioElement.load();
    void this.audioCtx?.close();
    this.audioCtx = null;
  }
}

export const audioEngine = new AudioEngine();
