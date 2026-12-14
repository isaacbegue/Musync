package com.musync.desktop

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.util.Base64
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import java.io.File
import java.text.Normalizer
import java.util.Locale

/** Read-only view of the same catalog used by Rust. Call database methods on
 * the service's I/O executor; no WebView or network connection is involved. */
class MusyncMediaCatalog(private val context: Context) {
    private data class Song(val id: Long, val path: String, val title: String, val artist: String?,
        val album: String?, val genre: String?, val cover: String?) {
        fun media(): MediaItem = MediaItem.Builder().setMediaId("track:$id").setUri(Uri.fromFile(File(path)))
            .setMediaMetadata(MediaMetadata.Builder().setTitle(title).setArtist(artist).setAlbumTitle(album)
                .setGenre(genre).setIsPlayable(true).setIsBrowsable(false).setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                .setArtworkUri(cover?.let { File(it).takeIf { file -> file.isFile } }?.let(Uri::fromFile))
                .setExtras(Bundle().apply { putString("musync.path", path) }).build()).build()
    }
    private data class Catalog(val songs: List<Song>, val playlists: Map<Long, String>, val members: Map<Long, List<Long>>)

    companion object {
        const val ROOT = "musync:root"
        private val categories = linkedMapOf("musync:songs" to "Canciones", "musync:artists" to "Artistas",
            "musync:albums" to "Álbumes", "musync:genres" to "Géneros", "musync:playlists" to "Listas")
        fun normalize(value: String): String = Normalizer.normalize(value, Normalizer.Form.NFD)
            .replace(Regex("\\p{M}+"), "").lowercase(Locale.ROOT).replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim()
        private fun folder(id: String, title: String): MediaItem = MediaItem.Builder().setMediaId(id)
            .setMediaMetadata(MediaMetadata.Builder().setTitle(title).setIsBrowsable(true).setIsPlayable(false)
                .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED).build()).build()
        private fun group(prefix: String, name: String): String = "$prefix:" + Base64.encodeToString(name.toByteArray(Charsets.UTF_8), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        private fun groupName(id: String): String? = runCatching { String(Base64.decode(id.substringAfter(':'), Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8) }.getOrNull()
        private fun <T> page(items: List<T>, page: Int, pageSize: Int): List<T> {
            require(page >= 0 && pageSize > 0) { "Paginación no válida" }
            val offset = page.toLong() * pageSize
            if (offset >= items.size) return emptyList()
            return items.drop(offset.toInt()).take(pageSize.coerceAtMost(150))
        }
    }

    fun root(): MediaItem = folder(ROOT, "Musync")

    private fun load(): Catalog {
        val path = listOf(File(context.dataDir, "musync.db"), File(context.filesDir, "musync.db")).firstOrNull { it.isFile }
            ?: return Catalog(emptyList(), emptyMap(), emptyMap())
        return SQLiteDatabase.openDatabase(path.path, null, SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS).use { db ->
            val songs = mutableListOf<Song>()
            db.rawQuery("SELECT id,path,title,artist,album,genre,cover_path FROM tracks ORDER BY title COLLATE NOCASE,id", null).use { cursor ->
                while (cursor.moveToNext()) {
                    val file = File(cursor.getString(1))
                    if (!file.isAbsolute || !file.isFile || !file.canRead()) continue
                    fun text(index: Int) = if (cursor.isNull(index)) null else cursor.getString(index)
                    val canonical = runCatching { file.canonicalPath }.getOrNull() ?: continue
                    songs.add(Song(cursor.getLong(0), canonical, text(2)?.takeIf { it.isNotBlank() } ?: file.nameWithoutExtension,
                        text(3), text(4), text(5), text(6)))
                }
            }
            val playlists = linkedMapOf<Long, String>()
            db.rawQuery("SELECT id,name FROM playlists ORDER BY name COLLATE NOCASE,id", null).use { cursor ->
                while (cursor.moveToNext()) playlists[cursor.getLong(0)] = cursor.getString(1)
            }
            val members = mutableMapOf<Long, MutableList<Long>>()
            db.rawQuery("SELECT playlist_id,track_id FROM playlist_tracks ORDER BY position,track_id", null).use { cursor ->
                while (cursor.moveToNext()) members.getOrPut(cursor.getLong(0)) { mutableListOf() }.add(cursor.getLong(1))
            }
            Catalog(songs, playlists, members)
        }
    }

    fun item(mediaId: String): MediaItem? {
        if (mediaId == ROOT) return root()
        categories[mediaId]?.let { return folder(mediaId, it) }
        val data = load()
        if (mediaId.startsWith("track:")) return data.songs.firstOrNull { "track:${it.id}" == mediaId }?.media()
        if (mediaId.startsWith("playlist:")) return data.playlists[mediaId.substringAfter(':').toLongOrNull()]?.let { folder(mediaId, it) }
        val name = groupName(mediaId) ?: return null
        val exists = data.songs.any { when (mediaId.substringBefore(':')) { "artist" -> it.artist == name; "album" -> it.album == name; "genre" -> it.genre == name; else -> false } }
        return if (exists) folder(mediaId, name) else null
    }

    fun children(parentId: String, page: Int, pageSize: Int): List<MediaItem> {
        if (parentId == ROOT) return page(categories.map { folder(it.key, it.value) }, page, pageSize)
        val data = load()
        fun groups(prefix: String, names: List<String?>) = names.filterNotNull().filter { it.isNotBlank() }.distinct().sortedBy(::normalize).map { folder(group(prefix, it), it) }
        val items = when (parentId) {
            "musync:songs" -> data.songs.map { it.media() }
            "musync:artists" -> groups("artist", data.songs.map { it.artist })
            "musync:albums" -> groups("album", data.songs.map { it.album })
            "musync:genres" -> groups("genre", data.songs.map { it.genre })
            "musync:playlists" -> data.playlists.map { folder("playlist:${it.key}", it.value) }
            else -> {
                val name = groupName(parentId)
                val songs = when (parentId.substringBefore(':')) {
                    "artist" -> data.songs.filter { it.artist == name }
                    "album" -> data.songs.filter { it.album == name }
                    "genre" -> data.songs.filter { it.genre == name }
                    "playlist" -> {
                        val byId = data.songs.associateBy { it.id }
                        data.members[parentId.substringAfter(':').toLongOrNull()].orEmpty().mapNotNull { byId[it] }
                    }
                    else -> emptyList()
                }
                songs.map { it.media() }
            }
        }
        return page(items, page, pageSize)
    }

    private fun matching(query: String, extras: Bundle?): List<Song> {
        val data = load()
        val fields = listOf(MediaStore.EXTRA_MEDIA_TITLE, MediaStore.EXTRA_MEDIA_ARTIST, MediaStore.EXTRA_MEDIA_ALBUM,
            MediaStore.EXTRA_MEDIA_GENRE, MediaStore.EXTRA_MEDIA_PLAYLIST).associateWith { normalize(extras?.getString(it).orEmpty()) }
        val structured = fields.values.any { it.isNotBlank() }
        val normalized = normalize(query)
        if (!structured && normalized.isNotBlank()) {
            val listId = data.playlists.entries.firstOrNull { normalize(it.value) == normalized }?.key
            if (listId != null) {
                val byId = data.songs.associateBy { it.id }
                return data.members[listId].orEmpty().mapNotNull { byId[it] }
            }
        }
        val terms = normalized.split(' ').filter { it.isNotBlank() }
        val playlistName = fields.getValue(MediaStore.EXTRA_MEDIA_PLAYLIST)
        val playlistIds = if (playlistName.isNotBlank()) data.playlists.filterValues { normalize(it).contains(playlistName) }.keys else emptySet()
        val playlistTracks = playlistIds.flatMap { data.members[it].orEmpty() }.toSet()
        val found = data.songs.filter { song ->
            if (structured) {
                fun matches(key: String, value: String?) = fields.getValue(key).let { it.isBlank() || normalize(value.orEmpty()).contains(it) }
                matches(MediaStore.EXTRA_MEDIA_TITLE, song.title) && matches(MediaStore.EXTRA_MEDIA_ARTIST, song.artist) &&
                    matches(MediaStore.EXTRA_MEDIA_ALBUM, song.album) && matches(MediaStore.EXTRA_MEDIA_GENRE, song.genre) &&
                    (playlistName.isBlank() || song.id in playlistTracks)
            } else {
                val haystack = normalize(listOf(song.title, song.artist, song.album, song.genre).filterNotNull().joinToString(" "))
                terms.all(haystack::contains)
            }
        }
        if (playlistName.isNotBlank()) {
            val order = playlistIds.flatMap { data.members[it].orEmpty() }.withIndex().associate { it.value to it.index }
            return found.sortedBy { order[it.id] ?: Int.MAX_VALUE }
        }
        return found.sortedWith(compareBy<Song> { when {
            normalized.isBlank() -> 0
            normalize(it.title) == normalized -> 0
            normalize(it.title).startsWith(normalized) -> 1
            normalize(it.artist.orEmpty()) == normalized -> 2
            else -> 3
        } }.thenBy { normalize(it.title) }.thenBy { it.id })
    }

    fun search(query: String, extras: Bundle? = null, page: Int = 0, pageSize: Int = 150): List<MediaItem> =
        page(matching(query, extras), page, pageSize).map { it.media() }
    fun count(query: String, extras: Bundle? = null): Int = matching(query, extras).size

    /** Resolve only catalog-owned URIs for external callers. */
    fun byUri(uri: Uri): MediaItem? = if (uri.scheme == "file" || uri.scheme == null) {
        val path = runCatching { File(uri.path ?: "").canonicalPath }.getOrNull()
        load().songs.firstOrNull { it.path == path }?.media()
    } else null
}
