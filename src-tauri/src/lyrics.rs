use crate::{db::Track, AppState};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct LrcLibResponse {
    track_name: String,
    artist_name: String,
    album_name: Option<String>,
    duration: Option<f64>,
    #[serde(default)]
    instrumental: bool,
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LyricsStatus {
    Found,
    NotFound,
    Unavailable,
    MissingMetadata,
    Instrumental,
}
#[derive(Serialize, Debug)]
pub struct LyricsLookup {
    pub status: LyricsStatus,
    pub lyrics: Option<String>,
}
impl LyricsLookup {
    fn empty(status: LyricsStatus) -> Self {
        Self {
            status,
            lyrics: None,
        }
    }
}
fn normalized(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
pub fn has_lyrics(track: &Track) -> bool {
    track
        .lyrics
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
}
pub fn same_identity(left: &Track, right: &Track) -> bool {
    left.title == right.title
        && left.artist == right.artist
        && left.album == right.album
        && left.duration == right.duration
}
fn select_lyrics(
    data: LrcLibResponse,
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration: Option<i64>,
) -> LyricsLookup {
    // Do not attach lyrics from another recording when a provider returns a loose match.
    let matches = normalized(&data.artist_name) == normalized(artist)
        && normalized(&data.track_name) == normalized(title)
        && duration.filter(|value| *value > 0).is_none_or(|duration| {
            data.duration
                .is_some_and(|value| value.is_finite() && (value - duration as f64).abs() <= 2.0)
        })
        && (duration.is_some_and(|value| value > 0)
            || album
                .filter(|value| !value.trim().is_empty())
                .is_none_or(|album| {
                    data.album_name
                        .as_deref()
                        .is_some_and(|value| normalized(value) == normalized(album))
                }));
    if !matches {
        return LyricsLookup::empty(LyricsStatus::NotFound);
    }
    if data.instrumental {
        return LyricsLookup::empty(LyricsStatus::Instrumental);
    }
    let lyrics = data
        .synced_lyrics
        .filter(|s| !s.trim().is_empty() && s.len() <= 200_000)
        .or_else(|| {
            data.plain_lyrics
                .filter(|s| !s.trim().is_empty() && s.len() <= 200_000)
        });
    match lyrics {
        Some(lyrics) => LyricsLookup {
            status: LyricsStatus::Found,
            lyrics: Some(lyrics),
        },
        None => LyricsLookup::empty(LyricsStatus::NotFound),
    }
}
async fn lookup_at(
    client: &Client,
    endpoint: &str,
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration: Option<i64>,
) -> LyricsLookup {
    let artist = artist.trim();
    let title = title.trim();
    if artist.is_empty()
        || title.is_empty()
        || artist.len() > 2000
        || title.len() > 2000
        || album.is_some_and(|value| value.len() > 2000)
    {
        return LyricsLookup::empty(LyricsStatus::MissingMetadata);
    }
    let mut params = vec![
        ("artist_name", artist.to_owned()),
        ("track_name", title.to_owned()),
    ];
    if let Some(album) = album.map(str::trim).filter(|value| !value.is_empty()) {
        params.push(("album_name", album.to_owned()));
    }
    if let Some(duration) = duration.filter(|value| *value > 0) {
        params.push(("duration", duration.to_string()));
    }
    let Ok(mut response) = client.get(endpoint).query(&params).send().await else {
        return LyricsLookup::empty(LyricsStatus::Unavailable);
    };
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return LyricsLookup::empty(LyricsStatus::NotFound);
    }
    if !response.status().is_success() {
        return LyricsLookup::empty(LyricsStatus::Unavailable);
    }
    const MAX_RESPONSE: usize = 512 * 1024;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE as u64)
    {
        return LyricsLookup::empty(LyricsStatus::Unavailable);
    }
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if bytes.len() + chunk.len() <= MAX_RESPONSE => {
                bytes.extend_from_slice(&chunk)
            }
            Ok(None) => break,
            _ => return LyricsLookup::empty(LyricsStatus::Unavailable),
        }
    }
    match serde_json::from_slice(&bytes) {
        Ok(data) => select_lyrics(data, artist, title, album, duration),
        Err(_) => LyricsLookup::empty(LyricsStatus::Unavailable),
    }
}
pub async fn lookup_lyrics(
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration: Option<i64>,
) -> LyricsLookup {
    let Ok(client) = Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!(
            "Musync/",
            env!("CARGO_PKG_VERSION"),
            " (local music player)"
        ))
        .build()
    else {
        return LyricsLookup::empty(LyricsStatus::Unavailable);
    };
    lookup_at(
        &client,
        "https://lrclib.net/api/get",
        artist,
        title,
        album,
        duration,
    )
    .await
}
pub async fn lookup_track(track: &Track) -> LyricsLookup {
    lookup_lyrics(
        track.artist.as_deref().unwrap_or(""),
        track.title.as_deref().unwrap_or(""),
        track.album.as_deref(),
        track.duration,
    )
    .await
}

/// Read-only lookup used by the editor. Lyrics remain a draft until Save is pressed.
#[tauri::command]
pub async fn preview_track_lyrics(
    artist: String,
    title: String,
    album: Option<String>,
    duration: Option<i64>,
) -> LyricsLookup {
    lookup_lyrics(&artist, &title, album.as_deref(), duration).await
}

fn merge_missing_lyrics(current: &mut Track, original: &Track, lyrics: Option<String>) -> bool {
    if has_lyrics(current) || !same_identity(current, original) {
        return false;
    }
    if let Some(lyrics) = lyrics.filter(|value| !value.trim().is_empty()) {
        current.lyrics = Some(lyrics);
        true
    } else {
        false
    }
}
async fn update_lyrics(
    app: &tauri::AppHandle,
    state: &AppState,
    track_id: i64,
) -> Result<bool, String> {
    let track = state
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .get_track(track_id)
        .map_err(|e| e.to_string())?;
    if has_lyrics(&track) {
        return Ok(false);
    }
    let lookup = lookup_track(&track).await;
    // Re-read after the network request to preserve edits made while it was running.
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let mut current = db.get_track(track_id).map_err(|e| e.to_string())?;
    let changed = merge_missing_lyrics(&mut current, &track, lookup.lyrics);
    if changed {
        db.save_metadata(&current).map_err(|e| e.to_string())?;
        crate::metadata_sync::publish_or_notify(app, &db, &current);
    }
    Ok(changed)
}

#[tauri::command]
pub async fn fetch_track_lyrics(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<bool, String> {
    let found = update_lyrics(&app, &state, track_id).await?;
    if found {
        app.emit("library_updated", ()).map_err(|e| e.to_string())?;
    }
    Ok(found)
}
#[tauri::command]
pub async fn fetch_missing_lyrics(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let tracks = state
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .get_all_tracks()
        .map_err(|e| e.to_string())?;
    let mut count = 0;
    for track in tracks.into_iter().filter(|track| !has_lyrics(track)) {
        if update_lyrics(&app, &state, track.id).await? {
            count += 1;
            app.emit("lyrics_progress", count)
                .map_err(|e| e.to_string())?;
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    app.emit("library_updated", ()).map_err(|e| e.to_string())?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn response() -> LrcLibResponse {
        serde_json::from_value(serde_json::json!({"trackName":"Song", "artistName":"Artist", "albumName":"Album", "duration":180.5, "syncedLyrics":"[00:01.00] Fixture lyric", "plainLyrics":"Fixture lyric"})).unwrap()
    }
    fn track() -> Track {
        serde_json::from_value(serde_json::json!({"id":1,"path":"fixture.mp3","title":"Song","artist":"Artist","album":"Album","year":null,"genre":null,"duration":180,"lyrics":null,"cover_path":null,"synced":false})).unwrap()
    }
    #[test]
    fn prefers_synchronized_falls_back_to_nonempty_plain_and_rejects_wrong_recording() {
        assert_eq!(
            select_lyrics(response(), "Artist", "Song", Some("Album"), Some(180))
                .lyrics
                .as_deref(),
            Some("[00:01.00] Fixture lyric")
        );
        let mut data = response();
        data.synced_lyrics = Some("  ".into());
        assert_eq!(
            select_lyrics(data, "Artist", "Song", Some("Album"), Some(180))
                .lyrics
                .as_deref(),
            Some("Fixture lyric")
        );
        assert_eq!(
            select_lyrics(response(), "Other Artist", "Song", None, Some(180)).status,
            LyricsStatus::NotFound
        );
        assert_eq!(
            select_lyrics(response(), "Artist", "Song live", None, Some(180)).status,
            LyricsStatus::NotFound
        );
        assert_eq!(
            select_lyrics(response(), "Artist", "Song", Some("Album"), Some(300)).status,
            LyricsStatus::NotFound
        );
        assert_eq!(
            select_lyrics(response(), "Artist", "Song", Some("Other Album"), None).status,
            LyricsStatus::NotFound
        );
        let mut data = response();
        data.instrumental = true;
        assert_eq!(
            select_lyrics(data, "Artist", "Song", None, Some(180)).status,
            LyricsStatus::Instrumental
        );
    }
    #[test]
    fn preserves_existing_lyrics_and_edits_made_during_lookup() {
        let original = track();
        let mut current = original.clone();
        current.lyrics = Some("My manual lyric".into());
        assert!(!merge_missing_lyrics(
            &mut current,
            &original,
            Some("Found".into())
        ));
        assert_eq!(current.lyrics.as_deref(), Some("My manual lyric"));
        current.lyrics = None;
        current.artist = Some("Changed".into());
        assert!(!merge_missing_lyrics(
            &mut current,
            &original,
            Some("Found".into())
        ));
        let mut current = original.clone();
        assert!(merge_missing_lyrics(
            &mut current,
            &original,
            Some("Found".into())
        ));
    }
    async fn fixture_lookup(status: &str, body: &str) -> (LyricsLookup, String) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/api/get", listener.local_addr().unwrap());
        let response = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = vec![0; 8192];
            let count = stream.read(&mut buf).await.unwrap();
            stream.write_all(response.as_bytes()).await.unwrap();
            String::from_utf8(buf[..count].to_vec()).unwrap()
        });
        let lookup = lookup_at(
            &Client::new(),
            &endpoint,
            "Artist",
            "Song",
            Some("Album"),
            Some(180),
        )
        .await;
        (lookup, server.await.unwrap())
    }
    #[tokio::test]
    async fn sends_full_identity_and_provider_failures_are_nonfatal() {
        let body = r#"{"trackName":"Song","artistName":"Artist","albumName":"Album","duration":180,"syncedLyrics":"[00:01] Fixture","plainLyrics":null}"#;
        let (found, request) = fixture_lookup("200 OK", body).await;
        assert_eq!(found.status, LyricsStatus::Found);
        for parameter in [
            "artist_name=Artist",
            "track_name=Song",
            "album_name=Album",
            "duration=180",
        ] {
            assert!(request.contains(parameter), "missing {parameter}");
        }
        assert_eq!(
            fixture_lookup("404 Not Found", "{}").await.0.status,
            LyricsStatus::NotFound
        );
        assert_eq!(
            fixture_lookup("503 Service Unavailable", "{}")
                .await
                .0
                .status,
            LyricsStatus::Unavailable
        );
        assert_eq!(
            fixture_lookup("200 OK", "not json").await.0.status,
            LyricsStatus::Unavailable
        );
    }
}
