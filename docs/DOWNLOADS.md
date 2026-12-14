# Descargas con sesión en Musync 0.3.0

Musync usa yt-dlp y FFmpeg en escritorio. La ventana de navegación permite explorar páginas multimedia y recuperar el enlace visitado. Para acceder a una lista privada se elige explícitamente la sesión de un navegador externo o un archivo de cookies Netscape.

## Una lista de tu cuenta de YouTube Music

1. Inicia sesión en YouTube Music desde tu navegador habitual. El botón de Musync abre el navegador predeterminado; comprueba que sea el mismo que seleccionarás como fuente de sesión.
2. En **Explorar**, selecciona la fuente de sesión: navegador o archivo de cookies. Acepta el uso de esa sesión mediante la casilla de la interfaz. Musync no pide tu contraseña.
3. Copia el enlace de la lista y cárgala. Se muestran páginas de hasta 150 entradas. Puedes seleccionar canciones en varias páginas, hasta 300 por lote.
4. Elige una carpeta y el formato: audio original, MP3 o vídeo. MP3 y vídeo requieren FFmpeg.
5. Añade la selección a descargas. Se ejecutan hasta tres simultáneamente; puedes cancelar las que esperan o se descargan. La fase final de guardado ya no se cancela. Cambiar de sección mantiene los trabajos activos.
6. Al terminar, importa los audios a la biblioteca desde el resultado de descarga.

La cola vive en el proceso de Musync: cambiar de pestaña no la interrumpe, pero cerrar la aplicación no conserva trabajos para reanudarlos. Los archivos existentes no se reemplazan.

## Descargar la lista que está en reproducción

La extensión de referencia obtiene la URL de la pestaña y deja que yt-dlp resuelva la lista. Musync incorpora el mismo concepto sin conceder permisos locales a las páginas remotas.

- En la ventana del explorador de Musync, abre una canción dentro de una lista de YouTube o YouTube Music. Al regresar a Explorar, **Cargar lista en reproducción** consulta la dirección actual de esa ventana y conserva el identificador `list`.
- Si reproduces en Chrome, Firefox u otro navegador externo, pega la dirección completa de esa pestaña o el enlace compartido de la lista. Musync no tiene acceso automático a las pestañas de otros navegadores.
- **Descargar lista completa** procesa la lista por páginas automáticamente. No exige seleccionar cada página y el total no se limita a los 300 trabajos que caben simultáneamente en espera. Se mantiene un máximo de tres descargas activas.
- Puedes cancelar toda la operación; los archivos que ya terminaron de guardarse permanecen. Para importar el resultado se usa la carpeta elegida.

Esto obtiene la lista representada por el enlace. No captura una instantánea del DOM de una cola efímera, ni garantiza incluir canciones agregadas a mano que no pertenezcan a esa lista. Las radios y mezclas dinámicas deben guardarse primero como una lista fija. La biblioteca de pruebas puede usar más de 300 entradas sin requerir interacción por página; una lista de hasta 100 000 posiciones es el límite técnico de enumeración, con error visible al superarlo.

## Por qué el inicio de sesión se hace fuera

Google restringe los flujos OAuth en navegadores embebidos controlados por otra aplicación. Incorporar un navegador no garantiza que Google permita iniciar sesión, ni comparte automáticamente las cookies con yt-dlp. Por eso la navegación y la elección de sesión son pasos explícitos. [Política oficial de Google](https://developers.google.com/identity/protocols/oauth2/policies).

yt-dlp admite leer cookies de navegadores compatibles y archivos Netscape. Sin un perfil explícito, yt-dlp elige el perfil utilizado más recientemente (y todos sus contenedores en Firefox). Musync no incluye selector de perfiles: para elegir una cuenta concreta entre varios perfiles, usa un archivo exportado del perfil deseado. El sistema puede impedir descifrar o abrir una base de cookies; en ese caso se muestra un error y se puede usar un archivo exportado. No se garantiza compatibilidad con cada versión, perfil o mecanismo de cifrado. [FAQ oficial de yt-dlp](https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp).

La fuente de sesión vuelve a estar desactivada al abrir esta sección. El contenido de las cookies no se guarda en SQLite, preferencias, historial de trabajos ni mensajes de error. Los archivos Netscape se validan y se copian a un archivo temporal privado para cada operación; yt-dlp puede actualizar esa copia, que se elimina al terminar normalmente. El archivo original permanece intacto. No se combinan la lectura del navegador y la exportación de todas sus cookies. Una sesión caducada, restricciones del servicio o cambios de YouTube pueden impedir la descarga aunque el enlace sea correcto.

## Android y alcance de las pruebas

En escritorio, Musync ejecuta `yt-dlp` y `FFmpeg` del sistema o de su carpeta de herramientas. En Android, Musync inicializa un contenedor nativo autogestionado dentro del sandbox de la aplicación (`youtubedl-android` 0.18.1 con Python 3.12, `yt-dlp` 2026.07.04 empaquetado en `res/raw/ytdlp`, `FFmpeg` 7.0.1 y `QuickJS` extraídos en `nativeLibraryDir` con contexto SELinux `apk_data_file` y almacenamiento temporal interno `cacheDir` antes de publicar en `/storage/emulated/0/Music`). En Android también se pueden importar archivos de cookies Netscape desde el selector del sistema (`content://`).

La verificación incluye navegación de listas, selección entre páginas, cancelación y cambio de sección con IPC simulado. La integración real usa yt-dlp contra un servidor local que exige una cookie sintética: se comprueba rechazo sin sesión, lectura y descarga con sesión, conservación del archivo original y eliminación de la copia temporal. No se ha accedido a una cuenta Google real ni se ha certificado la descarga de una lista privada de YouTube Music.
