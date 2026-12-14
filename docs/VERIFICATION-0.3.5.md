# Musync 0.3.5

## Cambios

- **Contenedor nativo de descargas embebido en Android**:
  - Empaquetado e inicialización automática de un entorno de ejecución aislado dentro del sandbox de la app Android (`youtubedl-android` `0.18.1` + `ffmpeg` `0.18.1` + `yt-dlp` `2026.07.04` en `res/raw/ytdlp`).
  - Extracción de binarios nativos (`libpython.so`, `libffmpeg.so`, `libffprobe.so`, `libqjs.so`) en `nativeLibraryDir` con contexto SELinux ejecutable (`apk_data_file`) mediante `android:extractNativeLibs="true"` y `useLegacyPackaging = true`, respetando alineación de páginas de 16 KiB en Android 15/16.
  - Configuración aislada de variables de entorno (`LD_LIBRARY_PATH`, `SSL_CERT_FILE`, `PYTHONHOME`, `TMPDIR`, `PYTHONIOENCODING=utf-8`, `PATH`) y soporte del motor JavaScript `QuickJS` (`--js-runtimes quickjs:<libqjs.so>`) y `--ffmpeg-location <libffmpeg.so>`.
- **Almacenamiento temporal compatible con Scoped Storage / FUSE**:
  - Las descargas en Android utilizan una carpeta de preparación (`staging`) dentro de `cacheDir` (sistema de archivos interno `ext4`/`f2fs`) para archivos parciales `.part`/`.ytdl` y recodificación con FFmpeg, publicando únicamente el archivo final en `/storage/emulated/0/Music/<Artista>/<Álbum>/`.
  - Al finalizar cada descarga en Android, se importa automáticamente a la base de datos SQLite local (`import_single_file`) y se indexa en `MediaStore` mediante `MediaScannerConnection.scanFile` (`scanDownloadedMedia`).
- **Importación de cookies Netscape en Android (`content://`)**:
  - Comando nativo `import_cookie_uri` / `importCookieUri` que resuelve URIs `content://` del selector de documentos de Android y las copia de forma privada a la caché interna para usarlas en sesiones autenticadas de `yt-dlp`.

## Verificación

- **Pruebas unitarias y de integración de backend (Rust)**:
  - 66 pruebas unitarias aprobadas (`cargo test --lib`), incluyendo `container_runtime_wires_python_ytdlp_ffmpeg_qjs_and_isolated_env`.
  - 2 pruebas de integración reales con `yt-dlp` y `FFmpeg` aprobadas (`real_local_download_original_mp3_and_cancellation` y `real_cookie_protected_download_preserves_original_and_cleans_session`).
- **Pruebas de frontend, DSP y E2E**:
  - 41 pruebas Vitest aprobadas (`npm test`).
  - 12 pruebas Node de motor de audio (`npm run test:audio`) y prueba de audio en navegador Chromium (`npm run test:audio:browser`, pico `0.9571`, `0` muestras no finitas).
  - 6 pruebas unitarias JVM del DSP Android (`./gradlew :app:testX86_64DebugUnitTest`).
  - 63 pruebas E2E de Playwright aprobadas (`npm run test:e2e`), incluyendo la nueva prueba `móvil Android con contenedor embebido permite buscar, importar cookies content:// y descargar audio`.
- **Instalación en PC**:
  - Binario actualizado en `~/.local/bin/musync` (respaldo en `~/.local/bin/musync.pre-0.3.5`).
  - Paquetes `.deb` generados: `Musync-0.3.5-linux-amd64.deb` y `Musync_0.3.5_amd64.deb`.
- **APK Android ARM64**:
  - Compilado en `Musync-0.3.5-arm64.apk` y `Musync.apk` (`versionCode=3005`, `versionName=0.3.5`, `minSdk=24`, `targetSdk=36`).
  - Alineación de página de 16 KiB verificada (`zipalign -c -P 16 -v 4`).
  - Firmado con esquemas v2 y v3 usando el mismo certificado SHA-256 (`213a3e9cfbbb5757160c20f0676600707fc34ece3beb1a3fb662b208a514323f`) para permitir actualización directa sobre instalaciones previas.
- **Sumas de verificación SHA-256**:
  - Documentadas en `Musync-0.3.5-SHA256SUMS.txt` y `docs/android/build-0.3.5-verification.json`.
