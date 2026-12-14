import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Search, Save, X, ExternalLink, ImagePlus, ImageIcon } from 'lucide-react';
import { getCoverUrl, handleCoverError } from '../utils/covers';
import type { Track } from '../types';
import './MetadataEditor.css';

type Candidate = { id: number; title: string | null; artist: string | null; album: string | null; year: number | null; genre: string | null; artwork_url: string | null; source_url: string | null; duration?: number | null; country?: string };
type LyricsLookup = { status: 'found' | 'not_found' | 'unavailable' | 'missing_metadata' | 'instrumental'; lyrics: string | null };
const lyricMessage = (result: LyricsLookup) => ({ found: 'Letra encontrada en LRCLib. Revisa el borrador antes de guardar.', not_found: 'No se encontró una letra que coincida con esta grabación.', unavailable: 'No se pudo consultar LRCLib. Puedes revisar y guardar los demás datos.', missing_metadata: 'Escribe título y artista para buscar también la letra.', instrumental: 'LRCLib identifica esta grabación como instrumental.' })[result.status];
export function MetadataEditor({ track, onClose, onSaved }: { track: Track; onClose: () => void; onSaved: (track: Track) => void }) {
  const initialFilename = track.path.split('/').pop() ?? '';
  const [fileName, setFileName] = useState(initialFilename);
  const [form, setForm] = useState({ title: track.title ?? '', artist: track.artist ?? '', album: track.album ?? '', year: track.year?.toString() ?? '', genre: track.genre ?? '', lyrics: track.lyrics ?? '' });
  const [customQuery, setCustomQuery] = useState<string | null>(null);
  const [country, setCountry] = useState('MX');
  const query = customQuery ?? [form.artist.trim(), form.title.trim() || form.album.trim()].filter(Boolean).join(' ');
  const [manualCover, setManualCover] = useState<{path: string; preview: string; name: string} | null>(null);
  const [coverMessage, setCoverMessage] = useState('');
  const [selectedCandidateCountry, setSelectedCandidateCountry] = useState<string | null>(null);
  const [candidateArtwork, setCandidateArtwork] = useState<string | null>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const [results, setResults] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [writeToFile, setWriteToFile] = useState(false);
  const [message, setMessage] = useState('');
  const [lyricsMessage, setLyricsMessage] = useState('');
  const [selectedCandidateId, setSelectedCandidateId] = useState<number | null>(null);
  const formRef = useRef(form);
  formRef.current = form;
  const manualLyrics = useRef(Boolean(track.lyrics?.trim()));
  const lookupSerial = useRef(0);
  const dialog = useRef<HTMLDivElement>(null);
  const latest = useRef({ busy, onClose });
  latest.current = { busy, onClose };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    dialog.current?.querySelector<HTMLInputElement>('input')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (!latest.current.busy) latest.current.onClose(); return; }
      if (e.key === 'Tab') {
        const nodes = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not([hidden]), select, textarea, a[href]') ?? []);
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, [track.id]);
  const lookupLyrics = async (identity: typeof form, serial: number) => {
    if (manualLyrics.current && identity.lyrics.trim()) {
      setLyricsMessage('Se conserva la letra existente. Vacía el campo si quieres buscar otra.');
      return;
    }
    setLyricsMessage('Buscando también la letra en LRCLib…');
    try {
      const result = await invoke<LyricsLookup>('preview_track_lyrics', { artist: identity.artist.trim(), title: identity.title.trim(), album: identity.album.trim() || null, duration: track.duration });
      if (serial !== lookupSerial.current) return;
      const current = formRef.current;
      if (current.artist !== identity.artist || current.title !== identity.title || current.album !== identity.album) {
        setLyricsMessage('Cambiaste la identificación de la canción. Busca otra vez para consultar su letra.');
        return;
      }
      if (manualLyrics.current && current.lyrics.trim()) {
        setLyricsMessage('Se conserva la letra que editaste durante la búsqueda.');
        return;
      }
      if (result.lyrics) setForm(previous => ({ ...previous, lyrics: result.lyrics! }));
      setLyricsMessage(lyricMessage(result));
    } catch {
      if (serial === lookupSerial.current) setLyricsMessage('No se pudo consultar LRCLib. Puedes revisar y guardar los demás datos.');
    }
  };
  const search = async () => {
    if (!query.trim() || busy) return;
    const serial = ++lookupSerial.current;
    setBusy(true); setResults([]); setMessage('Buscando coincidencias…');
    await Promise.allSettled([
      invoke<Candidate[]>('search_track_metadata', { query: query.trim(), title: customQuery === null ? formRef.current.title.trim() || null : null, artist: customQuery === null ? formRef.current.artist.trim() || null : null, album: customQuery === null ? formRef.current.album.trim() || null : null, duration: track.duration, country }).then(matches => {
        if (serial !== lookupSerial.current) return;
        setResults(matches);
        setMessage(matches.length ? 'Selecciona una coincidencia para revisar datos, portada y letra antes de guardar.' : 'No se encontraron coincidencias de datos. Corrige título y artista, prueba otro catálogo o elige tu propia portada.');
      }).catch(error => { if (serial === lookupSerial.current) setMessage(String(error)); }),
      lookupLyrics(formRef.current, serial),
    ]);
    if (serial === lookupSerial.current) setBusy(false);
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try {
      let currentTrack = track;
      if (fileName.trim() && fileName.trim() !== initialFilename) {
        currentTrack = await invoke<Track>('rename_track_file', {
          trackId: track.id,
          newFilename: fileName.trim(),
        });
      }
      const updated = await invoke<Track>('save_track_metadata', { trackId: currentTrack.id, writeToFile, candidateId: selectedCandidateId, candidateCountry: selectedCandidateCountry, coverPath: manualCover?.path ?? null, metadata: { ...form, title: form.title.trim() || null, artist: form.artist.trim() || null, album: form.album.trim() || null, genre: form.genre.trim() || null, year: form.year ? Number(form.year) : null, lyrics: form.lyrics || null } });
      onSaved(updated); onClose();
    } catch (error) { setMessage(String(error)); } finally { setBusy(false); }
  };
  const apply = async (candidate: Candidate) => {
    const serial = ++lookupSerial.current;
    const previous = formRef.current;
    const next = { ...previous, title: candidate.title ?? previous.title, artist: candidate.artist ?? previous.artist, album: candidate.album ?? previous.album, year: candidate.year?.toString() ?? previous.year, genre: candidate.genre ?? previous.genre, lyrics: manualLyrics.current ? previous.lyrics : '' };
    setBusy(true); setSelectedCandidateId(candidate.id); setSelectedCandidateCountry(candidate.country ?? country); setCandidateArtwork(candidate.artwork_url); setCustomQuery(null); setForm(next); formRef.current = next;
    setMessage(manualCover ? 'Candidato preparado. Se conservará la portada que elegiste manualmente al guardar.' : 'Candidato preparado. Revisa si corresponde al álbum correcto; su portada se descargará al guardar.');
    await lookupLyrics(next, serial);
    if (serial === lookupSerial.current) setBusy(false);
  };
  const chooseCover = async (file: File | undefined) => {
    if (!file) return;
    if (file.size === 0 || file.size > 10 * 1024 * 1024) { setCoverMessage('Elige una imagen de hasta 10 MB.'); return; }
    setBusy(true); setCoverMessage('Verificando la imagen…');
    try {
      const preview = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('No se pudo leer la imagen'));
        reader.onerror = () => reject(new Error('No se pudo leer la imagen'));
        reader.readAsDataURL(file);
      });
      const path = await invoke<string>('prepare_cover_art', { dataBase64: preview.slice(preview.indexOf(',') + 1) });
      setManualCover({path, preview, name: file.name});
      setCoverMessage('Portada preparada. Se aplicará únicamente al guardar los cambios.');
    } catch (error) { setCoverMessage(String(error)); }
    finally { setBusy(false); if (coverInput.current) coverInput.current.value = ''; }
  };
  return <div className="metadata-overlay" onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <div className="metadata-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="metadata-title">
      <header><h3 id="metadata-title">Información de la canción</h3><button className="btn-icon" aria-label="Cerrar editor" onClick={onClose} disabled={busy}><X/></button></header>
      <form onSubmit={save}>
        {([['title','Título'],['artist','Artista'],['album','Álbum'],['year','Año'],['genre','Género']] as const).map(([key,label]) => <label key={key}>{label}<input type={key === 'year' ? 'number' : 'text'} min={key === 'year' ? 1 : undefined} max={key === 'year' ? 9999 : undefined} value={form[key]} onChange={e=>{ const changesIdentity = key === 'title' || key === 'artist' || key === 'album'; setForm({...form,[key]:e.target.value,...(changesIdentity && !manualLyrics.current ? {lyrics:''} : {})}); if (changesIdentity) { setCustomQuery(null); if (!manualLyrics.current) setLyricsMessage('Busca de nuevo para consultar la letra con los datos corregidos.'); } }}/></label>)}
        <label className="metadata-wide">Nombre del archivo (en disco)<input type="text" value={fileName} onChange={e => setFileName(e.target.value)} placeholder="nombre_cancion.mp3" /></label>
        <div className="metadata-wide metadata-artwork-picker">
          <div className="metadata-artwork-preview">{manualCover || candidateArtwork || track.cover_path ? <img alt="Portada de la canción" src={manualCover?.preview ?? candidateArtwork ?? getCoverUrl(track.cover_path)} onError={event => handleCoverError(event, track.cover_path)}/> : <ImageIcon size={30}/>}</div>
          <div className="metadata-artwork-options"><strong>Portada</strong>
            <p>Elige la imagen del álbum correcto en tu equipo o celular. JPG, PNG o WebP; hasta 10 MB.</p>
            <input ref={coverInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Archivo de portada" hidden onChange={event => void chooseCover(event.target.files?.[0])}/>
            <button type="button" className="btn-glass" disabled={busy} onClick={() => coverInput.current?.click()}><ImagePlus size={16}/> Elegir portada</button>
            {manualCover && <button type="button" className="btn-glass" disabled={busy} onClick={() => { setManualCover(null); setCoverMessage('Se ha descartado la selección manual.'); }}>Descartar portada elegida</button>}
            <p className="metadata-note" role="status">{coverMessage || (candidateArtwork ? 'Vista previa del candidato. Confirma la edición del álbum antes de guardar.' : 'La portada original se conserva hasta que guardes otra.')}</p>
          </div>
        </div>
        <label className="metadata-wide">Letra (texto o LRC)<textarea rows={4} value={form.lyrics} onChange={e=>{ manualLyrics.current = Boolean(e.target.value.trim()); setForm({...form,lyrics:e.target.value}); }}/></label>
        <p className="metadata-note metadata-wide metadata-lyrics-status" role="status">{lyricsMessage || 'Al buscar datos también se consultará la letra. Nada se guarda hasta pulsar «Guardar cambios».'}</p>
        <label className="metadata-wide metadata-file-option"><input type="checkbox" checked={writeToFile} onChange={e=>setWriteToFile(e.target.checked)}/> Al guardar cambios, escribir también las etiquetas en el archivo de audio</label>
        <p className="metadata-note metadata-wide">{writeToFile ? 'Se guardará una copia original en metadata-backups dentro de los datos de Musync antes de escribir las etiquetas. Las portadas embebidas se conservan.' : 'Los cambios se guardan en la biblioteca de Musync y se conservan al reescanear. El archivo de audio original conserva sus etiquetas.'}</p>
        <button className="btn-primary" disabled={busy} type="submit"><Save size={16}/> Guardar cambios</button>
      </form>
      <div className="metadata-search-heading"><strong>Buscar datos y letra</strong><label>Catálogo<select aria-label="Catálogo de metadatos" value={country} disabled={busy} onChange={event => setCountry(event.target.value)}><option value="MX">México</option><option value="US">Estados Unidos</option><option value="ES">España</option><option value="GB">Reino Unido</option></select></label></div>
      <p className="metadata-note">{customQuery === null ? 'La búsqueda sigue el título y artista que editas arriba. El álbum y la duración ayudan a ordenar las coincidencias.' : 'Búsqueda personalizada. La letra usa los campos de título, artista y álbum de arriba.'} {customQuery !== null && <button type="button" className="metadata-reset-query" disabled={busy} onClick={() => setCustomQuery(null)}>Usar los campos actuales</button>}</p>
      <div className="metadata-search"><input aria-label="Buscar metadatos" value={query} onChange={e=>setCustomQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter') void search();}}/><button className="btn-glass" disabled={busy} onClick={search}><Search size={16}/> Buscar</button><button className="btn-glass" title="Buscar esta canción en la web" onClick={()=>openUrl(`https://www.google.com/search?q=${encodeURIComponent(query)}`).catch(e=>setMessage(String(e)))}><ExternalLink size={16}/></button></div>
      <p className="metadata-note" role="status">{message || 'Busca datos en iTunes y letras en LRCLib, o abre una búsqueda web.'}</p>
      <div className="metadata-results">{results.map(c=><div className={`metadata-candidate ${selectedCandidateId === c.id ? 'selected' : ''}`} key={c.id}><div><strong>{c.title}</strong><p>{c.artist} · {c.album} · {c.year ?? 'Sin año'} · {c.genre}{c.duration ? ` · ${Math.floor(c.duration / 60)}:${String(c.duration % 60).padStart(2, '0')}` : ''}</p>{c.artist && form.artist && c.artist.toLocaleLowerCase().trim() !== form.artist.toLocaleLowerCase().trim() && <small className="metadata-different-artist">Artista distinto: podría ser otra versión.</small>}</div><button className="btn-glass" disabled={busy} onClick={()=>apply(c)}>Revisar datos, portada y letra</button></div>)}</div>
    </div>
  </div>;
}
