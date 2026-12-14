# Musync 0.3.4

## Cambios

- **Validación de canciones sincronizadas previamente**:
  - Detección rápida por coincidencia exacta de nombre de archivo y tamaño en bytes (`size`), sin depender de un flag previo en SQLite ni requerir recálculo costoso de hashes MD5 sobre MTP/GVFS.
  - Registro y vinculación automática de pistas existentes en el dispositivo en `device_track_links` y actualización del estado `synced = true` en la base de datos local.
- **Validación automática y manual**:
  - Proceso de validación automática al iniciar la aplicación o al detectar un dispositivo conectado (`refreshDeviceSync`).
  - Botón explícito «Validar sincronización» disponible en:
    1. Barra superior de la Biblioteca (visible cuando hay un dispositivo conectado).
    2. Configuración -> Dispositivos Conectados.
    3. Modal de Sincronización de Dispositivo.
  - Indicador numérico visual en la barra de herramientas: badge `[📱 {synced}/{total} sincronizadas]` cuando hay un dispositivo conectado.

## Verificación

- **Compilación y pruebas de backend**:
  - Pruebas unitarias de Rust aprobadas (`cargo test --lib`), incluyendo nueva prueba de coincidencia exacta por nombre y tamaño (`exact_file_match_detects_unsynced_track_by_name_and_size`).
- **Instalación en PC**:
  - Ejecutable en `~/.local/bin/musync` actualizado a versión 0.3.4 (ejecutado por el menú de escritorio `~/.local/share/applications/Musync.desktop`).
  - Copia de respaldo conservada en `~/.local/bin/musync.pre-0.3.4`.
  - Paquetes `.deb` generados: `Musync_0.3.4_amd64.deb` y `Musync-0.3.4-linux-amd64.deb`.
- **Instalación en Celular Android (OnePlus 15R)**:
  - Dispositivo detectado por ADB: `3C166B001LN00000` (`CPH2771`).
  - APK ARM64 compilado y alineado a 16 KiB con `zipalign -f -P 16 4`.
  - Firmado con `apksigner` (esquemas v2 y v3 válidos).
  - Instalado exitosamente vía `adb install -r Musync-0.3.4-arm64.apk`.
  - Verificado en el dispositivo: `versionCode=3004`, `versionName=0.3.4`.
- **Sumas de verificación SHA256**:
  - Documentadas en `Musync-0.3.4-SHA256SUMS.txt`.
