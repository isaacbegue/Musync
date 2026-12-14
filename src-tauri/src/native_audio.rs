//! Android playback lives in Media3, independently of the WebView lifecycle.
use serde_json::Value;
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{ipc::Channel, plugin::TauriPlugin, AppHandle};

#[cfg(target_os = "android")]
struct NativeAudio(tauri::plugin::PluginHandle<tauri::Wry>);

pub fn init() -> TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("musync-audio")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _app.manage(NativeAudio(_api.register_android_plugin(
                "com.musync.desktop",
                "NativeAudioPlugin",
            )?));
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn metadata_storage_access(
    app: AppHandle,
    request: Option<bool>,
) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    return app
        .state::<NativeAudio>()
        .0
        .run_mobile_plugin(
            "metadataStorageAccess",
            serde_json::json!({"request":request.unwrap_or(false)}),
        )
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, request);
        Ok(serde_json::json!({"granted":true}))
    }
}

#[cfg(target_os = "android")]
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidDownloadContainer {
    pub python_path: String,
    pub ytdlp_path: String,
    pub ffmpeg_path: String,
    pub quick_js_path: Option<String>,
    pub ld_library_path: String,
    pub ssl_cert_file: String,
    pub python_home: String,
    pub tmp_dir: String,
    pub bin_dir: String,
}

#[cfg(target_os = "android")]
pub async fn init_download_container(app: AppHandle) -> Result<AndroidDownloadContainer, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<NativeAudio>()
            .0
            .run_mobile_plugin("initDownloadContainer", serde_json::json!({}))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "android")]
pub async fn scan_downloaded_media(app: AppHandle, path: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let _ = app
            .state::<NativeAudio>()
            .0
            .run_mobile_plugin::<Value>("scanDownloadedMedia", serde_json::json!({"path": path}));
    })
    .await;
}

#[tauri::command]
pub async fn import_cookie_uri(app: AppHandle, uri: String) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct ImportedCookie {
            path: String,
        }
        let imported: ImportedCookie = tauri::async_runtime::spawn_blocking(move || {
            app.state::<NativeAudio>()
                .0
                .run_mobile_plugin("importCookieUri", serde_json::json!({"uri": uri}))
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())??;
        Ok(imported.path)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(uri)
    }
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDeletion {
    pub deleted_paths: Vec<String>,
    pub cancelled: bool,
    pub error: Option<String>,
}

#[cfg(target_os = "android")]
pub async fn delete_media(app: AppHandle, paths: Vec<String>) -> Result<MediaDeletion, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<NativeAudio>()
            .0
            .run_mobile_plugin("deleteMedia", serde_json::json!({"paths":paths}))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn native_audio_command(app: AppHandle, payload: Value) -> Result<Value, String> {
    let action = payload
        .get("action")
        .and_then(Value::as_str)
        .ok_or("Falta acción de audio")?;
    if ![
        "queue", "play", "pause", "resume", "seek", "volume", "settings", "snapshot", "stop",
    ]
    .contains(&action)
    {
        return Err("Acción de audio no permitida".into());
    }
    #[cfg(target_os = "android")]
    return app
        .state::<NativeAudio>()
        .0
        .run_mobile_plugin("execute", payload)
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err("El motor nativo Media3 sólo está disponible en Android".into())
    }
}

#[tauri::command]
pub async fn native_audio_subscribe(
    app: AppHandle,
    on_event: Channel<Value>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Subscribe {
            on_event: Channel<Value>,
        }
        app.state::<NativeAudio>()
            .0
            .run_mobile_plugin::<Value>("subscribe", Subscribe { on_event })
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, on_event);
        Err("El motor nativo Media3 sólo está disponible en Android".into())
    }
}
