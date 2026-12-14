# Musync 0.2.0 — verificación de esta entrega

Fecha: 11 de septiembre de 2026. Este informe distingue pruebas automatizadas, integración nativa y aspectos pendientes. No representa una certificación de todos los sistemas operativos ni una evaluación auditiva en dispositivos físicos.

## Biblioteca real

Se escaneó `/mnt/datos/Música` con el escáner Rust: **104 archivos importados, 104 con duración y 104 con portada, cero errores**. FFmpeg decodificó de principio a fin los 104 archivos en 20,1 segundos. El tamaño y la fecha de modificación de todos los originales permanecieron iguales. Las bases de datos y portadas de prueba se generaron fuera de la colección.

Evidencia por archivo: [library-verification.json](library-verification.json). Las operaciones de escritura de etiquetas, borrado, transferencia y descarga se probaron con archivos temporales, no con la música del usuario.

La base instalada tenía cuatro referencias antiguas a archivos ya ausentes. La lectura de biblioteca y listas ahora comprueba disponibilidad en un hilo de trabajo y conserva esas referencias en SQLite. El escaneo al abrir importa archivos nuevos. Tres regresiones verifican desaparición/reaparición, IDs, metadatos, listas y sustituciones por enlaces.

## Pruebas automatizadas

- TypeScript/Vitest: **32 pruebas aprobadas** de cola, identidad de duplicados, límites de 150/adiciones explícitas, persistencia, interpretación de voz, LRC, puente Android e invariantes de aislamiento del explorador.
- Motor Web Audio/Media Session: **12 pruebas aprobadas**. Programación de la siguiente pista, repetición, cancelar una precarga, pausa durante decodificación, seek, streaming, errores, volumen y controles multimedia.
- Rust: **30 pruebas aprobadas** y **2 pruebas de integración optativas ejecutadas y aprobadas**. SQLite/listas, metadatos, conservación de PCM/tramas MP3, copias originales, rutas, sincronización, borrado, rangos HTTP, API, descargas y escaneo real.
- Configuración y matcher de seguridad: **3 pruebas adicionales aprobadas fuera de Cargo**, compiladas directamente con `rustc` y los `.rlib` existentes. Comprueban el tipo real de configuración Tauri y la denegación de archivos normales, ocultos y rutas canonicalizadas desde un enlace, incluso tras simular un permiso del selector de carpetas. No se incluyen en las 27 pruebas anteriores.
- DSP Android: **5 pruebas JVM aprobadas**. Cadena PCM, convergencia RMS, EQ, espectro, silencio y límite de muestras.
- Interfaz E2E: **15 pruebas aprobadas**, sin fallos, en 59,9 segundos con un trabajador. Ejecuta React y Web Audio reales con IPC/biblioteca simulados; no es una prueba del backend Tauri ni de USB físico.

En Chromium se comparó una señal WAV continua contra la misma señal dividida y programada como dos pistas: **diferencia máxima de muestras 0**, siguiente fuente programada exactamente en el límite de 0,1 segundos. La prueba de sobrecarga con EQ + boost obtuvo pico absoluto **0,957079589**, sin valores no finitos. Esto verifica la programación y el DSP con buffers preparados; no certifica silencios de codificación MP3, continuidad en streaming ni Bluetooth.

## Aislamiento del explorador

La revisión detectó que el protocolo `asset` heredado tenía acceso global al disco y se registraba también en ventanas remotas. Se deshabilitó y se añadieron denegaciones permanentes para todos los archivos, incluidos los ocultos. Estas denegaciones prevalecen aunque el selector nativo de carpetas añada permisos. Se retiró la ampliación de permisos en tiempo de ejecución y se eliminaron las rutas alternativas que lo usaban. Audio, portadas y Media Session usan el endpoint de biblioteca validado. Las páginas remotas siguen sin permisos IPC y no pueden navegar hacia los orígenes locales de la app.

Hallazgo, fuentes del runtime identificadas por versión y reproducción de las pruebas adicionales: [SECURITY.md](SECURITY.md). Las pruebas de configuración/matcher no son una simulación de solicitudes dentro de WebKit/WebView2; el bloqueo de comandos propios desde orígenes remotos se contrastó con la implementación de Tauri 2.11.5.

## Linux nativo

Se ejecutó el binario Tauri real bajo Xvfb con una base de datos aislada y los archivos originales en modo lectura. Se verificaron:

- Streaming HTTP 206 con bytes iguales al MP3 original.
- Rechazo de archivos ajenos a la biblioteca, orígenes web ajenos y volumen no finito.
- Reproducción real de MP3 con reloj de audio avanzando, pausa estable, reanudación y seek a 25 segundos.
- Cambio a siguiente y avance automático al final de una pista.

Script reproducible: `tests/native-linux.py`. Se usa exclusivamente con el ejecutable iniciado con `XDG_DATA_HOME=/tmp/musync-native-qa/data`, `XDG_CONFIG_HOME=/tmp/musync-native-qa/config` y `XDG_CACHE_HOME=/tmp/musync-native-qa/cache`; la base se prepara mediante `MUSYNC_TEST_DATA_DIR=/tmp/musync-native-qa/data/com.musync.desktop cargo test --manifest-path src-tauri/Cargo.toml --lib scan_user_music_read_only -- --ignored`. El script envía controles al puerto 4040, por lo que hay que cerrar previamente otras instancias de Musync.

La salida se mantuvo con volumen cero durante la prueba automatizada: se comprobó decodificación/reloj/transporte, no una escucha subjetiva. Evidencia: [native-linux-verification.json](native-linux-verification.json). También se inspeccionó la [ventana instalada con las 104 canciones reales](native-linux-ui.png).

## Android nativo

En un AVD Android 36.1 x86_64 se verificaron **7 escenarios de integración**: reproducción Media3 local y espectro real; siguiente con WebView explícitamente congelada; servicio foreground; teclas multimedia pausa/reproducir/anterior/siguiente; cambios de cola sin reiniciar posición; duplicados y repetición; DSP y reproducción con pantalla apagada.

Se escanearon y reprodujeron tres WAV sintéticos desde la interfaz. Se inspeccionaron visualmente la tarjeta de controles multimedia de Android y la pantalla de bloqueo. El volumen, ecualización y procesamiento pertenecen al servicio nativo en el proceso separado `:playback`, que no depende de que JavaScript siga ejecutándose. El aislamiento se añadió tras detectar un fallo EGL de Tauri/WebView al destruir la Activity en el emulador: la interfaz puede reiniciarse sin arrastrar el servicio de audio. La prueba de recreación verificó mismo proceso de audio, cola, avance temporal, volumen 0,41 y EQ conservados; una recarga posterior de la WebView también mantuvo el estado.

Además se decodificaron y reprodujeron MP3, FLAC, OGG, Opus y M4A sintéticos con Media3.

Detalle, comandos, resultados y capturas: [android/README.md](android/README.md), [android/native-verification.json](android/native-verification.json), [pantalla de bloqueo](android/android-lockscreen.png), [controles del sistema](android/android-quicksettings.png).

## Experiencia de usuario y descargas

Las pruebas E2E cubren selección desde una fila concreta, límite inicial de 150, adiciones superiores a 150, duplicados, mover/quitar, búsqueda y Mix filtrado, avance automático, repeat one durante varias transiciones, órdenes remotas con estado actual, persistencia tras recarga sin reproducción espontánea, metadatos, carpeta vacía y escaneo único. Se comprueban navegación, sliders y ausencia de desbordamiento horizontal a 320 y 390 px y vista de escritorio a 1440 px. Sincronización se verifica a 320 × 568 con rutas largas y veinte canciones. Una ejecución simultánea con las compilaciones agotó el tiempo de 30 segundos de una prueba de cola; el trace mostró clics demorados y controles correctos. Al retirar esa contención, la suite completa pasó y el mismo escenario terminó en 12,8 segundos.

Explorar se probó con búsqueda/selección, ruta de destino, formatos, progreso, cancelación, errores y estados sin motor. La integración Rust ejecutó yt-dlp y FFmpeg sobre contenido sintético servido localmente: descarga original, conversión MP3 y cancelación. Una consulta real de metadatos a YouTube devolvió el vídeo `jNQXAC9IVRw` (“Me at the zoo”), 19 segundos y 24 formatos; esa comprobación no descargó canciones de terceros.

El entorno dispone de yt-dlp actualizado en `~/.local/share/com.musync.desktop/tools/yt-dlp` y FFmpeg. En otras instalaciones se necesita suministrar yt-dlp/FFmpeg; el buscador de motor admite `MUSYNC_YTDLP_PATH`, la carpeta de herramientas de la aplicación y PATH. No se empaquetó un motor yt-dlp para Android.

Capturas de pruebas con biblioteca sintética: [escritorio](qa-desktop.png), [móvil](qa-mobile.png), [cola móvil](qa-mobile-queue.png), [descargas móvil](qa-downloads-mobile.png).

## Reproducir las pruebas

```bash
npm run build
npm test
npm run test:audio
CHROMIUM_PATH=/usr/bin/google-chrome npm run test:audio:browser
CHROMIUM_PATH=/usr/bin/google-chrome npm run test:e2e
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored --nocapture
npm audit
# Decodificación completa, sin escribir música:
python3 tests/library-decode.py
```

Las dos pruebas Rust optativas requieren `/mnt/datos/Música` (o `MUSYNC_TEST_MUSIC`) y yt-dlp/FFmpeg. `CHROMIUM_PATH` se puede omitir cuando Playwright tiene instalado su Chromium correspondiente. Los comandos nativos Android están en su documento dedicado. La auditoría npm de esta entrega terminó con **0 vulnerabilidades conocidas**; no sustituye una auditoría completa del producto.

## Pendiente antes de una distribución completa

- Windows: compilar e instalar en Windows y probar WebView2, controles multimedia y unidades. Los teléfonos MTP sin letra necesitan un adaptador Windows Portable Devices.
- Teléfono Android físico: permisos denegados/revocados, scoped storage/SAF, escritura de etiquetas, USB/MTP, llamadas, reconexión de auriculares y políticas de batería de fabricantes. El APK de prueba no tiene firma de publicación en tienda.
- Descargas autónomas Android: motor yt-dlp/FFmpeg soportado y empaquetado.
- Gapless audible con todos los formatos/salidas; LUFS/ReplayGain, picos entre muestras, rendimiento con bibliotecas grandes y sesiones de varias horas.
- Identificación acústica de archivos sin título/artista; importación/exportación de listas y reconocimiento de archivos movidos como la misma pista.
- Auditoría completa con lector de pantalla, ampliación de texto, teclado y orientación horizontal.

El seguimiento funcional completo se conserva en [OBJECTIVES.md](../OBJECTIVES.md).

## Paquetes e instalación

Se entregan [Linux amd64](../Musync-0.2.0-linux-amd64.deb), [Android ARM64](../Musync-0.2.0-arm64.apk) y [sumas SHA-256](../Musync-0.2.0-SHA256SUMS.txt). La instalación global mediante `sudo -n dpkg` pidió contraseña; se actualizó en su lugar la instalación por usuario en `~/.local/bin/musync` y el acceso `~/.local/share/applications/Musync.desktop`. El ejecutable anterior quedó respaldado en `~/.local/share/com.musync.desktop/install-backups/musync-before-0.2.0`.

El paquete Android ARM64 es una compilación de prueba firmada con la clave debug local, no una firma de distribución en tienda. La validación nativa se hizo con su variante x86_64 en emulador; el ARM64 debe instalarse y validarse en teléfono físico. Se conserva intacto el APK anterior `Musync.apk`.

La instalación por usuario se abrió y respondió como Musync 0.2.0, en pausa. Después del escaneo inicial quedaron **104 pistas disponibles** y **108 referencias guardadas**: las cuatro ausentes se conservan para no perder metadatos ni membresías.
