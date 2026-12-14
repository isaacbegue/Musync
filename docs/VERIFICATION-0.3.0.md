# Verificación de Musync 0.3.0

Actualización verificada el 11 y 12 de septiembre de 2026: voz exclusivamente externa, biblioteca multimedia Android y descargas autenticadas por lotes. El informe de 0.2.0 permanece en [VERIFICATION.md](VERIFICATION.md).

## Cambios

- Eliminación del reconocimiento de voz propio, los botones de micrófono y el permiso Android de grabación.
- Catálogo Android con canciones, artistas, álbumes, géneros y listas; búsqueda e inicio mediante controladores multimedia e intent de reproducción. El servicio sigue funcionando separado de la interfaz.
- Recuperación de la fila de reproducción cuando un controlador externo cambia su contenido, incluso si conserva la canción actual.
- Fuente de sesión explícita para yt-dlp: navegador compatible o cookies Netscape. Cookies de archivo copiadas temporalmente, originales intactos y errores sin exponer la sesión.
- Listas de descarga paginadas a 150, selección entre páginas hasta 300 y máximo de tres descargas simultáneas. Cancelación de trabajos en espera y activos; estado conservado al cambiar de sección.

## Resultados

- Rust: **40 pruebas aprobadas**, tres integraciones opcionales excluidas de la ejecución regular.
- Descargas reales: **2 integraciones aprobadas**, con yt-dlp y FFmpeg. Incluyen original/MP3, cancelación, no sobrescritura y una lista HTML autenticada de **301 canciones**, paginada **150/150/1**, con direcciones individuales correctas. El servidor devuelve 403 sin cookie; el archivo original de sesión permanece intacto y se limpia su copia temporal.
- Motor de audio: **12 pruebas aprobadas**. En OfflineAudioContext del navegador, la salida por buffers programados coincide muestra a muestra con la fuente continua de referencia; pico medido **0.957079589**, sin muestras no finitas. Esta medición sintética no certifica todos los álbumes y dispositivos.
- `npm audit`: **0 vulnerabilidades comunicadas** en las dependencias instaladas.

- TypeScript: **34 pruebas aprobadas**; compilación de producción sin errores.
- Interfaz: **27 E2E aprobadas**, con vistas de 320/390/1440 px, reproducción y cola, sesiones de descarga, lista completa de 451 entradas mediante IPC simulado, cancelación y conservación de progreso al cambiar de sección.
- Lista completa en Rust: captura y normalización de URL, admisión acotada y reposición de 451 trabajos, conservación de contadores tras purgar historial y cancelación de la lista sin afectar otros trabajos. Cancelar un archivo produce un resultado con incidencias; una lista ya completada no se reclasifica como cancelada.
- Android AVD x86_64: **8 comprobaciones de instrumentación, 6 de intents/controles y 5 pruebas JVM de DSP**, aprobadas. Incluyen arranque desde cero sin WebView, búsquedas consecutivas, recepción de un nuevo intent y recuperación de 161 entradas. Evidencia en [android/assistant-0.3.md](android/assistant-0.3.md).

- APK final: **7 comprobaciones nativas adicionales aprobadas** en el emulador: PCM/espectro, avance en segundo plano, controles multimedia, reordenamiento sin reinicio, duplicados/repetición, DSP y pantalla apagada. Se corrigió el cierre de conexiones de pruebas cuando hay varios dispositivos conectados; la repetición final completó las siete comprobaciones y terminó con código 0. [Resultados](android/native-0.3-final.json).
- Linux 0.3.0 empaquetado: reproducción MP3, pausa, reanudar, seek, siguiente y avance automático reales; rangos HTTP y rechazo de accesos ajenos. Escaneo actual de `/mnt/datos/Música`: **103 archivos, 103 con duración y portada, sin errores**. La medición anterior de 104 corresponde al estado del 11 de septiembre; este escaneo no borró ni modificó archivos. [Resultados nativos](native-linux-0.3-verification.json).
- OnePlus 15R, modelo CPH2771, Android 16: **APK 0.3.0 instalado sobre 0.1.0**, firma compatible, permiso de audio conservado, arranque correcto, **78 canciones detectadas**, sin desbordamiento horizontal a 423 px CSS y respuesta del servicio nativo. No se inició música para evitar interrumpir la reproducción de otra aplicación activa. [Comprobación física](android/oneplus-0.3-verification.json).
- APK ARM64: firma verificada, ausencia de permiso de micrófono, ZIP y segmentos ELF alineados a 16 KiB. [Detalle del paquete](android/build-0.3-verification.json). El OnePlus verificado utiliza páginas de 4 KiB.
- DEB amd64 y APK ARM64 creados; [hashes SHA-256](../Musync-0.3.0-SHA256SUMS.txt). Musync 0.3.0 queda instalado por usuario y abierto también en Linux, conservando una copia del ejecutable anterior.

## Límites de la evidencia

Las pruebas web de interfaz simulan IPC. Las pruebas reales de descarga usan yt-dlp, FFmpeg y un servidor local con cookies sintéticas; no acceden a sesiones personales ni a una lista privada real de YouTube Music.

Los controladores y los intents Android prueban la integración del reproductor, no que Google/Gemini interprete una frase específica ni seleccione Musync como proveedor de música. Falta validar «Hey Google» en un teléfono real con el asistente configurado. El APK ARM64 es de pruebas y no una publicación de tienda.

El descargador sigue siendo de escritorio; Android todavía necesita un motor de descargas empaquetado. Las tareas de producto pendientes permanecen en [OBJECTIVES.md](../OBJECTIVES.md). La colección original no se modifica durante QA.

Guías: [asistentes](ASSISTANTS.md), [descargas con sesión](DOWNLOADS.md), [Android nativo](android/README.md).
