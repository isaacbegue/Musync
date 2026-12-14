use crate::db::Track;
use std::{fs, path::Path};

/// Build a playable view without deleting database rows or playlist memberships.
/// Call on a blocking worker after releasing the database lock: removable storage
/// can be slow or disconnected, and reconnecting should recover the same IDs.
pub fn available_tracks(mut tracks: Vec<Track>) -> Vec<Track> {
    tracks.retain(|track| {
        let path = Path::new(&track.path);
        // Match the stream API's canonical-file check. Do not offer stale paths
        // replaced by a directory or symlink as candidates for automatic playback.
        fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file())
            && fs::canonicalize(path).is_ok_and(|canonical| canonical == path)
    });
    tracks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use std::path::PathBuf;

    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "musync-available-library-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
            ));
            fs::create_dir_all(&path).unwrap();
            Self(fs::canonicalize(path).unwrap())
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn track(path: &Path) -> Track {
        Track {
            id: 0,
            path: path.to_string_lossy().into_owned(),
            title: Some("Saved title".into()),
            artist: None,
            album: None,
            year: None,
            genre: None,
            duration: Some(60),
            lyrics: Some("Saved lyrics".into()),
            cover_path: None,
            synced: true,
        }
    }

    fn ids(tracks: Vec<Track>) -> Vec<i64> {
        tracks.into_iter().map(|track| track.id).collect()
    }

    #[test]
    fn missing_files_reappear_with_original_ids_metadata_and_playlist_memberships() {
        let temp = TestDirectory::new();
        let music = temp.0.join("music");
        fs::create_dir(&music).unwrap();
        let first_path = music.join("first.mp3");
        let second_path = music.join("second.mp3");
        fs::write(&first_path, b"first").unwrap();
        fs::write(&second_path, b"second").unwrap();
        let db_path = temp.0.join("library.sqlite");
        let db = Database::new(db_path.clone()).unwrap();
        let first = db.insert_track(&track(&first_path)).unwrap();
        let second = db.insert_track(&track(&second_path)).unwrap();
        let playlist = db.create_playlist("Preserve references").unwrap();
        db.add_to_playlist(playlist, first).unwrap();
        db.add_to_playlist(playlist, second).unwrap();
        assert_eq!(
            ids(available_tracks(db.get_all_tracks().unwrap())),
            [second, first]
        );
        assert_eq!(
            ids(available_tracks(db.get_playlist_tracks(playlist).unwrap())),
            [first, second]
        );

        fs::remove_file(&first_path).unwrap();
        assert_eq!(
            ids(available_tracks(db.get_all_tracks().unwrap())),
            [second]
        );
        assert_eq!(
            ids(available_tracks(db.get_playlist_tracks(playlist).unwrap())),
            [second]
        );
        assert_eq!(
            ids(db.get_playlist_tracks(playlist).unwrap()),
            [first, second]
        );
        assert_eq!(db.get_playlists().unwrap()[0].track_count, 2);
        // Persisted SQLite rows survive a process restart while the file is absent.
        drop(db);
        let db = Database::new(db_path).unwrap();
        assert_eq!(ids(db.get_all_tracks().unwrap()), [second, first]);
        fs::write(&first_path, b"first restored").unwrap();
        let restored = available_tracks(db.get_playlist_tracks(playlist).unwrap());
        assert_eq!(restored[0].id, first);
        assert_eq!(restored[0].title.as_deref(), Some("Saved title"));
        assert_eq!(restored[0].lyrics.as_deref(), Some("Saved lyrics"));
        assert!(restored[0].synced);
        assert_eq!(ids(restored), [first, second]);

        // Simulate the entire removable folder disappearing and reconnecting.
        let disconnected = temp.0.join("disconnected");
        fs::rename(&music, &disconnected).unwrap();
        assert!(available_tracks(db.get_all_tracks().unwrap()).is_empty());
        assert!(available_tracks(db.get_playlist_tracks(playlist).unwrap()).is_empty());
        fs::rename(&disconnected, &music).unwrap();
        assert_eq!(
            ids(available_tracks(db.get_all_tracks().unwrap())),
            [second, first]
        );
        assert_eq!(
            ids(available_tracks(db.get_playlist_tracks(playlist).unwrap())),
            [first, second]
        );
    }

    #[test]
    fn directories_and_missing_paths_are_not_playable_files() {
        let temp = TestDirectory::new();
        let actual = temp.0.join("track.mp3");
        fs::write(&actual, b"audio").unwrap();
        let candidates = vec![
            track(&temp.0),
            track(&temp.0.join("missing.mp3")),
            track(&actual),
        ];
        let visible = available_tracks(candidates);
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].path, actual.to_str().unwrap());
    }

    #[test]
    #[cfg(unix)]
    fn symlink_replacements_and_changed_parent_paths_remain_hidden() {
        use std::os::unix::fs::symlink;
        let temp = TestDirectory::new();
        let music = temp.0.join("music");
        fs::create_dir(&music).unwrap();
        let actual = music.join("track.mp3");
        fs::write(&actual, b"audio").unwrap();
        let alias = temp.0.join("alias.mp3");
        symlink(&actual, &alias).unwrap();
        assert!(available_tracks(vec![track(&alias)]).is_empty());

        let original = track(&actual);
        let moved = temp.0.join("moved");
        fs::rename(&music, &moved).unwrap();
        symlink(&moved, &music).unwrap();
        assert!(actual.is_file());
        assert!(available_tracks(vec![original]).is_empty());
    }
}
