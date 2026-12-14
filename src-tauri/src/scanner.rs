use crate::db::{Database, Track};
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use walkdir::WalkDir;

#[derive(Debug, Default, Serialize)]
pub struct ScanSummary {
    pub scanned: usize,
    pub imported: usize,
    pub metadata_errors: usize,
    pub skipped: usize,
    pub warnings: Vec<String>,
}

pub fn is_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "mp3"
                    | "flac"
                    | "wav"
                    | "ogg"
                    | "oga"
                    | "opus"
                    | "m4a"
                    | "aac"
                    | "aiff"
                    | "aif"
                    | "wma"
                    | "webm"
            )
        })
        .unwrap_or(false)
}

pub fn clean_media_title(title: &str) -> String {
    let trimmed = title.trim();
    if let Some(pos) = trimmed.rfind('[') {
        if let Some(close) = trimmed[pos..].find(']') {
            let inner = &trimmed[pos + 1..pos + close];
            if inner.len() == 11
                && inner
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                let prefix = trimmed[..pos].trim();
                if !prefix.is_empty() {
                    return prefix.to_string();
                }
            }
        }
    }
    trimmed.to_string()
}

pub fn extract_track_info(
    p: &Path,
    covers_dir: Option<&Path>,
    root: Option<&Path>,
) -> (Track, Option<String>) {
    let mut track = Track {
        id: 0,
        path: p.to_string_lossy().into_owned(),
        title: p.file_stem().map(|s| s.to_string_lossy().into_owned()),
        artist: None,
        album: None,
        year: None,
        genre: None,
        duration: None,
        lyrics: None,
        cover_path: None,
        synced: false,
    };
    let mut metadata_error = None;
    match Probe::open(p).and_then(|probe| probe.read()) {
        Ok(tagged_file) => {
            track.duration = Some(tagged_file.properties().duration().as_secs() as i64);
            if let Some(tag) = tagged_file
                .primary_tag()
                .or_else(|| tagged_file.first_tag())
            {
                track.title = tag
                    .title()
                    .map(|s| s.into_owned())
                    .filter(|s| !s.trim().is_empty())
                    .or(track.title);
                track.artist = tag.artist().map(|s| s.into_owned());
                track.album = tag.album().map(|s| s.into_owned());
                track.year = tag.year().map(|y| y as i32);
                track.genre = tag.genre().map(|s| s.into_owned());
                track.lyrics = tag.get_string(&ItemKey::Lyrics).map(str::to_owned);
                if let Some(covers_dir) = covers_dir {
                    if let Some(pic) = tag.pictures().first() {
                        if pic.data().len() <= 20 * 1024 * 1024 {
                            let extension = if pic.data().starts_with(b"\x89PNG") {
                                "png"
                            } else {
                                "jpg"
                            };
                            let cover = covers_dir
                                .join(format!("{:x}.{extension}", md5::compute(pic.data())));
                            if cover.exists() || fs::write(&cover, pic.data()).is_ok() {
                                track.cover_path = Some(cover.to_string_lossy().into_owned());
                            }
                        }
                    }
                }
            }
        }
        Err(e) => {
            metadata_error = Some(e.to_string());
        }
    }
    // Fallback metadata inference from directory hierarchy: .../Artist/Album/Track.ext
    if track.artist.is_none() || track.album.is_none() {
        if let Some(album_dir) = p.parent() {
            if root.map_or(true, |r| album_dir != r) {
                if track.album.is_none() {
                    if let Some(name) = album_dir.file_name().and_then(|s| s.to_str()) {
                        let name = name.trim();
                        if !name.is_empty() && name != "Sin álbum" {
                            track.album = Some(name.to_string());
                        }
                    }
                }
                if let Some(artist_dir) = album_dir.parent() {
                    if root.map_or(true, |r| artist_dir != r) && track.artist.is_none() {
                        if let Some(name) = artist_dir.file_name().and_then(|s| s.to_str()) {
                            let name = name.trim();
                            if !name.is_empty() && name != "Artista desconocido" {
                                track.artist = Some(name.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(ref title) = track.title {
        let cleaned = clean_media_title(title);
        if !cleaned.is_empty() {
            track.title = Some(cleaned);
        }
    }
    (track, metadata_error)
}

pub fn import_single_file(
    db: Arc<Mutex<Database>>,
    app_data_dir: &Path,
    path: &Path,
) -> Result<Track, String> {
    if !path.is_file() || !is_audio_file(path) {
        return Err("No es un archivo de audio válido".into());
    }
    let covers_dir = crate::cover_cache::directory(app_data_dir).ok();
    let (track, _) = extract_track_info(path, covers_dir.as_deref(), None);
    let database = db.lock().map_err(|e| e.to_string())?;
    let track_id = database
        .insert_track(&track)
        .map_err(|e| format!("No se pudo guardar {}: {e}", path.display()))?;
    let _ = crate::metadata_sync::import_scanned_metadata(&database, track_id, app_data_dir);
    let mut saved = track;
    saved.id = track_id;
    Ok(saved)
}

/// Reads source files only. Artwork and the library database live in app_data_dir.
pub fn scan_directory(
    db: Arc<Mutex<Database>>,
    path: &str,
    app_data_dir: PathBuf,
) -> Result<ScanSummary, String> {
    let expanded = if let Some(rest) = path.strip_prefix("~/") {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .map(|home| home.join(rest))
            .unwrap_or_else(|| PathBuf::from(path))
    } else {
        PathBuf::from(path)
    };
    let root =
        fs::canonicalize(&expanded).map_err(|e| format!("No se puede abrir la carpeta: {e}"))?;
    if !root.is_dir() {
        return Err("La ruta seleccionada no es una carpeta".into());
    }
    fs::read_dir(&root).map_err(|e| format!("No se puede leer la carpeta: {e}"))?;
    let covers_dir = crate::cover_cache::directory(&app_data_dir)
        .map_err(|e| format!("No se puede crear la caché de portadas: {e}"))?;
    let mut summary = ScanSummary::default();
    for entry in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            !entry.file_type().is_dir()
                || !entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".musync-download-")
        })
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => {
                summary.skipped += 1;
                if summary.warnings.len() < 20 {
                    summary.warnings.push(e.to_string());
                }
                continue;
            }
        };
        let p = entry.path();
        // Symlinks are excluded: neither the scan nor later deletion may escape a selected tree.
        if !entry.file_type().is_file() || !is_audio_file(p) {
            continue;
        }
        summary.scanned += 1;
        let (track, err) = extract_track_info(p, Some(&covers_dir), Some(&root));
        if let Some(e) = err {
            summary.metadata_errors += 1;
            if summary.warnings.len() < 20 {
                summary.warnings.push(format!("{}: {e}", p.display()));
            }
        }
        let database = db.lock().map_err(|e| e.to_string())?;
        let track_id = database
            .insert_track(&track)
            .map_err(|e| format!("No se pudo guardar {}: {e}", p.display()))?;
        if let Err(error) =
            crate::metadata_sync::import_scanned_metadata(&database, track_id, &app_data_dir)
        {
            if summary.warnings.len() < 20 {
                summary.warnings.push(error);
            }
        }
        summary.imported += 1;
    }

    // Purge tracks from database belonging to this root directory that no longer exist on disk
    if let Ok(database) = db.lock() {
        if let Ok(all_tracks) = database.get_all_tracks() {
            for tr in all_tracks {
                let p = Path::new(&tr.path);
                if p.starts_with(&root) && !p.exists() {
                    let _ = database.delete_track(tr.id);
                }
            }
        }
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn temp_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "musync-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }
    #[test]
    fn scan_reports_errors_and_imports_nested_audio_without_duplicates() {
        let temp = temp_dir("scanner");
        let music = temp.join("music/sub");
        fs::create_dir_all(&music).unwrap();
        fs::write(music.join("Canción.OPUS"), b"invalid audio metadata").unwrap();
        fs::write(music.join("notes.txt"), b"ignored").unwrap();
        fs::create_dir_all(music.join(".musync-download-active")).unwrap();
        fs::write(
            music.join(".musync-download-active/incomplete.mp3"),
            b"partial",
        )
        .unwrap();
        let db = Arc::new(Mutex::new(
            Database::new(PathBuf::from(":memory:")).unwrap(),
        ));
        let result = scan_directory(
            db.clone(),
            temp.join("music").to_str().unwrap(),
            temp.join("cache"),
        )
        .unwrap();
        assert_eq!(
            (result.scanned, result.imported, result.metadata_errors),
            (1, 1, 1)
        );
        let first = db.lock().unwrap().get_all_tracks().unwrap()[0].clone();
        assert_eq!(first.title.as_deref(), Some("Canción"));
        scan_directory(
            db.clone(),
            temp.join("music").to_str().unwrap(),
            temp.join("cache"),
        )
        .unwrap();
        let tracks = db.lock().unwrap().get_all_tracks().unwrap();
        assert_eq!(tracks.len(), 1);
        assert_eq!(first.id, tracks[0].id);
        assert!(scan_directory(db, "/musync-nonexistent-folder", temp.join("cache")).is_err());
        fs::remove_dir_all(temp).unwrap();
    }
    #[test]
    #[ignore = "Read-only integration scan; run explicitly against the user's music library"]
    fn scan_user_music_read_only() {
        let root =
            std::env::var("MUSYNC_TEST_MUSIC").unwrap_or_else(|_| "/mnt/datos/Música".into());
        assert!(
            Path::new(&root).is_dir(),
            "Requested real library must exist"
        );
        let retained = std::env::var_os("MUSYNC_TEST_DATA_DIR").map(PathBuf::from);
        let temp = retained.clone().unwrap_or_else(|| temp_dir("real-library"));
        fs::create_dir_all(&temp).unwrap();
        let db = Arc::new(Mutex::new(Database::new(temp.join("musync.db")).unwrap()));
        let result = scan_directory(db.clone(), &root, temp.clone()).unwrap();
        let tracks = db.lock().unwrap().get_all_tracks().unwrap();
        println!("SCAN_RESULT {}", serde_json::to_string(&result).unwrap());
        println!(
            "READABLE_DURATION {} WITH_ARTWORK {}",
            tracks
                .iter()
                .filter(|t| t.duration.unwrap_or(0) > 0)
                .count(),
            tracks.iter().filter(|t| t.cover_path.is_some()).count()
        );
        assert!(result.imported > 0);
        assert_eq!(result.imported, tracks.len());
        let filesystem_count = WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_file() && is_audio_file(e.path()))
            .count();
        assert_eq!(
            result.imported, filesystem_count,
            "Database count must match all supported filesystem entries"
        );
        assert!(tracks.iter().any(|t| t.duration.unwrap_or(0) > 0));
        drop(db);
        if retained.is_none() {
            fs::remove_dir_all(temp).unwrap();
        } else {
            println!("RETAINED_TEST_DATA {}", temp.display());
        }
    }
}
