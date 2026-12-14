# Reproducción nativa de Android

Musync reproduce con `ExoPlayer` dentro de `MusyncPlaybackService`, un `MediaLibraryService` alojado en el proceso separado `:playback`. La cola pertenece al servicio, que mantiene el foco de audio, wake lock, notificación multimedia, controles del sistema y avance de canciones aunque la WebView se suspenda. La integración sigue las APIs oficiales de [reproducción en segundo plano de Media3](https://developer.android.com/media/media3/session/background-playback) y [plugins móviles de Tauri](https://v2.tauri.app/develop/plugins/develop-mobile/).

`native_audio.rs` registra `NativeAudioPlugin` y dos comandos de la aplicación: `native_audio_command` y `native_audio_subscribe`. El puente usa Tauri IPC y un Channel. No se añade una JavascriptInterface a páginas de terceros. El reproductor sólo acepta rutas de archivo y URI `file:`/`content:` locales. La sesión admite únicamente el UID de Musync o controladores considerados de confianza por Android. Los comandos propios de DSP y consulta del estado exigen el UID de Musync, también al ejecutar cada petición; las teclas del sistema mantienen los comandos multimedia estándar.

`audioEngine` conserva la API compartida y delega en `NativeAudioBridge` únicamente dentro de Tauri Android. Las entradas tienen un `queueEntryId` único, por lo que dos apariciones de la misma canción se pueden ordenar, reproducir y repetir por separado. Las modificaciones de cola aplican inserciones, movimientos y eliminaciones sobre Media3, conservando la posición del elemento actual. `restoreNativeQueue()` devuelve la cola nativa para hidratar una WebView recreada. Los snapshots periódicos no copian la cola completa y se suspenden al ocultar la actividad. DSP y espectro se intercambian por comandos autenticados de MediaSession entre los dos procesos. Si se destruye la Activity o su proceso, el servicio mantiene cola, volumen y procesamiento.

El DSP nativo procesa PCM de 16 bits con cinco bandas paramétricas independientes por canal. La normalización es dinámica RMS con objetivo aproximado de −18 dBFS y ganancia limitada a 0.25–3, no análisis LUFS de la canción completa. Boost aplica 1.6× sin normalizar y 1.12× sobre audio normalizado; una curva suave final limita muestras a 0.98. Se calculan 128 bandas espectrales a 12 Hz para el visualizador. Media3 conserva el resto del procesamiento aunque no haya interfaz visible.

## Verificación reproducible

Requiere SDK/NDK de Android, Java y un emulador x86_64 iniciado. Ejemplo de compilación e instalación:

```bash
ANDROID_HOME="$HOME/Android/Sdk" NDK_HOME="$HOME/Android/Sdk/ndk/28.2.13676358" npm run tauri -- android build --debug --target aarch64 x86_64 --split-per-abi --apk
export ANDROID_SERIAL=emulator-5556 # Ajustar al serial del emulador
"$HOME/Android/Sdk/platform-tools/adb" -s "$ANDROID_SERIAL" install -r src-tauri/gen/android/app/build/outputs/apk/x86_64/debug/app-x86_64-debug.apk
node tests/android-native.mjs
node tests/android-formats.mjs
node tests/android-recreation.mjs
```

La prueba genera tonos WAV en una carpeta temporal y los copia al almacenamiento privado de Musync en el emulador. Nunca usa `/mnt/datos/Música`. Reemplaza temporalmente el receptor de eventos UI por el receptor de prueba; después de la prueba, recargar la aplicación restablece el receptor normal. Comprueba reproducción local, datos del espectro, avance con WebView congelada, servicio foreground, teclas multimedia, reorder sin reinicio, duplicados, repeat one/all, DSP y pantalla apagada. Escribe JSON y capturas en `/tmp/musync-android-verification` (configurable con `MUSYNC_ANDROID_REPORT`).

```bash
npm test -- tests/native-audio.test.ts
cd src-tauri/gen/android
./gradlew :app:testX86_64DebugUnitTest -x :app:rustBuildX86_64Debug
```

Los cinco tests JVM verifican el procesamiento PCM completo, normalización de una señal conocida, límites de salida con EQ/boost, silencio, ganancia de banda y espectro. Los cuatro tests TypeScript cubren orden de comandos, entradas duplicadas, eventos durante buffering, deduplicación de errores/final y restauración del servicio.

## Alcance de lo probado

- AVD Android 36.1, x86_64: puente Tauri real, servicio Media3, WAV, MP3, FLAC, OGG/Vorbis, Opus y M4A/AAC locales; controles de sistema y recuperación desde segundo plano.
- Destrucción de Activity mediante `NEW_TASK | CLEAR_TASK`: el proceso UI reinicia, el PID del servicio permanece y la nueva UI recupera cola, posición, EQ, normalización, boost y volumen. La recarga posterior de la WebView también mantiene reproducción. El reloj de audio sigue avanzando durante la recreación. En el AVD se observó un error EGL del runtime Tauri al finalizar la antigua Activity; aislar el servicio evita que ese cierre afecte al audio, pero no se afirma haber corregido el runtime gráfico externo.
- Lectura visual confirmada de la tarjeta multimedia en ajustes rápidos y pantalla de bloqueo. Los botones disponibles siguen la cola: «siguiente» no aparece si sólo hay un elemento.
- Escaneo inicial de tres WAV sintéticos desde la UI: 3 importados, 0 errores. La suite final amplió la biblioteca privada a 9 archivos de prueba; tocar una canción creó su cola y reprodujo mediante Media3. La captura de UI restaurada muestra los 9 elementos detectados.
- El encolado continuo evita depender de temporizadores JavaScript. Aún debe verificarse auditivamente gapless con dispositivos físicos, códecs, encoder padding y rutas Bluetooth; las pruebas de avance no demuestran por sí solas ausencia de huecos acústicos.
- Se simularon teclas multimedia del sistema; falta la matriz física de auriculares Bluetooth/cable y personalizaciones de fabricantes. No hay validación de publicación en Google Play ni soporte iOS de este servicio.

## Artefacto de instalación

`Musync-0.2.0-arm64.apk` en la raíz del proyecto es una compilación de pruebas para Android ARM64, firmada con la clave debug local. El APK x86_64 se utiliza en el emulador. No constituyen una publicación de tienda ni una prueba en hardware ARM físico. Se conserva intacto el APK antiguo `Musync.apk`. Los detalles de arquitectura, firma y hashes están en `build-verification.json`; los resultados están en `native-verification.json`, `formats.json`, `recreation.json` y `dsp-tests.xml`.

## Actualización 0.3.0

El APK actual es `Musync-0.3.0-arm64.apk`. Se verificaron firma, permisos y alineación16KiB en [build-0.3-verification.json](build-0.3-verification.json). La integración ampliada de asistentes, sus pruebas e informes están en [assistant-0.3.md](assistant-0.3.md). La comprobación de instalación y biblioteca del OnePlus15R está en [oneplus-0.3-verification.json](oneplus-0.3-verification.json); el APK final pasó también las siete comprobaciones nativas de [native-0.3-final.json](native-0.3-final.json) en emulador.

Al tener un teléfono personal conectado, las pruebas de fixtures exigen `ANDROID_SERIAL=emulator-5556` (ajustar al emulador real) y rechazan un serial físico. No ejecutar instrumentación de fixtures sobre la colección del teléfono. Los informes0.2 anteriores documentan esa entrega histórica.

## Actualización 0.3.1

El APK actual es `Musync-0.3.1-arm64.apk`. Ya está instalado en OnePlus 15R: portadas recuperadas y miniaturas comprobadas. El fallo provenía del alias de la carpeta privada Android, no de una falta de archivos de portada.

La guía de [intercambio de metadatos](../METADATA-SYNC.md) explica el permiso de archivos y la recepción de datos, letras y portadas. La prueba real `ANDROID_SERIAL=emulator-5556 node tests/android-metadata-sync.mjs` usa sólo archivos sintéticos. Los scripts Android seleccionan explícitamente el serial en cada orden ADB.

Evidencia: [APK](build-0.3.1-verification.json), [OnePlus](oneplus-0.3.1-verification.json), [intercambio](metadata-sync-0.3.1.json), [reproducción](native-0.3.1-verification.json) e [informe de entrega](../VERIFICATION-0.3.1.md).

## Actualización 0.3.2

El borrado usa el consentimiento de [MediaStore](https://developer.android.com/training/data-storage/shared/media) para las canciones compartidas. Una respuesta ENOENT al intentar borrar por ruta no se interpreta como éxito: Android debe confirmar que desaparecieron tanto el registro exacto como el archivo antes de quitarlo de SQLite. El diálogo conserva Cancelar/Reintentar, se rechazan solicitudes concurrentes y se protege el cierre durante la operación. El flujo de Android 24–28 solicita permiso de escritura por acción; Android 29 utiliza autorización recuperable; la prueba nativa de esta entrega cubre Android 36.1.

El selector de portadas utiliza el cliente WebChromeClient de Tauri, sin sustituir su manejo de archivos. La selección de imagen no requiere permiso de acceso general al almacenamiento. Ajustes, selección múltiple, letras y opciones de la canción actual se verifican también a 320×568.

Pruebas nuevas (sólo fixtures de emulador):

```bash
ANDROID_SERIAL=emulator-5556 node tests/android-delete.mjs
ANDROID_SERIAL=emulator-5556 node tests/android-cover-picker.mjs
```

Evidencia de la entrega: [verificación 0.3.2](../VERIFICATION-0.3.2.md), [borrado](delete-0.3.2-verification.json) y [selector de portadas](cover-picker-0.3.2-verification.json).

## Actualización 0.3.3

El normalizador nativo permite ajustar intensidad, realce máximo de sonidos suaves y reducción máxima de sonidos fuertes. Los tres valores viajan entre la interfaz y el servicio multimedia, se guardan en preferencias nativas y se incluyen al consultar el estado. Los ajustes antiguos reciben valores predeterminados de 100 %, 10 dB y 12 dB. El límite final de muestras permanece activo.

El APK ARM64 0.3.3 se compiló en release y se firmó con la misma clave de pruebas de las entregas anteriores. No se instaló en teléfono durante esta entrega: no había dispositivo ADB conectado. Se ejecutaron seis pruebas JVM del DSP, incluidas independencia de controles e intensidad cero. Véase [verificación 0.3.3](../VERIFICATION-0.3.3.md).
