import { isNativeAndroid } from './nativeAudio.ts';

export interface MediaSessionHandlers {
  play: () => void;
  pause: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  stop?: () => void;
}

export class MusyncMediaSession {
  private actions: MediaSessionAction[] = [];
  private position = 0;
  private duration = 0;

  private get session(): MediaSession | undefined {
    return typeof navigator === 'undefined' || isNativeAndroid() ? undefined : navigator.mediaSession;
  }

  public setHandlers(handlers: MediaSessionHandlers): void {
    if (!this.session) return;
    const callbacks: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
      play: handlers.play,
      pause: handlers.pause,
      nexttrack: handlers.next,
      previoustrack: handlers.previous,
      stop: handlers.stop ?? handlers.pause,
      seekto: ({ seekTime }) => {
        if (seekTime !== undefined && Number.isFinite(seekTime)) handlers.seek(this.clampPosition(seekTime));
      },
      seekbackward: ({ seekOffset }) => handlers.seek(this.clampPosition(this.position - (seekOffset ?? 10))),
      seekforward: ({ seekOffset }) => handlers.seek(this.clampPosition(this.position + (seekOffset ?? 10))),
    };
    for (const [action, callback] of Object.entries(callbacks)) {
      try {
        this.session.setActionHandler(action as MediaSessionAction, callback);
        if (!this.actions.includes(action as MediaSessionAction)) this.actions.push(action as MediaSessionAction);
      } catch { /* WebViews may expose only a subset of Media Session actions. */ }
    }
  }

  private clampPosition(value: number): number {
    return Math.max(0, Math.min(this.duration || Infinity, value));
  }

  public setTrack(track: { title?: string | null; artist?: string | null; album?: string | null; cover_path?: string | null } | null): void {
    if (!this.session || typeof MediaMetadata === 'undefined') return;
    if (!track) {
      this.session.metadata = null;
      return;
    }
    let artwork: MediaImage[] = [];
    if (track.cover_path) {
      try {
        const src = `http://127.0.0.1:4040/api/cover?path=${encodeURIComponent(track.cover_path)}`;
        artwork = [{ src }];
      } catch { /* Missing cover must never prevent transport controls. */ }
    }
    this.session.metadata = new MediaMetadata({
      title: track.title || 'Sin título', artist: track.artist || 'Artista desconocido',
      album: track.album || '', artwork,
    });
  }

  public setPlaybackState(playing: boolean): void {
    if (this.session) this.session.playbackState = playing ? 'playing' : 'paused';
  }

  public setPosition(position: number, duration: number): void {
    this.duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    this.position = Number.isFinite(position) ? this.clampPosition(position) : 0;
    if (!this.session?.setPositionState) return;
    try {
      this.session.setPositionState(this.duration ? { duration: this.duration, position: this.position, playbackRate: 1 } : undefined);
    } catch { /* Incomplete implementations should not interrupt playback. */ }
  }

  public clear(): void {
    const session = this.session;
    if (!session) return;
    for (const action of this.actions) {
      try { session.setActionHandler(action, null); } catch { /* Unsupported action. */ }
    }
    this.actions = [];
    session.metadata = null;
    session.playbackState = 'none';
    this.setPosition(0, 0);
  }
}

export const mediaSession = new MusyncMediaSession();
