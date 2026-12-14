package com.musync.desktop

import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.util.AtomicFile
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaSession
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** State is owned by the playback process, never by a browser page. */
class NativePlaybackPersistence(context: Context) {
    private val file = AtomicFile(File(context.filesDir, "native-playback.json"))
    private val preferences = context.getSharedPreferences("musync-playback", Context.MODE_PRIVATE)

    fun restoreSettings(): Pair<MusyncDspSettings, Float> {
        val bands = runCatching { JSONArray(preferences.getString("bands", "[0,0,0,0,0]")) }.getOrNull()
        return MusyncDspSettings(preferences.getBoolean("eq", false), List(5) { bands?.optDouble(it, 0.0)?.takeIf(Double::isFinite)?.coerceIn(-12.0, 12.0) ?: 0.0 },
            preferences.getBoolean("normalize", false), preferences.getBoolean("boost", false), preferences.getFloat("normalizationIntensity", 100f).toDouble(), preferences.getFloat("quietGainDb", 10f).toDouble(), preferences.getFloat("loudReductionDb", 12f).toDouble()) to preferences.getFloat("volume", 1f).coerceIn(0f, 1f)
    }
    fun saveSettings(settings: MusyncDspSettings, volume: Float) {
        preferences.edit().putBoolean("eq", settings.enabled).putString("bands", JSONArray(settings.bands).toString())
            .putBoolean("normalize", settings.normalize).putBoolean("boost", settings.boost).putFloat("normalizationIntensity", settings.normalizationIntensity.toFloat()).putFloat("quietGainDb", settings.quietGainDb.toFloat()).putFloat("loudReductionDb", settings.loudReductionDb.toFloat()).putFloat("volume", volume).apply()
    }

    // Read player state on its application thread, then write on the I/O worker.
    fun snapshot(player: Player): String? {
        if (player.mediaItemCount == 0) return null
        val start = (player.currentMediaItemIndex - 25).coerceAtLeast(0)
        val entries = JSONArray()
        // Keep a small history and every explicit upcoming item. The UI/native
        // queue contract caps admission at 10,000; restoring must not silently
        // discard songs the user appended beyond the initial 150-song mix.
        for (index in start until player.mediaItemCount) {
            val item = player.getMediaItemAt(index)
            val path = item.mediaMetadata.extras?.getString("musync.path") ?: item.localConfiguration?.uri?.path ?: continue
            entries.put(JSONObject().put("path", path).put("id", item.mediaId).put("title", item.mediaMetadata.title)
                .put("artist", item.mediaMetadata.artist).put("album", item.mediaMetadata.albumTitle).put("cover", item.mediaMetadata.artworkUri?.toString()))
        }
        return JSONObject().put("entries", entries).put("current", player.currentMediaItem?.mediaId)
            .put("position", player.currentPosition.coerceAtLeast(0)).put("repeat", player.repeatMode).toString()
    }
    fun write(json: String) {
        val stream = file.startWrite()
        try { stream.write(json.toByteArray(Charsets.UTF_8)); file.finishWrite(stream) }
        catch (error: Exception) { file.failWrite(stream); throw error }
    }
    data class Restored(val items: MediaSession.MediaItemsWithStartPosition, val repeat: Int)
    fun restore(): Restored? = runCatching {
        val json = JSONObject(file.openRead().use { it.readBytes().toString(Charsets.UTF_8) })
        val entries = json.getJSONArray("entries")
        val items = (0 until entries.length().coerceAtMost(10000)).mapNotNull { index ->
            val entry = entries.getJSONObject(index)
            val path = File(entry.getString("path"))
            if (!path.isAbsolute || !path.isFile || !path.canRead()) return@mapNotNull null
            fun text(name: String): String? = if (entry.isNull(name)) null else entry.optString(name).takeIf { it.isNotBlank() }
            MediaItem.Builder().setMediaId(entry.getString("id")).setUri(Uri.fromFile(path))
                .setMediaMetadata(MediaMetadata.Builder().setTitle(text("title") ?: path.nameWithoutExtension).setArtist(text("artist"))
                    .setAlbumTitle(text("album")).setIsPlayable(true).setIsBrowsable(false).setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                    .setArtworkUri(text("cover")?.let(Uri::parse)?.takeIf { it.scheme == "file" || it.scheme == "content" })
                    .setExtras(Bundle().apply { putString("musync.path", path.canonicalPath) }).build()).build()
        }
        if (items.isEmpty()) null else {
            val index = items.indexOfFirst { it.mediaId == json.optString("current") }
            Restored(MediaSession.MediaItemsWithStartPosition(items, index.coerceAtLeast(0), if (index >= 0) json.optLong("position").coerceAtLeast(0) else 0),
                json.optInt("repeat").takeIf { it in 0..2 } ?: Player.REPEAT_MODE_OFF)
        }
    }.getOrNull()
}
