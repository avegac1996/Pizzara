# 🖍️ Pizarra colaborativa

Pizarra en tiempo real para varias PCs. No necesita servidor propio: es una página estática (GitHub Pages) y las computadoras se conectan entre sí por WebRTC usando [PeerJS](https://peerjs.com/).

## Cómo se usa

1. Al abrir la página aparece solo un cuadro para el **código de acceso** (lo entrega el desarrollador).
2. Con el código correcto se elige **Nuevo tablero** o **Unirse**.
3. **Nuevo tablero** genera un código al azar de 6 caracteres. Compártelo, o comparte el enlace con el botón 🔗.
4. En la otra PC se abre el enlace (o la página), se escribe el código de acceso y luego **Unirse** con el código del tablero.

## Sesiones temporales

- No se guarda nada: el contenido vive solo mientras la sesión está abierta.
- Quien creó el tablero es el anfitrión. Con **⏹ Finalizar** aparece un aviso; al confirmar, la sesión se cierra para todos y se borra el contenido. Si el anfitrión cierra o recarga la pestaña, el navegador le pide confirmación y la sesión termina igual.
- Cada sesión dura como máximo **1 semana**. Al cumplirse, se cierra sola y se borra el contenido. El tiempo restante se ve arriba (⏳).
- Los participantes pueden salir con **🚪 Salir** sin afectar a los demás.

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

También puedes arrastrar imágenes desde el explorador de archivos, cambiar el color o grosor de lo seleccionado y descargar la pizarra como PNG (💾).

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

- La conexión usa el servidor público gratuito de PeerJS para "presentar" a las PCs; después los datos van directo entre ellas. Algunas redes corporativas muy cerradas pueden bloquear WebRTC.
- El código de acceso se comprueba en el navegador (como hash) y el anfitrión rechaza a quien no lo envíe. Como la página es pública, no es una protección fuerte: sirve para que no entre cualquiera por accidente.
- La sesión existe mientras la pestaña del anfitrión esté abierta; para que dure la semana completa, esa pestaña debe seguir abierta.
