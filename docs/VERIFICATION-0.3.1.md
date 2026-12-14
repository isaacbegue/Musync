# Verificación de Musync 0.3.1

Entrega del 12 de septiembre de 2026: portadas Android, acceso al visualizador, portada frontal nítida, búsqueda conjunta de datos y letras y sincronización de metadatos entre dispositivos.

## Causa de las portadas ausentes

Las portadas sí estaban en el OnePlus. Dentro del espacio de montajes del proceso Android, `/data/user/0` era un enlace a `/data/data`; fuera de ese proceso, `run-as` mostraba otra resolución. La base de datos había registrado la ruta con el alias y el servidor local, que exige rutas canónicas, devolvía 404.

La caché registra ahora rutas canónicas. Al iniciar se reparan únicamente los archivos existentes de la caché privada conocida, conservando ID, ediciones manuales y listas. Los controles de rutas y el bloqueo del protocolo global de archivos permanecen activos. La cola nativa también toma los metadatos actuales de la biblioteca, incluso si sus callbacks llegan antes del siguiente render de React.

## Funciones verificadas

- Icono de ondas en lugar del ojo y botón móvil rotulado **Visualizador y letras**. Se conserva tocar la canción actual para abrirlo.
- **Portada frontal nítida** opcional y persistente, sin filtro de desenfoque y sin cubrir las letras. Menú, cierre, controles y foco accesibles en 320/390/423/1440 px.
- La búsqueda del editor consulta también LRCLib. Cambiar de candidato consulta su identidad. Los resultados son borradores hasta Guardar; conservan letras existentes y ediciones durante la consulta. Un proveedor caído no impide revisar los otros datos.
- Transferencia de portadas y metadatos con datos adjuntos validados. Mezcla bidireccional por campo, conflictos visibles y elección explícita sin aceptar resoluciones obsoletas. Guía: [METADATA-SYNC.md](METADATA-SYNC.md).

## Resultados

- **34** pruebas TypeScript y **12** de audio aprobadas.
- **52** pruebas Rust aprobadas. Otras tres integraciones son opcionales; se ejecutó adicionalmente el escaneo real de música. Las dos integraciones de yt-dlp no se repitieron en esta entrega porque ese motor no cambió; su evidencia está en [0.3.0](VERIFICATION-0.3.0.md).
- **43** E2E de interfaz: cola, reproducción, visualizador, letras, búsquedas, dispositivos, resolución de conflictos, permisos, descargas y recuperación de sesión nativa. Las E2E web simulan IPC. Resultado completo: [e2e-0.3.1.json](e2e-0.3.1.json).
- APK real en emulador Android: **5** comprobaciones de intercambio de metadatos aprobadas, incluyendo portada HTTP 200, edición de letra y título con audio intacto, retorno desde PC y conflictos. Informe: [metadata-sync-0.3.1.json](android/metadata-sync-0.3.1.json).
- APK real en emulador Android: **7** comprobaciones nativas de reproducción aprobadas, incluyendo avance automático con JavaScript congelado, notificación, controles multimedia, reordenación conservando posición, repetición, EQ/normalización/boost y pantalla apagada. Informe: [native-0.3.1-verification.json](android/native-0.3.1-verification.json).
- `/mnt/datos/Música`: **103** canciones detectadas, todas con duración y portada; cero errores de metadatos y cero advertencias. Se comprobaron tamaño y fecha de los originales antes y después, sin cambios.
- OnePlus 15R: actualización sobre la instalación existente, sin desinstalar ni borrar datos. En la primera lectura, **78** canciones con portada; se verificaron **64 imágenes únicas**, todas HTTP 200 y decodificables. Las primeras ocho miniaturas visibles cargaron correctamente, sin desbordamiento horizontal. El acceso al visualizador se abrió en el teléfono; la comprobación posterior de portada frontal se interrumpió por uso simultáneo del dispositivo. Esa opción sí pasó las pruebas de interfaz en 320/423/1440 px. Informe: [oneplus-0.3.1-verification.json](android/oneplus-0.3.1-verification.json).

## Instalación y límites

`Musync-0.3.1-arm64.apk` compilado, firmado con la misma clave debug e instalado en el OnePlus; ZIP y segmentos ELF alineados a 16 KiB, sin permiso de micrófono. [Validación de APK](android/build-0.3.1-verification.json).

`Musync-0.3.1-linux-amd64.deb` compilado y ejecutable Linux instalado por usuario. Se conserva una copia del binario anterior y de la base Android previa a la actualización. SHA-256 en `Musync-0.3.1-SHA256SUMS.txt`.

No se usaron ediciones o transferencias de prueba sobre música personal. El intercambio completo por MTP, las desconexiones durante transferencia y los controles físicos de auriculares/Google en OnePlus siguen pendientes de una prueba dedicada. La descarga con yt-dlp continúa siendo de escritorio. Windows/macOS/iOS no se compilaron en esta entrega.
