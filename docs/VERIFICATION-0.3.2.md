# Verificación de Musync 0.3.2

Entrega del 13 de septiembre de 2026: borrado Android, accesos móviles, desplazamiento de ajustes, búsqueda guiada de metadatos y portadas manuales.

## Cambios verificados

- **Borrado Android:** MediaStore pide autorización por canción o lote. Sólo se retiran de SQLite los archivos confirmados como eliminados. Se comprueba la identidad exacta, se conservan homónimos y no se interpreta ENOENT como éxito. Cancelar mantiene los datos; los errores aparecen dentro del diálogo con Cancelar/Reintentar. Se impiden solicitudes simultáneas y el cierre prematuro mientras se completa la operación.
- **Ajustes:** el contenido se desplaza dentro del espacio disponible sobre el reproductor; el último botón queda visible y recibe pulsaciones incluso a 320×568.
- **Biblioteca móvil:** botones explícitos Seleccionar y Buscar letras. Las casillas y acciones permanecen disponibles al cambiar entre escritorio y móvil. La barra de acciones admite desplazamiento horizontal.
- **Canción actual:** el menú de tres puntos permite editar información, buscar datos/portada/letra o eliminar el archivo. Se conservan las letras existentes; el editor permite vaciarlas para consultar otra.
- **Visualizador:** portada frontal y letras en regiones separadas. La línea activa conserva su animación sin desbordarse ni quedar recortada en las medidas probadas.
- **Búsqueda:** la consulta sigue los campos corregidos de título y artista. Álbum y duración ordenan los resultados; se ofrecen consulta personalizada y catálogos MX/US/ES/GB. Se evalúan hasta 200 candidatos y se muestran los 24 mejor ordenados. Un candidato no implica que sea la edición correcta: el usuario puede revisar el álbum y elegir una portada propia.
- **Portada manual:** JPG/PNG/WebP, máximo 10 MB y 16 megapíxeles. Se decodifica y valida el archivo antes de aceptarlo; se rechazan imágenes inválidas, rutas ajenas y enlaces. La imagen permanece en borrador hasta Guardar y prevalece sobre la portada del candidato. El selector Android real funciona al conservar el cliente WebChromeClient de Tauri.

## Resultados

- **34** pruebas TypeScript y **12** pruebas de audio aprobadas.
- **56** pruebas Rust aprobadas, incluidas validación de imágenes, restricciones de rutas y orden de candidatos. Tres integraciones se omiten en la ejecución general; el escaneo de música se ejecutó aparte. Las integraciones de yt-dlp no se repitieron porque el motor de descargas no cambió.
- **57 E2E de interfaz aprobadas**, cero fallos y cero intermitencias. Incluyen 10 casos nuevos de refinamiento móvil, cuatro de búsqueda/portada y la regresión de selección al redimensionar. Estas pruebas usan IPC simulado. [Resultado completo](e2e-0.3.2.json).
- APK real, emulador Android 36.1: **8 comprobaciones de borrado** con acceso general a archivos denegado. Cancelación/aprobación individual y por lote, archivos y filas SQLite, homónimos, solicitudes concurrentes y ENOENT. [Informe](android/delete-0.3.2-verification.json).
- APK real: **5 comprobaciones del selector de portadas** mediante PhotoPicker y DocumentsUI, sin inyectar archivos en el input. Cancelación, vista previa PNG, guardado PNG/JPEG con HTTP 200 y miniaturas decodificadas, persistencia tras reescaneo y audio intacto. [Informe](android/cover-picker-0.3.2-verification.json).
- APK real: **7 comprobaciones de audio nativo**. Reproducción PCM, avance automático con JavaScript congelado, notificación, teclas multimedia, reordenación sin reiniciar posición, repetición, EQ/normalización/boost y pantalla apagada. [Informe](android/native-0.3.2-verification.json).
- APK real: **5 comprobaciones de intercambio de metadatos**, con portadas/letras, edición bidireccional y conflictos explícitos, conservando los bytes de audio. [Informe](android/metadata-sync-0.3.2.json).
- `/mnt/datos/Música`: **103 canciones detectadas**, todas con duración y portada; cero errores o advertencias. Tamaño y fecha de los originales se conservaron. No se hicieron borrados, ediciones o descargas de prueba sobre música personal.

## Instalación y alcance

`Musync-0.3.2-arm64.apk` se verificó con la misma firma debug anterior, sin permiso de micrófono y con alineación ZIP/ELF de 16 KiB. [Validación](android/build-0.3.2-verification.json). Se instaló con `adb install -r` sobre el OnePlus y Android devolvió `Success` y apertura `Status: ok`. Se verificó una copia SQLite previa con `integrity_check`. El teléfono dejó de aparecer por USB después de la instalación, por lo que no se afirma una inspección visual final en ese equipo. [Registro](android/oneplus-0.3.2-verification.json).

`Musync-0.3.2-linux-amd64.deb` se compiló y el ejecutable se instaló por usuario. La API del proceso instalado confirma 0.3.2; la portada real devuelve HTTP 200 y se decodifica. Los orígenes ajenos y archivos no registrados continúan bloqueados. [Verificación Linux](native-linux-0.3.2-verification.json). Se conservan copias del ejecutable y de las bases previas. Hashes en `Musync-0.3.2-SHA256SUMS.txt`.

Las rutas de borrado de Android 24–29 están implementadas pero no se ejecutaron en un dispositivo de esas versiones en esta entrega. La prueba de continuidad de audio no certifica ausencia de huecos acústicos para todos los formatos/salidas. Las frases de Google/Gemini, auriculares físicos, desconexiones MTP y plataformas Windows/macOS/iOS mantienen su alcance pendiente en [OBJECTIVES.md](../OBJECTIVES.md). La descarga con yt-dlp continúa siendo de escritorio.
