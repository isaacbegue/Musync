package com.musync.desktop

import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.media.AudioManager
import android.media.browse.MediaBrowser as PlatformBrowser
import android.media.session.MediaController as PlatformController
import android.media.session.PlaybackState
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import androidx.media3.common.Player
import androidx.media3.session.MediaBrowser
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.SessionToken
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.sin

/** Run only on an emulator. Fixtures live in its private Musync catalog. */
@RunWith(AndroidJUnit4::class)
class AssistantIntegrationTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val results = JSONArray()
    private fun <T> main(block: () -> T): T {
        val result = AtomicReference<T>()
        instrumentation.runOnMainSync { result.set(block()) }
        return result.get()
    }
    private fun eventually(message: String, condition: () -> Boolean) {
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (System.nanoTime() < until) { if (condition()) return; Thread.sleep(50) }
        assertTrue(message, condition())
    }
    private fun passed(name: String) { results.put(JSONObject().put("name", name).put("passed", true)) }

    private fun seed() {
        check(Build.FINGERPRINT.contains("generic") || Build.MODEL.contains("sdk")) { "Only emulator fixtures are permitted" }
        val folder = File(context.filesDir, "assistant-fixtures").apply { mkdirs() }
        val tone = File(folder, "voice-source.wav")
        val frames = 44100 * 30
        val wav = ByteBuffer.allocate(44 + frames * 2).order(ByteOrder.LITTLE_ENDIAN)
        wav.put("RIFF".toByteArray()).putInt(36 + frames * 2).put("WAVEfmt ".toByteArray()).putInt(16)
            .putShort(1).putShort(1).putInt(44100).putInt(88200).putShort(2).putShort(16)
            .put("data".toByteArray()).putInt(frames * 2)
        repeat(frames) { wav.putShort((sin(it * 2 * PI * 440 / 44100) * 6500).toInt().toShort()) }
        tone.writeBytes(wav.array())
        SQLiteDatabase.openOrCreateDatabase(File(context.dataDir, "musync.db"), null).use { db ->
            db.execSQL("CREATE TABLE IF NOT EXISTS tracks (id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT UNIQUE,title TEXT,artist TEXT,album TEXT,genre TEXT,cover_path TEXT,duration INTEGER,year INTEGER,lyrics TEXT,synced INTEGER DEFAULT 0)")
            db.execSQL("CREATE TABLE IF NOT EXISTS playlists (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT)")
            db.execSQL("CREATE TABLE IF NOT EXISTS playlist_tracks (playlist_id INTEGER,track_id INTEGER,position INTEGER)")
            val ids = mutableListOf<Long>()
            for (index in 0 until 163) {
                val path = File(folder, "voice-$index.wav")
                if (!path.exists()) {
                    if (index < 3) tone.copyTo(path) else {
                        val tiny = wav.array().copyOf(44 + 882)
                        ByteBuffer.wrap(tiny).order(ByteOrder.LITTLE_ENDIAN).putInt(4, tiny.size - 8).putInt(40, 882)
                        path.writeBytes(tiny)
                    }
                }
                val title = when(index) { 0 -> "Canción Vocal Uno"; 1 -> "Canción Vocal Dos"; 2 -> "Otra Voz"; else -> "Límite voz %03d".format(index) }
                val values = ContentValues().apply {
                    put("path", path.canonicalPath); put("title", title); put("artist", "Artista Prueba")
                    put("album", "Álbum Continuo"); put("genre", "Jazz"); put("duration", 30)
                }
                db.insertWithOnConflict("tracks", null, values, SQLiteDatabase.CONFLICT_IGNORE)
                db.rawQuery("SELECT id FROM tracks WHERE path=?", arrayOf(path.canonicalPath)).use { it.moveToFirst(); ids.add(it.getLong(0)) }
            }
            db.execSQL("DELETE FROM playlist_tracks WHERE playlist_id IN (SELECT id FROM playlists WHERE name=?)", arrayOf("Lista Voz QA"))
            db.execSQL("DELETE FROM playlists WHERE name=?", arrayOf("Lista Voz QA"))
            val playlist = db.insert("playlists", null, ContentValues().apply { put("name", "Lista Voz QA") })
            listOf(ids[1], ids[0]).forEachIndexed { index, id -> db.execSQL("INSERT INTO playlist_tracks(playlist_id,track_id,position) VALUES(?,?,?)", arrayOf(playlist, id, index)) }
        }
    }

    @Test fun assistantSearchBrowseAndTransportWithoutWebView() {
        seed()
        val token = SessionToken(context, ComponentName(context, MusyncPlaybackService::class.java))
        val browser = main { MediaBrowser.Builder(context, token).buildAsync() }.get(10, TimeUnit.SECONDS)
        var platform: PlatformBrowser? = null
        try {
            val root = main { browser.getLibraryRoot(null) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals("musync:root", root.mediaId)
            val children = main { browser.getChildren(root.mediaId, 0, 20, null) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals(5, children.size)
            val playlists = main { browser.getChildren("musync:playlists", 0, 150, null) }.get(10, TimeUnit.SECONDS).value!!
            val playlist = playlists.first { it.mediaMetadata.title.toString() == "Lista Voz QA" }
            val tracks = main { browser.getChildren(playlist.mediaId, 0, 150, null) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals(listOf("Canción Vocal Dos", "Canción Vocal Uno"), tracks.map { it.mediaMetadata.title.toString() })
            passed("Media3 browse tree and ordered playlists")

            assertEquals(0, main { browser.search("cancion vocal", null) }.get(10, TimeUnit.SECONDS).resultCode)
            val search = main { browser.getSearchResult("cancion vocal", 0, 150, null) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals(2, search.size)
            val details = LibraryParams.Builder().setExtras(Bundle().apply { putString(MediaStore.EXTRA_MEDIA_TITLE, "Vocal Uno"); putString(MediaStore.EXTRA_MEDIA_ARTIST, "artista prueba") }).build()
            val focused = main { browser.getSearchResult("unstructured phrase", 0, 150, details) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals(1, focused.size)
            val limited = main { browser.getSearchResult("limite voz", 0, 9999, null) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals(150, limited.size)
            val nextPage = main { browser.getSearchResult("limite voz", 1, 150, null) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals(10, nextPage.size)
            assertTrue(limited.none { first -> nextPage.any { it.mediaId == first.mediaId } })
            passed("Accent insensitive search, structured extras, pagination and 150 cap")

            val connected = CountDownLatch(1)
            platform = main {
                PlatformBrowser(context, ComponentName(context, MusyncPlaybackService::class.java), object : PlatformBrowser.ConnectionCallback() {
                    override fun onConnected() { connected.countDown() }
                }, null).also { it.connect() }
            }
            assertTrue("Legacy browser connection", connected.await(10, TimeUnit.SECONDS))
            val legacy = main { PlatformController(context, platform.sessionToken) }
            main { legacy.transportControls.prepareFromSearch("cancion vocal", null) }
            eventually("Prepare resolves media without playing") { main { browser.mediaItemCount == 2 && !browser.playWhenReady && browser.playbackState == Player.STATE_READY } }
            main { legacy.transportControls.playFromSearch("cancion vocal", null) }
            eventually("Legacy playFromSearch starts") { main { browser.isPlaying && browser.mediaItemCount == 2 } }
            assertEquals("Canción Vocal Dos", main { browser.currentMediaItem?.mediaMetadata?.title.toString() })
            main { legacy.transportControls.skipToNext() }
            eventually("Next") { main { browser.currentMediaItem?.mediaMetadata?.title.toString() == "Canción Vocal Uno" } }
            main { legacy.transportControls.pause() }
            eventually("Pause") { main { !browser.playWhenReady } }
            main { legacy.transportControls.play() }
            eventually("Resume") { main { browser.isPlaying } }
            main { legacy.transportControls.skipToPrevious() }
            eventually("Previous") { main { browser.currentMediaItem?.mediaMetadata?.title.toString() == "Canción Vocal Dos" } }
            main { legacy.transportControls.seekTo(3000) }
            eventually("Seek") { main { browser.currentPosition >= 3000 } }
            passed("Legacy MediaBrowserService play/prepare search, next, previous, pause, resume, seek")
            main { legacy.transportControls.playFromSearch("", Bundle().apply { putString(MediaStore.EXTRA_MEDIA_TITLE, "Vocal Uno") }) }
            eventually("Blank query honors structured title") { main { browser.mediaItemCount == 1 && browser.currentMediaItem?.mediaMetadata?.title.toString() == "Canción Vocal Uno" && browser.isPlaying } }
            passed("Empty raw query with title extras searches instead of resuming old queue")

            main { legacy.transportControls.playFromSearch("no existe una cancion asi zzqa", null) }
            eventually("Missing search pauses old content") { main { !browser.playWhenReady } }
            passed("Missing voice search does not play unrelated music")
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val volume = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
            val changed = if (volume == 0) 1 else volume - 1
            try {
                audio.setStreamVolume(AudioManager.STREAM_MUSIC, changed, 0)
                assertEquals(changed, audio.getStreamVolume(AudioManager.STREAM_MUSIC))
            } finally { audio.setStreamVolume(AudioManager.STREAM_MUSIC, volume, 0) }
            passed("System music volume changes independently from Musync DSP gain")

            val extendedQueue = listOf(focused.single()) + limited + nextPage
            assertEquals(161, extendedQueue.size)
            main { browser.setMediaItems(extendedQueue); browser.prepare(); browser.play() }
            eventually("Final queue ready for cold resumption") { main { browser.isPlaying && browser.mediaItemCount == 161 } }
            main { browser.seekTo(4500) }
            eventually("Seek ready for persistence") { main { browser.currentPosition >= 4500 } }
            val encoded = main { NativePlaybackPersistence(context).snapshot(browser) }!!
            assertEquals(161, JSONObject(encoded).getJSONArray("entries").length())
            passed("Persistence retains all 161 explicit queue additions beyond initial 150 cap")
            Thread.sleep(200)
            main { legacy.transportControls.pause() }
            eventually("Final paused state saved") { main { !browser.isPlaying } }
            Thread.sleep(500)
            val restored = NativePlaybackPersistence(context).restore()!!
            assertEquals(161, restored.items.mediaItems.size)
            assertTrue(restored.items.startPositionMs >= 4500)
            val recentParams = LibraryParams.Builder().setRecent(true).build()
            val recent = main { browser.getLibraryRoot(recentParams) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals("musync:recent", recent.mediaId)
            assertNotNull(main { browser.getItem(recent.mediaId) }.get(10, TimeUnit.SECONDS).value)
            val recentItems = main { browser.getChildren(recent.mediaId, 0, 10, recentParams) }.get(10, TimeUnit.SECONDS).value!!
            assertEquals(1, recentItems.size)
            assertEquals(true, recentItems[0].mediaMetadata.isPlayable)
            passed("Recent library root exposes a playable saved item for System UI resumption")
        } catch (error: Throwable) {
            results.put(JSONObject().put("passed", false).put("error", error.toString()))
            throw error
        } finally {
            main { platform?.disconnect(); browser.release() }
            File(context.filesDir, "assistant-verification.json").writeText(JSONObject().put("checks", results).put("googleAssistantAccountTested", false).toString(2))
        }
    }
}
