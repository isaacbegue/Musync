use rusqlite::{params, Connection, OptionalExtension, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Track {
    pub id: i64,
    pub path: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<i32>,
    pub genre: Option<String>,
    pub duration: Option<i64>,
    pub lyrics: Option<String>,
    pub cover_path: Option<String>,
    pub synced: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    pub created_at: Option<String>,
    pub track_count: i64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DeviceTrackLink {
    pub device_id: String,
    pub device_name: String,
    pub track_id: i64,
    pub linked_at: Option<String>,
    pub last_synced_at: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BacklogEntry {
    pub id: i64,
    pub track_id: i64,
    pub device_id: String,
    pub device_name: String,
    pub previous_data: String,
    pub updated_data: String,
    pub created_at: Option<String>,
}

pub struct Database {
    pub conn: Connection,
}

impl Database {
    pub fn new(db_path: PathBuf) -> Result<Self> {
        let conn = Connection::open(db_path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS tracks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT UNIQUE NOT NULL,
                title TEXT,
                artist TEXT,
                album TEXT,
                year INTEGER,
                genre TEXT,
                duration INTEGER,
                lyrics TEXT,
                cover_path TEXT,
                synced BOOLEAN DEFAULT 0
            )",
            [],
        )?;

        // Older installations predate persistent manual metadata overrides.
        let has_override = {
            let mut stmt = conn.prepare("PRAGMA table_info(tracks)")?;
            let names = stmt.query_map([], |row| row.get::<_, String>(1))?;
            names
                .collect::<Result<Vec<_>>>()?
                .iter()
                .any(|name| name == "metadata_edited")
        };
        if !has_override {
            conn.execute(
                "ALTER TABLE tracks ADD COLUMN metadata_edited INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }

        conn.execute(
            "CREATE TABLE IF NOT EXISTS playlists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )",
            [],
        )?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id INTEGER NOT NULL,
                track_id INTEGER NOT NULL,
                position INTEGER DEFAULT 0,
                PRIMARY KEY (playlist_id, track_id),
                FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            )",
            [],
        )?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS device_track_links (
                device_id TEXT NOT NULL,
                device_name TEXT NOT NULL,
                track_id INTEGER NOT NULL,
                linked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (device_id, track_id),
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            )",
            [],
        )?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS track_sync_backlog (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                track_id INTEGER NOT NULL,
                device_id TEXT NOT NULL,
                device_name TEXT NOT NULL,
                previous_data TEXT NOT NULL,
                updated_data TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (track_id, device_id),
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            )",
            [],
        )?;

        Ok(Database { conn })
    }

    pub fn insert_track(&self, track: &Track) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO tracks (path, title, artist, album, year, genre, duration, lyrics, cover_path, synced)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(path) DO UPDATE SET
                title = CASE WHEN tracks.metadata_edited = 1 THEN tracks.title ELSE COALESCE(excluded.title, tracks.title) END,
                artist = CASE WHEN tracks.metadata_edited = 1 THEN tracks.artist ELSE COALESCE(excluded.artist, tracks.artist) END,
                album = CASE WHEN tracks.metadata_edited = 1 THEN tracks.album ELSE COALESCE(excluded.album, tracks.album) END,
                year = CASE WHEN tracks.metadata_edited = 1 THEN tracks.year ELSE COALESCE(excluded.year, tracks.year) END,
                genre = CASE WHEN tracks.metadata_edited = 1 THEN tracks.genre ELSE COALESCE(excluded.genre, tracks.genre) END,
                duration = excluded.duration,
                lyrics = CASE WHEN tracks.metadata_edited = 1 THEN tracks.lyrics ELSE COALESCE(excluded.lyrics, tracks.lyrics) END,
                cover_path = CASE WHEN tracks.metadata_edited = 1 THEN tracks.cover_path ELSE COALESCE(excluded.cover_path, tracks.cover_path) END",
            params![
                track.path,
                track.title,
                track.artist,
                track.album,
                track.year,
                track.genre,
                track.duration,
                track.lyrics,
                track.cover_path,
                track.synced,
            ],
        )?;
        self.conn.query_row(
            "SELECT id FROM tracks WHERE path = ?1",
            params![track.path],
            |row| row.get(0),
        )
    }

    pub fn get_track(&self, id: i64) -> Result<Track> {
        self.conn.query_row(
            "SELECT id, path, title, artist, album, year, genre, duration, lyrics, cover_path, synced FROM tracks WHERE id = ?1",
            params![id],
            |row| Ok(Track { id: row.get(0)?, path: row.get(1)?, title: row.get(2)?, artist: row.get(3)?, album: row.get(4)?, year: row.get(5)?, genre: row.get(6)?, duration: row.get(7)?, lyrics: row.get(8)?, cover_path: row.get(9)?, synced: row.get(10)? }),
        )
    }

    /// Save edits in the library, preserving them during subsequent folder scans.
    /// Empty fields intentionally clear tags; this never rewrites the audio file.
    pub fn save_metadata(&self, track: &Track) -> Result<()> {
        let changed = self.conn.execute(
            "UPDATE tracks SET title=?1, artist=?2, album=?3, year=?4, genre=?5, lyrics=?6, cover_path=?7, metadata_edited=1 WHERE id=?8",
            params![track.title, track.artist, track.album, track.year, track.genre, track.lyrics, track.cover_path, track.id],
        )?;
        if changed == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(())
    }

    pub fn get_all_tracks(&self) -> Result<Vec<Track>> {
        let mut stmt = self.conn.prepare("SELECT id, path, title, artist, album, year, genre, duration, lyrics, cover_path, synced FROM tracks ORDER BY id DESC")?;
        let track_iter = stmt.query_map([], |row| {
            Ok(Track {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                artist: row.get(3)?,
                album: row.get(4)?,
                year: row.get(5)?,
                genre: row.get(6)?,
                duration: row.get(7)?,
                lyrics: row.get(8)?,
                cover_path: row.get(9)?,
                synced: row.get(10)?,
            })
        })?;

        let mut tracks = Vec::new();
        for track in track_iter {
            tracks.push(track?);
        }
        Ok(tracks)
    }

    pub fn delete_track(&self, id: i64) -> Result<()> {
        self.conn.execute(
            "DELETE FROM playlist_tracks WHERE track_id = ?1",
            params![id],
        )?;
        self.conn
            .execute("DELETE FROM tracks WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn set_track_synced(&self, path: &str, synced: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE tracks SET synced = ?1 WHERE path = ?2",
            params![synced, path],
        )?;
        Ok(())
    }

    pub fn update_track_metadata(
        &self,
        id: i64,
        title: Option<&str>,
        artist: Option<&str>,
        album: Option<&str>,
        year: Option<i32>,
        genre: Option<&str>,
        cover_path: Option<&str>,
    ) -> Result<()> {
        self.conn.execute(
            "UPDATE tracks SET 
                title = COALESCE(?1, title),
                artist = COALESCE(?2, artist),
                album = COALESCE(?3, album),
                year = COALESCE(?4, year),
                genre = COALESCE(?5, genre),
                cover_path = COALESCE(?6, cover_path)
             WHERE id = ?7",
            params![title, artist, album, year, genre, cover_path, id],
        )?;
        Ok(())
    }

    pub fn update_track_path(&self, id: i64, new_path: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE tracks SET path = ?1 WHERE id = ?2",
            params![new_path, id],
        )?;
        Ok(())
    }

    pub fn link_track_to_device(&self, device_id: &str, device_name: &str, track_id: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO device_track_links (device_id, device_name, track_id, last_synced_at)
             VALUES (?1, ?2, ?3, CURRENT_TIMESTAMP)
             ON CONFLICT(device_id, track_id) DO UPDATE SET
                device_name = excluded.device_name,
                last_synced_at = CURRENT_TIMESTAMP",
            params![device_id, device_name, track_id],
        )?;
        Ok(())
    }

    pub fn unlink_track_from_device(&self, device_id: &str, track_id: i64) -> Result<()> {
        self.conn.execute(
            "DELETE FROM device_track_links WHERE device_id = ?1 AND track_id = ?2",
            params![device_id, track_id],
        )?;
        self.conn.execute(
            "DELETE FROM track_sync_backlog WHERE device_id = ?1 AND track_id = ?2",
            params![device_id, track_id],
        )?;
        Ok(())
    }

    pub fn get_devices_linked_to_track(&self, track_id: i64) -> Result<Vec<(String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT device_id, device_name FROM device_track_links WHERE track_id = ?1",
        )?;
        let rows = stmt.query_map(params![track_id], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    pub fn get_all_device_links(&self) -> Result<Vec<DeviceTrackLink>> {
        let mut stmt = self.conn.prepare(
            "SELECT device_id, device_name, track_id, linked_at, last_synced_at FROM device_track_links ORDER BY linked_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(DeviceTrackLink {
                device_id: row.get(0)?,
                device_name: row.get(1)?,
                track_id: row.get(2)?,
                linked_at: row.get(3)?,
                last_synced_at: row.get(4)?,
            })
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    pub fn record_backlog_entry(
        &self,
        track_id: i64,
        device_id: &str,
        device_name: &str,
        previous_json: &str,
        updated_json: &str,
    ) -> Result<()> {
        let existing_previous: Option<String> = self.conn.query_row(
            "SELECT previous_data FROM track_sync_backlog WHERE track_id = ?1 AND device_id = ?2",
            params![track_id, device_id],
            |row| row.get(0),
        ).optional()?;

        let prev = existing_previous.unwrap_or_else(|| previous_json.to_string());

        self.conn.execute(
            "INSERT INTO track_sync_backlog (track_id, device_id, device_name, previous_data, updated_data, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP)
             ON CONFLICT(track_id, device_id) DO UPDATE SET
                device_name = excluded.device_name,
                previous_data = excluded.previous_data,
                updated_data = excluded.updated_data,
                created_at = CURRENT_TIMESTAMP",
            params![track_id, device_id, device_name, prev, updated_json],
        )?;
        Ok(())
    }

    pub fn get_pending_backlog_for_device(&self, device_id: &str) -> Result<Vec<BacklogEntry>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, track_id, device_id, device_name, previous_data, updated_data, created_at
             FROM track_sync_backlog
             WHERE device_id = ?1
             ORDER BY id ASC",
        )?;
        let rows = stmt.query_map(params![device_id], |row| {
            Ok(BacklogEntry {
                id: row.get(0)?,
                track_id: row.get(1)?,
                device_id: row.get(2)?,
                device_name: row.get(3)?,
                previous_data: row.get(4)?,
                updated_data: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    pub fn remove_backlog_entry(&self, track_id: i64, device_id: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM track_sync_backlog WHERE track_id = ?1 AND device_id = ?2",
            params![track_id, device_id],
        )?;
        Ok(())
    }

    pub fn clean_garbage_backlog(&self, track_id: i64) -> Result<usize> {
        let pending_count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM track_sync_backlog WHERE track_id = ?1",
            params![track_id],
            |row| row.get(0),
        ).unwrap_or(0);

        if pending_count == 0 {
            return Ok(0);
        }

        let linked_count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM device_track_links WHERE track_id = ?1",
            params![track_id],
            |row| row.get(0),
        ).unwrap_or(0);

        if linked_count == 0 {
            let deleted = self.conn.execute(
                "DELETE FROM track_sync_backlog WHERE track_id = ?1",
                params![track_id],
            )?;
            return Ok(deleted);
        }

        Ok(0)
    }

    pub fn get_all_backlog_entries(&self) -> Result<Vec<BacklogEntry>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, track_id, device_id, device_name, previous_data, updated_data, created_at
             FROM track_sync_backlog
             ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(BacklogEntry {
                id: row.get(0)?,
                track_id: row.get(1)?,
                device_id: row.get(2)?,
                device_name: row.get(3)?,
                previous_data: row.get(4)?,
                updated_data: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    // Playlist Operations
    pub fn create_playlist(&self, name: &str) -> Result<i64> {
        self.conn
            .execute("INSERT INTO playlists (name) VALUES (?1)", params![name])?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn rename_playlist(&self, id: i64, new_name: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE playlists SET name = ?1 WHERE id = ?2",
            params![new_name, id],
        )?;
        Ok(())
    }

    pub fn get_playlists(&self) -> Result<Vec<Playlist>> {
        let mut stmt = self.conn.prepare(
            "SELECT p.id, p.name, p.created_at, COUNT(pt.track_id) as track_count
             FROM playlists p
             LEFT JOIN playlist_tracks pt ON p.id = pt.playlist_id
             GROUP BY p.id
             ORDER BY p.id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Playlist {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                track_count: row.get(3)?,
            })
        })?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    pub fn delete_playlist(&self, id: i64) -> Result<()> {
        self.conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
            params![id],
        )?;
        self.conn
            .execute("DELETE FROM playlists WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn add_to_playlist(&self, playlist_id: i64, track_id: i64) -> Result<()> {
        let max_pos: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .unwrap_or(1);

        self.conn.execute(
            "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position) VALUES (?1, ?2, ?3)",
            params![playlist_id, track_id, max_pos],
        )?;
        Ok(())
    }

    pub fn remove_from_playlist(&self, playlist_id: i64, track_id: i64) -> Result<()> {
        self.conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
            params![playlist_id, track_id],
        )?;
        Ok(())
    }

    pub fn get_playlist_tracks(&self, playlist_id: i64) -> Result<Vec<Track>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.id, t.path, t.title, t.artist, t.album, t.year, t.genre, t.duration, t.lyrics, t.cover_path, t.synced
             FROM tracks t
             INNER JOIN playlist_tracks pt ON t.id = pt.track_id
             WHERE pt.playlist_id = ?1
             ORDER BY pt.position ASC"
        )?;
        let track_iter = stmt.query_map(params![playlist_id], |row| {
            Ok(Track {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                artist: row.get(3)?,
                album: row.get(4)?,
                year: row.get(5)?,
                genre: row.get(6)?,
                duration: row.get(7)?,
                lyrics: row.get(8)?,
                cover_path: row.get(9)?,
                synced: row.get(10)?,
            })
        })?;

        let mut tracks = Vec::new();
        for track in track_iter {
            tracks.push(track?);
        }
        Ok(tracks)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_playlists_and_tracks() {
        let db = Database::new(PathBuf::from(":memory:")).unwrap();

        // Test insert track
        let track = Track {
            id: 0,
            path: "/path/to/song.mp3".to_string(),
            title: Some("Song Title".to_string()),
            artist: Some("Artist".to_string()),
            album: Some("Album".to_string()),
            year: Some(2022),
            genre: Some("Pop".to_string()),
            duration: Some(180),
            lyrics: None,
            cover_path: None,
            synced: false,
        };
        let track_id = db.insert_track(&track).unwrap();
        assert!(track_id > 0);

        // Test playlist creation
        let playlist_id = db.create_playlist("Favoritas").unwrap();
        assert!(playlist_id > 0);

        let playlists = db.get_playlists().unwrap();
        assert_eq!(playlists.len(), 1);
        assert_eq!(playlists[0].name, "Favoritas");

        // Add to playlist
        db.add_to_playlist(playlist_id, track_id).unwrap();
        let p_tracks = db.get_playlist_tracks(playlist_id).unwrap();
        assert_eq!(p_tracks.len(), 1);
        assert_eq!(p_tracks[0].title.as_deref(), Some("Song Title"));

        // Remove from playlist
        db.remove_from_playlist(playlist_id, track_id).unwrap();
        let p_tracks_after = db.get_playlist_tracks(playlist_id).unwrap();
        assert_eq!(p_tracks_after.len(), 0);

        // Delete playlist
        db.delete_playlist(playlist_id).unwrap();
        let playlists_after = db.get_playlists().unwrap();
        assert_eq!(playlists_after.len(), 0);
    }

    #[test]
    fn metadata_survives_rescan_and_foreign_keys_prevent_orphans() {
        let db = Database::new(PathBuf::from(":memory:")).unwrap();
        let mut track = Track {
            id: 0,
            path: "/song.mp3".into(),
            title: Some("Embedded title".into()),
            artist: Some("Embedded artist".into()),
            album: None,
            year: None,
            genre: None,
            duration: Some(200),
            lyrics: None,
            cover_path: None,
            synced: false,
        };
        let id = db.insert_track(&track).unwrap();
        track.id = id;
        track.title = Some("User correction".into());
        track.artist = None;
        db.save_metadata(&track).unwrap();
        db.set_track_synced(&track.path, true).unwrap();
        track.title = Some("Embedded title".into());
        track.artist = Some("Embedded artist".into());
        assert_eq!(db.insert_track(&track).unwrap(), id);
        let saved = db.get_track(id).unwrap();
        assert_eq!(saved.title.as_deref(), Some("User correction"));
        assert_eq!(saved.artist, None);
        assert!(saved.synced);
        let playlist = db.create_playlist("Example").unwrap();
        assert!(db.add_to_playlist(playlist, 999).is_err());
        db.add_to_playlist(playlist, id).unwrap();
        db.delete_track(id).unwrap();
        assert!(db.get_playlist_tracks(playlist).unwrap().is_empty());
    }

    #[test]
    fn device_links_and_backlog_traceability_and_garbage_collection() {
        let db = Database::new(PathBuf::from(":memory:")).unwrap();
        let track = Track {
            id: 0,
            path: "/music/track.mp3".into(),
            title: Some("Original Title".into()),
            artist: Some("Original Artist".into()),
            album: None,
            year: None,
            genre: None,
            duration: Some(180),
            lyrics: None,
            cover_path: None,
            synced: false,
        };
        let track_id = db.insert_track(&track).unwrap();

        // 1. Link track to Device 1 and Device 2
        db.link_track_to_device("dev1", "Phone 1", track_id).unwrap();
        db.link_track_to_device("dev2", "Phone 2", track_id).unwrap();

        let linked = db.get_devices_linked_to_track(track_id).unwrap();
        assert_eq!(linked.len(), 2);

        // 2. Track edited offline: record backlog for both devices
        let old_json = serde_json::to_string(&track).unwrap();
        let mut edited = track.clone();
        edited.title = Some("Edited Title".into());
        let new_json = serde_json::to_string(&edited).unwrap();

        db.record_backlog_entry(track_id, "dev1", "Phone 1", &old_json, &new_json).unwrap();
        db.record_backlog_entry(track_id, "dev2", "Phone 2", &old_json, &new_json).unwrap();

        let dev1_backlog = db.get_pending_backlog_for_device("dev1").unwrap();
        assert_eq!(dev1_backlog.len(), 1);
        assert_eq!(dev1_backlog[0].previous_data, old_json);
        assert_eq!(dev1_backlog[0].updated_data, new_json);

        // 3. Dev1 connects and syncs -> dev1 backlog removed
        db.remove_backlog_entry(track_id, "dev1").unwrap();
        assert_eq!(db.get_pending_backlog_for_device("dev1").unwrap().len(), 0);

        // Dev2 has not connected yet -> Dev2 backlog remains, not collected
        assert_eq!(db.clean_garbage_backlog(track_id).unwrap(), 0);
        assert_eq!(db.get_pending_backlog_for_device("dev2").unwrap().len(), 1);

        // 4. Dev2 connects and syncs -> dev2 backlog removed
        db.remove_backlog_entry(track_id, "dev2").unwrap();
        assert_eq!(db.get_pending_backlog_for_device("dev2").unwrap().len(), 0);
        // All devices now synced -> clean
        assert_eq!(db.clean_garbage_backlog(track_id).unwrap(), 0);

        // 5. Updating track path
        db.update_track_path(track_id, "/music/renamed.mp3").unwrap();
        assert_eq!(db.get_track(track_id).unwrap().path, "/music/renamed.mp3");

        // 6. Cascade delete on track
        db.delete_track(track_id).unwrap();
        assert!(db.get_devices_linked_to_track(track_id).unwrap().is_empty());
    }
}
