# Musync

Reproductor local de música multiplataforma con biblioteca, listas, cola editable, DSP, visualizador con letras, sincronización de almacenamiento montado y descargas integradas con yt-dlp en escritorio y Android.

## Instaladores de esta entrega

- [Linux amd64 (.deb)](Musync-0.3.5-linux-amd64.deb)
- [Android ARM64 (.apk de prueba)](Musync-0.3.5-arm64.apk)
- [SHA-256](Musync-0.3.5-SHA256SUMS.txt)

Android se verificó nativamente en emulador x86_64. El APK ARM64 0.3.2 se actualizó sobre el OnePlus 15R con Android 16 y Android confirmó su apertura; el teléfono se desconectó de USB antes de la revisión visual final. Se guardó una copia íntegra de su base de datos antes de actualizar. La matriz física completa de auriculares, voz y permisos sigue pendiente. Las funciones y plataformas pendientes están marcadas en el documento de objetivos.

La versión 0.3.5 incorpora un contenedor nativo embebido en Android (Python 3.12 + `yt-dlp` 2026.07.04 + `FFmpeg` + `QuickJS`) para buscar y descargar música o listas directamente desde la app móvil, además de las mejoras de detección de duplicados de 0.3.4 y el normalizador de 0.3.3. Evidencia: [verificación 0.3.5](docs/VERIFICATION-0.3.5.md).

## Desarrollo

Requiere Node.js (22.18+ para ejecutar también las pruebas TS de audio), Rust y los prerrequisitos de Tauri 2 del sistema.

```bash
npm ci
npm run tauri dev
```

`npm run dev` inicia solamente la interfaz web; las funciones de archivos, SQLite y dispositivos requieren el backend Tauri.

## Verificación

```bash
npm run build
npm test
npm run test:audio
npm run test:audio:browser
npm run test:e2e
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo test --manifest-path src-tauri/Cargo.toml --lib scan_user_music_read_only -- --ignored --nocapture
```

Para las pruebas de navegador instala Chromium con `npx playwright install chromium`, o usa `CHROMIUM_PATH=/usr/bin/google-chrome` si ya está instalado.

La última prueba lee `/mnt/datos/Música` y crea su base de datos y portadas temporales fuera de la colección. Se puede cambiar la carpeta con `MUSYNC_TEST_MUSIC`. Las pruebas E2E ejecutan React/Web Audio con IPC simulado; no son un sustituto de probar cada plataforma nativa.

## Compilar

```bash
npm run tauri build -- --bundles deb
# Con SDK/NDK Android configurados:
npm run tauri android build
```

Para Windows se compila desde Windows con las herramientas de compilación de Visual Studio y WebView2; para macOS se necesita un equipo con Xcode. No se asume que un build Linux valide los otros sistemas.

## Uso

Elige la carpeta de música en Ajustes. Linux usa `/mnt/datos/Música` cuando existe. Al abrir se actualiza la carpeta; los archivos temporalmente ausentes se omiten sin borrar sus datos ni su pertenencia a listas. Haz clic en una canción para crear la fila desde esa posición; Mix rápido usa la vista filtrada. La fila admite canciones duplicadas y adiciones por encima de sus 150 entradas iniciales.

En Android tienes un botón visible **Visualizador y letras**; también se abre tocando la canción actual. En **Opciones de portada**, elige **Portada frontal nítida** para verla sin difuminado. La búsqueda de datos del editor también consulta letras, que se revisan antes de guardar.

En la biblioteca móvil pulsa **Seleccionar** para marcar varias canciones; la barra de acciones se desplaza horizontalmente. **Buscar letras** aparece junto a ese botón fuera del modo selección. Los tres puntos junto a la canción actual permiten editar datos, buscar letra o eliminar el archivo. Android pide confirmar el borrado del audio compartido con su diálogo del sistema; cancelar conserva los archivos.

En **Editar información / buscar datos**, corrige título y artista antes de buscar; el álbum y la duración ayudan a ordenar resultados. Puedes cambiar de catálogo o personalizar la consulta. **Elegir portada** abre el selector de imágenes del teléfono/equipo: la vista previa y los datos se aplican sólo al pulsar **Guardar cambios**. Se admiten JPG, PNG y WebP de hasta 10 MB y 16 megapíxeles.

La sincronización incluye datos, letras y portadas. Para canciones ya copiadas, pulsa **Sincronizar datos y portadas** en la PC. En Android configura el acceso a archivos en **Ajustes → Datos entre dispositivos** y vuelve a analizar la biblioteca. Los conflictos se revisan sin sobrescribir silenciosamente. Guía: [docs/METADATA-SYNC.md](docs/METADATA-SYNC.md).

Para listas privadas, inicia sesión en tu navegador habitual y elige explícitamente esa sesión o un archivo de cookies Netscape en Explorar. Puedes seleccionar canciones entre páginas y descargarlas por lotes. Guía: [docs/DOWNLOADS.md](docs/DOWNLOADS.md).

La sección Explorar necesita `yt-dlp` y `ffmpeg` para descargar. Se admite `MUSYNC_YTDLP_PATH`, la instalación de yt-dlp en la carpeta de herramientas de Musync o PATH. El contenido remoto se abre en una ventana separada sin acceso a las operaciones locales de la aplicación.

La voz pertenece a tu asistente externo; Musync no solicita micrófono. Android expone catálogo, búsqueda y controles multimedia. La elección de Musync por Google/Gemini requiere verificar el asistente del teléfono.

La API para asistentes escucha sólo en loopback, puerto 4040. Consulta `GET /api/status`; envía por ejemplo `POST /api/player/pause`, `POST /api/player/volume?value=0.5` o `POST /api/player/search-and-play?query=artista`. La respuesta 202 confirma recepción; el estado informa si empezó la reproducción. Guía completa: [docs/ASSISTANTS.md](docs/ASSISTANTS.md).

Especificación completa: [OBJECTIVES.md](OBJECTIVES.md). Evidencia y limitaciones: [docs/VERIFICATION-0.3.2.md](docs/VERIFICATION-0.3.2.md). La evidencia anterior se conserva en [docs/VERIFICATION.md](docs/VERIFICATION.md).
