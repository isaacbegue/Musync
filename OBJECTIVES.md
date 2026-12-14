# Musync — objetivos y criterios de aceptación

Actualizado: 13 de septiembre de 2026. Plataforma: Tauri 2, React/TypeScript, Rust y SQLite. Este documento define el producto completo; la existencia de una interfaz no demuestra que una función esté verificada en todas las plataformas. La evidencia actual está en `docs/VERIFICATION-0.3.2.md`; la verificación inicial se conserva en `docs/VERIFICATION.md`.

Estados: **implementado** = existe el flujo; **verificado** = cuenta con la prueba descrita; **pendiente** = necesita implementación o validación adicional. No hay puntuación de calidad inventada ni certificación automática de una plataforma sin probarla.

## 1. Biblioteca

- [x] Escanear recursivamente `/mnt/datos/Música` en Linux.
- [x] Elegir carpeta desde Ajustes y desde el estado vacío de la biblioteca.
- [x] Escribir una ruta manual, guardarla y reescanear esa misma ruta una sola vez.
- [x] Resolver la carpeta de música del sistema en otras plataformas.
- [x] Leer título, artista, álbum, año, género, duración, letras y portada embebida.
- [x] Reconocer MP3, FLAC, WAV, OGG/OGA, Opus, M4A, AAC, AIFF y WMA; la reproducción depende de los decodificadores del sistema.
- [x] Mostrar el resultado real al terminar el escaneo, incluidos errores de acceso/metadatos.
- [x] Reescanear sin duplicar IDs ni borrar ediciones manuales.
- [x] Vistas de canciones, artistas, álbumes, años y géneros, búsqueda y navegación de grupos.
- [x] Mostrar portadas y agrupar canciones sin metadatos como “Desconocido”.
- [x] Selección individual, múltiple y botón explícito «Seleccionar» en móvil; conservar selección y acciones al cambiar de tamaño.
- [x] Actualizar la carpeta al abrir y omitir archivos no disponibles de biblioteca/listas reproducibles, conservando datos y membresías para cuando reaparezcan.
- [ ] Reconocer archivos movidos como la misma pista y migrar sus referencias automáticamente.
- [ ] Medir rendimiento con bibliotecas de 10 000 y 100 000 canciones; paginación/virtualización de biblioteca según resultados.

Verificación inicial del 11 de septiembre: **104 archivos detectados, 104 con duración, 104 con portada y 104 decodificados completamente por FFmpeg**, sin errores ni modificaciones de tamaño/fecha de los originales. El reescaneo del 12 de septiembre encontró **103 archivos, todos con duración y portada**, sin errores y sin modificar la colección; el contenido disponible cambió entre ambos escaneos.

## 2. Reproducción y fila actual

- [x] Reproducir, pausar, reanudar, anterior, siguiente, volumen, silencio y desplazamiento temporal con ratón, teclado o pantalla táctil.
- [x] Al seleccionar una canción, crear la fila desde esa canción y las que le siguen en el orden de la vista, con máximo inicial de 150.
- [x] Abrir automáticamente la fila en un panel lateral **izquierdo**, adaptable al ancho móvil.
- [x] Botón Mix rápido junto a búsqueda: elegir hasta 150 canciones de la vista filtrada y ordenarlas al azar.
- [x] Agregar inmediatamente después de la actual, al final o en una posición aleatoria del futuro.
- [x] Conservar todas las adiciones explícitas que superen 150; no truncarlas silenciosamente.
- [x] Identidad independiente de cada aparición de una canción repetida.
- [x] Arrastrar, mover con botones y quitar entradas de la fila mientras suena música.
- [x] Si se quita la entrada actual, pasar a la siguiente disponible o detenerse.
- [x] Limitar historial antiguo a 25 entradas cuando la cola extendida supera 150, manteniendo todas las futuras; repetir todo conserva el ciclo.
- [x] Aleatorio de la fila distinto del Mix rápido; al apagarlo se restaura el orden relativo conocido de las pendientes.
- [x] Repetir desactivado, toda la fila o una canción.
- [x] Avanzar al terminar una canción y reflejar correctamente pausa/fin/error.
- [x] Programar la siguiente pista sobre el reloj de audio cuando los dos buffers están preparados, sin crossfade.
- [ ] Certificar continuidad audible de todos los álbumes, formatos y dispositivos de salida de destino.

El motor web conserva como máximo la pista actual y la siguiente decodificadas. Usa streaming para archivos grandes, largos o no decodificables por Web Audio. El modo streaming, una precarga tardía o los silencios propios del archivo no permiten prometer transiciones sin separación. No se recorta música para simular continuidad.

## 3. Listas guardadas

- [x] Crear, renombrar y eliminar listas en SQLite.
- [x] Añadir y quitar canciones de las listas desde el flujo correspondiente, también en móvil.
- [x] Reproducir desde una canción de la lista y desde su inicio.
- [x] Conservar integridad de las referencias al borrar una pista.
- [ ] Reordenar el contenido de las listas guardadas (separado del reordenamiento de la fila actual).
- [x] Recuperar cola, orden, duplicados, selección, repeat y shuffle entre sesiones sin iniciar audio al abrir.
- [ ] Importar/exportar M3U/M3U8.

## 4. Sincronización y eliminación

- [x] Detectar unidades montadas en Linux (`/media`, `/run/media`, GVFS/MTP del usuario).
- [x] Detectar unidades extraíbles con letra en Windows y volúmenes en macOS en el código específico de plataforma.
- [x] Actualizar periódicamente el listado y liberar la selección de un dispositivo desconectado.
- [x] Verificar canciones sincronizadas comparando tamaño y contenido, sin depender sólo del nombre.
- [x] Palomear las coincidencias del dispositivo seleccionado.
- [x] Transferir únicamente la selección; comprobar la copia; no sobrescribir homónimos distintos.
- [x] Informar progreso, error y desconexión durante operaciones.
- [x] Borrar del dispositivo remoto y borrar localmente son acciones separadas, con confirmación explícita en la interfaz.
- [x] Validar identidad de la pista y contener las operaciones dentro del destino autorizado.
- [x] Probar copias, colisiones, identidad, enlaces y borrado sólo sobre fixtures temporales.
- [x] Borrado Android mediante MediaStore y consentimiento del sistema por canción/lote; retirar de SQLite sólo los archivos cuya eliminación se confirmó.
- [x] Mostrar errores y cancelaciones dentro del diálogo, con reintento; preservar las canciones restantes si una operación es parcial.
- [ ] Verificar con teléfono físico conectado y desconexiones durante una transferencia real.
- [ ] Implementar Windows Portable Devices para teléfonos MTP sin letra de unidad; actualmente el acceso es por almacenamiento montado.
- [x] Intercambiar metadatos, letras y portadas en ambos sentidos con base por copia, mezcla por campo y resolución explícita de conflictos.
- [x] Incluir portadas descargadas por separado y datos editados al transferir canciones o actualizar copias existentes.
- [x] Ofrecer en Android configuración de acceso a archivos, revisión local y resolución de conflictos.
- [ ] Cancelar transferencias y propagar cambios de archivos o eliminaciones según una política elegida.
- [ ] Incorporar acceso Android por carpetas mediante SAF para el intercambio de archivos adjuntos.

## 5. Datos, letras y portadas

- [x] Editor manual de título, artista, álbum, año, género y letra (texto o LRC).
- [x] Conservar ediciones en SQLite durante los reescaneos.
- [x] Escribir etiquetas en el archivo de forma opcional, con copia original, verificación y protección frente a cambios concurrentes; probado con WAV y MP3 sin recodificar audio.
- [x] Buscar candidatos específicos en iTunes, compararlos y aplicar el elegido.
- [x] Usar título/artista corregidos para buscar, ordenar por álbum/duración y permitir consulta personalizada y catálogo MX/US/ES/GB.
- [x] Elegir portada JPG/PNG/WebP manualmente, validar su contenido y revisar el borrador antes de guardar (máximo 10 MB y 16 megapíxeles).
- [x] Abrir una búsqueda web específica de la canción.
- [x] Completar datos ausentes automáticamente sólo con coincidencia de título y artista; no sustituir valores existentes en ese flujo.
- [x] Descargar portadas a caché con límites de tamaño y hosts del proveedor.
- [x] Buscar letra de una sola canción o letras faltantes por lote en LRCLib.
- [x] Buscar letra también al consultar datos y seleccionar un candidato, conservar letras existentes y revisar el borrador antes de guardar.
- [x] Corregir las rutas de caché Android y verificar portadas HTTP 200 y miniaturas en OnePlus 15R.
- [x] Notificar la finalización real de las búsquedas.
- [x] Interpretar LRC con varias marcas por línea y desplazamiento temporal (`offset`).
- [x] Mostrar letra y línea activa sobre el visualizador cuando existen tiempos; no inventar sincronía para texto plano.
- [ ] Identificar canciones sin título/artista mediante huella acústica (Chromaprint/AcoustID u otro proveedor).
- [ ] Revisar por lote candidatos ambiguos y disponer de cancelación del enriquecimiento.

La disponibilidad de iTunes, LRCLib y sus datos depende del proveedor y la conexión. El editor informa qué almacenamiento modifica y conserva la música original salvo que el usuario solicite escribir etiquetas en el archivo.

## 6. Audio y visualización

- [x] Ecualizador de cinco bandas: 60, 250, 1 000, 4 000 y 12 000 Hz, ±12 dB, y presets.
- [x] Guardar ecualización, normalización y boost entre sesiones.
- [x] Normalizar RMS por pista decodificada, con límite de ganancia y margen para picos.
- [x] Compresión dinámica para el camino de streaming.
- [x] Boost moderado y boost menor cuando normalización también está activa.
- [x] Protección de picos **después** de EQ y boost; salida de muestras bajo escala completa.
- [x] Visualizador con espectro, ondas, partículas, luz y portadas.
- [x] Mostrar letras sobre la animación y controles de transporte.
- [x] Icono de ondas y acceso rotulado al visualizador en Android, conservando tocar la canción actual.
- [x] Portada frontal nítida opcional y persistente, con espacios separados para portada y letra; sin superposición ni recorte de la línea activa hasta 320×568.
- [ ] Certificar LUFS/EBU R128, ReplayGain por álbum y picos entre muestras; la normalización actual no afirma implementar esos estándares.
- [ ] Medir FPS, consumo, batería y latencia en hardware objetivo; no afirmar 60 FPS constantes sin medición.

## 7. Android y controles del sistema

- [x] Interfaz adaptable con navegación inferior, búsqueda, vistas desplazables y menús táctiles.
- [x] Desplazar Ajustes hasta sus últimos controles sin que el reproductor los cubra; verificado hasta 320×568.
- [x] Acceder a edición, búsqueda de datos/letra y borrado desde el menú de la canción actual; buscar letras desde la biblioteca móvil.
- [x] Mantener accesibles seek, volumen, anterior/siguiente, repeat, shuffle, fila y EQ en 390 px.
- [x] Solicitar acceso a audio según versión de Android en el proyecto nativo.
- [x] Puente Web Media Session para los entornos que lo soportan.
- [x] Servicio Android Media3 en primer plano, sesión multimedia, tarjeta del sistema, pantalla bloqueada y teclas multimedia, verificados en emulador Android 36.1.
- [x] Avance automático con WebView suspendida, cola nativa editable, EQ/normalización/boost y espectro PCM.
- [x] Recuperar el estado del servicio al recrear la interfaz; la verificación y límites se detallan en `docs/android/README.md`.
- [x] Instalar APK ARM64 0.3.0 en OnePlus 15R con Android 16, conservar permisos, abrir la interfaz y detectar sus 78 canciones.
- [ ] Validar Android físico: permisos denegados/revocados, reconexión Bluetooth, audio focus, llamadas, batería y restricciones de segundo plano.
- [ ] Usar Storage Access Framework/MediaStore para todos los flujos de carpetas y escritura bajo scoped storage.
- [ ] Publicación en tienda y firma de distribución. Un APK compilado no equivale a certificación de tienda.

## 8. Asistentes y voz

- [x] API local `http://127.0.0.1:4040/api/status` con estado real, pista, posición, volumen y longitud de fila.
- [x] Comandos POST de reproducción, pausa, toggle, anterior, siguiente, shuffle, seek, volumen y búsqueda/reproducción.
- [x] Validación de números y estado actualizado; aceptar un comando no equivale a que el archivo ya haya empezado a sonar.
- [x] Restringir orígenes web y Host; no exponer lectura de archivos arbitrarios vía streaming/portadas.
- [x] Asistente exclusivamente externo: retirar reconocimiento propio, botones de micrófono y permisos de grabación.
- [x] Exponer catálogo, búsqueda e inicio desde cero a los clientes multimedia de Android; verificar búsqueda y control mediante MediaBrowser en emulador.
- [ ] Verificar frases reales con Google/Gemini en teléfono físico; la elección del proveedor musical depende también de Google.
- [ ] Descubrimiento MPRIS/SMTC nativo garantizado en Linux/Windows además de Media Session.
- [ ] MCP dedicado, OpenAPI y configuración de atajos/automatizaciones de voz por plataforma.

## 9. Explorar y descargar

- [x] Sección Explorar con búsqueda por canción/artista y enlaces multimedia.
- [x] Usar sesión elegida de Chrome/Firefox/otros navegadores o archivo Netscape para búsquedas y descargas autenticadas; integración real probada con cookies sintéticas.
- [x] Cargar listas por páginas de 150, seleccionar hasta 300 canciones por lote y descargarlas en cola nativa cancelable con tres trabajos simultáneos; paginado de 301 elementos probado con yt-dlp real.
- [x] Capturar el identificador de la lista en la URL actual del explorador y descargar una lista completa mediante enumeración automática, sin seleccionar cada página; no confundir lista del enlace con cola efímera/radio.
- [x] Ventana de navegación independiente en escritorio, accesos YouTube Music/YouTube/Internet Archive, captura del enlace visitado y alternativa de navegador del sistema.
- [x] Ejecutar yt-dlp sin shell, con parámetros y rutas validadas.
- [x] Detectar versión de yt-dlp y disponibilidad de FFmpeg; comunicar dependencias ausentes.
- [x] Mostrar resultados y exigir selección explícita antes de descargar.
- [x] Elegir carpeta y formato, seguir progreso y cancelar trabajos.
- [x] Publicar archivos sin sobrescribir existentes e importar audio finalizado a la biblioteca.
- [x] Mantener la web remota sin permisos IPC y bloquear el protocolo compartido de archivos, incluso tras seleccionar una carpeta local.
- [x] Empaquetar e inicializar un contenedor nativo de descargas Android soportado (Python 3.12 + yt-dlp + FFmpeg + QuickJS en `nativeLibraryDir` y `no_backup`).
- [ ] Verificar compatibilidad periódica con servicios externos; pueden cambiar y exigir actualización de yt-dlp.

## 10. Experiencia y entrega

- [x] Tema oscuro con cuatro acentos, soniditos desactivables y preferencias persistentes.
- [x] Foco visible, controles táctiles, sliders con nombres accesibles, editor modal y errores visibles.
- [x] Respetar movimiento reducido y permitir desactivar animaciones desde Ajustes.
- [x] Empaquetar la fuente localmente para que la interfaz funcione sin solicitar Google Fonts.
- [x] Verificar flujos y ausencia de desbordamiento en 320, 390 y 1440 px.
- [ ] Auditoría completa con lector de pantalla, teclado, contrastes, orientación horizontal y ampliación de texto.
- [ ] Sondeos de rendimiento y estabilidad durante sesiones de varias horas.
- [ ] Paquetes firmados y pruebas nativas de Linux, Windows y Android; macOS/iOS como ampliaciones sujetas a SDK/hardware.

## Puerta de publicación

1. Compilar TypeScript y Rust sin errores.
2. Pasar las pruebas de cola, voz, LRC, DSP, continuidad sintética, SQLite, rutas, sincronización y descargas.
3. Pasar E2E de escritorio/móvil con audio real generado y backend simulado claramente identificado.
4. Verificar biblioteca real sin alterarla y prueba de integración del ejecutable nativo.
5. Documentar plataformas probadas, limitaciones y pasos reproducibles en `docs/VERIFICATION.md`.
6. No presentar funcionalidades pendientes, servicios externos o dispositivos no probados como certificados.
