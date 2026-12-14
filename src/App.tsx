import { useState, useEffect, useMemo, useRef } from "react";
import { 
  Library, ListMusic, Smartphone, Settings2, Shuffle,
  SkipBack, Play, Pause, SkipForward, Repeat, Volume2, VolumeX,
  ListOrdered, GripVertical, Search, Check, Square, CheckSquare, ChevronRight, 
  Image as ImageIcon, MoreVertical, FileText, Music, RefreshCw, X, DownloadCloud, 
  Zap, Sliders, Info, AudioLines, Trash2, FolderOpen,
  Sparkles, CheckCircle2, AlertCircle, ArrowUpDown, Laptop
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { motion, AnimatePresence, MotionConfig } from "framer-motion";
import { DragDropContext, Droppable, Draggable, DropResult } from "@hello-pangea/dnd";

import { restoreQueueSnapshot, saveQueueSnapshot } from "./services/queuePersistence";
import { QueueEntry, initialQueue, insertQueue, moveQueue, nextEntry, shuffled, trimHistory } from "./services/queue";
import { Track, Playlist, DeviceInfo, EqualizerSettings, AccentTheme, DeviceTraceabilityInfo, BacklogItemInfo } from "./types";
import { MetadataEditor } from "./components/MetadataEditor";
import { BatchMetadataModal } from "./components/BatchMetadataModal";
import { DownloadsView } from "./components/DownloadsView";
import { mediaSession } from "./services/mediaSession";
import { audioEngine } from "./services/audioEngine";
import { nativeFilePath, type NativeQueueState } from './services/nativeAudio';
import { Visualizer } from "./components/Visualizer";
import { EqualizerModal } from "./components/EqualizerModal";
import { PlaylistsView } from "./components/PlaylistsView";
import { DeviceSyncModal } from "./components/DeviceSyncModal";
import { SettingsView } from "./components/SettingsView";
import { FolderPickerModal } from "./components/FolderPickerModal";
import { getCoverUrl, handleCoverError } from "./utils/covers";
import { isTrackDataComplete } from "./utils/trackStatus";
import "./App.css";

function formatBytes(bytes: number): string {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

type ViewType = 'canciones' | 'artistas' | 'albumes' | 'año' | 'generos';
type SortDirection = 'asc' | 'desc';
interface SortRule { key: keyof Track; direction: SortDirection; }

function nativeQueueEntries(native: NativeQueueState, tracks: Track[]): QueueEntry[] {
  const byPath = new Map(tracks.map(track => [nativeFilePath(track.path), track]));
  return native.entries.map((entry, index) => {
    const path = nativeFilePath(entry.path);
    const known = byPath.get(path);
    const externalId = Number(entry.queueEntryId?.match(/^track:(\d+)$/)?.[1]);
    return {
      ...(known ?? { id: Number.isSafeInteger(externalId) && externalId > 0 ? externalId : -index - 1,
        year: null, genre: null, duration: null, lyrics: null, synced: false }),
      path, title: known ? known.title : entry.title ?? null,
      artist: known ? known.artist : entry.artist ?? null,
      album: known ? known.album : entry.album ?? null,
      cover_path: known ? known.cover_path : entry.cover_path ? nativeFilePath(entry.cover_path) : null,
      queueId: entry.queueEntryId ?? `native-restored-${index}`,
    };
  });
}

const THEME_STYLES: Record<AccentTheme, { cyan: string; purple: string; blue: string }> = {
  cyberpunk: { cyan: "#00ffff", purple: "#b200ff", blue: "#0066ff" },
  emerald: { cyan: "#00ff88", purple: "#00bfff", blue: "#0099ff" },
  sunset: { cyan: "#ffaa00", purple: "#ff0077", blue: "#ff4400" },
  sapphire: { cyan: "#00d4ff", purple: "#7000ff", blue: "#0044ff" },
};

function App() {
  const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  const defaultDir = isAndroid ? "/storage/emulated/0/Music" : /Windows|Macintosh/i.test(navigator.userAgent) ? "" : "/mnt/datos/Música";

  const [activeTab, setActiveTab] = useState("library");
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(() => { const value = Number(localStorage.getItem("volume") ?? .85); return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : .85; });
  const [isMuted, setIsMuted] = useState(false);
  const [library, setLibrary] = useState<Track[]>([]);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const currentQueueRef = useRef(queue);
  currentQueueRef.current = queue;
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null);
  const [shuffleEnabled, setShuffleEnabled] = useState(false);
  const [queueHydrated, setQueueHydrated] = useState(false);
  const [transitionSerial, setTransitionSerial] = useState(0);
  const unshuffledOrder = useRef<string[]>([]);
  const [duration, setDuration] = useState(0);
  const [isScanning, setIsScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState("");
  const scanBusy = useRef(false);
  const playbackRequest = useRef(0);
  const queueReady = useRef(false);
  const nativeSync = useRef({ pending: false, dirty: false, blocked: false, alive: true, queueEdits: 0 });
  const syncNativeQueue = useRef<() => void>(() => {});
  const live = useRef<{ ended: () => void; command: (action: string, value?: any) => void; refresh: () => void; openFile: (path: string) => void }>({ ended: () => {}, command: () => {}, refresh: () => {}, openFile: () => {} });
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>('off');

  const [searchQuery, setSearchQuery] = useState("");
  const [currentView, setCurrentView] = useState<ViewType>('canciones');
  const [sortRules, setSortRules] = useState<SortRule[]>([]);
  const [showSortModal, setShowSortModal] = useState(false);
  const [deviceTraceability, setDeviceTraceability] = useState<DeviceTraceabilityInfo[]>([]);
  const [syncBacklog, setSyncBacklog] = useState<BacklogItemInfo[]>([]);
  const [isCleaningFolders, setIsCleaningFolders] = useState(false);
  const [isValidatingSync, setIsValidatingSync] = useState(false);
  const [validationProgress, setValidationProgress] = useState<{
    active: boolean;
    current: number;
    total: number;
    trackTitle: string;
    percent: number;
    phase: string;
    syncedCount: number;
    bytesCopied?: number;
    bytesTotal?: number;
  }>({
    active: false,
    current: 0,
    total: 0,
    trackTitle: '',
    percent: 0,
    phase: '',
    syncedCount: 0,
    bytesCopied: 0,
    bytesTotal: 0,
  });
  
  // Multi-Selection
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const selectionModeActive = isSelectionMode || selectedIds.size > 0;
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(null);
  
  const [navPath, setNavPath] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);
  const [musicDir, setMusicDir] = useState(() => {
    const saved = localStorage.getItem("musicDir");
    if (isAndroid && (!saved || saved === "/mnt/datos/Música")) {
      return "/storage/emulated/0/Music";
    }
    return saved || defaultDir;
  });
  const [showDirModal, setShowDirModal] = useState(false);
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [dirModalInput, setDirModalInput] = useState(musicDir);
  const [hasAutoScanned, setHasAutoScanned] = useState(false);

  // Device & Playlists States
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [activeDevice, setActiveDevice] = useState<DeviceInfo | null>(null);
  const autoSyncedDevicesRef = useRef<Set<string>>(new Set());
  const isAutoSyncingRef = useRef<boolean>(false);
  const syncMarks = useRef<{ path: string | null; ids: Set<number> }>({ path: null, ids: new Set() });
  const syncSequence = useRef(0);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState<number | null>(null);
  const [playlistSubmenuOpen, setPlaylistSubmenuOpen] = useState<number | null>(null);
  const [mobileContextTrack, setMobileContextTrack] = useState<Track | null>(null);
  const [metadataTrack, setMetadataTrack] = useState<Track | null>(null);
  const [trackToDelete, setTrackToDelete] = useState<Track | null>(null);
  const [selectedTracksToDelete, setSelectedTracksToDelete] = useState<Track[] | null>(null);
  const [isDeletingTrack, setIsDeletingTrack] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isLyricsFetching, setIsLyricsFetching] = useState(false);
  const [lyricsFilter, setLyricsFilter] = useState<'all' | 'with_lyrics' | 'without_lyrics'>('all');

  const tracksWithLyricsCount = useMemo(() => {
    return library.filter(t => !!t.lyrics && t.lyrics.trim().length > 0).length;
  }, [library]);

  const [metadataFilter, setMetadataFilter] = useState<'all' | 'incomplete' | 'complete'>('all');
  const [isBatchEnrichOpen, setIsBatchEnrichOpen] = useState(false);

  const completeTracksCount = useMemo(() => {
    return library.filter(isTrackDataComplete).length;
  }, [library]);
  const incompleteTracksCount = library.length - completeTracksCount;

  // Modals & Panels
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [queueWidth, setQueueWidth] = useState(340);
  const [isVisualizerOpen, setIsVisualizerOpen] = useState(false);
  const [isEqOpen, setIsEqOpen] = useState(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  
  // Customization & UI Sounds
  const [activeTheme, setActiveTheme] = useState<AccentTheme>(
    (localStorage.getItem("theme") as AccentTheme) || "cyberpunk"
  );
  const [animationsEnabled, setAnimationsEnabled] = useState(localStorage.getItem("animations") !== "false");
  const [uiSounds, setUiSounds] = useState(localStorage.getItem("uiSounds") !== "false");

  // Notices from local actions and external controls
  const [notice, setNotice] = useState<string | null>(null);

  // Equalizer settings
  const [eqSettings, setEqSettings] = useState<EqualizerSettings>(() => {
    try { const saved = JSON.parse(localStorage.getItem("equalizer") || "null"); if (saved && Array.isArray(saved.bands) && saved.bands.length === 5) return saved; } catch {}
    return {
    enabled: true,
    bands: [0, 0, 0, 0, 0],
    normalize: false,
    boost: false,
    preset: "Plano",
  }; });

  const resizerRef = useRef<HTMLDivElement>(null);
  

  // Drag resizer for Queue Panel
  useEffect(() => {
    const resizer = resizerRef.current;
    if (!resizer) return;
    let isResizing = false;
    const onMouseDown = () => { isResizing = true; };
    const onMouseUp = () => { isResizing = false; };
    const onMouseMove = (e: MouseEvent) => {
      if (isResizing) {
        const newWidth = e.clientX;
        setQueueWidth(Math.max(260, Math.min(newWidth, 600)));
      }
    };
    resizer.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      resizer.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [isQueueOpen]);

  useEffect(() => { document.documentElement.dataset.animations = animationsEnabled ? "on" : "off"; localStorage.setItem("animations", String(animationsEnabled)); }, [animationsEnabled]);

  // Apply Theme CSS variables
  useEffect(() => {
    const theme = THEME_STYLES[activeTheme];
    if (theme) {
      document.documentElement.style.setProperty("--neon-cyan", theme.cyan);
      document.documentElement.style.setProperty("--neon-purple", theme.purple);
      document.documentElement.style.setProperty("--neon-blue", theme.blue);
      localStorage.setItem("theme", activeTheme);
    }
  }, [activeTheme]);

  const fetchLibrary = async () => {
    try {
      const tracks = await invoke<Track[]>("get_library");
      const ids = new Set(tracks.map(t => t.id));
      const byId = new Map(tracks.map(t => [t.id, t]));
      const available = tracks.map(track => ({ ...track, synced: syncMarks.current.path === activeDevice?.path && syncMarks.current.ids.has(track.id) }));
      // Native snapshot callbacks may resolve before React commits this render.
      libraryRef.current = available;
      setLibrary(available);
      setSelectedIds(previous => new Set([...previous].filter(id => ids.has(id))));
      setQueue(previous => previous.filter(t => ids.has(t.id)).map(t => ({ ...byId.get(t.id)!, queueId: t.queueId })));
      if (currentTrack && !ids.has(currentTrack.id)) {
        const index = queue.findIndex(t => t.queueId === currentQueueId);
        const next = queue.slice(index + 1).find(t => ids.has(t.id));
        if (next) void handlePlayTrack(next);
        else { handlePause(); setCurrentTrack(null); setCurrentQueueId(null); setProgress(0); }
      } else if (currentTrack) {
        const updated = byId.get(currentTrack.id);
        if (updated) setCurrentTrack(updated);
      }

      return tracks;
    } catch (e) {
      console.error(e);
      return [];
    }
  };

  const loadPlaylists = async () => {
    try {
      const list = await invoke<Playlist[]>("get_playlists");
      setPlaylists(list);
    } catch (e) {
      console.error(e);
    }
  };

  const isSyncSortAvailable = Boolean(activeDevice !== null || library.some(t => t.synced));

  const SORT_OPTIONS: { id: string; label: string; rules: SortRule[] }[] = useMemo(() => [
    ...(isSyncSortAvailable ? [
      { id: 'synced-desc', label: 'Sincronizadas primero (Palomeadas)', rules: [{ key: 'synced' as keyof Track, direction: 'desc' as SortDirection }, { key: 'title' as keyof Track, direction: 'asc' as SortDirection }] },
      { id: 'synced-asc', label: 'No sincronizadas primero', rules: [{ key: 'synced' as keyof Track, direction: 'asc' as SortDirection }, { key: 'title' as keyof Track, direction: 'asc' as SortDirection }] },
    ] : []),
    { id: 'title-asc', label: 'Título (A - Z)', rules: [{ key: 'title', direction: 'asc' }] },
    { id: 'title-desc', label: 'Título (Z - A)', rules: [{ key: 'title', direction: 'desc' }] },
    { id: 'artist-asc', label: 'Artista (A - Z)', rules: [{ key: 'artist', direction: 'asc' }, { key: 'album', direction: 'asc' }, { key: 'title', direction: 'asc' }] },
    { id: 'artist-desc', label: 'Artista (Z - A)', rules: [{ key: 'artist', direction: 'desc' }, { key: 'album', direction: 'asc' }, { key: 'title', direction: 'asc' }] },
    { id: 'album-asc', label: 'Álbum (A - Z)', rules: [{ key: 'album', direction: 'asc' }, { key: 'title', direction: 'asc' }] },
    { id: 'album-desc', label: 'Álbum (Z - A)', rules: [{ key: 'album', direction: 'desc' }, { key: 'title', direction: 'asc' }] },
    { id: 'year-desc', label: 'Año (Más recientes primero)', rules: [{ key: 'year', direction: 'desc' }, { key: 'title', direction: 'asc' }] },
    { id: 'year-asc', label: 'Año (Más antiguos primero)', rules: [{ key: 'year', direction: 'asc' }, { key: 'title', direction: 'asc' }] },
    { id: 'genre-asc', label: 'Género (A - Z)', rules: [{ key: 'genre', direction: 'asc' }, { key: 'title', direction: 'asc' }] },
    { id: 'duration-desc', label: 'Duración (Más largas)', rules: [{ key: 'duration', direction: 'desc' }] },
    { id: 'duration-asc', label: 'Duración (Más cortas)', rules: [{ key: 'duration', direction: 'asc' }] },
  ], [isSyncSortAvailable]);

  const currentSortLabel = useMemo(() => {
    if (sortRules.length === 0) return 'Título (A-Z)';
    const primary = sortRules[0];
    if (primary.key === 'synced') return primary.direction === 'desc' ? 'Sincronizadas' : 'No sincronizadas';
    if (primary.key === 'title') return primary.direction === 'asc' ? 'Título (A-Z)' : 'Título (Z-A)';
    if (primary.key === 'artist') return primary.direction === 'asc' ? 'Artista (A-Z)' : 'Artista (Z-A)';
    if (primary.key === 'album') return primary.direction === 'asc' ? 'Álbum (A-Z)' : 'Álbum (Z-A)';
    if (primary.key === 'year') return primary.direction === 'asc' ? 'Año (Antiguo)' : 'Año (Reciente)';
    if (primary.key === 'genre') return primary.direction === 'asc' ? 'Género (A-Z)' : 'Género (Z-A)';
    if (primary.key === 'duration') return primary.direction === 'asc' ? 'Duración (Corta)' : 'Duración (Larga)';
    return `${String(primary.key)} (${primary.direction})`;
  }, [sortRules]);

  const loadTraceabilityAndBacklog = async () => {
    try {
      const [traces, backlog] = await Promise.all([
        invoke<DeviceTraceabilityInfo[]>("get_device_traceability"),
        invoke<BacklogItemInfo[]>("get_sync_backlog")
      ]);
      setDeviceTraceability(traces);
      setSyncBacklog(backlog);
    } catch (e) {
      console.error("Error cargando trazabilidad / backlog:", e);
    }
  };

  const loadDevices = async () => {
    try {
      const detected = await invoke<DeviceInfo[]>("get_connected_devices");
      setDevices(detected);
      setActiveDevice(previous => detected.find(d => d.path === previous?.path) ?? detected[0] ?? null);

      // Prune disconnected devices from auto-synced set
      const currentPaths = new Set(detected.map(d => d.path));
      for (const p of autoSyncedDevicesRef.current) {
        if (!currentPaths.has(p)) {
          autoSyncedDevicesRef.current.delete(p);
        }
      }

      // Only auto-validate devices that have newly connected and not yet synced
      const pendingDevices = detected.filter(d => !autoSyncedDevicesRef.current.has(d.path));
      if (pendingDevices.length > 0 && !isAutoSyncingRef.current) {
        isAutoSyncingRef.current = true;
        for (const d of pendingDevices) {
          autoSyncedDevicesRef.current.add(d.path);
          try {
            await invoke("auto_sync_device", { devicePath: d.path });
          } catch (err) {
            console.warn("Auto sync error:", d.name, err);
          }
        }
        isAutoSyncingRef.current = false;
      }
      await loadTraceabilityAndBacklog();
    } catch (e) {
      console.error(e);
    }
  };

  const handleCleanDeviceFolders = async () => {
    if (!activeDevice || isCleaningFolders) return;
    setIsCleaningFolders(true);
    try {
      const count = await invoke<number>("clean_device_empty_directories", { devicePath: activeDevice.path });
      audioEngine.playUiSound("click");
      setNotice(count > 0 ? `Se eliminaron ${count} carpetas vacías / residuos del dispositivo.` : "No se encontraron carpetas vacías en el dispositivo.");
    } catch (err) {
      console.error(err);
      setNotice(`Error al limpiar carpetas: ${err}`);
    } finally {
      setIsCleaningFolders(false);
    }
  };

  const applyNativeQueue = (native: NativeQueueState, tracks = libraryRef.current) => {
    const restored = nativeQueueEntries(native, tracks);
    const replaced = restored.map(t => t.queueId).join("\n") !== currentQueueRef.current.map(t => t.queueId).join("\n");
    currentQueueRef.current = restored;
    setQueue(restored); setCurrentQueueId(native.currentEntryId); setRepeatMode(native.repeat);
    setCurrentTrack(restored.find(track => track.queueId === native.currentEntryId) ?? null);
    setProgress(native.position); setDuration(native.duration); setIsPlaying(native.playing);
    if (replaced) setShuffleEnabled(false);
    unshuffledOrder.current = restored.map(track => track.queueId);
  };
  syncNativeQueue.current = () => {
    if (!audioEngine.isNative() || !nativeSync.current.alive) return;
    const sync = nativeSync.current;
    if (!queueReady.current || sync.pending) { sync.dirty = true; return; }
    sync.pending = true; sync.blocked = true;
    void (async () => {
      let recovered = false;
      try {
        do {
          sync.dirty = false;
          const request = playbackRequest.current;
          const edits = sync.queueEdits;
          const native = await audioEngine.restoreNativeQueue();
          if (!sync.alive) return;
          // An explicit queue edit wins over an older read. Release the gate so
          // React can send that edit, then its native revision will be observed.
          if (edits !== sync.queueEdits) { recovered = true; break; }
          // Pause/play/seek may have overtaken the snapshot. Read once more after
          // those serialized native commands instead of restoring stale playback.
          if (request !== playbackRequest.current) { sync.dirty = true; continue; }
          if (native && !sync.dirty) { applyNativeQueue(native); recovered = true; }
        } while (sync.dirty && sync.alive);
      } catch (error) { if (sync.alive) setNotice(`No se pudo recuperar la sesión de audio: ${error}`); }
      finally {
        sync.pending = false;
        // A failed read leaves React's queue untrusted. Keep it from overwriting
        // the assistant's queue until recovery or another explicit local edit.
        sync.blocked = !recovered;
        if (sync.alive && recovered) setTransitionSerial(previous => previous + 1);
      }
    })();
  };
  const editQueue = (value: React.SetStateAction<QueueEntry[]>) => {
    nativeSync.current.queueEdits += 1;
    if (!nativeSync.current.pending) nativeSync.current.blocked = false;
    playbackRequest.current += 1;
    setQueue(value);
  };

  useEffect(() => { localStorage.setItem("volume", String(volume)); }, [volume]);
  useEffect(() => { if (activeTab === "library") void loadPlaylists(); }, [activeTab]);

  // Main Initializer
  useEffect(() => {
    nativeSync.current.alive = true;
    audioEngine.uiSoundsEnabled = uiSounds;
    audioEngine.setVolume(volume);

    let cancelled = false;
    const initialPlayRequest = playbackRequest.current;
    fetchLibrary().then(async tracks => {
      let restored = restoreQueueSnapshot(tracks);
      if (audioEngine.isNative()) {
        try {
          const native = await audioEngine.restoreNativeQueue();
          if (native?.entries.length) {
            const restoredEntries = nativeQueueEntries(native, tracks);
            restored = { queue: restoredEntries, currentQueueId: native.currentEntryId, repeatMode: native.repeat, shuffleEnabled: restored?.shuffleEnabled ?? false };
            if (!cancelled && playbackRequest.current === initialPlayRequest) { setProgress(native.position); setDuration(native.duration); setIsPlaying(native.playing); }
          }
        } catch (error) { if (!cancelled) setNotice(`No se pudo recuperar la sesión de audio: ${error}`); }
      }
      if (cancelled) return;
      if (playbackRequest.current !== initialPlayRequest) { queueReady.current = true; setQueueHydrated(true); return; }
      if (restored) {
        setQueue(restored.queue); setCurrentQueueId(restored.currentQueueId); setRepeatMode(restored.repeatMode); setShuffleEnabled(restored.shuffleEnabled);
        const current = restored.queue.find(t => t.queueId === restored.currentQueueId) ?? null;
        setCurrentTrack(current);
        if (!audioEngine.isNative()) setDuration(current?.duration ?? 0);
        unshuffledOrder.current = restored.queue.map(t => t.queueId);
      }
      queueReady.current = true; setQueueHydrated(true);
      if (nativeSync.current.dirty) syncNativeQueue.current();
      if (!musicDir) {
        try { const path = await invoke<string>("get_default_music_directory"); setMusicDir(path); setDirModalInput(path); localStorage.setItem("musicDir", path); void handleScan(path); }
        catch { setScanMessage("Elige una carpeta para importar tu música."); }
        return;
      }
      if (musicDir && !hasAutoScanned) {
        setHasAutoScanned(true);
        handleScan(musicDir);
      }
    });

    loadDevices();
    loadPlaylists();

    // Audio Engine time listener
    audioEngine.onTimeUpdate((current, total) => {
      setProgress(current);
      if (Number.isFinite(total)) setDuration(total);
    });

    audioEngine.onEnded(() => {
      if (!nativeSync.current.blocked) live.current.ended();
    });

    // Tauri Rust events
    const unlistenLyrics = listen("lyrics_progress", () => {
      live.current.refresh();
    });

    const unlistenLibUpdate = listen("library_updated", () => {
      live.current.refresh();
    });

    // Remote Commands from Local HTTP API Server (AI Assistant)
    const unlistenRemote = listen<{ action: string; value?: any; query?: string }>("remote_command", (event) => {
      const cmd = event.payload;
      live.current.command(cmd.action, cmd.query ?? cmd.value ?? (cmd as any).seconds);
    });

    const unlistenSyncWarning = listen<string>("metadata_sync_warning", event => setNotice(event.payload));
    const unlistenBackup = listen<{ backup_path: string }>("metadata_file_saved", event => setNotice(`Copia original guardada: ${event.payload.backup_path}`));
    const unlistenBacklog = listen("sync_backlog_updated", () => {
      void loadTraceabilityAndBacklog();
    });

    // Abrir archivos de audio externos (CLI args o Single Instance)
    invoke<string | null>("get_initial_open_file").then(initialFile => {
      if (initialFile) {
        live.current.openFile(initialFile);
      }
    }).catch(console.error);

    const unlistenOpenFile = listen<string>("open-file", (event) => {
      if (event.payload) {
        live.current.openFile(event.payload);
      }
    });

    const unlistenValidation = listen<{
      current: number;
      total: number;
      track_title: string;
      percent: number;
      phase: string;
      synced_count: number;
    }>("device_validation_progress", (event) => {
      const payload = event.payload;
      const isDone = payload.phase === "completed";
      setValidationProgress({
        active: !isDone,
        current: payload.current,
        total: payload.total,
        trackTitle: payload.track_title,
        percent: Math.min(100, Math.round(payload.percent)),
        phase: payload.phase,
        syncedCount: payload.synced_count,
        bytesCopied: 0,
        bytesTotal: 0,
      });

      if (isDone) {
        setTimeout(() => {
          setValidationProgress(prev => ({ ...prev, active: false }));
        }, 2000);
      }
    });

    const unlistenTransfer = listen<{
      current_track: number;
      total_tracks: number;
      track_title: string;
      bytes_copied: number;
      bytes_total: number;
      track_percent: number;
      overall_percent: number;
      phase: string;
    }>("device_transfer_progress", (event) => {
      const payload = event.payload;
      const isDone = payload.phase === "done";
      setValidationProgress({
        active: !isDone,
        current: payload.current_track,
        total: payload.total_tracks,
        trackTitle: payload.track_title,
        percent: Math.min(100, Math.round(payload.overall_percent)),
        phase: payload.phase,
        syncedCount: 0,
        bytesCopied: payload.bytes_copied,
        bytesTotal: payload.bytes_total,
      });

      if (isDone) {
        audioEngine.playUiSound("toggle");
        setNotice("Transferencia finalizada con éxito.");
        setTimeout(() => {
          setValidationProgress(prev => ({ ...prev, active: false }));
        }, 3000);
      }
    });

    const deviceTimer = window.setInterval(loadDevices, 10000);
    const recoverNative = () => { if (document.visibilityState === 'visible') syncNativeQueue.current(); };
    window.addEventListener('focus', recoverNative);
    document.addEventListener('visibilitychange', recoverNative);

    return () => {
      cancelled = true;
      nativeSync.current.alive = false;
      window.removeEventListener('focus', recoverNative);
      document.removeEventListener('visibilitychange', recoverNative);
      clearInterval(deviceTimer);
      unlistenLyrics.then(f => f()).catch(() => {});
      unlistenLibUpdate.then(f => f()).catch(() => {});
      unlistenRemote.then(f => f()).catch(() => {});
      unlistenSyncWarning.then(f => f()).catch(() => {});
      unlistenBackup.then(f => f()).catch(() => {});
      unlistenBacklog.then(f => f()).catch(() => {});
      unlistenOpenFile.then(f => f()).catch(() => {});
      unlistenValidation.then(f => f()).catch(() => {});
      unlistenTransfer.then(f => f()).catch(() => {});
    };
  }, []);

  const handleScan = async (path = musicDir) => {
    if (scanBusy.current) return;
    if (!path.trim()) { setShowFolderPicker(true); return; }
    scanBusy.current = true;
    setIsScanning(true);
    setScanMessage(`Analizando ${path}…`);
    try {
      const result = await invoke<{ scanned: number; imported: number; metadata_errors: number; warnings: string[] }>("scan_music", { path });
      await fetchLibrary();
      setScanMessage(`${result.imported} canciones detectadas. ${result.metadata_errors ? `${result.metadata_errors} archivos con metadatos incompletos.` : ''}${result.warnings?.length ? ` ${result.warnings.slice(0, 2).join(' · ')}` : ''}`);
    } catch (error) {
      setScanMessage(`No se pudo analizar la carpeta: ${error}`);
    } finally { setIsScanning(false); scanBusy.current = false; }
  };

  useEffect(() => {
    if (!isAndroid || library.length || !musicDir) return;
    let timer: ReturnType<typeof setTimeout>;
    const retryAfterPermission = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') timer = setTimeout(() => { void handleScan(musicDir); }, 350);
    };
    window.addEventListener('focus', retryAfterPermission);
    document.addEventListener('visibilitychange', retryAfterPermission);
    return () => { clearTimeout(timer); window.removeEventListener('focus', retryAfterPermission); document.removeEventListener('visibilitychange', retryAfterPermission); };
  }, [isAndroid, library.length, musicDir]);

  const selectDirectory = async () => {
    (document.activeElement as HTMLElement)?.blur();
    if (isAndroid) {
      setShowFolderPicker(true);
      return;
    }
    try {
      const selected = await open({ directory: true, multiple: false });
      if (selected && typeof selected === 'string') {
        setMusicDir(selected);
        setDirModalInput(selected);
        localStorage.setItem("musicDir", selected);
        handleScan(selected);
      }
    } catch (e) {
      console.warn("Diálogo nativo no disponible, abriendo explorador integrado:", e);
      setShowFolderPicker(true);
    }
  };

  const handleFolderChosen = (chosenPath: string) => {
    setMusicDir(chosenPath);
    setDirModalInput(chosenPath);
    localStorage.setItem("musicDir", chosenPath);
    handleScan(chosenPath);
    setShowFolderPicker(false);
    setShowDirModal(false);
  };

  // Queue entries have their own identity, even when the same song occurs twice.
  const handlePlayTrack = async (track: Track, newQueueSlice?: Track[]) => {
    const request = ++playbackRequest.current;
    nativeSync.current.queueEdits += 1;
    let entry: QueueEntry;
    let playbackQueue = queue;
    if (newQueueSlice || !("queueId" in track)) {
      const source = newQueueSlice ?? filteredAndSortedTracks;
      const start = Math.max(0, source.findIndex(t => t.id === track.id));
      let created = initialQueue(source, start);
      if (!created.length || created[0].id !== track.id) created = initialQueue([track]);
      unshuffledOrder.current = created.map(t => t.queueId);
      if (shuffleEnabled) created = [created[0], ...shuffled(created.slice(1))];
      setQueue(created);
      playbackQueue = created;
      entry = created[0];
      setIsQueueOpen(true);
    } else entry = track as QueueEntry;
    setCurrentTrack(entry);
    setCurrentQueueId(entry.queueId);
    setProgress(0);
    setDuration(entry.duration ?? 0);
    try {
      audioEngine.setQueue(playbackQueue.map(t => ({ ...t, queueEntryId: t.queueId })), entry.queueId, repeatMode);
      await audioEngine.play(entry.path, entry.duration);
      if (request === playbackRequest.current) setIsPlaying(true);
    } catch (error) {
      if (request === playbackRequest.current) {
        setIsPlaying(false);
        setNotice(`No se pudo reproducir: ${error}`);
      }
    }
  };

  const handleOpenExternalFile = async (filePath: string) => {
    try {
      const track = await invoke<Track>("open_audio_file", { filePath });
      if (track) {
        await fetchLibrary();
        await handlePlayTrack(track, [track]);
      }
    } catch (error) {
      console.error("Error al abrir archivo de audio externo:", error);
      setNotice(`No se pudo abrir el archivo de audio: ${error}`);
    }
  };

  const handlePause = () => { ++playbackRequest.current; audioEngine.pause(); setIsPlaying(false); };
  const handleResume = async () => {
    if (!currentTrack) {
      if (filteredAndSortedTracks.length) await handlePlayTrack(filteredAndSortedTracks[0], filteredAndSortedTracks);
      return;
    }
    if (audioEngine.getDuration() <= 0 || (duration > 0 && progress >= duration - .05)) {
      await handlePlayTrack(queue.find(t => t.queueId === currentQueueId) ?? currentTrack);
      return;
    }
    const request = ++playbackRequest.current;
    try { await audioEngine.resume(); if (request === playbackRequest.current) setIsPlaying(true); }
    catch (error) { setIsPlaying(false); setNotice(`No se pudo reanudar: ${error}`); }
  };
  const handlePlayPause = () => {
    if (isPlaying) handlePause(); else void handleResume();
    audioEngine.playUiSound("click");
  };
  const handleNext = () => {
    const next = nextEntry(queue, currentQueueId, repeatMode);
    if (next) void handlePlayTrack(next); else handlePause();
  };
  const handlePrev = () => {
    if (progress > 3) { ++playbackRequest.current; audioEngine.seek(0); setProgress(0); return; }
    const index = queue.findIndex(t => t.queueId === currentQueueId);
    const previous = queue[index - 1] ?? (repeatMode === 'all' ? queue[queue.length - 1] : queue[0]);
    if (previous) void handlePlayTrack(previous);
  };
  const handleTrackEnd = () => {
    const next = nextEntry(queue, currentQueueId, repeatMode, true);
    if (next) void handlePlayTrack(next); else { setIsPlaying(false); }
  };
  const handleSearchAndPlay = (query: string) => {
    const q = query.toLocaleLowerCase();
    const index = library.findIndex(t => [t.title,t.artist,t.album].some(v => v?.toLocaleLowerCase().includes(q)));
    if (index >= 0) void handlePlayTrack(library[index], library.slice(index));
    else setNotice(`No se encontró: "${query}"`);
  };
  const handleQuickMix = () => {
    const mix = shuffled(filteredAndSortedTracks).slice(0, 150);
    if (mix.length) { void handlePlayTrack(mix[0], mix); audioEngine.playUiSound("click"); }
  };
  const toggleShuffle = () => {
    const index = queue.findIndex(t => t.queueId === currentQueueId);
    const history = queue.slice(0, index + 1);
    const future = queue.slice(index + 1);
    if (!shuffleEnabled) {
      unshuffledOrder.current = queue.map(t => t.queueId);
      editQueue([...history, ...shuffled(future)]);
    } else {
      const positions = new Map(unshuffledOrder.current.map((id, i) => [id, i]));
      editQueue([...history, ...future.sort((a,b) => (positions.get(a.queueId) ?? Infinity) - (positions.get(b.queueId) ?? Infinity))]);
    }
    setShuffleEnabled(!shuffleEnabled);
  };

  const toggleRepeat = () => {
    nativeSync.current.queueEdits += 1;
    if (!nativeSync.current.pending) nativeSync.current.blocked = false;
    playbackRequest.current += 1;
    if (repeatMode === 'off') setRepeatMode('all');
    else if (repeatMode === 'all') setRepeatMode('one');
    else setRepeatMode('off');
    audioEngine.playUiSound("toggle");
  };

  const toggleMute = () => {
    if (isMuted) {
      setIsMuted(false);
      audioEngine.setVolume(volume);
    } else {
      setIsMuted(true);
      audioEngine.setVolume(0);
    }
    audioEngine.playUiSound("toggle");
  };

  const addTracks = (tracks: Track[], mode: 'next' | 'end' | 'between') => {
    editQueue(previous => insertQueue(previous, currentQueueId, tracks, mode));
    setDropdownOpen(null);
    setIsQueueOpen(true);
    audioEngine.playUiSound("click");
  };
  const handlePlayNext = (track: Track) => addTracks([track], 'next');
  const handleAddToEnd = (track: Track) => addTracks([track], 'end');
  const handleAddInBetween = (track: Track) => addTracks([track], 'between');
  const handleRemoveFromQueue = (index: number, event: React.MouseEvent) => {
    event.stopPropagation();
    const remaining = queue.filter((_, i) => i !== index);
    editQueue(remaining);
    if (queue[index].queueId === currentQueueId) {
      const next = remaining[index] ?? (repeatMode === 'all' ? remaining[0] : undefined);
      if (next) void handlePlayTrack(next);
      else { handlePause(); setCurrentTrack(null); setCurrentQueueId(null); setProgress(0); }
    }
  };

  const handleAddTrackToPlaylist = async (playlistId: number, trackId: number) => {
    try {
      await invoke("add_to_playlist", { playlistId, trackId });
      setDropdownOpen(null);
      setPlaylistSubmenuOpen(null);
      loadPlaylists();
      audioEngine.playUiSound("toggle");
    } catch (e) {
      console.error(e);
    }
  };

  const addSelected = (mode: 'next' | 'end' | 'between') => {
    addTracks(library.filter(t => selectedIds.has(t.id)), mode);
    setSelectedIds(new Set());
  };
  const handleMassPlayNext = () => addSelected('next');
  const handleMassPlayLast = () => addSelected('end');
  const handleMassRandomInsert = () => addSelected('between');

  const searchMissingLyrics = async () => {
    if (isLyricsFetching) return;
    setIsLyricsFetching(true);
    setNotice('Buscando letras faltantes…');
    try {
      const count = await invoke<number>('fetch_missing_lyrics');
      setNotice(`${count} letras encontradas`);
      await fetchLibrary();
    } catch (error) { setNotice(String(error)); }
    finally { setIsLyricsFetching(false); }
  };

  const searchTrackLyrics = async (track: Track) => {
    if ((library.find(item => item.id === track.id) ?? track).lyrics?.trim()) {
      setNotice('Esta canción ya tiene letra');
      return;
    }
    if (isLyricsFetching) return;
    setIsLyricsFetching(true);
    setNotice('Buscando la letra de esta canción…');
    try {
      const found = await invoke<boolean>('fetch_track_lyrics', { trackId: track.id });
      setNotice(found ? 'Letra encontrada' : 'No se encontró letra para esta canción');
      await fetchLibrary();
    } catch (error) { setNotice(String(error)); }
    finally { setIsLyricsFetching(false); }
  };

  const enrichTrack = async (track: Track) => {
    setNotice('Buscando datos, portada y letra…');
    try {
      const changed = await invoke<boolean>('enrich_track_metadata', { trackId: track.id });
      setNotice(changed ? 'Datos, portada o letra actualizados' : 'No hubo coincidencia segura. Usa Editar información para revisar candidatos.');
      await fetchLibrary();
    } catch (error) { setNotice(String(error)); }
  };

  useEffect(() => { if (!trackToDelete && !selectedTracksToDelete) setDeleteError(null); }, [trackToDelete, selectedTracksToDelete]);

  const isTrackSyncedWithActiveDevice = (track: Track | null): boolean => {
    if (!track || !activeDevice) return false;
    return Boolean(
      track.synced || 
      syncMarks.current.ids.has(track.id) || 
      deviceTraceability.some(link => link.track_id === track.id && (link.device_name === activeDevice.name || link.device_id.includes(activeDevice.name)))
    );
  };

  // Deletion Handlers
  const handleConfirmDeleteSingle = async (deleteFromDeviceToo: boolean = false) => {
    if (!trackToDelete) return;
    setDeleteError(null);
    setIsDeletingTrack(true);
    try {
      if (deleteFromDeviceToo && activeDevice) {
        try {
          await invoke("delete_from_device", { 
            trackPath: trackToDelete.path, 
            devicePath: activeDevice.path 
          });
        } catch (devErr) {
          console.warn("No se pudo eliminar del dispositivo:", devErr);
        }
      }

      await invoke("delete_local_track", { 
        trackId: trackToDelete.id, 
        trackPath: trackToDelete.path 
      });
      audioEngine.playUiSound("click");

      if (currentTrack?.id === trackToDelete.id) {
        const index = queue.findIndex(t => t.queueId === currentQueueId);
        const next = queue.slice(index + 1).find(t => t.id !== trackToDelete.id);
        if (next) void handlePlayTrack(next);
        else { handlePause(); setCurrentTrack(null); setCurrentQueueId(null); }
      }

      setLibrary(prev => prev.filter(t => t.id !== trackToDelete.id));
      editQueue(prev => prev.filter(t => t.id !== trackToDelete.id));
      setSelectedIds(prev => {
        const next = new Set(prev);
        next.delete(trackToDelete.id);
        return next;
      });
      setTrackToDelete(null);
      void loadTraceabilityAndBacklog();
    } catch (err) {
      console.error("Error al eliminar archivo:", err);
      setDeleteError('No se pudo eliminar el archivo. ' + String(err));
      await fetchLibrary();
      if (!libraryRef.current.some(track => track.id === trackToDelete.id)) {
        setTrackToDelete(null);
        setNotice(String(err));
      }
    } finally {
      setIsDeletingTrack(false);
    }
  };

  const handleConfirmDeleteBatch = async (deleteFromDeviceToo: boolean = false) => {
    if (!selectedTracksToDelete || selectedTracksToDelete.length === 0) return;
    setDeleteError(null);
    setIsDeletingTrack(true);
    try {
      if (deleteFromDeviceToo && activeDevice) {
        for (const t of selectedTracksToDelete) {
          if (isTrackSyncedWithActiveDevice(t)) {
            try {
              await invoke("delete_from_device", { 
                trackPath: t.path, 
                devicePath: activeDevice.path 
              });
            } catch (devErr) {
              console.warn("No se pudo eliminar del dispositivo:", devErr);
            }
          }
        }
      }

      const payload = selectedTracksToDelete.map(t => [t.id, t.path]);
      await invoke("delete_local_tracks", { tracks: payload });
      audioEngine.playUiSound("click");

      const deletedIds = new Set(selectedTracksToDelete.map(t => t.id));
      if (currentTrack && deletedIds.has(currentTrack.id)) {
        const index = queue.findIndex(t => t.queueId === currentQueueId);
        const next = queue.slice(index + 1).find(t => !deletedIds.has(t.id));
        if (next) void handlePlayTrack(next);
        else { handlePause(); setCurrentTrack(null); setCurrentQueueId(null); }
      }

      setLibrary(prev => prev.filter(t => !deletedIds.has(t.id)));
      editQueue(prev => prev.filter(t => !deletedIds.has(t.id)));
      setSelectedIds(new Set());
      setSelectedTracksToDelete(null);
      void loadTraceabilityAndBacklog();
    } catch (err) {
      console.error("Error al eliminar archivos seleccionados:", err);
      setDeleteError('No se pudieron eliminar todos los archivos. ' + String(err));
      await fetchLibrary();
      const remaining = selectedTracksToDelete.filter(track => libraryRef.current.some(available => available.id === track.id));
      setSelectedTracksToDelete(remaining.length ? remaining : null);
      if (!remaining.length) setNotice(String(err));
    } finally {
      setIsDeletingTrack(false);
    }
  };

  // Filtering & Sorting (Full 5 Views support: Canciones, Artistas, Álbumes, Año, Géneros)
  const filteredAndSortedTracks = useMemo(() => {
    let tracks = library;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      tracks = tracks.filter(t => 
        t.title?.toLowerCase().includes(q) || 
        t.artist?.toLowerCase().includes(q) || 
        t.album?.toLowerCase().includes(q) ||
        t.genre?.toLowerCase().includes(q)
      );
    }
    
    // Drill-down filtering for Artistas, Álbumes, Año y Géneros
    if (navPath.length > 0) {
      if (currentView === 'artistas') tracks = tracks.filter(t => (t.artist || 'Desconocido') === navPath[0]);
      if (currentView === 'albumes') tracks = tracks.filter(t => (t.album || 'Desconocido') === navPath[0]);
      if (currentView === 'año') tracks = tracks.filter(t => (t.year?.toString() || 'Desconocido') === navPath[0]);
      if (currentView === 'generos') tracks = tracks.filter(t => (t.genre || 'Desconocido') === navPath[0]);
    }

    // Lyrics status filtering
    if (lyricsFilter === 'with_lyrics') {
      tracks = tracks.filter(t => !!t.lyrics && t.lyrics.trim().length > 0);
    } else if (lyricsFilter === 'without_lyrics') {
      tracks = tracks.filter(t => !t.lyrics || t.lyrics.trim().length === 0);
    }

    // Metadata completeness filtering
    if (metadataFilter === 'incomplete') {
      tracks = tracks.filter(t => !isTrackDataComplete(t));
    } else if (metadataFilter === 'complete') {
      tracks = tracks.filter(t => isTrackDataComplete(t));
    }

    if (sortRules.length === 0) return tracks;
    
    return [...tracks].sort((a, b) => {
      for (const rule of sortRules) {
        if (rule.key === 'synced') {
          const syncA = Boolean(a.synced);
          const syncB = Boolean(b.synced);
          if (syncA !== syncB) {
            const cmp = syncA ? 1 : -1;
            return rule.direction === 'asc' ? cmp : -cmp;
          }
          continue;
        }

        const valA = a[rule.key];
        const valB = b[rule.key];
        if (valA === valB) continue;
        if (valA === null || valA === undefined) return 1;
        if (valB === null || valB === undefined) return -1;
        
        let cmp = 0;
        if (typeof valA === 'string' || typeof valB === 'string') {
          const strA = (valA ?? (rule.key === 'title' ? a.path.split('/').pop() : '')).toString();
          const strB = (valB ?? (rule.key === 'title' ? b.path.split('/').pop() : '')).toString();
          cmp = strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' });
        } else {
          cmp = valA > valB ? 1 : -1;
        }
        if (cmp !== 0) {
          return rule.direction === 'asc' ? cmp : -cmp;
        }
      }
      return 0;
    });
  }, [library, searchQuery, sortRules, currentView, navPath, lyricsFilter, metadataFilter]);

  // Grouping for non-table views
  const groupedData = useMemo(() => {
    if (currentView === 'canciones') return [];
    const groups = new Map<string, Track[]>();
    filteredAndSortedTracks.forEach(t => {
      let key = "Desconocido";
      if (currentView === 'artistas' && t.artist) key = t.artist;
      if (currentView === 'albumes' && t.album) key = t.album;
      if (currentView === 'año' && t.year) key = t.year.toString();
      if (currentView === 'generos' && t.genre) key = t.genre;
      
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(t);
    });
    return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredAndSortedTracks, currentView]);

  const formatTime = (secs: number | null | undefined) => {
    if (!secs || isNaN(secs) || !isFinite(secs)) return "0:00";
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  // Handle Multi-sort
  const handleSort = (key: keyof Track) => {
    setSortRules(prev => {
      const existingIndex = prev.findIndex(r => r.key === key);
      if (existingIndex > -1) {
        const existing = prev[existingIndex];
        if (key === 'synced') {
          if (existing.direction === 'desc') {
            const next = [...prev];
            next[existingIndex] = { key, direction: 'asc' };
            return next;
          } else {
            return prev.filter(r => r.key !== key);
          }
        } else {
          if (existing.direction === 'asc') {
            const next = [...prev];
            next[existingIndex] = { key, direction: 'desc' };
            return next;
          } else {
            return prev.filter(r => r.key !== key);
          }
        }
      } else {
        const initialDirection: SortDirection = key === 'synced' ? 'desc' : 'asc';
        return [{ key, direction: initialDirection }, ...prev.filter(r => r.key !== key)];
      }
    });
    audioEngine.playUiSound("click");
  };

  const getSortIcon = (key: keyof Track) => {
    const rule = sortRules.find(r => r.key === key);
    if (!rule) return null;
    return (
      <span style={{ marginLeft: '4px', color: 'var(--neon-cyan)', fontSize: '10px' }}>
        {rule.direction === 'asc' ? '▲' : '▼'}
      </span>
    );
  };

  useEffect(() => { setLastSelectedIndex(null); }, [searchQuery, currentView, navPath, sortRules, lyricsFilter, metadataFilter]);
  const handleRowClick = (track: Track, index: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      const newSet = new Set(selectedIds);
      if (newSet.has(track.id)) newSet.delete(track.id);
      else newSet.add(track.id);
      setSelectedIds(newSet);
      setLastSelectedIndex(index);
    } else if (e.shiftKey && lastSelectedIndex !== null) {
      const start = Math.min(lastSelectedIndex, index);
      const end = Math.max(lastSelectedIndex, index);
      const newSelected = new Set(selectedIds);
      for(let i = start; i <= Math.min(end, filteredAndSortedTracks.length - 1); i++) {
        newSelected.add(filteredAndSortedTracks[i].id);
      }
      setSelectedIds(newSelected);
      setLastSelectedIndex(index);
    } else {
      handlePlayTrack(track, filteredAndSortedTracks.slice(index));
      setSelectedIds(new Set([track.id]));
      setLastSelectedIndex(index);
    }
  };

  const toggleTrackSelection = (id: number) => {
    const newSet = new Set(selectedIds);
    if (newSet.has(id)) newSet.delete(id);
    else newSet.add(id);
    setSelectedIds(newSet);
  };

  const toggleSelectAll = () => {
    const allSelected = filteredAndSortedTracks.every(track => selectedIds.has(track.id));
    setSelectedIds(previous => {
      const next = new Set(previous);
      for (const track of filteredAndSortedTracks) { if (allSelected) next.delete(track.id); else next.add(track.id); }
      return next;
    });
  };

  const onDragEnd = (result: DropResult) => {
    if (!result.destination) return;
    editQueue(moveQueue(queue, result.source.index, result.destination.index));
  };

  useEffect(() => {
    if (queueHydrated) saveQueueSnapshot({ queue, currentQueueId, repeatMode, shuffleEnabled });
  }, [queue, currentQueueId, repeatMode, shuffleEnabled, queueHydrated]);
  const automaticNext = useRef<QueueEntry | undefined>(undefined);
  automaticNext.current = nextEntry(queue, currentQueueId, repeatMode, true);
  useEffect(() => {
    if (!queueHydrated || nativeSync.current.blocked) return;
    audioEngine.setQueue(queue.map(t => ({ ...t, queueEntryId: t.queueId })), currentQueueId, repeatMode);
    const next = nextEntry(queue, currentQueueId, repeatMode, true);
    void audioEngine.preload(currentTrack ? next?.path ?? null : null, next?.duration).catch(() => {});
  }, [queue, currentQueueId, repeatMode, currentTrack?.id, transitionSerial, queueHydrated]);
  useEffect(() => {
    const unsubscribeQueue = audioEngine.onQueueChange(() => syncNativeQueue.current());
    audioEngine.onTrackChange((path, queueEntryId) => {
      if (audioEngine.isNative() && nativeSync.current.blocked) { syncNativeQueue.current(); return; }
      const next = queueEntryId ? currentQueueRef.current.find(t => t.queueId === queueEntryId) : automaticNext.current;
      if (audioEngine.isNative() && (!next || nativeFilePath(next.path) !== nativeFilePath(path))) { syncNativeQueue.current(); return; }
      setTransitionSerial(previous => previous + 1);
      if (next && nativeFilePath(next.path) === nativeFilePath(path)) { setCurrentTrack(next); setCurrentQueueId(next.queueId); setProgress(0); setDuration(next.duration ?? 0); if (!audioEngine.isNative()) setIsPlaying(true); }
    });
    audioEngine.onError(error => { setIsPlaying(false); setNotice(`Audio: ${error.message}`); });
    audioEngine.onPlaybackStateChange(setIsPlaying);
    mediaSession.setHandlers({ play: () => live.current.command('play'), pause: () => live.current.command('pause'), next: () => live.current.command('next'), previous: () => live.current.command('previous'), seek: seconds => live.current.command('seek', seconds) });
    return () => { unsubscribeQueue(); mediaSession.clear(); };
  }, []);
  useEffect(() => { audioEngine.setEqualizerSettings(eqSettings); localStorage.setItem('equalizer', JSON.stringify(eqSettings)); }, [eqSettings]);
  useEffect(() => { mediaSession.setTrack(currentTrack); }, [currentTrack]);
  useEffect(() => {
    const timer = setTimeout(() => {
      void invoke('update_playback_status', { status: { playing: isPlaying, track_id: currentTrack?.id ?? null, title: currentTrack?.title ?? null, artist: currentTrack?.artist ?? null, position: progress, duration, volume: isMuted ? 0 : volume, queue_length: queue.length } }).catch(() => {});
    }, 150);
    return () => clearTimeout(timer);
  }, [isPlaying, currentTrack, Math.floor(progress), duration, volume, isMuted, queue.length]);
  useEffect(() => { mediaSession.setPlaybackState(isPlaying); }, [isPlaying]);
  useEffect(() => { mediaSession.setPosition(progress, duration); }, [progress, duration]);
  live.current = {
    ended: handleTrackEnd,
    refresh: () => { void fetchLibrary(); void loadPlaylists(); },
    openFile: (path: string) => { void handleOpenExternalFile(path); },
    command: (action, value) => {
      if (action === 'play') void handleResume();
      else if (action === 'pause') handlePause();
      else if (action === 'toggle') handlePlayPause();
      else if (action === 'next') handleNext();
      else if (action === 'previous') handlePrev();
      else if (action === 'shuffle') toggleShuffle();
      else if (action === 'search_play' && typeof value === 'string') handleSearchAndPlay(value);
      else if (action === 'volume_delta' && Number.isFinite(value)) { const v = Math.max(0,Math.min(1,volume+value)); setVolume(v); setIsMuted(false); audioEngine.setVolume(v); }
      else if (action === 'volume' && Number.isFinite(value)) { const v = Math.max(0,Math.min(1,value)); setVolume(v); setIsMuted(false); audioEngine.setVolume(v); }
      else if (action === 'seek' && Number.isFinite(value)) { const time = Math.max(0, Math.min(duration, value)); ++playbackRequest.current; setProgress(time); audioEngine.seek(time); }
    },
  };
  useEffect(() => {
    if (currentQueueId) setQueue(previous => trimHistory(previous, currentQueueId, repeatMode));
  }, [currentQueueId, repeatMode]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const handleValidateSync = async (notify = true) => {
    if (!activeDevice || isValidatingSync) return;
    setIsValidatingSync(true);
    const sequence = ++syncSequence.current;
    try {
      const ids = await invoke<number[]>('check_device_synced_tracks', { devicePath: activeDevice.path });
      if (sequence !== syncSequence.current) return;
      syncMarks.current = { path: activeDevice.path, ids: new Set(ids) };
      await fetchLibrary();
      await loadTraceabilityAndBacklog();
      if (notify) {
        audioEngine.playUiSound("toggle");
        setNotice(`Validación completada: ${ids.length} canciones coinciden exactamente con ${activeDevice.name} y están sincronizadas.`);
      }
    } catch (error) {
      if (sequence !== syncSequence.current) return;
      setNotice(`Error al validar sincronización: ${error}`);
    } finally {
      setIsValidatingSync(false);
    }
  };

  const refreshDeviceSync = async () => {
    const sequence = ++syncSequence.current;
    if (!activeDevice) {
      syncMarks.current = { path: null, ids: new Set() };
      setLibrary(previous => previous.map(t => ({ ...t, synced: false })));
      return;
    }
    const path = activeDevice.path;
    try {
      const ids = await invoke<number[]>('check_device_synced_tracks', { devicePath: path });
      if (sequence !== syncSequence.current) return;
      syncMarks.current = { path, ids: new Set(ids) };
      await fetchLibrary();
    } catch (error) {
      if (sequence !== syncSequence.current) return;
      syncMarks.current = { path, ids: new Set() };
      setLibrary(previous => previous.map(t => ({ ...t, synced: false })));
      setNotice(`No se pudo leer el dispositivo: ${error}`);
      await fetchLibrary();
    }
  };
  useEffect(() => {
    syncMarks.current = { path: activeDevice?.path ?? null, ids: new Set() };
    setLibrary(previous => previous.map(t => ({ ...t, synced: false })));
    void refreshDeviceSync();
    return () => { ++syncSequence.current; };
  }, [activeDevice?.path]);

  return (
    <MotionConfig reducedMotion={animationsEnabled ? "user" : "always"}><div className="app-container" onClick={() => { setDropdownOpen(null); setPlaylistSubmenuOpen(null); }}>
      {/* Avisos */}
      {notice && (
        <div className="app-notice">
          <Info size={16} color="var(--neon-cyan)" /> {notice}
        </div>
      )}

      {/* Barra de progreso global de validación / sincronización de dispositivo */}
      <AnimatePresence>
        {validationProgress.active && (
          <motion.div
            className="device-validation-banner"
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.2 }}
          >
            <div className="validation-banner-content">
              <div className="validation-banner-icon">
                <RefreshCw size={18} className="spin" color="var(--neon-cyan)" />
              </div>
              <div className="validation-banner-info">
                <div className="validation-banner-text">
                  <span className="validation-title">
                    {validationProgress.phase === 'scanning' ? 'Escaneando dispositivo...' :
                     validationProgress.phase === 'transferring' ? 'Transfiriendo canciones:' :
                     validationProgress.phase === 'reconciling' ? 'Actualizando metadatos:' :
                     validationProgress.phase === 'completed' ? 'Validación completada:' :
                     validationProgress.phase === 'done' ? 'Transferencia completada:' :
                     'Reconociendo canciones:'}
                  </span>
                  <span className="validation-detail">
                    {validationProgress.total > 0 ? ` [${validationProgress.current}/${validationProgress.total}] ` : ' '}
                    {validationProgress.trackTitle}
                    {validationProgress.phase === 'transferring' && validationProgress.bytesTotal && validationProgress.bytesTotal > 0
                      ? ` (${formatBytes(validationProgress.bytesCopied || 0)} / ${formatBytes(validationProgress.bytesTotal)})`
                      : ''}
                  </span>
                </div>
                <div className="validation-progress-track">
                  <div
                    className="validation-progress-fill"
                    style={{ width: `${validationProgress.percent}%` }}
                  />
                </div>
              </div>
              <div className="validation-banner-badge">
                {validationProgress.percent}%
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile Top Header */}
      <header className="mobile-header">
        <div className="mobile-header-brand">
          <img src="/icon.png" alt="Musync" />
          <h1>Musync</h1>
        </div>
        <div className="mobile-header-actions">
          <button 
            onClick={handleQuickMix}
            className="btn-quickmix"
            style={{ padding: "6px 10px", fontSize: "12px" }}
            title="Mix Rápido Aleatorio"
          >
            <Zap size={14} /> Mix
          </button>
          {activeTab === 'library' && (
            <button
              onClick={() => {
                setDirModalInput(musicDir);
                setShowDirModal(true);
                audioEngine.playUiSound("click");
              }}
              style={{
                background: "rgba(255,255,255,0.06)",
                border: "1px solid var(--border-glass)",
                borderRadius: "8px",
                color: "var(--neon-cyan)",
                padding: "6px 8px",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "4px",
                fontSize: "12px",
                fontWeight: 600
              }}
              title="Configurar Directorio de Música"
            >
              <FolderOpen size={15} /> Carpeta
            </button>
          )}
        </div>
      </header>

      {/* Sidebar */}
      <aside className="sidebar">
        <motion.div initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '36px' }}>
          <img src="/icon.png" alt="Musync" style={{ width: '32px', height: '32px', borderRadius: '8px' }} />
          <h1 style={{ margin: 0, fontSize: '26px' }}>Musync</h1>
        </motion.div>
        
        <div className="nav-menu">
          {[
            { id: 'library', label: 'Biblioteca', icon: <Library size={19} /> },
            { id: 'playlists', label: 'Listas', icon: <ListMusic size={19} /> },
            { id: 'devices', label: 'Dispositivos', icon: <Smartphone size={19} /> },
            { id: 'downloads', label: 'Explorar', icon: <DownloadCloud size={19} /> },
            { id: 'settings', label: 'Ajustes', icon: <Settings2 size={19} /> },
          ].map((item) => (
            <button 
              key={item.id}
              className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
              onClick={() => { 
                setActiveTab(item.id); 
                setNavPath([]); 
                audioEngine.playUiSound("tab");
              }}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      </aside>

      {/* Main View */}
      <main className={`main-view ${activeTab === 'library' ? 'library-view' : ''}`}>
        <div className="view-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 className="view-title" style={{ margin: 0 }}>
            {activeTab === 'library' && 'Biblioteca Musical'}
            {activeTab === 'playlists' && 'Listas de Reproducción'}
            {activeTab === 'devices' && 'Sincronización Móvil'}
            {activeTab === 'settings' && 'Ajustes'}
            {activeTab === 'downloads' && 'Explorar y descargar'}
          </h2>
          
          {activeTab === 'library' && (
            <div className="desktop-header-actions" style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <button 
                onClick={handleQuickMix}
                className="btn-quickmix"
                title="Mix Rápido Aleatorio"
              >
                <Zap size={15} /> Mix Rápido
              </button>

              <button 
                onClick={searchMissingLyrics}
                disabled={isLyricsFetching}
                className="btn-glass"
                title="Buscar y sincronizar letras LRC para todas las pistas pendientes"
              >
                {isLyricsFetching ? <RefreshCw size={15} className="spin" /> : <FileText size={15} />}
                {isLyricsFetching ? 'Buscando...' : 'Buscar Letras'}
              </button>

              {/* Lyrics Status Filter */}
              <div 
                style={{
                  display: "flex",
                  alignItems: "center",
                  background: "rgba(255, 255, 255, 0.04)",
                  border: "1px solid var(--border-glass)",
                  borderRadius: "8px",
                  padding: "2px",
                  gap: "2px",
                }}
              >
                <button
                  onClick={() => { setLyricsFilter('all'); audioEngine.playUiSound('tab'); }}
                  style={{
                    background: lyricsFilter === 'all' ? 'var(--neon-cyan)' : 'transparent',
                    color: lyricsFilter === 'all' ? '#000' : 'var(--text-secondary)',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '12px',
                    fontWeight: lyricsFilter === 'all' ? 700 : 500,
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                  }}
                  title="Mostrar todas las canciones"
                >
                  Todas
                </button>
                <button
                  onClick={() => { setLyricsFilter('with_lyrics'); audioEngine.playUiSound('tab'); }}
                  style={{
                    background: lyricsFilter === 'with_lyrics' ? 'var(--neon-purple)' : 'transparent',
                    color: lyricsFilter === 'with_lyrics' ? '#fff' : 'var(--text-secondary)',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '12px',
                    fontWeight: lyricsFilter === 'with_lyrics' ? 700 : 500,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    transition: 'all 0.2s ease',
                  }}
                  title="Filtrar sólo canciones con letra descargada"
                >
                  <FileText size={12} /> Con Letra ({tracksWithLyricsCount})
                </button>
                <button
                  onClick={() => { setLyricsFilter('without_lyrics'); audioEngine.playUiSound('tab'); }}
                  style={{
                    background: lyricsFilter === 'without_lyrics' ? 'rgba(255, 255, 255, 0.2)' : 'transparent',
                    color: lyricsFilter === 'without_lyrics' ? '#fff' : 'var(--text-secondary)',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '12px',
                    fontWeight: lyricsFilter === 'without_lyrics' ? 700 : 500,
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                  }}
                  title="Filtrar canciones sin letra"
                >
                  Sin Letra ({library.length - tracksWithLyricsCount})
                </button>
              </div>
              
              <div className="legacy-search">
                <Search size={16} color="var(--text-secondary)" />
                <input 
                  type="text" 
                  placeholder="Buscar canciones, artistas..." 
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button 
                    type="button" 
                    className="search-clear-btn" 
                    onClick={() => setSearchQuery("")} 
                    aria-label="Limpiar búsqueda"
                    title="Limpiar búsqueda"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
        
        {activeTab === 'library' && <div className="library-toolbar">
          <div className="search-bar">
            <Search size={18}/>
            <input aria-label="Buscar en biblioteca" placeholder="Buscar canciones, artistas, álbumes…" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}/>
            {searchQuery && (
              <button 
                type="button" 
                className="search-clear-btn" 
                onClick={() => setSearchQuery("")} 
                aria-label="Limpiar búsqueda"
                title="Limpiar búsqueda"
              >
                <X size={16} />
              </button>
            )}
          </div>
          <button className="btn-quickmix" onClick={handleQuickMix} disabled={!filteredAndSortedTracks.length} title="Mezclar hasta 150 canciones de esta vista"><Shuffle size={17}/> Mix rápido</button>
          <button 
            className="btn-glass desktop-sort-btn" 
            onClick={() => setShowSortModal(true)} 
            title={`Ordenar canciones (${currentSortLabel})`}
          >
            <ArrowUpDown size={17}/> {currentSortLabel}
          </button>
          <button className="btn-glass" onClick={() => handleScan()} disabled={isScanning} title="Actualizar biblioteca"><RefreshCw size={17} className={isScanning ? 'spin' : ''}/></button>
        </div>}
        {activeTab === 'library' && <div className="mobile-library-actions">
          <button 
            className="btn-glass mobile-sort-btn" 
            onClick={() => setShowSortModal(true)}
            aria-label="Cambiar ordenamiento"
            title="Ordenar canciones"
          >
            <ArrowUpDown size={15}/> {currentSortLabel}
          </button>
          <button className="btn-glass" aria-label={selectionModeActive ? 'Terminar selección' : 'Seleccionar canciones'} aria-pressed={selectionModeActive} onClick={() => {
            if (selectionModeActive) { setIsSelectionMode(false); setSelectedIds(new Set()); }
            else { setIsSelectionMode(true); if (currentView !== 'canciones' && !navPath.length) setCurrentView('canciones'); }
          }}><CheckSquare size={16}/>{selectionModeActive ? `Listo (${selectedIds.size})` : 'Seleccionar'}</button>
          {selectionModeActive ? <button className="btn-glass" onClick={toggleSelectAll}>
            {filteredAndSortedTracks.length > 0 && filteredAndSortedTracks.every(track => selectedIds.has(track.id)) ? 'Quitar selección de vista' : 'Seleccionar toda la vista'}
          </button> : <>
            <button className="btn-glass" onClick={searchMissingLyrics} disabled={isLyricsFetching}>
              {isLyricsFetching ? <RefreshCw size={16} className="spin"/> : <FileText size={16}/>}{isLyricsFetching ? 'Buscando letras…' : 'Buscar letras'}
            </button>
            {activeDevice && (
              <button 
                className="btn-glass" 
                onClick={() => handleValidateSync(true)} 
                disabled={isValidatingSync || validationProgress.active}
                title={`Validar canciones sincronizadas con ${activeDevice.name}`}
              >
                <RefreshCw size={16} className={isValidatingSync || validationProgress.active ? "spin" : ""} />
                {isValidatingSync || validationProgress.active 
                  ? (validationProgress.total > 0 
                      ? `${validationProgress.phase === 'transferring' ? 'Transfiriendo' : 'Validando'} (${validationProgress.percent}%)…` 
                      : (validationProgress.phase === 'transferring' ? 'Transfiriendo…' : 'Validando…')) 
                  : 'Validar sincronización'}
              </button>
            )}
          </>}
        </div>}
        {scanMessage && activeTab === 'library' && <p className="scan-status" role="status">{scanMessage}</p>}
        <AnimatePresence mode="wait">
          {activeTab === 'library' && (
            <motion.div className="library-pane" key="library" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              
              {/* Views Carousel */}
              <div className="views-carousel">
                {(['canciones', 'artistas', 'albumes', 'año', 'generos'] as ViewType[]).map(v => (
                  <div
                    key={v}
                    onClick={() => { 
                      setCurrentView(v); 
                      setNavPath([]); 
                      audioEngine.playUiSound("click");
                    }}
                    role="button" tabIndex={0} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setCurrentView(v); setNavPath([]); } }}
                    className={`view-pill ${currentView === v ? "active" : ""}`}
                  >
                    {v}
                  </div>
                ))}
              </div>

              {/* Metadata Status Filter Bar */}
              <div className="metadata-filter-bar">
                <div className="metadata-filter-group">
                  <button
                    className={`meta-filter-pill ${metadataFilter === 'all' ? 'active' : ''}`}
                    onClick={() => { setMetadataFilter('all'); audioEngine.playUiSound('tab'); }}
                    title="Mostrar todas las canciones"
                  >
                    Todas ({library.length})
                  </button>
                  <button
                    className={`meta-filter-pill incomplete ${metadataFilter === 'incomplete' ? 'active' : ''}`}
                    onClick={() => { setMetadataFilter('incomplete'); audioEngine.playUiSound('tab'); }}
                    title="Filtrar canciones a las que les falta portada, año, género o etiquetas"
                  >
                    <AlertCircle size={13} /> Faltan datos ({incompleteTracksCount})
                  </button>
                  <button
                    className={`meta-filter-pill complete ${metadataFilter === 'complete' ? 'active' : ''}`}
                    onClick={() => { setMetadataFilter('complete'); audioEngine.playUiSound('tab'); }}
                    title="Filtrar canciones con datos completos"
                  >
                    <CheckCircle2 size={13} /> Completas ({completeTracksCount})
                  </button>
                </div>
                {activeDevice && (
                  <div className="metadata-filter-group" style={{ marginLeft: 'auto' }}>
                    <span 
                      className="meta-filter-pill active" 
                      style={{ cursor: 'default', display: 'flex', alignItems: 'center', gap: '6px' }}
                      title={`Dispositivo conectado: ${activeDevice.name}`}
                    >
                      <Smartphone size={13} color="var(--neon-cyan)" />
                      {library.filter(t => t.synced).length}/{library.length} sincronizadas
                    </span>
                  </div>
                )}
              </div>

              {/* Breadcrumb drill-down */}
              {navPath.length > 0 && (
                <div className="breadcrumb-nav">
                  <span onClick={() => setNavPath([])}>Todas las agrupaciones</span>
                  <ChevronRight size={15} />
                  <span className="current">{navPath[0]}</span>
                </div>
              )}

              {/* Multi-selection Mass Action Toolbar */}
              {selectedIds.size > 0 && (
                <div className={`mass-action-bar ${selectionModeActive ? 'selection-mode-active' : ''}`}>
                  <span className="mass-action-count" style={{ fontWeight: 'bold', color: 'var(--neon-cyan)' }}>{selectedIds.size} pistas seleccionadas</span>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      onClick={() => setIsBatchEnrichOpen(true)}
                      className="btn-action btn-enrich"
                      title="Buscar carátulas, datos y letras por lotes para las canciones seleccionadas"
                    >
                      <Sparkles size={15}/> Buscar datos
                    </button>
                    <button onClick={() => setIsSyncModalOpen(true)} className="btn-action">
                      <Smartphone size={15}/> Sincronizar Móvil
                    </button>
                    <button onClick={handleMassPlayNext} className="btn-action">
                      <Play size={15}/> Siguiente
                    </button>
                    <button onClick={handleMassPlayLast} className="btn-action">
                      <ListOrdered size={15}/> Al Final
                    </button>
                    <button onClick={handleMassRandomInsert} className="btn-action">
                      <Shuffle size={15}/> Intercalar
                    </button>
                    <button 
                      onClick={() => {
                        const toDelete = library.filter(t => selectedIds.has(t.id));
                        setSelectedTracksToDelete(toDelete);
                      }} 
                      className="btn-action"
                      style={{ background: 'rgba(239, 68, 68, 0.2)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.4)' }}
                    >
                      <Trash2 size={15}/> Eliminar archivos
                    </button>
                  </div>
                </div>
              )}

              {/* Table or Cards Grid */}
              {(currentView === 'canciones' || navPath.length > 0) ? (
                filteredAndSortedTracks.length === 0 ? (
                  /* Empty Library Card */
                  <div className="empty-library-card">
                    <div className="empty-library-icon">
                      <FolderOpen size={32} color="var(--neon-cyan)" />
                    </div>
                    <h3 style={{ margin: "0 0 8px 0", color: "white", fontSize: "18px" }}>
                      No se encontraron canciones en tu biblioteca
                    </h3>
                    <p style={{ color: "var(--text-secondary)", fontSize: "13px", maxWidth: "420px", margin: "0 0 16px 0", lineHeight: "1.4" }}>
                      Ruta configurada actualmente: <br />
                      <code style={{ color: "var(--neon-cyan)", background: "rgba(0,0,0,0.5)", padding: "4px 8px", borderRadius: "6px", display: "inline-block", marginTop: "6px", wordBreak: "break-all" }}>
                        {musicDir || "Ninguna ruta configurada"}
                      </code>
                    </p>
                    <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", justifyContent: "center" }}>
                      <button 
                        onClick={() => {
                          setDirModalInput(musicDir);
                          setShowDirModal(true);
                          audioEngine.playUiSound("click");
                        }} 
                        className="btn-choose-dir"
                      >
                        <FolderOpen size={17} /> Elegir Directorio de Música
                      </button>
                      <button 
                        onClick={() => {
                          handleScan(musicDir);
                          audioEngine.playUiSound("click");
                        }}
                        style={{
                          background: "var(--bg-panel)",
                          border: "1px solid var(--border-glass)",
                          color: "white",
                          fontWeight: 600,
                          fontSize: "13px",
                          padding: "12px 18px",
                          borderRadius: "12px",
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px"
                        }}
                      >
                        <RefreshCw size={15} /> Re-escanear
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Desktop Table View (Hidden on mobile via CSS) */}
                    <div className="table-scroll-container">
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                        <thead>
                          <tr style={{ color: 'var(--text-secondary)' }}>
                            <th style={{ padding: '12px', width: '40px' }}>
                              <div role="checkbox" aria-label="Seleccionar todas las canciones" aria-checked={selectedIds.size > 0 && selectedIds.size === filteredAndSortedTracks.length} tabIndex={0} onKeyDown={e => { if (e.key === " ") { e.preventDefault(); toggleSelectAll(); } }} onClick={toggleSelectAll} style={{ cursor: 'pointer' }}>
                                {selectedIds.size > 0 && selectedIds.size === filteredAndSortedTracks.length ? <CheckSquare size={18}/> : <Square size={18}/>}
                              </div>
                            </th>
                            <th style={{ padding: '12px', width: '50px', cursor: 'pointer' }} onClick={() => handleSort('synced')} title="Sincronizado con móvil">
                              Sync {getSortIcon('synced')}
                            </th>
                            <th style={{ padding: '12px', width: '50px' }}></th>
                            <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => handleSort('title')}>Título {getSortIcon('title')}</th>
                            <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => handleSort('artist')}>Artista {getSortIcon('artist')}</th>
                            <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => handleSort('album')}>Álbum {getSortIcon('album')}</th>
                            <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => handleSort('year')}>Año {getSortIcon('year')}</th>
                            <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => handleSort('genre')}>Género {getSortIcon('genre')}</th>
                            <th 
                              style={{ padding: '12px', textAlign: 'center', cursor: 'pointer' }} 
                              onClick={() => handleSort('lyrics')}
                              title="Ordenar por estado de letras sincronizadas"
                            >
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                <FileText size={15} /> Letra {getSortIcon('lyrics')}
                              </span>
                            </th>
                            <th style={{ padding: '12px', width: '40px' }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredAndSortedTracks.map((track, index) => {
                            const isSelected = selectedIds.has(track.id);
                            const isCurrent = currentTrack?.id === track.id;
                            return (
                              <tr 
                                key={track.id}
                                onClick={(e) => handleRowClick(track, index, e)}
                                tabIndex={0} onKeyDown={e => { if (e.key === "Enter" && e.target === e.currentTarget) void handlePlayTrack(track, filteredAndSortedTracks.slice(index)); }}
                                style={{
                                  background: isSelected ? 'rgba(0, 255, 255, 0.08)' : (isCurrent ? 'var(--bg-glass-hover)' : 'transparent'),
                                  cursor: 'pointer',
                                  borderBottom: '1px solid rgba(255,255,255,0.02)',
                                  color: isCurrent ? 'var(--neon-cyan)' : 'var(--text-primary)'
                                }}
                              >
                                <td style={{ padding: '12px' }} onClick={(e) => { e.stopPropagation(); toggleTrackSelection(track.id); }}>
                                  {isSelected ? <CheckSquare size={18} color="var(--neon-cyan)"/> : <Square size={18} color="var(--text-secondary)"/>}
                                </td>
                                <td style={{ padding: '12px' }}>
                                  {track.synced && <span title="Canción sincronizada en tu móvil"><Check size={18} color="var(--neon-cyan)" /></span>}
                                </td>
                                <td style={{ padding: '12px' }}>
                                  <div className="cover-art-cell">
                                    {track.cover_path ? (
                                      <img 
                                        src={getCoverUrl(track.cover_path)} 
                                        onError={(e) => handleCoverError(e, track.cover_path)} 
                                        alt="cover" 
                                      />
                                    ) : (
                                      <ImageIcon size={16} color="var(--text-secondary)" />
                                    )}
                                  </div>
                                </td>
                                <td style={{ padding: '12px', fontWeight: 'bold' }}>{track.title || track.path.split('/').pop()}</td>
                                <td style={{ padding: '12px', color: 'var(--text-secondary)' }}>{track.artist || "Desconocido"}</td>
                                <td style={{ padding: '12px', color: 'var(--text-secondary)' }}>{track.album || "Desconocido"}</td>
                                <td style={{ padding: '12px', color: 'var(--text-secondary)' }}>{track.year || "-"}</td>
                                <td style={{ padding: '12px', color: 'var(--text-secondary)' }}>{track.genre || "-"}</td>
                                <td style={{ padding: '12px', textAlign: 'center' }}>
                                  {track.lyrics && track.lyrics.trim().length > 0 ? (
                                    <span 
                                      title="Letra sincronizada (LRC) disponible"
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '4px',
                                        padding: '2px 8px',
                                        borderRadius: '10px',
                                        background: 'rgba(217, 70, 239, 0.2)',
                                        color: '#f0abfc',
                                        border: '1px solid rgba(217, 70, 239, 0.4)',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        boxShadow: '0 0 8px rgba(217, 70, 239, 0.25)',
                                      }}
                                    >
                                      <Check size={12} color="#f0abfc" /> LRC
                                    </span>
                                  ) : (
                                    <span 
                                      title="Sin letra sincronizada"
                                      style={{ color: 'rgba(255, 255, 255, 0.25)', fontSize: '13px' }}
                                    >
                                      —
                                    </span>
                                  )}
                                </td>
                                <td style={{ padding: '12px', position: 'relative' }}>
                                  <div 
                                    onClick={(e) => { 
                                      e.stopPropagation(); 
                                      setDropdownOpen(dropdownOpen === track.id ? null : track.id); 
                                      setPlaylistSubmenuOpen(null);
                                    }}
                                    role="button" tabIndex={0} aria-label={`Opciones de ${track.title || "canción"}`} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setMobileContextTrack(track); } }}
                                    style={{ padding: '4px', cursor: 'pointer' }}
                                  >
                                    <MoreVertical size={16} color="var(--text-secondary)" />
                                  </div>

                                  {/* Context Menu with complete insertion actions */}
                                  {dropdownOpen === track.id && (
                                    <div className="dropdown-menu">
                                      <button className="dropdown-item" onClick={e => { e.stopPropagation(); setMetadataTrack(track); setDropdownOpen(null); }}><FileText size={15}/> Editar información / buscar datos</button>
                                      <div className="dropdown-item" onClick={(e) => { e.stopPropagation(); handlePlayNext(track); }}>
                                        <Play size={15}/> Siguiente en reproducir
                                      </div>
                                      <div className="dropdown-item" onClick={(e) => { e.stopPropagation(); handleAddToEnd(track); }}>
                                        <ListOrdered size={15}/> Agregar al final de la fila
                                      </div>
                                      <div className="dropdown-item" onClick={(e) => { e.stopPropagation(); handleAddInBetween(track); }}>
                                        <Shuffle size={15}/> Agregar entre reproducción
                                      </div>
                                      <div 
                                        className="dropdown-item" 
                                        onMouseEnter={() => setPlaylistSubmenuOpen(track.id)}
                                        style={{ position: 'relative' }}
                                      >
                                        <ListMusic size={15}/> Agregar a lista...
                                      </div>
                                      {playlistSubmenuOpen === track.id && (
                                        <div className="dropdown-submenu">
                                          {playlists.length === 0 ? (
                                            <div style={{ padding: '8px 12px', color: 'var(--text-secondary)', fontSize: '12px' }}>Sin listas creadas</div>
                                          ) : (
                                            playlists.map(p => (
                                              <div 
                                                key={p.id} 
                                                className="dropdown-item"
                                                onClick={(e) => { e.stopPropagation(); handleAddTrackToPlaylist(p.id, track.id); }}
                                              >
                                                {p.name}
                                              </div>
                                            ))
                                          )}
                                        </div>
                                      )}

                                      <div 
                                        className="dropdown-item" 
                                        onClick={async (e) => { 
                                          e.stopPropagation(); 
                                          setDropdownOpen(null); 
                                          void searchTrackLyrics(track);
                                        }}
                                      >
                                        <FileText size={15}/> Buscar letra para esta pista
                                      </div>

                                      <div 
                                        className="dropdown-item" 
                                        onClick={(e) => { 
                                          e.stopPropagation(); 
                                          setDropdownOpen(null); 
                                          void enrichTrack(track);
                                        }}
                                      >
                                        <DownloadCloud size={15}/> Buscar datos, portada y letra
                                      </div>

                                      <div 
                                        className="dropdown-item" 
                                        onClick={(e) => { 
                                          e.stopPropagation(); 
                                          setDropdownOpen(null); 
                                          setTrackToDelete(track); 
                                        }}
                                        style={{ color: '#f87171' }}
                                      >
                                        <Trash2 size={15} color="#f87171"/> Eliminar archivo del disco
                                      </div>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Song Cards List (Visible only on Mobile) */}
                    <div className="mobile-song-list">
                      {filteredAndSortedTracks.map((track) => {
                        const isCurrent = currentTrack?.id === track.id;
                        return (
                          <div 
                            key={`mob-${track.id}`}
                            className={`mobile-song-item ${isCurrent ? 'playing' : ''} ${selectedIds.has(track.id) && selectionModeActive ? 'selected' : ''}`}
                            onClick={() => selectionModeActive ? toggleTrackSelection(track.id) : handlePlayTrack(track, filteredAndSortedTracks.slice(filteredAndSortedTracks.findIndex(t => t.id === track.id)))}
                          >
                            {selectionModeActive && <input className="mobile-song-checkbox" type="checkbox" aria-label={`Seleccionar ${track.title || track.path.split('/').pop()}`} checked={selectedIds.has(track.id)} onClick={event => event.stopPropagation()} onChange={() => toggleTrackSelection(track.id)}/>}
                            <div className="mobile-song-cover">
                              {track.cover_path ? (
                                <img 
                                  src={getCoverUrl(track.cover_path)} 
                                  onError={(e) => handleCoverError(e, track.cover_path)} 
                                  alt="cover" 
                                />
                              ) : (
                                <Music size={20} color="rgba(255,255,255,0.7)" />
                              )}
                            </div>
                            <div className="mobile-song-meta">
                              <div className="mobile-song-title">{track.title || track.path.split('/').pop()}</div>
                              <div className="mobile-song-subtitle">
                                <span>{track.artist || "Desconocido"}</span>
                                {track.album && <span>• {track.album}</span>}
                              </div>
                            </div>
                            <div className="mobile-song-badges">
                              {track.synced && <span title="Sincronizado con móvil"><Check size={14} color="var(--neon-cyan)" /></span>}
                              {track.lyrics && track.lyrics.trim().length > 0 && (
                                <span style={{ fontSize: '10px', background: 'rgba(217,70,239,0.2)', color: '#f0abfc', padding: '2px 5px', borderRadius: '6px', fontWeight: 'bold' }}>
                                  LRC
                                </span>
                              )}
                              <button 
                                aria-label={`Opciones de ${track.title || track.path.split('/').pop()}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileContextTrack(track);
                                }}
                                style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', padding: '6px', cursor: 'pointer' }}
                              >
                                <MoreVertical size={16} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )
              ) : (
                /* Grouped Views Grid (Artistas, Álbumes, Año, Géneros) */
                <div className="grouped-grid">
                  {groupedData.map(([key, items]) => (
                    <div
                      key={key}
                      onClick={() => {
                        setNavPath([key]);
                        audioEngine.playUiSound("click");
                      }}
                      role="button" tabIndex={0} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setNavPath([key]); } }}
                      className="group-card"
                    >
                      <div className="group-avatar" style={{ borderRadius: currentView === 'artistas' ? '50%' : '12px' }}>
                        {items[0]?.cover_path ? <img src={getCoverUrl(items[0].cover_path)} alt="" onError={e => handleCoverError(e, items[0].cover_path)}/> : currentView === 'artistas' ? <Music size={36} /> : <ImageIcon size={36} />}
                      </div>
                      <h4 title={key}>{key}</h4>
                      <p>{items.length} pistas</p>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}

          {activeTab === 'playlists' && (
            <motion.div key="playlists" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ flex: 1, minHeight: 0 }}>
              <PlaylistsView onPlayTrack={handlePlayTrack} onSetQueue={() => {}} />
            </motion.div>
          )}

          {activeTab === 'devices' && (
            <motion.div key="devices" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ flex: 1, minHeight: 0 }}>
              <div style={{ background: 'var(--bg-glass)', borderRadius: '16px', padding: '24px', border: '1px solid var(--border-glass)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                  <h3 style={{ margin: 0, color: 'white' }}>Dispositivos Externos Detectados</h3>
                  <button onClick={loadDevices} className="btn-action">
                    <RefreshCw size={14} /> Refrescar
                  </button>
                </div>
                
                {devices.length === 0 ? (
                  <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                    <Smartphone size={48} style={{ opacity: 0.4, marginBottom: '12px' }} />
                    <p>No se encontraron teléfonos o unidades externas montadas en Linux (MTP/USB).</p>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {devices.map(dev => (
                      <div 
                        key={dev.path} 
                        onClick={() => { setActiveDevice(dev); audioEngine.playUiSound("click"); }}
                        className={`device-row ${activeDevice?.path === dev.path ? "active" : ""}`}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                          <Smartphone size={24} color={activeDevice?.path === dev.path ? 'var(--neon-cyan)' : 'var(--text-secondary)'} />
                          <div>
                            <div style={{ fontWeight: 'bold', fontSize: '15px' }}>{dev.name}</div>
                            <div style={{ fontSize: '12px', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>{dev.path}</div>
                          </div>
                        </div>
                        {activeDevice?.path === dev.path && (
                          <span className="badge-active">Activo</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {activeDevice && (
                  <div style={{ marginTop: '24px', display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                    <button onClick={() => setIsSyncModalOpen(true)} className="btn-primary">
                      <Smartphone size={16} /> Abrir Gestor de Sincronización
                    </button>
                    <button 
                      onClick={() => handleValidateSync(true)} 
                      className="btn-action"
                      disabled={isValidatingSync || validationProgress.active}
                      title="Verificar y registrar coincidencias exactas de archivos en el dispositivo"
                    >
                      <RefreshCw size={16} className={isValidatingSync || validationProgress.active ? "spin" : ""} /> {isValidatingSync || validationProgress.active ? "Validando..." : "Validar sincronización"}
                    </button>
                    <button 
                      onClick={handleCleanDeviceFolders} 
                      className="btn-glass"
                      disabled={isCleaningFolders}
                      title="Eliminar carpetas vacías y residuos huérfanos del dispositivo"
                    >
                      <Trash2 size={16} /> {isCleaningFolders ? "Limpiando..." : "Limpiar carpetas vacías"}
                    </button>
                  </div>
                )}

                {/* Trazabilidad de Canciones Vinculadas y Backlog */}
                <div className="traceability-card">
                  <div className="traceability-header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <Smartphone size={20} color="var(--neon-cyan)" />
                      <h4 style={{ margin: 0, color: 'white' }}>Trazabilidad de Canciones Vinculadas</h4>
                    </div>
                    {syncBacklog.length === 0 ? (
                      <span className="backlog-badge clean">
                        <CheckCircle2 size={13} /> Al día (Basura limpia)
                      </span>
                    ) : (
                      <span className="backlog-badge pending">
                        <AlertCircle size={13} /> {syncBacklog.length} cambios en backlog
                      </span>
                    )}
                  </div>
                  <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '0 0 14px 0' }}>
                    Registra qué canciones se han vinculado a cada dispositivo para propagar ediciones automáticamente y desechar el backlog en cuanto todos los dispositivos estén sincronizados.
                  </p>
                  
                  {deviceTraceability.length === 0 ? (
                    <p style={{ fontSize: '12px', color: 'var(--text-secondary)', fontStyle: 'italic', margin: 0 }}>
                      Aún no hay canciones vinculadas a ningún dispositivo. Se registrarán automáticamente al sincronizar.
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '180px', overflowY: 'auto' }}>
                      {deviceTraceability.slice(0, 20).map(link => (
                        <div key={`${link.device_id}-${link.track_id}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', padding: '6px 10px', background: 'rgba(255,255,255,0.03)', borderRadius: '6px' }}>
                          <span style={{ color: 'white', fontWeight: 500 }}>
                            {link.track_title || `Pista #${link.track_id}`} {link.track_artist ? `• ${link.track_artist}` : ''}
                          </span>
                          <span style={{ color: 'var(--neon-cyan)', fontSize: '11px', fontFamily: 'monospace' }}>
                            {link.device_name}
                          </span>
                        </div>
                      ))}
                      {deviceTraceability.length > 20 && (
                        <p style={{ fontSize: '11px', color: 'var(--text-secondary)', margin: '4px 0 0 0', textAlign: 'center' }}>
                          ... y {deviceTraceability.length - 20} canciones más vinculadas
                        </p>
                      )}
                    </div>
                  )}

                  {syncBacklog.length > 0 && (
                    <div style={{ marginTop: '16px', paddingTop: '12px', borderTop: '1px solid var(--border-glass)' }}>
                      <h5 style={{ margin: '0 0 8px 0', fontSize: '13px', color: '#fbbf24' }}>
                        Backlog de cambios pendientes por propagar al conectar:
                      </h5>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {syncBacklog.map(item => (
                          <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: 'rgba(255,255,255,0.8)', padding: '5px 8px', background: 'rgba(245, 158, 11, 0.08)', borderRadius: '4px' }}>
                            <span>{item.track_title || `Pista #${item.track_id}`}</span>
                            <span style={{ color: '#fbbf24' }}>Esperando a {item.device_name}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          )}

          {activeTab === 'downloads' && <DownloadsView musicDir={musicDir} library={library} onImport={path => handleScan(path)} />}
          {activeTab === 'settings' && (
            <motion.div className="settings-pane" key="settings" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ flex: 1, minHeight: 0 }}>
              <SettingsView 
                musicDir={musicDir}
                onSelectDirectory={selectDirectory}
                onUpdateMusicDir={(newDir) => {
                  setMusicDir(newDir);
                  localStorage.setItem("musicDir", newDir);
                  handleScan(newDir);
                }}
                onScan={() => handleScan(musicDir)}
                animationsEnabled={animationsEnabled}
                onAnimationsChange={setAnimationsEnabled}
                activeTheme={activeTheme}
                onThemeChange={setActiveTheme}
                uiSounds={uiSounds}
                onUiSoundsChange={(val) => { setUiSounds(val); localStorage.setItem("uiSounds", val ? "true" : "false"); }}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Queue Right Drawer */}
      <AnimatePresence>
        {isQueueOpen && (
          <motion.div 
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{ type: 'spring', damping: 25, stiffness: 200 }}
            className="queue-panel"
            style={{ width: queueWidth }}
          >
            <div ref={resizerRef} className="queue-resizer"></div>
            
            <div className="queue-panel-header">
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <ListOrdered size={18}/> Fila Actual ({queue.length})
              </h3>
              <button aria-label="Cerrar fila actual" onClick={() => setIsQueueOpen(false)} className="btn-icon"><X size={20}/></button>
            </div>
            
            <div className="queue-panel-content">
              {!queue.length && <p className="metadata-note">Selecciona una canción o agrega pistas a la fila.</p>}
              <DragDropContext onDragEnd={onDragEnd}>
                <Droppable droppableId="queue-list">
                  {(provided) => (
                    <div {...provided.droppableProps} ref={provided.innerRef} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {queue.map((track, index) => (
                        <Draggable key={track.queueId} draggableId={track.queueId} index={index}>
                          {(provided, snapshot) => (
                            <div
                              ref={provided.innerRef}
                              {...provided.draggableProps}
                              className={`queue-item ${currentQueueId === track.queueId ? "playing" : ""} ${snapshot.isDragging ? "dragging" : ""}`}
                              style={provided.draggableProps.style}
                              onClick={() => handlePlayTrack(track)}
                            >
                              <div {...provided.dragHandleProps} className="drag-handle"><GripVertical size={16} /></div>
                              <div style={{ flex: 1, overflow: 'hidden' }}>
                                <div className="queue-item-title">{track.title || track.path.split('/').pop()}</div>
                                <div className="queue-item-artist">{track.artist || "Desconocido"}</div>
                              </div>
                              <button className="queue-move-btn" title="Mover hacia arriba" disabled={index === 0} onClick={e => { e.stopPropagation(); editQueue(moveQueue(queue, index, index - 1)); }}>↑</button>
                              <button className="queue-move-btn" title="Mover hacia abajo" disabled={index === queue.length - 1} onClick={e => { e.stopPropagation(); editQueue(moveQueue(queue, index, index + 1)); }}>↓</button>
                              <button 
                                onClick={(e) => handleRemoveFromQueue(index, e)} 
                                className="queue-remove-btn" 
                                title="Quitar de la fila"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          )}
                        </Draggable>
                      ))}
                      {provided.placeholder}
                    </div>
                  )}
                </Droppable>
              </DragDropContext>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Player Bar */}
      <footer className="player-bar">
        {/* Mobile Mini Progress Line on top */}
        <div className="mobile-mini-progress">
          <div 
            className="mobile-mini-progress-fill"
            style={{ width: `${currentTrack?.duration ? (progress / currentTrack.duration) * 100 : 0}%` }}
          />
        </div>

        <div className="mobile-player-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
          <div 
            className="player-info"
            onClick={() => { if (currentTrack) setIsVisualizerOpen(true); }}
            role="button"
            tabIndex={currentTrack ? 0 : -1}
            aria-label="Abrir visualizador de la canción actual"
            onKeyDown={event => { if (currentTrack && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setIsVisualizerOpen(true); } }}
            style={{ cursor: currentTrack ? "pointer" : "default" }}
            title={currentTrack ? "Toca para abrir el visualizador y letras" : ""}
          >
            <div className="cover-art-placeholder">
              {currentTrack?.cover_path ? (
                <img 
                  src={getCoverUrl(currentTrack.cover_path)} 
                  onError={(e) => handleCoverError(e, currentTrack.cover_path)} 
                  alt="cover" 
                  style={{ width: '100%', height: '100%', borderRadius: '8px', objectFit: 'cover' }} 
                />
              ) : (
                <Music size={24} color="rgba(255,255,255,0.7)" />
              )}
            </div>
            <div className="track-details">
              <h3 title={currentTrack?.title || ''}>{currentTrack?.title || 'No hay pista'}</h3>
              <p title={currentTrack?.artist || ''}>{currentTrack ? currentTrack.artist || 'Artista desconocido' : 'Selecciona una canción'}</p>
            </div>
          </div>

          {/* Playback Controls & Interactive Seekbar */}
          <div className="player-controls">
            <div className="control-buttons">
              <button className={`control-btn ${shuffleEnabled ? "active-repeat" : ""}`} aria-pressed={shuffleEnabled} onClick={toggleShuffle} title="Aleatorio (Shuffle)"><Shuffle size={18} /></button>
              <button className="control-btn" onClick={handlePrev} title="Anterior"><SkipBack size={20} /></button>
              <button className="control-btn play-btn" onClick={handlePlayPause} aria-label={isPlaying ? "Pausar" : "Reproducir"}>
                <div className="play-icon-wrapper">
                  {isPlaying ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" style={{ marginLeft: "2px" }} />}
                </div>
              </button>
              <button className="control-btn" onClick={handleNext} title="Siguiente"><SkipForward size={20} /></button>
              <button 
                className={`control-btn ${repeatMode !== 'off' ? 'active-repeat' : ''}`} 
                onClick={toggleRepeat} 
                title={`Repetir: ${repeatMode === 'off' ? 'Desactivado' : repeatMode === 'all' ? 'Todo' : 'Una pista'}`}
              >
                <Repeat size={18} />
                {repeatMode === 'one' && <span className="repeat-badge">1</span>}
              </button>
            </div>

            <div className="progress-container">
              <span>{formatTime(progress)}</span>
              <input aria-label="Posición de reproducción" className="seek-slider" type="range" min="0" max={duration || 1} step="0.1" value={Math.min(progress, duration || 1)} disabled={!currentTrack} onChange={e => { const time = Number(e.target.value); ++playbackRequest.current; setProgress(time); audioEngine.seek(time); }} />
              <span>{duration ? formatTime(duration) : "-:--"}</span>
            </div>
          </div>

          {/* Player Extras: Volume, EQ, Visualizer/Lyrics, Queue Toggle */}
          <div className="player-extras">
            <button className="control-btn current-track-options" aria-label="Opciones de la canción actual" title="Opciones de la canción actual" disabled={!currentTrack} onClick={() => { if (currentTrack) setMobileContextTrack(library.find(track => track.id === currentTrack.id) ?? currentTrack); }}><MoreVertical size={20}/></button>
            <button 
              className="control-btn visualizer-toggle" 
              onClick={() => setIsVisualizerOpen(true)}
              title="Visualizador y letras"
              aria-label="Visualizador y letras"
              aria-haspopup="dialog"
              aria-expanded={isVisualizerOpen}
            >
              <AudioLines size={20} aria-hidden="true" />
              <span>Visualizador y letras</span>
            </button>

            <button 
              className="control-btn" 
              onClick={() => setIsEqOpen(true)}
              title="Ecualizador, Normalizador y Boost"
            >
              <Sliders size={20} />
            </button>

            <div className="volume-slider-container" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button className="control-btn" onClick={toggleMute} aria-label={isMuted ? "Activar sonido" : "Silenciar"}>
                {isMuted || volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
              </button>
              <input 
                aria-label="Volumen" type="range" min="0" max="1" step="0.01" value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setVolume(val);
                  setIsMuted(false);
                  audioEngine.setVolume(val);
                }}
                style={{ width: '80px', accentColor: 'var(--neon-cyan)' }}
              />
            </div>

            <button 
              className="control-btn" 
              onClick={() => setIsQueueOpen(!isQueueOpen)} 
              style={{ color: isQueueOpen ? 'var(--neon-cyan)' : 'var(--text-secondary)' }}
              title="Ver / ocultar fila actual"
            >
              <ListOrdered size={20} />
            </button>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Navigation Bar */}
      <nav className="mobile-bottom-nav">
        {[
          { id: 'library', label: 'Biblioteca', icon: <Library size={20} /> },
          { id: 'playlists', label: 'Listas', icon: <ListMusic size={20} /> },
          { id: 'devices', label: 'Dispositivos', icon: <Smartphone size={20} /> },
          { id: 'downloads', label: 'Explorar', icon: <DownloadCloud size={19} /> },
            { id: 'settings', label: 'Ajustes', icon: <Settings2 size={20} /> },
        ].map((item) => (
          <button 
            key={`mob-${item.id}`}
            className={`mobile-nav-item ${activeTab === item.id ? 'active' : ''}`}
            onClick={() => { 
              setActiveTab(item.id); 
              setNavPath([]); 
              audioEngine.playUiSound("tab");
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {/* Modal interactivo para Elegir Directorio de Música */}
      {showDirModal && (
        <div className="dir-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setShowDirModal(false); }}>
          <div className="dir-modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <FolderOpen size={22} color="var(--neon-cyan)" />
                <h3 style={{ margin: 0, fontSize: "18px", color: "white" }}>Configurar Directorio de Música</h3>
              </div>
              <button onClick={() => setShowDirModal(false)} className="btn-icon" style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer" }}>
                <X size={20} />
              </button>
            </div>

            <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginBottom: "14px", lineHeight: "1.4" }}>
              Indica la ruta donde se guardan tus canciones. Puedes escribirla directamente o pulsar uno de los accesos recomendados:
            </p>

            <input 
              type="text"
              value={dirModalInput}
              onChange={(e) => setDirModalInput(e.target.value)}
              placeholder="Ej: /storage/emulated/0/Music o /mnt/datos/Música"
              style={{
                width: "100%",
                background: "rgba(0,0,0,0.5)",
                border: "1px solid var(--border-glass)",
                color: "var(--neon-cyan)",
                fontFamily: "monospace",
                fontSize: "13px",
                padding: "12px 14px",
                borderRadius: "10px",
                marginBottom: "14px",
                boxSizing: "border-box",
                outline: "none"
              }}
            />

            <span style={{ fontSize: "11px", color: "var(--text-secondary)", textTransform: "uppercase", fontWeight: 700, display: "block", marginBottom: "8px" }}>
              Accesos Rápidos Recomendados:
            </span>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "20px" }}>
              {[
                { label: "Android: Music", path: "/storage/emulated/0/Music" },
                { label: "Android: Download", path: "/storage/emulated/0/Download" },
                { label: "Linux: /mnt/datos/Música", path: "/mnt/datos/Música" },
                { label: "Linux: ~/Music", path: "~/Music" },
              ].map((p) => (
                <button
                  key={p.path}
                  onClick={() => setDirModalInput(p.path)}
                  style={{
                    background: dirModalInput === p.path ? "rgba(0,255,255,0.15)" : "rgba(255,255,255,0.05)",
                    border: dirModalInput === p.path ? "1px solid var(--neon-cyan)" : "1px solid var(--border-glass)",
                    color: dirModalInput === p.path ? "var(--neon-cyan)" : "var(--text-secondary)",
                    padding: "6px 12px",
                    borderRadius: "8px",
                    fontSize: "12px",
                    cursor: "pointer",
                    transition: "all 0.2s ease"
                  }}
                >
                  📁 {p.label}
                </button>
              ))}
            </div>

            <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button
                onClick={selectDirectory}
                style={{
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border-glass)",
                  color: "white",
                  padding: "10px 16px",
                  borderRadius: "10px",
                  fontSize: "13px",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px"
                }}
              >
                <FolderOpen size={15} /> Examinar...
              </button>
              <button
                onClick={() => {
                  if (dirModalInput.trim()) {
                    setMusicDir(dirModalInput.trim());
                    localStorage.setItem("musicDir", dirModalInput.trim());
                    handleScan(dirModalInput.trim());
                    setShowDirModal(false);
                    audioEngine.playUiSound("toggle");
                  }
                }}
                className="btn-choose-dir"
                style={{ padding: "10px 20px" }}
              >
                <Check size={16} /> Guardar y Escanear
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explorador Interactivo de Carpetas (Android & Desktop) */}
      <FolderPickerModal
        isOpen={showFolderPicker}
        initialPath={musicDir}
        onSelect={handleFolderChosen}
        onClose={() => setShowFolderPicker(false)}
      />

      {/* Visualizer & Synced Lyrics Fullscreen Overlay */}
      {isVisualizerOpen && (
        <Visualizer 
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          progress={progress}
          onPlayPause={handlePlayPause}
          onNext={handleNext}
          onPrev={handlePrev}
          onClose={() => setIsVisualizerOpen(false)}
        />
      )}

      {/* Equalizer & Audio DSP Modal */}
      {isEqOpen && (
        <EqualizerModal 
          settings={eqSettings}
          onUpdate={setEqSettings}
          onClose={() => setIsEqOpen(false)}
        />
      )}

      {/* Device Synchronization Modal */}
      {isSyncModalOpen && (
        <DeviceSyncModal 
          device={activeDevice}
          selectedTracks={library.filter(t => selectedIds.has(t.id))}
          onClose={() => setIsSyncModalOpen(false)}
          onRefreshLibrary={() => { void fetchLibrary(); void refreshDeviceSync(); }}
        />
      )}

      {/* Mobile Context Menu Bottom Sheet */}
      {mobileContextTrack && (
        <div className="mobile-context-backdrop" onClick={() => setMobileContextTrack(null)}>
          <div className="mobile-context-sheet" role="dialog" aria-modal="true" aria-label="Opciones de canción" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-context-header">
              <div className="mobile-context-cover">
                {mobileContextTrack.cover_path ? (
                  <img 
                    src={getCoverUrl(mobileContextTrack.cover_path)} 
                    onError={(e) => handleCoverError(e, mobileContextTrack.cover_path)} 
                    alt="cover" 
                  />
                ) : (
                  <Music size={22} color="var(--neon-cyan)" />
                )}
              </div>
              <div className="mobile-context-info">
                <h4>{mobileContextTrack.title || mobileContextTrack.path.split('/').pop()}</h4>
                <p>{mobileContextTrack.artist || "Desconocido"} {mobileContextTrack.album ? `• ${mobileContextTrack.album}` : ""}</p>
              </div>
              <button className="mobile-context-close" aria-label="Cerrar opciones de canción" onClick={() => setMobileContextTrack(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="mobile-context-actions">
              <button className="mobile-context-action-btn" onClick={() => { setMetadataTrack(mobileContextTrack); setMobileContextTrack(null); }}><FileText size={16}/> Editar información / buscar datos</button>
              <button className="mobile-context-action-btn" disabled={isLyricsFetching} onClick={() => { void searchTrackLyrics(mobileContextTrack); setMobileContextTrack(null); }}><FileText size={16}/> Buscar letra de esta canción</button>
              <button className="mobile-context-action-btn" onClick={() => { void enrichTrack(mobileContextTrack); setMobileContextTrack(null); }}><DownloadCloud size={16}/> Buscar datos, portada y letra</button>
              <button className="mobile-context-action-btn" onClick={() => { setIsSelectionMode(true); toggleTrackSelection(mobileContextTrack.id); setMobileContextTrack(null); }}><CheckSquare size={16}/> {selectedIds.has(mobileContextTrack.id) ? 'Quitar selección' : 'Seleccionar canción'}</button>
              {playlists.map(list => <button key={list.id} className="mobile-context-action-btn" onClick={() => { handleAddTrackToPlaylist(list.id, mobileContextTrack.id); setMobileContextTrack(null); }}><ListMusic size={16}/> Añadir a {list.name}</button>)}
              <button 
                className="mobile-context-action-btn"
                onClick={() => {
                  handlePlayTrack(mobileContextTrack, filteredAndSortedTracks.slice(filteredAndSortedTracks.findIndex(t => t.id === mobileContextTrack.id)));
                  setMobileContextTrack(null);
                }}
              >
                <Play size={16} color="var(--neon-cyan)" /> Reproducir ahora
              </button>
              <button 
                className="mobile-context-action-btn"
                onClick={() => {
                  handlePlayNext(mobileContextTrack);
                  setMobileContextTrack(null);
                }}
              >
                <Play size={16} /> Siguiente en reproducir
              </button>
              <button 
                className="mobile-context-action-btn"
                onClick={() => {
                  handleAddToEnd(mobileContextTrack);
                  setMobileContextTrack(null);
                }}
              >
                <ListOrdered size={16} /> Agregar al final de la fila
              </button>
              <button 
                className="mobile-context-action-btn"
                onClick={() => {
                  handleAddInBetween(mobileContextTrack);
                  setMobileContextTrack(null);
                }}
              >
                <Shuffle size={16} /> Agregar entre reproducción
              </button>
              <button 
                className="mobile-context-action-btn delete-btn"
                onClick={() => {
                  const track = mobileContextTrack;
                  setMobileContextTrack(null);
                  setTrackToDelete(track);
                }}
              >
                <Trash2 size={16} color="#f87171" /> Eliminar archivo del dispositivo
              </button>
            </div>
          </div>
        </div>
      )}

      {metadataTrack && <MetadataEditor track={metadataTrack} onClose={() => setMetadataTrack(null)} onSaved={updated => {
        setLibrary(prev => prev.map(t => t.id === updated.id ? updated : t));
        editQueue(prev => prev.map(t => t.id === updated.id ? { ...updated, queueId: t.queueId } : t));
        if (currentTrack?.id === updated.id) setCurrentTrack(updated);
      }}/>}
      {/* Modal de Confirmación de Eliminación Individual */}
      {trackToDelete && (
        <div className="delete-confirm-overlay" onClick={() => !isDeletingTrack && setTrackToDelete(null)}>
          <div className="delete-confirm-card" onClick={(e) => e.stopPropagation()}>
            <div className="delete-confirm-header">
              <Trash2 size={22} />
              <h3>¿Eliminar archivo de audio?</h3>
            </div>
            <div className="delete-confirm-body">
              {isTrackSyncedWithActiveDevice(trackToDelete) ? (
                <div style={{ padding: '10px 12px', background: 'rgba(0, 255, 255, 0.08)', borderRadius: '10px', border: '1px solid rgba(0, 255, 255, 0.2)', marginBottom: '12px' }}>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--neon-cyan)', fontWeight: 600 }}>
                    📱 Dispositivo conectado detectado ({activeDevice?.name})
                  </p>
                  <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: 'rgba(255,255,255,0.8)' }}>
                    Esta canción ya está sincronizada en tu dispositivo. Puedes elegir si eliminarla de ambos dispositivos o conservarla en el dispositivo móvil y eliminarla únicamente de la PC.
                  </p>
                </div>
              ) : (
                <p>Esta acción eliminará el archivo definitivamente de tu almacenamiento y de la biblioteca de Musync. Esta operación no se puede deshacer.</p>
              )}
              <div className="delete-track-preview">
                <div className="delete-track-preview-title">
                  {trackToDelete.title || trackToDelete.path.split('/').pop()}
                  {trackToDelete.artist ? ` - ${trackToDelete.artist}` : ""}
                </div>
                <div className="delete-track-preview-path">{trackToDelete.path}</div>
              </div>
            </div>
            {deleteError && <p className="delete-error" role="alert">{deleteError}</p>}
            <div className="delete-confirm-actions" style={{ flexWrap: 'wrap', gap: '8px' }}>
              <button 
                className="btn-cancel" 
                onClick={() => setTrackToDelete(null)}
                disabled={isDeletingTrack}
              >
                Cancelar
              </button>
              {isTrackSyncedWithActiveDevice(trackToDelete) ? (
                <>
                  <button 
                    className="btn-glass"
                    style={{ borderColor: 'rgba(255,255,255,0.2)' }}
                    onClick={() => handleConfirmDeleteSingle(false)}
                    disabled={isDeletingTrack}
                    title="Eliminar únicamente de la PC y conservar en el celular"
                  >
                    <Laptop size={15} />
                    {isDeletingTrack ? "Eliminando..." : "Sólo de la PC"}
                  </button>
                  <button 
                    className="btn-delete-danger" 
                    onClick={() => handleConfirmDeleteSingle(true)}
                    disabled={isDeletingTrack}
                    title="Eliminar tanto de la PC como del celular conectado"
                  >
                    <Trash2 size={16} />
                    {isDeletingTrack ? "Eliminando..." : "Eliminar de ambos dispositivos"}
                  </button>
                </>
              ) : (
                <button 
                  className="btn-delete-danger" 
                  onClick={() => handleConfirmDeleteSingle(false)}
                  disabled={isDeletingTrack}
                >
                  <Trash2 size={16} />
                  {isDeletingTrack ? "Eliminando..." : deleteError ? 'Reintentar eliminación' : "Eliminar definitivamente"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmación de Eliminación Masiva */}
      {selectedTracksToDelete && (
        <div className="delete-confirm-overlay" onClick={() => !isDeletingTrack && setSelectedTracksToDelete(null)}>
          <div className="delete-confirm-card" onClick={(e) => e.stopPropagation()}>
            <div className="delete-confirm-header">
              <Trash2 size={22} />
              <h3>¿Eliminar {selectedTracksToDelete.length} archivos de audio?</h3>
            </div>
            <div className="delete-confirm-body">
              {activeDevice && selectedTracksToDelete.some(isTrackSyncedWithActiveDevice) ? (
                <div style={{ padding: '10px 12px', background: 'rgba(0, 255, 255, 0.08)', borderRadius: '10px', border: '1px solid rgba(0, 255, 255, 0.2)', marginBottom: '12px' }}>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--neon-cyan)', fontWeight: 600 }}>
                    📱 Dispositivo conectado detectado ({activeDevice?.name})
                  </p>
                  <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: 'rgba(255,255,255,0.8)' }}>
                    Hay canciones sincronizadas en tu dispositivo. Puedes eliminarlas de ambos dispositivos o conservarlas en tu celular y sólo borrarlas de la PC.
                  </p>
                </div>
              ) : (
                <p>Se eliminarán permanentemente los <strong>{selectedTracksToDelete.length}</strong> archivos seleccionados del disco y de la base de datos de Musync.</p>
              )}
              <div className="delete-track-preview" style={{ maxHeight: "140px", overflowY: "auto" }}>
                {selectedTracksToDelete.slice(0, 8).map(t => (
                  <div key={t.id} style={{ fontSize: "12px", color: "rgba(255,255,255,0.8)", marginBottom: "4px" }}>
                    • {t.title || t.path.split('/').pop()}
                  </div>
                ))}
                {selectedTracksToDelete.length > 8 && (
                  <div style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                    ... y {selectedTracksToDelete.length - 8} más
                  </div>
                )}
              </div>
            </div>
            {deleteError && <p className="delete-error" role="alert">{deleteError}</p>}
            <div className="delete-confirm-actions" style={{ flexWrap: 'wrap', gap: '8px' }}>
              <button 
                className="btn-cancel" 
                onClick={() => setSelectedTracksToDelete(null)}
                disabled={isDeletingTrack}
              >
                Cancelar
              </button>
              {activeDevice && selectedTracksToDelete.some(isTrackSyncedWithActiveDevice) ? (
                <>
                  <button 
                    className="btn-glass"
                    onClick={() => handleConfirmDeleteBatch(false)}
                    disabled={isDeletingTrack}
                  >
                    <Laptop size={15} />
                    {isDeletingTrack ? "Eliminando..." : "Sólo de la PC"}
                  </button>
                  <button 
                    className="btn-delete-danger" 
                    onClick={() => handleConfirmDeleteBatch(true)}
                    disabled={isDeletingTrack}
                  >
                    <Trash2 size={16} />
                    {isDeletingTrack ? "Eliminando..." : "Eliminar de ambos dispositivos"}
                  </button>
                </>
              ) : (
                <button 
                  className="btn-delete-danger" 
                  onClick={() => handleConfirmDeleteBatch(false)}
                  disabled={isDeletingTrack}
                >
                  <Trash2 size={16} />
                  {isDeletingTrack ? "Eliminando..." : deleteError ? 'Reintentar eliminación' : `Eliminar ${selectedTracksToDelete.length} archivos`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Selección de Ordenamiento para Móvil */}
      {showSortModal && (
        <div className="sort-modal-overlay" onClick={() => setShowSortModal(false)}>
          <div className="sort-modal-card" onClick={e => e.stopPropagation()}>
            <div className="sort-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <ArrowUpDown size={18} color="var(--neon-cyan)"/>
                <h3 style={{ margin: 0, fontSize: '16px', color: 'white' }}>Ordenar canciones</h3>
              </div>
              <button 
                className="btn-glass" 
                style={{ padding: '6px 8px', borderRadius: '50%' }}
                onClick={() => setShowSortModal(false)}
                aria-label="Cerrar modal de ordenamiento"
              >
                <X size={16}/>
              </button>
            </div>
            <div className="sort-modal-options">
              {SORT_OPTIONS.map(opt => {
                const isActive = sortRules.length > 0 && sortRules[0].key === opt.rules[0].key && sortRules[0].direction === opt.rules[0].direction;
                return (
                  <button
                    key={opt.id}
                    className={`sort-option-item ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      setSortRules(opt.rules);
                      setShowSortModal(false);
                      audioEngine.playUiSound("click");
                    }}
                  >
                    <span>{opt.label}</span>
                    {isActive && <Check size={16} color="var(--neon-cyan)"/>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Búsqueda de Metadatos en Lote */}
      <BatchMetadataModal
        isOpen={isBatchEnrichOpen}
        onClose={() => setIsBatchEnrichOpen(false)}
        selectedTracks={library.filter(t => selectedIds.has(t.id))}
        onFinished={() => { void fetchLibrary(); }}
      />
    </div></MotionConfig>
  );
}

export default App;
