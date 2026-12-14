package com.musync.desktop

import android.app.Activity
import android.app.SearchManager
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionError
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture

/** Legacy assistant entry point. A tiny native Activity in the playback
 * process connects to Media3; the Tauri Activity and WebView are not started. */
@UnstableApi
class VoicePlaybackActivity : Activity() {
    private var future: ListenableFuture<MediaController>? = null
    private var requestGeneration = 0L
    private val handler = Handler(Looper.getMainLooper())
    private val timeout = Runnable { Toast.makeText(this, "No se pudo iniciar la música. Abre Musync y revisa la biblioteca.", Toast.LENGTH_LONG).show(); finish() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handlePlaybackIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handlePlaybackIntent(intent)
    }

    private fun handlePlaybackIntent(intent: Intent) {
        val generation = ++requestGeneration
        handler.removeCallbacks(timeout)
        future?.let(MediaController::releaseFuture)
        future = null
        if (intent.action != MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH) { finish(); return }
        val query = intent.getStringExtra(SearchManager.QUERY).orEmpty().take(512)
        val details = Bundle()
        listOf(MediaStore.EXTRA_MEDIA_TITLE, MediaStore.EXTRA_MEDIA_ARTIST, MediaStore.EXTRA_MEDIA_ALBUM,
            MediaStore.EXTRA_MEDIA_GENRE, MediaStore.EXTRA_MEDIA_PLAYLIST, MediaStore.EXTRA_MEDIA_FOCUS).forEach { key ->
            intent.getStringExtra(key)?.take(512)?.let { details.putString(key, it) }
        }
        handler.postDelayed(timeout, 10000)
        val connection = MediaController.Builder(this, SessionToken(this, ComponentName(this, MusyncPlaybackService::class.java)))
            .setListener(object : MediaController.Listener {
                override fun onError(controller: MediaController, sessionError: SessionError) {
                    if (generation == requestGeneration) {
                        Toast.makeText(this@VoicePlaybackActivity, sessionError.message, Toast.LENGTH_LONG).show(); finish()
                    }
                }
            }).buildAsync()
        future = connection
        connection.addListener({
            try {
                if (isFinishing || generation != requestGeneration) return@addListener
                val controller = connection.get()
                if (query.isBlank() && details.isEmpty && controller.mediaItemCount > 0) {
                    controller.prepare(); controller.play(); finish(); return@addListener
                }
                controller.addListener(object : Player.Listener {
                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        if (isPlaying && generation == requestGeneration) finish()
                    }
                })
                val request = MediaItem.Builder().setRequestMetadata(MediaItem.RequestMetadata.Builder()
                    .setSearchQuery(query).setExtras(details).build()).build()
                controller.setMediaItem(request)
                controller.prepare()
                controller.play()
            } catch (error: Exception) {
                if (generation == requestGeneration) {
                    Toast.makeText(this, "No se pudo conectar al reproductor de Musync", Toast.LENGTH_LONG).show(); finish()
                }
            }
        }, ContextCompat.getMainExecutor(this))
    }

    override fun onDestroy() {
        handler.removeCallbacks(timeout)
        future?.let(MediaController::releaseFuture)
        super.onDestroy()
    }
}
