import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { RefreshCw } from 'lucide-react';
import './MetadataSyncPanel.css';

export type PortableMetadata = { title: string | null; artist: string | null; album: string | null; year: number | null; genre: string | null; lyrics: string | null; cover: string | null };
export type MetadataConflict = { track_id: number; key: string; title: string; fields: string[]; local: PortableMetadata; remote: PortableMetadata; local_token: string; remote_token: string };
export type MetadataSyncReport = { updated: number; covers: number; conflicts: MetadataConflict[]; warnings: string[] };
export type DeviceSyncReport = { track_ids: number[]; copied?: number; skipped?: number; metadata: MetadataSyncReport };
export const resolutionFor = (conflict: MetadataConflict, choice: 'local' | 'remote') => ({ key: conflict.key, choice, local_token: conflict.local_token, remote_token: conflict.remote_token });
const fields = { title: 'Título', artist: 'Artista', album: 'Álbum', year: 'Año', genre: 'Género', lyrics: 'Letra', cover: 'Portada' };

export function MetadataConflictList({ report, busy, onResolve, localLabel = 'Este dispositivo', remoteLabel = 'Datos recibidos' }: {
  report: MetadataSyncReport | null; busy: boolean; onResolve: (conflict: MetadataConflict, choice: 'local' | 'remote') => void; localLabel?: string; remoteLabel?: string;
}) {
  if (!report) return null;
  return <div className="metadata-sync-results">
    <p role="status">{report.updated} canciones con datos actualizados · {report.covers} portadas transferidas · {report.conflicts.length} conflictos pendientes</p>
    {report.warnings.length > 0 && <details open><summary>No se completó todo el intercambio ({report.warnings.length})</summary><ul>{report.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul></details>}
    {report.conflicts.map(conflict => <section className="metadata-sync-conflict" key={`${conflict.track_id}-${conflict.key}`} aria-label={`Conflicto: ${conflict.title}`}>
      <h4>{conflict.title}</h4><p>Ambos cambiaron: {conflict.fields.join(', ')}. Elige qué versión completa conservar para esta canción.</p>
      <div className="metadata-sync-versions">{(['local', 'remote'] as const).map(side => <div key={side}><strong>{side === 'local' ? localLabel : remoteLabel}</strong><dl>{(Object.keys(fields) as (keyof PortableMetadata)[]).filter(key => conflict.local[key] !== conflict.remote[key]).map(key => <div key={key}><dt>{fields[key]}</dt><dd>{key === 'cover' ? (conflict[side][key] ? 'Portada diferente' : 'Sin portada') : String(conflict[side][key] ?? 'Sin dato')}</dd></div>)}</dl><button className="btn-glass" disabled={busy} onClick={() => onResolve(conflict, side)}>Conservar {side === 'local' ? localLabel : remoteLabel}</button></div>)}</div>
    </section>)}
  </div>;
}

export function MetadataSyncPanel() {
  const android = /Android/i.test(navigator.userAgent);
  const [granted, setGranted] = useState(!android);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [report, setReport] = useState<MetadataSyncReport | null>(null);
  useEffect(() => {
    const check = () => { void invoke<{ granted: boolean }>('metadata_storage_access', { request: false }).then(result => setGranted(result.granted)).catch(() => {}); };
    check(); window.addEventListener('focus', check); document.addEventListener('visibilitychange', check);
    return () => { window.removeEventListener('focus', check); document.removeEventListener('visibilitychange', check); };
  }, []);
  const synchronize = async () => {
    setBusy(true); setMessage('Revisando cambios entre dispositivos…');
    try { setReport(await invoke<MetadataSyncReport>('synchronize_local_metadata')); setMessage('Revisión terminada.'); }
    catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  };
  const resolve = async (conflict: MetadataConflict, choice: 'local' | 'remote') => {
    setBusy(true);
    try { await invoke('resolve_local_metadata_conflict', { trackId: conflict.track_id, resolution: resolutionFor(conflict, choice) }); await synchronize(); }
    catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  };
  return <section className="metadata-sync-panel" aria-labelledby="metadata-sync-title">
    <h3 id="metadata-sync-title">Datos entre dispositivos</h3>
    <p>Al transferir canciones desde la PC, Musync incluye tus datos, letras y portadas. Vuelve a analizar la biblioteca para recibirlos. Las ediciones de canciones enlazadas se preparan para la próxima sincronización por USB.</p>
    <p>Usa esta revisión para recibir cambios y enviar ediciones pendientes. En la PC, abre el dispositivo conectado y pulsa «Sincronizar datos y portadas» para intercambiar los cambios de las canciones que ya están copiadas.</p>
    {android && !granted && <div className="metadata-sync-permission"><p>Para intercambiar los datos adjuntos en la carpeta de música, activa el acceso a archivos de Musync en los ajustes de Android. Escuchar música y ver las portadas embebidas sigue disponible sin este permiso.</p><button className="btn-glass" onClick={() => { void invoke('metadata_storage_access', { request: true }).catch(error => setMessage(String(error))); }}>Configurar acceso a archivos</button></div>}
    <button className="btn-glass" disabled={busy || !granted} onClick={synchronize}><RefreshCw size={16} className={busy ? 'spin' : ''}/> Revisar y sincronizar datos</button>
    {message && <p role="status">{message}</p>}
    <MetadataConflictList report={report} busy={busy} onResolve={resolve}/>
  </section>;
}
