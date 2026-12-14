package com.musync.desktop

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Process
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.provider.MediaStore
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.LibraryResult
import androidx.media3.session.SessionError
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.SettableFuture
import java.util.concurrent.Executors
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/** Owns decoder, DSP, playlist and session. No Javascript is required to move
 * between tracks or to respond to lock-screen/Bluetooth/headphone controls. */
@UnstableApi
class MusyncPlaybackService : MediaLibraryService() {
    private var mediaSession: MediaLibrarySession? = null
    private lateinit var catalog: MusyncMediaCatalog
    private lateinit var persistence: NativePlaybackPersistence
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val saveTicker = object : Runnable {
        override fun run() { savePlayback(); main.postDelayed(this, 5000) }
    }
    private fun <T> background(work: () -> T): ListenableFuture<T> {
        val result = SettableFuture.create<T>()
        io.execute { try { result.set(work()) } catch (error: Exception) { result.setException(error) } }
        return result
    }
    private fun recentRoot(): MediaItem = MediaItem.Builder().setMediaId("musync:recent").setMediaMetadata(MediaMetadata.Builder()
        .setTitle("Última reproducción").setIsBrowsable(true).setIsPlayable(false).build()).build()
    private fun savePlayback() {
        val player = mediaSession?.player ?: return
        persistence.saveSettings(NativeAudioState.settings, player.volume)
        persistence.snapshot(player)?.let { json -> io.execute { runCatching { persistence.write(json) } } }
    }

    override fun onCreate() {
        super.onCreate()
        catalog = MusyncMediaCatalog(this)
        persistence = NativePlaybackPersistence(this)
        val (savedSettings, savedVolume) = persistence.restoreSettings()
        NativeAudioState.settings = savedSettings
        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(context: Context, enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean): AudioSink = DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(false)
                .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                .setAudioProcessors(arrayOf(MusyncAudioProcessor()))
                .build()
        }
        val player = ExoPlayer.Builder(this, renderers).build().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
            setHandleAudioBecomingNoisy(true)
            setWakeMode(C.WAKE_MODE_LOCAL)
            volume = savedVolume
            addListener(object : Player.Listener {
                override fun onEvents(player: Player, events: Player.Events) {
                    if (events.containsAny(Player.EVENT_TIMELINE_CHANGED, Player.EVENT_MEDIA_ITEM_TRANSITION,
                        Player.EVENT_IS_PLAYING_CHANGED, Player.EVENT_POSITION_DISCONTINUITY, Player.EVENT_VOLUME_CHANGED)) savePlayback()
                }
            })
        }
        val sessionActivity = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        io.execute {
            val saved = persistence.restore()
            if (saved != null && saved.items.mediaItems.isNotEmpty()) {
                main.post {
                    if (player.mediaItemCount == 0) {
                        player.setMediaItems(saved.items.mediaItems, saved.items.startIndex, saved.items.startPositionMs)
                        player.repeatMode = saved.repeat
                        player.prepare()
                    }
                }
            }
        }
        mediaSession = MediaLibrarySession.Builder(this, player, object : MediaLibrarySession.Callback {
                override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
                    val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon()
                    // Android's system, Bluetooth and headset controllers keep ordinary transport
                    // controls. Only Musync's UID can alter DSP or retrieve PCM data.
                    if (controller.uid == Process.myUid()) {
                        commands.add(SessionCommand("musync.settings", Bundle.EMPTY))
                        commands.add(SessionCommand("musync.state", Bundle.EMPTY))
                    }
                    return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                        .setAvailableSessionCommands(commands.build()).build()
                }
                override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo,
                    command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
                    if (controller.uid != Process.myUid()) return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_PERMISSION_DENIED))
                    return when (command.customAction) {
                        "musync.settings" -> {
                            val bands = args.getDoubleArray("bands")?.toList() ?: List(5) { 0.0 }
                            if (bands.any { !it.isFinite() }) return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_BAD_VALUE))
                            NativeAudioState.settings = MusyncDspSettings(args.getBoolean("enabled"),
                                List(5) { bands.getOrElse(it) { 0.0 }.coerceIn(-12.0, 12.0) }, args.getBoolean("normalize"), args.getBoolean("boost"),
                                args.getDouble("normalizationIntensity", 100.0).takeIf { it.isFinite() }?.coerceIn(0.0, 100.0) ?: 100.0,
                                args.getDouble("quietGainDb", 10.0).takeIf { it.isFinite() }?.coerceIn(0.0, 18.0) ?: 10.0,
                                args.getDouble("loudReductionDb", 12.0).takeIf { it.isFinite() }?.coerceIn(0.0, 24.0) ?: 12.0)
                            persistence.saveSettings(NativeAudioState.settings, session.player.volume)
                            Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
                        }
                        "musync.state" -> Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS,
                            Bundle().apply {
                                putIntArray("frequencyData", NativeAudioState.spectrum.toIntArray())
                                val settings = NativeAudioState.settings
                                putBoolean("enabled", settings.enabled); putBoolean("normalize", settings.normalize); putBoolean("boost", settings.boost); putDouble("loudReductionDb", settings.loudReductionDb); putDouble("quietGainDb", settings.quietGainDb); putDouble("normalizationIntensity", settings.normalizationIntensity)
                                putDoubleArray("bands", settings.bands.toDoubleArray())
                            }))
                        else -> Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_NOT_SUPPORTED))
                    }
                }
                override fun onGetLibraryRoot(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, params: LibraryParams?): ListenableFuture<LibraryResult<MediaItem>> =
                    Futures.immediateFuture(LibraryResult.ofItem(if (params?.isRecent == true)
                        recentRoot()
                        else catalog.root(), params))

                override fun onGetItem(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, mediaId: String): ListenableFuture<LibraryResult<MediaItem>> = background {
                    (if (mediaId == "musync:recent") recentRoot() else catalog.item(mediaId))?.let { LibraryResult.ofItem(it, null) }
                        ?: LibraryResult.ofError(SessionError.ERROR_BAD_VALUE)
                }
                override fun onGetChildren(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, parentId: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = background {
                    val items = if (parentId == "musync:recent") {
                        if (page > 0) emptyList() else persistence.restore()?.items?.let { listOf(it.mediaItems[it.startIndex.coerceAtLeast(0)]) } ?: catalog.search("", pageSize = 1)
                    } else catalog.children(parentId, page, pageSize)
                    LibraryResult.ofItemList(items, params)
                }
                override fun onSearch(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, params: LibraryParams?): ListenableFuture<LibraryResult<Void>> {
                    val result = SettableFuture.create<LibraryResult<Void>>()
                    io.execute {
                        try {
                            val count = catalog.count(query, params?.extras)
                            main.post { session.notifySearchResultChanged(browser, query, count, params); result.set(LibraryResult.ofVoid(params)) }
                        } catch (error: Exception) { result.setException(error) }
                    }
                    return result
                }
                override fun onGetSearchResult(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = background {
                    LibraryResult.ofItemList(catalog.search(query, params?.extras, page, pageSize), params)
                }
                override fun onAddMediaItems(session: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: List<MediaItem>): ListenableFuture<List<MediaItem>> = background {
                    mediaItems.flatMap { request ->
                        when {
                            request.requestMetadata.searchQuery != null -> catalog.search(request.requestMetadata.searchQuery.orEmpty(), request.requestMetadata.extras)
                            controller.uid == Process.myUid() && request.localConfiguration != null -> listOf(request)
                            request.mediaId.isNotBlank() -> listOfNotNull(catalog.item(request.mediaId)?.takeIf { it.mediaMetadata.isPlayable == true })
                            request.requestMetadata.mediaUri != null -> listOfNotNull(catalog.byUri(request.requestMetadata.mediaUri!!))
                            else -> emptyList()
                        }
                    }
                }
                override fun onSetMediaItems(session: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: List<MediaItem>, startIndex: Int, startPositionMs: Long): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
                    val metadata = mediaItems.singleOrNull()?.requestMetadata
                    val query = metadata?.searchQuery
                    val hasSearchFields = listOf(MediaStore.EXTRA_MEDIA_TITLE, MediaStore.EXTRA_MEDIA_ARTIST,
                        MediaStore.EXTRA_MEDIA_ALBUM, MediaStore.EXTRA_MEDIA_GENRE, MediaStore.EXTRA_MEDIA_PLAYLIST)
                        .any { !metadata?.extras?.getString(it).isNullOrBlank() }
                    val resumeRequest = query != null && query.isBlank() && !hasSearchFields
                    // Empty voice queries resume current media instead of replacing its queue.
                    if (resumeRequest && session.player.mediaItemCount > 0) {
                        val current = session.player
                        return Futures.immediateFuture(MediaSession.MediaItemsWithStartPosition(
                            (0 until current.mediaItemCount).map(current::getMediaItemAt), current.currentMediaItemIndex, current.currentPosition))
                    }
                    if (resumeRequest) return onPlaybackResumption(session, controller)
                    val resolved = onAddMediaItems(session, controller, mediaItems)
                    val result = SettableFuture.create<MediaSession.MediaItemsWithStartPosition>()
                    resolved.addListener({
                        try {
                            val items = resolved.get()
                            if (items.isEmpty()) {
                                session.player.pause()
                                session.sendError(controller, SessionError(SessionError.ERROR_BAD_VALUE, "No hay canciones disponibles para esa búsqueda", Bundle.EMPTY))
                                result.setException(IllegalArgumentException("No hay canciones disponibles para esa búsqueda"))
                            } else result.set(MediaSession.MediaItemsWithStartPosition(items,
                                if (query != null) 0 else startIndex, if (query != null) 0 else startPositionMs))
                        } catch (error: Exception) { result.setException(error) }
                    }, { command -> main.post(command) })
                    return result
                }
                override fun onPlaybackResumption(session: MediaSession, controller: MediaSession.ControllerInfo): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
                    val result = SettableFuture.create<MediaSession.MediaItemsWithStartPosition>()
                    io.execute {
                        try {
                            val saved = persistence.restore()
                            val items = saved?.items ?: MediaSession.MediaItemsWithStartPosition(catalog.search(""), 0, 0)
                            main.post {
                                if (saved != null) session.player.repeatMode = saved.repeat
                                if (items.mediaItems.isEmpty()) {
                                    session.sendError(controller, SessionError(SessionError.ERROR_BAD_VALUE, "Importa música en Musync para comenzar", Bundle.EMPTY))
                                    result.setException(IllegalStateException("Importa música en Musync para comenzar"))
                                } else result.set(items)
                            }
                        } catch (error: Exception) { result.setException(error) }
                    }
                    return result
                }
                override fun onMediaButtonEvent(
                    session: MediaSession,
                    controllerInfo: MediaSession.ControllerInfo,
                    intent: Intent
                ): Boolean {
                    val keyEvent = if (android.os.Build.VERSION.SDK_INT >= 33) {
                        intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
                    } else {
                        @Suppress("DEPRECATION")
                        intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
                    }
                    if (keyEvent != null) {
                        val isDown = keyEvent.action == KeyEvent.ACTION_DOWN && keyEvent.repeatCount == 0
                        when (keyEvent.keyCode) {
                            KeyEvent.KEYCODE_MEDIA_PLAY -> {
                                if (isDown) resumeOrPlay(session)
                                return true
                            }
                            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                                if (isDown) session.player.pause()
                                return true
                            }
                            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
                            KeyEvent.KEYCODE_HEADSETHOOK -> {
                                if (isDown) {
                                    if (session.player.playWhenReady) {
                                        session.player.pause()
                                    } else {
                                        resumeOrPlay(session)
                                    }
                                }
                                return true
                            }
                            KeyEvent.KEYCODE_MEDIA_STOP -> {
                                if (isDown) session.player.stop()
                                return true
                            }
                            KeyEvent.KEYCODE_MEDIA_NEXT -> {
                                if (isDown) session.player.seekToNext()
                                return true
                            }
                            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                                if (isDown) session.player.seekToPrevious()
                                return true
                            }
                        }
                    }
                    return super.onMediaButtonEvent(session, controllerInfo, intent)
                }
            }).setSessionActivity(sessionActivity).build()
        main.postDelayed(saveTicker, 5000)
    }

    private fun resumeOrPlay(session: MediaSession) {
        val player = session.player
        if (player.mediaItemCount == 0) {
            io.execute {
                val saved = persistence.restore()
                main.post {
                    if (saved != null && saved.items.mediaItems.isNotEmpty()) {
                        player.setMediaItems(saved.items.mediaItems, saved.items.startIndex, saved.items.startPositionMs)
                        player.repeatMode = saved.repeat
                        player.prepare()
                        player.play()
                    } else {
                        val all = catalog.search("")
                        if (all.isNotEmpty()) {
                            player.setMediaItems(all, 0, 0)
                            player.prepare()
                            player.play()
                        }
                    }
                }
            }
        } else {
            if (player.playbackState == Player.STATE_IDLE) {
                player.prepare()
            } else if (player.playbackState == Player.STATE_ENDED) {
                player.seekTo(0, 0)
                player.prepare()
            }
            player.play()
        }
    }

    // Legacy bind uses a placeholder without the caller UID. Authorize the
    // actual caller later in onConnect; rejecting the placeholder breaks every
    // platform MediaBrowser, including Assistant and System UI resumption.
    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = mediaSession

    override fun onDestroy() {
        main.removeCallbacks(saveTicker)
        savePlayback()
        mediaSession?.run { player.release(); release() }
        io.shutdown()
        mediaSession = null
        super.onDestroy()
    }
}
