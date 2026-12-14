import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { open as chooseFile } from "@tauri-apps/plugin-dialog";
import { ArrowDownToLine, Check, ExternalLink, FolderOpen, Globe, LoaderCircle, Music2, RefreshCw, Search, X } from "lucide-react";
import { FolderPickerModal } from "./FolderPickerModal";
import type { Track } from "../types";
import "./DownloadsView.css";

interface Capabilities {
  desktop: boolean;
  yt_dlp_version: string | null;
  yt_dlp_path?: string | null;
  ffmpeg_available: boolean;
  message: string;
}

interface MediaResult {
  id: string;
  title: string;
  artist: string;
  url: string;
  thumbnail: string | null;
  duration: number | null;
}

type BrowserName = 'chrome' | 'chromium' | 'firefox' | 'edge' | 'brave' | 'opera' | 'vivaldi' | 'safari';
type DownloadAuth = { source: 'none' } | { source: 'browser'; browser: BrowserName } | { source: 'file'; cookiesPath: string };
interface PlaylistPage {
  title: string; url: string; items: MediaResult[]; next_cursor: number | null;
  total: number | null; start: number; page_size: number; skipped: number;
}
interface PlaylistRun {
  id: string; title: string; url: string;
  status: 'discovering' | 'downloading' | 'cancelling' | 'completed' | 'completed_with_errors' | 'failed' | 'cancelled';
  discovered: number; total: number | null; completed: number; failed: number; cancelled: number; skipped: number; message: string;
}
interface BrowserPlaylist { current_url: string; playlist_url: string; kind: 'playlist' | 'radio'; }
const isRunningPlaylist = (run: PlaylistRun) => ['discovering', 'downloading', 'cancelling'].includes(run.status);
const playlistStatusLabels: Record<PlaylistRun['status'], string> = {
  discovering: 'Buscando canciones', downloading: 'Descargando lista', cancelling: 'Cancelando', completed: 'Lista completada',
  completed_with_errors: 'Completada con incidencias', failed: 'Error de lista', cancelled: 'Lista cancelada',
};
const sortPlaylists = (runs: PlaylistRun[]) => runs.sort((a, b) => Number(isRunningPlaylist(b)) - Number(isRunningPlaylist(a)) || b.id.localeCompare(a.id));
const browserNames: Record<BrowserName, string> = { chrome: 'Chrome', chromium: 'Chromium', firefox: 'Firefox', edge: 'Edge', brave: 'Brave', opera: 'Opera', vivaldi: 'Vivaldi', safari: 'Safari' };
const MAX_SELECTION = 300;
const MAX_PENDING = 300;
const isActive = (job: DownloadJob) => ['preparing', 'downloading', 'finalizing'].includes(job.status);
const isPending = (job: DownloadJob) => job.status === 'queued' || isActive(job);
function sortJobs(jobs: DownloadJob[]) {
  const priority = (job: DownloadJob) => isActive(job) ? 0 : job.status === 'queued' ? 1 : 2;
  return jobs.sort((a, b) => priority(a) - priority(b) || (isPending(a) ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id)));
}
function rememberedBrowser(): BrowserName {
  try { const value = localStorage.getItem('musync-download-browser'); return value && value in browserNames ? value as BrowserName : 'chrome'; }
  catch { return 'chrome'; }
}
function looksLikePlaylist(value: string) {
  try { const url = new URL(value); return url.searchParams.has('list') || /\/playlists?\//i.test(url.pathname); }
  catch { return false; }
}
function isRadioPlaylist(value: string) {
  try { return /^RD/i.test(new URL(value).searchParams.get('list') || ''); }
  catch { return false; }
}
const radioNotice = 'Esta reproducción es una radio dinámica: su enlace no representa una cola fija y puede cambiar. Guárdala como una lista de reproducción en YouTube Music y pega el enlace de esa lista para descargarla completa.';

interface DownloadJob {
  id: string;
  title: string;
  url: string;
  destination: string;
  format: string;
  status: "queued" | "preparing" | "downloading" | "finalizing" | "completed" | "failed" | "cancelled";
  progress: number | null;
  message: string;
  file_path: string | null;
}

interface DownloadsViewProps {
  musicDir: string;
  library?: Track[];
  onImport?: (directory: string) => void;
}

const statusLabels: Record<DownloadJob["status"], string> = {
  queued: "En espera", preparing: "Preparando", downloading: "Descargando", finalizing: "Guardando", completed: "Completada", failed: "Error", cancelled: "Cancelada",
};
const errorMessage = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return /cookie|decrypt|session|sign.?in|login|DPAPI|locked/i.test(message)
    ? `${message}\nInicia sesión de nuevo en el navegador elegido. Si sus cookies están bloqueadas, ciérralo antes de reintentar; también puedes elegir un archivo Netscape actualizado.`
    : message;
};
const durationLabel = (seconds: number | null) => seconds === null ? "" : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function validWebUrl(input: string): string {
  const url = new URL(input.trim());
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Introduce un enlace http o https sin credenciales.");
  return url.toString();
}

export function DownloadsView({ musicDir, library, onImport }: DownloadsViewProps) {
  const native = isTauri();
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [query, setQuery] = useState("");
  const [browserUrl, setBrowserUrl] = useState("https://music.youtube.com/");
  const [results, setResults] = useState<MediaResult[]>([]);
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(new Set());
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [selection, setSelection] = useState<Map<string, MediaResult>>(new Map());
  const [playlist, setPlaylist] = useState<PlaylistPage | null>(null);
  const [pageHistory, setPageHistory] = useState<number[]>([]);
  const [authSource, setAuthSource] = useState<DownloadAuth['source']>('none');
  const [authBrowser, setAuthBrowser] = useState<BrowserName>(rememberedBrowser);
  const [rememberBrowser, setRememberBrowser] = useState(false);
  const [cookiesPath, setCookiesPath] = useState('');
  const [authConsent, setAuthConsent] = useState(false);
  const searchRequest = useRef(0);
  const [format, setFormat] = useState("mp3");
  const [destination, setDestination] = useState(musicDir);
  const destinationEdited = useRef(false);
  useEffect(() => { if (!destinationEdited.current) setDestination(musicDir); }, [musicDir]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const jobsVersion = useRef(0);
  const [playlistRuns, setPlaylistRuns] = useState<PlaylistRun[]>([]);
  const playlistsVersion = useRef(0);
  const [capturing, setCapturing] = useState(false);
  const [cancellingPlaylists, setCancellingPlaylists] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shownJobs, setShownJobs] = useState(40);
  const selectedItems = [...selection.values()];
  const selected = selectedItems.length === 1 ? selectedItems[0] : null;
  const authReady = authSource === 'none' || (authConsent && (authSource !== 'file' || !!cookiesPath));
  const authentication = (): DownloadAuth => authSource === 'browser' ? { source: 'browser', browser: authBrowser }
    : authSource === 'file' ? { source: 'file', cookiesPath } : { source: 'none' };

  const resetSearch = () => {
    searchRequest.current += 1;
    setSearching(false); setResults([]); setDownloadedIds(new Set()); setSelection(new Map()); setPlaylist(null); setPageHistory([]); setSearched(false);
  };

  const refreshDownloadedStatus = async (currentResults: MediaResult[]) => {
    if (!currentResults.length) {
      setDownloadedIds(new Set());
      return;
    }
    const ids = currentResults.map(r => r.id).filter(Boolean);
    const titles = currentResults.map(r => r.title).filter(Boolean);
    const set = new Set<string>();

    for (const res of currentResults) {
      if (jobs.some(j => (j.status === 'completed' || j.progress === 100) && (j.url === res.url || (res.id && j.title.includes(res.id)) || (res.id && j.file_path?.includes(res.id))))) {
        set.add(res.id);
      }
    }

    if (library?.length) {
      for (const res of currentResults) {
        if (set.has(res.id)) continue;
        if (res.id && library.some(t => t.path.includes(`[${res.id}]`))) {
          set.add(res.id);
          continue;
        }
        const cleanTitle = res.title.toLowerCase().replace(/\s*\(.*?\)\s*|\s*\[.*?\]\s*/g, '').trim();
        const cleanArtist = res.artist.toLowerCase().trim();
        if (cleanTitle && library.some(t => {
          const tTitle = (t.title || '').toLowerCase().replace(/\s*\(.*?\)\s*|\s*\[.*?\]\s*/g, '').trim();
          const tArtist = (t.artist || '').toLowerCase().trim();
          return tTitle === cleanTitle && (!tArtist || !cleanArtist || tArtist.includes(cleanArtist) || cleanArtist.includes(tArtist));
        })) {
          set.add(res.id);
        }
      }
    }

    if (native) {
      try {
        const found = await invoke<string[]>('check_downloaded_media', {
          ids,
          titles,
          destination: destination || musicDir,
        });
        for (const id of found) set.add(id);
      } catch {
        // Ignored
      }
    }

    setDownloadedIds(set);
  };

  useEffect(() => {
    if (results.length) void refreshDownloadedStatus(results);
  }, [jobs, library, destination]);

  const refreshCapabilities = async () => {
    if (!native) return;
    try { setCapabilities(await invoke<Capabilities>("get_download_capabilities")); }
    catch (error) { setError(errorMessage(error)); }
  };

  useEffect(() => {
    if (!native) return;
    let disposed = false;
    let refreshing = false;
    let refreshingPlaylists = false;
    const unlisteners: Array<() => void> = [];
    const refreshJobs = async () => {
      if (refreshing) return;
      refreshing = true;
      const version = jobsVersion.current;
      try {
        const next = await invoke<DownloadJob[]>("list_download_jobs");
        // IPC can resolve after a newer progress event or start result. Do not
        // replace those updates with a snapshot taken before them.
        if (!disposed && version === jobsVersion.current) setJobs(sortJobs(next));
      } catch { /* Progress events remain available while a refresh fails. */ }
      finally { refreshing = false; }
    };
    const refreshPlaylists = async () => {
      if (refreshingPlaylists) return;
      refreshingPlaylists = true;
      const version = playlistsVersion.current;
      try {
        const next = await invoke<PlaylistRun[]>('list_playlist_downloads');
        if (!disposed && version === playlistsVersion.current) setPlaylistRuns(sortPlaylists(next));
      } catch { /* A later refresh recovers progress missed while changing views. */ }
      finally { refreshingPlaylists = false; }
    };
    void invoke<Capabilities>("get_download_capabilities").then(value => { if (!disposed) setCapabilities(value); }).catch(error => { if (!disposed) setError(errorMessage(error)); });
    void refreshJobs();
    void refreshPlaylists();
    const subscriptions = [
      listen<DownloadJob>("download-progress", ({ payload }) => {
        if (!disposed) {
          jobsVersion.current += 1;
          setJobs(current => sortJobs([payload, ...current.filter(job => job.id !== payload.id)]));
        }
      }),
      listen<string>("media-browser-url", ({ payload }) => { if (!disposed) setBrowserUrl(payload); }),
      listen<PlaylistRun>('playlist-download-progress', ({ payload }) => {
        if (!disposed) {
          playlistsVersion.current += 1;
          setPlaylistRuns(current => sortPlaylists([payload, ...current.filter(run => run.id !== payload.id)]));
        }
      }),
    ];
    subscriptions.forEach(subscription => {
      void subscription.then(unlisten => { if (disposed) unlisten(); else unlisteners.push(unlisten); }).catch(error => { if (!disposed) setError(errorMessage(error)); });
    });
    // Recover events missed while switching views and keep progress accurate after remounts.
    const timer = window.setInterval(() => { void refreshJobs(); void refreshPlaylists(); }, 2500);
    return () => { disposed = true; window.clearInterval(timer); unlisteners.forEach(unlisten => unlisten()); };
  }, [native]);

  useEffect(() => {
    setCancelling(current => current.filter(id => jobs.some(job => job.id === id && isPending(job))));
  }, [jobs]);

  useEffect(() => {
    setCancellingPlaylists(current => current.filter(id => playlistRuns.some(run => run.id === id && isRunningPlaylist(run))));
  }, [playlistRuns]);

  useEffect(() => {
    if (capabilities && !capabilities.ffmpeg_available && format !== "original") {
      setFormat("original");
    }
  }, [capabilities, format]);

  const search = async (value = query, asPlaylist = looksLikePlaylist(value), cursor = 1, history: number[] = [], keepSelection = false) => {
    if (!value.trim() || searching || !capabilities?.yt_dlp_version || !authReady) return;
    const request = ++searchRequest.current;
    setError(null); setNotice(null); setSearching(true); setResults([]); setSearched(false);
    if (!keepSelection) { setSelection(new Map()); setPlaylist(null); setPageHistory([]); }
    try {
      if (asPlaylist) {
        const next = await invoke<PlaylistPage>('list_media_playlist', { url: validWebUrl(value), cursor, pageSize: 150, auth: authentication() });
        if (request !== searchRequest.current) return;
        setPlaylist(next); setResults(next.items); setPageHistory(history);
        void refreshDownloadedStatus(next.items);
      } else {
        const next = await invoke<MediaResult[]>("search_media", { query: value.trim(), auth: authentication() });
        if (request !== searchRequest.current) return;
        setResults(next); setPlaylist(null);
        void refreshDownloadedStatus(next);
      }
      setSearched(true);
    } catch (error) { if (request === searchRequest.current) setError(errorMessage(error)); }
    finally { if (request === searchRequest.current) setSearching(false); }
  };

  const toggleSelected = (result: MediaResult, checked: boolean) => {
    if (checked && !selection.has(result.url) && selection.size >= MAX_SELECTION) { setNotice('Puedes seleccionar hasta 300 canciones por lote. Descarga esta selección antes de continuar.'); return; }
    setSelection(current => { const next = new Map(current); if (checked) next.set(result.url, result); else next.delete(result.url); return next; });
  };
  const selectVisible = (checked: boolean) => {
    const next = new Map(selection);
    if (!checked) {
      for (const result of results) next.delete(result.url);
      setSelection(next);
      return;
    }
    let addedCount = 0;
    let skippedCount = 0;
    for (const result of results) {
      if (downloadedIds.has(result.id)) {
        skippedCount += 1;
        continue;
      }
      if (next.size < MAX_SELECTION) {
        next.set(result.url, result);
        addedCount += 1;
      }
    }
    if (skippedCount > 0 && addedCount > 0) {
      setNotice(`${addedCount} canciones seleccionadas (${skippedCount} ya descargadas omitidas para evitar duplicados).`);
    } else if (skippedCount > 0 && addedCount === 0) {
      setNotice('Todas las canciones visibles ya están descargadas en tu biblioteca.');
    } else if (results.some(result => !next.has(result.url))) {
      setNotice('Se alcanzó el máximo de 300 canciones por lote.');
    }
    setSelection(next);
  };

  const pickCookies = async () => {
    setAuthConsent(false);
    try {
      const path = await chooseFile({ multiple: false, directory: false, title: 'Elegir archivo de cookies Netscape', filters: [{ name: 'Cookies Netscape', extensions: ['txt'] }] });
      if (typeof path === 'string') {
        const resolved = path.startsWith('content://')
          ? await invoke<string>('import_cookie_uri', { uri: path })
          : path;
        setCookiesPath(resolved);
        resetSearch();
      }
    } catch (error) { setError(errorMessage(error)); }
  };

  const capturePlaylist = async () => {
    if (capturing || searching || !authReady) return;
    setCapturing(true); setError(null); setNotice(null);
    try {
      const captured = await invoke<BrowserPlaylist>('get_media_browser_playlist');
      setBrowserUrl(captured.current_url); setQuery(captured.playlist_url);
      if (captured.kind === 'radio') { resetSearch(); setNotice(radioNotice); }
      else await search(captured.playlist_url, true);
    } catch (error) { setError(errorMessage(error)); }
    finally { setCapturing(false); }
  };

  const browse = async (external = false, value = browserUrl) => {
    setError(null); setNotice(null);
    try {
      const url = validWebUrl(value);
      if (external || !native) {
        if (native) await openUrl(url);
        else window.open(url, "_blank", "noopener,noreferrer");
        setNotice("Abierto en tu navegador. Inicia sesión allí si lo necesitas y copia el enlace de una canción o lista. Musync no solicita tu contraseña de Google.");
      } else setNotice(await invoke<string>("open_media_browser", { url }));
    } catch (error) { setError(errorMessage(error)); }
  };

  const startDownload = async () => {
    if (!selectedItems.length || starting || !destination.trim() || !authReady || selectedItems.length > availableSlots) return;
    setError(null); setNotice(null); setStarting(true);
    try {
      const args = { destination: destination.trim(), format, auth: authentication() };
      const created = playlist || selectedItems.length > 1
        ? await invoke<DownloadJob[]>('start_download_batch', { ...args, urls: selectedItems.map(item => item.url) })
        : [await invoke<DownloadJob>("start_download", { ...args, url: selectedItems[0].url })];
      localStorage.setItem("musync-download-directory", destination.trim());
      jobsVersion.current += 1;
      setJobs(current => sortJobs([...created.filter(job => !current.some(value => value.id === job.id)), ...current]));
      setSelection(new Map());
      setNotice(`${created.length === 1 ? 'Descarga añadida' : `${created.length} descargas añadidas`}. Se procesarán hasta tres a la vez; puedes cambiar de pestaña y seguir escuchando.`);
    } catch (error) { setError(errorMessage(error)); }
    finally { setStarting(false); }
  };

  const cancel = async (jobId: string) => {
    setCancelling(current => [...current, jobId]);
    try { await invoke("cancel_download", { jobId }); }
    catch (error) { setError(errorMessage(error)); setCancelling(current => current.filter(id => id !== jobId)); }
  };

  const startFullPlaylist = async () => {
    if (!playlist || starting || !destination.trim() || !authReady || isRadioPlaylist(playlist.url)) return;
    setError(null); setNotice(null); setStarting(true);
    try {
      const created = await invoke<PlaylistRun>('start_playlist_download', {
        url: playlist.url, destination: destination.trim(), format, auth: authentication(),
      });
      localStorage.setItem('musync-download-directory', destination.trim());
      playlistsVersion.current += 1;
      // A progress event can arrive before the start response. Preserve it.
      setPlaylistRuns(current => sortPlaylists(current.some(run => run.id === created.id) ? current : [created, ...current]));
      setSelection(new Map());
      setNotice('Lista completa añadida. Musync buscará todas sus canciones y descargará hasta tres a la vez. No necesitas recorrer las páginas; mantén la aplicación abierta.');
    } catch (error) { setError(errorMessage(error)); }
    finally { setStarting(false); }
  };

  const cancelPlaylist = async (runId: string) => {
    setCancellingPlaylists(current => [...current, runId]);
    try { await invoke('cancel_playlist_download', { runId }); }
    catch (error) { setError(errorMessage(error)); setCancellingPlaylists(current => current.filter(id => id !== runId)); }
  };

  const ready = native && !!capabilities?.yt_dlp_version;
  const activeJobs = jobs.filter(isActive).length;
  const queuedJobs = jobs.filter(job => job.status === 'queued').length;
  const availableSlots = Math.max(0, MAX_PENDING - activeJobs - queuedJobs);
  const missingSlots = Math.max(0, selectedItems.length - availableSlots);
  const runningPlaylists = playlistRuns.some(isRunningPlaylist);
  const activityRef = useRef<HTMLDivElement>(null);

  return <section className="downloads-view" aria-label="Explorador y descargas multimedia">
    <div className="downloads-heading">
      <div><span className="downloads-eyebrow">AMPLÍA TU BIBLIOTECA</span><h2>Explora y guarda música</h2><p>Guarda canciones sueltas o una lista completa de tu cuenta.</p></div>
      <div className="downloads-icon"><ArrowDownToLine size={25} /></div>
    </div>

    {!native ? <div className="downloads-notice" role="status">Las descargas y el selector de carpetas están disponibles en la aplicación de escritorio de Musync. En esta vista web puedes abrir los sitios en tu navegador.</div>
      : capabilities ? <div className={`downloads-capabilities ${!ready ? "unavailable" : ""}`}>
        <div><span className="downloads-dot" /><span title={capabilities.yt_dlp_path || undefined}>{capabilities.yt_dlp_version ? `yt-dlp ${capabilities.yt_dlp_version}` : capabilities.desktop ? "Motor no encontrado" : "Musync móvil"}</span>{(capabilities.desktop || !!capabilities.yt_dlp_version) && <span className="downloads-dim">· FFmpeg {capabilities.ffmpeg_available ? "disponible" : "no encontrado"}</span>}</div>
        <p>{capabilities.message}</p>
        {(capabilities.desktop || !!capabilities.yt_dlp_version) && <button className="downloads-text-button" onClick={() => void refreshCapabilities()}><RefreshCw size={14} /> Comprobar dependencias</button>}
      </div> : <p className="downloads-inline-status"><LoaderCircle className="downloads-spin" size={16} /> Comprobando motor de descargas…</p>}

    <div className="downloads-browser-card">
      <div className="downloads-section-title"><Globe size={18} /><h3>Explorador multimedia</h3></div>
      <div className="downloads-shortcuts">
        <button onClick={() => { setBrowserUrl("https://music.youtube.com/"); void browse(false, "https://music.youtube.com/"); }}>YouTube Music <ExternalLink size={13} /></button>
        <button onClick={() => { setBrowserUrl("https://www.youtube.com/"); void browse(false, "https://www.youtube.com/"); }}>YouTube <ExternalLink size={13} /></button>
        <button onClick={() => { setBrowserUrl("https://archive.org/details/audio"); void browse(false, "https://archive.org/details/audio"); }}>Internet Archive <ExternalLink size={13} /></button>
      </div>
      <div className="downloads-account-hint">
        <p>Para acceder a tu cuenta de Google, inicia sesión en tu navegador habitual. Google puede bloquear el acceso desde el explorador integrado; Musync no te pide tu contraseña.</p>
        <button className="downloads-secondary" onClick={() => void browse(true, 'https://music.youtube.com/')}><ExternalLink size={16} /> Abrir YouTube Music en navegador externo</button>
        <p>Este botón abre el navegador predeterminado del sistema. Inicia sesión en el mismo navegador que selecciones abajo; si usas otro, ábrelo directamente.</p>
      </div>
      <form className="downloads-browser-address" onSubmit={event => { event.preventDefault(); void browse(); }}>
        <label className="downloads-sr-only" htmlFor="media-browser-address">Dirección del explorador</label>
        <input id="media-browser-address" type="url" value={browserUrl} onChange={event => setBrowserUrl(event.target.value)} placeholder="https://music.youtube.com/" required />
        <button type="submit" className="downloads-secondary"><Globe size={16} /> Abrir</button>
        <button type="button" className="downloads-secondary" onClick={() => void browse(true)} title="Abrir en el navegador del sistema" aria-label="Abrir en el navegador del sistema"><ExternalLink size={17} /></button>
      </form>
      <div className="downloads-browser-hint"><p>{capabilities?.desktop ? "Reproduce una lista en el mini navegador y cárgala aquí con el botón de abajo. En tu navegador habitual, copia y pega el enlace que incluya la lista (list=…)." : ready ? "Los sitios se abren en el navegador del dispositivo. Copia el enlace y pégalo abajo para buscar o descargar directamente en Android." : "Los sitios se abren en el navegador del dispositivo. Copia o comparte el enlace para descargarlo con Musync para escritorio."}</p><button className="downloads-text-button" disabled={!ready || searching || !authReady} onClick={() => { setQuery(browserUrl); void search(browserUrl); }}>Inspeccionar este enlace</button></div>
      {capabilities?.desktop && <div className="downloads-capture">
        <button className="downloads-secondary" disabled={!ready || searching || capturing || !authReady} onClick={() => void capturePlaylist()}>{capturing ? <LoaderCircle className="downloads-spin" size={16} /> : <Music2 size={16} />}Cargar lista en reproducción</button>
        <p>Lee la lista del enlace abierto en el mini navegador. Las radios y las canciones añadidas manualmente a la cola del sitio pueden diferir de la lista guardada.</p>
      </div>}
    </div>

    <section className="downloads-auth-card" aria-label="Sesión para buscar y descargar">
      <div className="downloads-section-title"><h3>Sesión para buscar y descargar</h3></div>
      <label className="downloads-field">Acceso a tu cuenta<select aria-label="Fuente de sesión" value={authSource} disabled={!ready || starting} onChange={event => { setAuthSource(event.target.value as DownloadAuth['source']); setAuthConsent(false); resetSearch(); }}>
        <option value="none">Sin sesión</option>
        <option value="browser">Usar sesión de un navegador</option>
        <option value="file">Archivo de cookies Netscape</option>
      </select></label>
      {authSource === 'none' ? <p className="downloads-auth-note">Los enlaces públicos funcionan sin acceso a tu cuenta. Para tus listas privadas, elige una fuente y autoriza su uso.</p> : <>
        {authSource === 'browser' ? <div className="downloads-auth-browser">
          <label className="downloads-field">Navegador donde iniciaste sesión<select aria-label="Navegador de la sesión" value={authBrowser} onChange={event => {
            const value = event.target.value as BrowserName; setAuthBrowser(value); setAuthConsent(false); resetSearch();
            if (rememberBrowser) localStorage.setItem('musync-download-browser', value);
          }}>{Object.entries(browserNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="downloads-checkbox-line"><input type="checkbox" checked={rememberBrowser} onChange={event => {
            setRememberBrowser(event.target.checked);
            if (event.target.checked) localStorage.setItem('musync-download-browser', authBrowser);
            else localStorage.removeItem('musync-download-browser');
          }} />Recordar sólo el nombre del navegador</label>
          <p className="downloads-auth-note">yt-dlp usa el perfil utilizado más recientemente del navegador elegido. Si tienes varias cuentas o perfiles, usa un archivo de cookies exportado del perfil que necesitas. Elegir el navegador todavía no lee sus cookies.</p>
        </div> : <div className="downloads-auth-file">
          <button className="downloads-secondary" onClick={() => void pickCookies()}><FolderOpen size={16} /> Elegir archivo de cookies</button>
          <span className="downloads-cookie-path">{cookiesPath || 'Ningún archivo elegido'}</span>
          <p className="downloads-auth-note">Elige un archivo de texto en formato Netscape. Su contenido no se muestra ni se guarda en las preferencias de Musync.</p>
        </div>}
        <label className="downloads-checkbox-line downloads-consent"><input type="checkbox" checked={authConsent} disabled={authSource === 'file' && !cookiesPath} onChange={event => { setAuthConsent(event.target.checked); resetSearch(); }} />
          Autorizo a yt-dlp a usar las cookies de esta fuente para las búsquedas y descargas que solicite.
        </label>
        <p className="downloads-auth-note">Esta autorización no se recuerda al volver a abrir Explorar. Las descargas que ya solicitaste conservan su acceso hasta terminar o cancelarlas. Si las cookies caducan o están bloqueadas, inicia sesión de nuevo o elige un archivo actualizado.</p>
      </>}
    </section>

    <form className="downloads-search" onSubmit={event => { event.preventDefault(); void search(); }}>
      <label className="downloads-sr-only" htmlFor="download-search">Buscar música o pegar enlace</label>
      <Search size={19} aria-hidden="true" />
      <input id="download-search" placeholder="Canción, artista o enlace de una lista…" value={query} onChange={event => setQuery(event.target.value)} maxLength={8192} disabled={!ready} />
      <button className="downloads-primary" disabled={!ready || searching || !query.trim() || !authReady}>{searching ? <LoaderCircle className="downloads-spin" size={17} /> : <Search size={17} />}{searching ? "Buscando…" : looksLikePlaylist(query) ? 'Cargar lista' : "Buscar"}</button>
    </form>
    {!looksLikePlaylist(query) && /^https?:\/\//i.test(query) && <button className="downloads-text-button downloads-load-list" disabled={!ready || searching || !authReady} onClick={() => void search(query, true)}>Cargar este enlace como lista</button>}
    {error && <div className="downloads-error" role="alert">{error}<button onClick={() => setError(null)} aria-label="Cerrar error"><X size={17} /></button></div>}
    {notice && <p className="downloads-notice" role="status">{notice}</p>}
    {searched && results.length === 0 && <p className="downloads-empty" role="status">No encontramos resultados. Prueba otra búsqueda o pega el enlace directo de una canción.</p>}

    {(playlist || selectedItems.length > 0) && <div className="downloads-selection">
      <div className="downloads-section-title"><ArrowDownToLine size={19} /><h3>{playlist ? `Guardar «${playlist.title}»` : selected ? `Guardar «${selected.title}»` : `Guardar ${selectedItems.length} canciones seleccionadas`}</h3></div>
      <div className="downloads-options">
        <label>Formato<select aria-label="Formato de descarga" value={format} onChange={event => setFormat(event.target.value)}>
          <option value="original">Audio original · mejor calidad disponible</option>
          <option value="mp3" disabled={!capabilities?.ffmpeg_available}>MP3 · compatible con todos tus dispositivos</option>
          <option value="video" disabled={!capabilities?.ffmpeg_available}>Vídeo · calidad original</option>
        </select></label>
        <label>Carpeta de destino<div className="downloads-destination"><input aria-label="Carpeta de destino" value={destination} onChange={event => { destinationEdited.current = true; setDestination(event.target.value); }} placeholder="Elige una carpeta" /><button onClick={() => setPickerOpen(true)} aria-label="Elegir carpeta de descargas" title="Elegir carpeta"><FolderOpen size={19} /></button></div></label>
      </div>
      {playlist && <p className="downloads-auth-note">Descarga la lista completa sin seleccionar canciones ni recorrer las páginas, también si supera las 300 canciones. Para guardar sólo algunas, márcalas abajo.</p>}
      {playlist && isRadioPlaylist(playlist.url) && <p className="downloads-notice">{radioNotice}</p>}
      <div className="downloads-selection-footer">
        <button className="downloads-text-button" onClick={() => void browse(true, selected?.url || playlist!.url)}><ExternalLink size={14} /> Ver fuente</button>
        <div className="downloads-selection-actions">
          {selectedItems.length > 0 && <button className={playlist ? 'downloads-secondary' : 'downloads-primary'} onClick={() => void startDownload()} disabled={!ready || starting || !destination.trim() || !authReady || missingSlots > 0} aria-describedby="download-queue-availability">{starting ? <LoaderCircle className="downloads-spin" size={17} /> : <ArrowDownToLine size={17} />}Descargar selección</button>}
          {playlist && <button className="downloads-primary" onClick={() => void startFullPlaylist()} disabled={!ready || starting || searching || !destination.trim() || !authReady || isRadioPlaylist(playlist.url)}>{starting ? <LoaderCircle className="downloads-spin" size={17} /> : <ArrowDownToLine size={17} />}Descargar lista completa</button>}
        </div>
      </div>
    </div>}

    {ready && <section className="downloads-queue-summary" aria-label="Resumen de la cola">
      <div className="downloads-section-title"><ArrowDownToLine size={19} /><h3>Cola de descargas</h3><span>{activeJobs} en curso · {queuedJobs} en espera</span></div>
      <div className="downloads-location">
        <strong>Carpeta de descarga</strong>
        <p>{destination || 'Configura la carpeta de música en Biblioteca.'}</p>
        <p className="downloads-dim">Audio: Artista / Álbum / Canción. Se usan las etiquetas del archivo y los datos de la fuente; sin datos, Artista desconocido / Sin álbum. Los vídeos se guardan directamente en la carpeta de destino.</p>
        {musicDir && destination !== musicDir && <button className="downloads-text-button" onClick={() => { destinationEdited.current = false; setDestination(musicDir); }}>Usar carpeta de la biblioteca</button>}
      </div>
      <p id="download-queue-availability" aria-live="polite">
        {missingSlots > 0
          ? `Tu selección tiene ${selectedItems.length} canciones. Espera a que terminen o cancela ${missingSlots} ${missingSlots === 1 ? 'descarga' : 'descargas'} para añadirla.`
          : availableSlots === 0
            ? 'Cola llena. Podrás añadir más canciones cuando termine o canceles una descarga.'
            : activeJobs + queuedJobs === 0 && !runningPlaylists
              ? `Cola libre. Puedes solicitar nuevas descargas (${availableSlots} espacios disponibles).`
              : `Puedes añadir ${availableSlots} ${availableSlots === 1 ? 'canción' : 'canciones'} más sin esperar a que termine la cola.`}
      </p>
      <p className="downloads-dim">{availableSlots} de {MAX_PENDING} espacios disponibles · Hasta 3 descargas simultáneas.</p>
      {runningPlaylists && <p className="downloads-dim">Hay listas completas en curso: añadirán canciones a medida que se liberen espacios.</p>}
      {jobs.filter(isActive).slice(0, 3).map(job => <div className="downloads-queue-track" key={job.id}>
        <div><strong title={job.title}>{job.title}</strong><span>{statusLabels[job.status]}{job.status === 'downloading' && job.progress !== null ? ` · ${job.progress.toFixed(0)}%` : ''}</span></div>
        <progress max={100} value={job.status === 'downloading' ? job.progress ?? undefined : undefined} aria-label={`Avance de ${job.title}`} />
      </div>)}
      {jobs.length > 0 && <button className="downloads-text-button" onClick={() => { activityRef.current?.scrollIntoView({ block: 'start' }); activityRef.current?.focus({ preventScroll: true }); }}>Ver actividad de descargas</button>}
    </section>}

    {(results.length > 0 || playlist) && <div className="downloads-results" role={playlist ? 'group' : 'radiogroup'} aria-label={playlist ? 'Canciones de la lista' : 'Elige un resultado para descargar'}>
      {playlist ? <div className="downloads-playlist-heading"><h3>{playlist.title}</h3><p className="downloads-results-count">{results.length} canciones disponibles en esta página{playlist.total !== null ? ` · ${playlist.total} entradas en la lista` : ''} · Hasta 150 entradas por página</p>
        {playlist.skipped > 0 && <p className="downloads-auth-note">{playlist.skipped} entradas no disponibles se omitieron en esta página.</p>}
        <div className="downloads-playlist-selection">
          <label className="downloads-checkbox-line">
            <input
              type="checkbox"
              disabled={!results.length || searching}
              checked={results.length > 0 && results.filter(r => !downloadedIds.has(r.id)).length > 0 && results.filter(r => !downloadedIds.has(r.id)).every(r => selection.has(r.url))}
              onChange={event => selectVisible(event.target.checked)}
            />
            Seleccionar todas las visibles {results.some(r => downloadedIds.has(r.id)) ? '(omite ya descargadas)' : ''}
          </label>
          <span>{selection.size} seleccionadas · máximo 300</span>
          {selection.size > 0 && <button className="downloads-text-button" onClick={() => setSelection(new Map())}>Limpiar selección</button>}
        </div>
        {results.some(r => downloadedIds.has(r.id)) && (
          <p className="downloads-auth-note">
            {results.filter(r => downloadedIds.has(r.id)).length} de {results.length} canciones de esta lista ya están en tu biblioteca.
          </p>
        )}
      </div> : <p className="downloads-results-count">{results.length} resultados · Selecciona uno para ver las opciones de descarga</p>}
      {results.map((result, index) => {
        const isDownloaded = downloadedIds.has(result.id);
        return (
          <label className={`downloads-result ${selection.has(result.url) ? "selected" : ""} ${isDownloaded ? "downloaded" : ""}`} key={`${result.id}-${index}`}>
            <input
              type={playlist ? 'checkbox' : 'radio'}
              name={playlist ? undefined : 'media-result'}
              checked={selection.has(result.url)}
              onChange={event => playlist ? toggleSelected(result, event.target.checked) : setSelection(new Map([[result.url, result]]))}
              aria-label={`Seleccionar ${result.title} de ${result.artist}`}
            />
            <div className="downloads-thumbnail">
              {result.thumbnail ? <img src={result.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.style.display = "none"; }} /> : <Music2 size={23} />}
            </div>
            <div className="downloads-result-text">
              <div className="downloads-result-title-row">
                <strong>{result.title}</strong>
                {isDownloaded && (
                  <span className="downloads-badge-downloaded" title="Esta canción ya está en tu biblioteca">
                    <Check size={11} /> Descargada
                  </span>
                )}
              </div>
              <span>{result.artist}</span>
            </div>
            <span className="downloads-duration">{durationLabel(result.duration)}</span>
            {selection.has(result.url) && <Check size={17} className="downloads-selected-check" />}
          </label>
        );
      })}
      {playlist && <nav className="downloads-pagination" aria-label="Páginas de la lista">
        <button className="downloads-secondary" disabled={searching || !pageHistory.length || !authReady} onClick={() => void search(playlist.url, true, pageHistory[pageHistory.length - 1], pageHistory.slice(0, -1), true)}>Página anterior</button>
        <span>Página {pageHistory.length + 1}</span>
        <button className="downloads-secondary" disabled={searching || playlist.next_cursor === null || !authReady} onClick={() => void search(playlist.url, true, playlist.next_cursor!, [...pageHistory, playlist.start], true)}>Página siguiente</button>
      </nav>}
    </div>}


    {playlistRuns.length > 0 && <section className="downloads-playlist-runs" aria-label="Descargas de listas completas">
      <div className="downloads-section-title"><h3>Listas completas</h3></div>
      {playlistRuns.map(run => <article className={`downloads-job downloads-playlist-run ${run.status}`} key={run.id}>
        <div className="downloads-job-header"><strong title={run.title}>{run.title}</strong><span>{playlistStatusLabels[run.status]}</span>
          {isRunningPlaylist(run) && <button className="downloads-cancel" disabled={run.status === 'cancelling' || cancellingPlaylists.includes(run.id)} onClick={() => void cancelPlaylist(run.id)} aria-label={`Cancelar lista ${run.title}`} title="Cancelar toda la lista">{run.status === 'cancelling' || cancellingPlaylists.includes(run.id) ? <LoaderCircle className="downloads-spin" size={17} /> : <X size={17} />}</button>}
        </div>
        {isRunningPlaylist(run) && <progress max={Math.max(1, run.total ?? run.discovered)} value={run.total === null && run.status === 'discovering' ? undefined : run.completed + run.failed + run.cancelled} aria-label={`Progreso de la lista ${run.title}`} />}
        <p className="downloads-playlist-counts">{run.completed} descargadas{run.total !== null ? ` de ${run.total}` : ` · ${run.discovered} encontradas`}{run.failed > 0 ? ` · ${run.failed} con error` : ''}{run.cancelled > 0 ? ` · ${run.cancelled} canceladas` : ''}{run.skipped > 0 ? ` · ${run.skipped} no disponibles` : ''}</p>
        <p>{run.status === 'failed' ? errorMessage(run.message) : run.message}</p>
        {isRunningPlaylist(run) && <p>Puedes cambiar de pestaña. Mantén Musync abierto para que continúe la lista.</p>}
      </article>)}
    </section>}

    <div className="downloads-jobs" ref={activityRef} tabIndex={-1}>
      <div className="downloads-section-title"><h3>Actividad de descargas</h3><span>{activeJobs} en curso · {queuedJobs} en espera</span></div>
      {!!queuedJobs && <p className="downloads-auth-note">La cola continúa al cambiar de pestaña. Mantén Musync abierto: las descargas pendientes no se conservan al cerrar la aplicación.</p>}
      {jobs.length === 0 ? <div className="downloads-empty"><ArrowDownToLine size={26} /><p>Las descargas que elijas aparecerán aquí con su progreso.</p></div>
        : jobs.slice(0, shownJobs).map(job => <article className={`downloads-job ${job.status}`} key={job.id}>
          <div className="downloads-job-header"><strong title={job.title}>{job.title}</strong><span>{statusLabels[job.status]}{job.progress !== null && job.status === "downloading" ? ` · ${job.progress.toFixed(0)}%` : ""}</span>
            {(job.status === "queued" || job.status === "preparing" || job.status === "downloading") && <button className="downloads-cancel" disabled={cancelling.includes(job.id)} onClick={() => void cancel(job.id)} aria-label={`Cancelar descarga ${job.title}`} title="Cancelar descarga">{cancelling.includes(job.id) ? <LoaderCircle className="downloads-spin" size={17} /> : <X size={17} />}</button>}
          </div>
          {["preparing", "downloading", "finalizing"].includes(job.status) && <progress max={100} value={job.progress ?? undefined} aria-label={`Progreso de ${job.title}`} />}
          <p>{job.status === 'failed' ? errorMessage(job.message) : job.message}</p><span className="downloads-job-path" title={job.file_path || job.destination}>{job.file_path ? "Archivo: " : "Carpeta base: "}{job.file_path || job.destination}</span>
          {job.status === "completed" && <div className="downloads-job-actions">{job.file_path && capabilities?.desktop !== false && <button className="downloads-text-button" onClick={() => void revealItemInDir(job.file_path!).catch(error => setError(errorMessage(error)))}><FolderOpen size={14} /> Mostrar archivo</button>}{onImport && job.format !== "video" && <button className="downloads-text-button" onClick={() => { onImport(job.destination); setNotice("Escaneo solicitado. Consulta la biblioteca para ver los archivos importados."); }}><Music2 size={14} /> Añadir carpeta a la biblioteca</button>}</div>}
        </article>)}
      {jobs.length > shownJobs && <button className="downloads-secondary" onClick={() => setShownJobs(current => current + 40)}>Mostrar más descargas ({jobs.length - shownJobs} restantes)</button>}
    </div>
    <FolderPickerModal isOpen={pickerOpen} initialPath={destination || musicDir} onClose={() => setPickerOpen(false)} onSelect={path => { destinationEdited.current = true; setDestination(path); localStorage.setItem("musync-download-directory", path); }} />
  </section>;
}
