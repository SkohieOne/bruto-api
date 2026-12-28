# Render oficial de la pelea y grabación para el visor

Fecha de la observación: 2026-12-22 (VM Ubuntu, Chromium headless de Playwright, sin
sesión iniciada). URL observada:
`https://mybrute.eternaltwin.org/sdaadsdasf123/fight/6bf246bf-10e0-4a9d-a0e9-24914837c029`
(combate ya terminado; solo se abrió la página, no se lanzó ningún combate).

## 1. Cómo renderiza el sitio oficial

| Aspecto | Observado | Confianza |
| --- | --- | --- |
| Motor | Un único `<canvas>` de **500×300** píxeles (CSS y atributos), contexto **WebGL2**. El bundle carga `/assets/vendor-pixi-*.js` (PixiJS) junto a React y MUI; el render lo hace PixiJS sobre ese canvas. | Verificado en el DOM |
| Contenedor | Un `DIV.MuiBox-root` padre directo del canvas. La clase hash (`css-hyyrkb`) cambia entre builds: no es un selector estable. El canvas se localiza como `canvas` (solo hay uno en la página). | Verificado; clase no estable |
| Arranque | **No hay botón de inicio**: la animación empieza sola. Secuencia medida: documento HTML ~1,1 s; `<canvas>` añadido al DOM ~2,2 s con `visibility: hidden`; canvas visible y pintando ~5,8 s (tras la autenticación de EternalTwin y la carga de assets). | Verificado (sondeos de 150 ms) |
| Controles | Botones con `aria-label`: **Pause** (pasa a **Replay** al terminar), **x1** (velocidad), **Enable sound**, **Disable background music**, **Toggle logs**. No se observó botón de «saltar». | Verificado (DOM) |
| Final | `Pause` cambia a `Replay` (~20,0 s en el sondeo). El canvas siguió cambiando hasta ~29,5 s (animación de cierre/celebración) y luego quedó estable. Hash del canvas sin cambios durante >2,5 s tras ese punto. | Verificado |
| Audio | El juego pide sonido al pulsar «Enable sound»; la grabación del canvas no captura audio (`hasAudio: false`). | Verificado |
| Encabezados del documento | `HTTP 200`; **sin `X-Frame-Options`** y **sin `Content-Security-Policy`** en la respuesta principal. | Verificado con `resp.headers()` |
| Incrustación en iframe | Los encabezados del documento no la bloquean. No se implementó iframe en el panel (no es necesario y añade dependencia de red/terceros) ni se comprobó el comportamiento dentro de un iframe real; otras rutas (API, assets) no se revisaron. | Parcial / no usado |

Observaciones adicionales:

- El cliente pide la repetición a `GET /api/fight/:id` (otro origen, `brute.eternaltwin.org`);
  los pasos reales van como JSON en string dentro de `steps` y referencian a los
  luchadores por `index` numérico (ver `docs/fight-format.md`).
- `seed` no aparece en la respuesta real (se guarda como `null`/unknown).
- No se verificó el render en móvil real, ni el orden exacto de fotogramas, ni el
  comportamiento con otras peleas (solo se abrió una pelea pública ya jugada).

## 2. Licencia del repositorio oficial (Zenoo/labrute)

Fuente: README y LICENSE de `https://github.com/Zenoo/labrute` (consultado 2026-12-22).

- **Código** (TypeScript, JavaScript, configuración): **PolyForm Noncommercial 1.0.0**.
- **Assets** (imágenes, sprites, texturas, sonidos y otros medios): **CC BY-NC-SA 4.0**.
- Ambas licencias **prohíben el uso comercial**. El README prohíbe además cualquier uso
  relacionado con Web3/cripto/blockchain.

### Conclusión de reutilización

- **No se reutiliza** el renderer oficial en local: ni código de `labrute` ni assets
  (sprites, sonidos, texturas). El repositorio de este bot no distribuye ningún asset del
  juego. Es coherente con la licencia (uso personal no comercial) y evita arrastrar
  código o medios con licencia NC-SA a un proyecto propio.
- **Sí se graba** la reproducción pública de la propia pelea ya jugada del usuario,
  abriéndola con Playwright en un contexto aislado y capturando el canvas con
  `canvas.captureStream()` + `MediaRecorder` (WebM VP8). El vídeo se guarda solo en
  `data/fights/<id>/` del equipo del usuario, con retención configurable, y no se sube a
  ningún sitio ni se versiona en git.
- El visor del panel no incrusta el sitio oficial en iframe: solo enlaza a la página
  oficial con `target="_blank" rel="noopener noreferrer"` y reproduce la grabación local.
- Si en el futuro se quisiera reutilizar código de `labrute`, solo sería admisible con
  licencia compatible y sin redistribuir assets protegidos; hoy no se hace.

## 3. Método de grabación implementado (`src/web/replay-worker.ts`)

1. Proceso hijo aparte (`dist/web/replay-worker.js`), Chromium headless en un contexto
   anónimo y aislado (sin perfil persistente ni credenciales en disco). Adquiere el mismo
   lockfile que el bot (`LOCK_FILE`): una sola grabación o ejecución a la vez.
2. Abre `/:bruto/fight/:id` (pelea ya terminada o recién jugada; nunca pulsa Arena ni
   envía `PATCH /api/fight`).
3. Espera a que el `<canvas>` sea visible; si existe el botón `aria-label="Pause"`, la
   reproducción ya está en marcha.
4. Crea un lienzo intermedio 2D del tamaño configurado (`REPLAY_WIDTH`×`REPLAY_HEIGHT`,
   por defecto 1000×600) que copia el canvas oficial en cada `requestAnimationFrame`, y
   graba su `captureStream(REPLAY_FPS)` con `MediaRecorder` (`video/webm;codecs=vp8`,
   `videoBitsPerSecond = REPLAY_BITRATE_KBPS × 1000`). Los trozos llegan a Node por
   `page.exposeFunction` en base64 (sin bloques gigantes en un solo mensaje).
5. Captura una miniatura JPEG del canvas al inicio y sondea el DOM cada 250 ms:
   - final por DOM: existe un botón con `aria-label` que contiene «Replay»;
   - después espera a que el canvas quede estable (`REPLAY_SETTLE_MS`, por defecto 1500 ms)
     porque la animación de cierre continúa unos segundos tras aparecer «Replay»;
   - topes: `REPLAY_TIMEOUT_MS` para carga/espera del canvas y `REPLAY_MAX_DURATION_MS`
     para la grabación. Si se alcanza el tope, se cierra y se guarda lo grabado.
6. Guarda de forma atómica en `data/fights/<id>/`: `replay.webm`, `poster.jpg` y
   `meta.json` (validado con Zod en `src/replay-store.ts`, incluida la cabecera EBML del
   WebM). La cola (`src/replay-queue.ts`) pasa por `pending → recording → ready | failed`
   con un reintento automático controlado (`REPLAY_MAX_RETRIES`, `REPLAY_RETRY_DELAY_MS`).

### Límites y rendimiento

- Una grabación simultánea (cola con un solo worker) y lockfile compartido con el bot.
- Chromium con `--disable-dev-shm-usage`, `--disable-extensions`,
  `--disable-background-networking`, `--mute-audio` y `--js-flags=--max-old-space-size=256`;
  el proceso del worker termina al acabar y el navegador se cierra siempre (`finally`).
- Bitrate por defecto 2000 kbps y resolución 1000×600 (2× el canvas oficial de 500×300);
  con 30 s de pelea el WebM ocupa del orden de 4–8 MB, dentro de `FIGHT_REPLAY_MAX_MB`.
- El streaming del panel (`GET /api/fights/:id/video`) sirve el archivo por `Range` con
  `createReadStream` (sin cargarlo entero en memoria).

## 4. Qué queda sin verificar (unknown)

- Comportamiento del render oficial en móvil real y en otros navegadores.
- Clases/estructura CSS estables del sitio (solo se usan `canvas` y `aria-label`).
- Posibles cambios futuros del sitio en los `aria-label` de Pause/Replay; si cambian, el
  worker agotará `REPLAY_MAX_DURATION_MS` y guardará la grabación completa por tope.
- Política de encabezados de otras rutas del sitio (solo se comprobó el documento de la
  pelea) y si el iframe funcionaría con cookies de terceros.
- Versión exacta de PixiJS y si el juego usa WebGL2 en todos los equipos.
