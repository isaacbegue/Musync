# Notas de Desarrollo: Dinámica de Actualización

## Dinámica de Instalación Continua
A petición del usuario, a partir de ahora, cada vez que se realice un cambio significativo o un "entregable final", la aplicación no sólo se probará en modo desarrollo (`npm run tauri dev`), sino que se deberá **compilar e instalar automáticamente**.

**Pasos para el asistente:**
1. Realizar los cambios en el código.
2. Probar que compila.
3. Ejecutar `npm run tauri build`.
4. Una vez terminado el build, instalar el paquete generado utilizando `sudo dpkg -i src-tauri/target/release/bundle/deb/*.deb`.
5. Mostrar la aplicación al usuario.

## Configuración de Escaneo
- La carpeta de música (`/mnt/datos/Música` u otra) ahora se configura directamente desde la interfaz en la pestaña **Ajustes**.
- Al iniciar la aplicación, siempre que exista una ruta configurada (o la predeterminada del sistema), se ejecuta el auto-escaneo en automático para mantener la biblioteca siempre actualizada.
