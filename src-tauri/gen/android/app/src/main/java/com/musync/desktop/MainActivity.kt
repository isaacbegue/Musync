package com.musync.desktop

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  companion object {
    init {
      try {
        System.loadLibrary("c++_shared")
      } catch (e: Throwable) {
        // Ignored
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    // Ajustar insets para respetar el espacio de la hora, batería y navegación inferior
    val contentView = findViewById<android.view.View>(android.R.id.content)
    if (contentView != null) {
      ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, insets ->
        val statusBars = insets.getInsets(WindowInsetsCompat.Type.statusBars())
        val navBars = insets.getInsets(WindowInsetsCompat.Type.navigationBars())
        view.setPadding(statusBars.left, statusBars.top, statusBars.right, navBars.bottom)
        insets
      }
    }

    try {
      window.statusBarColor = android.graphics.Color.parseColor("#0E0E18")
      window.navigationBarColor = android.graphics.Color.parseColor("#0A0A12")
      val controller = WindowInsetsControllerCompat(window, window.decorView)
      controller.isAppearanceLightStatusBars = false
      controller.isAppearanceLightNavigationBars = false
    } catch (e: Throwable) {
      // Ignored
    }

    try {
      android.system.Os.setenv("TMPDIR", cacheDir.canonicalPath, true)
    } catch (e: Throwable) {
      // Ignored
    }
    val appCtx = applicationContext
    Thread {
      try {
        DownloadContainerManager.ensureInitialized(appCtx)
      } catch (e: Throwable) {
        // Initialized on demand if background warmup fails
      }
    }.start()

    requestStoragePermissions()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
    // Keep Tauri’s ChromeClient: it owns file pickers, permissions and fullscreen.

  }

  private fun requestStoragePermissions() {
    val permissionsToRequest = mutableListOf<String>()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        permissionsToRequest.add(Manifest.permission.READ_MEDIA_AUDIO)
      }
    } else {
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
        permissionsToRequest.add(Manifest.permission.READ_EXTERNAL_STORAGE)
      }
    }
    if (permissionsToRequest.isNotEmpty()) {
      ActivityCompat.requestPermissions(this, permissionsToRequest.toTypedArray(), 1001)
    }
  }
}


