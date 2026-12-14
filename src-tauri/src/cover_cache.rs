use crate::db::Database;
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Android's app mount namespace can alias /data/user/0 to /data/data.
/// Register the canonical private cache, as required by the library file API.
pub fn directory(app_data: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(app_data).map_err(|e| e.to_string())?;
    let data = fs::canonicalize(app_data).map_err(|e| e.to_string())?;
    let covers = data.join("covers");
    fs::create_dir_all(&covers).map_err(|e| e.to_string())?;
    let info = fs::symlink_metadata(&covers).map_err(|e| e.to_string())?;
    if !info.is_dir() || info.file_type().is_symlink() {
        return Err("La caché de portadas no es una carpeta válida".into());
    }
    let canonical = fs::canonicalize(&covers).map_err(|e| e.to_string())?;
    if canonical != covers {
        return Err("La ruta de la caché de portadas ha cambiado".into());
    }
    Ok(canonical)
}

/// Upgrade only direct children of the app's own legacy cache. Audio paths and
/// arbitrary artwork paths keep the API's strict symlink-substitution checks.
pub fn repair_registered_paths(db: &Database, app_data: &Path) -> Result<usize, String> {
    let legacy = app_data.join("covers");
    let canonical_dir = directory(app_data)?;
    if legacy == canonical_dir {
        return Ok(0);
    }
    let rows = {
        let mut statement = db
            .conn
            .prepare("SELECT id, cover_path FROM tracks WHERE cover_path IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?
    };
    let mut repaired = 0;
    for (id, raw) in rows {
        let path = Path::new(&raw);
        if path.parent() != Some(legacy.as_path()) {
            continue;
        }
        let Ok(info) = fs::symlink_metadata(path) else {
            continue;
        };
        if !info.is_file() || info.file_type().is_symlink() {
            continue;
        }
        let Ok(canonical) = fs::canonicalize(path) else {
            continue;
        };
        if canonical.parent() != Some(canonical_dir.as_path()) {
            continue;
        }
        repaired += db
            .conn
            .execute(
                "UPDATE tracks SET cover_path=?1 WHERE id=?2 AND cover_path=?3",
                rusqlite::params![canonical.to_string_lossy(), id, raw],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(repaired)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "musync-covers-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&root).unwrap();
            Self(fs::canonicalize(root).unwrap())
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn android_style_alias_is_migrated_without_losing_edits_or_playlist_membership() {
        let f = Fixture::new();
        let real = f.0.join("data");
        let alias = f.0.join("user-zero");
        fs::create_dir_all(real.join("covers")).unwrap();
        symlink(&real, &alias).unwrap();
        fs::write(real.join("covers/art.jpg"), b"cover").unwrap();
        let db = Database::new(":memory:".into()).unwrap();
        db.conn.execute("INSERT INTO tracks(path,title,lyrics,cover_path,metadata_edited) VALUES (?1,'Manual title','My lyrics',?2,1)",
            rusqlite::params!["/music/song.mp3", alias.join("covers/art.jpg").to_string_lossy()]).unwrap();
        let id = db.get_all_tracks().unwrap()[0].id;
        let playlist = db.create_playlist("Keep me").unwrap();
        db.add_to_playlist(playlist, id).unwrap();
        assert_eq!(directory(&alias).unwrap(), real.join("covers"));
        assert_eq!(repair_registered_paths(&db, &alias).unwrap(), 1);
        assert_eq!(repair_registered_paths(&db, &alias).unwrap(), 0);
        let t = &db.get_playlist_tracks(playlist).unwrap()[0];
        assert_eq!(t.id, id);
        assert_eq!(t.title.as_deref(), Some("Manual title"));
        assert_eq!(t.lyrics.as_deref(), Some("My lyrics"));
        assert_eq!(
            Path::new(t.cover_path.as_ref().unwrap()),
            real.join("covers/art.jpg")
        );
        assert_eq!(
            db.conn
                .query_row(
                    "SELECT metadata_edited FROM tracks WHERE id=?1",
                    [id],
                    |r| r.get::<_, i32>(0)
                )
                .unwrap(),
            1
        );
    }

    #[test]
    fn migration_does_not_authorize_replaced_files_or_unrelated_aliases() {
        let f = Fixture::new();
        let real = f.0.join("data");
        let alias = f.0.join("user-zero");
        fs::create_dir_all(real.join("covers")).unwrap();
        symlink(&real, &alias).unwrap();
        fs::write(f.0.join("outside.jpg"), b"private").unwrap();
        symlink(f.0.join("outside.jpg"), real.join("covers/replaced.jpg")).unwrap();
        let db = Database::new(":memory:".into()).unwrap();
        for (i, path) in [
            alias.join("covers/replaced.jpg"),
            f.0.join("outside.jpg"),
            alias.join("covers/missing.jpg"),
        ]
        .iter()
        .enumerate()
        {
            db.conn
                .execute(
                    "INSERT INTO tracks(path,cover_path) VALUES (?1,?2)",
                    rusqlite::params![format!("/song{i}"), path.to_string_lossy()],
                )
                .unwrap();
        }
        assert_eq!(repair_registered_paths(&db, &alias).unwrap(), 0);
        fs::remove_file(real.join("covers/replaced.jpg")).unwrap();
        fs::remove_dir(real.join("covers")).unwrap();
        symlink(&f.0, real.join("covers")).unwrap();
        assert!(directory(&alias).is_err());
    }
}
