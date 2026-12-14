# Aislamiento del explorador multimedia

Revisión del 11 de septiembre de 2026, para Musync 0.2.0. Este documento registra el cierre de dos vías de acceso a archivos mediante el protocolo `asset` y la comprobación del bloqueo de IPC remoto. No constituye una auditoría completa de seguridad.

## Hallazgo y resolución

La configuración anterior permitía leer todo el sistema de archivos por `asset`, tanto mediante patrones globales como mediante `allow_directory("/", true)`. En Tauri, este protocolo puede registrarse en cada WebView, incluida una ventana que muestre una página externa. Su respuesta utiliza como origen CORS el origen inicial de esa ventana. Las capabilities que limitan IPC a `main` no restringen por sí mismas las lecturas de ese protocolo; el caso de una página HTTP remota no queda protegido por las restricciones de contenido mixto de HTTPS.

Se encontró además una ampliación indirecta: `tauri-plugin-dialog` concede a los ámbitos compartidos la carpeta que el usuario selecciona. Con el feature `protocol-asset` compilado, ese permiso también alcanza al ámbito de `asset`. Por ello, una lista de permisos inicialmente vacía no basta para mantener bloqueadas las lecturas después de abrir el selector nativo.

La configuración final de [tauri.conf.json](../src-tauri/tauri.conf.json) establece `enable: false` y un ámbito con `allow: []`, `deny: ["**", "/**"]` y `requireLiteralLeadingDot: false`. La denegación tiene precedencia sobre los permisos que se añadan después. La opción de puntos iniciales permite que esos patrones de denegación también cubran archivos y directorios ocultos. La protección se mantiene aunque el feature `protocol-asset` forme parte de una compilación.

Se retiró la ampliación global del ámbito en la inicialización. Audio, portadas y las imágenes de Media Session usan la API HTTP local, que comprueba que el archivo esté registrado en la biblioteca. Se eliminaron los fallbacks de `convertFileSrc`; una portada ausente muestra una imagen neutra integrada.

## IPC de la ventana externa

Las capabilities actuales sólo conceden permisos a la ventana `main`, sin orígenes remotos. El explorador rechaza la navegación hacia direcciones locales y hacia el origen de desarrollo de la aplicación.

También se revisaron los comandos propios registrados con `#[tauri::command]`, que no tienen un AppManifest de permisos propio. En **Tauri 2.11.5**, la comprobación ACL se ejecuta cuando una solicitud procede de un origen remoto, incluso si no existe ese AppManifest. Si no se resuelve una capability que la autorice, la solicitud se rechaza antes de llamar al comando. Esta protección por origen es necesaria: la exclusión de `media-browser` en las capabilities no debe interpretarse como una prohibición universal de comandos propios en cualquier ventana que llegue a cargar contenido local.

## Fuentes del runtime revisadas

Se inspeccionó el código descargado en el registro local de Cargo. Las versiones quedan identificadas en [Cargo.lock](../src-tauri/Cargo.lock). Las ubicaciones siguientes son relativas al directorio de cada crate, no referencias a la rama más reciente del proyecto:

- **`tauri-2.11.5/src/manager/webview.rs`, líneas 245–259 y 337–347:** origen de la ventana y registro del protocolo `asset` por WebView.
- **`tauri-2.11.5/src/protocol/asset.rs`, líneas 32–64:** respuesta CORS y comprobación del ámbito antes de abrir archivos.
- **`tauri-plugin-dialog-2.7.2/src/commands.rs`, líneas 155–179:** concesión de la carpeta seleccionada al ámbito compartido.
- **`tauri-2.11.5/src/scope/mod.rs`, líneas 14–32:** propagación de permisos a `asset` cuando su feature está compilado.
- **`tauri-2.11.5/src/scope/fs.rs`, líneas 215–247 y 419–447:** opciones del matcher, canonicalización y precedencia de `deny` sobre `allow`.
- **`tauri-2.11.5/src/webview/mod.rs`, líneas 1698–1728 y 1819–1854:** clasificación de origen y rechazo de IPC remoto sin permiso.
- **`tauri-2.11.5/src/webview/mod.rs`, prueba `remote_origin_blocked_for_custom_commands_without_app_manifest`, desde la línea 2424:** regresión del propio runtime con una solicitud IPC remota simulada. Se revisó su implementación; no se ejecutó esa suite upstream en esta entrega.

## Pruebas de regresión y reproducción

[tests/security-config.test.ts](../tests/security-config.test.ts) aporta **7 pruebas aprobadas** incluidas en la suite Vitest. Comprueban la configuración de denegación, ausencia de ampliaciones propias del ámbito, capabilities y permisos inline, ausencia de fallbacks `asset`, comportamiento de la portada neutra y el mínimo de versión Tauri revisado para IPC remoto.

```bash
npm test -- tests/security-config.test.ts
```

[tests/security-scope-check.rs](../tests/security-scope-check.rs) aporta **3 pruebas adicionales aprobadas**, ejecutadas fuera de Cargo:

1. Deserializa la configuración final mediante el tipo real `tauri_utils::config::Config` y comprueba los campos de denegación.
2. Usa el crate `glob` real para comprobar archivos ordinarios, archivos ocultos y archivos bajo directorios ocultos. Primero simula el permiso de una carpeta seleccionada; después verifica que la denegación global lo anule.
3. Repite la comprobación tras canonicalizar un directorio seleccionado que sea un enlace simbólico. Esta prueba de enlaces se ejecutó en Linux y está condicionada a Unix.

El matcher usa `case_sensitive: true`, `require_literal_separator: true` y `require_literal_leading_dot: false`, con evaluación de denegaciones antes de permisos. No crea un objeto WebView ni ejecuta el plugin de diálogos; reproduce el orden de evaluación revisado con el matcher real y archivos sintéticos temporales.

Ejecuta este bloque desde la raíz del repositorio, después de disponer de una compilación Rust de depuración. Usa únicamente `.rlib` ya presentes; no añade dependencias ni cambia variables del directorio personal:

```bash
python3 - <<'PY'
import pathlib
import re
import subprocess
import tempfile

root = pathlib.Path.cwd()
deps = root / 'src-tauri/target/debug/deps'
externs = []
for crate in ['glob', 'tauri_utils', 'serde_json']:
    pattern = re.compile(r'lib' + re.escape(crate) + r'-[0-9a-f]+\.rlib')
    candidates = [path for path in deps.iterdir() if pattern.fullmatch(path.name)]
    if not candidates:
        raise SystemExit(f'Falta el artefacto compilado de {crate} en {deps}')
    library = max(candidates, key=lambda path: path.stat().st_mtime)
    externs.extend(['--extern', f'{crate}={library}'])

with tempfile.TemporaryDirectory(prefix='musync-scope-test-bin-') as temporary:
    binary = pathlib.Path(temporary) / 'security-scope-check'
    subprocess.run([
        'rustc', '--edition=2021', '--test', 'tests/security-scope-check.rs',
        '-L', f'dependency={deps}', *externs, '-o', str(binary)
    ], check=True)
    subprocess.run([str(binary), '--nocapture'], check=True)
PY
```

La salida de esta entrega fue **3 aprobadas, 0 fallidas**. La deserialización comprueba que el tipo de configuración real acepta esos campos; no sustituye la compilación del paquete, que se verifica por separado.

## Alcance y límites

Las 7 pruebas Vitest y las 3 pruebas de configuración/matcher no demuestran por sí solas el rechazo de una solicitud `asset` dentro de cada WebKit o WebView2. No se realizó una prueba de explotación contra archivos privados ni se modificó música real. La validación de IPC remoto se apoya en la implementación y regresión upstream de Tauri 2.11.5 revisadas; un cambio de runtime, navegación o capabilities requiere volver a comprobar ese supuesto.

La CSP de la aplicación permanece en `null`; este cierre no equivale a una evaluación de XSS de la interfaz principal. También quedan fuera de este alcance una auditoría completa de dependencias, los permisos de todos los sistemas operativos y pruebas adversarias de hardware o red. La evidencia general de la entrega está en [VERIFICATION.md](VERIFICATION.md).
