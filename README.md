# 🖍️ Pizarra colaborativa

Pizarra en tiempo real para varias PCs. No necesita servidor propio: es una página estática (GitHub Pages). Las computadoras se comunican a través de un servidor MQTT público por WebSocket seguro (funciona también en redes de empresa que bloquean WebRTC), y todo lo que viaja va cifrado con una clave que sale del código de acceso y del código del tablero.

## Cómo se usa

1. Al abrir la página aparece solo un cuadro para el **código de acceso** (lo entrega el desarrollador).
2. Con el código correcto se elige **Nuevo tablero** o **Unirse**.
3. **Nuevo tablero** genera un código al azar de 6 caracteres. Compártelo, o comparte el enlace con el botón 🔗.
4. En la otra PC se abre el enlace (o la página), se escribe el código de acceso y luego **Unirse** con el código del tablero.

## Sesiones temporales

- No se guarda nada: el contenido vive solo mientras la sesión está abierta.
- Quien creó el tablero es el anfitrión. Con **⏹ Finalizar** aparece un aviso; al confirmar, la sesión se cierra para todos y se borra el contenido. Si el anfitrión cierra o recarga la pestaña, el navegador le pide confirmación y la sesión termina igual.
- Cada sesión dura como máximo **12 horas**. Al cumplirse, se cierra sola y se borra el contenido. El tiempo restante se ve arriba (⏳).
- Los participantes pueden salir con **🚪 Salir** sin afectar a los demás.
- **🔄 Actualizar:** si algo no aparece, pulsa este botón en lugar de recargar la página. Un participante vuelve a recibir todo el contenido del anfitrión; el anfitrión reenvía la pizarra a todos. No recargues la pestaña del anfitrión: eso finaliza la sesión.
- Si la conexión de un participante se corta un momento, al volver se reconecta y se pone al día solo.

## Herramientas

| Tecla | Herramienta |
|---|---|
| V | Seleccionar, mover y cambiar tamaño (esquina inferior derecha) |
| H o barra espaciadora | Mover el lienzo |
| P | Lápiz |
| M | Resaltador |
| L / A | Línea / Flecha (Shift = ángulos de 45°) |
| R / O | Rectángulo / Elipse (Shift = cuadrado / círculo) |
| T | Texto (doble clic en un texto para editarlo) |
| E | Borrador |

| Atajo | Acción |
|---|---|
| Ctrl+C / Ctrl+X / Ctrl+V | Copiar, cortar y pegar elementos |
| Ctrl+V con una imagen o captura | Pega la imagen en la pizarra |
| Ctrl+V con texto | Crea un cuadro de texto |
| Ctrl+D | Duplicar |
| Ctrl+A | Seleccionar todo |
| Ctrl+Z / Ctrl+Y | Deshacer / Rehacer |
| Supr | Borrar selección |
| Flechas | Mover selección |
| Rueda / Ctrl+Rueda | Desplazar / Zoom |

También puedes arrastrar imágenes desde el explorador de archivos y cambiar el color o grosor de lo seleccionado.

## Archivos y descargas

- **Subir archivos:** arrastra cualquier archivo (PDF, Word, Excel, ZIP, etc.) a la pizarra, usa el botón 📎 o pégalo con Ctrl+V. Aparece como una tarjeta y les llega a todos los conectados; la tarjeta muestra el avance ("enviando… 40%" / "recibiendo… 40%"). Máximo 10 MB por archivo; uno de 3 MB tarda unos 15 a 30 segundos según la red. Si se pierde algún trozo, se vuelven a pedir solo los que faltan.
- **Descargar un archivo o una imagen:** doble clic sobre él, o selecciónalo y pulsa 💾.
- **Descargar la pizarra:** 💾 sin nada seleccionado guarda toda la pizarra como PNG; con varios elementos seleccionados, guarda solo esos.
- Los archivos son temporales como todo lo demás: al cerrarse la sesión se borran de todas las PCs.

## Publicar en GitHub Pages

1. Sube estos archivos a la rama `main`.
2. En GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, rama `main`, carpeta `/ (root)` → **Save**.
3. Al minuto queda en `https://<usuario>.github.io/<repositorio>/`.

## Probar en local

```powershell
python -m http.server 8080
```

Abre `http://localhost:8080` en dos pestañas o en dos PCs de la misma red.

## Limitaciones

- Usa los servidores MQTT públicos y gratuitos de EMQX (y de HiveMQ como respaldo). Solo reenvían mensajes cifrados y no guardan nada, pero no tienen garantía de servicio.
- Si el anfitrión minimiza la ventana o se le corta la conexión, los demás no se salen: esperan con el aviso "El anfitrión no responde" y, cuando vuelve, la pizarra se actualiza sola. Solo si pasan 30 minutos sin noticias suyas la sesión termina.
- El código de acceso se comprueba en el navegador (como hash) y además es parte de la clave de cifrado: sin él no se puede leer ni escribir en un tablero. Como la página es pública, no es una protección fuerte: sirve para que no entre cualquiera por accidente.
- La sesión existe mientras la pestaña del anfitrión esté abierta; para que dure las 12 horas completas, esa pestaña debe seguir abierta.
