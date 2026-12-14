# Datos, letras y portadas entre dispositivos

Musync 0.3.1 intercambia los datos guardados en su biblioteca durante la sincronización por almacenamiento montado. Incluye título, artista, álbum, año, género, letra y portada. No requiere volver a descargar la canción ni cambiar sus etiquetas de audio.

## Primera conexión y canciones ya copiadas

1. Conecta el móvil a la PC en modo transferencia de archivos y selecciónalo en Musync.
2. Para canciones nuevas, usa **Pasar Seleccionadas al Dispositivo**. Para canciones que ya copiaste, usa **Sincronizar datos y portadas**: también crea su vínculo de intercambio.
3. En Android, abre **Ajustes → Datos entre dispositivos → Configurar acceso a archivos** y habilita el acceso de Musync. El permiso de escuchar audio por sí solo no permite leer y escribir los datos adjuntos. No es necesario para mostrar las portadas embebidas de tu música.
4. Vuelve a analizar la biblioteca del móvil, o usa **Revisar y sincronizar datos**. Musync también analiza la carpeta al iniciar.

Cuando edites una canción enlazada en Android, sus cambios se publican junto a la copia de música. Al reconectar, **Sincronizar datos y portadas** en la PC recibe esos cambios y envía los de la PC. Si falta permiso o hay cambios pendientes incompatibles, la edición se conserva en la biblioteca y Musync avisa que el intercambio sigue pendiente.

Una canción todavía no enlazada conserva sus ediciones localmente hasta transferirla o establecer el vínculo. La sincronización se realiza al ejecutar estas acciones; no existe todavía un servicio de sincronización inalámbrica ni en tiempo real.

## Conflictos

Musync conserva la última versión compartida con cada copia. Combina cambios en campos distintos: por ejemplo, artista corregido en el móvil y género corregido en la PC. Si ambos cambian el mismo campo de forma diferente, muestra ambas versiones y espera que elijas una. La elección conserva la versión completa indicada para esa canción; la interfaz muestra los datos que difieren.

Los botones de resolución validan que ninguna versión haya cambiado desde que se mostró el conflicto. Una respuesta antigua no sobrescribe una edición nueva.

## Archivos y alcance

Cada copia enlazada tiene un archivo `nombre-del-audio.musync.json`. Las portadas se guardan por contenido en `.musync-covers`, junto a la música, y se importan a la caché privada del receptor. Mantén esos archivos junto a la copia para conservar el vínculo. Los datos se validan contra la identidad y el tamaño del audio; las rutas externas, enlaces simbólicos, archivos demasiado grandes y portadas incompatibles se rechazan.

Las ediciones siguen en SQLite y sobreviven a los reescaneos. **Escribir también las etiquetas en el archivo** permanece opcional y conserva una copia original. La eliminación de canciones continúa siendo una acción independiente: no se propaga automáticamente a los otros dispositivos.

Android 11+ requiere en esta implementación el acceso a archivos del sistema. La app permite abrir ese ajuste sólo al solicitarlo. La API de permisos está documentada por [Android Developers](https://developer.android.com/training/data-storage/manage-all-files). Una implementación con permisos por carpeta mediante SAF es una mejora pendiente.

## Verificación

Pruebas Rust con dos bibliotecas y archivos temporales: primera transferencia, portada y letra, cambios en ambos sentidos, mezcla por campo, conflictos, resolución obsoleta, conservación de audio, reescaneo e integridad de archivos adjuntos. Pruebas del APK en Android: permiso ausente/presente, importación real, edición y exportación, recepción de cambios y resolución de conflicto. Las pruebas de fixtures nunca se ejecutan sobre el teléfono personal.
