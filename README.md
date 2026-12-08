# 🖍️ Pizarra colaborativa

Pizarra en tiempo real para varias PCs. No necesita servidor propio: es una página estática (GitHub Pages) y las computadoras se conectan entre sí por WebRTC usando [PeerJS](https://peerjs.com/).

## Cómo se usa

1. Una persona abre la página y pulsa **Crear pizarra nueva**. Recibe un **código de 6 caracteres**.
2. Comparte el **enlace** (botón 🔗 *Copiar enlace*) o solo el **código**.
3. Los demás abren el enlace, o abren la página y escriben el código en **Unirse**.
4. Todo lo que cualquiera dibuja, escribe, pega o mueve aparece en las demás PCs.

Si quien creó la pizarra cierra la pestaña, otro participante toma su lugar automáticamente con el mismo código y nadie pierde el contenido. Cada navegador guarda una copia local de la pizarra, así que si vuelves a abrir el enlace más tarde y no hay nadie conectado, se recupera lo que tenías.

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
- Si todos cierran la pizarra, el contenido solo queda en el almacenamiento local de cada navegador.
