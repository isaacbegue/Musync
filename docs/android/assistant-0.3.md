# Asistentes externos en Android · Musync 0.3

Musync no graba voz ni reconoce comandos propios. El APK no solicita `RECORD_AUDIO`; Google/Gemini escucha las órdenes mediante su propia aplicación y permisos. Musync ofrece las interfaces multimedia de Android para recibir las acciones resultantes.

## Integración implementada

- `MusyncPlaybackService` usa `MediaLibraryService` y publica también `android.media.browse.MediaBrowserService`, con compatibilidad con los controladores anteriores de Android. La biblioteca expone canciones, artistas, álbumes, géneros y listas guardadas. Consulta la SQLite de Musync en modo de lectura, fuera del hilo principal; los archivos ausentes se omiten.
- Las búsquedas admiten texto sin distinguir acentos/mayúsculas y detalles estructurados de título, artista, álbum, género y lista. Una búsqueda crea hasta 150 elementos. Una consulta vacía con datos estructurados busca esos datos; una consulta realmente vacía recupera la reproducción anterior. Los resultados inexistentes no inician música ajena a la búsqueda.
- `VoicePlaybackActivity` recibe `MEDIA_PLAY_FROM_SEARCH` en el proceso `:playback`. Conecta con Media3 sin iniciar Tauri ni WebView. La sesión resuelve también `playFromSearch`, `prepareFromSearch`, selección por ID de catálogo y las acciones estándar de reproducción.
- Las órdenes consecutivas se reciben también mediante `onNewIntent` cuando Android reutiliza la actividad todavía visible; los callbacks de una orden sustituida no finalizan la orden nueva.
- El receptor de botones multimedia y `onPlaybackResumption` recuperan cola y posición tras finalizar el proceso. Se conserva toda la cola futura que el usuario añadió, hasta el límite de admisión de 10.000 entradas; sólo se acota el historial anterior a 25. El árbol de contenido reciente permite al sistema consultar la última canción reproducible.
- La sesión conserva pausa, reproducción, siguiente, anterior y búsqueda de posición. El volumen de Android pertenece al sistema y es independiente del volumen interno, EQ, normalización y boost de Musync.
- Las conexiones se autorizan en `onConnect` mediante UID de Musync o confianza del sistema. El enlace inicial de un navegador antiguo aún no contiene la identidad real: se acepta ese enlace y se comprueba la identidad al establecer la conexión. Los comandos propios de DSP y estado requieren el UID de Musync.

La implementación sigue las guías oficiales de [integración con Assistant](https://developer.android.com/media/implement/assistant), [bibliotecas Media3](https://developer.android.com/media/media3/session/serve-content) y [reanudación en segundo plano](https://developer.android.com/media/media3/session/background-playback). Se mantienen las firmas correspondientes a Media3 1.5.1, la versión instalada en el proyecto.

## Qué puede afirmarse sobre Google/Gemini

La documentación de Gemini describe controles de reproducción y volumen del dispositivo mediante su asistencia de dispositivo. Algunas acciones requieren que Google sea el asistente digital predeterminado. [Ayuda oficial de Gemini](https://support.google.com/gemini/answer/15235441?hl=en-GB).

Musync puede recibir búsqueda y reproducción cuando el asistente dirige a la aplicación un intent o una acción multimedia compatible. Que Gemini elija Musync al oír «reproduce música», lo ofrezca como proveedor predeterminado o interprete su nombre depende de Google, de la cuenta, región, idioma y dispositivo. La presencia de las interfaces Android no permite garantizar esa selección. Tampoco se ha probado una orden hablada con una cuenta Google en este emulador.

En un teléfono real conviene probar «reproduce [canción/artista/lista] en Musync» y después «pausa», «siguiente» o «sube el volumen». Son casos para comprobar en el asistente configurado, no resultados que esta prueba técnica afirme haber obtenido.

## Verificación reproducible

Se utiliza un AVD Android 36.1 x86_64 sin cuenta de Assistant. La instrumentación genera archivos sintéticos en el almacenamiento privado del emulador e inserta únicamente esas referencias en su SQLite. No utiliza `/mnt/datos/Música`.

```bash
export ANDROID_SERIAL=emulator-5556 # Ajustar al serial de un AVD, nunca al teléfono personal.
cd src-tauri/gen/android
./gradlew :app:assembleX86_64Debug :app:assembleX86_64DebugAndroidTest -x :app:rustBuildX86_64Debug
adb install -r -g app/build/outputs/apk/x86_64/debug/app-x86_64-debug.apk
adb install -r -g app/build/outputs/apk/androidTest/x86_64/debug/app-x86_64-debug-androidTest.apk
adb shell am instrument -w -e class com.musync.desktop.AssistantIntegrationTest com.musync.desktop.test/androidx.test.runner.AndroidJUnitRunner
cd ../../../..
node tests/android-assistant.mjs
```

La instrumentación comprueba catálogo, listas ordenadas, búsquedas, paginación, límites, controlador Media3 y navegador/controlador de plataforma, ausencia de resultados, volumen del sistema y persistencia de más de 150 entradas. El script posterior inicia intents reales desde un proceso cerrado, recupera 161 entradas y la posición, comprueba que el proceso de interfaz no existe, y prueba título estructurado, búsqueda de lista y teclas multimedia. Guarda JSON, sesión del sistema y captura de los controles.

Los informes de esta versión se guardan junto a este documento con prefijo `assistant-0.3-`. Los informes anteriores sin ese prefijo documentan la verificación de 0.2 y se conservan sin sustituirlos.

Resultado del 12 de septiembre de 2026: 8 comprobaciones de instrumentación, 6 comprobaciones de intents y controles reales, y 5 tests JVM de DSP aprobados. El caso de órdenes consecutivas detectó y permitió corregir la pérdida de una búsqueda de lista al reutilizar la actividad. La captura `assistant-0.3-controls.png` muestra anterior, pausa y siguiente del sistema. El primer arranque del AVD mostró un ANR de System UI; después de reiniciar ese componente del emulador, la tarjeta multimedia se recuperó y se comprobó visualmente. No se atribuye ese ANR a Musync ni se considera una prueba de voz hablada de Google.
