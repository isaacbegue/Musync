use crate::AppState;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};
use walkdir::WalkDir;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DeviceInfo {
    pub name: String,
    pub path: String,
}

fn format_device_name(raw: &str) -> String {
    let s = raw.strip_prefix("mtp:host=").unwrap_or(raw);
    let with_spaces = s.replace('_', " ");
    let parts: Vec<&str> = with_spaces.split_whitespace().collect();
    if parts.is_empty() {
        return raw.to_string();
    }
    let mut deduped = Vec::new();
    for p in parts {
        if deduped.last().map(|&last| last == p).unwrap_or(false) {
            continue;
        }
        // Filtrar números de serie largos al final
        if p.len() > 12 && p.chars().all(|c| c.is_ascii_alphanumeric()) {
            continue;
        }
        deduped.push(p);
    }
    if deduped.is_empty() {
        return raw.to_string();
    }
    deduped.join(" ")
}

pub fn device_identifier(path: &str, name: &str) -> String {
    if let Some(idx) = path.find("mtp:host=") {
        let after = &path[idx + 9..];
        let id_part = after.split('/').next().unwrap_or(after);
        if !id_part.is_empty() {
            return format!("mtp:{id_part}");
        }
    }
    let p = Path::new(path);
    if let Some(fname) = p.file_name() {
        let s = fname.to_string_lossy();
        if !s.is_empty() {
            return s.to_string();
        }
    }
    name.replace(' ', "_")
}

#[tauri::command]
pub fn get_connected_devices() -> Result<Vec<DeviceInfo>, String> {
    let mut devices = Vec::new();
    let user = std::env::var("USER").unwrap_or_else(|_| "user".to_string());

    // Check /media/username
    let media_path = format!("/media/{}", user);
    if let Ok(entries) = fs::read_dir(&media_path) {
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if path.is_dir() {
                devices.push(DeviceInfo {
                    name: format_device_name(&entry.file_name().to_string_lossy()),
                    path: path.to_string_lossy().into_owned(),
                });
            }
        }
    }

    // Check /run/media/username (Fedora/Arch)
    let run_media_path = format!("/run/media/{}", user);
    if let Ok(entries) = fs::read_dir(&run_media_path) {
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if path.is_dir() {
                devices.push(DeviceInfo {
                    name: format_device_name(&entry.file_name().to_string_lossy()),
                    path: path.to_string_lossy().into_owned(),
                });
            }
        }
    }

    // GVFS exposes MTP as a mounted filesystem on Linux.
    if let Ok(runtime) = std::env::var("XDG_RUNTIME_DIR") {
        if let Ok(entries) = fs::read_dir(Path::new(&runtime).join("gvfs")) {
            for entry in entries.flatten() {
                if entry.path().is_dir() && entry.file_name().to_string_lossy().starts_with("mtp:")
                {
                    devices.push(DeviceInfo {
                        name: format_device_name(&entry.file_name().to_string_lossy()),
                        path: entry.path().to_string_lossy().into_owned(),
                    });
                }
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDriveTypeW(root: *const u16) -> u32;
        }
        for letter in b'A'..=b'Z' {
            let drive = format!("{}:\\", letter as char);
            let wide: Vec<u16> = drive.encode_utf16().chain(Some(0)).collect();
            if unsafe { GetDriveTypeW(wide.as_ptr()) } == 2 {
                devices.push(DeviceInfo {
                    name: format!("Unidad extraíble {drive}"),
                    path: drive,
                });
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let Ok(entries) = fs::read_dir("/Volumes") {
        for entry in entries.flatten().filter(|entry| entry.path().is_dir()) {
            devices.push(DeviceInfo {
                name: entry.file_name().to_string_lossy().into_owned(),
                path: entry.path().to_string_lossy().into_owned(),
            });
        }
    }
    devices.sort_by(|a, b| a.path.cmp(&b.path));
    devices.dedup_by(|a, b| a.path == b.path);

    Ok(devices)
}

/// Discover a destination without mutating the device. Only synchronization creates Music.
pub fn get_device_music_dir(device_root: &str) -> PathBuf {
    let root = Path::new(device_root);
    for name in ["Music", "Música"] {
        let candidate = root.join(name);
        if candidate.is_dir() {
            return candidate;
        }
    }
    let mut volumes: Vec<_> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    volumes.sort_by_key(|p| {
        let name = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        (
            !name.contains("intern") && !name.contains("shared") && !name.contains("compartido"),
            name,
        )
    });
    for volume in &volumes {
        for name in ["Music", "Música", "media/Music", "media/Música"] {
            let candidate = volume.join(name);
            if candidate.is_dir() {
                return candidate;
            }
        }
    }
    if root
        .file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with("mtp:"))
    {
        if let Some(volume) = volumes.first() {
            return volume.join("Music");
        }
    }
    root.join("Music")
}

fn validate_device_root(raw: &str) -> Result<PathBuf, String> {
    let root = fs::canonicalize(raw)
        .map_err(|e| format!("Dispositivo desconectado o inaccesible: {e}"))?;
    let known = get_connected_devices()?
        .into_iter()
        .any(|device| fs::canonicalize(device.path).ok().as_ref() == Some(&root));
    if !known || !root.is_dir() {
        return Err("La ruta no corresponde a un dispositivo conectado detectado".into());
    }
    Ok(root)
}
fn contained_file(root: &Path, path: &Path) -> Result<PathBuf, String> {
    if fs::symlink_metadata(path)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err("No se operará sobre enlaces simbólicos".into());
    }
    let canonical = fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !canonical.starts_with(root) || !canonical.is_file() {
        return Err("Archivo fuera del dispositivo".into());
    }
    Ok(canonical)
}
fn digest(path: &Path) -> Result<(u64, String), String> {
    use std::io::Read;
    let mut file = fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut hash = md5::Context::new();
    let mut buffer = [0u8; 65536];
    loop {
        let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hash.consume(&buffer[..read]);
    }
    Ok((size, format!("{:x}", hash.compute())))
}
type Identity = (u64, String);
#[allow(dead_code)]
fn device_index(
    root: &Path,
    music: &Path,
) -> Result<std::collections::HashMap<Identity, Vec<PathBuf>>, String> {
    let mut index = std::collections::HashMap::new();
    if !music.exists() {
        return Ok(index);
    }
    let canonical_music = fs::canonicalize(music).map_err(|e| e.to_string())?;
    if !canonical_music.starts_with(root) {
        return Err("La carpeta de música sale del dispositivo".into());
    }
    for entry in WalkDir::new(&canonical_music).follow_links(false) {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_type().is_file() && crate::scanner::is_audio_file(entry.path()) {
            let path = contained_file(root, entry.path())?;
            index
                .entry(digest(&path)?)
                .or_insert_with(Vec::new)
                .push(path);
        }
    }
    Ok(index)
}
fn library_source(track: &crate::db::Track) -> Result<PathBuf, String> {
    let path = Path::new(&track.path);
    let info = fs::symlink_metadata(path)
        .map_err(|e| format!("No se puede leer {}: {e}", path.display()))?;
    if !info.is_file() || info.file_type().is_symlink() || !crate::scanner::is_audio_file(path) {
        return Err("La entrada de biblioteca no es un archivo de audio regular".into());
    }
    let canonical = fs::canonicalize(path).map_err(|e| e.to_string())?;
    // Scanner paths are canonical. Checking only the final component misses a
    // parent directory replaced by a symlink after the song was registered.
    if canonical != path {
        return Err("La ruta registrada ha cambiado; vuelve a analizar la carpeta".into());
    }
    Ok(canonical)
}

#[derive(Clone, Serialize, Debug)]
pub struct DeviceTransferProgress {
    pub current_track: usize,
    pub total_tracks: usize,
    pub track_title: String,
    pub bytes_copied: u64,
    pub bytes_total: u64,
    pub track_percent: f64,
    pub overall_percent: f64,
    pub phase: String,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct DeviceValidationProgress {
    pub current: usize,
    pub total: usize,
    pub track_title: String,
    pub percent: f64,
    pub phase: String,
    pub synced_count: usize,
}

#[derive(Clone, Debug)]
pub struct DeviceEntry {
    pub path: PathBuf,
    pub size: u64,
    pub file_name: String,
}

#[derive(Clone, Debug, Default)]
pub struct DeviceScanResult {
    pub entries: Vec<DeviceEntry>,
    pub sidecars: std::collections::HashSet<PathBuf>,
}

impl std::ops::Deref for DeviceScanResult {
    type Target = [DeviceEntry];
    fn deref(&self) -> &Self::Target {
        &self.entries
    }
}

impl DeviceScanResult {
    pub fn push(&mut self, entry: DeviceEntry) {
        self.entries.push(entry);
    }
    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

fn scan_device_entries(root: &Path, music: &Path) -> Result<DeviceScanResult, String> {
    let mut result = DeviceScanResult::default();
    if !music.exists() {
        return Ok(result);
    }
    let canonical_music = fs::canonicalize(music).map_err(|e| e.to_string())?;
    if !canonical_music.starts_with(root) {
        return Err("La carpeta de música sale del dispositivo".into());
    }
    for entry in WalkDir::new(&canonical_music).follow_links(false) {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_type().is_file() {
            let path = entry.path();
            if crate::scanner::is_audio_file(path) {
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                let file_name = entry
                    .file_name()
                    .to_string_lossy()
                    .into_owned();
                result.entries.push(DeviceEntry {
                    path: path.to_path_buf(),
                    size,
                    file_name,
                });
            } else if path
                .file_name()
                .map(|f| f.to_string_lossy().ends_with(".musync-sidecar"))
                .unwrap_or(false)
            {
                result.sidecars.insert(path.to_path_buf());
            }
        }
    }
    Ok(result)
}

fn find_track_destination(
    entries: &[DeviceEntry],
    sidecars: &std::collections::HashSet<PathBuf>,
    device_hashes: &mut std::collections::HashMap<PathBuf, Identity>,
    source: &Path,
    identity: &Identity,
    db: Option<&crate::db::Database>,
    track_id: Option<i64>,
) -> Vec<PathBuf> {
    let source_name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut matches = Vec::new();

    // 1. FAST PATH: Exact match by filename and size (in-memory O(N))
    for cand in entries {
        if cand.size == identity.0 && cand.file_name == source_name {
            matches.push(cand.path.clone());
        }
    }
    if !matches.is_empty() {
        return matches;
    }

    // 2. Candidates matching size with different names (only then compute hash)
    let candidates: Vec<&DeviceEntry> =
        entries.iter().filter(|e| e.size == identity.0).collect();

    for cand in candidates {
        let cand_ident = match device_hashes.get(&cand.path) {
            Some(id) => id.clone(),
            None => {
                if let Ok(id) = digest(&cand.path) {
                    device_hashes.insert(cand.path.clone(), id.clone());
                    id
                } else {
                    continue;
                }
            }
        };

        if cand_ident == *identity {
            matches.push(cand.path.clone());
        }
    }

    // 3. Sidecars: ONLY if sidecars actually exist on device, checked purely in-memory
    if matches.is_empty() && !sidecars.is_empty() {
        if let (Some(database), Some(id)) = (db, track_id) {
            for entry in entries {
                if let Ok(sidecar_path) = crate::metadata_sync::sidecar(&entry.path) {
                    if sidecars.contains(&sidecar_path)
                        && crate::metadata_sync::is_linked_copy(database, id, &entry.path)
                    {
                        matches.push(entry.path.clone());
                    }
                }
            }
        }
    }

    matches
}

#[tauri::command]
pub async fn check_device_synced_tracks(
    app: AppHandle,
    state: State<'_, AppState>,
    device_path: String,
) -> Result<Vec<i64>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_device_root(&device_path)?;
        let music = get_device_music_dir(root.to_str().ok_or("Ruta de dispositivo inválida")?);

        let dev_name = get_connected_devices()
            .unwrap_or_default()
            .into_iter()
            .find(|d| d.path == device_path)
            .map(|d| d.name)
            .unwrap_or_else(|| "Dispositivo".to_string());
        let dev_id = device_identifier(&device_path, &dev_name);

        let _ = app.emit(
            "device_validation_progress",
            DeviceValidationProgress {
                current: 0,
                total: 0,
                track_title: format!("Escaneando {}...", dev_name),
                percent: 0.0,
                phase: "scanning".to_string(),
                synced_count: 0,
            },
        );

        let scan = scan_device_entries(&root, &music)?;

        let tracks = {
            let database = db.lock().map_err(|e| e.to_string())?;
            database.get_all_tracks().map_err(|e| e.to_string())?
        };
        // NOTE: db.lock() is released immediately!

        let mut entry_index: std::collections::HashSet<(String, u64)> =
            std::collections::HashSet::with_capacity(scan.entries.len());
        for entry in &scan.entries {
            entry_index.insert((entry.file_name.clone(), entry.size));
        }

        let total = tracks.len();
        let mut synced_ids = Vec::new();
        let mut unlinked_ids = Vec::new();

        for (idx, track) in tracks.iter().enumerate() {
            let track_title = track.title.clone().unwrap_or_else(|| {
                Path::new(&track.path)
                    .file_name()
                    .map(|f| f.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "Canción".to_string())
            });

            let source = match library_source(track) {
                Ok(s) => s,
                Err(_) => {
                    unlinked_ids.push(track.id);
                    continue;
                }
            };
            let source_len = fs::metadata(&source).map(|m| m.len()).unwrap_or(0);
            let source_name = source
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();

            // Fast path: O(1) in-memory check
            let is_match = source_len > 0 && entry_index.contains(&(source_name.clone(), source_len));

            if is_match {
                synced_ids.push(track.id);
            } else {
                unlinked_ids.push(track.id);
            }

            if idx % 10 == 0 || idx == total - 1 {
                let percent = if total > 0 {
                    ((idx + 1) as f64 / total as f64) * 100.0
                } else {
                    100.0
                };
                let _ = app.emit(
                    "device_validation_progress",
                    DeviceValidationProgress {
                        current: idx + 1,
                        total,
                        track_title,
                        percent,
                        phase: "validating".to_string(),
                        synced_count: synced_ids.len(),
                    },
                );
            }
        }

        // Batch update in a single lock acquisition!
        {
            let database = db.lock().map_err(|e| e.to_string())?;
            for track in &tracks {
                let synced = synced_ids.contains(&track.id);
                let _ = database.set_track_synced(&track.path, synced);
                if synced {
                    let _ = database.link_track_to_device(&dev_id, &dev_name, track.id);
                } else {
                    let _ = database.unlink_track_from_device(&dev_id, track.id);
                }
            }
        }

        let _ = app.emit(
            "device_validation_progress",
            DeviceValidationProgress {
                current: total,
                total,
                track_title: format!("Validación completada en {}", dev_name),
                percent: 100.0,
                phase: "completed".to_string(),
                synced_count: synced_ids.len(),
            },
        );

        let _ = app.emit("library_updated", ());
        Ok(synced_ids)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Copies a new file in chunks, invoking a progress callback and verifying length.
/// Never overwrites a namesake. Creation is exclusive and a failed copy is removed.
fn copy_new_file_with_progress<F>(
    src: &Path,
    dest: &Path,
    expected: &Identity,
    mut on_chunk: Option<F>,
) -> Result<(), String>
where
    F: FnMut(u64),
{
    use std::io::{Read, Write};
    let mut reader = fs::File::open(src).map_err(|e| e.to_string())?;
    let mut writer = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)
        .map_err(|e| format!("No se puede crear {}: {e}", dest.display()))?;

    let mut buf = [0u8; 262144]; // 256 KB buffer for high-throughput USB MTP transfers
    let mut total_written = 0u64;

    let write_res = (|| -> Result<(), std::io::Error> {
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n])?;
            total_written += n as u64;
            if let Some(ref mut cb) = on_chunk {
                cb(total_written);
            }
        }
        writer.flush()?;
        Ok(())
    })();

    drop(writer);

    let verify_res = write_res.map_err(|e| e.to_string()).and_then(|_| {
        let metadata = fs::metadata(dest).map_err(|e| e.to_string())?;
        if metadata.len() == expected.0 {
            Ok(())
        } else {
            Err(format!(
                "La verificación de la copia falló: tamaño esperado {} pero se escribieron {}",
                expected.0,
                metadata.len()
            ))
        }
    });

    if verify_res.is_err() {
        let _ = fs::remove_file(dest);
    }
    verify_res
}

#[allow(dead_code)]
fn copy_new_file(src: &Path, dest: &Path, expected: &Identity) -> Result<(), String> {
    copy_new_file_with_progress(src, dest, expected, None::<fn(u64)>)
}

fn safe_destination(target: &Path, source: &Path, identity: &Identity) -> Result<PathBuf, String> {
    let name = source.file_name().ok_or("Archivo sin nombre")?;
    let initial = target.join(name);
    if !initial.exists() {
        return Ok(initial);
    }
    let stem = source.file_stem().unwrap_or_default().to_string_lossy();
    let ext = source.extension().unwrap_or_default().to_string_lossy();
    for suffix in 0..1000 {
        let candidate = target.join(format!("{stem}-{}-{suffix}.{ext}", &identity.1[..12]));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("Demasiadas colisiones de nombres de archivo".into())
}

#[derive(Default, Serialize)]
pub struct DeviceSyncReport {
    pub track_ids: Vec<i64>,
    pub copied: usize,
    pub skipped: usize,
    pub metadata: crate::metadata_sync::MetadataSyncReport,
}

async fn exchange_device(
    app: AppHandle,
    state: State<'_, AppState>,
    track_ids: Option<Vec<i64>>,
    device_path: String,
    copy_missing: bool,
    resolutions: Vec<crate::metadata_sync::Resolution>,
) -> Result<DeviceSyncReport, String> {
    let db = state.db.clone();
    let app_data = crate::resolve_app_data_dir(&app);
    let events = app.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        let root = validate_device_root(&device_path)?;
        let target = get_device_music_dir(root.to_str().ok_or("Ruta de dispositivo inválida")?);
        let ancestor = target.ancestors().find(|p| p.exists()).ok_or("Dispositivo inaccesible")?;
        if !fs::canonicalize(ancestor).map_err(|e| e.to_string())?.starts_with(&root) {
            return Err("Destino fuera del dispositivo".into());
        }
        if copy_missing {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        }
        if !target.exists() {
            return Ok(DeviceSyncReport::default());
        }
        let target = fs::canonicalize(&target).map_err(|e| e.to_string())?;
        if !target.starts_with(&root) {
            return Err("Destino fuera del dispositivo".into());
        }

        let dev_name = get_connected_devices()
            .unwrap_or_default()
            .into_iter()
            .find(|d| d.path == device_path)
            .map(|d| d.name)
            .unwrap_or_else(|| "Dispositivo".to_string());
        let dev_id = device_identifier(&device_path, &dev_name);

        let tracks = {
            let db = db.lock().map_err(|e| e.to_string())?;
            if let Some(ids) = track_ids {
                let unique: std::collections::HashSet<_> = ids.into_iter().collect();
                unique
                    .iter()
                    .map(|id| db.get_track(*id).map_err(|e| e.to_string()))
                    .collect::<Result<Vec<_>, _>>()?
            } else {
                db.get_all_tracks().map_err(|e| e.to_string())?
            }
        };

        let total_tracks = tracks.len();
        let _ = events.emit(
            "device_transfer_progress",
            DeviceTransferProgress {
                current_track: 0,
                total_tracks,
                track_title: "Escaneando dispositivo...".to_string(),
                bytes_copied: 0,
                bytes_total: 0,
                track_percent: 0.0,
                overall_percent: 0.0,
                phase: "scanning".to_string(),
            },
        );

        let mut entries = scan_device_entries(&root, &target)?;
        let mut device_hashes: std::collections::HashMap<PathBuf, Identity> =
            std::collections::HashMap::new();

        let mut report = DeviceSyncReport::default();
        for (current, track) in tracks.iter().enumerate() {
            let track_title = track
                .title
                .clone()
                .unwrap_or_else(|| {
                    Path::new(&track.path)
                        .file_name()
                        .map(|f| f.to_string_lossy().into_owned())
                        .unwrap_or_else(|| "Canción".to_string())
                });

            let result = (|| -> Result<(), String> {
                let source = library_source(track)?;
                if source.starts_with(&root) {
                    return Err("El origen ya está dentro del dispositivo de destino".into());
                }
                let source_size = fs::metadata(&source).map_err(|e| e.to_string())?.len();
                let source_name = source
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();

                let mut destinations = Vec::new();
                for cand in &entries.entries {
                    if cand.size == source_size && cand.file_name == source_name {
                        destinations.push(cand.path.clone());
                    }
                }

                let identity = if destinations.is_empty() || !copy_missing {
                    let ident = digest(&source)?;
                    if destinations.is_empty() {
                        let database = db.lock().map_err(|e| e.to_string())?;
                        destinations = find_track_destination(
                            &entries,
                            &entries.sidecars,
                            &mut device_hashes,
                            &source,
                            &ident,
                            Some(&database),
                            Some(track.id),
                        );
                        drop(database);
                    }
                    ident
                } else {
                    (source_size, String::new())
                };

                if copy_missing && !destinations.is_empty() {
                    let database = db.lock().map_err(|e| e.to_string())?;
                    database
                        .set_track_synced(&track.path, true)
                        .map_err(|e| e.to_string())?;
                    let _ = database.link_track_to_device(&dev_id, &dev_name, track.id);
                    let _ = database.remove_backlog_entry(track.id, &dev_id);
                    let _ = database.clean_garbage_backlog(track.id);
                    drop(database);
                    report.skipped += 1;
                    report.track_ids.push(track.id);

                    let overall_percent = ((current + 1) as f64 / total_tracks as f64) * 100.0;
                    let _ = events.emit(
                        "device_transfer_progress",
                        DeviceTransferProgress {
                            current_track: current + 1,
                            total_tracks,
                            track_title: track_title.clone(),
                            bytes_copied: source_size,
                            bytes_total: source_size,
                            track_percent: 100.0,
                            overall_percent,
                            phase: "transferring".to_string(),
                        },
                    );
                    let _ = events.emit(
                        "device_sync_progress",
                        serde_json::json!({
                            "current": current + 1,
                            "total": total_tracks,
                            "filename": track.title
                        }),
                    );
                    return Ok(());
                }

                if destinations.is_empty() && copy_missing {
                    let dest = safe_destination(&target, &source, &identity)?;
                    let events_copy = events.clone();
                    let track_title_copy = track_title.clone();

                    let mut last_emitted_bytes = 0u64;
                    copy_new_file_with_progress(
                        &source,
                        &dest,
                        &identity,
                        Some(move |bytes_copied: u64| {
                            if bytes_copied - last_emitted_bytes >= 262144 || bytes_copied == source_size {
                                last_emitted_bytes = bytes_copied;
                                let track_pct = if source_size > 0 {
                                    (bytes_copied as f64 / source_size as f64) * 100.0
                                } else {
                                    100.0
                                };
                                let overall_pct = ((current as f64 + (track_pct / 100.0)) / total_tracks as f64) * 100.0;
                                let _ = events_copy.emit(
                                    "device_transfer_progress",
                                    DeviceTransferProgress {
                                        current_track: current + 1,
                                        total_tracks,
                                        track_title: track_title_copy.clone(),
                                        bytes_copied,
                                        bytes_total: source_size,
                                        track_percent: track_pct,
                                        overall_percent: overall_pct,
                                        phase: "transferring".to_string(),
                                    },
                                );
                            }
                        }),
                    )?;

                    report.copied += 1;
                    entries.push(DeviceEntry {
                        path: dest.clone(),
                        size: identity.0,
                        file_name: dest
                            .file_name()
                            .map(|f| f.to_string_lossy().into_owned())
                            .unwrap_or_default(),
                    });
                    device_hashes.insert(dest.clone(), identity.clone());
                    destinations.push(dest);
                }

                if destinations.is_empty() {
                    return Ok(());
                }

                let _ = events.emit(
                    "device_transfer_progress",
                    DeviceTransferProgress {
                        current_track: current + 1,
                        total_tracks,
                        track_title: track_title.clone(),
                        bytes_copied: source_size,
                        bytes_total: source_size,
                        track_percent: 100.0,
                        overall_percent: ((current as f64 + 0.95) / total_tracks as f64) * 100.0,
                        phase: "reconciling".to_string(),
                    },
                );

                let database = db.lock().map_err(|e| e.to_string())?;
                for destination in destinations {
                    let latest = database.get_track(track.id).map_err(|e| e.to_string())?;
                    let resolution = resolutions
                        .iter()
                        .find(|r| crate::metadata_sync::resolution_matches(&destination, r));
                    match crate::metadata_sync::reconcile_device_with_identity(
                        &database,
                        &latest,
                        &destination,
                        &app_data,
                        resolution,
                        Some(&identity),
                    ) {
                        Ok(mut result) => {
                            report.metadata.updated += result.updated;
                            report.metadata.covers += result.covers;
                            report.metadata.conflicts.append(&mut result.conflicts);
                            report.metadata.warnings.append(&mut result.warnings);
                        }
                        Err(error) => report.metadata.warnings.push(format!(
                            "{}: {error}",
                            track.title.as_deref().unwrap_or("Canción")
                        )),
                    }
                }
                database
                    .set_track_synced(&track.path, true)
                    .map_err(|e| e.to_string())?;
                let _ = database.link_track_to_device(&dev_id, &dev_name, track.id);
                let _ = database.remove_backlog_entry(track.id, &dev_id);
                let _ = database.clean_garbage_backlog(track.id);
                report.track_ids.push(track.id);

                let _ = events.emit(
                    "device_sync_progress",
                    serde_json::json!({
                        "current": current + 1,
                        "total": total_tracks,
                        "filename": track.title
                    }),
                );
                Ok(())
            })();

            if let Err(error) = result {
                report.metadata.warnings.push(format!(
                    "{}: {error}",
                    track.title.as_deref().unwrap_or("Canción")
                ));
            }
        }

        let _ = events.emit(
            "device_transfer_progress",
            DeviceTransferProgress {
                current_track: total_tracks,
                total_tracks,
                track_title: "Transferencia completada".to_string(),
                bytes_copied: 0,
                bytes_total: 0,
                track_percent: 100.0,
                overall_percent: 100.0,
                phase: "done".to_string(),
            },
        );

        Ok::<_, String>(report)
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("library_updated", ());
    Ok(report)
}

#[tauri::command]
pub async fn sync_tracks_to_device(
    app: AppHandle,
    state: State<'_, AppState>,
    track_ids: Vec<i64>,
    device_path: String,
) -> Result<DeviceSyncReport, String> {
    exchange_device(app, state, Some(track_ids), device_path, true, vec![]).await
}

#[tauri::command]
pub async fn synchronize_device_metadata(
    app: AppHandle,
    state: State<'_, AppState>,
    device_path: String,
    track_ids: Option<Vec<i64>>,
    resolutions: Option<Vec<crate::metadata_sync::Resolution>>,
) -> Result<DeviceSyncReport, String> {
    exchange_device(
        app,
        state,
        track_ids,
        device_path,
        false,
        resolutions.unwrap_or_default(),
    )
    .await
}

fn is_directory_empty_or_orphan(dir: &Path) -> bool {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return false,
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            return false;
        }
        files.push(path);
    }
    if files.is_empty() {
        return true;
    }
    let all_junk = files.iter().all(|f| {
        let name = f.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name == ".DS_Store" || name == "Thumbs.db" || name == "desktop.ini" {
            return true;
        }
        if name.ends_with(".musync.json") {
            let audio_stem = &name[..name.len() - ".musync.json".len()];
            let parent_dir = f.parent().unwrap_or(Path::new(""));
            let audio_exists = ["mp3", "m4a", "flac", "ogg", "wav", "opus", "aac"]
                .iter()
                .any(|ext| parent_dir.join(format!("{audio_stem}.{ext}")).exists());
            return !audio_exists;
        }
        false
    });

    if all_junk {
        for f in &files {
            let _ = fs::remove_file(f);
        }
        return true;
    }

    false
}

pub fn prune_empty_parent_directories<P: AsRef<Path>, R: AsRef<Path>>(
    file_path: P,
    stop_at_root: R,
) {
    let stop_root = stop_at_root.as_ref();
    let mut current = match file_path.as_ref().parent() {
        Some(p) => p.to_path_buf(),
        None => return,
    };

    while current.starts_with(stop_root) && current != stop_root {
        if is_directory_empty_or_orphan(&current) {
            if fs::remove_dir(&current).is_err() {
                break;
            }
        } else {
            break;
        }
        current = match current.parent() {
            Some(p) => p.to_path_buf(),
            None => break,
        };
    }
}

pub fn prune_empty_directories_recursive(current: &Path, root: &Path) -> usize {
    let mut cleaned = 0;
    if !current.is_dir() || current.is_symlink() {
        return 0;
    }
    if let Ok(entries) = fs::read_dir(current) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() && !p.is_symlink() {
                cleaned += prune_empty_directories_recursive(&p, root);
            }
        }
    }
    if current != root && is_directory_empty_or_orphan(current) {
        if fs::remove_dir(current).is_ok() {
            cleaned += 1;
        }
    }
    cleaned
}

#[tauri::command]
pub async fn delete_from_device(
    state: State<'_, AppState>,
    track_path: String,
    device_path: String,
) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_device_root(&device_path)?;
        let track = db
            .lock()
            .map_err(|e| e.to_string())?
            .get_all_tracks()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|t| t.path == track_path)
            .ok_or("La canción no está en la biblioteca")?;
        let source = library_source(&track)?;
        let identity = digest(&source)?;
        let music = get_device_music_dir(root.to_str().ok_or("Ruta inválida")?);
        let entries = scan_device_entries(&root, &music)?;
        let mut device_hashes = std::collections::HashMap::new();
        let matches = {
            let database = db.lock().ok();
            find_track_destination(
                &entries,
                &entries.sidecars,
                &mut device_hashes,
                &source,
                &identity,
                database.as_deref(),
                Some(track.id),
            )
        };

        for path in matches {
            let verified = match contained_file(&root, &path) {
                Ok(v) => v,
                Err(e) => {
                    eprintln!("[delete_from_device] Error validando archivo {}: {e}", path.display());
                    continue;
                }
            };
            if verified == source {
                return Err(
                    "El archivo del dispositivo es el archivo original de biblioteca".into(),
                );
            }
            if verified.exists() {
                if let Err(e) = fs::remove_file(&verified) {
                    eprintln!("[delete_from_device] No se pudo eliminar {}: {e}", verified.display());
                }
            }
            if let Ok(sidecar_path) = crate::metadata_sync::sidecar(&verified) {
                if sidecar_path.exists() {
                    let _ = fs::remove_file(sidecar_path);
                }
            }
            prune_empty_parent_directories(&verified, &music);
        }
        if music.exists() {
            prune_empty_directories_recursive(&music, &music);
        }

        let database = db.lock().map_err(|e| e.to_string())?;
        database
            .set_track_synced(&track_path, false)
            .map_err(|e| e.to_string())?;
        let dev_id = device_identifier(&device_path, "Dispositivo");
        let _ = database.unlink_track_from_device(&dev_id, track.id);
        let _ = database.clean_garbage_backlog(track.id);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(any(not(target_os = "android"), test))]
fn delete_library_track(
    db: &crate::db::Database,
    id: i64,
    expected_path: &str,
) -> Result<(), String> {
    let track = db.get_track(id).map_err(|e| e.to_string())?;
    if track.path != expected_path {
        return Err("La ruta no corresponde a la canción seleccionada".into());
    }
    match fs::symlink_metadata(&track.path) {
        Ok(info) => {
            if !info.is_file() || info.file_type().is_symlink() {
                return Err("No se eliminarán enlaces ni directorios".into());
            }
            let verified = library_source(&track)?;
            fs::remove_file(&verified)
                .map_err(|e| format!("No se pudo eliminar el archivo: {e}"))?;
            if let Ok(sidecar_path) = crate::metadata_sync::sidecar(&verified) {
                let _ = fs::remove_file(sidecar_path);
            }
            if let Some(parent) = verified.parent() {
                if let Some(gp) = parent.parent() {
                    if let Some(ggp) = gp.parent() {
                        prune_empty_parent_directories(&verified, ggp);
                    } else {
                        prune_empty_parent_directories(&verified, gp);
                    }
                }
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    db.delete_track(id).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn delete_local_track(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
    track_path: String,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return delete_android_selection(app, state, vec![(track_id, track_path)])
        .await
        .map(|_| ());
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        let db = state.db.lock().map_err(|e| e.to_string())?;
        delete_library_track(&db, track_id, &track_path)
    }
}
#[tauri::command]
pub async fn delete_local_tracks(
    app: AppHandle,
    state: State<'_, AppState>,
    tracks: Vec<(i64, String)>,
) -> Result<usize, String> {
    #[cfg(target_os = "android")]
    return delete_android_selection(app, state, tracks).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        let db = state.db.lock().map_err(|e| e.to_string())?;
        for (id, path) in &tracks {
            if db.get_track(*id).map_err(|e| e.to_string())?.path != *path {
                return Err("La ruta no corresponde a la selección".into());
            }
        }
        let mut count = 0;
        for (id, path) in tracks {
            delete_library_track(&db, id, &path)
                .map_err(|e| format!("Se eliminaron {count} canciones antes del error: {e}"))?;
            count += 1;
        }
        Ok(count)
    }
}

#[cfg(target_os = "android")]
async fn delete_android_selection(
    app: AppHandle,
    state: State<'_, AppState>,
    tracks: Vec<(i64, String)>,
) -> Result<usize, String> {
    if tracks.is_empty() || tracks.len() > 2000 {
        return Err("Selecciona entre 1 y 2000 canciones para borrar.".into());
    }
    let requested: std::collections::HashMap<_, _> = tracks
        .iter()
        .map(|(id, path)| (path.clone(), *id))
        .collect();
    if requested.len() != tracks.len() {
        return Err("La selección contiene canciones duplicadas.".into());
    }
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        for (id, path) in &tracks {
            let track = db.get_track(*id).map_err(|e| e.to_string())?;
            if track.path != *path {
                return Err("La ruta no corresponde a la canción seleccionada.".into());
            }
            library_source(&track).map_err(|_| "No se puede verificar la canción. Revisa el permiso de música de Android y vuelve a analizar la carpeta.".to_string())?;
        }
    }
    // Never hold SQLite while Android waits for the user's per-song consent.
    let result = crate::native_audio::delete_media(
        app.clone(),
        tracks.iter().map(|(_, path)| path.clone()).collect(),
    )
    .await?;
    if result
        .deleted_paths
        .iter()
        .any(|path| !requested.contains_key(path))
    {
        return Err(
            "Android devolvió una identidad de borrado inesperada; se conservó la biblioteca."
                .into(),
        );
    }
    let deleted: std::collections::HashSet<_> = result.deleted_paths.iter().collect();
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        let transaction = db.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        for path in &deleted {
            let id = requested[*path];
            if db.get_track(id).map_err(|e| e.to_string())?.path != **path {
                return Err("La biblioteca cambió durante el borrado; vuelve a analizarla.".into());
            }
            db.delete_track(id).map_err(|e| e.to_string())?;
        }
        transaction.commit().map_err(|e| e.to_string())?;
    }
    if !deleted.is_empty() {
        let _ = app.emit("library_updated", ());
    }
    if let Some(error) = result.error {
        return Err(format!(
            "{error} Eliminadas: {} de {}.",
            deleted.len(),
            tracks.len()
        ));
    }
    if result.cancelled || deleted.len() != tracks.len() {
        return Err(format!(
            "Eliminación sin completar: {} de {}. Las demás canciones se conservaron.",
            deleted.len(),
            tracks.len()
        ));
    }
    Ok(deleted.len())
}

pub(crate) fn sync_single_track_to_device(
    db: &crate::db::Database,
    track: &crate::db::Track,
    device_path: &str,
    app_data: &Path,
) -> Result<bool, String> {
    let root = validate_device_root(device_path)?;
    let source = match library_source(track) {
        Ok(s) => s,
        Err(_) => return Ok(false),
    };
    let identity = match digest(&source) {
        Ok(id) => id,
        Err(_) => return Ok(false),
    };
    let music = get_device_music_dir(root.to_str().ok_or("Ruta inválida")?);
    let entries = scan_device_entries(&root, &music).unwrap_or_default();
    let mut device_hashes = std::collections::HashMap::new();

    let destinations = find_track_destination(
        &entries,
        &entries.sidecars,
        &mut device_hashes,
        &source,
        &identity,
        Some(db),
        Some(track.id),
    );

    if destinations.is_empty() {
        return Ok(false);
    }

    for dest in destinations {
        let _ = crate::metadata_sync::reconcile_device_with_identity(
            db,
            track,
            &dest,
            app_data,
            None,
            Some(&identity),
        );
    }

    Ok(true)
}

pub(crate) fn propagate_track_edit(
    app: &tauri::AppHandle,
    db: &crate::db::Database,
    old_track: &crate::db::Track,
    new_track: &crate::db::Track,
) {
    let connected = get_connected_devices().unwrap_or_default();
    let app_data = crate::resolve_app_data_dir(app);

    if new_track.synced {
        for dev in &connected {
            let dev_id = device_identifier(&dev.path, &dev.name);
            let _ = db.link_track_to_device(&dev_id, &dev.name, new_track.id);
        }
    }

    let mut linked_devices = db.get_devices_linked_to_track(new_track.id).unwrap_or_default();
    if linked_devices.is_empty() && !connected.is_empty() && new_track.synced {
        for dev in &connected {
            let dev_id = device_identifier(&dev.path, &dev.name);
            let _ = db.link_track_to_device(&dev_id, &dev.name, new_track.id);
            linked_devices.push((dev_id, dev.name.clone()));
        }
    }

    if linked_devices.is_empty() {
        return;
    }

    let old_json = serde_json::to_string(old_track).unwrap_or_default();
    let new_json = serde_json::to_string(new_track).unwrap_or_default();

    for (dev_id, dev_name) in linked_devices {
        if let Some(conn_dev) = connected.iter().find(|d| device_identifier(&d.path, &d.name) == dev_id) {
            match sync_single_track_to_device(db, new_track, &conn_dev.path, &app_data) {
                Ok(true) => {
                    let _ = db.link_track_to_device(&dev_id, &dev_name, new_track.id);
                    let _ = db.remove_backlog_entry(new_track.id, &dev_id);
                }
                _ => {
                    let _ = db.record_backlog_entry(new_track.id, &dev_id, &dev_name, &old_json, &new_json);
                }
            }
        } else {
            let _ = db.record_backlog_entry(new_track.id, &dev_id, &dev_name, &old_json, &new_json);
        }
    }

    let _ = db.clean_garbage_backlog(new_track.id);
    let _ = app.emit("sync_backlog_updated", ());
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AutoSyncResult {
    pub device_id: String,
    pub device_name: String,
    pub synced_count: usize,
    pub warnings: Vec<String>,
}

#[tauri::command]
pub async fn auto_sync_device(
    app: AppHandle,
    state: State<'_, AppState>,
    device_path: String,
) -> Result<AutoSyncResult, String> {
    let db = state.db.clone();
    let app_data = crate::resolve_app_data_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_device_root(&device_path)?;
        let dev_info = get_connected_devices()?
            .into_iter()
            .find(|d| fs::canonicalize(&d.path).ok().as_ref() == Some(&root))
            .ok_or("Dispositivo no encontrado")?;
        let dev_id = device_identifier(&dev_info.path, &dev_info.name);

        let _ = app.emit(
            "device_validation_progress",
            DeviceValidationProgress {
                current: 0,
                total: 0,
                track_title: format!("Escaneando {}...", dev_info.name),
                percent: 0.0,
                phase: "scanning".to_string(),
                synced_count: 0,
            },
        );

        // 1. Scan device in a single pass (audio entries + sidecars in memory)
        let music = get_device_music_dir(root.to_str().ok_or("Ruta inválida")?);
        let scan = scan_device_entries(&root, &music).unwrap_or_default();

        let mut entry_index: std::collections::HashSet<(String, u64)> =
            std::collections::HashSet::with_capacity(scan.entries.len());
        for entry in &scan.entries {
            entry_index.insert((entry.file_name.clone(), entry.size));
        }

        let (all_tracks, backlog) = {
            let database = db.lock().map_err(|e| e.to_string())?;
            let tracks = database.get_all_tracks().unwrap_or_default();
            let backlog = database.get_pending_backlog_for_device(&dev_id).unwrap_or_default();
            (tracks, backlog)
        };
        // NOTE: db.lock() is released immediately!

        let total = all_tracks.len();
        let mut synced_ids = Vec::new();
        let mut unlinked_ids = Vec::new();

        for (idx, t) in all_tracks.iter().enumerate() {
            let source_name = Path::new(&t.path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let source_len = fs::metadata(&t.path).map(|m| m.len()).unwrap_or(0);

            let is_match = source_len > 0 && entry_index.contains(&(source_name.clone(), source_len));

            if is_match {
                synced_ids.push(t.id);
            } else {
                unlinked_ids.push(t.id);
            }

            if idx % 10 == 0 || idx == total - 1 {
                let percent = if total > 0 {
                    ((idx + 1) as f64 / total as f64) * 100.0
                } else {
                    100.0
                };
                let _ = app.emit(
                    "device_validation_progress",
                    DeviceValidationProgress {
                        current: idx + 1,
                        total,
                        track_title: t.title.clone().unwrap_or_else(|| source_name.clone()),
                        percent,
                        phase: "validating".to_string(),
                        synced_count: synced_ids.len(),
                    },
                );
            }
        }

        // Batch update links and sync state with a single lock
        {
            let database = db.lock().map_err(|e| e.to_string())?;
            for t in &all_tracks {
                let synced = synced_ids.contains(&t.id);
                let _ = database.set_track_synced(&t.path, synced);
                if synced {
                    let _ = database.link_track_to_device(&dev_id, &dev_info.name, t.id);
                } else {
                    let _ = database.unlink_track_from_device(&dev_id, t.id);
                }
            }
        }

        // 2. Check pending backlog for this device
        let mut backlog_synced_count = 0;
        let mut warnings = Vec::new();

        if !backlog.is_empty() {
            let database = db.lock().map_err(|e| e.to_string())?;
            for item in backlog {
                if let Ok(track) = database.get_track(item.track_id) {
                    match sync_single_track_to_device(&database, &track, &dev_info.path, &app_data) {
                        Ok(true) => {
                            let _ = database.remove_backlog_entry(item.track_id, &dev_id);
                            let _ = database.link_track_to_device(&dev_id, &dev_info.name, item.track_id);
                            let _ = database.clean_garbage_backlog(item.track_id);
                            backlog_synced_count += 1;
                        }
                        Ok(false) => {
                            let _ = database.remove_backlog_entry(item.track_id, &dev_id);
                            let _ = database.unlink_track_from_device(&dev_id, item.track_id);
                            let _ = database.clean_garbage_backlog(item.track_id);
                        }
                        Err(e) => {
                            warnings.push(format!("Error sincronizando {}: {e}", track.title.as_deref().unwrap_or("canción")));
                        }
                    }
                } else {
                    let _ = database.remove_backlog_entry(item.track_id, &dev_id);
                }
            }
        }

        let _ = app.emit(
            "device_validation_progress",
            DeviceValidationProgress {
                current: total,
                total,
                track_title: format!("Validación completada en {}", dev_info.name),
                percent: 100.0,
                phase: "completed".to_string(),
                synced_count: synced_ids.len(),
            },
        );

        let _ = app.emit("library_updated", ());
        if backlog_synced_count > 0 {
            let _ = app.emit("sync_backlog_updated", ());
        }

        Ok(AutoSyncResult {
            device_id: dev_id,
            device_name: dev_info.name,
            synced_count: synced_ids.len() + backlog_synced_count,
            warnings,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clean_device_empty_directories(
    device_path: String,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_device_root(&device_path)?;
        let music = get_device_music_dir(root.to_str().ok_or("Ruta inválida")?);
        let cleaned = prune_empty_directories_recursive(&music, &music);
        Ok(cleaned)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DeviceTraceabilityInfo {
    pub device_id: String,
    pub device_name: String,
    pub track_id: i64,
    pub track_title: Option<String>,
    pub track_artist: Option<String>,
    pub linked_at: Option<String>,
    pub last_synced_at: Option<String>,
}

#[tauri::command]
pub fn get_device_traceability(state: State<'_, AppState>) -> Result<Vec<DeviceTraceabilityInfo>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let links = db.get_all_device_links().map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for l in links {
        let (title, artist) = db.get_track(l.track_id).map(|t| (t.title, t.artist)).unwrap_or((None, None));
        result.push(DeviceTraceabilityInfo {
            device_id: l.device_id,
            device_name: l.device_name,
            track_id: l.track_id,
            track_title: title,
            track_artist: artist,
            linked_at: l.linked_at,
            last_synced_at: l.last_synced_at,
        });
    }
    Ok(result)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BacklogItemInfo {
    pub id: i64,
    pub track_id: i64,
    pub track_title: Option<String>,
    pub track_artist: Option<String>,
    pub device_id: String,
    pub device_name: String,
    pub created_at: Option<String>,
}

#[tauri::command]
pub fn get_sync_backlog(state: State<'_, AppState>) -> Result<Vec<BacklogItemInfo>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let entries = db.get_all_backlog_entries().map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for e in entries {
        let (title, artist) = db.get_track(e.track_id).map(|t| (t.title, t.artist)).unwrap_or((None, None));
        result.push(BacklogItemInfo {
            id: e.id,
            track_id: e.track_id,
            track_title: title,
            track_artist: artist,
            device_id: e.device_id,
            device_name: e.device_name,
            created_at: e.created_at,
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "musync-devices-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    #[test]
    fn display_name_hides_duplicate_vendor_and_serial() {
        assert_eq!(
            format_device_name("mtp:host=OnePlus_OnePlus_15R_3C166B001LN00000"),
            "OnePlus 15R"
        );
    }
    #[test]
    fn detection_is_read_only_and_hashes_disambiguate_same_filenames() {
        let root = fixture();
        assert_eq!(
            get_device_music_dir(root.to_str().unwrap()),
            root.join("Music")
        );
        assert!(!root.join("Music").exists());
        fs::create_dir(root.join("Music")).unwrap();
        fs::write(root.join("Music/song.mp3"), b"one song").unwrap();
        fs::write(root.join("source.mp3"), b"two song").unwrap();
        let index = device_index(&root, &root.join("Music")).unwrap();
        assert!(!index.contains_key(&digest(&root.join("source.mp3")).unwrap()));
        fs::rename(root.join("Music/song.mp3"), root.join("Music/renamed.mp3")).unwrap();
        assert!(device_index(&root, &root.join("Music"))
            .unwrap()
            .contains_key(&digest(&root.join("Music/renamed.mp3")).unwrap()));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn transfer_never_overwrites_existing_files_and_verifies_copy() {
        let root = fixture();
        fs::create_dir(root.join("Music")).unwrap();
        let source = root.join("song.mp3");
        fs::write(&source, b"source song").unwrap();
        let existing = root.join("Music/song.mp3");
        fs::write(&existing, b"other song!").unwrap();
        let identity = digest(&source).unwrap();
        let dest = safe_destination(&root.join("Music"), &source, &identity).unwrap();
        assert_ne!(dest, existing);
        copy_new_file(&source, &dest, &identity).unwrap();
        assert_eq!(digest(&dest).unwrap(), identity);
        assert_eq!(fs::read(&existing).unwrap(), b"other song!");
        assert!(copy_new_file(&source, &existing, &identity).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn local_delete_verifies_database_identity_and_keeps_record_on_error() {
        let root = fixture();
        let song = root.join("song.mp3");
        let unrelated = root.join("unrelated.mp3");
        fs::write(&song, b"song").unwrap();
        fs::write(&unrelated, b"unrelated").unwrap();
        let db = crate::db::Database::new(PathBuf::from(":memory:")).unwrap();
        let mut track = crate::db::Track {
            id: 0,
            path: song.to_string_lossy().into_owned(),
            title: None,
            artist: None,
            album: None,
            year: None,
            genre: None,
            duration: None,
            lyrics: None,
            cover_path: None,
            synced: false,
        };
        let id = db.insert_track(&track).unwrap();
        assert!(delete_library_track(&db, id, unrelated.to_str().unwrap()).is_err());
        assert!(unrelated.exists() && song.exists());
        delete_library_track(&db, id, song.to_str().unwrap()).unwrap();
        assert!(!song.exists());
        assert!(db.get_track(id).is_err());
        let directory = root.join("fake.mp3");
        fs::create_dir(&directory).unwrap();
        track.path = directory.to_string_lossy().into_owned();
        let id = db.insert_track(&track).unwrap();
        assert!(delete_library_track(&db, id, &track.path).is_err());
        assert!(db.get_track(id).is_ok());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn library_copy_and_delete_reject_replaced_parent_directory() {
        let root = fixture();
        let library = root.join("library");
        let outside = root.join("outside");
        fs::create_dir(&library).unwrap();
        fs::create_dir(&outside).unwrap();
        let song = library.join("song.mp3");
        fs::write(&song, b"original song").unwrap();
        fs::write(outside.join("song.mp3"), b"unrelated song").unwrap();
        let db = crate::db::Database::new(PathBuf::from(":memory:")).unwrap();
        let track = crate::db::Track {
            id: 0,
            path: song.to_string_lossy().into_owned(),
            title: None,
            artist: None,
            album: None,
            year: None,
            genre: None,
            duration: None,
            lyrics: None,
            cover_path: None,
            synced: false,
        };
        let id = db.insert_track(&track).unwrap();
        assert_eq!(library_source(&track).unwrap(), song);

        fs::rename(&library, root.join("original-library")).unwrap();
        std::os::unix::fs::symlink(&outside, &library).unwrap();
        assert!(
            library_source(&track).is_err(),
            "A replaced ancestor cannot be used as a synchronization source"
        );
        assert!(delete_library_track(&db, id, &track.path).is_err());
        assert!(
            db.get_track(id).is_ok(),
            "Rejected deletion must retain the library record"
        );
        assert_eq!(
            fs::read(outside.join("song.mp3")).unwrap(),
            b"unrelated song"
        );
        assert_eq!(
            fs::read(root.join("original-library/song.mp3")).unwrap(),
            b"original song"
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn device_index_rejects_escape_and_does_not_follow_symlinks() {
        let root = fixture();
        fs::create_dir(root.join("Music")).unwrap();
        fs::write(root.join("secret.mp3"), b"secret").unwrap();
        std::os::unix::fs::symlink(root.join("secret.mp3"), root.join("Music/link.mp3")).unwrap();
        assert!(device_index(&root, &root.join("Music")).unwrap().is_empty());
        assert!(contained_file(&root, &root.join("Music/link.mp3")).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn test_empty_directory_and_orphan_cleanup() {
        let root = fixture();
        let music = root.join("Music");
        let artist_album = music.join("Artist/Album");
        fs::create_dir_all(&artist_album).unwrap();
        
        let song = artist_album.join("song.mp3");
        let sidecar = artist_album.join("song.mp3.musync.json");
        fs::write(&song, b"audio").unwrap();
        fs::write(&sidecar, b"{}").unwrap();

        assert!(!is_directory_empty_or_orphan(&artist_album));

        fs::remove_file(&song).unwrap();
        assert!(is_directory_empty_or_orphan(&artist_album));
        assert!(!sidecar.exists());

        prune_empty_parent_directories(&artist_album.join("dummy.mp3"), &music);
        assert!(!artist_album.exists());
        assert!(!music.join("Artist").exists());
        assert!(music.exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn exact_file_match_detects_unsynced_track_by_name_and_size() {
        let root = fixture();
        let music = root.join("Music");
        fs::create_dir_all(&music).unwrap();
        let phone_file = music.join("test_song.mp3");
        fs::write(&phone_file, b"identical audio content 12345").unwrap();

        let entries = scan_device_entries(&root, &music).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].file_name, "test_song.mp3");
        assert_eq!(entries[0].size, 29);

        let local_lib = root.join("LocalMusic");
        fs::create_dir_all(&local_lib).unwrap();
        let local_file = local_lib.join("test_song.mp3");
        fs::write(&local_file, b"identical audio content 12345").unwrap();

        let candidate_exists = entries.iter().any(|e| e.size == 29 && e.file_name == "test_song.mp3");
        assert!(candidate_exists);

        fs::remove_dir_all(root).unwrap();
    }
}
