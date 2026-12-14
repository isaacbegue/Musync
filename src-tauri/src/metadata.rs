use crate::{db::Track, AppState};
use base64::Engine;
use lofty::{
    config::WriteOptions,
    file::{AudioFile, TaggedFileExt},
    probe::Probe,
    tag::{Accessor, ItemKey, Tag},
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Emitter, State};

#[derive(Deserialize, Debug)]
pub struct ITunesResult {
    #[serde(rename = "trackId")]
    id: Option<i64>,
    #[serde(rename = "trackName")]
    track_name: Option<String>,
    #[serde(rename = "artistName")]
    artist_name: Option<String>,
    #[serde(rename = "collectionName")]
    collection_name: Option<String>,
    #[serde(rename = "primaryGenreName")]
    primary_genre_name: Option<String>,
    #[serde(rename = "releaseDate")]
    release_date: Option<String>,
    #[serde(rename = "artworkUrl100")]
    artwork_url: Option<String>,
    #[serde(rename = "trackViewUrl")]
    source_url: Option<String>,
    #[serde(rename = "trackTimeMillis")]
    duration_ms: Option<i64>,
}
#[derive(Deserialize)]
struct ITunesResponse {
    results: Vec<ITunesResult>,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct MetadataCandidate {
    pub id: i64,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<i32>,
    pub genre: Option<String>,
    pub artwork_url: Option<String>,
    pub source_url: Option<String>,
    pub duration: Option<i64>,
    #[serde(default = "default_country")]
    pub country: String,
}
impl ITunesResult {
    fn candidate(self) -> Option<MetadataCandidate> {
        Some(MetadataCandidate {
            id: self.id?,
            title: self.track_name,
            artist: self.artist_name,
            album: self.collection_name,
            year: self
                .release_date
                .as_ref()
                .and_then(|d| d.get(..4))
                .and_then(|d| d.parse().ok()),
            genre: self.primary_genre_name,
            artwork_url: self.artwork_url.filter(|url| cover_url_allowed(url)),
            source_url: self.source_url,
            duration: self.duration_ms.map(|duration| duration / 1000),
            country: default_country(),
        })
    }
}
#[derive(Deserialize)]
pub struct MetadataEdit {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<i32>,
    pub genre: Option<String>,
    pub lyrics: Option<String>,
}
fn clean_field(value: Option<String>, limit: usize) -> Result<Option<String>, String> {
    match value {
        Some(v) if v.len() > limit => Err(format!("El campo supera {limit} caracteres")),
        Some(v) => Ok((!v.trim().is_empty()).then(|| v.trim().to_owned())),
        None => Ok(None),
    }
}
fn apply_edit(mut track: Track, edit: MetadataEdit) -> Result<Track, String> {
    if edit.year.is_some_and(|y| !(0..=9999).contains(&y)) {
        return Err("Año fuera de rango (0–9999)".into());
    }
    track.title = clean_field(edit.title, 2000)?;
    track.artist = clean_field(edit.artist, 2000)?;
    track.album = clean_field(edit.album, 2000)?;
    track.genre = clean_field(edit.genre, 2000)?;
    track.lyrics = clean_field(edit.lyrics, 200_000)?;
    track.year = edit.year;
    Ok(track)
}
#[tauri::command]
pub async fn save_track_metadata(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
    metadata: MetadataEdit,
    write_to_file: Option<bool>,
    candidate_id: Option<i64>,
    candidate_country: Option<String>,
    cover_path: Option<String>,
) -> Result<Track, String> {
    // The editor stages metadata/lyrics locally. Fetch only the trusted artwork when
    // the user explicitly saves a selected candidate, keeping manual field edits.
    let cover = if let Some(path) = cover_path {
        Some(
            validate_cached_cover(&path, &crate::resolve_app_data_dir(&app))?
                .to_string_lossy()
                .into_owned(),
        )
    } else if let Some(id) = candidate_id {
        let candidate = candidate_by_id(id, candidate_country.as_deref()).await?;
        match candidate.artwork_url {
            Some(url) => download_cover_art(&url, &crate::resolve_app_data_dir(&app)).await,
            None => None,
        }
    } else {
        None
    };
    let db = state.db.clone();
    let backups_dir = crate::resolve_app_data_dir(&app).join("metadata-backups");
    tauri::async_runtime::spawn_blocking(move || {
        let db = db.lock().map_err(|e| e.to_string())?;
        let old_track = db.get_track(track_id).map_err(|e| e.to_string())?;
        let mut track = apply_edit(old_track.clone(), metadata)?;
        track.cover_path = cover.or(track.cover_path);
        let transaction = db.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        db.save_metadata(&track).map_err(|e| e.to_string())?;
        let backup = if write_to_file.unwrap_or(false) { Some(write_file_metadata(&track, &backups_dir)?) } else { None };
        transaction.commit().map_err(|e| match &backup {
            Some(path) => format!("Las etiquetas del archivo se guardaron, pero la biblioteca no pudo actualizarse: {e}. Copia original: {}", path.display()),
            None => e.to_string(),
        })?;
        crate::metadata_sync::publish_or_notify(&app, &db, &track);
        crate::devices::propagate_track_edit(&app, &db, &old_track, &track);
        if let Some(path) = backup { let _ = app.emit("metadata_file_saved", serde_json::json!({"track_id":track.id,"backup_path":path})); }
        let _ = app.emit("library_updated", ());
        Ok(track)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn rename_track_file(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
    new_filename: String,
) -> Result<Track, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let db = db.lock().map_err(|e| e.to_string())?;
        let track = db.get_track(track_id).map_err(|e| e.to_string())?;
        let old_path = PathBuf::from(&track.path);
        if !old_path.is_file() {
            return Err("El archivo de audio original no existe en el disco".into());
        }
        let parent = old_path.parent().ok_or("No se encontró el directorio contenedor")?;
        let old_filename = old_path.file_name().ok_or("Ruta sin nombre")?.to_string_lossy().into_owned();

        let trimmed = new_filename.trim();
        if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
            return Err("El nombre de archivo no es válido".into());
        }
        if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
            return Err("El nombre de archivo no puede contener barras ni caracteres inválidos".into());
        }

        let orig_ext = old_path.extension().and_then(|e| e.to_str()).unwrap_or("mp3");
        let has_ext = trimmed.to_lowercase().ends_with(&format!(".{}", orig_ext.to_lowercase()));
        let final_filename = if has_ext {
            trimmed.to_string()
        } else {
            format!("{trimmed}.{orig_ext}")
        };

        if final_filename == old_filename {
            return Ok(track);
        }

        let new_path = parent.join(&final_filename);
        if new_path.exists() {
            return Err(format!("Ya existe un archivo con el nombre '{final_filename}' en esa carpeta"));
        }

        fs::rename(&old_path, &new_path).map_err(|e| format!("Error al renombrar el archivo: {e}"))?;

        if let Ok(old_sidecar) = crate::metadata_sync::sidecar(&old_path) {
            if old_sidecar.is_file() {
                if let Ok(new_sidecar) = crate::metadata_sync::sidecar(&new_path) {
                    let _ = fs::rename(&old_sidecar, &new_sidecar);
                }
            }
        }

        let new_path_str = new_path.to_string_lossy().into_owned();
        db.update_track_path(track_id, &new_path_str).map_err(|e| e.to_string())?;

        let mut updated_track = track.clone();
        updated_track.path = new_path_str;

        crate::devices::propagate_track_edit(&app, &db, &track, &updated_track);

        let _ = app.emit("library_updated", ());
        Ok(updated_track)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn validated_source(raw: &str) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || info.file_type().is_symlink() || !crate::scanner::is_audio_file(path) {
        return Err("Sólo se pueden escribir etiquetas de archivos de audio regulares".into());
    }
    let canonical = fs::canonicalize(path).map_err(|e| e.to_string())?;
    if canonical != path {
        return Err("La ruta registrada ha cambiado; vuelve a analizar la carpeta".into());
    }
    Ok(canonical)
}

fn file_identity(path: &Path) -> Result<(u64, String), String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut digest = md5::Context::new();
    let mut count = 0u64;
    let mut buffer = [0u8; 65536];
    loop {
        let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        count += read as u64;
        digest.consume(&buffer[..read]);
    }
    Ok((count, format!("{:x}", digest.compute())))
}

fn exclusive_copy(source: &Path, target: &Path) -> Result<(), String> {
    let mut input = fs::File::open(source).map_err(|e| e.to_string())?;
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|e| e.to_string())?;
    let result = std::io::copy(&mut input, &mut output)
        .and_then(|_| output.flush())
        .and_then(|_| output.sync_all());
    if let Err(error) = result {
        drop(output);
        let _ = fs::remove_file(target);
        return Err(error.to_string());
    }
    Ok(())
}

fn update_file_tag(tag: &mut Tag, track: &Track) {
    match &track.title {
        Some(value) => tag.set_title(value.clone()),
        None => tag.remove_title(),
    }
    match &track.artist {
        Some(value) => tag.set_artist(value.clone()),
        None => tag.remove_artist(),
    }
    match &track.album {
        Some(value) => tag.set_album(value.clone()),
        None => tag.remove_album(),
    }
    match &track.genre {
        Some(value) => tag.set_genre(value.clone()),
        None => tag.remove_genre(),
    }
    match track.year {
        Some(value) => tag.set_year(value as u32),
        None => tag.remove_year(),
    }
    tag.remove_key(&ItemKey::Lyrics);
    if let Some(value) = &track.lyrics {
        tag.insert_text(ItemKey::Lyrics, value.clone());
    }
}

fn tags_match(tag: &Tag, track: &Track) -> bool {
    tag.title().as_deref() == track.title.as_deref()
        && tag.artist().as_deref() == track.artist.as_deref()
        && tag.album().as_deref() == track.album.as_deref()
        && tag.genre().as_deref() == track.genre.as_deref()
        && tag.year() == track.year.map(|year| year as u32)
        && tag.get_string(&ItemKey::Lyrics) == track.lyrics.as_deref()
}

/// Stage an edit beside the source, keeping a verified original in app data.
/// A failed tag writer never touches the source; changes observed before commit
/// abort the replacement, including substituted parent-directory symlinks.
fn write_file_metadata(track: &Track, backups_dir: &Path) -> Result<PathBuf, String> {
    let source = validated_source(&track.path)?;
    let original_info = fs::metadata(&source).map_err(|e| e.to_string())?;
    let identity = file_identity(&source)?;
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let key = format!("{}-{}-{nonce}", track.id, std::process::id());
    fs::create_dir_all(backups_dir)
        .map_err(|e| format!("No se puede crear la carpeta de copias: {e}"))?;
    let backup = backups_dir.join(format!(
        "{key}.{}.bak",
        source.extension().unwrap_or_default().to_string_lossy()
    ));
    exclusive_copy(&source, &backup)
        .map_err(|e| format!("No se pudo guardar la copia original: {e}"))?;
    if file_identity(&backup)? != identity {
        return Err(
            "El archivo cambió mientras se creaba la copia; no se modificó el original".into(),
        );
    }
    let temporary = source
        .parent()
        .ok_or("Archivo sin carpeta")?
        .join(format!(".musync-tags-{key}.tmp"));
    exclusive_copy(&backup, &temporary)
        .map_err(|e| format!("No se puede preparar la edición: {e}"))?;
    let result = (|| {
        let mut tagged = Probe::open(&temporary)
            .map_err(|e| e.to_string())?
            .guess_file_type()
            .map_err(|e| e.to_string())?
            .read()
            .map_err(|e| format!("Este formato no permite editar etiquetas: {e}"))?;
        let original_properties = (
            tagged.properties().duration(),
            tagged.properties().sample_rate(),
            tagged.properties().channels(),
        );
        let primary_type = tagged.primary_tag_type();
        if tagged.primary_tag().is_none() {
            tagged.insert_tag(Tag::new(primary_type));
        }
        let types: Vec<_> = tagged.tags().iter().map(Tag::tag_type).collect();
        for tag_type in types {
            if let Some(tag) = tagged.tag_mut(tag_type) {
                update_file_tag(tag, track);
            }
        }
        tagged
            .save_to_path(&temporary, WriteOptions::default())
            .map_err(|e| format!("No se pudieron guardar las etiquetas de este formato: {e}"))?;
        let verified = Probe::open(&temporary)
            .map_err(|e| e.to_string())?
            .guess_file_type()
            .map_err(|e| e.to_string())?
            .read()
            .map_err(|e| format!("No se pudo verificar el archivo editado: {e}"))?;
        let properties = (
            verified.properties().duration(),
            verified.properties().sample_rate(),
            verified.properties().channels(),
        );
        let empty = track.title.is_none()
            && track.artist.is_none()
            && track.album.is_none()
            && track.genre.is_none()
            && track.year.is_none()
            && track.lyrics.is_none();
        if original_properties != properties
            || !verified
                .primary_tag()
                .map_or(empty, |tag| tags_match(tag, track))
        {
            return Err(
                "El formato no conservó todos los datos solicitados; el original permanece intacto"
                    .into(),
            );
        }
        fs::set_permissions(&temporary, original_info.permissions()).map_err(|e| e.to_string())?;
        fs::OpenOptions::new()
            .write(true)
            .open(&temporary)
            .and_then(|file| file.sync_all())
            .map_err(|e| e.to_string())?;
        commit_metadata_copy(
            &source,
            &temporary,
            &identity,
            original_info.modified().ok(),
        )?;
        Ok(())
    })();
    if temporary.exists() {
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(|e: String| format!("{e}. Copia original: {}", backup.display()))?;
    Ok(backup)
}

fn commit_metadata_copy(
    source: &Path,
    temporary: &Path,
    original_identity: &(u64, String),
    modified: Option<std::time::SystemTime>,
) -> Result<(), String> {
    validated_source(source.to_str().ok_or("Ruta inválida")?)?;
    let current_info = fs::metadata(source).map_err(|e| e.to_string())?;
    if current_info.modified().ok() != modified || &file_identity(source)? != original_identity {
        return Err("Otra aplicación cambió el archivo durante la edición; no se reemplazó".into());
    }
    fs::rename(temporary, source).map_err(|e| {
        format!("No se pudo reemplazar el archivo; cierra otros programas que lo estén usando: {e}")
    })
}
fn client() -> Result<Client, String> {
    Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("Musync/0.1 metadata lookup")
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|e| e.to_string())
}
async fn itunes(url: &str, params: &[(&str, &str)]) -> Result<Vec<MetadataCandidate>, String> {
    let response = client()?
        .get(url)
        .query(params)
        .send()
        .await
        .map_err(|e| format!("Error de red: {e}"))?
        .error_for_status()
        .map_err(|e| format!("El proveedor no está disponible: {e}"))?;
    let data: ITunesResponse = response
        .json()
        .await
        .map_err(|e| format!("Respuesta de metadatos inválida: {e}"))?;
    Ok(data
        .results
        .into_iter()
        .filter_map(ITunesResult::candidate)
        .collect())
}
fn default_country() -> String {
    "US".into()
}
fn validated_country(country: Option<&str>) -> Result<String, String> {
    let country = country.unwrap_or("US").to_ascii_uppercase();
    if ["US", "MX", "ES", "GB"].contains(&country.as_str()) {
        Ok(country)
    } else {
        Err("Selecciona un catálogo disponible".into())
    }
}
fn candidate_score(
    candidate: &MetadataCandidate,
    title: Option<&str>,
    artist: Option<&str>,
    album: Option<&str>,
    duration: Option<i64>,
) -> i64 {
    let mut score = 0;
    for (expected, actual, weight) in [
        (title, candidate.title.as_deref(), 1000),
        (artist, candidate.artist.as_deref(), 1000),
        (album, candidate.album.as_deref(), 200),
    ] {
        if let (Some(expected), Some(actual)) =
            (expected.filter(|text| !text.trim().is_empty()), actual)
        {
            let expected = normalized(expected);
            let actual = normalized(actual);
            if expected == actual {
                score += weight;
            } else if actual.contains(&expected) || expected.contains(&actual) {
                score += weight / 4;
            }
        }
    }
    if let (Some(expected), Some(actual)) = (duration, candidate.duration) {
        if (expected - actual).abs() <= 2 {
            score += 100;
        }
    }
    score
}
fn rank_candidates(
    mut candidates: Vec<MetadataCandidate>,
    title: Option<&str>,
    artist: Option<&str>,
    album: Option<&str>,
    duration: Option<i64>,
) -> Vec<MetadataCandidate> {
    candidates.sort_by_key(|candidate| {
        std::cmp::Reverse(candidate_score(candidate, title, artist, album, duration))
    });
    candidates.truncate(24);
    candidates
}
#[tauri::command]
pub async fn search_track_metadata(
    query: String,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    duration: Option<i64>,
    country: Option<String>,
) -> Result<Vec<MetadataCandidate>, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > 500 {
        return Err("Escribe una búsqueda de 1 a 500 caracteres".into());
    }
    for text in [title.as_deref(), artist.as_deref(), album.as_deref()]
        .into_iter()
        .flatten()
    {
        if text.len() > 2000 {
            return Err("Los campos de búsqueda son demasiado largos".into());
        }
    }
    let country = validated_country(country.as_deref())?;
    let mut candidates = itunes(
        "https://itunes.apple.com/search",
        &[
            ("term", query),
            ("entity", "song"),
            ("media", "music"),
            ("limit", "200"),
            ("country", &country),
            ("explicit", "Yes"),
        ],
    )
    .await?;
    for candidate in &mut candidates {
        candidate.country = country.clone();
    }
    Ok(rank_candidates(
        candidates,
        title.as_deref(),
        artist.as_deref(),
        album.as_deref(),
        duration,
    ))
}

const MAX_IMPORTED_COVER: usize = 10 * 1024 * 1024;
fn validated_image_format(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.is_empty() || bytes.len() > MAX_IMPORTED_COVER {
        return Err("La portada debe ocupar entre 1 byte y 10 MB".into());
    }
    let format = image::guess_format(bytes)
        .map_err(|_| "El archivo no es una imagen JPG, PNG o WebP válida")?;
    let extension = match format {
        image::ImageFormat::Jpeg => "jpg",
        image::ImageFormat::Png => "png",
        image::ImageFormat::WebP => "webp",
        _ => return Err("Elige una imagen JPG, PNG o WebP".into()),
    };
    let dimensions = image::ImageReader::with_format(std::io::Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| "La imagen está dañada o incompleta")?;
    if dimensions.0 == 0
        || dimensions.1 == 0
        || dimensions.0 > 8192
        || dimensions.1 > 8192
        || u64::from(dimensions.0) * u64::from(dimensions.1) > 16_777_216
    {
        return Err(
            "La portada debe tener como máximo 16 megapíxeles y 8192 píxeles por lado".into(),
        );
    }
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|_| "La imagen está dañada, incompleta o excede los límites de memoria")?;
    Ok(extension)
}
fn store_prepared_cover(bytes: &[u8], app_data: &Path) -> Result<String, String> {
    let ext = validated_image_format(bytes)?;
    let directory = crate::cover_cache::directory(app_data)?;
    let path = directory.join(format!("{:x}.{ext}", md5::compute(bytes)));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut file) => {
            file.write_all(bytes).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let existing =
                validate_cached_cover(path.to_str().ok_or("Ruta de portada inválida")?, app_data)?;
            if fs::read(existing).map_err(|e| e.to_string())? != bytes {
                return Err("La caché de portada no coincide con la imagen seleccionada".into());
            }
        }
        Err(error) => return Err(error.to_string()),
    }
    Ok(path.to_string_lossy().into_owned())
}
fn validate_cached_cover(raw: &str, app_data: &Path) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    let directory = crate::cover_cache::directory(app_data)?;
    if !path.is_absolute() || path.parent() != Some(directory.as_path()) {
        return Err("La portada debe seleccionarse desde el editor".into());
    }
    let info =
        fs::symlink_metadata(path).map_err(|_| "La portada seleccionada ya no está disponible")?;
    if !info.is_file()
        || info.file_type().is_symlink()
        || info.len() > MAX_IMPORTED_COVER as u64
        || fs::canonicalize(path).ok().as_deref() != Some(path)
    {
        return Err("La portada seleccionada no es un archivo de caché válido".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_IMPORTED_COVER as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let extension = validated_image_format(&bytes)?;
    let expected = format!("{:x}.{extension}", md5::compute(&bytes));
    if path.file_name().and_then(|name| name.to_str()) != Some(expected.as_str()) {
        return Err("La portada seleccionada cambió. Vuelve a elegirla".into());
    }
    Ok(path.to_owned())
}
#[tauri::command]
pub async fn prepare_cover_art(app: AppHandle, data_base64: String) -> Result<String, String> {
    if data_base64.len() > ((MAX_IMPORTED_COVER + 2) / 3) * 4 {
        return Err("La portada supera los 10 MB".into());
    }
    let app_data = crate::resolve_app_data_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data_base64)
            .map_err(|_| "El contenido de la imagen no es válido")?;
        store_prepared_cover(&bytes, &app_data)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn cover_url_allowed(raw: &str) -> bool {
    url::Url::parse(raw).ok().is_some_and(|url| {
        url.scheme() == "https"
            && url
                .host_str()
                .is_some_and(|host| host.ends_with(".mzstatic.com"))
    })
}
pub async fn download_cover_art(url: &str, app_data: &Path) -> Option<String> {
    if !cover_url_allowed(url) {
        return None;
    }
    let url = url.replace("100x100bb.jpg", "600x600bb.jpg");
    // Do not allow provider artwork URLs to redirect to local network resources.
    let client = Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    let mut response = client.get(url).send().await.ok()?.error_for_status().ok()?;
    const MAX_COVER: usize = 10 * 1024 * 1024;
    if response
        .content_length()
        .is_some_and(|len| len > MAX_COVER as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > MAX_COVER {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "jpg"
    } else {
        return None;
    };
    let covers_dir = crate::cover_cache::directory(app_data).ok()?;
    let path = covers_dir.join(format!("{:x}.{ext}", md5::compute(&bytes)));
    fs::write(&path, bytes).ok()?;
    Some(path.to_string_lossy().into_owned())
}
async fn candidate_by_id(
    candidate_id: i64,
    country: Option<&str>,
) -> Result<MetadataCandidate, String> {
    if candidate_id <= 0 {
        return Err("Identificador de candidato inválido".into());
    }
    let country = validated_country(country)?;
    itunes(
        "https://itunes.apple.com/lookup",
        &[
            ("id", &candidate_id.to_string()),
            ("entity", "song"),
            ("country", &country),
        ],
    )
    .await?
    .into_iter()
    .find(|candidate| candidate.id == candidate_id)
    .ok_or_else(|| "No se encontró el candidato seleccionado".into())
}
fn select_candidate(mut track: Track, candidate: &MetadataCandidate) -> Track {
    track.title = candidate.title.clone().or(track.title);
    track.artist = candidate.artist.clone().or(track.artist);
    track.album = candidate.album.clone().or(track.album);
    track.year = candidate.year.or(track.year);
    track.genre = candidate.genre.clone().or(track.genre);
    track
}
#[tauri::command]
pub async fn apply_metadata_candidate(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
    candidate_id: i64,
) -> Result<Track, String> {
    let original = state
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .get_track(track_id)
        .map_err(|e| e.to_string())?;
    let candidate = candidate_by_id(candidate_id, None).await?;
    let selected = select_candidate(original.clone(), &candidate);
    let (cover, lyrics) = tokio::join!(
        async {
            match &candidate.artwork_url {
                Some(url) => download_cover_art(url, &crate::resolve_app_data_dir(&app)).await,
                None => None,
            }
        },
        async {
            if crate::lyrics::has_lyrics(&original) {
                None
            } else {
                crate::lyrics::lookup_track(&selected).await.lyrics
            }
        }
    );
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let current = db.get_track(track_id).map_err(|e| e.to_string())?;
    if !crate::lyrics::same_identity(&original, &current) {
        return Err(
            "La información cambió durante la búsqueda. Vuelve a seleccionar el candidato.".into(),
        );
    }
    let old_track = current.clone();
    let mut track = select_candidate(current, &candidate);
    track.cover_path = cover.or(track.cover_path);
    if !crate::lyrics::has_lyrics(&track) {
        track.lyrics = lyrics;
    }
    db.save_metadata(&track).map_err(|e| e.to_string())?;
    crate::metadata_sync::publish_or_notify(&app, &db, &track);
    crate::devices::propagate_track_edit(&app, &db, &old_track, &track);
    let _ = app.emit("library_updated", ());
    Ok(track)
}
fn query_for(track: &Track) -> String {
    format!(
        "{} {}",
        track.artist.as_deref().unwrap_or(""),
        track
            .title
            .as_deref()
            .unwrap_or_else(|| std::path::Path::new(&track.path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(""))
    )
    .trim()
    .to_owned()
}
fn remove_diacritics(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' | 'ã' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' => 'a',
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' => 'o',
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
            'ñ' | 'Ñ' => 'n',
            'ç' | 'Ç' => 'c',
            other => other,
        })
        .collect()
}
fn normalized(raw: &str) -> String {
    remove_diacritics(raw)
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
fn base_title(title: &str) -> &str {
    if let Some(idx) = title.find(['(', '[']) {
        title[..idx].trim()
    } else {
        title.trim()
    }
}
fn confident_match(track: &Track, candidate: &MetadataCandidate) -> bool {
    let t_title = track.title.as_deref().unwrap_or("");
    let c_title = candidate.title.as_deref().unwrap_or("");
    let t_artist = track.artist.as_deref().unwrap_or("");
    let c_artist = candidate.artist.as_deref().unwrap_or("");

    let norm_t_title = normalized(t_title);
    let norm_c_title = normalized(c_title);
    let norm_t_artist = normalized(t_artist);
    let norm_c_artist = normalized(c_artist);

    if norm_t_title.is_empty() || norm_c_title.is_empty() {
        return false;
    }

    let title_match = norm_t_title == norm_c_title
        || normalized(base_title(t_title)) == normalized(base_title(c_title))
        || norm_t_title.starts_with(&norm_c_title)
        || norm_c_title.starts_with(&norm_t_title);

    let artist_match = if norm_t_artist.is_empty()
        || norm_c_artist.is_empty()
        || norm_t_artist == "desconocido"
    {
        true
    } else {
        norm_t_artist == norm_c_artist
            || norm_t_artist.contains(&norm_c_artist)
            || norm_c_artist.contains(&norm_t_artist)
    };

    title_match && artist_match
}
fn merge_enrichment(
    current: &mut Track,
    original: &Track,
    candidate: Option<&MetadataCandidate>,
    cover: Option<String>,
    lyrics: Option<String>,
) -> bool {
    // A concurrent change of recording invalidates all results, even when a field is empty.
    if !crate::lyrics::same_identity(current, original) {
        return false;
    }
    let mut changed = false;
    if let Some(candidate) = candidate {
        if (current.title.is_none() || current.title.as_deref().unwrap_or("").trim().is_empty())
            && candidate.title.is_some()
        {
            current.title = candidate.title.clone();
            changed = true;
        }
        if (current.artist.is_none()
            || current.artist.as_deref().unwrap_or("").trim().is_empty()
            || current.artist.as_deref() == Some("Desconocido"))
            && candidate.artist.is_some()
        {
            current.artist = candidate.artist.clone();
            changed = true;
        }
        if current.album.is_none() && candidate.album.is_some() {
            current.album = candidate.album.clone();
            changed = true;
        }
        if current.year.is_none() && candidate.year.is_some() {
            current.year = candidate.year;
            changed = true;
        }
        if current.genre.is_none() && candidate.genre.is_some() {
            current.genre = candidate.genre.clone();
            changed = true;
        }
    }
    if current.cover_path.is_none() && cover.is_some() {
        current.cover_path = cover;
        changed = true;
    }
    if !crate::lyrics::has_lyrics(current) && lyrics.is_some() {
        current.lyrics = lyrics;
        changed = true;
    }
    changed
}
async fn enrich_one(
    app: &AppHandle,
    db: &std::sync::Arc<std::sync::Mutex<crate::db::Database>>,
    id: i64,
) -> Result<bool, String> {
    let track = db
        .lock()
        .map_err(|e| e.to_string())?
        .get_track(id)
        .map_err(|e| e.to_string())?;
    // Lyrics and metadata are independent providers: one failing does not discard
    // useful results from the other. Never replace existing lyrics automatically.
    let (candidates, lyrics) = tokio::join!(
        search_track_metadata(
            query_for(&track),
            track.title.clone(),
            track.artist.clone(),
            track.album.clone(),
            track.duration,
            None
        ),
        async {
            if crate::lyrics::has_lyrics(&track) {
                None
            } else {
                crate::lyrics::lookup_track(&track).await.lyrics
            }
        }
    );
    let candidate = candidates
        .unwrap_or_default()
        .into_iter()
        .find(|candidate| confident_match(&track, candidate));
    let cover = match (
        &track.cover_path,
        candidate
            .as_ref()
            .and_then(|candidate| candidate.artwork_url.as_ref()),
    ) {
        (None, Some(url)) => download_cover_art(url, &crate::resolve_app_data_dir(app)).await,
        _ => None,
    };
    let db = db.lock().map_err(|e| e.to_string())?;
    let mut current = db.get_track(id).map_err(|e| e.to_string())?;
    let changed = merge_enrichment(&mut current, &track, candidate.as_ref(), cover, lyrics);
    if changed {
        db.save_metadata(&current).map_err(|e| e.to_string())?;
        crate::metadata_sync::publish_or_notify(app, &db, &current);
    }
    Ok(changed)
}

pub fn is_track_complete(track: &Track) -> bool {
    let has_title = track.title.as_deref().map_or(false, |t| !t.trim().is_empty());
    let has_artist = track.artist.as_deref().map_or(false, |a| !a.trim().is_empty() && a != "Desconocido");
    let has_album = track.album.as_deref().map_or(false, |a| !a.trim().is_empty() && a != "Desconocido");
    let has_year = track.year.map_or(false, |y| y > 0);
    let has_genre = track.genre.as_deref().map_or(false, |g| !g.trim().is_empty());
    let has_cover = track.cover_path.as_deref().map_or(false, |c| !c.trim().is_empty());

    has_title && has_artist && has_album && has_year && has_genre && has_cover
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BatchEnrichSummary {
    pub total_requested: usize,
    pub processed: usize,
    pub updated: usize,
    pub skipped_complete: usize,
}

#[tauri::command]
pub async fn enrich_tracks_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    track_ids: Vec<i64>,
    only_missing: bool,
) -> Result<BatchEnrichSummary, String> {
    let db = state.db.clone();
    let tracks = {
        let db_lock = db.lock().map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for id in &track_ids {
            if let Ok(track) = db_lock.get_track(*id) {
                list.push(track);
            }
        }
        list
    };

    let total_requested = tracks.len();
    let mut to_process = Vec::new();
    let mut skipped_complete = 0;

    for track in tracks {
        if only_missing && is_track_complete(&track) {
            skipped_complete += 1;
        } else {
            to_process.push(track);
        }
    }

    let mut updated = 0;
    let mut processed = 0;
    let total_to_process = to_process.len();

    for track in to_process {
        processed += 1;
        let track_title = track.title.as_deref().unwrap_or_else(|| {
            Path::new(&track.path)
                .file_name()
                .and_then(|f| f.to_str())
                .unwrap_or("Pista")
        });

        let _ = app.emit(
            "batch_enrich_progress",
            serde_json::json!({
                "current": processed,
                "total": total_to_process,
                "updated": updated,
                "skipped_complete": skipped_complete,
                "track_id": track.id,
                "track_title": track_title
            }),
        );

        match enrich_one(&app, &db, track.id).await {
            Ok(true) => {
                updated += 1;
            }
            Ok(false) => {}
            Err(e) => {
                eprintln!("Error al enriquecer pista {}: {}", track.id, e);
            }
        }

        if processed < total_to_process {
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        }
    }

    if updated > 0 {
        let _ = app.emit("library_updated", ());
    }

    Ok(BatchEnrichSummary {
        total_requested,
        processed,
        updated,
        skipped_complete,
    })
}

#[tauri::command]
pub async fn enrich_track_metadata(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<bool, String> {
    let changed = enrich_one(&app, &state.db, track_id).await?;
    if changed {
        let _ = app.emit("library_updated", ());
    }
    Ok(changed)
}
#[tauri::command]
pub async fn enrich_missing_covers(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let tracks = state
        .db
        .lock()
        .map_err(|e| e.to_string())?
        .get_all_tracks()
        .map_err(|e| e.to_string())?;
    let mut count = 0;
    for track in tracks.into_iter().filter(|t| {
        t.cover_path.is_none()
            || t.genre.is_none()
            || t.album.is_none()
            || t.year.is_none()
            || !crate::lyrics::has_lyrics(t)
    }) {
        if enrich_one(&app, &state.db, track.id).await? {
            count += 1;
        }
        let _ = app.emit(
            "metadata_progress",
            serde_json::json!({"updated":count,"track_id":track.id}),
        );
        // Public search services are rate limited; avoid a request burst on large libraries.
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
    let _ = app.emit("library_updated", ());
    Ok(count)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "musync-metadata-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }
    fn sample_track(path: &Path) -> Track {
        Track {
            id: 1,
            path: path.to_string_lossy().into_owned(),
            title: Some("Canción de prueba".into()),
            artist: Some("Músico".into()),
            album: Some("Álbum".into()),
            year: Some(2025),
            genre: Some("Rock".into()),
            duration: None,
            lyrics: Some("[00:00.00] Letra de prueba".into()),
            cover_path: None,
            synced: false,
        }
    }
    fn wav() -> Vec<u8> {
        let samples = 4410u32;
        let size = samples * 2;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + size).to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&44100u32.to_le_bytes());
        bytes.extend_from_slice(&88200u32.to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&size.to_le_bytes());
        for i in 0..samples {
            let sample =
                ((i as f64 * 880.0 * std::f64::consts::TAU / 44100.0).sin() * 8000.0) as i16;
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        bytes
    }
    fn wav_data(bytes: &[u8]) -> &[u8] {
        let mut offset = 12;
        while offset + 8 <= bytes.len() {
            let size =
                u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
            if &bytes[offset..offset + 4] == b"data" {
                return &bytes[offset + 8..offset + 8 + size];
            }
            offset += 8 + size + size % 2;
        }
        panic!("Missing PCM data");
    }
    #[test]
    fn file_metadata_roundtrips_wav_keeps_pcm_and_verified_backup() {
        let root = fixture();
        let path = root.join("song.wav");
        let original = wav();
        fs::write(&path, &original).unwrap();
        let mut track = sample_track(&path);
        let backup = write_file_metadata(&track, &root.join("backups")).unwrap();
        assert_eq!(fs::read(backup).unwrap(), original);
        let output = fs::read(&path).unwrap();
        assert_eq!(
            wav_data(&output),
            wav_data(&original),
            "Editing tags must not change audio samples"
        );
        assert!(tags_match(
            lofty::read_from_path(&path).unwrap().primary_tag().unwrap(),
            &track
        ));
        track.title = None;
        track.artist = None;
        track.album = None;
        track.genre = None;
        track.year = None;
        track.lyrics = None;
        write_file_metadata(&track, &root.join("backups")).unwrap();
        assert!(lofty::read_from_path(&path)
            .unwrap()
            .primary_tag()
            .is_none_or(|tag| tags_match(tag, &track)));
        assert!(fs::read_dir(&root).unwrap().all(|entry| !entry
            .unwrap()
            .path()
            .extension()
            .is_some_and(|extension| extension == "tmp")));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn file_metadata_roundtrips_mp3_without_reencoding_audio_frames() {
        let root = fixture();
        let path = root.join("song.mp3");
        // 150ms synthetic sine, encoded once; tests need no external programs.
        let original = include_bytes!("../tests/fixtures/metadata-tone.mp3");
        fs::write(&path, original).unwrap();
        let track = sample_track(&path);
        let backup = write_file_metadata(&track, &root.join("backups")).unwrap();
        assert_eq!(fs::read(backup).unwrap(), original);
        assert!(tags_match(
            lofty::read_from_path(&path).unwrap().primary_tag().unwrap(),
            &track
        ));
        assert!(
            fs::read(&path)
                .unwrap()
                .windows(original.len())
                .any(|data| data == original),
            "Original MPEG frames must remain byte-identical"
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn failed_tag_writer_keeps_original_and_concurrent_changes_abort_commit() {
        let root = fixture();
        let path = root.join("bad.mp3");
        fs::write(&path, b"invalid audio").unwrap();
        assert!(write_file_metadata(&sample_track(&path), &root.join("backups")).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"invalid audio");
        let original = file_identity(&path).unwrap();
        let modified = fs::metadata(&path).unwrap().modified().ok();
        let temporary = root.join("change.tmp");
        fs::write(&temporary, b"staged change").unwrap();
        fs::write(&path, b"external change").unwrap();
        assert!(commit_metadata_copy(&path, &temporary, &original, modified).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"external change");
        assert!(temporary.exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn file_metadata_rejects_symbolic_link_ancestors_without_writing() {
        let root = fixture();
        fs::create_dir(root.join("actual")).unwrap();
        let path = root.join("actual/song.wav");
        let original = wav();
        fs::write(&path, &original).unwrap();
        std::os::unix::fs::symlink(root.join("actual"), root.join("alias")).unwrap();
        assert!(write_file_metadata(
            &sample_track(&root.join("alias/song.wav")),
            &root.join("backups")
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(!root.join("backups").exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn artwork_rejects_arbitrary_hosts_and_non_https() {
        assert!(cover_url_allowed(
            "https://is1-ssl.mzstatic.com/image/a.jpg"
        ));
        assert!(!cover_url_allowed("https://mzstatic.com.evil.test/a.jpg"));
        assert!(!cover_url_allowed("http://is1-ssl.mzstatic.com/a.jpg"));
        assert!(!cover_url_allowed("http://127.0.0.1/a"));
    }
    #[test]
    fn enrichment_keeps_manual_fields_and_can_add_lyrics_without_metadata_match() {
        let original = sample_track(Path::new("fixture.wav"));
        let mut original = original;
        original.lyrics = None;
        let mut current = original.clone();
        assert!(merge_enrichment(
            &mut current,
            &original,
            None,
            None,
            Some("Found lyric".into())
        ));
        assert_eq!(current.lyrics.as_deref(), Some("Found lyric"));
        let mut edited = original.clone();
        edited.lyrics = Some("Manual lyric".into());
        assert!(!merge_enrichment(
            &mut edited,
            &original,
            None,
            None,
            Some("Found lyric".into())
        ));
        assert_eq!(edited.lyrics.as_deref(), Some("Manual lyric"));
        let mut changed_recording = original.clone();
        changed_recording.title = Some("Other song".into());
        assert!(!merge_enrichment(
            &mut changed_recording,
            &original,
            None,
            Some("cover.jpg".into()),
            Some("Found lyric".into())
        ));
        assert_eq!(changed_recording.lyrics, None);
    }
    #[test]
    fn candidate_identity_is_selected_before_lyric_lookup() {
        let original = sample_track(Path::new("fixture.wav"));
        let candidate: MetadataCandidate = serde_json::from_value(serde_json::json!({"id":1,"title":"Selected Song","artist":"Selected Artist","album":"Selected Album","year":2024,"genre":"Pop","artwork_url":null,"source_url":null})).unwrap();
        let selected = select_candidate(original.clone(), &candidate);
        assert_eq!(selected.title.as_deref(), Some("Selected Song"));
        assert_eq!(selected.artist.as_deref(), Some("Selected Artist"));
        assert_eq!(selected.album.as_deref(), Some("Selected Album"));
        assert_eq!(selected.duration, original.duration);
        assert_eq!(selected.lyrics, original.lyrics);
    }
    #[test]
    fn guided_search_ranks_correct_artist_title_album_and_duration_before_covers() {
        let candidate = |id, title: &str, artist: &str, album: &str, duration| MetadataCandidate {
            id,
            title: Some(title.into()),
            artist: Some(artist.into()),
            album: Some(album.into()),
            year: None,
            genre: None,
            artwork_url: None,
            source_url: None,
            duration: Some(duration),
            country: "MX".into(),
        };
        let input = vec![
            candidate(1, "Closer", "Rockabye Baby!", "NIN Lullabies", 180),
            candidate(2, "Vessel", "Nine Inch Nails", "Year Zero", 300),
            candidate(3, "Closer", "Nine Inch Nails", "Compilation", 373),
            candidate(4, "Closer", "Nine Inch Nails", "The Downward Spiral", 373),
        ];
        let ranked = rank_candidates(
            input,
            Some("Closer"),
            Some("Nine Inch Nails"),
            Some("The Downward Spiral"),
            Some(373),
        );
        assert_eq!(
            ranked
                .iter()
                .map(|candidate| candidate.id)
                .collect::<Vec<_>>(),
            vec![4, 3, 1, 2]
        );
        assert_eq!(validated_country(Some("mx")).unwrap(), "MX");
        assert!(validated_country(Some("file://")).is_err());
    }
    fn image_fixture(format: image::ImageFormat) -> Vec<u8> {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut bytes, format)
            .unwrap();
        bytes.into_inner()
    }
    #[test]
    fn manual_cover_accepts_real_supported_images_and_rejects_invalid_data() {
        for (format, extension) in [
            (image::ImageFormat::Jpeg, "jpg"),
            (image::ImageFormat::Png, "png"),
            (image::ImageFormat::WebP, "webp"),
        ] {
            let bytes = image_fixture(format);
            assert_eq!(validated_image_format(&bytes).unwrap(), extension);
            assert!(validated_image_format(&bytes[..12]).is_err());
        }
        assert!(validated_image_format(b"<svg>not a supported raster</svg>").is_err());
        assert!(validated_image_format(&vec![0; MAX_IMPORTED_COVER + 1]).is_err());
    }
    #[test]
    fn manual_cover_cache_is_canonical_and_rejects_arbitrary_paths_without_touching_audio() {
        let root = fixture();
        let bytes = image_fixture(image::ImageFormat::Png);
        let source = root.join("original.png");
        fs::write(&source, &bytes).unwrap();
        assert!(validate_cached_cover(source.to_str().unwrap(), &root).is_err());
        let cached = store_prepared_cover(&bytes, &root).unwrap();
        assert_eq!(
            validate_cached_cover(&cached, &root).unwrap(),
            PathBuf::from(&cached)
        );
        assert_eq!(store_prepared_cover(&bytes, &root).unwrap(), cached);
        assert_eq!(fs::read(&source).unwrap(), bytes);
        fs::write(&cached, b"replaced").unwrap();
        assert!(validate_cached_cover(&cached, &root).is_err());
        assert!(store_prepared_cover(&bytes, &root).is_err());
        assert_eq!(fs::read(&cached).unwrap(), b"replaced");
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn manual_cover_does_not_follow_replaced_cache_symlinks() {
        let root = fixture();
        let bytes = image_fixture(image::ImageFormat::Png);
        let cached = store_prepared_cover(&bytes, &root).unwrap();
        fs::remove_file(&cached).unwrap();
        let outside = root.join("outside.txt");
        fs::write(&outside, b"keep").unwrap();
        std::os::unix::fs::symlink(&outside, &cached).unwrap();
        assert!(store_prepared_cover(&bytes, &root).is_err());
        assert!(validate_cached_cover(&cached, &root).is_err());
        assert_eq!(fs::read(&outside).unwrap(), b"keep");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn manual_edit_clears_empty_fields_and_rejects_invalid_year() {
        let track: Track = serde_json::from_value(serde_json::json!({"id":1,"path":"song.mp3","title":"Old","artist":null,"album":null,"year":2000,"genre":null,"duration":100,"lyrics":null,"cover_path":null,"synced":false})).unwrap();
        let edit = MetadataEdit {
            title: Some("  ".into()),
            artist: Some(" Artist ".into()),
            album: None,
            year: None,
            genre: None,
            lyrics: None,
        };
        let edited = apply_edit(track.clone(), edit).unwrap();
        assert_eq!(edited.title, None);
        assert_eq!(edited.artist.as_deref(), Some("Artist"));
        let invalid = MetadataEdit {
            title: None,
            artist: None,
            album: None,
            year: Some(-1),
            genre: None,
            lyrics: None,
        };
        assert!(apply_edit(track, invalid).is_err());
    }
    #[test]
    fn test_normalization_and_diacritics() {
        assert_eq!(normalized("Panteón Rococó"), "panteonrococo");
        assert_eq!(normalized("Canción"), "cancion");
        assert_eq!(normalized("12_51"), "1251");
        assert_eq!(normalized("Ghost (2009 Remaster)"), "ghost2009remaster");
        assert_eq!(base_title("Ghost (2009 Remaster)"), "Ghost");
        assert_eq!(base_title("Always [Official Video]"), "Always");
    }
    #[test]
    fn test_confident_match_smart() {
        let track = Track {
            id: 1,
            path: "/music/Ghost.mp3".into(),
            title: Some("Ghost (2009 Remaster)".into()),
            artist: Some("Panteon Rococo".into()),
            album: None,
            year: None,
            genre: None,
            duration: None,
            lyrics: None,
            cover_path: None,
            synced: false,
        };
        let candidate = MetadataCandidate {
            id: 123,
            title: Some("Ghost".into()),
            artist: Some("Panteón Rococó".into()),
            album: Some("Alps".into()),
            year: Some(2010),
            genre: Some("Rock".into()),
            artwork_url: None,
            source_url: None,
            duration: None,
            country: "US".into(),
        };
        assert!(confident_match(&track, &candidate));
    }
    #[test]
    fn test_is_track_complete() {
        let complete = Track {
            id: 1,
            path: "/music/song.mp3".into(),
            title: Some("Ghost".into()),
            artist: Some("Motorama".into()),
            album: Some("Alps".into()),
            year: Some(2010),
            genre: Some("Rock".into()),
            duration: Some(180),
            lyrics: None,
            cover_path: Some("/cache/cover.jpg".into()),
            synced: false,
        };
        assert!(is_track_complete(&complete));

        let incomplete = Track {
            id: 2,
            path: "/music/song2.mp3".into(),
            title: Some("Ghost".into()),
            artist: Some("Motorama".into()),
            album: Some("Alps".into()),
            year: None,
            genre: None,
            duration: Some(180),
            lyrics: None,
            cover_path: None,
            synced: false,
        };
        assert!(!is_track_complete(&incomplete));
    }
}
