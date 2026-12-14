# Musync 0.3.3

## Cambios

- Al pasar canciones, se omiten las copias ya presentes en el dispositivo seleccionado, comprobadas por contenido o por su vínculo de metadatos. No se usa la marca global de la biblioteca como prueba para otro dispositivo.
- Las canciones omitidas no vuelven a intercambiar datos ni portadas. Para actualizar esos datos se conserva la acción «Sincronizar datos y portadas».
- El resumen distingue canciones copiadas y omitidas; una selección completamente sincronizada se informa como éxito.
- El normalizador incorpora intensidad (0–100 %), realce máximo de sonidos suaves (0–18 dB) y reducción de sonidos fuertes (0–24 dB). Los ajustes anteriores usan valores predeterminados compatibles y los nuevos se guardan.
- Android aplica la corrección RMS dinámica en el servicio nativo, incluso en segundo plano, con ajustes conservados por el servicio. PC aplica nivelación RMS a las canciones decodificadas y compresión Web Audio; en streaming utiliza compresión con ganancia de entrada. Los dos motores no producen audio idéntico. La protección final contra saturación permanece activa.
- El panel de audio se adapta a 320 px sin desbordamiento horizontal.

## Verificación

- Compilación TypeScript/Vite y paquetes nativos Linux amd64 / Android ARM64 completados. Ambos binarios contienen el paquete de interfaz final `index-Bm2U784s.js`.
- 41 pruebas Vitest, 12 pruebas de audio y 62 pruebas Rust aprobadas (3 Rust ignoradas explícitamente).
- 6 pruebas JVM del DSP Android aprobadas. Audio en Chromium: sin muestras no finitas, pico 0.9571 y continuidad entre buffers verificada.
- 62 pruebas E2E de interfaz aprobadas en Chromium, incluyendo las nuevas comprobaciones de canciones omitidas y persistencia de los tres controles a 320 px. Ejecución final secuencial con límite de 90 segundos por prueba; duración total 2.6 minutos.
- PC: actualizada la instalación de usuario utilizada por el menú (`~/.local/bin/musync`). La aplicación abrió y `/api/status` confirmó versión 0.3.3 y estado `ok`. Se conservó el ejecutable previo como `musync.pre-0.3.3`. El paquete del sistema en `/usr/bin` no fue modificado; el acceso del menú utiliza la instalación de usuario.
- APK: paquete `com.musync.desktop`, versión 0.3.3 / código 3003, ARM64, minSdk 24 y targetSdk 36. Firma verificada y certificado idéntico al APK 0.3.2. Alineación ZIP de 16 KiB verificada. También se actualizó `Musync.apk`, conservando su archivo anterior como `Musync-before-0.3.3.apk`.
- Artefactos, hashes y detalles: [informe de compilación](android/build-0.3.3-verification.json) y `Musync-0.3.3-SHA256SUMS.txt`.

Las pruebas de interfaz usan dispositivos y bibliotecas simulados. En esta sesión no hay teléfono conectado por ADB; el APK ARM64 se entrega como archivo, sin afirmar una instalación ni prueba auditiva física.
