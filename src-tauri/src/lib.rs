mod api_server;
mod cover_cache;
mod db;
mod devices;
mod directory;
mod downloads;
mod library;
mod lyrics;
mod metadata;
mod metadata_sync;
mod native_audio;
mod scanner;

use db::{Database, Playlist, Track};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};

pub struct AppState {
    pub db: Arc<Mutex<Database>>,
}

pub struct CliState {
    pub initial_file: Mutex<Option<String>>,
}

pub fn resolve_app_data_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    if let Ok(dir) = app.path().app_data_dir() {
        return dir;
    }
    if let Ok(dir) = app.path().app_local_data_dir() {
        return dir;
    }
    #[cfg(target_os = "android")]
    {
        std::path::PathBuf::from("/data/data/com.musync.desktop/files")
    }
    #[cfg(not(target_os = "android"))]
    {
        std::path::PathBuf::from(".musync_data")
    }
}

#[tauri::command]
fn get_default_music_directory(app: tauri::AppHandle) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    if std::path::Path::new("/mnt/datos/Música").is_dir() {
        return Ok("/mnt/datos/Música".into());
    }
    #[cfg(target_os = "android")]
    {
        let public_music = std::path::Path::new("/storage/emulated/0/Music");
        if public_music.is_dir() {
            return Ok("/storage/emulated/0/Music".into());
        }
        if std::path::Path::new("/storage/emulated/0").is_dir() {
            let _ = std::fs::create_dir_all(public_music);
            if public_music.is_dir() {
                return Ok("/storage/emulated/0/Music".into());
            }
            return Ok("/storage/emulated/0".into());
        }
    }
    app.path()
        .audio_dir()
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_initial_open_file(state: State<'_, CliState>) -> Option<String> {
    state.initial_file.lock().ok().and_then(|mut guard| guard.take())
}

#[tauri::command]
fn open_audio_file(app: tauri::AppHandle, state: State<'_, AppState>, file_path: String) -> Result<Track, String> {
    let p = std::path::Path::new(&file_path);
    if !p.is_file() || !crate::scanner::is_audio_file(p) {
        return Err("No es un archivo de audio válido".into());
    }
    let canonical = std::fs::canonicalize(p).map_err(|e| e.to_string())?;
    let path_str = canonical.to_string_lossy().into_owned();
    let db = state.db.clone();
    {
        let database = db.lock().map_err(|e| e.to_string())?;
        if let Ok(tracks) = database.get_all_tracks() {
            if let Some(existing) = tracks.into_iter().find(|t| t.path == path_str) {
                return Ok(existing);
            }
        }
    }
    let app_data_dir = resolve_app_data_dir(&app);
    crate::scanner::import_single_file(db, &app_data_dir, &canonical)
}

#[tauri::command]
fn set_as_default_audio_player() -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        let mimes = [
            "audio/mpeg",
            "audio/flac",
            "audio/x-flac",
            "audio/wav",
            "audio/x-wav",
            "audio/ogg",
            "audio/x-ogg",
            "audio/opus",
            "audio/x-opus",
            "audio/aac",
            "audio/x-aac",
            "audio/m4a",
            "audio/x-m4a",
            "audio/mp4",
            "audio/x-ms-wma",
            "audio/aiff",
            "audio/x-aiff",
        ];
        let mut cmd = std::process::Command::new("xdg-mime");
        cmd.arg("default").arg("Musync.desktop");
        for m in &mimes {
            cmd.arg(m);
        }
        let output = cmd.output().map_err(|e| format!("Error ejecutando xdg-mime: {e}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        Ok("Musync se ha configurado como reproductor de audio por defecto en el sistema".into())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("Esta opción está disponible en sistemas Linux".into())
    }
}

#[tauri::command]
async fn scan_music(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<scanner::ScanSummary, String> {
    let db = state.db.clone();
    let app_data_dir = resolve_app_data_dir(&app);
    let summary = tauri::async_runtime::spawn_blocking(move || {
        scanner::scan_directory(db, &path, app_data_dir)
    })
    .await
    .map_err(|e| e.to_string())??;
    tauri::Emitter::emit(&app, "library_updated", ()).map_err(|e| e.to_string())?;
    Ok(summary)
}

#[tauri::command]
async fn get_library(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let tracks = db
            .lock()
            .map_err(|e| e.to_string())?
            .get_all_tracks()
            .map_err(|e| e.to_string())?;
        Ok(library::available_tracks(tracks))
    })
    .await
    .map_err(|e| e.to_string())?
}

// Playlists Commands
#[tauri::command]
fn create_playlist(state: State<'_, AppState>, name: String) -> Result<i64, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.create_playlist(&name).map_err(|e| e.to_string())
}

#[tauri::command]
fn rename_playlist(state: State<'_, AppState>, id: i64, name: String) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.rename_playlist(id, &name).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_playlists(state: State<'_, AppState>) -> Result<Vec<Playlist>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.get_playlists().map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_playlist(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.delete_playlist(id).map_err(|e| e.to_string())
}

#[tauri::command]
fn add_to_playlist(
    state: State<'_, AppState>,
    playlist_id: i64,
    track_id: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.add_to_playlist(playlist_id, track_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_from_playlist(
    state: State<'_, AppState>,
    playlist_id: i64,
    track_id: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.remove_from_playlist(playlist_id, track_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_playlist_tracks(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<Vec<Track>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let tracks = db
            .lock()
            .map_err(|e| e.to_string())?
            .get_playlist_tracks(playlist_id)
            .map_err(|e| e.to_string())?;
        Ok(library::available_tracks(tracks))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_file = std::env::args().skip(1).find_map(|arg| {
        let p = std::path::Path::new(&arg);
        if p.is_file() && crate::scanner::is_audio_file(p) {
            return Some(arg);
        }
        if arg.starts_with("file://") {
            if let Ok(u) = url::Url::parse(&arg) {
                if let Ok(path) = u.to_file_path() {
                    return Some(path.to_string_lossy().into_owned());
                }
            }
        }
        None
    });

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(native_audio::init())
        .manage(downloads::DownloadState::default())
        .setup(move |app| {
            let app_handle = app.handle().clone();

            let app_data_dir = resolve_app_data_dir(&app_handle);
            let _ = std::fs::create_dir_all(&app_data_dir);
            let db_path = app_data_dir.join("musync.db");
            let db = match Database::new(db_path.clone()) {
                Ok(database) => database,
                Err(e) => {
                    eprintln!(
                        "[Musync DB] Error inicializando base de datos en {:?}: {}",
                        db_path, e
                    );
                    Database::new(std::path::PathBuf::from(":memory:"))
                        .expect("Failed fallback memory db")
                }
            };

            if let Err(error) = cover_cache::repair_registered_paths(&db, &app_data_dir) {
                eprintln!("[Musync covers] No se pudo actualizar la caché: {error}");
            }
            app.manage(AppState {
                db: Arc::new(Mutex::new(db)),
            });
            app.manage(CliState {
                initial_file: Mutex::new(initial_file),
            });

            // Audio and artwork are served only after library identity validation.
            // Keep the shared asset protocol scope empty, including in remote WebViews.

            // Iniciar servidor local HTTP Tokio para asistentes de IA y streaming de audio con soporte de rangos HTTP 206 y CORS
            api_server::start_api_server(app_handle);

            Ok(())
        });

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
                let _ = window.unminimize();
            }
            for arg in args.into_iter().skip(1) {
                let p = std::path::Path::new(&arg);
                if p.is_file() && crate::scanner::is_audio_file(p) {
                    let _ = app.emit("open-file", arg);
                    break;
                } else if arg.starts_with("file://") {
                    if let Ok(u) = url::Url::parse(&arg) {
                        if let Ok(path) = u.to_file_path() {
                            let _ = app.emit("open-file", path.to_string_lossy().into_owned());
                            break;
                        }
                    }
                }
            }
        }));
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            // Library commands
            scan_music,
            get_default_music_directory,
            get_initial_open_file,
            open_audio_file,
            set_as_default_audio_player,
            api_server::update_playback_status,
            get_library,
            // Lyrics
            lyrics::fetch_missing_lyrics,
            lyrics::fetch_track_lyrics,
            lyrics::preview_track_lyrics,
            // Device sync & deletion
            devices::get_connected_devices,
            devices::check_device_synced_tracks,
            devices::sync_tracks_to_device,
            devices::synchronize_device_metadata,
            metadata_sync::synchronize_local_metadata,
            metadata_sync::resolve_local_metadata_conflict,
            native_audio::metadata_storage_access,
            devices::delete_from_device,
            devices::delete_local_track,
            devices::delete_local_tracks,
            devices::auto_sync_device,
            devices::get_device_traceability,
            devices::get_sync_backlog,
            devices::clean_device_empty_directories,
            native_audio::native_audio_command,
            native_audio::native_audio_subscribe,
            native_audio::import_cookie_uri,
            downloads::get_download_capabilities,
            downloads::search_media,
            downloads::list_media_playlist,
            downloads::check_downloaded_media,
            downloads::start_download,
            downloads::start_download_batch,
            downloads::list_download_jobs,
            downloads::cancel_download,
            downloads::open_media_browser,
            downloads::get_media_browser_playlist,
            downloads::start_playlist_download,
            downloads::list_playlist_downloads,
            downloads::cancel_playlist_download,
            metadata::save_track_metadata,
            metadata::rename_track_file,
            metadata::prepare_cover_art,
            metadata::search_track_metadata,
            metadata::apply_metadata_candidate,
            // Metadata & Covers
            metadata::enrich_track_metadata,
            metadata::enrich_missing_covers,
            metadata::enrich_tracks_batch,
            // Playlists
            create_playlist,
            rename_playlist,
            get_playlists,
            delete_playlist,
            add_to_playlist,
            remove_from_playlist,
            get_playlist_tracks,
            // Directory browser
            directory::list_directory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
