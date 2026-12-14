use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct PlaybackStatus {
    pub playing: bool,
    pub track_id: Option<i64>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub position: f64,
    pub duration: f64,
    pub volume: f64,
    pub queue_length: usize,
}
pub struct ApiState {
    playback: Mutex<(PlaybackStatus, u64)>,
}
#[tauri::command]
pub fn update_playback_status(
    state: State<'_, ApiState>,
    status: PlaybackStatus,
) -> Result<(), String> {
    if !status.position.is_finite()
        || status.position < 0.0
        || !status.duration.is_finite()
        || status.duration < 0.0
        || !status.volume.is_finite()
        || !(0.0..=1.0).contains(&status.volume)
    {
        return Err("Estado de reproducción inválido".into());
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs();
    *state.playback.lock().map_err(|e| e.to_string())? = (status, now);
    Ok(())
}
fn origin_allowed(origin: &str) -> bool {
    matches!(
        origin,
        "tauri://localhost"
            | "http://tauri.localhost"
            | "https://tauri.localhost"
            | "http://localhost:1420"
            | "http://127.0.0.1:1420"
            | "http://localhost:5173"
            | "http://127.0.0.1:5173"
    )
}
fn host_allowed(host: &str) -> bool {
    matches!(host, "127.0.0.1:4040" | "localhost:4040" | "[::1]:4040")
}
fn cors(origin: Option<&str>) -> String {
    origin.filter(|o| origin_allowed(o)).map(|o| format!("Access-Control-Allow-Origin: {o}\r\nVary: Origin\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges\r\n")).unwrap_or_default()
}
async fn response(socket: &mut TcpStream, status: &str, body: &Value, origin: Option<&str>) {
    let body = body.to_string();
    let header = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n{}Content-Length: {}\r\n\r\n{body}", cors(origin), body.len());
    let _ = socket.write_all(header.as_bytes()).await;
}
/// Parse a single HTTP byte range, including suffix ranges; reject malformed/unsatisfiable input.
fn parse_range(spec: &str, size: u64) -> Result<(u64, u64), ()> {
    if size == 0 {
        return Err(());
    }
    let spec = spec.strip_prefix("bytes=").ok_or(())?;
    if spec.contains(',') {
        return Err(());
    }
    let (start, end) = spec.split_once('-').ok_or(())?;
    if start.is_empty() {
        let suffix: u64 = end.parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        return Ok((size.saturating_sub(suffix), size - 1));
    }
    let start: u64 = start.parse().map_err(|_| ())?;
    if start >= size {
        return Err(());
    }
    let end = if end.is_empty() {
        size - 1
    } else {
        end.parse::<u64>().map_err(|_| ())?.min(size - 1)
    };
    if end < start {
        return Err(());
    }
    Ok((start, end))
}
fn registered_file(app: &AppHandle, raw: &str, cover: bool) -> Result<std::path::PathBuf, String> {
    let state = app.state::<crate::AppState>();
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let sql = if cover {
        "SELECT EXISTS(SELECT 1 FROM tracks WHERE cover_path=?1)"
    } else {
        "SELECT EXISTS(SELECT 1 FROM tracks WHERE path=?1)"
    };
    let found: bool = db
        .conn
        .query_row(sql, [raw], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if !found {
        return Err("Archivo fuera de biblioteca".into());
    }
    let path = std::path::Path::new(raw);
    let info = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || info.file_type().is_symlink() {
        return Err("Archivo inválido".into());
    }
    let canonical = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    // Scanner and cover cache register canonical absolute paths. Reject later symlink substitutions.
    if canonical != path {
        return Err("La ruta registrada ha cambiado".into());
    }
    Ok(canonical)
}
async fn stream_file(
    socket: &mut TcpStream,
    app: &AppHandle,
    raw: &str,
    cover: bool,
    range: Option<&str>,
    origin: Option<&str>,
    head: bool,
) {
    let path = match registered_file(app, raw, cover) {
        Ok(path) => path,
        Err(_) => {
            response(
                socket,
                "404 Not Found",
                &json!({"error":"Archivo no registrado o no disponible"}),
                origin,
            )
            .await;
            return;
        }
    };
    let mut file = match File::open(&path).await {
        Ok(file) => file,
        Err(_) => {
            response(
                socket,
                "404 Not Found",
                &json!({"error":"Archivo no disponible"}),
                origin,
            )
            .await;
            return;
        }
    };
    let size = match file.metadata().await {
        Ok(info) => info.len(),
        Err(_) => return,
    };
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "aif" | "aiff" => "audio/aiff",
        "wma" => "audio/x-ms-wma",
        "webm" => "audio/webm",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    };
    let (start, length, range_line, status) = if let Some(range) = range {
        match parse_range(range, size) {
            Ok((start, end)) => (
                start,
                end - start + 1,
                format!("Content-Range: bytes {start}-{end}/{size}\r\n"),
                "206 Partial Content",
            ),
            Err(_) => {
                let header = format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nConnection: close\r\n{}\r\n", cors(origin));
                let _ = socket.write_all(header.as_bytes()).await;
                return;
            }
        }
    } else {
        (0, size, String::new(), "200 OK")
    };
    let header = format!("HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {length}\r\n{range_line}{}Connection: close\r\nX-Content-Type-Options: nosniff\r\n\r\n", cors(origin));
    if socket.write_all(header.as_bytes()).await.is_err() || head {
        return;
    }
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return;
    }
    let mut remaining = length;
    let mut buffer = [0; 65536];
    while remaining > 0 {
        let limit = remaining.min(buffer.len() as u64) as usize;
        match file.read(&mut buffer[..limit]).await {
            Ok(0) | Err(_) => break,
            Ok(count) => {
                if socket.write_all(&buffer[..count]).await.is_err() {
                    break;
                }
                remaining -= count as u64;
            }
        }
    }
}
fn command(
    path: &str,
    params: &std::collections::HashMap<String, String>,
) -> Result<Value, String> {
    let action = match path {
        "/api/player/play" => "play",
        "/api/player/pause" => "pause",
        "/api/player/toggle" => "toggle",
        "/api/player/next" => "next",
        "/api/player/previous" | "/api/player/prev" => "previous",
        "/api/player/shuffle" => "shuffle",
        "/api/player/volume" => "volume",
        "/api/player/seek" => "seek",
        "/api/player/search-and-play" => "search_play",
        _ => return Err("Comando desconocido".into()),
    };
    let mut payload = json!({"action":action});
    if action == "volume" || action == "seek" {
        let name = if action == "volume" {
            "value"
        } else {
            "seconds"
        };
        let value: f64 = params
            .get(name)
            .ok_or("Falta el parámetro numérico")?
            .parse()
            .map_err(|_| "Parámetro numérico inválido")?;
        if !value.is_finite() || value < 0.0 || (action == "volume" && value > 1.0) {
            return Err("Parámetro fuera de rango".into());
        }
        payload[name] = json!(value);
    }
    if action == "search_play" {
        let query = params
            .get("query")
            .filter(|q| !q.trim().is_empty() && q.len() <= 500)
            .ok_or("Búsqueda vacía o demasiado larga")?;
        payload["query"] = json!(query);
    }
    Ok(payload)
}
async fn handle(mut socket: TcpStream, app: AppHandle) {
    // One bounded request per connection; fragmented TCP headers must be read completely.
    let mut buffer = Vec::new();
    loop {
        let mut chunk = [0; 2048];
        let count =
            match tokio::time::timeout(std::time::Duration::from_secs(5), socket.read(&mut chunk))
                .await
            {
                Ok(Ok(count)) if count > 0 => count,
                _ => return,
            };
        buffer.extend_from_slice(&chunk[..count]);
        if buffer.len() > 16_384 {
            response(
                &mut socket,
                "431 Request Header Fields Too Large",
                &json!({"error":"Cabeceras demasiado grandes"}),
                None,
            )
            .await;
            return;
        }
        if buffer.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let request = match std::str::from_utf8(&buffer) {
        Ok(s) => s,
        Err(_) => return,
    };
    let mut lines = request.split("\r\n");
    let parts: Vec<_> = lines
        .next()
        .unwrap_or_default()
        .split_whitespace()
        .collect();
    if parts.len() != 3 {
        return;
    }
    let (method, uri) = (parts[0], parts[1]);
    let headers: std::collections::HashMap<_, _> = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .map(|(key, value)| (key.to_ascii_lowercase(), value.trim()))
        .collect();
    let origin = headers.get("origin").copied();
    if !headers.get("host").is_some_and(|host| host_allowed(host))
        || origin.is_some_and(|o| !origin_allowed(o))
    {
        response(
            &mut socket,
            "403 Forbidden",
            &json!({"error":"Origen no autorizado"}),
            None,
        )
        .await;
        return;
    }
    // Browser CSRF without an Origin header is not a trusted assistant command.
    if method == "POST"
        && headers
            .get("sec-fetch-site")
            .is_some_and(|v| **v != *"same-origin")
        && origin.is_none()
    {
        response(
            &mut socket,
            "403 Forbidden",
            &json!({"error":"Origen requerido"}),
            None,
        )
        .await;
        return;
    }
    if method == "OPTIONS" {
        let header = format!("HTTP/1.1 204 No Content\r\n{}Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Range\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", cors(origin));
        let _ = socket.write_all(header.as_bytes()).await;
        return;
    }
    let (path, query) = uri.split_once('?').unwrap_or((uri, ""));
    let params: std::collections::HashMap<String, String> =
        url::form_urlencoded::parse(query.as_bytes())
            .into_owned()
            .collect();
    match (method, path) {
        ("GET", "/api/status") => {
            let state = app.state::<ApiState>();
            let snapshot = state.playback.lock().ok().map(|snapshot| snapshot.clone());
            let (player, updated_at) = snapshot.unwrap_or_default();
            response(&mut socket, "200 OK", &json!({"status":"ok","app":"Musync","version":env!("CARGO_PKG_VERSION"),"player":player,"updated_at":updated_at,"command_support":["play","pause","toggle","next","previous","shuffle","volume","seek","search-and-play"],"voice_input":"external_assistant"}), origin).await;
        }
        ("GET" | "HEAD", "/api/stream" | "/api/cover") => {
            if let Some(raw) = params.get("path") {
                stream_file(
                    &mut socket,
                    &app,
                    raw,
                    path == "/api/cover",
                    headers.get("range").copied(),
                    origin,
                    method == "HEAD",
                )
                .await;
            } else {
                response(
                    &mut socket,
                    "400 Bad Request",
                    &json!({"error":"Falta path"}),
                    origin,
                )
                .await;
            }
        }
        ("POST", _) if path.starts_with("/api/player/") => match command(path, &params) {
            Ok(payload) => match app.emit("remote_command", &payload) {
                Ok(_) => {
                    response(
                        &mut socket,
                        "202 Accepted",
                        &json!({"status":"accepted","command":payload}),
                        origin,
                    )
                    .await
                }
                Err(_) => {
                    response(
                        &mut socket,
                        "503 Service Unavailable",
                        &json!({"error":"No se pudo enviar el comando"}),
                        origin,
                    )
                    .await
                }
            },
            Err(error) => {
                response(
                    &mut socket,
                    "400 Bad Request",
                    &json!({"error":error}),
                    origin,
                )
                .await
            }
        },
        _ => {
            response(
                &mut socket,
                "404 Not Found",
                &json!({"error":"Endpoint no encontrado"}),
                origin,
            )
            .await
        }
    }
}
pub fn start_api_server(app: AppHandle) {
    app.manage(ApiState {
        playback: Mutex::new((PlaybackStatus::default(), 0)),
    });
    std::thread::spawn(move || {
        let runtime = match tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
        {
            Ok(runtime) => runtime,
            Err(error) => {
                eprintln!("[Musync API] {error}");
                return;
            }
        };
        runtime.block_on(async move {
            let listener = match TcpListener::bind("127.0.0.1:4040").await {
                Ok(listener) => listener,
                Err(error) => {
                    eprintln!("[Musync API] Puerto 4040 no disponible: {error}");
                    return;
                }
            };
            let limit = Arc::new(tokio::sync::Semaphore::new(32));
            loop {
                if let Ok((socket, _)) = listener.accept().await {
                    let Ok(permit) = limit.clone().try_acquire_owned() else {
                        continue;
                    };
                    let app = app.clone();
                    tokio::spawn(async move {
                        let _permit = permit;
                        handle(socket, app).await;
                    });
                }
            }
        });
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges_support_seek_suffix_and_clamp_but_reject_overflow() {
        assert_eq!(parse_range("bytes=20-", 100), Ok((20, 99)));
        assert_eq!(parse_range("bytes=-15", 100), Ok((85, 99)));
        assert_eq!(parse_range("bytes=0-9999", 100), Ok((0, 99)));
        for range in [
            "bytes=100-",
            "bytes=40-20",
            "bytes=-0",
            "bytes=a-b",
            "bytes=1-2,4-5",
            "bytes=18446744073709551615-",
        ] {
            assert!(parse_range(range, 100).is_err(), "{range}");
        }
        assert!(parse_range("bytes=0-", 0).is_err());
    }
    #[test]
    fn origins_and_dns_rebinding_hosts_are_restricted() {
        assert!(origin_allowed("http://localhost:1420"));
        assert!(!origin_allowed("https://evil.example"));
        assert!(!origin_allowed("http://localhost:1420.evil.example"));
        assert!(host_allowed("127.0.0.1:4040"));
        assert!(!host_allowed("attacker.example:4040"));
    }
    #[test]
    fn commands_reject_nonfinite_volume_and_encode_search_as_json() {
        for value in ["NaN", "inf", "-1", "1.1"] {
            assert!(command(
                "/api/player/volume",
                &[("value".into(), value.into())].into()
            )
            .is_err());
        }
        let query = "title \"quoted\" & artist";
        let result = command(
            "/api/player/search-and-play",
            &[("query".into(), query.into())].into(),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&result.to_string()).unwrap()["query"],
            query
        );
    }
}
