# Control de Musync desde asistentes

Musync 0.3.0 utiliza exclusivamente asistentes de voz externos. La aplicación no reconoce voz, no activa el micrófono y no pide permiso de grabación. En Android usa las integraciones multimedia del sistema; en el ordenador mantiene una API HTTP local para asistentes y scripts.

## Google/Gemini en Android

Configura Google/Gemini como asistente del teléfono. Con Musync reproduciendo, los comandos de pausa, reanudar, siguiente y anterior se dirigen a la sesión multimedia activa. «Sube/baja el volumen» cambia el volumen multimedia del dispositivo, que es distinto del ajuste de ganancia interno de Musync. Google documenta estos controles en [Device assistance](https://support.google.com/gemini/answer/15235441?hl=en-GB).

Musync expone su biblioteca y búsqueda a los clientes multimedia de Android. El objetivo es que un asistente compatible pueda iniciar música con «reproduce música en Musync» o buscar una canción. La integración sigue [Google Assistant y aplicaciones multimedia](https://developer.android.com/media/implement/assistant). Que Google interprete esa frase y seleccione la app depende de su versión, configuración e integraciones admitidas: registrar un servicio Android no inscribe automáticamente Musync como proveedor conectado de Gemini. «Reproduce mi música» sin nombrar una app puede abrir otro servicio. [Servicios musicales admitidos por Gemini](https://support.google.com/gemini/answer/15300097?hl=en).

La validación mediante intents y controladores Android no prueba el reconocimiento real de «Hey Google». Los resultados concretos de la integración están en [la documentación Android](android/README.md).

## API local para asistentes del ordenador

La aplicación nativa debe estar abierta y su interfaz debe haber terminado de cargar. Iniciar sólo Vite con `npm run dev` no inicia esta API.

El contrato descrito aquí procede de [api_server.rs](../src-tauri/src/api_server.rs), de los manejadores de [App.tsx](../src/App.tsx) y de [mediaSession.ts](../src/services/mediaSession.ts).

## Detectar la aplicación y consultar el estado

La dirección es `http://127.0.0.1:4040`. El servidor escucha únicamente en loopback IPv4 del dispositivo donde se ejecuta Musync. Un asistente en otro ordenador, un móvil distinto o un servicio en la nube no tiene acceso directo a esa dirección.

```bash
curl --fail --silent --show-error --max-time 3 \
  http://127.0.0.1:4040/api/status
```

Comprueba que el resultado JSON contiene `"app": "Musync"` y `"status": "ok"`; una respuesta HTTP de otro programa que use el puerto 4040 no identifica a Musync. `command_support` enumera los comandos anunciados por esa versión. No hay descubrimiento mediante mDNS ni un servidor MCP incorporado; el asistente puede envolver estas solicitudes HTTP en sus propias herramientas.

Ejemplo ilustrativo de respuesta:

```json
{
  "status": "ok",
  "app": "Musync",
  "version": "0.3.0",
  "player": {
    "playing": true,
    "track_id": 42,
    "title": "Canción de ejemplo",
    "artist": "Artista de ejemplo",
    "position": 31.2,
    "duration": 215,
    "volume": 0.85,
    "queue_length": 150
  },
  "updated_at": 1789131600,
  "command_support": [
    "play", "pause", "toggle", "next", "previous",
    "shuffle", "volume", "seek", "search-and-play"
  ],
  "voice_input": "external_assistant"
}
```

`position` y `duration` están en segundos; `volume` va de 0 a 1 y refleja el silencio como 0. `track_id`, `title` y `artist` pueden ser `null`. `queue_length` cuenta las entradas de la fila actual, incluidas las apariciones repetidas de una canción.

`updated_at` es la marca Unix en segundos de la última actualización enviada por la interfaz. El estado es una instantánea y puede llegar con retraso. Una fecha antigua mientras el reproductor está pausado no demuestra que la aplicación haya dejado de funcionar: la interfaz actualiza al cambiar el estado, no mantiene un latido permanente. `voice_input` describe la integración con asistentes; no indica que el micrófono esté escuchando.

## Comandos disponibles

Todos los comandos de reproducción usan **POST**. Los parámetros se envían en la URL; el servidor actual no interpreta cuerpos JSON ni formularios para estos comandos.

- `/api/player/play`: reanuda la canción actual. Si aún no hay una, intenta reproducir la primera canción de la vista filtrada de la interfaz. Si la canción terminó, vuelve a iniciarla.
- `/api/player/pause`: pausa la reproducción.
- `/api/player/toggle`: alterna reproducción y pausa.
- `/api/player/next`: avanza en la fila. Al final, se detiene o vuelve al inicio según el modo de repetición de la aplicación.
- `/api/player/previous`: vuelve al inicio de la canción si lleva más de tres segundos; de lo contrario pasa a la anterior. `/api/player/prev` es un alias.
- `/api/player/shuffle`: alterna el modo aleatorio. No es una orden para fijarlo en un valor concreto y no ejecuta el botón «Mix rápido».
- `/api/player/volume?value=0.5`: fija el volumen y desactiva el silencio. `value` debe ser un número finito entre 0 y 1.
- `/api/player/seek?seconds=90`: busca una posición absoluta. `seconds` debe ser un número finito mayor o igual que 0; la interfaz lo limita a la duración disponible.
- `/api/player/search-and-play?query=texto`: busca en la biblioteca local y reproduce la primera coincidencia por título, artista o álbum, sin distinguir mayúsculas. No busca ni descarga en Internet. La búsqueda usa la biblioteca completa, independientemente del filtro visible, y crea una nueva fila desde la coincidencia con hasta 150 entradas iniciales. La consulta debe contener texto y ocupar como máximo 500 bytes UTF-8; conviene quitar espacios al principio y al final.

Pausar y reanudar:

```bash
curl --fail --silent --show-error --max-time 3 -X POST \
  http://127.0.0.1:4040/api/player/pause

curl --fail --silent --show-error --max-time 3 -X POST \
  http://127.0.0.1:4040/api/player/play
```

Cambiar canción, volumen o posición:

```bash
curl --fail --silent --show-error --max-time 3 -X POST \
  http://127.0.0.1:4040/api/player/next

curl --fail --silent --show-error --max-time 3 -X POST \
  'http://127.0.0.1:4040/api/player/volume?value=0.5'

curl --fail --silent --show-error --max-time 3 -X POST \
  'http://127.0.0.1:4040/api/player/seek?seconds=90'
```

Buscar texto con espacios o acentos sin construir la URL manualmente:

```bash
curl --fail --silent --show-error --max-time 3 --get -X POST \
  --data-urlencode 'query=Artista de ejemplo' \
  http://127.0.0.1:4040/api/player/search-and-play
```

En este último ejemplo, `--get` coloca los datos codificados en la URL y `-X POST` mantiene el método que requiere Musync. En PowerShell se puede usar `curl.exe`; adapta las continuaciones de línea del ejemplo Bash o ejecuta la orden en una sola línea.

## Interpretar la respuesta y confirmar el resultado

Una orden válida devuelve **202 Accepted**, por ejemplo:

```json
{"status":"accepted","command":{"action":"pause"}}
```

Esto confirma que el backend emitió el comando hacia la interfaz. **No confirma que la canción ya se esté reproduciendo, que la búsqueda haya encontrado una coincidencia o que el dispositivo de audio esté disponible.** Tras una orden, vuelve a consultar `/api/status` y compara `player.playing`, `track_id`, `position` o `volume`, según corresponda. Es razonable permitir varios segundos para cargar una canción y espaciar las consultas, por ejemplo una cada segundo durante ese plazo.

El estado actual no expone una confirmación por identificador de comando ni todos los errores de reproducción. Una búsqueda sin coincidencias muestra un mensaje en la aplicación y conserva la reproducción anterior. Si no puedes confirmar el resultado, informa de que la orden fue aceptada y de lo que observaste; no afirmes que se completó.

No repitas automáticamente `toggle`, `next`, `previous`, `shuffle` o `search-and-play` después de un tiempo de espera: el primer intento puede haber surtido efecto. `play` y `pause` expresan mejor una intención concreta que `toggle`.

Respuestas de error relevantes:

- `400`: parámetro ausente, vacío, fuera de rango o comando desconocido dentro de `/api/player/`.
- `403`: cabecera Host u origen no admitidos.
- `404`: ruta o método no disponible.
- `503`: no se pudo emitir el comando hacia la aplicación.
- Conexión rechazada o tiempo agotado: comprueba que Musync nativo esté abierto en el mismo dispositivo y que otro proceso no esté ocupando el puerto 4040. El servidor no selecciona automáticamente otro puerto.

## Alcance de la integración

La API no requiere token para clientes locales como `curl`. Las solicitudes de páginas web se restringen a los orígenes de la propia aplicación y del entorno de desarrollo. Una web de terceros no puede habilitar el acceso cambiando únicamente sus opciones de CORS. No se incluye un modo de publicación en la red ni control remoto entre dispositivos.

Esta versión no ofrece endpoints para listar toda la biblioteca, elegir una pista por ID, editar la fila, cambiar repetición o ecualizador, gestionar listas, sincronizar, borrar archivos o descargar canciones. Tampoco expone el estado de shuffle/repetición en `/api/status`. Esas operaciones siguen disponibles en la interfaz donde estén implementadas; no deben inventarse rutas HTTP para ellas.

Existen además `GET` y `HEAD /api/stream?path=...` y `/api/cover?path=...`, usados por el reproductor para leer audio y portadas registrados en la biblioteca. Admiten un rango de bytes por petición. No son endpoints de exploración libre de archivos ni mecanismos para importar rutas nuevas.

## Voz, controles del sistema y plataformas

Un asistente de voz externo puede convertir «pausa la música», «pon el volumen al cincuenta por ciento» o «reproduce Artista de ejemplo» en los comandos anteriores. El reconocimiento de voz pertenece a ese asistente externo.

En **Linux y Windows**, Musync registra metadatos y acciones mediante `navigator.mediaSession` cuando la WebView lo permite. La presencia de controles de bloqueo, teclas multimedia y audífonos depende de la implementación de la WebView y del sistema. El código actual no implementa un servicio MPRIS propio en Linux ni un puente nativo SMTC independiente en Windows; no se puede prometer que todos los asistentes o entornos de escritorio lo descubran como reproductor del sistema. Para un asistente local, `/api/status` y los comandos HTTP son la integración explícita.

En **Android**, el servicio nativo Media3 mantiene reproducción y controles de notificación, bloqueo y teclas multimedia; consulta [la documentación de Android](android/README.md) para el alcance verificado. La API HTTP se encuentra en el loopback del móvil y sus comandos y snapshots siguen pasando por la interfaz. Si Android suspende la WebView, una respuesta 202 o una instantánea anterior no garantizan control inmediato mediante HTTP; los controles nativos de MediaSession siguen la ruta del servicio.

La comprobación de estas rutas contra el código no equivale a una certificación de hardware. Windows, cada escritorio Linux y los audífonos físicos requieren su propia verificación.
