export interface Track {
  id: number;
  path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  year: number | null;
  genre: string | null;
  duration: number | null;
  lyrics: string | null;
  cover_path: string | null;
  synced: boolean;
}

export interface Playlist {
  id: number;
  name: string;
  created_at: string | null;
  track_count: number;
}

export interface DeviceInfo {
  name: string;
  path: string;
}

export interface EqualizerSettings {
  enabled: boolean;
  bands: number[]; // 5 bands: 60Hz, 250Hz, 1kHz, 4kHz, 12kHz in dB (-12 to +12)
  normalize: boolean;
  normalizationIntensity?: number;
  quietGainDb?: number;
  loudReductionDb?: number;
  boost: boolean;
  preset: string;
}

export interface LrcLine {
  time: number; // in seconds
  text: string;
}

export type AccentTheme = 'cyberpunk' | 'emerald' | 'sunset' | 'sapphire';

export interface ThemeConfig {
  id: AccentTheme;
  name: string;
  primary: string;
  secondary: string;
  glow: string;
}

export interface DirEntryInfo {
  name: string;
  path: string;
  is_dir: boolean;
  audio_count: number;
  has_subdirs: boolean;
}

export interface QuickLocation {
  label: string;
  path: string;
  icon_type: string;
}

export interface DirListing {
  current_path: string;
  parent_path: string | null;
  entries: DirEntryInfo[];
  audio_count_here: number;
  quick_locations: QuickLocation[];
}

export interface DeviceTraceabilityInfo {
  device_id: string;
  device_name: string;
  track_id: number;
  track_title: string | null;
  track_artist: string | null;
  linked_at: string | null;
  last_synced_at: string | null;
}

export interface BacklogItemInfo {
  id: number;
  track_id: number;
  track_title: string | null;
  track_artist: string | null;
  device_id: string;
  device_name: string;
  created_at: string | null;
}
