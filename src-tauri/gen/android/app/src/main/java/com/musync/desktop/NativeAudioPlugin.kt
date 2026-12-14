package com.musync.desktop

import android.app.Activity
import android.content.ComponentName
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray
import java.io.File

@InvokeArg
class AudioEntry {
    var path: String = ""
    var title: String? = null
    var artist: String? = null
    var album: String? = null
    var cover_path: String? = null
    var queueEntryId: String? = null
}
@InvokeArg
class AudioSettings {
    var enabled: Boolean = false
    var bands: List<Double> = List(5) { 0.0 }
    var normalize: Boolean = false
    var boost: Boolean = false
    var normalizationIntensity: Double = 100.0
    var quietGainDb: Double = 10.0
    var loudReductionDb: Double = 12.0
    var preset: String? = null
}
@InvokeArg
class AudioArgs {
    var action: String = "snapshot"
    var entries: List<AudioEntry> = emptyList()
    var currentEntryId: String? = null
    var repeat: String = "off"
    var path: String = ""
    var seconds: Double = 0.0
    var volume: Double = 1.0
    var settings: AudioSettings? = null
}
@InvokeArg
class AudioSubscribeArgs { lateinit var onEvent: Channel }
@InvokeArg
class StorageAccessArgs { var request: Boolean = false }
@InvokeArg
class DeleteMediaArgs { var paths: List<String> = emptyList() }
@InvokeArg
class ScanDownloadedMediaArgs { var path: String = "" }
@InvokeArg
class ImportCookieUriArgs { var uri: String = "" }

object DownloadContainerManager {
    private const val BUNDLED_YTDLP_VERSION = "2026.07.04"
    private const val PREFS_NAME = "musync_download_container"
    private const val KEY_BUNDLED_VERSION = "bundled_ytdlp_version"

    @Synchronized
    fun ensureInitialized(appContext: android.content.Context): JSObject {
        val canonicalCache = appContext.cacheDir.canonicalFile
        try {
            android.system.Os.setenv("TMPDIR", canonicalCache.absolutePath, true)
        } catch (_: Throwable) {}

        com.yausername.youtubedl_android.YoutubeDL.getInstance().init(appContext)
        com.yausername.ffmpeg.FFmpeg.getInstance().init(appContext)

        val baseDir = File(appContext.noBackupFilesDir, com.yausername.youtubedl_android.YoutubeDL.baseName).canonicalFile
        val packagesDir = File(baseDir, "packages")
        val binDir = File(appContext.applicationInfo.nativeLibraryDir).canonicalFile
        val pythonPath = File(binDir, "libpython.so")
        val ffmpegPath = File(binDir, "libffmpeg.so")
        val quickJsPath = File(binDir, "libqjs.so")
        val pythonDir = File(packagesDir, "python")
        val ffmpegDir = File(packagesDir, "ffmpeg")
        val aria2cDir = File(packagesDir, "aria2c")
        val ytdlpDir = File(baseDir, com.yausername.youtubedl_android.YoutubeDL.ytdlpDirName)
        if (!ytdlpDir.exists()) ytdlpDir.mkdirs()
        val ytdlpPath = File(ytdlpDir, com.yausername.youtubedl_android.YoutubeDL.ytdlpBin)

        val prefs = appContext.getSharedPreferences(PREFS_NAME, android.content.Context.MODE_PRIVATE)
        if (!ytdlpPath.exists() || prefs.getString(KEY_BUNDLED_VERSION, null) != BUNDLED_YTDLP_VERSION) {
            val tempFile = File(ytdlpDir, "yt-dlp.tmp")
            appContext.resources.openRawResource(R.raw.ytdlp).use { input ->
                tempFile.outputStream().use { output ->
                    input.copyTo(output)
                }
            }
            if (ytdlpPath.exists()) ytdlpPath.delete()
            tempFile.renameTo(ytdlpPath)
            prefs.edit().putString(KEY_BUNDLED_VERSION, BUNDLED_YTDLP_VERSION).apply()
        }

        val ldLibraryPath = listOf(
            "${pythonDir.absolutePath}/usr/lib",
            "${ffmpegDir.absolutePath}/usr/lib",
            "${aria2cDir.absolutePath}/usr/lib",
            binDir.absolutePath
        ).joinToString(":")
        val sslCertFile = "${pythonDir.absolutePath}/usr/etc/tls/cert.pem"
        val pythonHome = "${pythonDir.absolutePath}/usr"

        return JSObject().apply {
            put("pythonPath", pythonPath.absolutePath)
            put("ytdlpPath", ytdlpPath.absolutePath)
            put("ffmpegPath", ffmpegPath.absolutePath)
            put("quickJsPath", if (quickJsPath.exists()) quickJsPath.absolutePath else org.json.JSONObject.NULL)
            put("ldLibraryPath", ldLibraryPath)
            put("sslCertFile", sslCertFile)
            put("pythonHome", pythonHome)
            put("tmpDir", canonicalCache.absolutePath)
            put("binDir", binDir.absolutePath)
        }
    }
}

/** Only app-owned Tauri IPC reaches these commands. No JavascriptInterface is
 * added to the WebView or to third-party browser content. */
@UnstableApi
@TauriPlugin
class NativeAudioPlugin(private val activity: Activity) : Plugin(activity) {
    private val deletionPending = java.util.concurrent.atomic.AtomicBoolean(false)

    @Command
    fun initDownloadContainer(invoke: Invoke) {
        val appContext = activity.applicationContext
        Thread {
            try {
                invoke.resolve(DownloadContainerManager.ensureInitialized(appContext))
            } catch (e: Throwable) {
                invoke.reject(e.message ?: "No se pudo inicializar el contenedor de descargas en Android")
            }
        }.start()
    }

    @Command
    fun scanDownloadedMedia(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ScanDownloadedMediaArgs::class.java)
            if (args.path.isNotBlank()) {
                android.media.MediaScannerConnection.scanFile(
                    activity.applicationContext,
                    arrayOf(args.path),
                    null,
                    null
                )
            }
            invoke.resolve(JSObject())
        } catch (e: Exception) {
            invoke.reject(e.message ?: "No se pudo indexar el archivo multimedia")
        }
    }

    @Command
    fun importCookieUri(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ImportCookieUriArgs::class.java)
            val uri = Uri.parse(args.uri)
            require(uri.scheme == "content") { "Se esperaba un recurso content:// de Android" }
            val maxBytes = 4 * 1024 * 1024
            val bytes = activity.contentResolver.openInputStream(uri)?.use { stream ->
                val buffer = java.io.ByteArrayOutputStream()
                val chunk = ByteArray(8192)
                var total = 0
                while (true) {
                    val read = stream.read(chunk)
                    if (read <= 0) break
                    total += read
                    require(total <= maxBytes) { "El archivo de cookies debe ser de hasta 4 MiB." }
                    buffer.write(chunk, 0, read)
                }
                buffer.toByteArray()
            } ?: error("No se pudo abrir el archivo de cookies seleccionado.")
            val dir = File(activity.filesDir.canonicalFile, "cookies_import")
            if (!dir.exists()) {
                dir.mkdirs()
                dir.setReadable(false, false)
                dir.setReadable(true, true)
                dir.setWritable(false, false)
                dir.setWritable(true, true)
                dir.setExecutable(false, false)
                dir.setExecutable(true, true)
            }
            val target = File(dir, "cookies.txt")
            target.writeBytes(bytes)
            target.setReadable(false, false)
            target.setReadable(true, true)
            target.setWritable(false, false)
            target.setWritable(true, true)
            invoke.resolve(JSObject().apply {
                put("path", target.canonicalPath)
            })
        } catch (e: Exception) {
            invoke.reject(e.message ?: "No se pudo importar el archivo de cookies")
        }
    }

    @Command
    fun deleteMedia(invoke: Invoke) {
        if (!deletionPending.compareAndSet(false, true)) {
            invoke.reject("Ya hay una solicitud de eliminación abierta. Resuélvela antes de continuar.")
            return
        }
        try {
            val args = invoke.parseArgs(DeleteMediaArgs::class.java)
            require(args.paths.isNotEmpty() && args.paths.size <= 2000)
            startActivityForResult(invoke, android.content.Intent(activity, DeleteMediaActivity::class.java)
                .putStringArrayListExtra("paths", ArrayList(args.paths)), "deleteMediaResult")
        } catch (e: Exception) {
            deletionPending.set(false)
            invoke.reject(e.message ?: "No se pudo iniciar el borrado de Android")
        }
    }

    @app.tauri.annotation.ActivityCallback
    fun deleteMediaResult(invoke: Invoke, result: androidx.activity.result.ActivityResult) {
        deletionPending.set(false)
        val data = result.data
        invoke.resolve(JSObject().apply {
            put("deletedPaths", JSONArray(data?.getStringArrayListExtra("deletedPaths") ?: emptyList<String>()))
            put("cancelled", data?.getBooleanExtra("cancelled", false) ?: true)
            put("error", data?.getStringExtra("error") ?: if (result.resultCode != Activity.RESULT_OK) "Eliminación cancelada" else org.json.JSONObject.NULL)
        })
    }
    @Command
    fun metadataStorageAccess(invoke: Invoke) {
        val request = invoke.parseArgs(StorageAccessArgs::class.java).request
        val granted = if (android.os.Build.VERSION.SDK_INT >= 30) android.os.Environment.isExternalStorageManager()
            else ContextCompat.checkSelfPermission(activity, android.Manifest.permission.WRITE_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (request && !granted) {
            activity.runOnUiThread {
                try {
                    if (android.os.Build.VERSION.SDK_INT >= 30) {
                        activity.startActivity(android.content.Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                            android.net.Uri.parse("package:${activity.packageName}")))
                    } else {
                        androidx.core.app.ActivityCompat.requestPermissions(activity, arrayOf(android.Manifest.permission.WRITE_EXTERNAL_STORAGE), 1002)
                    }
                    invoke.resolve(JSObject().apply { put("granted", false) })
                } catch (e: Exception) { invoke.reject(e.message ?: "Abre los permisos de archivos de Musync en Ajustes de Android") }
            }
        } else invoke.resolve(JSObject().apply { put("granted", granted) })
    }
    private var future: ListenableFuture<MediaController>? = null
    private var controller: MediaController? = null
    private var events: Channel? = null
    private var visible = true
    private val handler = Handler(Looper.getMainLooper())
    private var error: String? = null
    private var spectrumCache: List<Int> = List(128) { 0 }
    private var spectrumPending = false
    private var queueRevision = 0L
    private var queueIdentity = emptyList<Pair<String, String?>>()
    private fun refreshQueueRevision(player: Player) {
        val identity = (0 until player.mediaItemCount).map { index -> player.getMediaItemAt(index).let { it.mediaId to pathOf(it) } }
        if (identity != queueIdentity) { queueIdentity = identity; queueRevision++ }
    }
    private val ticker = object : Runnable {
        override fun run() {
            if (visible) { fetchSpectrum(); emit() }
            handler.postDelayed(this, 250)
        }
    }
    private val listener = object : Player.Listener {
        override fun onTimelineChanged(timeline: Timeline, reason: Int) { controller?.let(::refreshQueueRevision) }
        override fun onEvents(player: Player, changed: Player.Events) { if (visible) emit() }
        override fun onPlayerError(exception: PlaybackException) {
            error = "${exception.errorCodeName}: ${exception.localizedMessage ?: "Error de reproducción"}"
            if (visible) emit()
        }
    }

    private fun withPlayer(invoke: Invoke, block: (MediaController) -> Unit) {
        controller?.let { runCatching { block(it) }.onFailure { e -> invoke.reject(e.message ?: "Error Media3") }; return }
        val connection = future ?: MediaController.Builder(activity,
            SessionToken(activity, ComponentName(activity, MusyncPlaybackService::class.java))).buildAsync().also { future = it }
        connection.addListener({
            try {
                val player = connection.get()
                if (controller == null) {
                    controller = player
                    refreshQueueRevision(player)
                    player.addListener(listener)
                    handler.removeCallbacks(ticker)
                    handler.post(ticker)
                }
                block(player)
            } catch (e: Exception) { invoke.reject(e.cause?.message ?: e.message ?: "No se pudo conectar a Media3") }
        }, ContextCompat.getMainExecutor(activity))
    }

    @Command
    fun subscribe(invoke: Invoke) {
        events = invoke.parseArgs(AudioSubscribeArgs::class.java).onEvent
        withPlayer(invoke) { invoke.resolve(JSObject()); emit() }
    }

    @Command
    fun execute(invoke: Invoke) {
        val args = invoke.parseArgs(AudioArgs::class.java)
        withPlayer(invoke) { player ->
            when (args.action) {
                "queue" -> updateQueue(player, args)
                "play" -> {
                    require(args.path.isNotBlank()) { "La canción no tiene ruta" }
                    error = null
                    val index = (0 until player.mediaItemCount).firstOrNull {
                        val item = player.getMediaItemAt(it)
                        if (args.currentEntryId != null) item.mediaId == args.currentEntryId else pathOf(item) == args.path
                    }
                    if (index != null) player.seekTo(index, 0L)
                    else player.setMediaItem(mediaItem(AudioEntry().apply { path = args.path; queueEntryId = args.currentEntryId }, 0))
                    player.prepare()
                    player.play()
                }
                "pause" -> player.pause()
                "resume" -> { error = null; player.prepare(); player.play() }
                "seek" -> { require(args.seconds.isFinite()); player.seekTo((args.seconds.coerceAtLeast(0.0) * 1000).toLong()) }
                "volume" -> { require(args.volume.isFinite()); player.volume = args.volume.toFloat().coerceIn(0f, 1f) }
                "settings" -> args.settings?.let { settings ->
                    require(settings.bands.all { it.isFinite() }) { "Ganancia no válida" }
                    val payload = Bundle().apply {
                        putBoolean("enabled", settings.enabled); putBoolean("normalize", settings.normalize); putBoolean("boost", settings.boost); putDouble("loudReductionDb", settings.loudReductionDb); putDouble("quietGainDb", settings.quietGainDb); putDouble("normalizationIntensity", settings.normalizationIntensity)
                        putDoubleArray("bands", DoubleArray(5) { settings.bands.getOrElse(it) { 0.0 }.coerceIn(-12.0, 12.0) })
                    }
                    val result = player.sendCustomCommand(SessionCommand("musync.settings", Bundle.EMPTY), payload)
                    result.addListener({
                        try {
                            if (result.get().resultCode != SessionResult.RESULT_SUCCESS) invoke.reject("El servicio rechazó el procesamiento de audio")
                            else invoke.resolve(snapshot(player))
                        } catch (e: Exception) { invoke.reject(e.message ?: "Error de procesamiento de audio") }
                    }, ContextCompat.getMainExecutor(activity))
                    return@withPlayer
                }
                "stop" -> { player.stop(); player.clearMediaItems() }
                "snapshot" -> {
                    val result = player.sendCustomCommand(SessionCommand("musync.state", Bundle.EMPTY), Bundle.EMPTY)
                    result.addListener({
                        try {
                            val state = result.get()
                            require(state.resultCode == SessionResult.RESULT_SUCCESS) { "No se pudo consultar el servicio de reproducción" }
                            val extras = state.extras
                            spectrumCache = extras.getIntArray("frequencyData")?.toList() ?: List(128) { 0 }
                            invoke.resolve(snapshot(player, true).apply {
                                put("settings", JSObject().apply {
                                    put("enabled", extras.getBoolean("enabled")); put("normalize", extras.getBoolean("normalize")); put("boost", extras.getBoolean("boost")); put("loudReductionDb", extras.getDouble("loudReductionDb", 12.0)); put("quietGainDb", extras.getDouble("quietGainDb", 10.0)); put("normalizationIntensity", extras.getDouble("normalizationIntensity", 100.0))
                                    put("bands", JSONArray(extras.getDoubleArray("bands")?.toList() ?: List(5) { 0.0 }))
                                })
                            })
                        } catch (e: Exception) { invoke.reject(e.message ?: "No se pudo restaurar la reproducción") }
                    }, ContextCompat.getMainExecutor(activity))
                    return@withPlayer
                }
                else -> error("Acción no permitida")
            }
            invoke.resolve(snapshot(player, args.action == "snapshot"))
        }
    }

    private fun localUri(path: String): Uri {
        val uri = Uri.parse(path)
        require(uri.scheme == null || uri.scheme == "file" || uri.scheme == "content") { "Sólo se admiten archivos locales" }
        return if (uri.scheme == null) Uri.fromFile(File(path)) else uri
    }

    private fun mediaItem(entry: AudioEntry, index: Int): MediaItem {
        require(entry.path.isNotBlank()) { "Ruta vacía en la cola" }
        val metadata = MediaMetadata.Builder().setTitle(entry.title ?: File(entry.path).nameWithoutExtension)
            .setArtist(entry.artist).setAlbumTitle(entry.album)
            .setExtras(android.os.Bundle().apply { putString("musync.path", entry.path) })
        entry.cover_path?.takeIf { it.isNotBlank() }?.let { metadata.setArtworkUri(localUri(it)) }
        return MediaItem.Builder().setMediaId(entry.queueEntryId ?: "$index:${entry.path}")
            .setUri(localUri(entry.path)).setMediaMetadata(metadata.build()).build()
    }

    private fun updateQueue(player: MediaController, args: AudioArgs) {
        require(args.entries.size <= 10000) { "Cola demasiado grande; divide la selección" }
        val items = args.entries.mapIndexed { index, entry -> mediaItem(entry, index) }
        require(items.map { it.mediaId }.distinct().size == items.size) { "Identificadores de cola duplicados" }
        val initial = player.mediaItemCount == 0
        // Apply a minimal edit script: preserve the current decoder and its
        // position when React sends queue updates or reordered occurrences.
        for ((index, item) in items.withIndex()) {
            val existing = (index until player.mediaItemCount).firstOrNull { player.getMediaItemAt(it).mediaId == item.mediaId }
            if (existing == null) player.addMediaItem(index, item)
            else {
                if (existing != index) player.moveMediaItem(existing, index)
                if (player.getMediaItemAt(index) != item) player.replaceMediaItem(index, item)
            }
        }
        if (player.mediaItemCount > items.size) player.removeMediaItems(items.size, player.mediaItemCount)
        player.repeatMode = when (args.repeat) { "one" -> Player.REPEAT_MODE_ONE; "all" -> Player.REPEAT_MODE_ALL; else -> Player.REPEAT_MODE_OFF }
        if (initial && items.isNotEmpty()) {
            val start = items.indexOfFirst { it.mediaId == args.currentEntryId }.coerceAtLeast(0)
            player.seekTo(start, 0L)
        }
    }

    private fun pathOf(item: MediaItem?): String? = item?.mediaMetadata?.extras?.getString("musync.path")
    private fun snapshot(player: MediaController, includeQueue: Boolean = false): JSObject = JSObject().apply {
        put("queueRevision", queueRevision)
        put("path", pathOf(player.currentMediaItem))
        put("queueEntryId", player.currentMediaItem?.mediaId)
        put("position", player.currentPosition.coerceAtLeast(0) / 1000.0)
        put("duration", if (player.duration == C.TIME_UNSET) 0.0 else player.duration.coerceAtLeast(0) / 1000.0)
        put("volume", player.volume.toDouble())
        put("playing", player.playWhenReady && player.playbackState != Player.STATE_ENDED && player.playbackState != Player.STATE_IDLE)
        put("ended", player.playbackState == Player.STATE_ENDED)
        put("error", error)
        put("frequencyData", JSONArray(if (player.isPlaying) spectrumCache else List(128) { 0 }))
        if (includeQueue) {
            put("repeat", when (player.repeatMode) { Player.REPEAT_MODE_ONE -> "one"; Player.REPEAT_MODE_ALL -> "all"; else -> "off" })
            put("entries", JSONArray().apply {
                for (index in 0 until player.mediaItemCount) {
                    val item = player.getMediaItemAt(index)
                    put(JSObject().apply {
                        put("path", pathOf(item)); put("queueEntryId", item.mediaId)
                        put("title", item.mediaMetadata.title); put("artist", item.mediaMetadata.artist)
                        put("album", item.mediaMetadata.albumTitle)
                        put("cover_path", item.mediaMetadata.artworkUri?.toString())
                    })
                }
            })
        }
    }
    private fun emit() { controller?.let { events?.send(snapshot(it)) } }
    private fun fetchSpectrum() {
        val player = controller ?: return
        if (spectrumPending || !player.isPlaying) return
        spectrumPending = true
        val result = player.sendCustomCommand(SessionCommand("musync.state", Bundle.EMPTY), Bundle.EMPTY)
        result.addListener({
            try { spectrumCache = result.get().extras.getIntArray("frequencyData")?.toList() ?: List(128) { 0 } }
            catch (_: Exception) { spectrumCache = List(128) { 0 } }
            finally { spectrumPending = false }
        }, ContextCompat.getMainExecutor(activity))
    }
    override fun onPause() { visible = false }
    override fun onResume() { visible = true; emit() }
    override fun onDestroy(activity: AppCompatActivity) {
        events = null
        handler.removeCallbacks(ticker)
        controller?.removeListener(listener)
        future?.let { MediaController.releaseFuture(it) }
        controller = null; future = null
        // The MediaSessionService continues if music is playing.
    }
}
