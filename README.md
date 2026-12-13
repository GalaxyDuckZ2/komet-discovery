# Komet Discovery

Navegador minimalista para Windows con diseño **liquid glass** inspirado en Safari y bloqueo de anuncios **al estilo Brave**.

Se construye sobre tres mandamientos:

1. **Estética.** Barra compacta de vidrio translúcido, pestañas redondeadas que se ocultan cuando solo hay una, página de nueva pestaña con fondos y favoritos, y tema claro/oscuro.
2. **Rendimiento.** Motor Chromium actual (el mismo de Chrome, Edge y Brave), suspensión automática de pestañas inactivas, pestañas restauradas que no cargan hasta que las abres, y un bloqueador compilado que arranca desde caché en milisegundos.
3. **Adblock.** Komet Shields usa las mismas listas que Brave Shields y funciona igual: bloqueo de red, filtros cosméticos y scriptlets. En YouTube agrega una segunda capa que salta solo cualquier anuncio que logre colarse.

---

## Cómo obtener el .exe (sin instalar nada en tu PC)

1. Crea un repositorio en GitHub llamado `komet-discovery`.
2. Sube **todo el contenido** de esta carpeta, incluida la carpeta oculta `.github`.
   - Desde la web: *Add file → Upload files* y arrastra todo.
   - Ojo: si arrastras desde el Explorador de Windows, revisa que la carpeta `.github/workflows` se haya subido. Si no, créala a mano con *Add file → Create new file* y escribe como nombre `.github/workflows/build.yml`, luego pega el contenido.
3. Ve a la pestaña **Actions**. La compilación empieza sola (tarda unos 5 a 8 minutos).
4. Cuando termine, entra a **Releases** (columna derecha del repo) y descarga:
   - `Komet-Discovery-Setup-1.3.1.exe`: instalador.
   - `Komet-Discovery-Portable-1.3.1.exe`: se abre sin instalar.

> Windows SmartScreen mostrará un aviso porque el programa no está firmado digitalmente.
> Haz clic en **Más información → Ejecutar de todas formas**.

Cada vez que subas cambios a `main`, GitHub genera un `.exe` nuevo **y lo prueba automáticamente**.

## Pruebas automáticas

Después de compilar, GitHub Actions abre el `.exe` en un Windows real y lo usa como una persona: escribe en la barra de dirección, abre pestañas, menús, favoritos, la vista de pestañas, la barra lateral, una ventana privada y una descarga. También comprueba que Komet Shields bloquee de verdad una petición de anuncios, que YouTube cargue con la capa anti-anuncios y mide el arranque y la memoria.

Dónde ver los resultados:

1. Pestaña **Actions** → abre la compilación → el **resumen** muestra una tabla con ✅/❌ por prueba y las métricas.
2. Abajo, en **Artifacts**, descarga **Komet-Discovery-Pruebas**: trae las capturas de pantalla de cada paso, el reporte y los registros del navegador.
3. La descripción de cada Release dice si las pruebas pasaron.

Si una prueba falla, la compilación se publica igual (para que puedas probarla), pero queda marcada.

Para correrlas en tu PC: `npm install` y luego `npm run test:e2e`.

## Ejecutarlo en modo desarrollo (opcional)

Requiere [Node.js](https://nodejs.org) 20 o más reciente.

```bash
npm install
npm start
```

---

## Komet Shields: cómo bloquea

| Capa | Qué hace |
|---|---|
| Bloqueo de red | Antes de que salga cada petición, la compara contra las listas y cancela anuncios, rastreadores y malware. |
| Filtros cosméticos | Oculta los espacios donde iban anuncios para que no queden huecos. |
| Scriptlets | Inyecta pequeños scripts que, por ejemplo, borran los anuncios del JSON del reproductor de YouTube antes de que se muestren. |
| Capa extra de YouTube | Si un anuncio logra colarse, se silencia, se adelanta al final y se pulsa "Omitir" automáticamente. |

**Listas usadas** (las mismas que trae Brave): EasyList, EasyPrivacy, uBlock Origin (filtros, arreglos rápidos, privacidad, malware, desbloqueo y abuso de recursos), la lista de Peter Lowe y EasyList Spanish. El modo **Agresivo** agrega las listas de molestias y avisos de cookies de uBlock Origin y la lista social de Fanboy.

Las listas se descargan al primer arranque, se compilan y se guardan en caché. Se actualizan solas cada 24 h o desde *Configuración → Komet Shields → Actualizar ahora*. Si alguna lista no responde, Komet usa el motor precompilado de Ghostery como respaldo.

Motor: [`@ghostery/adblocker`](https://github.com/ghostery/adblocker), compatible con la sintaxis de uBlock Origin.

## Diseño liquid glass

- Vidrio en capas: borde especular, brillo interno y reflejos que siguen al puntero.
- **Refracción real** tipo lente en la nueva pestaña (mapa de desplazamiento generado según la forma de cada elemento).
- Animaciones con física de resorte: un cristal se desliza hasta la pestaña activa, las pestañas entran y salen, y los botones responden al tocarlos.
- Menús, submenús y diálogos de vidrio propios, en lugar de los nativos de Windows.
- Avisos que nacen de la barra de dirección ("Agregado a favoritos", "Pop-up bloqueado"…).
- La barra se tiñe con el color de cada sitio, como Safari.
- Tres niveles de efectos (Máximo, Equilibrado, Mínimo). Solo se animan transform y opacity, y nada se anima en reposo.

## Estilo Safari

- Botones de ventana con puntos de colores (cerrar, minimizar, maximizar; Alt+clic en el verde = pantalla completa). Se vuelven grises cuando la ventana no está activa. Se puede volver a los botones de Windows en Configuración.
- Pestañas de igual ancho con el título centrado, la × a la izquierda y separadores finos.
- **Mostrar todas las pestañas** (Ctrl+Shift+\\): cuadrícula con miniaturas reales de cada pestaña.
- **Barra lateral** (Ctrl+Shift+L) con favoritos e historial.

## Funciones del navegador

- Pestañas con reordenar arrastrando, silenciar, duplicar, mover a ventana nueva y reabrir cerradas.
- Varias ventanas y **ventanas privadas** (no guardan historial, cookies ni sesión al cerrarse).
- **Barra de favoritos** con carpetas, estrella en la barra de dirección y administrador de favoritos.
- **Importar favoritos** de Chrome, Edge o Brave.
- **Historial** con búsqueda, agrupado por día, y borrado por periodo.
- **Descargas** con progreso en la barra, pausar, reanudar, cancelar y reintentar.
- **Sugerencias** en la barra de dirección a partir del historial y los favoritos.
- **Bloqueador de pop-ups** de anuncios.
- Buscar en la página, zoom por sitio, imprimir, guardar página e imagen en imagen para videos.
- **Calidad máxima de video** automática (hasta 4K cuando el sitio la ofrece).
- Permisos por sitio (cámara, micrófono, ubicación, notificaciones) con confirmación.
- Restaurar la sesión al abrir, incluidas todas las ventanas.

## Atajos de teclado

| Atajo | Acción |
|---|---|
| Ctrl+T / Ctrl+W | Nueva pestaña / cerrar pestaña |
| Ctrl+N / Ctrl+Shift+N | Nueva ventana / nueva ventana privada |
| Ctrl+D | Agregar o quitar de favoritos |
| Ctrl+Shift+\\ | Mostrar todas las pestañas |
| Ctrl+Shift+L | Barra lateral |
| Ctrl+Shift+B | Mostrar u ocultar la barra de favoritos |
| Ctrl+Shift+O | Administrar favoritos |
| Ctrl+H / Ctrl+J | Historial / descargas |
| Ctrl+S | Guardar página |
| Ctrl+Shift+T | Reabrir pestaña cerrada |
| Ctrl+L o F6 | Ir a la barra de dirección |
| Ctrl+Tab / Ctrl+Shift+Tab | Siguiente / anterior pestaña |
| Ctrl+1…8, Ctrl+9 | Ir a la pestaña N / a la última |
| Ctrl+R o F5 / Ctrl+Shift+R | Recargar / recargar sin caché |
| Alt+← / Alt+→ | Atrás / adelante |
| Ctrl+F | Buscar en la página |
| Ctrl + / Ctrl − / Ctrl 0 | Zoom |
| Ctrl+, | Configuración |
| F11 / F12 | Pantalla completa / herramientas de desarrollador |

## Personalización

Desde el menú **⋯ → Configuración** o el botón *Personalizar* de la nueva pestaña:

- Tema: sistema, claro u oscuro.
- Efecto de vidrio: acrílico, mica o sólido (el vidrio real requiere Windows 11 22H2 o más reciente).
- Color de acento.
- Fondo de la nueva pestaña: Aurora, Océano, Atardecer, Grafito, Vidrio o tu propia imagen.
- Favoritos, reloj y contador de bloqueos.
- Nivel de Shields y salto de anuncios de YouTube.
- Motor de búsqueda: Google, DuckDuckGo, Brave Search, Bing o Startpage.
- Suspensión de pestañas, restaurar sesión y aceleración por hardware.

## Limitaciones conocidas

- **Netflix, Disney+, Prime Video y Spotify web** usan DRM Widevine, que Electron no incluye. No reproducirán video protegido. Se podría agregar en el futuro con la versión de Electron de castLabs.
- **Inicio de sesión de Google:** Komet se identifica como Chrome, pero Google a veces detecta navegadores integrados y bloquea el inicio de sesión.
- **Compartir pantalla** (Meet, Discord web) todavía no está implementado.
- YouTube cambia su sistema de anuncios seguido. Si aparece alguno, actualiza las listas desde Configuración. Las correcciones suelen llegar en horas.

## Estructura

```
main.js               Arranque, sesiones, descargas, permisos e IPC
src/window.js         Cada ventana: pestañas, barra, menús, atajos, sugerencias
src/store.js          Historial, favoritos, descargas e importación
src/adblock.js        Komet Shields (listas, caché, actualización, pop-ups)
src/settings.js       Ajustes guardados
src/preload-ui.js     Puente seguro para la barra
src/preload-tab.js    API de páginas internas y capa extra de YouTube
src/ui/               Barra de herramientas liquid glass
src/pages/            Páginas internas komet://: nueva pestaña, configuración, historial,
                      favoritos, descargas y error
build/icon.png        Icono de la app
tests/e2e.js          Pruebas automáticas (Playwright + Electron)
.github/workflows/    Compilación automática del .exe
```

Licencia MIT.
