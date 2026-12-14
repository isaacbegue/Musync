//! Portable metadata exchange. Audio is never rewritten by this module. Per-peer
//! baselines permit a three-way merge instead of relying on device clocks.
use crate::db::{Database, Track};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

const MAX_JSON: u64 = 300_000;
const MAX_COVER: u64 = 20 * 1024 * 1024;
const SUFFIX: &str = ".musync.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortableMetadata {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<i32>,
    pub genre: Option<String>,
    pub lyrics: Option<String>,
    pub cover: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Envelope {
    musync_metadata: u32,
    key: String,
    audio_size: u64,
    audio_hash: String,
    metadata: PortableMetadata,
}
#[derive(Clone, Debug, Serialize)]
pub struct MetadataConflict {
    pub track_id: i64,
    pub key: String,
    pub title: String,
    pub fields: Vec<String>,
    pub local: PortableMetadata,
    pub remote: PortableMetadata,
    pub local_token: String,
    pub remote_token: String,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct MetadataSyncReport {
    pub updated: usize,
    pub covers: usize,
    pub conflicts: Vec<MetadataConflict>,
    pub warnings: Vec<String>,
}
#[derive(Clone, Deserialize)]
pub struct Resolution {
    pub key: String,
    pub choice: String,
    pub local_token: String,
    pub remote_token: String,
}

fn schema(db: &Database) -> Result<(), String> {
    db.conn
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS metadata_sync_links (
        track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        portable_key TEXT NOT NULL, base_json TEXT NOT NULL,
        PRIMARY KEY(track_id, portable_key));
        CREATE TABLE IF NOT EXISTS metadata_sync_inbox (
        track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        portable_key TEXT NOT NULL, base_json TEXT NOT NULL);",
        )
        .map_err(|e| e.to_string())
}
fn token(value: &PortableMetadata) -> String {
    format!(
        "{:x}",
        md5::compute(serde_json::to_vec(value).unwrap_or_default())
    )
}
fn hex_key(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn valid_cover_name(name: &str) -> bool {
    name.rsplit_once('.')
        .is_some_and(|(key, ext)| hex_key(key) && matches!(ext, "jpg" | "png" | "webp"))
}
fn validate_metadata(data: &PortableMetadata) -> Result<(), String> {
    for field in [&data.title, &data.artist, &data.album, &data.genre] {
        if field.as_ref().is_some_and(|v| v.len() > 2000) {
            return Err("Campo de metadatos demasiado largo".into());
        }
    }
    if data.lyrics.as_ref().is_some_and(|v| v.len() > 200_000)
        || data.year.is_some_and(|y| !(0..=9999).contains(&y))
        || data.cover.as_ref().is_some_and(|v| !valid_cover_name(v))
    {
        return Err("Metadatos portables inválidos".into());
    }
    Ok(())
}
pub(crate) fn digest(path: &Path) -> Result<(u64, String), String> {
    let mut input = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hash = md5::Context::new();
    let mut size = 0;
    let mut buffer = [0u8; 65536];
    loop {
        let count = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        size += count as u64;
        hash.consume(&buffer[..count]);
    }
    Ok((size, format!("{:x}", hash.compute())))
}
fn regular(path: &Path) -> Result<PathBuf, String> {
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || info.file_type().is_symlink() {
        return Err("No se permiten enlaces ni directorios en el intercambio de datos".into());
    }
    let canonical = fs::canonicalize(path).map_err(|e| e.to_string())?;
    if canonical != path {
        return Err("La ruta del intercambio cambió; vuelve a analizar la carpeta".into());
    }
    Ok(canonical)
}
pub(crate) fn sidecar(audio: &Path) -> Result<PathBuf, String> {
    regular(audio)?;
    let mut name = audio.file_name().ok_or("Audio sin nombre")?.to_os_string();
    name.push(SUFFIX);
    Ok(audio.with_file_name(name))
}
fn bounded_read(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    regular(path)?;
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit {
        return Err("Archivo de intercambio demasiado grande".into());
    }
    Ok(bytes)
}
fn read_envelope(audio: &Path, verify_audio: bool) -> Result<Option<Envelope>, String> {
    let path = sidecar(audio)?;
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
        _ => {}
    }
    let data: Envelope = serde_json::from_slice(&bounded_read(&path, MAX_JSON)?)
        .map_err(|e| format!("Datos Musync inválidos: {e}"))?;
    if data.musync_metadata != 1 || !hex_key(&data.key) || !hex_key(&data.audio_hash) {
        return Err("Versión o identidad del intercambio inválida".into());
    }
    validate_metadata(&data.metadata)?;
    if verify_audio && digest(audio)? != (data.audio_size, data.audio_hash.clone()) {
        return Err("Los datos adjuntos pertenecen a otra versión del archivo de audio".into());
    }
    Ok(Some(data))
}
fn cover_bytes(path: &Path) -> Result<(String, Vec<u8>), String> {
    let bytes = bounded_read(path, MAX_COVER)?;
    let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "jpg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        return Err("La portada no es PNG, JPEG o WebP".into());
    };
    Ok((format!("{:x}.{ext}", md5::compute(&bytes)), bytes))
}
fn metadata(track: &Track) -> Result<PortableMetadata, String> {
    let cover = track
        .cover_path
        .as_ref()
        .map(|path| cover_bytes(Path::new(path)).map(|(name, _)| name))
        .transpose()?;
    let data = PortableMetadata {
        title: track.title.clone(),
        artist: track.artist.clone(),
        album: track.album.clone(),
        year: track.year,
        genre: track.genre.clone(),
        lyrics: track.lyrics.clone(),
        cover,
    };
    validate_metadata(&data)?;
    Ok(data)
}
fn cover_folder(audio: &Path, create: bool) -> Result<PathBuf, String> {
    let parent = audio.parent().ok_or("Audio sin carpeta")?;
    let folder = parent.join(".musync-covers");
    if create && !folder.exists() {
        fs::create_dir(&folder)
            .map_err(|e| format!("No se pudo preparar el intercambio de portadas: {e}"))?;
    }
    let info = fs::symlink_metadata(&folder).map_err(|e| e.to_string())?;
    if !info.is_dir()
        || info.file_type().is_symlink()
        || fs::canonicalize(&folder).map_err(|e| e.to_string())? != folder
    {
        return Err("Carpeta de portadas de intercambio no válida".into());
    }
    Ok(folder)
}
fn write_cover(folder: &Path, name: &str, bytes: &[u8]) -> Result<bool, String> {
    if !valid_cover_name(name) {
        return Err("Nombre de portada inválido".into());
    }
    let path = folder.join(name);
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut file) => {
            if let Err(error) = file.write_all(bytes).and_then(|_| file.flush()) {
                drop(file);
                let _ = fs::remove_file(&path);
                return Err(error.to_string());
            }
            Ok(true)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            if bounded_read(&path, MAX_COVER)? != bytes {
                return Err(
                    "Una portada existente tiene contenido diferente; se conservó intacta".into(),
                );
            }
            Ok(false)
        }
        Err(error) => Err(error.to_string()),
    }
}
fn export_cover(track: &Track, audio: &Path, expected: &PortableMetadata) -> Result<bool, String> {
    let Some(name) = &expected.cover else {
        return Ok(false);
    };
    let Some(path) = &track.cover_path else {
        return Err("Portada no disponible".into());
    };
    let (actual, bytes) = cover_bytes(Path::new(path))?;
    if &actual != name {
        return Err("La portada cambió durante la sincronización".into());
    }
    write_cover(&cover_folder(audio, true)?, name, &bytes)
}
fn import_cover(
    audio: &Path,
    data: &PortableMetadata,
    app_data: &Path,
) -> Result<Option<String>, String> {
    let Some(name) = &data.cover else {
        return Ok(None);
    };
    let (actual, bytes) = cover_bytes(&cover_folder(audio, false)?.join(name))?;
    if actual != *name {
        return Err("La portada recibida no coincide con su firma".into());
    }
    let cache = crate::cover_cache::directory(app_data)?;
    write_cover(&cache, name, &bytes)?;
    Ok(Some(cache.join(name).to_string_lossy().into_owned()))
}
fn install_metadata(
    db: &Database,
    track: &Track,
    data: &PortableMetadata,
    cover: Option<String>,
) -> Result<Track, String> {
    let mut updated = track.clone();
    updated.title = data.title.clone();
    updated.artist = data.artist.clone();
    updated.album = data.album.clone();
    updated.year = data.year;
    updated.genre = data.genre.clone();
    updated.lyrics = data.lyrics.clone();
    updated.cover_path = cover;
    db.save_metadata(&updated).map_err(|e| e.to_string())?;
    Ok(updated)
}
fn write_envelope(
    audio: &Path,
    data: &Envelope,
    expected: Option<&Envelope>,
) -> Result<(), String> {
    let path = sidecar(audio)?;
    // Refuse unknown existing files and changes made since the preview/read.
    let current = read_envelope(audio, false)?;
    if current
        .as_ref()
        .map(|v| (&v.key, token(&v.metadata), &v.audio_hash))
        != expected.map(|v| (&v.key, token(&v.metadata), &v.audio_hash))
    {
        return Err(
            "El otro dispositivo cambió los datos durante la sincronización; vuelve a analizar"
                .into(),
        );
    }
    let bytes = serde_json::to_vec_pretty(data).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_JSON {
        return Err("Datos de intercambio demasiado grandes".into());
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let temporary = path.with_extension(format!("json.{}-{nonce}.tmp", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|e| {
            format!("No se pudo publicar el intercambio (revisa permisos de archivos): {e}")
        })?;
    let result = file
        .write_all(&bytes)
        .and_then(|_| file.flush())
        .map_err(|e| e.to_string());
    drop(file);
    let result = result.and_then(|_| {
        regular(audio)?;
        let latest = read_envelope(audio, false)?;
        if latest
            .as_ref()
            .map(|v| (&v.key, token(&v.metadata), &v.audio_hash))
            != expected.map(|v| (&v.key, token(&v.metadata), &v.audio_hash))
        {
            return Err("Los datos cambiaron antes de guardarlos; no se reemplazaron".into());
        }
        fs::rename(&temporary, &path)
            .map_err(|e| format!("No se pudieron publicar los datos en el dispositivo: {e}"))
    });
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}
fn base(
    db: &Database,
    track_id: i64,
    key: &str,
    inbox: bool,
) -> Result<Option<PortableMetadata>, String> {
    schema(db)?;
    let table = if inbox {
        "metadata_sync_inbox"
    } else {
        "metadata_sync_links"
    };
    let raw: Option<String> = db
        .conn
        .query_row(
            &format!("SELECT base_json FROM {table} WHERE track_id=?1 AND portable_key=?2"),
            params![track_id, key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|v| serde_json::from_str(&v).map_err(|e| e.to_string()))
        .transpose()
}
fn remember(
    db: &Database,
    track_id: i64,
    key: &str,
    data: &PortableMetadata,
    inbox: bool,
) -> Result<(), String> {
    let table = if inbox {
        "metadata_sync_inbox"
    } else {
        "metadata_sync_links"
    };
    db.conn
        .execute(
            &format!(
                "INSERT OR REPLACE INTO {table}(track_id,portable_key,base_json) VALUES(?1,?2,?3)"
            ),
            params![
                track_id,
                key,
                serde_json::to_string(data).map_err(|e| e.to_string())?
            ],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn merge(
    base: Option<&PortableMetadata>,
    local: &PortableMetadata,
    remote: &PortableMetadata,
) -> Result<PortableMetadata, Vec<String>> {
    let mut merged = local.clone();
    let mut conflicts = Vec::new();
    macro_rules! field {
        ($field:ident, $label:expr) => {
            if local.$field == remote.$field {
            } else if base.is_some_and(|b| local.$field == b.$field) {
                merged.$field = remote.$field.clone();
            } else if !base.is_some_and(|b| remote.$field == b.$field) {
                conflicts.push($label.into());
            }
        };
    }
    field!(title, "título");
    field!(artist, "artista");
    field!(album, "álbum");
    field!(year, "año");
    field!(genre, "género");
    field!(lyrics, "letra");
    field!(cover, "portada");
    if conflicts.is_empty() {
        Ok(merged)
    } else {
        Err(conflicts)
    }
}
fn conflict(
    track: &Track,
    envelope: &Envelope,
    local: &PortableMetadata,
    fields: Vec<String>,
) -> MetadataConflict {
    let mut preview_local = local.clone();
    let mut preview_remote = envelope.metadata.clone();
    for preview in [&mut preview_local, &mut preview_remote] {
        if let Some(lyrics) = &mut preview.lyrics {
            *lyrics = lyrics.chars().take(240).collect();
        }
    }
    MetadataConflict {
        track_id: track.id,
        key: envelope.key.clone(),
        title: track.title.clone().unwrap_or_else(|| "Sin título".into()),
        fields,
        local: preview_local,
        remote: preview_remote,
        local_token: token(local),
        remote_token: token(&envelope.metadata),
    }
}
fn resolved(
    resolution: Option<&Resolution>,
    envelope: &Envelope,
    local: &PortableMetadata,
) -> Result<Option<PortableMetadata>, String> {
    let Some(resolution) = resolution else {
        return Ok(None);
    };
    if resolution.key != envelope.key
        || resolution.local_token != token(local)
        || resolution.remote_token != token(&envelope.metadata)
    {
        return Err("El conflicto cambió desde que lo abriste; vuelve a analizar".into());
    }
    match resolution.choice.as_str() {
        "local" => Ok(Some(local.clone())),
        "remote" => Ok(Some(envelope.metadata.clone())),
        _ => Err("Resolución de conflicto inválida".into()),
    }
}

/// Called after a user-authorized transfer, also for byte-identical songs already on device.
#[allow(dead_code)]
pub(crate) fn reconcile_device(
    db: &Database,
    track: &Track,
    audio: &Path,
    app_data: &Path,
    resolution: Option<&Resolution>,
) -> Result<MetadataSyncReport, String> {
    reconcile_device_with_identity(db, track, audio, app_data, resolution, None)
}

pub(crate) fn reconcile_device_with_identity(
    db: &Database,
    track: &Track,
    audio: &Path,
    app_data: &Path,
    resolution: Option<&Resolution>,
    known_identity: Option<&(u64, String)>,
) -> Result<MetadataSyncReport, String> {
    schema(db)?;
    let local = metadata(track)?;
    let existing = read_envelope(audio, true)?;
    let (size, hash) = match known_identity {
        Some((s, h)) => (*s, h.clone()),
        None => digest(audio)?,
    };
    let mut envelope = existing.clone().unwrap_or_else(|| {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        Envelope {
            musync_metadata: 1,
            key: format!(
                "{:x}",
                md5::compute(format!("{hash}-{}-{nonce}", track.path))
            ),
            audio_size: size,
            audio_hash: hash.clone(),
            metadata: local.clone(),
        }
    });
    let previous = base(db, track.id, &envelope.key, false)?;
    let merged = if existing.is_none() {
        local.clone()
    } else if let Some(value) = resolved(resolution, &envelope, &local)? {
        value
    } else {
        match merge(previous.as_ref(), &local, &envelope.metadata) {
            Ok(value) => value,
            Err(fields) => {
                return Ok(MetadataSyncReport {
                    conflicts: vec![conflict(track, &envelope, &local, fields)],
                    ..Default::default()
                })
            }
        }
    };
    let cover = if merged.cover == local.cover {
        track.cover_path.clone()
    } else {
        import_cover(audio, &merged, app_data)?
    };
    let mut updated = track.clone();
    updated.cover_path = cover.clone();
    let cover_count = usize::from(export_cover(&updated, audio, &merged)?);
    envelope.metadata = merged.clone();
    envelope.audio_size = size;
    envelope.audio_hash = hash;
    write_envelope(audio, &envelope, existing.as_ref())?;
    if merged != local {
        install_metadata(db, track, &merged, cover)?;
    }
    remember(db, track.id, &envelope.key, &merged, false)?;
    Ok(MetadataSyncReport {
        updated: usize::from(
            merged != local || existing.as_ref().is_none_or(|v| v.metadata != merged),
        ),
        covers: cover_count,
        ..Default::default()
    })
}

/// Import only an adjacent, validated envelope; scans without one remain read-only.
pub(crate) fn import_scanned_metadata(
    db: &Database,
    track_id: i64,
    app_data: &Path,
) -> Result<bool, String> {
    let track = db.get_track(track_id).map_err(|e| e.to_string())?;
    let Some(envelope) = read_envelope(Path::new(&track.path), true)? else {
        return Ok(false);
    };
    schema(db)?;
    let local = metadata(&track)?;
    let previous = base(db, track.id, &envelope.key, true)?;
    let edited: bool = db
        .conn
        .query_row(
            "SELECT metadata_edited FROM tracks WHERE id=?1",
            [track.id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let merged = if previous.is_none() && !edited {
        envelope.metadata.clone()
    } else {
        merge(previous.as_ref(), &local, &envelope.metadata).map_err(|fields| {
            format!(
                "Conflicto en {}: {}. Resuélvelo en Ajustes → Datos entre dispositivos",
                track.title.as_deref().unwrap_or("canción"),
                fields.join(", ")
            )
        })?
    };
    let cover = if merged.cover == local.cover {
        track.cover_path.clone()
    } else {
        import_cover(Path::new(&track.path), &merged, app_data)?
    };
    if merged != local {
        install_metadata(db, &track, &merged, cover)?;
    }
    // Observe the remote value, not unsent local changes. Publishing is a separate
    // authorized action, so merely scanning never modifies the music tree.
    remember(db, track.id, &envelope.key, &envelope.metadata, true)?;
    Ok(merged != local)
}

/// Saving a linked song publishes its metadata and cached artwork beside the audio.
/// Unlinked songs never acquire sidecars merely from metadata lookup or editing.
pub(crate) fn publish_saved_metadata(db: &Database, track: &Track) -> Result<bool, String> {
    let audio = Path::new(&track.path);
    let Some(mut envelope) = read_envelope(audio, false)? else {
        return Ok(false);
    };
    schema(db)?;
    let previous = base(db, track.id, &envelope.key, true)?;
    if previous.is_none() {
        return Err(
            "Hay datos de otro dispositivo pendientes: analiza primero la biblioteca".into(),
        );
    }
    let local = metadata(track)?;
    // A changed remote file must first be imported/reconciled with its cover cache.
    if previous.as_ref() != Some(&envelope.metadata) && local != envelope.metadata {
        return Err(
            "Hay cambios de otro dispositivo pendientes. Abre Ajustes → Datos entre dispositivos"
                .into(),
        );
    }
    let existing = envelope.clone();
    export_cover(track, audio, &local)?;
    let (size, hash) = digest(audio)?;
    envelope.audio_size = size;
    envelope.audio_hash = hash;
    envelope.metadata = local.clone();
    write_envelope(audio, &envelope, Some(&existing))?;
    remember(db, track.id, &envelope.key, &local, true)?;
    Ok(true)
}

pub(crate) fn is_linked_copy(db: &Database, track_id: i64, audio: &Path) -> bool {
    read_envelope(audio, true)
        .ok()
        .flatten()
        .is_some_and(|envelope| {
            base(db, track_id, &envelope.key, false)
                .ok()
                .flatten()
                .is_some()
        })
}

pub(crate) fn resolution_matches(audio: &Path, resolution: &Resolution) -> bool {
    read_envelope(audio, false)
        .ok()
        .flatten()
        .is_some_and(|data| data.key == resolution.key)
}

pub(crate) fn publish_or_notify(app: &tauri::AppHandle, db: &Database, track: &Track) {
    if let Err(error) = publish_saved_metadata(db, track) {
        let _ = tauri::Emitter::emit(
            app,
            "metadata_sync_warning",
            format!("Los datos se guardaron en Musync; intercambio pendiente: {error}"),
        );
    }
}

#[tauri::command]
pub async fn synchronize_local_metadata(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
) -> Result<MetadataSyncReport, String> {
    let db = state.db.clone();
    let data = crate::resolve_app_data_dir(&app);
    let report = tauri::async_runtime::spawn_blocking(move || {
        let db = db.lock().map_err(|e| e.to_string())?;
        schema(&db)?;
        let tracks = db.get_all_tracks().map_err(|e| e.to_string())?;
        let mut report = MetadataSyncReport::default();
        for track in tracks {
            let result: Result<(), String> = (|| {
                let Some(envelope) = read_envelope(Path::new(&track.path), true)? else {
                    return Ok(());
                };
                let local = metadata(&track)?;
                let previous = base(&db, track.id, &envelope.key, true)?;
                let edited: bool = db
                    .conn
                    .query_row(
                        "SELECT metadata_edited FROM tracks WHERE id=?1",
                        [track.id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !(previous.is_none() && !edited) {
                    if let Err(fields) = merge(previous.as_ref(), &local, &envelope.metadata) {
                        report
                            .conflicts
                            .push(conflict(&track, &envelope, &local, fields));
                        return Ok(());
                    }
                }
                if import_scanned_metadata(&db, track.id, &data)? {
                    report.updated += 1;
                }
                let current = db.get_track(track.id).map_err(|e| e.to_string())?;
                publish_saved_metadata(&db, &current)?;
                Ok(())
            })();
            if let Err(error) = result {
                if report.warnings.len() < 30 {
                    report.warnings.push(format!(
                        "{}: {error}",
                        track.title.as_deref().unwrap_or("Canción")
                    ));
                }
            }
        }
        Ok::<_, String>(report)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = tauri::Emitter::emit(&app, "library_updated", ());
    Ok(report)
}
#[tauri::command]
pub async fn resolve_local_metadata_conflict(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    track_id: i64,
    resolution: Resolution,
) -> Result<(), String> {
    let db = state.db.clone();
    let data = crate::resolve_app_data_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let db = db.lock().map_err(|e| e.to_string())?;
        schema(&db)?;
        let track = db.get_track(track_id).map_err(|e| e.to_string())?;
        let audio = Path::new(&track.path);
        let envelope = read_envelope(audio, true)?
            .ok_or("Los datos del dispositivo ya no están disponibles")?;
        let local = metadata(&track)?;
        let selected = resolved(Some(&resolution), &envelope, &local)?.ok_or("Falta resolución")?;
        let cover = if selected.cover == local.cover {
            track.cover_path.clone()
        } else {
            import_cover(audio, &selected, &data)?
        };
        // Publish before updating the DB; failed device writes retain local data.
        let mut output = envelope.clone();
        output.metadata = selected.clone();
        if selected.cover == local.cover {
            export_cover(&track, audio, &selected)?;
        }
        write_envelope(audio, &output, Some(&envelope))?;
        install_metadata(&db, &track, &selected, cover)?;
        remember(&db, track.id, &envelope.key, &selected, true)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = tauri::Emitter::emit(&app, "library_updated", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        root: PathBuf,
        pc: Database,
        phone: Database,
        source: Track,
        mobile: Track,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "musync-exchange-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(root.join("pc")).unwrap();
            fs::create_dir_all(root.join("phone")).unwrap();
            let root = fs::canonicalize(root).unwrap();
            let source_path = root.join("pc/song.mp3");
            let phone_path = root.join("phone/song.mp3");
            fs::write(&source_path, b"unchanged audio fixture").unwrap();
            fs::copy(&source_path, &phone_path).unwrap();
            let cache = crate::cover_cache::directory(&root.join("pc-data")).unwrap();
            let art = cache.join("embedded.png");
            fs::write(&art, b"\x89PNG\r\n\x1a\noriginal").unwrap();
            let pc = Database::new(root.join("pc.sqlite")).unwrap();
            let phone = Database::new(root.join("phone.sqlite")).unwrap();
            let mut source = Track {
                id: 0,
                path: source_path.to_string_lossy().into_owned(),
                title: Some("Initial".into()),
                artist: Some("Artist".into()),
                album: Some("Album".into()),
                year: Some(2000),
                genre: Some("Pop".into()),
                duration: Some(120),
                lyrics: None,
                cover_path: Some(art.to_string_lossy().into_owned()),
                synced: false,
            };
            source.id = pc.insert_track(&source).unwrap();
            let mut mobile = source.clone();
            mobile.id = 0;
            mobile.path = phone_path.to_string_lossy().into_owned();
            mobile.cover_path = None;
            mobile.title = Some("File name".into());
            mobile.id = phone.insert_track(&mobile).unwrap();
            Self {
                root,
                pc,
                phone,
                source,
                mobile,
            }
        }
        fn pair(&self) {
            let report = reconcile_device(
                &self.pc,
                &self.source,
                Path::new(&self.mobile.path),
                &self.root.join("pc-data"),
                None,
            )
            .unwrap();
            assert_eq!(report.updated, 1);
            assert_eq!(report.covers, 1);
            assert!(import_scanned_metadata(
                &self.phone,
                self.mobile.id,
                &self.root.join("phone-data")
            )
            .unwrap());
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn bidirectional_merge_carries_lyrics_and_artwork_without_rewriting_audio() {
        let f = Fixture::new();
        let original = digest(Path::new(&f.source.path)).unwrap();
        f.pair();
        let mut phone = f.phone.get_track(f.mobile.id).unwrap();
        phone.artist = Some("Artist corrected on phone".into());
        phone.lyrics = Some("[00:01.00] Lyrics from phone".into());
        let art = crate::cover_cache::directory(&f.root.join("phone-data"))
            .unwrap()
            .join("downloaded.png");
        fs::write(&art, b"\x89PNG\r\n\x1a\nnew artwork").unwrap();
        phone.cover_path = Some(art.to_string_lossy().into_owned());
        f.phone.save_metadata(&phone).unwrap();
        assert!(publish_saved_metadata(&f.phone, &phone).unwrap());
        let mut pc = f.pc.get_track(f.source.id).unwrap();
        pc.genre = Some("Genre edited on PC".into());
        f.pc.save_metadata(&pc).unwrap();
        let report = reconcile_device(
            &f.pc,
            &pc,
            Path::new(&phone.path),
            &f.root.join("pc-data"),
            None,
        )
        .unwrap();
        assert!(report.conflicts.is_empty());
        assert_eq!(report.updated, 1);
        let pc = f.pc.get_track(pc.id).unwrap();
        assert_eq!(pc.artist, phone.artist);
        assert_eq!(pc.lyrics, phone.lyrics);
        assert_eq!(
            cover_bytes(Path::new(pc.cover_path.as_ref().unwrap()))
                .unwrap()
                .0,
            cover_bytes(&art).unwrap().0
        );
        assert!(import_scanned_metadata(&f.phone, phone.id, &f.root.join("phone-data")).unwrap());
        assert_eq!(f.phone.get_track(phone.id).unwrap().genre, pc.genre);
        let repeated = reconcile_device(
            &f.pc,
            &pc,
            Path::new(&phone.path),
            &f.root.join("pc-data"),
            None,
        )
        .unwrap();
        assert_eq!(repeated.updated, 0);
        assert_eq!(repeated.covers, 0);
        assert_eq!(digest(Path::new(&pc.path)).unwrap(), original);
        assert_eq!(digest(Path::new(&phone.path)).unwrap(), original);
        // A scan also preserves the received metadata and stable ID.
        let db = std::sync::Arc::new(std::sync::Mutex::new(
            Database::new(f.root.join("phone.sqlite")).unwrap(),
        ));
        crate::scanner::scan_directory(
            db.clone(),
            f.root.join("phone").to_str().unwrap(),
            f.root.join("phone-data"),
        )
        .unwrap();
        assert_eq!(
            db.lock().unwrap().get_track(phone.id).unwrap().artist,
            phone.artist
        );
    }
    #[test]
    fn conflicts_do_not_overwrite_and_stale_resolution_is_rejected() {
        let f = Fixture::new();
        f.pair();
        let mut pc = f.pc.get_track(f.source.id).unwrap();
        pc.title = Some("PC version".into());
        f.pc.save_metadata(&pc).unwrap();
        let mut phone = f.phone.get_track(f.mobile.id).unwrap();
        phone.title = Some("Phone version".into());
        f.phone.save_metadata(&phone).unwrap();
        publish_saved_metadata(&f.phone, &phone).unwrap();
        let report = reconcile_device(
            &f.pc,
            &pc,
            Path::new(&phone.path),
            &f.root.join("pc-data"),
            None,
        )
        .unwrap();
        assert_eq!(report.updated, 0);
        assert_eq!(report.conflicts[0].fields, ["título"]);
        assert_eq!(f.pc.get_track(pc.id).unwrap().title, pc.title);
        let c = &report.conflicts[0];
        let resolution = Resolution {
            key: c.key.clone(),
            choice: "remote".into(),
            local_token: c.local_token.clone(),
            remote_token: c.remote_token.clone(),
        };
        pc.title = Some("Newer PC edit".into());
        f.pc.save_metadata(&pc).unwrap();
        assert!(reconcile_device(
            &f.pc,
            &pc,
            Path::new(&phone.path),
            &f.root.join("pc-data"),
            Some(&resolution)
        )
        .is_err());
        pc.title = Some("PC version".into());
        f.pc.save_metadata(&pc).unwrap();
        reconcile_device(
            &f.pc,
            &pc,
            Path::new(&phone.path),
            &f.root.join("pc-data"),
            Some(&resolution),
        )
        .unwrap();
        assert_eq!(f.pc.get_track(pc.id).unwrap().title, phone.title);
    }
    #[test]
    fn unlinked_edits_do_not_write_and_invalid_adjacent_files_fail_closed() {
        let f = Fixture::new();
        assert!(!publish_saved_metadata(&f.pc, &f.source).unwrap());
        assert!(!sidecar(Path::new(&f.source.path)).unwrap().exists());
        f.pair();
        let audio = Path::new(&f.mobile.path);
        let side = sidecar(audio).unwrap();
        let original = fs::read(&side).unwrap();
        let mut data: Envelope = serde_json::from_slice(&original).unwrap();
        data.metadata.cover = Some("../../private.jpg".into());
        fs::write(&side, serde_json::to_vec(&data).unwrap()).unwrap();
        assert!(
            import_scanned_metadata(&f.phone, f.mobile.id, &f.root.join("phone-data")).is_err()
        );
        fs::write(&side, vec![b'x'; MAX_JSON as usize + 1]).unwrap();
        assert!(read_envelope(audio, true).is_err());
        fs::write(&side, &original).unwrap();
        fs::write(audio, b"different audio").unwrap();
        assert!(read_envelope(audio, true).is_err());
        assert_eq!(
            f.phone.get_track(f.mobile.id).unwrap().title,
            Some("Initial".into())
        );
    }
    #[cfg(unix)]
    #[test]
    fn sidecar_and_cover_symlinks_are_rejected() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        f.pair();
        let audio = Path::new(&f.mobile.path);
        let side = sidecar(audio).unwrap();
        let original = fs::read(&side).unwrap();
        fs::remove_file(&side).unwrap();
        let outside = f.root.join("outside.json");
        fs::write(&outside, &original).unwrap();
        symlink(&outside, &side).unwrap();
        assert!(read_envelope(audio, true).is_err());
        fs::remove_file(&side).unwrap();
        fs::write(&side, &original).unwrap();
        let data: Envelope = serde_json::from_slice(&original).unwrap();
        let cover = cover_folder(audio, false)
            .unwrap()
            .join(data.metadata.cover.as_ref().unwrap());
        let image = fs::read(&cover).unwrap();
        fs::remove_file(&cover).unwrap();
        fs::write(f.root.join("outside.png"), image).unwrap();
        symlink(f.root.join("outside.png"), &cover).unwrap();
        assert!(import_cover(audio, &data.metadata, &f.root.join("another-cache")).is_err());
        assert_eq!(fs::read(outside).unwrap(), original);
    }
    #[test]
    fn first_import_preserves_preexisting_manual_edits_as_a_conflict() {
        let f = Fixture::new();
        reconcile_device(
            &f.pc,
            &f.source,
            Path::new(&f.mobile.path),
            &f.root.join("pc-data"),
            None,
        )
        .unwrap();
        let mut phone = f.mobile.clone();
        phone.title = Some("Already edited on phone".into());
        f.phone.save_metadata(&phone).unwrap();
        assert!(import_scanned_metadata(&f.phone, phone.id, &f.root.join("phone-data")).is_err());
        assert_eq!(f.phone.get_track(phone.id).unwrap().title, phone.title);
    }
}
