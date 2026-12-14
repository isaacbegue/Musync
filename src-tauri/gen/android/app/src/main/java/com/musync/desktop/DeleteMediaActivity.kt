package com.musync.desktop

import android.app.Activity
import android.app.RecoverableSecurityException
import android.content.ContentUris
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.media.MediaScannerConnection
import java.io.File

/** App-private bridge to Android's per-selection media deletion consent. */
class DeleteMediaActivity : Activity() {
    private var paths = arrayListOf<String>()
    private var privatePaths = arrayListOf<String>()
    private var mediaUris = arrayListOf<String>()
    private var deleted = arrayListOf<String>()
    private var waiting = false
    private var completing = false
    private var legacyIndex = 0
    private val requestCode = 8701
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())
    private val preparationTimeout = Runnable {
        finishResult("Android tardó demasiado en localizar las canciones. No se inició el borrado; puedes volver a intentarlo.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setFinishOnTouchOutside(false)
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT) { handleBack() }
        }
        val label = android.widget.TextView(this).apply {
            text = "Preparando la eliminación de las canciones seleccionadas…"
            setPadding(32, 32, 32, 32)
        }
        setContentView(label)
        if (savedInstanceState != null) {
            paths = savedInstanceState.getStringArrayList("paths") ?: arrayListOf()
            privatePaths = savedInstanceState.getStringArrayList("private") ?: arrayListOf()
            mediaUris = savedInstanceState.getStringArrayList("uris") ?: arrayListOf()
            deleted = savedInstanceState.getStringArrayList("deleted") ?: arrayListOf()
            waiting = savedInstanceState.getBoolean("waiting")
            legacyIndex = savedInstanceState.getInt("index")
            if (waiting) return
        } else paths = intent.getStringArrayListExtra("paths") ?: arrayListOf()
        if (paths.isEmpty() || paths.size > 2000 || paths.distinct().size != paths.size) {
            finishResult("Selecciona entre 1 y 2000 canciones para eliminar."); return
        }
        if (Build.VERSION.SDK_INT < 29 && checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            waiting = true
            requestPermissions(arrayOf(android.Manifest.permission.WRITE_EXTERNAL_STORAGE), 8702)
        } else startPreparation()
    }

    private fun handleBack() {
        // Once a worker can mutate files, its verified result must resolve IPC.
        // The separate Android permission dialog remains cancellable normally.
        if (!waiting && !completing) finishResult("Eliminación cancelada. Se conservaron las canciones.", true)
    }

    @Deprecated("Compatibility back handling for Android below 13")
    override fun onBackPressed() { handleBack() }

    private fun startPreparation() {
        handler.postDelayed(preparationTimeout, 30000)
        Thread { prepare() }.start()
    }

    override fun onRequestPermissionsResult(request: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(request, permissions, results)
        if (request != 8702) return
        waiting = false
        if (results.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) startPreparation()
        else finishResult("El permiso para borrar archivos no fue concedido. Se conservaron las canciones.", true)
    }

    override fun onDestroy() {
        handler.removeCallbacks(preparationTimeout)
        super.onDestroy()
    }

    override fun onSaveInstanceState(out: Bundle) {
        out.putStringArrayList("paths", paths); out.putStringArrayList("private", privatePaths)
        out.putStringArrayList("uris", mediaUris); out.putStringArrayList("deleted", deleted)
        out.putBoolean("waiting", waiting); out.putInt("index", legacyIndex)
        super.onSaveInstanceState(out)
    }

    private fun exactAudioUri(path: String): Uri? {
        val collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        val projection = arrayOf(MediaStore.Audio.Media._ID)
        val selection = "${MediaStore.Audio.Media.DATA} = ?"
        val args = arrayOf(path)
        val cursor = if (Build.VERSION.SDK_INT >= 30) contentResolver.query(collection, projection, Bundle().apply {
            putString(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION, selection)
            putStringArray(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, args)
            putInt(MediaStore.QUERY_ARG_MATCH_TRASHED, MediaStore.MATCH_INCLUDE)
        }, null) else contentResolver.query(collection, projection, selection, args, null)
        cursor?.use {
            if (!it.moveToFirst()) return null
            val id = it.getLong(0)
            check(!it.moveToNext()) { "Android encontró más de un registro para la canción; vuelve a analizar la biblioteca." }
            return ContentUris.withAppendedId(collection, id)
        }
        return null
    }

    private fun prepare() {
        try {
            privatePaths.clear(); mediaUris.clear()
            val data = applicationInfo.dataDir.let { File(it).canonicalFile }
            val shared = arrayListOf<String>()
            for (path in paths) {
                val file = File(path)
                check(file.isFile && file.canonicalPath == path) { "No se puede verificar esta canción. Revisa el permiso de música y vuelve a analizar la carpeta." }
                if (path.startsWith(data.path + File.separator) || Build.VERSION.SDK_INT < 29) privatePaths.add(path)
                else shared.add(path)
            }
            val missing = shared.filter { exactAudioUri(it) == null }
            if (missing.isEmpty()) prepareConsent(shared)
            else {
                val left = java.util.concurrent.atomic.AtomicInteger(missing.size)
                MediaScannerConnection.scanFile(this, missing.toTypedArray(), null) { _, _ ->
                    if (left.decrementAndGet() == 0) Thread { prepareConsent(shared) }.start()
                }
            }
        } catch (e: Exception) { finishResult(e.message ?: "Android no permitió consultar las canciones seleccionadas.") }
    }

    private fun prepareConsent(shared: List<String>) {
        try {
            mediaUris = ArrayList(shared.map { exactAudioUri(it)?.toString()
                ?: error("Android no registró la canción como audio. Revisa la carpeta o elimínala con el administrador de archivos.") })
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                handler.removeCallbacks(preparationTimeout)
                try {
                    if (mediaUris.isEmpty()) { completing = true; Thread { deletePrivateAndFinish() }.start() }
                    else if (Build.VERSION.SDK_INT >= 30) {
                        val request = MediaStore.createDeleteRequest(contentResolver, mediaUris.map(Uri::parse))
                        waiting = true
                        startIntentSenderForResult(request.intentSender, requestCode, null, 0, 0, 0)
                    } else { completing = true; Thread { deleteLegacyMedia() }.start() }
                } catch (e: Exception) { finishResult(e.message ?: "No se pudo solicitar autorización de borrado.") }
            }
        } catch (e: Exception) { finishResult(e.message ?: "No se puede resolver la canción en Android.") }
    }

    private fun verifyMediaDeleted(): Boolean {
        var allDeleted = true
        val shared = paths.filterNot { it in privatePaths }
        for ((index, uri) in mediaUris.withIndex()) {
            val exists = contentResolver.query(Uri.parse(uri), arrayOf(MediaStore.Audio.Media._ID), null, null, null)?.use { it.moveToFirst() }
                ?: error("No se pudo verificar el resultado de Android.")
            // The exact URI was resolved from this path before asking the user.
            val path = shared[index]
            if (!exists && !File(path).exists()) { if (path !in deleted) deleted.add(path) }
            else allDeleted = false
        }
        return allDeleted
    }

    private fun deleteLegacyMedia() {
        try {
            while (legacyIndex < mediaUris.size) {
                try {
                    contentResolver.delete(Uri.parse(mediaUris[legacyIndex]), null, null)
                    legacyIndex++
                } catch (e: RecoverableSecurityException) {
                    if (Build.VERSION.SDK_INT < 29) throw e
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        try { waiting = true; startIntentSenderForResult(e.userAction.actionIntent.intentSender, requestCode, null, 0, 0, 0) }
                        catch (failure: Exception) { finishResult(failure.message ?: "No se pudo pedir permiso para eliminar.") }
                    }
                    return
                }
            }
            if (verifyMediaDeleted()) deletePrivateAndFinish()
            else finishResult("Android no eliminó todas las canciones. Las no eliminadas se conservan en la biblioteca.")
        } catch (e: Exception) {
            runCatching { verifyMediaDeleted() }
            finishResult(e.message ?: "Android no permitió borrar la canción.")
        }
    }

    private fun deletePrivateAndFinish() {
        try {
            for (path in privatePaths) {
                val file = File(path)
                check(file.isFile && file.canonicalPath == path) { "La ruta de la canción cambió; se conservó." }
                check(file.delete() && !file.exists()) { "No se pudo eliminar la canción. Revisa los permisos de almacenamiento." }
                deleted.add(path)
            }
            finishResult()
        } catch (e: Exception) { finishResult(e.message ?: "No se pudo eliminar el archivo.") }
    }

    @Deprecated("Activity result bridge for Android media consent")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request, result, data)
        if (request != requestCode) return
        waiting = false
        completing = true
        if (result != RESULT_OK) {
            Thread { runCatching { verifyMediaDeleted() }; finishResult("Eliminación cancelada. Se conservaron las canciones no eliminadas.", true) }.start()
        } else Thread {
            try {
                if (Build.VERSION.SDK_INT >= 30) {
                    if (verifyMediaDeleted()) deletePrivateAndFinish()
                    else finishResult("Android no confirmó la eliminación de todas las canciones. Las restantes siguen en la biblioteca.")
                } else deleteLegacyMedia()
            } catch (e: Exception) { finishResult(e.message ?: "No se pudo comprobar el borrado.") }
        }.start()
    }

    private fun finishResult(error: String? = null, cancelled: Boolean = false) {
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            handler.removeCallbacks(preparationTimeout)
            setResult(RESULT_OK, Intent().putStringArrayListExtra("deletedPaths", deleted).putExtra("error", error).putExtra("cancelled", cancelled))
            finish()
        }
    }
}
