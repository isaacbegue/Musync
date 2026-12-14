//! Explicit multimedia search/download jobs. Remote browser pages never receive IPC permissions.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{Notify, OwnedSemaphorePermit, Semaphore},
};

const MOBILE_MESSAGE: &str = "La descarga con yt-dlp todavía no está integrada en Android/iOS. Puedes navegar, descargar en Musync para escritorio y sincronizar el audio con tu móvil.";
const MAX_ACTIVE: usize = 3;
const MAX_PENDING: usize = 300;
const MAX_PLAYLIST_ENTRIES: u32 = 100_000;
const QUEUE_FULL: &str =
    "La cola admite hasta 300 descargas pendientes. Espera a que terminen algunas o cancélalas.";
const MAX_COOKIE_BYTES: u64 = 4 * 1024 * 1024;
static NEXT_JOB: AtomicU64 = AtomicU64::new(1);

/// Credentials are opt-in for each IPC request, never part of a serialized job.
/// No free-form profile/keyring arguments are accepted.
#[derive(Clone, Deserialize)]
#[serde(tag = "source", rename_all = "lowercase", deny_unknown_fields)]
pub enum DownloadAuth {
    None {},
    Browser {
        browser: CookieBrowser,
    },
    File {
        #[serde(rename = "cookiesPath")]
        cookies_path: String,
    },
}

impl Default for DownloadAuth {
    fn default() -> Self {
        Self::None {}
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CookieBrowser {
    Brave,
    Chrome,
    Chromium,
    Edge,
    Firefox,
    Opera,
    Safari,
    Vivaldi,
    Whale,
}

impl CookieBrowser {
    fn argument(self) -> &'static str {
        match self {
            Self::Brave => "brave",
            Self::Chrome => "chrome",
            Self::Chromium => "chromium",
            Self::Edge => "edge",
            Self::Firefox => "firefox",
            Self::Opera => "opera",
            Self::Safari => "safari",
            Self::Vivaldi => "vivaldi",
            Self::Whale => "whale",
        }
    }
}

enum PreparedAuth {
    None,
    Browser(CookieBrowser),
    File { path: PathBuf, directory: PathBuf },
}

impl PreparedAuth {
    fn apply(&self, command: &mut Command) {
        match self {
            Self::None => {}
            Self::Browser(browser) => {
                command.args(["--cookies-from-browser", browser.argument()]);
            }
            Self::File { path, .. } => {
                command.arg("--cookies").arg(path);
            }
        }
    }
}

impl Drop for PreparedAuth {
    fn drop(&mut self) {
        if let Self::File { directory, .. } = self {
            let _ = std::fs::remove_dir_all(directory);
        }
    }
}

fn cookie_file_bytes(value: &str) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "android")]
    let normalized = if let Some(rest) = value.strip_prefix("/sdcard/") {
        format!("/storage/emulated/0/{rest}")
    } else if let Some(rest) = value.strip_prefix("/data/data/") {
        format!("/data/user/0/{rest}")
    } else {
        value.to_string()
    };
    #[cfg(not(target_os = "android"))]
    let normalized = value.to_string();
    let value = normalized.as_str();
    let path = Path::new(value);
    if !path.is_absolute() || value.chars().any(char::is_control) {
        return Err("Elige un archivo de cookies Netscape con ruta absoluta.".into());
    }
    let mut component_path = PathBuf::new();
    for component in path.components() {
        if matches!(
            component,
            std::path::Component::ParentDir | std::path::Component::CurDir
        ) {
            return Err("La ruta del archivo de cookies no es válida.".into());
        }
        component_path.push(component);
        let metadata = std::fs::symlink_metadata(&component_path)
            .map_err(|_| "No se puede acceder al archivo de cookies seleccionado.")?;
        if metadata.file_type().is_symlink() {
            return Err(
                "El archivo de cookies y sus carpetas no deben ser enlaces simbólicos.".into(),
            );
        }
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "No se puede abrir el archivo de cookies.")?;
    #[cfg(unix)]
    if canonical != path {
        return Err("La ruta del archivo de cookies cambió al abrirla.".into());
    }
    let file =
        std::fs::File::open(&canonical).map_err(|_| "No se puede leer el archivo de cookies.")?;
    let before = file
        .metadata()
        .map_err(|_| "No se puede leer el archivo de cookies.")?;
    if !before.is_file() || before.len() > MAX_COOKIE_BYTES {
        return Err("El archivo de cookies debe ser un archivo normal de hasta 4 MiB.".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_COOKIE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "No se puede leer el archivo de cookies.")?;
    let after =
        std::fs::metadata(&canonical).map_err(|_| "El archivo de cookies cambió al leerlo.")?;
    if bytes.len() as u64 > MAX_COOKIE_BYTES
        || before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || path.canonicalize().ok().as_ref() != Some(&canonical)
    {
        return Err("El archivo de cookies cambió al leerlo. Vuelve a seleccionarlo.".into());
    }
    validate_netscape_cookies(&bytes)?;
    Ok(bytes)
}

fn validate_netscape_cookies(bytes: &[u8]) -> Result<(), String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "Las cookies deben usar el formato Netscape en texto UTF-8.")?;
    let mut lines = text.lines();
    if !matches!(
        lines.next(),
        Some("# Netscape HTTP Cookie File" | "# HTTP Cookie File")
    ) {
        return Err("El archivo no tiene la cabecera de cookies Netscape. Exporta un archivo compatible con yt-dlp.".into());
    }
    let mut count = 0;
    for line in lines {
        let line = line.strip_prefix("#HttpOnly_").unwrap_or(line);
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let fields: Vec<_> = line.split('\t').collect();
        if fields.len() != 7
            || fields[0].is_empty()
            || !matches!(fields[1], "TRUE" | "FALSE")
            || !fields[2].starts_with('/')
            || !matches!(fields[3], "TRUE" | "FALSE")
            || fields[4].parse::<u64>().is_err()
            || fields[5].is_empty()
            || fields
                .iter()
                .any(|field| field.chars().any(char::is_control))
        {
            return Err("El archivo contiene una fila de cookies Netscape no válida.".into());
        }
        count += 1;
    }
    if count == 0 {
        return Err("El archivo de cookies está vacío. Exporta las cookies de tu sesión.".into());
    }
    Ok(())
}

fn private_temp_dir() -> PathBuf {
    #[cfg(target_os = "android")]
    {
        if let Some(dir) = std::env::var_os("TMPDIR").filter(|v| !v.is_empty()) {
            let p = PathBuf::from(dir);
            if p.is_dir() {
                return p;
            }
        }
        let fallback = PathBuf::from("/data/user/0/com.musync.desktop/cache");
        if fallback.is_dir() {
            return fallback;
        }
    }
    std::env::temp_dir()
}

fn prepare_auth(auth: &DownloadAuth) -> Result<PreparedAuth, String> {
    match auth {
        DownloadAuth::None {} => Ok(PreparedAuth::None),
        DownloadAuth::Browser { browser } => Ok(PreparedAuth::Browser(*browser)),
        DownloadAuth::File { cookies_path } => {
            let bytes = cookie_file_bytes(cookies_path)?;
            // yt-dlp reads AND writes --cookies. Give it a private disposable
            // snapshot, never the user-selected original. Browser extraction
            // deliberately never combines --cookies-from-browser and --cookies.
            let directory = private_temp_dir().join(format!(
                "musync-cookies-{}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos(),
                NEXT_JOB.fetch_add(1, Ordering::Relaxed)
            ));
            let mut builder = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder
                .create(&directory)
                .map_err(|_| "No se pudo preparar la sesión temporal.")?;
            let path = directory.join("cookies.txt");
            let prepared = PreparedAuth::File {
                path: path.clone(),
                directory,
            };
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options
                .open(&path)
                .map_err(|_| "No se pudo preparar la sesión temporal.")?;
            file.write_all(&bytes)
                .map_err(|_| "No se pudo preparar la sesión temporal.")?;
            Ok(prepared)
        }
    }
}

#[derive(Serialize)]
pub struct MediaPlaylistPage {
    title: String,
    url: String,
    items: Vec<MediaResult>,
    next_cursor: Option<u32>,
    total: Option<u64>,
    start: u32,
    page_size: u32,
    skipped: usize,
}

#[derive(Clone, Serialize)]
pub struct DownloadCapabilities {
    desktop: bool,
    yt_dlp_version: Option<String>,
    yt_dlp_path: Option<String>,
    ffmpeg_available: bool,
    message: String,
}

#[derive(Clone, Serialize, Debug)]
pub struct MediaResult {
    id: String,
    title: String,
    artist: String,
    url: String,
    thumbnail: Option<String>,
    duration: Option<f64>,
}

#[derive(Clone, Serialize, Debug)]
pub struct DownloadJob {
    id: String,
    title: String,
    url: String,
    destination: String,
    format: String,
    status: String,
    progress: Option<f64>,
    message: String,
    file_path: Option<String>,
    playlist_id: Option<String>,
}

struct RunningJob {
    view: DownloadJob,
    cancel: Arc<Cancellation>,
    playlist: Option<Arc<PlaylistRunState>>,
}

#[derive(Clone, Serialize, Debug)]
pub struct PlaylistDownload {
    id: String,
    title: String,
    url: String,
    status: String,
    discovered: u64,
    total: Option<u64>,
    completed: u64,
    failed: u64,
    cancelled: u64,
    skipped: u64,
    message: String,
}

struct PlaylistProgress {
    view: PlaylistDownload,
    pending: usize,
    enumeration_done: bool,
    enumeration_error: bool,
}

struct PlaylistRunState {
    progress: Mutex<PlaylistProgress>,
    cancel: Cancellation,
}

#[derive(Default)]
struct Cancellation {
    requested: AtomicBool,
    changed: Notify,
}

impl Cancellation {
    fn request(&self) {
        self.requested.store(true, Ordering::SeqCst);
        self.changed.notify_one();
    }

    fn check(&self) -> Result<(), String> {
        if self.requested.load(Ordering::SeqCst) {
            Err("cancelled".into())
        } else {
            Ok(())
        }
    }
}
#[derive(Clone)]
pub struct DownloadState {
    jobs: Arc<Mutex<HashMap<String, RunningJob>>>,
    workers: Arc<Semaphore>,
    playlists: Arc<Mutex<HashMap<String, Arc<PlaylistRunState>>>>,
}

impl Default for DownloadState {
    fn default() -> Self {
        Self {
            jobs: Arc::default(),
            workers: Arc::new(Semaphore::new(MAX_ACTIVE)),
            playlists: Arc::default(),
        }
    }
}

fn desktop_supported() -> Result<(), String> {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        Err(MOBILE_MESSAGE.into())
    } else {
        Ok(())
    }
}

fn platform_supported() -> Result<(), String> {
    if cfg!(target_os = "ios") {
        Err(MOBILE_MESSAGE.into())
    } else {
        Ok(())
    }
}

fn validate_url(input: &str) -> Result<url::Url, String> {
    let value = input.trim();
    if value.len() > 8192 || value.chars().any(char::is_control) {
        return Err("El enlace contiene caracteres no válidos.".into());
    }
    let url = url::Url::parse(value)
        .map_err(|_| "Introduce un enlace http o https válido.".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Sólo se admiten enlaces http/https sin credenciales.".into());
    }
    Ok(url)
}

fn validate_browser_url(input: &str, dev_url: Option<&url::Url>) -> Result<url::Url, String> {
    let url = validate_url(input)?;
    let local_host = match url.host() {
        Some(url::Host::Domain(host)) => host == "localhost" || host.ends_with(".localhost"),
        Some(url::Host::Ipv4(host)) => host.is_loopback() || host.is_unspecified(),
        Some(url::Host::Ipv6(host)) => {
            host.is_loopback()
                || host.is_unspecified()
                || host.to_ipv4_mapped().is_some_and(|ip| ip.is_loopback())
        }
        None => true,
    };
    if local_host || dev_url.is_some_and(|dev| dev.origin() == url.origin()) {
        return Err("Abre este enlace local en el navegador del sistema. El explorador multimedia admite sitios web externos.".into());
    }
    Ok(url)
}

fn destination_path(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value.trim());
    if !path.is_absolute() {
        return Err("Elige una carpeta de destino con ruta absoluta.".into());
    }
    #[cfg(target_os = "android")]
    if !path.exists()
        && (path == Path::new("/storage/emulated/0/Music")
            || path == Path::new("/storage/emulated/0/Download"))
    {
        let _ = std::fs::create_dir_all(path);
    }
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("No se puede acceder al destino: {e}"))?;
    if !canonical.is_dir() {
        return Err("El destino debe ser una carpeta existente.".into());
    }
    Ok(canonical)
}

#[derive(Clone, Debug)]
struct ContainerRuntime {
    python_path: PathBuf,
    ytdlp_path: PathBuf,
    ffmpeg_path: PathBuf,
    quickjs_path: Option<PathBuf>,
    ld_library_path: String,
    ssl_cert_file: String,
    python_home: String,
    tmp_dir: PathBuf,
    bin_dir: String,
}

#[derive(Clone, Debug)]
struct DownloadEngine {
    executable: PathBuf,
    supports_js_runtime: bool,
    container: Option<ContainerRuntime>,
}

fn apply_container_env(command: &mut Command, container: &ContainerRuntime) {
    let path_env = match std::env::var("PATH") {
        Ok(existing) if !existing.is_empty() => format!("{existing}:{}", container.bin_dir),
        _ => container.bin_dir.clone(),
    };
    command
        .env("LD_LIBRARY_PATH", &container.ld_library_path)
        .env("SSL_CERT_FILE", &container.ssl_cert_file)
        .env("PYTHONHOME", &container.python_home)
        .env("HOME", &container.python_home)
        .env("TMPDIR", &container.tmp_dir)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PATH", path_env);
}

fn downloader_path(app_data: Option<&Path>) -> PathBuf {
    if let Some(path) = std::env::var_os("MUSYNC_YTDLP_PATH").filter(|value| !value.is_empty()) {
        return PathBuf::from(path);
    }
    if let Some(root) = app_data {
        let executable = root.join(if cfg!(windows) {
            "tools/yt-dlp/Scripts/yt-dlp.exe"
        } else {
            "tools/yt-dlp/bin/yt-dlp"
        });
        if executable.is_file() {
            return executable;
        }
    }
    PathBuf::from("yt-dlp")
}

async fn download_engine(app_data: Option<&Path>) -> DownloadEngine {
    let executable = downloader_path(app_data);
    let mut command = Command::new(&executable);
    command
        .args(["--ignore-config", "--help"])
        .stdin(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
    }
    let supports_js_runtime = tokio::time::timeout(Duration::from_secs(5), command.output())
        .await
        .ok()
        .and_then(Result::ok)
        .is_some_and(|output| {
            output.status.success()
                && String::from_utf8_lossy(&output.stdout).contains("--js-runtimes")
        });
    DownloadEngine {
        executable,
        supports_js_runtime,
        container: None,
    }
}

#[cfg(target_os = "android")]
static ANDROID_ENGINE_CACHE: std::sync::OnceLock<DownloadEngine> = std::sync::OnceLock::new();

async fn resolve_download_engine(app: &tauri::AppHandle) -> Result<DownloadEngine, String> {
    #[cfg(target_os = "android")]
    {
        if let Some(cached) = ANDROID_ENGINE_CACHE.get() {
            return Ok(cached.clone());
        }
        let info = crate::native_audio::init_download_container(app.clone()).await?;
        let quickjs_path = info
            .quick_js_path
            .filter(|p| !p.trim().is_empty())
            .map(PathBuf::from);
        let container = ContainerRuntime {
            python_path: PathBuf::from(&info.python_path),
            ytdlp_path: PathBuf::from(&info.ytdlp_path),
            ffmpeg_path: PathBuf::from(&info.ffmpeg_path),
            quickjs_path: quickjs_path.clone(),
            ld_library_path: info.ld_library_path,
            ssl_cert_file: info.ssl_cert_file,
            python_home: info.python_home,
            tmp_dir: PathBuf::from(&info.tmp_dir),
            bin_dir: info.bin_dir,
        };
        let engine = DownloadEngine {
            executable: PathBuf::from(&info.ytdlp_path),
            supports_js_runtime: quickjs_path.is_some(),
            container: Some(container),
        };
        let _ = ANDROID_ENGINE_CACHE.set(engine.clone());
        Ok(engine)
    }
    #[cfg(not(target_os = "android"))]
    {
        let app_data = app.path().app_data_dir().ok();
        Ok(download_engine(app_data.as_deref()).await)
    }
}

fn downloader(engine: &DownloadEngine) -> Command {
    let mut command = if let Some(ref container) = engine.container {
        let mut cmd = Command::new(&container.python_path);
        cmd.arg(&container.ytdlp_path);
        apply_container_env(&mut cmd, container);
        cmd
    } else {
        Command::new(&engine.executable)
    };
    command
        .args([
            "--ignore-config",
            "--no-cache-dir",
            "--no-warnings",
            "--socket-timeout",
            "15",
            "--retries",
            "1",
        ])
        .stdin(Stdio::null())
        .kill_on_drop(true);
    // Current YouTube extractors need a JS engine. Enable an existing Node on
    // desktop or bundled QuickJS inside the Android container.
    if let Some(ref container) = engine.container {
        command.arg("--ffmpeg-location").arg(&container.ffmpeg_path);
        if let Some(ref qjs) = container.quickjs_path {
            if qjs.is_file() {
                command.args(["--js-runtimes", &format!("quickjs:{}", qjs.display())]);
            }
        }
    } else if engine.supports_js_runtime {
        command.args(["--js-runtimes", "node"]);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.as_std_mut().process_group(0);
    }
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
    }
    command
}

async fn executable_version(name: impl AsRef<std::ffi::OsStr>, argument: &str) -> Option<String> {
    let mut command = Command::new(name);
    command
        .arg(argument)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
    }
    let output = tokio::time::timeout(Duration::from_secs(5), command.output())
        .await
        .ok()?
        .ok()?;
    output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_string()
    })
}

async fn engine_yt_dlp_version(engine: &DownloadEngine) -> Option<String> {
    if let Some(ref container) = engine.container {
        let mut command = Command::new(&container.python_path);
        command
            .arg(&container.ytdlp_path)
            .arg("--version")
            .stdin(Stdio::null())
            .kill_on_drop(true);
        apply_container_env(&mut command, container);
        let output = tokio::time::timeout(Duration::from_secs(10), command.output())
            .await
            .ok()?
            .ok()?;
        return output.status.success().then(|| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .next()
                .unwrap_or("")
                .trim()
                .to_string()
        });
    }
    executable_version(&engine.executable, "--version").await
}

async fn engine_ffmpeg_available(engine: &DownloadEngine) -> bool {
    if let Some(ref container) = engine.container {
        let mut command = Command::new(&container.ffmpeg_path);
        command
            .arg("-version")
            .stdin(Stdio::null())
            .kill_on_drop(true);
        apply_container_env(&mut command, container);
        let output = tokio::time::timeout(Duration::from_secs(10), command.output()).await;
        return matches!(output, Ok(Ok(out)) if out.status.success());
    }
    executable_version("ffmpeg", "-version").await.is_some()
}

#[tauri::command]
pub async fn get_download_capabilities(app: tauri::AppHandle) -> DownloadCapabilities {
    if platform_supported().is_err() {
        return DownloadCapabilities {
            desktop: false,
            yt_dlp_version: None,
            yt_dlp_path: None,
            ffmpeg_available: false,
            message: MOBILE_MESSAGE.into(),
        };
    }
    let is_desktop = desktop_supported().is_ok();
    let engine = match resolve_download_engine(&app).await {
        Ok(engine) => engine,
        Err(err) => {
            return DownloadCapabilities {
                desktop: is_desktop,
                yt_dlp_version: None,
                yt_dlp_path: None,
                ffmpeg_available: false,
                message: err,
            };
        }
    };
    let (yt_dlp_version, ffmpeg_available) = tokio::join!(
        engine_yt_dlp_version(&engine),
        engine_ffmpeg_available(&engine)
    );
    let message = if yt_dlp_version.is_none() {
        if is_desktop {
            "Instala yt-dlp y FFmpeg y asegúrate de que estén disponibles en PATH. Reinicia Musync después de instalarlos."
        } else {
            "No se pudo iniciar el contenedor de descargas en Android. Reinicia Musync e inténtalo de nuevo."
        }
    } else if !ffmpeg_available {
        "FFmpeg no está disponible. Puedes guardar el audio original; la conversión a MP3 y el vídeo requieren FFmpeg."
    } else {
        "Busca una canción o inspecciona un enlace y elige qué guardar."
    }
    .into();
    DownloadCapabilities {
        desktop: is_desktop,
        yt_dlp_path: yt_dlp_version
            .as_ref()
            .map(|_| engine.executable.to_string_lossy().into_owned()),
        yt_dlp_version,
        ffmpeg_available,
        message,
    }
}

fn media_results(json: &Value) -> Vec<MediaResult> {
    let entries = json
        .get("entries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_else(|| vec![json.clone()]);
    entries
        .into_iter()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.to_string();
            // HTML5 playlists can give every item the containing page's URL.
            // Download the individual media URL in that case, otherwise retain
            // the canonical item page so extractors can refresh expiring URLs.
            let shares_container = json.get("entries").is_some()
                && entry.get("webpage_url").and_then(Value::as_str).is_some()
                && entry.get("webpage_url") == json.get("webpage_url");
            let keys = if shares_container {
                ["url", "webpage_url", "original_url"]
            } else {
                ["webpage_url", "original_url", "url"]
            };
            let url = keys
                .iter()
                .filter_map(|key| entry.get(*key).and_then(Value::as_str))
                .find_map(|value| validate_url(value).ok().map(|u| u.to_string()))
                .or_else(|| {
                    let youtube = entry
                        .get("ie_key")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .eq_ignore_ascii_case("youtube")
                        || entry
                            .get("extractor_key")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .eq_ignore_ascii_case("youtube");
                    (youtube
                        && id.len() == 11
                        && id
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
                    .then(|| format!("https://www.youtube.com/watch?v={id}"))
                })?;
            let thumbnail = entry
                .get("thumbnail")
                .and_then(Value::as_str)
                .or_else(|| {
                    entry
                        .get("thumbnails")?
                        .as_array()?
                        .last()?
                        .get("url")?
                        .as_str()
                })
                .and_then(|value| validate_url(value).ok())
                .map(|u| u.to_string());
            Some(MediaResult {
                id,
                url,
                thumbnail,
                title: entry
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Sin título")
                    .chars()
                    .take(500)
                    .collect(),
                artist: entry
                    .get("artist")
                    .or_else(|| entry.get("uploader"))
                    .or_else(|| entry.get("channel"))
                    .and_then(Value::as_str)
                    .unwrap_or("Autor desconocido")
                    .chars()
                    .take(200)
                    .collect(),
                duration: entry
                    .get("duration")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v >= 0.0),
            })
        })
        .collect()
}

fn listing_command(
    engine: &DownloadEngine,
    target: &str,
    start: u32,
    page_size: u32,
    playlist: bool,
    auth: &PreparedAuth,
) -> Command {
    let mut command = downloader(engine);
    auth.apply(&mut command);
    command
        .args(["--flat-playlist", "--skip-download", "--dump-single-json"])
        .arg(if playlist {
            "--yes-playlist"
        } else {
            "--no-playlist"
        })
        .args([
            "--playlist-start",
            &start.to_string(),
            "--playlist-end",
            &(start + page_size - 1).to_string(),
        ])
        .args(["--", target])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

async fn listing_output(command: Command) -> Result<Value, String> {
    listing_output_cancellable(command, None).await
}

async fn listing_output_cancellable(
    mut command: Command,
    cancel: Option<&Cancellation>,
) -> Result<Value, String> {
    if let Some(cancel) = cancel {
        cancel.check()?;
    }
    let mut child = command
        .spawn()
        .map_err(|_| "No se pudo ejecutar yt-dlp. Comprueba su instalación.")?;
    let group = child.id();
    let stdout = child
        .stdout
        .take()
        .ok_or("No se pudo leer el catálogo.")?
        .take(8 * 1024 * 1024 + 1);
    let stderr = child
        .stderr
        .take()
        .ok_or("No se pudo leer el resultado.")?
        .take(64 * 1024 + 1);
    let operation = tokio::time::timeout(Duration::from_secs(60), async {
        let (output, errors) = tokio::try_join!(
            bounded_listing_pipe(stdout, 8 * 1024 * 1024),
            bounded_listing_pipe(stderr, 64 * 1024)
        )?;
        if !child
            .wait()
            .await
            .map_err(|_| "No se pudo completar la consulta.")?
            .success()
        {
            return Err(download_error(&String::from_utf8_lossy(&errors)));
        }
        serde_json::from_slice(&output)
            .map_err(|_| "yt-dlp devolvió una respuesta no válida.".into())
    });
    let result = tokio::select! {
        biased;
        _ = async {
            if let Some(cancel) = cancel {
                if cancel.check().is_ok() { cancel.changed.notified().await; }
            } else { std::future::pending::<()>().await; }
        } => Err("cancelled".into()),
        result = operation => result.unwrap_or_else(|_| {
            Err("La consulta tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.".into())
        }),
    };
    if result.is_err() {
        kill_download(&mut child, group).await;
    }
    result
}

async fn bounded_listing_pipe(
    mut pipe: impl tokio::io::AsyncRead + Unpin,
    maximum: usize,
) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    pipe.read_to_end(&mut bytes)
        .await
        .map_err(|_| "No se pudo leer el catálogo.")?;
    if bytes.len() > maximum {
        return Err(
            "La respuesta del sitio es demasiado grande. Reduce el tamaño de página.".into(),
        );
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn search_media(
    app: tauri::AppHandle,
    query: String,
    auth: Option<DownloadAuth>,
) -> Result<Vec<MediaResult>, String> {
    platform_supported()?;
    let query = query.trim();
    if query.is_empty() || query.len() > 500 {
        return Err("Escribe una búsqueda de hasta 500 caracteres.".into());
    }
    let target = if query.contains("://") {
        validate_url(query)?.to_string()
    } else {
        format!("ytsearch12:{query}")
    };
    let engine = resolve_download_engine(&app).await?;
    let auth = prepare_auth(&auth.unwrap_or_default())?;
    let data = listing_output(listing_command(&engine, &target, 1, 12, false, &auth)).await?;
    Ok(media_results(&data).into_iter().take(12).collect())
}

fn playlist_bounds(cursor: Option<u32>, page_size: Option<u32>) -> Result<(u32, u32), String> {
    let start = cursor.unwrap_or(1);
    let size = page_size.unwrap_or(150);
    if start == 0 || start > 1_000_000 || size == 0 || size > 150 {
        return Err(
            "La página debe contener entre 1 y 150 elementos y comenzar en una posición válida."
                .into(),
        );
    }
    Ok((start, size))
}

fn playlist_page(data: &Value, url: String, start: u32, size: u32) -> MediaPlaylistPage {
    let extracted_count = data
        .get("entries")
        .and_then(Value::as_array)
        .map_or(1, Vec::len);
    let raw_count = extracted_count.min(size as usize);
    // n_entries can describe only the extracted page, not the whole playlist.
    let total = data.get("playlist_count").and_then(Value::as_u64);
    let mut page = data.clone();
    if let Some(entries) = page.get_mut("entries").and_then(Value::as_array_mut) {
        entries.truncate(size as usize);
    }
    let items = media_results(&page);
    let next = start + size;
    MediaPlaylistPage {
        title: data
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Lista multimedia")
            .chars()
            .take(500)
            .collect(),
        url,
        skipped: raw_count.saturating_sub(items.len()),
        items,
        next_cursor: (extracted_count > size as usize
            && next <= 1_000_000
            && total.is_none_or(|total| u64::from(next) <= total))
        .then_some(next),
        total,
        start,
        page_size: size,
    }
}

#[tauri::command]
pub async fn list_media_playlist(
    app: tauri::AppHandle,
    url: String,
    cursor: Option<u32>,
    page_size: Option<u32>,
    auth: Option<DownloadAuth>,
) -> Result<MediaPlaylistPage, String> {
    platform_supported()?;
    let url = validate_url(&url)?.to_string();
    let (start, size) = playlist_bounds(cursor, page_size)?;
    let engine = resolve_download_engine(&app).await?;
    let auth = prepare_auth(&auth.unwrap_or_default())?;
    // One extra flat entry proves another page exists without downloading it.
    // playlist_page returns at most size entries; that extra slot starts the next page.
    let data = listing_output(listing_command(&engine, &url, start, size + 1, true, &auth)).await?;
    Ok(playlist_page(&data, url, start, size))
}

fn download_error(text: &str) -> String {
    // Extractors may echo URLs, headers, cookies, and local profile paths.
    // Classify the error without forwarding any untrusted stderr to UI/history.
    let lower = text.to_ascii_lowercase();
    if lower.contains("cookie")
        && [
            "decrypt",
            "database",
            "permission",
            "keyring",
            "could not",
            "failed",
        ]
        .iter()
        .any(|word| lower.contains(word))
    {
        "No se pudo leer la sesión del navegador o archivo elegido. Cierra el navegador si bloquea su base de datos, o vuelve a exportar un archivo Netscape.".into()
    } else if [
        "sign in",
        "login",
        "log in",
        "private",
        "authentication",
        "http error 401",
        "http error 403",
    ]
    .iter()
    .any(|word| lower.contains(word))
    {
        "El sitio exige una sesión válida o no permite acceder a este contenido. Inicia sesión en tu navegador externo y selecciona explícitamente esa fuente de cookies; si ya lo hiciste, la sesión puede haber caducado o no tener acceso.".into()
    } else if lower.contains("unsupported url") {
        "yt-dlp no reconoce este enlace. Comprueba que sea una página multimedia compatible.".into()
    } else if lower.contains("ffmpeg") {
        "No se pudo convertir el archivo. Comprueba la instalación de FFmpeg y el formato elegido."
            .into()
    } else {
        "yt-dlp no pudo completar la operación. Comprueba el enlace, tu conexión y si hay una actualización de yt-dlp.".into()
    }
}

fn parse_progress(line: &str) -> Option<f64> {
    let value = line
        .strip_prefix("musync:progress:")?
        .trim()
        .trim_end_matches('%')
        .trim()
        .parse::<f64>()
        .ok()?;
    value.is_finite().then(|| value.clamp(0.0, 100.0))
}

fn update_job(
    jobs: &Arc<Mutex<HashMap<String, RunningJob>>>,
    id: &str,
    app: &tauri::AppHandle,
    update: impl FnOnce(&mut DownloadJob),
) {
    if let Ok(mut jobs) = jobs.lock() {
        if let Some(job) = jobs.get_mut(id) {
            let was_pending = is_pending(&job.view.status);
            update(&mut job.view);
            if was_pending && !is_pending(&job.view.status) {
                if let Some(playlist) = &job.playlist {
                    update_playlist(playlist, app, |progress| {
                        record_playlist_completion(progress, &job.view.status);
                    });
                }
            }
            let _ = app.emit_to("main", "download-progress", job.view.clone());
        }
    }
}

#[tauri::command]
pub fn list_download_jobs(state: State<'_, DownloadState>) -> Result<Vec<DownloadJob>, String> {
    let jobs = state.jobs.lock().map_err(|e| e.to_string())?;
    let mut views: Vec<_> = jobs.values().map(|job| job.view.clone()).collect();
    views.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(views)
}

#[tauri::command]
pub fn cancel_download(state: State<'_, DownloadState>, job_id: String) -> Result<(), String> {
    let jobs = state.jobs.lock().map_err(|e| e.to_string())?;
    let job = jobs.get(&job_id).ok_or("No se encontró esta descarga.")?;
    if matches!(
        job.view.status.as_str(),
        "queued" | "downloading" | "preparing"
    ) {
        job.cancel.request();
    } else if job.view.status == "finalizing" {
        return Err(
            "El archivo ya se está guardando y no se puede cancelar esta última operación.".into(),
        );
    }
    Ok(())
}

async fn kill_download(child: &mut tokio::process::Child, process_group: Option<u32>) {
    if let Some(pid) = child.id().or(process_group) {
        // Each Unix download has its own process group; also stop FFmpeg children.
        #[cfg(unix)]
        {
            let _ = Command::new("kill")
                .args(["-KILL", "--", &format!("-{pid}")])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
        }
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(0x08000000)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
        }
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

/// Source metadata is only a fallback: embedded audio tags take precedence.
#[derive(Default)]
struct DownloadMetadata {
    artist: Option<String>,
    album_artist: Option<String>,
    album: Option<String>,
}

fn folder_component(value: Option<&str>, fallback: &str) -> String {
    let clean: String = value
        .unwrap_or("")
        .chars()
        .take(100)
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut clean = clean;
    while clean.len() > 180 {
        clean.pop();
    }
    let clean = clean.trim().trim_matches('.').trim();
    if clean.is_empty() {
        return fallback.into();
    }
    // Windows device names are reserved even with an extension.
    let base = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    if [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ]
    .contains(&base.as_str())
    {
        format!("_{clean}")
    } else {
        clean.into()
    }
}

fn organized_directory(
    root: &Path,
    file: &Path,
    mut metadata: DownloadMetadata,
) -> Result<PathBuf, String> {
    use lofty::{
        file::TaggedFileExt,
        probe::Probe,
        tag::{Accessor, ItemKey},
    };
    if let Ok(tagged) = Probe::open(file).and_then(|probe| probe.read()) {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            metadata.artist = tag
                .artist()
                .map(|v| v.into_owned())
                .filter(|v| !v.trim().is_empty())
                .or(metadata.artist);
            metadata.album_artist = tag
                .get_string(&ItemKey::AlbumArtist)
                .map(str::to_owned)
                .filter(|v| !v.trim().is_empty())
                .or(metadata.album_artist);
            metadata.album = tag
                .album()
                .map(|v| v.into_owned())
                .filter(|v| !v.trim().is_empty())
                .or(metadata.album);
        }
    }
    let artist = folder_component(
        metadata
            .album_artist
            .as_deref()
            .or(metadata.artist.as_deref()),
        "Artista desconocido",
    );
    let album = folder_component(metadata.album.as_deref(), "Sin álbum");
    let mut directory = root.to_path_buf();
    for component in [artist, album] {
        directory.push(component);
        match std::fs::create_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(format!("No se pudo crear la carpeta de música: {error}")),
        }
        let info = std::fs::symlink_metadata(&directory).map_err(|e| e.to_string())?;
        if info.file_type().is_symlink() || !info.is_dir() {
            return Err(
                "La carpeta de música organizada no puede ser un enlace ni un archivo.".into(),
            );
        }
    }
    Ok(directory)
}

/// Publish using create_new: existing library files are never overwritten.
async fn publish_file(source: &Path, destination: &Path) -> Result<PathBuf, String> {
    let name = source.file_name().ok_or("Nombre de archivo inválido.")?;
    let target = destination.join(name);
    // Staging is inside the destination filesystem. A hard link publishes the
    // complete file instantly, with no overwrite and no second copy of a video.
    match tokio::fs::hard_link(source, &target).await {
        Ok(()) => return Ok(target),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err("Ya existe un archivo con ese nombre. No se ha reemplazado.".into());
        }
        // FAT/exFAT and some network mounts do not support links. Preserve the
        // no-overwrite guarantee with an exclusive copy on those filesystems.
        Err(_) => {}
    }
    let mut input = tokio::fs::File::open(source)
        .await
        .map_err(|e| e.to_string())?;
    let mut output = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .await
        .map_err(|e| format!("No se guardó el archivo (puede que ya exista): {e}"))?;
    let result = async {
        tokio::io::copy(&mut input, &mut output).await?;
        output.flush().await?;
        Ok::<_, std::io::Error>(())
    }
    .await;
    if let Err(error) = result {
        drop(output);
        let _ = tokio::fs::remove_file(&target).await;
        return Err(error.to_string());
    }
    Ok(target)
}

#[cfg(test)]
fn download_command(format: &str, staging: &Path, url: &str, engine: &DownloadEngine) -> Command {
    download_command_with_auth(format, staging, url, engine, &PreparedAuth::None)
}

fn download_command_with_auth(
    format: &str,
    staging: &Path,
    url: &str,
    engine: &DownloadEngine,
    auth: &PreparedAuth,
) -> Command {
    let mut command = downloader(engine);
    auth.apply(&mut command);
    command
        .args([
            "--no-playlist",
            "--no-overwrites",
            "--newline",
            "--progress",
            "--windows-filenames",
            "--trim-filenames",
            "180",
            "--progress-template",
            "download:musync:progress:%(progress._percent_str)s",
            "--print",
            "before_dl:musync:title:%(track,title)s",
            "--print",
            "after_move:musync:file:%(filepath)s",
            "--no-simulate",
            "-P",
        ])
        .arg(staging)
        .args(["-o", "%(track,title).140B [%(id)s].%(ext)s"]);
    for field in ["artist", "album_artist", "album"] {
        command.args(["--print", &format!("before_dl:musync:{field}:%({field})j")]);
    }
    match format {
        "mp3" => {
            command.args([
                "-f",
                "bestaudio/best",
                "-x",
                "--audio-format",
                "mp3",
                "--audio-quality",
                "0",
                "--embed-metadata",
                "--embed-thumbnail",
            ]);
        }
        "video" => {
            command.args(["-f", "bv*+ba/b", "--merge-output-format", "mp4"]);
        }
        _ => {
            command.args(["-f", "bestaudio/best[vcodec=none]"]);
        }
    }
    command
        .args(["--", url])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// Read both pipes and own the child until it has exited (or been killed).
/// Keeping this independent of the webview also permits real local-media tests.
async fn receive_download(
    mut command: Command,
    cancel: &Cancellation,
    mut on_line: impl FnMut(&str),
) -> Result<PathBuf, String> {
    cancel.check()?;
    let mut child = command
        .spawn()
        .map_err(|e| format!("No se pudo iniciar yt-dlp: {e}"))?;
    let process_group = child.id();
    let stdout = child.stdout.take().ok_or("No se pudo leer el progreso.")?;
    let stderr = child.stderr.take().ok_or("No se pudo leer el resultado.")?;
    let mut errors = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut tail = std::collections::VecDeque::new();
        while let Ok(Some(line)) = lines.next_line().await {
            tail.push_back(line.chars().take(1000).collect::<String>());
            if tail.len() > 8 {
                tail.pop_front();
            }
        }
        tail.into_iter().collect::<Vec<_>>().join("\n")
    });
    let mut lines = BufReader::new(stdout).lines();
    let mut completed_file: Option<PathBuf> = None;
    let limit = tokio::time::sleep(Duration::from_secs(7200));
    tokio::pin!(limit);
    let result = async {
        loop {
            tokio::select! {
                biased;
                _ = cancel.changed.notified() => { return Err("cancelled".into()); }
                _ = &mut limit => { return Err("La descarga superó el límite de dos horas.".into()); }
                line = lines.next_line() => match line {
                    Ok(Some(line)) => {
                        on_line(&line);
                        if let Some(path) = line.strip_prefix("musync:file:") {
                            completed_file = Some(PathBuf::from(path.trim()));
                        }
                    }
                    Ok(None) => break,
                    Err(e) => return Err(e.to_string()),
                }
            }
        }
        let status = tokio::select! {
            biased;
            _ = cancel.changed.notified() => return Err("cancelled".into()),
            _ = &mut limit => return Err("La descarga superó el límite de dos horas.".into()),
            status = child.wait() => status.map_err(|e| e.to_string())?,
        };
        // A child process can retain stderr after yt-dlp closes stdout. Keep
        // cancellation and the timeout active until that pipe is closed too.
        let error_text = tokio::select! {
            biased;
            _ = cancel.changed.notified() => return Err("cancelled".into()),
            _ = &mut limit => return Err("La descarga superó el límite de dos horas.".into()),
            text = &mut errors => text.unwrap_or_default(),
        };
        cancel.check()?;
        if !status.success() { return Err(download_error(&error_text)); }
        completed_file.ok_or_else(|| "yt-dlp terminó sin devolver un archivo descargado.".into())
    }.await;
    if result.is_err() {
        kill_download(&mut child, process_group).await;
        errors.abort();
    }
    result
}

fn begin_finalizing(job: &mut RunningJob) -> Result<(), String> {
    job.cancel.check()?;
    job.view.status = "finalizing".into();
    job.view.message = "Guardando archivo…".into();
    Ok(())
}

async fn execute_job(
    app: tauri::AppHandle,
    jobs: Arc<Mutex<HashMap<String, RunningJob>>>,
    job: DownloadJob,
    cancel: Arc<Cancellation>,
    destination: PathBuf,
    engine: DownloadEngine,
    auth: PreparedAuth,
) {
    let id = &job.id;
    let staging_base = engine
        .container
        .as_ref()
        .map(|c| c.tmp_dir.as_path())
        .unwrap_or(destination.as_path());
    let staging = staging_base.join(format!(".musync-download-{}", id));
    // Only remove a staging directory that this job actually created.
    if let Err(error) = tokio::fs::create_dir(&staging).await {
        update_job(&jobs, id, &app, |view| {
            view.status = "failed".into();
            view.message = format!("No se puede crear la carpeta temporal: {error}");
        });
        return;
    }
    let run = async {
        update_job(&jobs, id, &app, |view| {
            view.status = "downloading".into();
            view.message = "Descargando…".into();
        });
        let mut metadata = DownloadMetadata::default();
        let file = receive_download(
            download_command_with_auth(&job.format, &staging, &job.url, &engine, &auth),
            &cancel,
            |line| {
                for (field, target) in [
                    ("artist", &mut metadata.artist),
                    ("album_artist", &mut metadata.album_artist),
                    ("album", &mut metadata.album),
                ] {
                    if let Some(value) = line.strip_prefix(&format!("musync:{field}:")) {
                        *target = serde_json::from_str::<String>(value)
                            .ok()
                            .filter(|v| !v.trim().is_empty() && v != "NA");
                    }
                }
                if let Some(progress) = parse_progress(line) {
                    update_job(&jobs, id, &app, |view| {
                        view.progress = Some(progress);
                        view.message = if progress >= 100.0 {
                            "Preparando archivo…"
                        } else {
                            "Descargando…"
                        }
                        .into();
                    });
                }
                if let Some(title) = line.strip_prefix("musync:title:") {
                    update_job(&jobs, id, &app, |view| {
                        view.title = title.chars().take(500).collect()
                    });
                }
            },
        )
        .await?
        .canonicalize()
        .map_err(|e| e.to_string())?;
        let staging_root = staging.canonicalize().map_err(|e| e.to_string())?;
        if !file.starts_with(&staging_root) || !file.is_file() {
            return Err("El archivo descargado no está dentro de la carpeta temporal.".into());
        }
        // The same lock guards cancellation acceptance and this transition.
        // An accepted cancellation can never silently turn into a saved file.
        {
            let mut jobs = jobs.lock().map_err(|e| e.to_string())?;
            let running = jobs.get_mut(id).ok_or("No se encontró esta descarga.")?;
            begin_finalizing(running)?;
            let _ = app.emit_to("main", "download-progress", running.view.clone());
        }
        let folder = if job.format == "video" {
            destination.clone()
        } else {
            let root = destination.clone();
            let source = file.clone();
            tokio::task::spawn_blocking(move || organized_directory(&root, &source, metadata))
                .await
                .map_err(|e| e.to_string())??
        };
        publish_file(&file, &folder).await
    }
    .await;
    let cleanup = tokio::fs::remove_dir_all(&staging).await;
    update_job(&jobs, id, &app, |view| {
        match run {
            Ok(ref path) => {
                view.status = "completed".into();
                view.progress = Some(100.0);
                view.file_path = Some(path.to_string_lossy().into_owned());
                if job.format != "video" {
                    if let Some(state) = app.try_state::<crate::AppState>() {
                        let app_data = crate::resolve_app_data_dir(&app);
                        let db = state.db.clone();
                        let target = path.clone();
                        let app_clone = app.clone();
                        tauri::async_runtime::spawn(async move {
                            #[cfg(target_os = "android")]
                            let scan_path = target.to_string_lossy().into_owned();
                            let _ = tokio::task::spawn_blocking(move || {
                                crate::scanner::import_single_file(db, &app_data, &target)
                            }).await;
                            #[cfg(target_os = "android")]
                            crate::native_audio::scan_downloaded_media(app_clone.clone(), scan_path).await;
                            let _ = app_clone.emit("library_updated", ());
                        });
                    }
                    view.message = "Guardado e importado a la biblioteca.".into();
                } else {
                    #[cfg(target_os = "android")]
                    {
                        let app_clone = app.clone();
                        let scan_path = path.to_string_lossy().into_owned();
                        tauri::async_runtime::spawn(async move {
                            crate::native_audio::scan_downloaded_media(app_clone, scan_path).await;
                        });
                    }
                    view.message = "Vídeo guardado.".into();
                }
            }
            Err(message) if message == "cancelled" => {
                view.status = "cancelled".into();
                view.message = "Descarga cancelada.".into();
            }
            Err(message) => {
                view.status = "failed".into();
                view.message = message;
            }
        }
        if let Err(error) = cleanup {
            view.message.push_str(&format!(
                " No se pudo limpiar {}: {error}",
                staging.display()
            ));
        }
    });
}

fn is_pending(status: &str) -> bool {
    matches!(
        status,
        "queued" | "preparing" | "downloading" | "finalizing"
    )
}

/// Insert the whole batch atomically. Never prune queued/active jobs.
fn enqueue_jobs(
    state: &DownloadState,
    urls: Vec<String>,
    destination: &Path,
    format: &str,
) -> Result<Vec<(DownloadJob, Arc<Cancellation>)>, String> {
    enqueue_jobs_for_playlist(state, urls, destination, format, None)
}

fn enqueue_jobs_for_playlist(
    state: &DownloadState,
    urls: Vec<String>,
    destination: &Path,
    format: &str,
    playlist: Option<Arc<PlaylistRunState>>,
) -> Result<Vec<(DownloadJob, Arc<Cancellation>)>, String> {
    if urls.is_empty() || urls.len() > MAX_PENDING {
        return Err("Selecciona entre 1 y 300 elementos por lote.".into());
    }
    let mut jobs = state
        .jobs
        .lock()
        .map_err(|_| "No se pudo abrir la cola de descargas.")?;
    if jobs
        .values()
        .filter(|job| is_pending(&job.view.status))
        .count()
        + urls.len()
        > MAX_PENDING
    {
        return Err(QUEUE_FULL.into());
    }
    // Cancellation and insertion use this same jobs lock. Once accepted, a
    // playlist cancellation cannot race with the producer and add new jobs.
    let playlist_id = if let Some(playlist) = &playlist {
        playlist.cancel.check()?;
        let mut progress = playlist
            .progress
            .lock()
            .map_err(|_| "No se pudo leer la lista.")?;
        progress.pending += urls.len();
        Some(progress.view.id.clone())
    } else {
        None
    };
    let mut finished: Vec<_> = jobs
        .iter()
        .filter(|(_, job)| !is_pending(&job.view.status))
        .map(|(id, _)| id.clone())
        .collect();
    finished.sort();
    let remove = finished.len().saturating_sub(40);
    for id in finished.into_iter().take(remove) {
        jobs.remove(&id);
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut tickets = Vec::with_capacity(urls.len());
    for url in urls {
        let id = format!(
            "{timestamp:020}-{:08}",
            NEXT_JOB.fetch_add(1, Ordering::Relaxed)
        );
        let job = DownloadJob {
            id: id.clone(),
            title: "Descarga en espera".into(),
            url,
            destination: destination.to_string_lossy().into_owned(),
            format: format.into(),
            status: "queued".into(),
            progress: None,
            message: "En espera de un turno…".into(),
            file_path: None,
            playlist_id: playlist_id.clone(),
        };
        let cancel = Arc::new(Cancellation::default());
        jobs.insert(
            id,
            RunningJob {
                view: job.clone(),
                cancel: cancel.clone(),
                playlist: playlist.clone(),
            },
        );
        tickets.push((job, cancel));
    }
    Ok(tickets)
}

async fn wait_for_worker(
    workers: Arc<Semaphore>,
    cancel: &Cancellation,
) -> Result<OwnedSemaphorePermit, String> {
    cancel.check()?;
    let permit = tokio::select! {
        biased;
        _ = cancel.changed.notified() => return Err("cancelled".into()),
        permit = workers.acquire_owned() => permit.map_err(|_| "La cola de descargas está cerrada.")?,
    };
    cancel.check()?;
    Ok(permit)
}

async fn enqueue_downloads(
    app: tauri::AppHandle,
    state: &DownloadState,
    urls: Vec<String>,
    destination: String,
    format: String,
    auth: Option<DownloadAuth>,
) -> Result<Vec<DownloadJob>, String> {
    platform_supported()?;
    if urls.is_empty() || urls.len() > MAX_PENDING {
        return Err("Selecciona entre 1 y 300 elementos por lote.".into());
    }
    let urls = urls
        .into_iter()
        .map(|url| validate_url(&url).map(|url| url.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    let destination = destination_path(&destination)?;
    if !matches!(format.as_str(), "original" | "mp3" | "video") {
        return Err("Formato de descarga no válido.".into());
    }
    let engine = resolve_download_engine(&app).await?;
    if format != "original" && !engine_ffmpeg_available(&engine).await {
        return Err("Instala FFmpeg para convertir audio o combinar vídeo.".into());
    }
    let auth = auth.unwrap_or_default();
    // Validate before any job is enqueued. Browser profiles are read only by
    // yt-dlp after a worker starts; no cookie material enters serialized state.
    if let DownloadAuth::File { cookies_path } = &auth {
        cookie_file_bytes(cookies_path)?;
    }
    let tickets = enqueue_jobs(state, urls, &destination, &format)?;
    let views = tickets.iter().map(|(job, _)| job.clone()).collect();
    launch_download_tickets(&app, state, tickets, &destination, &engine, &auth);
    Ok(views)
}

fn launch_download_tickets(
    app: &tauri::AppHandle,
    state: &DownloadState,
    tickets: Vec<(DownloadJob, Arc<Cancellation>)>,
    destination: &Path,
    engine: &DownloadEngine,
    auth: &DownloadAuth,
) {
    for (job, cancel) in tickets {
        let jobs = state.jobs.clone();
        let workers = state.workers.clone();
        let app = app.clone();
        let destination = destination.to_path_buf();
        let engine = engine.clone();
        let auth = auth.clone();
        tauri::async_runtime::spawn(async move {
            let preparation = async {
                let permit = wait_for_worker(workers, &cancel).await?;
                update_job(&jobs, &job.id, &app, |view| {
                    view.status = "preparing".into();
                    view.message = "Preparando descarga…".into();
                });
                let prepared = prepare_auth(&auth)?;
                cancel.check()?;
                Ok::<_, String>((permit, prepared))
            }
            .await;
            match preparation {
                Ok((_permit, prepared)) => {
                    execute_job(app, jobs, job, cancel, destination, engine, prepared).await
                }
                Err(message) => update_job(&jobs, &job.id, &app, |view| {
                    view.status = if message == "cancelled" {
                        "cancelled"
                    } else {
                        "failed"
                    }
                    .into();
                    view.message = if message == "cancelled" {
                        "Descarga cancelada.".into()
                    } else {
                        message
                    };
                }),
            }
        });
    }
}

#[tauri::command]
pub async fn start_download(
    app: tauri::AppHandle,
    state: State<'_, DownloadState>,
    url: String,
    destination: String,
    format: String,
    auth: Option<DownloadAuth>,
) -> Result<DownloadJob, String> {
    enqueue_downloads(app, &state, vec![url], destination, format, auth)
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| "No se pudo crear la descarga.".into())
}

#[tauri::command]
pub async fn start_download_batch(
    app: tauri::AppHandle,
    state: State<'_, DownloadState>,
    urls: Vec<String>,
    destination: String,
    format: String,
    auth: Option<DownloadAuth>,
) -> Result<Vec<DownloadJob>, String> {
    enqueue_downloads(app, &state, urls, destination, format, auth).await
}

fn playlist_is_active(status: &str) -> bool {
    matches!(status, "discovering" | "downloading" | "cancelling")
}

fn settle_playlist(progress: &mut PlaylistProgress, cancelled: bool) {
    if !progress.enumeration_done || progress.pending > 0 {
        return;
    }
    if cancelled {
        progress.view.status = "cancelled".into();
        progress.view.message = "Lista cancelada. Los archivos ya guardados se conservan.".into();
    } else if progress.enumeration_error {
        progress.view.status = "failed".into();
    } else if progress.view.failed > 0 || progress.view.skipped > 0 || progress.view.cancelled > 0 {
        progress.view.status = "completed_with_errors".into();
        progress.view.message = "Lista terminada. Algunas entradas se cancelaron, no estaban disponibles, se repetían o no se pudieron guardar.".into();
    } else {
        progress.view.status = "completed".into();
        progress.view.message =
            "Lista completa guardada. Ya puedes añadirla a la biblioteca.".into();
    }
}

fn record_playlist_completion(progress: &mut PlaylistProgress, status: &str) {
    progress.pending = progress.pending.saturating_sub(1);
    match status {
        "completed" => progress.view.completed += 1,
        "cancelled" => progress.view.cancelled += 1,
        _ => progress.view.failed += 1,
    }
}

fn update_playlist(
    playlist: &PlaylistRunState,
    app: &tauri::AppHandle,
    update: impl FnOnce(&mut PlaylistProgress),
) {
    if let Ok(mut progress) = playlist.progress.lock() {
        update(&mut progress);
        settle_playlist(&mut progress, playlist.cancel.check().is_err());
        let _ = app.emit_to("main", "playlist-download-progress", progress.view.clone());
    }
}

fn new_playlist_run(url: String) -> (PlaylistDownload, Arc<PlaylistRunState>) {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let view = PlaylistDownload {
        id: format!(
            "playlist-{timestamp:020}-{:08}",
            NEXT_JOB.fetch_add(1, Ordering::Relaxed)
        ),
        title: "Lista multimedia".into(),
        url,
        status: "discovering".into(),
        discovered: 0,
        total: None,
        completed: 0,
        failed: 0,
        cancelled: 0,
        skipped: 0,
        message: "Consultando la lista y preparando las descargas…".into(),
    };
    let state = Arc::new(PlaylistRunState {
        progress: Mutex::new(PlaylistProgress {
            view: view.clone(),
            pending: 0,
            enumeration_done: false,
            enumeration_error: false,
        }),
        cancel: Cancellation::default(),
    });
    (view, state)
}

fn register_playlist(
    state: &DownloadState,
    view: &PlaylistDownload,
    run: Arc<PlaylistRunState>,
) -> Result<(), String> {
    let mut runs = state
        .playlists
        .lock()
        .map_err(|_| "No se pudo abrir el registro de listas.")?;
    let mut finished = Vec::new();
    let mut active = 0;
    for (id, run) in runs.iter() {
        let progress = run
            .progress
            .lock()
            .map_err(|_| "No se pudo leer el estado de las listas.")?;
        if playlist_is_active(&progress.view.status) {
            active += 1;
        } else {
            finished.push(id.clone());
        }
    }
    if active >= 4 {
        return Err(
            "Ya hay cuatro listas en curso. Espera a que termine alguna o cancélala.".into(),
        );
    }
    finished.sort();
    let remove = finished.len().saturating_sub(19);
    for id in finished.into_iter().take(remove) {
        runs.remove(&id);
    }
    runs.insert(view.id.clone(), run);
    Ok(())
}

#[tauri::command]
pub fn list_playlist_downloads(
    state: State<'_, DownloadState>,
) -> Result<Vec<PlaylistDownload>, String> {
    let runs = state
        .playlists
        .lock()
        .map_err(|_| "No se pudo leer el registro de listas.")?;
    let mut views = runs
        .values()
        .map(|run| {
            run.progress
                .lock()
                .map(|progress| progress.view.clone())
                .map_err(|_| "No se pudo leer la lista.".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    views.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(views)
}

fn request_playlist_cancel(
    state: &DownloadState,
    run_id: &str,
) -> Result<Arc<PlaylistRunState>, String> {
    let run = state
        .playlists
        .lock()
        .map_err(|_| "No se pudo leer el registro de listas.")?
        .get(run_id)
        .cloned()
        .ok_or("No se encontró esta lista.")?;
    // Match the producer's insertion lock so no new job can escape cancellation.
    let jobs = state
        .jobs
        .lock()
        .map_err(|_| "No se pudo abrir la cola de descargas.")?;
    if !playlist_is_active(
        &run.progress
            .lock()
            .map_err(|_| "No se pudo leer la lista.")?
            .view
            .status,
    ) {
        return Ok(run.clone());
    }
    run.cancel.request();
    for job in jobs
        .values()
        .filter(|job| job.view.playlist_id.as_deref() == Some(run_id))
    {
        if is_pending(&job.view.status) && job.view.status != "finalizing" {
            job.cancel.request();
        }
    }
    Ok(run)
}

#[tauri::command]
pub fn cancel_playlist_download(
    app: tauri::AppHandle,
    state: State<'_, DownloadState>,
    run_id: String,
) -> Result<(), String> {
    let run = request_playlist_cancel(&state, &run_id)?;
    update_playlist(&run, &app, |progress| {
        if playlist_is_active(&progress.view.status) {
            progress.view.status = "cancelling".into();
            progress.view.message = "Cancelando la consulta y las descargas pendientes…".into();
        }
    });
    Ok(())
}

async fn wait_playlist_retry(cancel: &Cancellation) -> Result<(), String> {
    cancel.check()?;
    tokio::select! {
        biased;
        _ = cancel.changed.notified() => Err("cancelled".into()),
        _ = tokio::time::sleep(Duration::from_millis(250)) => cancel.check(),
    }
}

pub fn is_id_downloaded(app: &tauri::AppHandle, destination: &Path, id: &str) -> bool {
    let clean_id = id.trim();
    if clean_id.is_empty() {
        return false;
    }
    // 1. Check DB tracks table
    if let Some(state) = app.try_state::<crate::AppState>() {
        if let Ok(db) = state.db.lock() {
            let pattern = format!("%[{clean_id}]%");
            let found: bool = db
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM tracks WHERE path LIKE ?1)",
                    [&pattern],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            if found {
                return true;
            }
        }
    }
    // 2. Check destination folder on disk
    if destination.is_dir() {
        let needle = format!("[{clean_id}]");
        for entry in walkdir::WalkDir::new(destination)
            .max_depth(4)
            .into_iter()
            .filter_map(Result::ok)
        {
            if entry.file_type().is_file() && entry.file_name().to_string_lossy().contains(&needle) {
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub async fn check_downloaded_media(
    app: tauri::AppHandle,
    ids: Vec<String>,
    titles: Vec<String>,
    destination: String,
) -> Result<Vec<String>, String> {
    let dest_path = PathBuf::from(&destination);
    let mut downloaded = HashSet::new();

    // 1. Check DB
    if let Some(state) = app.try_state::<crate::AppState>() {
        if let Ok(db) = state.db.lock() {
            for id in &ids {
                let clean_id = id.trim();
                if clean_id.is_empty() {
                    continue;
                }
                let pattern = format!("%[{clean_id}]%");
                let exists: bool = db
                    .conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM tracks WHERE path LIKE ?1)",
                        [&pattern],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if exists {
                    downloaded.insert(id.clone());
                }
            }
            // Fallback match by title
            for (id, title) in ids.iter().zip(titles.iter()) {
                if downloaded.contains(id) {
                    continue;
                }
                let clean_title = title.trim();
                if clean_title.is_empty() {
                    continue;
                }
                let exists: bool = db
                    .conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM tracks WHERE LOWER(TRIM(title)) = LOWER(?1))",
                        [clean_title],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if exists {
                    downloaded.insert(id.clone());
                }
            }
        }
    }

    // 2. Check destination disk
    if dest_path.is_dir() {
        let remaining: Vec<_> = ids
            .iter()
            .filter(|id| !downloaded.contains(*id) && !id.trim().is_empty())
            .cloned()
            .collect();
        if !remaining.is_empty() {
            for entry in walkdir::WalkDir::new(&dest_path)
                .max_depth(4)
                .into_iter()
                .filter_map(Result::ok)
            {
                if !entry.file_type().is_file() {
                    continue;
                }
                let file_name = entry.file_name().to_string_lossy();
                for id in &remaining {
                    let needle = format!("[{id}]");
                    if file_name.contains(&needle) {
                        downloaded.insert(id.clone());
                    }
                }
            }
        }
    }

    Ok(ids.into_iter().filter(|id| downloaded.contains(id)).collect())
}

async fn run_playlist_download(
    app: tauri::AppHandle,
    state: DownloadState,
    run: Arc<PlaylistRunState>,
    url: String,
    destination: PathBuf,
    format: String,
    engine: DownloadEngine,
    auth: DownloadAuth,
) {
    // Flat extraction keeps at most 151 records plus the bounded 300-job buffer.
    // Only IDs/URLs for duplicate detection grow, with an explicit upper bound.
    let mut seen = HashSet::new();
    let mut cursor = 1;
    let result = async {
        loop {
            run.cancel.check()?;
            let size = 150.min(MAX_PLAYLIST_ENTRIES + 1 - cursor);
            let prepared = prepare_auth(&auth)?;
            let data = listing_output_cancellable(
                listing_command(&engine, &url, cursor, size + 1, true, &prepared),
                Some(&run.cancel),
            ).await?;
            drop(prepared);
            let page = playlist_page(&data, url.clone(), cursor, size);
            let raw_count = data.get("entries").and_then(Value::as_array).map_or(1, Vec::len).min(size as usize);
            let mut duplicate_count = 0;
            let urls: Vec<_> = page.items.into_iter().filter_map(|item| {
                if is_id_downloaded(&app, &destination, &item.id) {
                    duplicate_count += 1;
                    None
                } else if seen.insert(item.url.clone()) {
                    Some(item.url)
                } else {
                    duplicate_count += 1;
                    None
                }
            }).collect();
            update_playlist(&run, &app, |progress| {
                progress.view.title = page.title;
                progress.view.total = page.total;
                progress.view.discovered += raw_count as u64;
                progress.view.skipped += (page.skipped + duplicate_count) as u64;
                if run.cancel.check().is_ok() {
                    progress.view.status = "discovering".into();
                    progress.view.message = "Recorriendo la lista; las canciones se descargan en grupos de tres.".into();
                }
            });
            if !urls.is_empty() {
                loop {
                    run.cancel.check()?;
                    match enqueue_jobs_for_playlist(&state, urls.clone(), &destination, &format, Some(run.clone())) {
                        Ok(tickets) => {
                            launch_download_tickets(&app, &state, tickets, &destination, &engine, &auth);
                            break;
                        }
                        Err(message) if message == QUEUE_FULL => wait_playlist_retry(&run.cancel).await?,
                        Err(message) => return Err(message),
                    }
                }
            }
            match page.next_cursor {
                Some(next) if next <= MAX_PLAYLIST_ENTRIES => cursor = next,
                Some(_) => return Err(format!("La lista supera el límite de {MAX_PLAYLIST_ENTRIES} posiciones. Se detuvo la enumeración; las canciones ya encoladas se conservarán. Divide la lista para descargar el resto.")),
                None => break,
            }
        }
        Ok::<_, String>(())
    }.await;
    update_playlist(&run, &app, |progress| {
        progress.enumeration_done = true;
        match result {
            Err(message) if message == "cancelled" => {
                progress.view.status = "cancelling".into();
                progress.view.message = "Cancelando las descargas restantes…".into();
            }
            Err(message) => {
                progress.enumeration_error = true;
                progress.view.status = "downloading".into();
                progress.view.message = message;
            }
            Ok(()) => {
                progress.view.status = "downloading".into();
                progress.view.message =
                    "Lista recorrida. Terminando las descargas pendientes…".into();
            }
        }
    });
}

#[tauri::command]
pub async fn start_playlist_download(
    app: tauri::AppHandle,
    state: State<'_, DownloadState>,
    url: String,
    destination: String,
    format: String,
    auth: Option<DownloadAuth>,
) -> Result<PlaylistDownload, String> {
    platform_supported()?;
    let url = validate_url(&url)?;
    let url = if is_youtube_host(url.host_str().unwrap_or_default())
        && url.query_pairs().any(|(key, _)| key == "list")
    {
        let playlist = browser_playlist_from_url(url.as_str())?;
        if playlist.kind == "radio" {
            return Err("Una radio o mezcla de YouTube puede cambiar o no tener final. Guárdala como una lista de reproducción estable y descarga el enlace de esa lista.".into());
        }
        playlist.playlist_url
    } else {
        url.to_string()
    };
    let destination = destination_path(&destination)?;
    if !matches!(format.as_str(), "original" | "mp3" | "video") {
        return Err("Formato de descarga no válido.".into());
    }
    let engine = resolve_download_engine(&app).await?;
    if format != "original" && !engine_ffmpeg_available(&engine).await {
        return Err("Instala FFmpeg para convertir audio o combinar vídeo.".into());
    }
    let auth = auth.unwrap_or_default();
    if let DownloadAuth::File { cookies_path } = &auth {
        cookie_file_bytes(cookies_path)?;
    }
    let (view, run) = new_playlist_run(url.clone());
    register_playlist(&state, &view, run.clone())?;
    let state = state.inner().clone();
    // Return immediately: enumeration, waiting for capacity and downloads belong
    // to the backend lifetime, never to a mounted frontend tab or IPC promise.
    tauri::async_runtime::spawn(async move {
        run_playlist_download(app, state, run, url, destination, format, engine, auth).await;
    });
    Ok(view)
}

#[derive(Serialize, Debug)]
pub struct BrowserPlaylist {
    current_url: String,
    playlist_url: String,
    kind: String,
}

fn is_youtube_host(host: &str) -> bool {
    matches!(
        host,
        "youtube.com" | "www.youtube.com" | "music.youtube.com" | "m.youtube.com" | "youtu.be"
    )
}

fn browser_playlist_from_url(value: &str) -> Result<BrowserPlaylist, String> {
    let current = validate_url(value)?;
    if !is_youtube_host(current.host_str().unwrap_or_default()) {
        return Err("La captura de lista en reproducción reconoce YouTube y YouTube Music. Para otro sitio, copia su enlace de lista y usa Cargar lista.".into());
    }
    let ids: Vec<_> = current
        .query_pairs()
        .filter(|(key, _)| key == "list")
        .map(|(_, value)| value.into_owned())
        .collect();
    if ids.len() != 1
        || ids[0].is_empty()
        || ids[0].len() > 256
        || !ids[0]
            .bytes()
            .all(|value| value.is_ascii_alphanumeric() || matches!(value, b'_' | b'-'))
    {
        return Err("La página actual no contiene un enlace de lista válido. Abre una lista de reproducción de YouTube Music; una cola creada manualmente necesita guardarse primero como lista.".into());
    }
    let id = &ids[0];
    let host = if current.host_str() == Some("music.youtube.com") {
        "music.youtube.com"
    } else {
        "www.youtube.com"
    };
    let mut playlist =
        url::Url::parse(&format!("https://{host}/playlist")).expect("fixed https URL");
    playlist.query_pairs_mut().append_pair("list", id);
    Ok(BrowserPlaylist {
        current_url: current.to_string(),
        playlist_url: playlist.to_string(),
        kind: if id.starts_with("RD") {
            "radio"
        } else {
            "playlist"
        }
        .into(),
    })
}

#[tauri::command]
pub async fn get_media_browser_playlist(app: tauri::AppHandle) -> Result<BrowserPlaylist, String> {
    desktop_supported()?;
    let window = app.get_webview_window("media-browser")
        .ok_or("Abre el explorador multimedia de Musync y reproduce una lista, o copia su enlace desde tu navegador externo.")?;
    // Read the native WebView's current URL on demand, including SPA history
    // changes. Do not inject JavaScript or grant remote pages IPC/cookie access.
    let current = window
        .url()
        .map_err(|_| "No se pudo leer la dirección actual del explorador.")?;
    validate_browser_url(current.as_str(), app.config().build.dev_url.as_ref())?;
    browser_playlist_from_url(current.as_str())
}

#[tauri::command]
pub async fn open_media_browser(app: tauri::AppHandle, url: String) -> Result<String, String> {
    let url = validate_browser_url(&url, app.config().build.dev_url.as_ref())?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(window) = app.get_webview_window("media-browser") {
            window.navigate(url.clone()).map_err(|e| e.to_string())?;
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
        } else {
            let events = app.clone();
            let dev_url = app.config().build.dev_url.clone();
            tauri::WebviewWindowBuilder::new(
                &app,
                "media-browser",
                tauri::WebviewUrl::External(url),
            )
            .title("Musync · Explorador multimedia")
            .inner_size(1040.0, 760.0)
            .min_inner_size(380.0, 540.0)
            .on_navigation(move |url| {
                if validate_browser_url(url.as_str(), dev_url.as_ref()).is_err() {
                    return false;
                }
                let _ = events.emit_to("main", "media-browser-url", url.as_str());
                true
            })
            .build()
            .map_err(|e| format!("No se pudo abrir el explorador: {e}. Usa Abrir en navegador."))?;
        }
        Ok(
            "Explorador abierto. Vuelve a Musync para inspeccionar el enlace y elegir la descarga."
                .into(),
        )
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|e| e.to_string())?;
        Ok(
            "Navegador abierto. Copia el enlace y pégalo en Musync para buscar o descargar."
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SYNTHETIC_COOKIES: &str = "# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t2147483647\tmusync_fixture\tsynthetic-only\n";

    fn test_directory(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "musync-{label}-{}-{}",
            std::process::id(),
            NEXT_JOB.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&root).unwrap();
        root
    }

    fn fixture_engine() -> DownloadEngine {
        DownloadEngine {
            executable: "yt-dlp".into(),
            supports_js_runtime: false,
            container: None,
        }
    }

    fn command_args(command: &Command) -> Vec<String> {
        command
            .as_std()
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn metadata_folders_are_safe_and_missing_fields_are_explicit() {
        assert_eq!(folder_component(Some("../AC/DC"), "unknown"), "_AC_DC");
        assert_eq!(folder_component(Some(" CON.txt "), "unknown"), "_CON.txt");
        assert_eq!(folder_component(Some(".."), "Sin álbum"), "Sin álbum");
        assert!(folder_component(Some(&"音".repeat(200)), "unknown").len() <= 180);
    }

    #[tokio::test]
    async fn organizes_by_album_artist_and_album_without_overwriting() {
        let root = std::env::temp_dir().join(format!(
            "musync-organize-{}-{}",
            std::process::id(),
            NEXT_JOB.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&root).unwrap();
        let source = root.join("Canción [123].mp3");
        std::fs::write(&source, b"fixture").unwrap();
        let folder = organized_directory(
            &root,
            &source,
            DownloadMetadata {
                artist: Some("Invitado".into()),
                album_artist: Some("Artista".into()),
                album: Some("Álbum".into()),
            },
        )
        .unwrap();
        assert_eq!(folder, root.join("Artista").join("Álbum"));
        let saved = publish_file(&source, &folder).await.unwrap();
        assert_eq!(std::fs::read(saved).unwrap(), b"fixture");
        assert!(publish_file(&source, &folder).await.is_err());
        assert_eq!(
            organized_directory(&root, &source, DownloadMetadata::default()).unwrap(),
            root.join("Artista desconocido").join("Sin álbum")
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&root, root.join("Enlace")).unwrap();
            assert!(organized_directory(
                &root,
                &source,
                DownloadMetadata {
                    artist: Some("Enlace".into()),
                    ..Default::default()
                }
            )
            .is_err());
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn current_playback_url_preserves_only_a_valid_playlist_identity() {
        let parsed = browser_playlist_from_url(
            "https://music.youtube.com/watch?v=song&list=PL_private-123&index=72&token=secret",
        )
        .unwrap();
        assert_eq!(
            parsed.playlist_url,
            "https://music.youtube.com/playlist?list=PL_private-123"
        );
        assert_eq!(parsed.kind, "playlist");
        assert_eq!(
            browser_playlist_from_url("https://youtu.be/song?list=RDmix")
                .unwrap()
                .kind,
            "radio"
        );
        for invalid in [
            "https://music.youtube.com/watch?v=song",
            "https://youtube.com/watch?list=a&list=b",
            "https://youtube.com.evil.test/?list=a",
            "https://youtube.com/?list=%2Fetc",
            "file:///tmp/list",
        ] {
            assert!(browser_playlist_from_url(invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn whole_playlist_refills_past_300_and_preserves_aggregate_outcomes_after_pruning() {
        let state = DownloadState::default();
        let (view, run) = new_playlist_run("https://example.org/list".into());
        register_playlist(&state, &view, run.clone()).unwrap();
        let urls = |start: usize, count: usize| {
            (start..start + count)
                .map(|n| format!("https://example.org/{n}.mp3"))
                .collect()
        };
        let first = enqueue_jobs_for_playlist(
            &state,
            urls(0, 150),
            Path::new("/tmp"),
            "original",
            Some(run.clone()),
        )
        .unwrap();
        let second = enqueue_jobs_for_playlist(
            &state,
            urls(150, 150),
            Path::new("/tmp"),
            "original",
            Some(run.clone()),
        )
        .unwrap();
        assert_eq!(
            enqueue_jobs_for_playlist(
                &state,
                urls(300, 150),
                Path::new("/tmp"),
                "original",
                Some(run.clone())
            )
            .err()
            .unwrap(),
            QUEUE_FULL
        );
        {
            let mut jobs = state.jobs.lock().unwrap();
            let mut progress = run.progress.lock().unwrap();
            for (job, _) in &first {
                jobs.get_mut(&job.id).unwrap().view.status = "completed".into();
                record_playlist_completion(&mut progress, "completed");
            }
        }
        let third = enqueue_jobs_for_playlist(
            &state,
            urls(300, 150),
            Path::new("/tmp"),
            "original",
            Some(run.clone()),
        )
        .unwrap();
        assert_eq!(
            state
                .jobs
                .lock()
                .unwrap()
                .values()
                .filter(|j| is_pending(&j.view.status))
                .count(),
            300
        );
        assert_eq!(run.progress.lock().unwrap().view.completed, 150);
        assert!(state.jobs.lock().unwrap().len() <= 340);
        {
            let mut jobs = state.jobs.lock().unwrap();
            let mut progress = run.progress.lock().unwrap();
            for (index, (job, _)) in second.iter().chain(third.iter()).enumerate() {
                let status = if index == 0 { "cancelled" } else { "completed" };
                jobs.get_mut(&job.id).unwrap().view.status = status.into();
                record_playlist_completion(&mut progress, status);
            }
        }
        let last = enqueue_jobs_for_playlist(
            &state,
            urls(450, 1),
            Path::new("/tmp"),
            "original",
            Some(run.clone()),
        )
        .unwrap();
        let mut progress = run.progress.lock().unwrap();
        record_playlist_completion(&mut progress, "completed");
        progress.enumeration_done = true;
        progress.view.discovered = 451;
        settle_playlist(&mut progress, false);
        assert_eq!(progress.pending, 0);
        assert_eq!(progress.view.completed, 450);
        assert_eq!(progress.view.cancelled, 1);
        assert_eq!(progress.view.status, "completed_with_errors");
        assert_eq!(last[0].0.playlist_id.as_deref(), Some(view.id.as_str()));
    }

    #[test]
    fn whole_playlist_cancel_stops_admission_and_preserves_other_jobs_and_completed_runs() {
        let state = DownloadState::default();
        let (view, run) = new_playlist_run("https://example.org/list".into());
        register_playlist(&state, &view, run.clone()).unwrap();
        let owned = enqueue_jobs_for_playlist(
            &state,
            vec!["https://example.org/a".into()],
            Path::new("/tmp"),
            "original",
            Some(run.clone()),
        )
        .unwrap();
        let other = enqueue_jobs(
            &state,
            vec!["https://example.org/b".into()],
            Path::new("/tmp"),
            "original",
        )
        .unwrap();
        request_playlist_cancel(&state, &view.id).unwrap();
        assert!(owned[0].1.check().is_err());
        assert!(other[0].1.check().is_ok());
        assert!(enqueue_jobs_for_playlist(
            &state,
            vec!["https://example.org/c".into()],
            Path::new("/tmp"),
            "original",
            Some(run.clone())
        )
        .is_err());
        let mut progress = run.progress.lock().unwrap();
        progress.enumeration_done = true;
        settle_playlist(&mut progress, true);
        assert_ne!(progress.view.status, "cancelled"); // still waiting for its active job
        record_playlist_completion(&mut progress, "cancelled");
        settle_playlist(&mut progress, true);
        assert_eq!(progress.view.status, "cancelled");
        drop(progress);
        let (done_view, done) = new_playlist_run("https://example.org/done".into());
        {
            let mut p = done.progress.lock().unwrap();
            p.enumeration_done = true;
            settle_playlist(&mut p, false);
        }
        register_playlist(&state, &done_view, done.clone()).unwrap();
        request_playlist_cancel(&state, &done_view.id).unwrap();
        assert!(done.cancel.check().is_ok());
        assert_eq!(done.progress.lock().unwrap().view.status, "completed");
    }

    #[test]
    fn auth_requires_one_explicit_allowlisted_source_without_profile_or_shell_arguments() {
        for value in [
            serde_json::json!({"source":"browser","browser":"chrome; touch /tmp/musync"}),
            serde_json::json!({"source":"browser","browser":"chrome:../../profile"}),
            serde_json::json!({"source":"browser","browser":"firefox","cookiesPath":"/tmp/cookies"}),
            serde_json::json!({"source":"file","cookiesPath":"/tmp/cookies","browser":"chrome"}),
            serde_json::json!({"source":"none","browser":"chrome"}),
            serde_json::json!({"source":"browser","browser":"--exec"}),
            serde_json::json!({"source":"browser","browser":"chrome\n--exec"}),
            serde_json::json!({"browser":"chrome"}),
        ] {
            assert!(serde_json::from_value::<DownloadAuth>(value).is_err());
        }
        for browser in [
            "chrome", "chromium", "firefox", "edge", "brave", "opera", "vivaldi", "safari", "whale",
        ] {
            let auth: DownloadAuth =
                serde_json::from_value(serde_json::json!({"source":"browser","browser":browser}))
                    .unwrap();
            let prepared = prepare_auth(&auth).unwrap();
            let args = command_args(&download_command_with_auth(
                "original",
                Path::new("/tmp"),
                "https://example.org/a?x=$(touch%20pwn)",
                &fixture_engine(),
                &prepared,
            ));
            assert!(args
                .windows(2)
                .any(|pair| pair == ["--cookies-from-browser", browser]));
            assert!(!args.iter().any(|arg| arg == "--cookies"));
            assert_eq!(args[args.len() - 2], "--");
            assert!(args.contains(&"--no-cache-dir".into()));
        }
        let args = command_args(&download_command(
            "original",
            Path::new("/tmp"),
            "https://example.org/a",
            &fixture_engine(),
        ));
        assert!(!args.iter().any(|arg| arg.contains("cookies")));
    }

    #[test]
    fn cookie_snapshots_are_private_ephemeral_and_never_change_the_imported_file() {
        let root = test_directory("cookie-snapshot");
        let source = root.join("cookies with spaces.txt");
        std::fs::write(&source, SYNTHETIC_COOKIES).unwrap();
        let auth = prepare_auth(&DownloadAuth::File {
            cookies_path: source.to_string_lossy().into_owned(),
        })
        .unwrap();
        let (path, directory) = match &auth {
            PreparedAuth::File { path, directory } => (path.clone(), directory.clone()),
            _ => panic!("expected snapshot"),
        };
        assert_ne!(source, path);
        assert_eq!(std::fs::read(&path).unwrap(), SYNTHETIC_COOKIES.as_bytes());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                std::fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        let args = command_args(&listing_command(
            &fixture_engine(),
            "https://example.org/list",
            1,
            150,
            true,
            &auth,
        ));
        assert!(!args.iter().any(|arg| arg == "--cookies-from-browser"));
        assert!(!args.iter().any(|arg| arg == source.to_str().unwrap()));
        std::fs::write(&path, "simulated yt-dlp jar rewrite").unwrap();
        assert_eq!(
            std::fs::read(&source).unwrap(),
            SYNTHETIC_COOKIES.as_bytes()
        );
        drop(auth);
        assert!(!directory.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cookie_import_rejects_invalid_empty_large_and_linked_files() {
        for text in [
            "",
            "session=secret",
            "# Netscape HTTP Cookie File\n",
            "# Netscape HTTP Cookie File\nlocalhost\tTRUE\t/\tFALSE\tnever\tname\tvalue\n",
            "# Netscape HTTP Cookie File\nlocalhost\tTRUE\t/\tFALSE\t0\tname\tbad\u{0}\n",
        ] {
            assert!(validate_netscape_cookies(text.as_bytes()).is_err());
        }
        assert!(validate_netscape_cookies(
            SYNTHETIC_COOKIES
                .replace("127.0.0.1", "#HttpOnly_127.0.0.1")
                .replace('\n', "\r\n")
                .as_bytes()
        )
        .is_ok());
        assert!(cookie_file_bytes("relative-cookies.txt").is_err());
        assert!(cookie_file_bytes("/tmp/cookies\n.txt").is_err());
        let root = test_directory("cookie-validation");
        assert!(cookie_file_bytes(root.to_str().unwrap()).is_err());
        let huge = root.join("huge.txt");
        std::fs::File::create(&huge)
            .unwrap()
            .set_len(MAX_COOKIE_BYTES + 1)
            .unwrap();
        assert!(cookie_file_bytes(huge.to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::fs::create_dir(root.join("real")).unwrap();
            std::fs::write(root.join("real/cookies.txt"), SYNTHETIC_COOKIES).unwrap();
            std::os::unix::fs::symlink(root.join("real"), root.join("link")).unwrap();
            assert!(cookie_file_bytes(root.join("link/cookies.txt").to_str().unwrap()).is_err());
            std::os::unix::fs::symlink(root.join("real/cookies.txt"), root.join("file.txt"))
                .unwrap();
            assert!(cookie_file_bytes(root.join("file.txt").to_str().unwrap()).is_err());
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn downloader_errors_never_echo_credentials_paths_or_query_tokens() {
        for detail in [
            "ERROR: HTTP Error 403",
            "ERROR: could not decrypt cookies",
            "ERROR: unsupported URL",
            "ERROR: FFmpeg failure",
            "ERROR: unknown",
        ] {
            let message = download_error(&format!("{detail}\nCookie: SID=synthetic-secret\nAuthorization: Bearer synthetic-secret\nhttps://example.org/?token=synthetic-secret\n/home/person/private-profile"));
            for forbidden in [
                "synthetic-secret",
                "SID=",
                "Bearer",
                "example.org",
                "/home/person",
            ] {
                assert!(!message.contains(forbidden));
            }
        }
    }

    #[test]
    fn playlist_pages_advance_over_unavailable_slots_and_keep_up_to_150_results() {
        let entries: Vec<_> = (0..151).map(|index| if index == 1 { Value::Null } else { serde_json::json!({"id":index.to_string(),"title":"Song","url":format!("https://example.org/{index}")}) }).collect();
        let data = serde_json::json!({"title":"Private fixture list","playlist_count":301,"n_entries":150,"entries":entries});
        let page = playlist_page(&data, "https://example.org/playlist".into(), 1, 150);
        assert_eq!(page.items.len(), 149);
        assert_eq!(page.skipped, 1);
        assert_eq!(page.next_cursor, Some(151));
        assert_eq!(page.items.last().unwrap().id, "149");
        let mut unknown_total = data.clone();
        unknown_total
            .as_object_mut()
            .unwrap()
            .remove("playlist_count");
        assert_eq!(
            playlist_page(&unknown_total, String::new(), 151, 150).next_cursor,
            Some(301)
        );
        unknown_total
            .get_mut("entries")
            .unwrap()
            .as_array_mut()
            .unwrap()
            .truncate(150);
        assert_eq!(
            playlist_page(&unknown_total, String::new(), 1, 150).next_cursor,
            None,
            "exactly 150 raw slots with an unknown total must not offer an empty page"
        );
        assert_eq!(
            playlist_page(
                &serde_json::json!({"playlist_count":301,"entries":[]}),
                String::new(),
                301,
                150
            )
            .next_cursor,
            None
        );
        for (cursor, size) in [(0, 150), (1, 0), (1, 151), (1_000_001, 1)] {
            assert!(playlist_bounds(Some(cursor), Some(size)).is_err());
        }
        assert_eq!(playlist_bounds(None, None).unwrap(), (1, 150));
        let args = command_args(&listing_command(
            &fixture_engine(),
            "https://example.org/playlist",
            151,
            151,
            true,
            &PreparedAuth::None,
        ));
        assert!(args.contains(&"--yes-playlist".into()));
        assert!(!args.contains(&"--no-playlist".into()));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--playlist-start", "151"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--playlist-end", "301"]));
        assert!(command_args(&download_command(
            "original",
            Path::new("/tmp"),
            "https://example.org/playlist",
            &fixture_engine()
        ))
        .contains(&"--no-playlist".into()));
    }

    #[test]
    fn batch_capacity_is_atomic_and_all_pending_jobs_survive_history_pruning() {
        let state = DownloadState::default();
        let urls = (0..300)
            .map(|index| format!("https://example.org/{index}"))
            .collect();
        let tickets = enqueue_jobs(&state, urls, Path::new("/tmp"), "original").unwrap();
        assert_eq!(tickets.len(), 300);
        assert!(tickets.iter().all(|(job, _)| job.status == "queued"));
        assert!(enqueue_jobs(
            &state,
            vec!["https://example.org/extra".into()],
            Path::new("/tmp"),
            "original"
        )
        .is_err());
        assert_eq!(state.jobs.lock().unwrap().len(), 300);
        for (job, _) in tickets.iter().take(50) {
            state
                .jobs
                .lock()
                .unwrap()
                .get_mut(&job.id)
                .unwrap()
                .view
                .status = "completed".into();
        }
        enqueue_jobs(
            &state,
            vec!["https://example.org/extra".into()],
            Path::new("/tmp"),
            "original",
        )
        .unwrap();
        let jobs = state.jobs.lock().unwrap();
        assert_eq!(
            jobs.values()
                .filter(|job| is_pending(&job.view.status))
                .count(),
            251
        );
        assert_eq!(jobs.len(), 291);
        let serialized = serde_json::to_string(&tickets[0].0).unwrap();
        assert!(!serialized.contains("cookies") && !serialized.contains("auth"));
    }

    #[tokio::test]
    async fn worker_limit_and_queued_cancellation_do_not_start_an_extra_job() {
        let workers = Arc::new(Semaphore::new(MAX_ACTIVE));
        let cancel = Cancellation::default();
        let first = wait_for_worker(workers.clone(), &cancel).await.unwrap();
        let second = wait_for_worker(workers.clone(), &cancel).await.unwrap();
        let third = wait_for_worker(workers.clone(), &cancel).await.unwrap();
        assert_eq!(workers.available_permits(), 0);
        let queued_cancel = Arc::new(Cancellation::default());
        let worker_cancel = queued_cancel.clone();
        let worker_pool = workers.clone();
        let pending =
            tokio::spawn(async move { wait_for_worker(worker_pool, &worker_cancel).await });
        tokio::task::yield_now().await;
        queued_cancel.request();
        assert!(matches!(pending.await.unwrap(), Err(message) if message == "cancelled"));
        assert_eq!(workers.available_permits(), 0);
        drop((first, second, third));
        assert_eq!(workers.available_permits(), 3);
    }

    /// Cookies are generated here and the only contacted host is loopback.
    #[tokio::test]
    #[ignore = "real cookie integration: requires yt-dlp on PATH, no real accounts"]
    async fn real_cookie_protected_download_preserves_original_and_cleans_session() {
        let engine = download_engine(None).await;
        assert!(executable_version(&engine.executable, "--version")
            .await
            .is_some());
        let root = test_directory("cookie-http");
        let source = root.join("imported.txt");
        std::fs::write(&source, SYNTHETIC_COOKIES).unwrap();
        let body = include_bytes!("../tests/fixtures/metadata-tone.mp3").to_vec();
        let expected = body.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/synthetic.mp3", listener.local_addr().unwrap());
        let playlist_url = format!("http://{}/playlist.html", listener.local_addr().unwrap());
        let playlist_html = format!(
            "<html><title>Cookie fixture playlist</title>{}</html>",
            (0..301)
                .map(|index| format!("<video src=\"/{index}.mp3\"></video>"))
                .collect::<String>()
        )
        .into_bytes();
        let accepted = Arc::new(AtomicU64::new(0));
        let rejected = Arc::new(AtomicU64::new(0));
        let (yes, no) = (accepted.clone(), rejected.clone());
        let server = tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = [0u8; 8192];
                let size = stream.read(&mut request).await.unwrap_or(0);
                let authorized = String::from_utf8_lossy(&request[..size])
                    .lines()
                    .any(|line| {
                        line.to_ascii_lowercase().starts_with("cookie:")
                            && line.contains("musync_fixture=synthetic-only")
                    });
                if !authorized {
                    no.fetch_add(1, Ordering::Relaxed);
                    let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                } else {
                    yes.fetch_add(1, Ordering::Relaxed);
                    let is_playlist = String::from_utf8_lossy(&request[..size])
                        .lines()
                        .next()
                        .is_some_and(|line| line.contains(" /playlist.html "));
                    let (response, content_type) = if is_playlist {
                        (&playlist_html, "text/html")
                    } else {
                        (&body, "audio/mpeg")
                    };
                    let header = format!("HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nSet-Cookie: fixture_changed=synthetic-response; Path=/\r\nConnection: close\r\n\r\n",response.len());
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(response).await;
                }
            }
        });
        let stage = root.join("stage");
        std::fs::create_dir(&stage).unwrap();
        assert!(receive_download(
            download_command("original", &stage, &url, &engine),
            &Cancellation::default(),
            |_| {}
        )
        .await
        .is_err());
        let auth = prepare_auth(&DownloadAuth::File {
            cookies_path: source.to_string_lossy().into_owned(),
        })
        .unwrap();
        let directory = match &auth {
            PreparedAuth::File { directory, .. } => directory.clone(),
            _ => unreachable!(),
        };
        let listing = listing_output(listing_command(&engine, &url, 1, 12, false, &auth))
            .await
            .unwrap();
        assert_eq!(media_results(&listing).len(), 1);
        for (start, expected_length, next) in
            [(1, 150, Some(151)), (151, 150, Some(301)), (301, 1, None)]
        {
            let data = listing_output(listing_command(
                &engine,
                &playlist_url,
                start,
                151,
                true,
                &auth,
            ))
            .await
            .unwrap();
            let page = playlist_page(&data, playlist_url.clone(), start, 150);
            assert_eq!(page.items.len(), expected_length);
            assert_eq!(page.next_cursor, next);
            assert!(page
                .items
                .first()
                .unwrap()
                .url
                .ends_with(&format!("/{}.mp3", start - 1)));
            assert!(page
                .items
                .last()
                .unwrap()
                .url
                .ends_with(&format!("/{}.mp3", start as usize + expected_length - 2)));
        }
        let downloaded = receive_download(
            download_command_with_auth("original", &stage, &url, &engine, &auth),
            &Cancellation::default(),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(downloaded).unwrap(), expected);
        assert!(accepted.load(Ordering::Relaxed) > 0 && rejected.load(Ordering::Relaxed) > 0);
        assert_eq!(
            std::fs::read(&source).unwrap(),
            SYNTHETIC_COOKIES.as_bytes()
        );
        drop(auth);
        assert!(!directory.exists());
        server.abort();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn browser_cannot_navigate_to_local_privileged_origins() {
        let dev_url = url::Url::parse("http://192.168.1.2:1420/").unwrap();
        for value in [
            "tauri://localhost/",
            "http://localhost:1420/",
            "https://tauri.localhost/",
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://192.168.1.2:1420/app",
        ] {
            assert!(
                validate_browser_url(value, Some(&dev_url)).is_err(),
                "{value}"
            );
        }
        assert!(validate_browser_url("https://music.youtube.com/", Some(&dev_url)).is_ok());
        // Explicit direct-media downloads can still read a user's HTTP server.
        assert!(validate_url("http://127.0.0.1:1234/tone.wav").is_ok());
    }

    fn running_job() -> RunningJob {
        RunningJob {
            view: DownloadJob {
                id: "fixture".into(),
                title: "Synthetic tone".into(),
                url: "https://example.org/audio.wav".into(),
                destination: "/tmp".into(),
                format: "original".into(),
                status: "downloading".into(),
                progress: None,
                message: String::new(),
                file_path: None,
                playlist_id: None,
            },
            cancel: Arc::new(Cancellation::default()),
            playlist: None,
        }
    }

    #[test]
    fn accepted_cancellation_cannot_be_published_after_process_exit() {
        let mut job = running_job();
        job.cancel.request();
        assert_eq!(begin_finalizing(&mut job), Err("cancelled".into()));
        assert_eq!(job.view.status, "downloading");

        let mut job = running_job();
        assert!(begin_finalizing(&mut job).is_ok());
        assert_eq!(job.view.status, "finalizing");
    }

    #[tokio::test]
    async fn cancellation_before_spawn_does_not_launch_downloader() {
        let cancel = Cancellation::default();
        cancel.request();
        let result = receive_download(
            Command::new("musync-nonexistent-fixture-command"),
            &cancel,
            |_| {},
        )
        .await;
        assert_eq!(result, Err("cancelled".into()));
    }

    /// Requires only installed yt-dlp/FFmpeg; serves a generated tone locally.
    /// Never contacts an external website or writes into the user's library.
    #[tokio::test]
    #[ignore = "real local-media integration: requires yt-dlp and FFmpeg on PATH"]
    async fn real_local_download_original_mp3_and_cancellation() {
        use tokio::io::AsyncReadExt;
        let engine = download_engine(None).await;
        assert!(executable_version(&engine.executable, "--version")
            .await
            .is_some());
        assert!(executable_version("ffmpeg", "-version").await.is_some());
        let samples = 44_100u32;
        let mut audio = Vec::new();
        audio.extend_from_slice(b"RIFF");
        audio.extend_from_slice(&(36 + samples * 2).to_le_bytes());
        audio.extend_from_slice(b"WAVEfmt ");
        audio.extend_from_slice(&16u32.to_le_bytes());
        audio.extend_from_slice(&1u16.to_le_bytes());
        audio.extend_from_slice(&1u16.to_le_bytes());
        audio.extend_from_slice(&44_100u32.to_le_bytes());
        audio.extend_from_slice(&88_200u32.to_le_bytes());
        audio.extend_from_slice(&2u16.to_le_bytes());
        audio.extend_from_slice(&16u16.to_le_bytes());
        audio.extend_from_slice(b"data");
        audio.extend_from_slice(&(samples * 2).to_le_bytes());
        for index in 0..samples {
            let value =
                ((index as f64 * 440.0 * std::f64::consts::TAU / 44_100.0).sin() * 3000.0) as i16;
            audio.extend_from_slice(&value.to_le_bytes());
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/synthetic.wav", listener.local_addr().unwrap());
        let body = Arc::new(audio.clone());
        let server = tokio::spawn(async move {
            let mut connections = tokio::task::JoinSet::new();
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let body = body.clone();
                connections.spawn(async move {
                    let mut request = [0u8; 8192];
                    let _ = stream.read(&mut request).await;
                    let header = format!("HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    if stream.write_all(header.as_bytes()).await.is_ok() {
                        let _ = stream.write_all(&body).await;
                    }
                });
            }
        });
        let root = std::env::temp_dir().join(format!(
            "musync-real-download-{}-{}",
            std::process::id(),
            NEXT_JOB.fetch_add(1, Ordering::Relaxed)
        ));
        tokio::fs::create_dir(&root).await.unwrap();
        for format in ["original", "mp3"] {
            let stage = root.join(format);
            tokio::fs::create_dir(&stage).await.unwrap();
            let mut progress = Vec::new();
            let result = tokio::time::timeout(
                Duration::from_secs(30),
                receive_download(
                    download_command(format, &stage, &url, &engine),
                    &Cancellation::default(),
                    |line| {
                        if let Some(value) = parse_progress(line) {
                            progress.push(value);
                        }
                    },
                ),
            )
            .await
            .unwrap()
            .unwrap();
            assert!(
                result.starts_with(&stage),
                "output must stay in its staging folder"
            );
            assert!(progress.iter().any(|value| *value == 100.0));
            let published = publish_file(&result, &root).await.unwrap();
            assert!(
                publish_file(&result, &root).await.is_err(),
                "repeat download must not overwrite"
            );
            if format == "original" {
                assert_eq!(tokio::fs::read(&published).await.unwrap(), audio);
            } else {
                assert_eq!(
                    published.extension().and_then(|value| value.to_str()),
                    Some("mp3")
                );
                {
                    use lofty::{
                        config::WriteOptions,
                        tag::{Accessor, ItemKey, Tag, TagExt, TagType},
                    };
                    let mut tag = Tag::new(TagType::Id3v2);
                    tag.set_artist("Artista real".into());
                    tag.set_album("Álbum real".into());
                    tag.insert_text(ItemKey::AlbumArtist, "Artista del álbum".into());
                    tag.save_to_path(&published, WriteOptions::default())
                        .unwrap();
                    let folder = organized_directory(
                        &root,
                        &published,
                        DownloadMetadata {
                            artist: Some("Fuente".into()),
                            album_artist: Some("Fuente".into()),
                            album: Some("Fuente".into()),
                        },
                    )
                    .unwrap();
                    assert_eq!(folder, root.join("Artista del álbum").join("Álbum real"));
                }
                assert!(Command::new("ffmpeg")
                    .args(["-v", "error", "-i"])
                    .arg(&published)
                    .args(["-f", "null", "-"])
                    .status()
                    .await
                    .unwrap()
                    .success());
            }
        }
        let stage = root.join("cancel");
        tokio::fs::create_dir(&stage).await.unwrap();
        let cancel = Cancellation::default();
        let result = tokio::time::timeout(
            Duration::from_secs(30),
            receive_download(
                download_command("original", &stage, &url, &engine),
                &cancel,
                |line| {
                    if parse_progress(line).is_some() {
                        cancel.request();
                    }
                },
            ),
        )
        .await
        .unwrap();
        assert_eq!(result, Err("cancelled".into()));
        server.abort();
        tokio::fs::remove_dir_all(root).await.unwrap();
    }

    #[test]
    fn urls_reject_files_credentials_controls_and_options() {
        for value in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:secret@example.com",
            "--exec rm",
            "https://example.com/\nfoo",
            "ftp://example.com/file",
        ] {
            assert!(validate_url(value).is_err(), "{value}");
        }
        assert_eq!(
            validate_url(" https://example.com/audio?q=hello ")
                .unwrap()
                .host_str(),
            Some("example.com")
        );
    }
    #[test]
    fn progress_handles_spaces_na_and_nonfinite_values() {
        assert_eq!(parse_progress("musync:progress: 42.3%"), Some(42.3));
        assert_eq!(parse_progress("musync:progress:105%"), Some(100.0));
        for line in [
            "musync:progress:NA",
            "musync:progress:NaN",
            "[download] 15%",
            "musync:progress:inf",
        ] {
            assert_eq!(parse_progress(line), None);
        }
    }
    #[test]
    fn search_parses_flat_and_single_entries_and_discards_unsafe_links() {
        let data = serde_json::json!({"entries": [
            {"id": "abcdefghijk", "title": "Song", "ie_key": "Youtube", "url": "abcdefghijk", "duration": 123, "channel": "Artist"},
            {"id": "bad", "title": "Local", "url": "file:///tmp/private"},
            null,
            {"id": "direct", "title": "Public audio", "webpage_url": "https://example.org/audio", "thumbnail": "javascript:bad"}
        ]});
        let results = media_results(&data);
        assert_eq!(results.len(), 2);
        assert_eq!(
            results[0].url,
            "https://www.youtube.com/watch?v=abcdefghijk"
        );
        assert_eq!(results[0].artist, "Artist");
        assert_eq!(results[0].duration, Some(123.0));
        assert!(results[1].thumbnail.is_none());
        assert_eq!(media_results(&serde_json::json!({"id":"one", "title":"One", "webpage_url":"https://example.org/one"})).len(), 1);
        let html5 = media_results(
            &serde_json::json!({"webpage_url":"https://example.org/playlist", "entries":[
                {"id":"one","webpage_url":"https://example.org/playlist","url":"https://example.org/one.mp3"},
                {"id":"two","webpage_url":"https://example.org/playlist","url":"https://example.org/two.mp3"},
                {"id":"three","webpage_url":"https://example.org/watch/three","url":"https://example.org/expiring-media-token"}
            ]}),
        );
        assert_eq!(html5[0].url, "https://example.org/one.mp3");
        assert_eq!(html5[1].url, "https://example.org/two.mp3");
        assert_eq!(html5[2].url, "https://example.org/watch/three");
    }
    #[test]
    fn destination_requires_an_existing_absolute_directory() {
        assert!(destination_path("../music").is_err());
        assert!(destination_path("/does-not-exist-musync-test").is_err());
        assert!(destination_path(std::env::temp_dir().to_str().unwrap())
            .unwrap()
            .is_dir());
    }
    #[tokio::test]
    async fn publishing_never_overwrites_existing_files() {
        let root = std::env::temp_dir().join(format!(
            "musync-download-test-{}-{}",
            std::process::id(),
            NEXT_JOB.fetch_add(1, Ordering::Relaxed)
        ));
        tokio::fs::create_dir_all(root.join("stage")).await.unwrap();
        let source = root.join("stage/song.mp3");
        tokio::fs::write(&source, b"new data").await.unwrap();
        tokio::fs::write(root.join("song.mp3"), b"original music")
            .await
            .unwrap();
        assert!(publish_file(&source, &root).await.is_err());
        assert_eq!(
            tokio::fs::read(root.join("song.mp3")).await.unwrap(),
            b"original music"
        );
        tokio::fs::remove_file(root.join("song.mp3")).await.unwrap();
        assert!(publish_file(&source, &root).await.is_ok());
        assert_eq!(
            tokio::fs::read(root.join("song.mp3")).await.unwrap(),
            b"new data"
        );
        tokio::fs::remove_dir_all(root).await.unwrap();
    }

    #[tokio::test]
    async fn duplicate_detection_finds_existing_file_by_id() {
        let root = std::env::temp_dir().join(format!("musync-dup-{}", std::process::id()));
        let sub = root.join("Artist/Album");
        tokio::fs::create_dir_all(&sub).await.unwrap();
        tokio::fs::write(sub.join("Track Name [dQw4w9WgXcQ].mp3"), b"audio").await.unwrap();

        let needle = "[dQw4w9WgXcQ]";
        let found = walkdir::WalkDir::new(&root)
            .max_depth(4)
            .into_iter()
            .filter_map(Result::ok)
            .any(|e| e.file_type().is_file() && e.file_name().to_string_lossy().contains(needle));
        assert!(found);

        let missing = walkdir::WalkDir::new(&root)
            .max_depth(4)
            .into_iter()
            .filter_map(Result::ok)
            .any(|e| e.file_type().is_file() && e.file_name().to_string_lossy().contains("[notRealId]"));
        assert!(!missing);

        tokio::fs::remove_dir_all(root).await.unwrap();
    }

    #[tokio::test]
    async fn container_runtime_wires_python_ytdlp_ffmpeg_qjs_and_isolated_env() {
        let root = test_directory("container-runtime");
        let python = root.join("libpython.so");
        let ytdlp = root.join("yt-dlp");
        let ffmpeg = root.join("libffmpeg.so");
        let qjs = root.join("libqjs.so");
        let cert = root.join("cert.pem");
        let pyhome = root.join("usr");
        let tmp = root.join("cache");
        let bin = root.join("bin");
        tokio::fs::create_dir_all(&pyhome).await.unwrap();
        tokio::fs::create_dir_all(&tmp).await.unwrap();
        tokio::fs::create_dir_all(&bin).await.unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            tokio::fs::write(&python, b"#!/bin/sh\nif [ \"$2\" = \"--version\" ]; then echo 2026.07.04; fi\n").await.unwrap();
            tokio::fs::set_permissions(&python, std::fs::Permissions::from_mode(0o755)).await.unwrap();
            tokio::fs::write(&ffmpeg, b"#!/bin/sh\nif [ \"$1\" = \"-version\" ]; then echo 'ffmpeg version 7.0.1'; fi\n").await.unwrap();
            tokio::fs::set_permissions(&ffmpeg, std::fs::Permissions::from_mode(0o755)).await.unwrap();
            tokio::fs::write(&qjs, b"#!/bin/sh\necho quickjs\n").await.unwrap();
            tokio::fs::set_permissions(&qjs, std::fs::Permissions::from_mode(0o755)).await.unwrap();
            tokio::fs::write(&ytdlp, b"# zipapp fixture\n").await.unwrap();
            tokio::fs::write(&cert, b"-----BEGIN CERTIFICATE-----\n").await.unwrap();
        }

        let engine = DownloadEngine {
            executable: python.clone(),
            supports_js_runtime: true,
            container: Some(ContainerRuntime {
                python_path: python.clone(),
                ytdlp_path: ytdlp.clone(),
                ffmpeg_path: ffmpeg.clone(),
                quickjs_path: Some(qjs.clone()),
                ld_library_path: format!("{}:/system/lib64", root.display()),
                ssl_cert_file: cert.to_string_lossy().into_owned(),
                python_home: pyhome.to_string_lossy().into_owned(),
                tmp_dir: tmp.clone(),
                bin_dir: bin.to_string_lossy().into_owned(),
            }),
        };

        let cmd = download_command("mp3", &tmp, "https://example.org/song", &engine);
        assert_eq!(cmd.as_std().get_program(), python.as_os_str());
        let args = command_args(&cmd);
        assert_eq!(args.first().map(String::as_str), Some(ytdlp.to_str().unwrap()));
        assert!(args.windows(2).any(|w| w[0] == "--ffmpeg-location" && w[1] == ffmpeg.to_str().unwrap()));
        let expected_qjs = format!("quickjs:{}", qjs.display());
        assert!(args.windows(2).any(|w| w[0] == "--js-runtimes" && w[1] == expected_qjs));

        let envs: HashMap<String, String> = cmd
            .as_std()
            .get_envs()
            .filter_map(|(k, v)| Some((k.to_string_lossy().into_owned(), v?.to_string_lossy().into_owned())))
            .collect();
        assert_eq!(envs.get("SSL_CERT_FILE").map(String::as_str), Some(cert.to_str().unwrap()));
        assert_eq!(envs.get("PYTHONHOME").map(String::as_str), Some(pyhome.to_str().unwrap()));
        assert_eq!(envs.get("TMPDIR").map(String::as_str), Some(tmp.to_str().unwrap()));
        assert_eq!(envs.get("PYTHONIOENCODING").map(String::as_str), Some("utf-8"));

        #[cfg(unix)]
        {
            assert_eq!(engine_yt_dlp_version(&engine).await.as_deref(), Some("2026.07.04"));
            assert!(engine_ffmpeg_available(&engine).await);
        }

        tokio::fs::remove_dir_all(root).await.unwrap();
    }
}

