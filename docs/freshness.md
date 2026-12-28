# Estrategia de frescura de datos

Objetivo: el panel muestra datos frescos sin botones de refresco en modo Normal. El refresco manual («Sincronizar…», «Actualizar datos») queda solo en Avanzado como emergencia.

## 1. Panel ↔ servidor: SSE con invalidación

- Todo el estado del panel viaja por dos flujos SSE: `/api/events` (overview, jobs, logs, login) y `/api/stream` (actividad en vivo). Ambos usan el mismo cliente `web/js/sse.js` (`createSseClient`).
- **Backoff con jitter**: 1 s → 30 s con tope, más `retry:` del servidor; el estado se muestra en la barra («Reconectando en X s…»).
- **Reanudación**: el servidor asigna un `id:` monótono a cada evento y guarda los últimos 200 en un buffer. Si el cliente reconecta con `Last-Event-ID` (cabecera o `?lastEventId=`), solo recibe los eventos perdidos; si el buffer no cubre el hueco, recibe el snapshot completo.
- **Invalidación por eventos**: cada acción del servidor (sincronización, inscripción, subida de nivel, ejecución) llama a `broadcast('overview', buildOverview())`; el cliente repinta las vistas activas (`onOverview`) sin recargar la página ni pisar campos en edición.
- **Indicadores**: «En vivo» refleja el estado real de la conexión; «Actualizado hace X s» en la barra superior se recalcula cada segundo.

## 2. Servidor ↔ juego: solo Playwright

El bot y los workers interactúan con My Brute exclusivamente con Playwright (DOM y `/destiny` desde la página). No hay `fetch` propio hacia el juego ni escucha de red.

### TTL por tipo de dato

| Dato | TTL por defecto | Variable | Cuándo se refresca |
|---|---|---|---|
| Stats, armas, habilidades, rango (perfil) | 600 s (10 min) | `SYNC_TTL_SECONDS` | Al superar el TTL; en cada ejecución del bot (paso `syncData`, si el perfil está obsoleto); tras cada acción relevante que ya abre la celda (combate, subida de nivel, torneo); al abrir una ficha obsoleta (perezoso) |
| Torneos (historial y aviso del día) | 21600 s (6 h) | `TOURNAMENT_SYNC_TTL_SECONDS` | Al superar el TTL; antes/después de la hora del torneo dentro del bucle del bot |
| Sesión de la cuenta | — | — | Keepalive existente del worker de login; el bot comprueba la sesión al arrancar |

La frescura se calcula en `src/freshness.ts` (módulo puro): `freshnessState` (fresco / obsoleto / desconocido / sincronizando), `isDataStale`, `tournamentDataIsStale` y `backoffMs`.

### Refresco automático (servidor)

- Bucle `startFreshnessPoller` cada 5 s (timer `unref`, no impide cerrar el proceso).
- Elige **un solo bruto obsoleto por tick**: primero perfil (`refresh`), si está fresco y los torneos están obsoletos, historial (`sync`).
- **Una sola sincronización simultánea**: `freshnessRuntime.inFlight` + `guideBusy()` (lockfile compartido con el bot y el panel) impiden solapamientos. El worker usa el lockfile `acquireRunLock`, así que bot, worker y panel nunca escriben a la vez.
- **Límite de ritmo y jitter**: `SYNC_MIN_INTERVAL_SECONDS` (15 s por defecto; 1 s en tests) entre lanzamientos, con jitter de hasta 1,5 s por tick; solo se refresca lo obsoleto.
- **Backoff ante errores**: 30 s, 60 s, … hasta 30 min por bruto; se resetea al primer éxito.
- **Ventana horaria**: el refresco de perfil es de solo lectura y no depende de la ventana de combates; el bot respeta su ventana habitual. Para no refrescar de más, el perfil solo se pide cuando el TTL vence.
- **Refresco perezoso al abrir ficha**: `GET /api/brutes/:name` responde al instante con lo guardado y, si el dato supera su TTL, lanza el refresco en segundo plano. El resultado llega por SSE (`overview` + recarga del detalle).
- **Refresco post-acción**: al terminar combates, subidas de nivel o torneos el bot y los workers ya actualizan perfil/rango en `state.json` y emiten overview; el TTL se reinicia con esa lectura.
- **Modo worker**: `tournament-worker.js refresh` abre la celda con Playwright, lee el perfil real (DOM + tooltips + `/destiny`), guarda con escritura atómica y emite `{ok, brute, refreshedAt, level, items}`.

### Riesgo de ban (evaluación honesta)

- El refresco automático reutiliza la sesión real del navegador y hace una carga de página de celda cada vez que el perfil supera 10 min de antigüedad, como máximo una cada 15 s y un bruto por tick, con jitter. Es un volumen bajo comparado con una ejecución normal de combates, pero **es tráfico autenticado adicional** y podría parecer actividad humana si se abre el panel muchas horas.
- Mitigaciones: TTL conservador, un bruto por tick, límite de ritmo, backoff, sin peticiones directas a la API del juego y sin paralelismo. Si el sitio empieza a mostrar captchas o límites, el worker falla y el backoff reduce la frecuencia; se puede desactivar con el interruptor «Sincronización de datos» o subir `SYNC_TTL_SECONDS`.
- En DRY_RUN el bot no persiste datos del sitio; el refresco del panel sí lee la celda real (solo lectura) porque es su función.

## 3. Persistencia consistente

- `state.json` se escribe con archivo temporal + `rename` atómico (`src/storage.ts`).
- `schemaVersion: 1` validado con Zod; los campos nuevos (`build.updatedAt`, `tournamentsReadAt`) son opcionales y compatibles.
- Lockfile compartido (`LOCK_FILE`) para bot y workers; el refresco automático comprueba además `guideBusy()` antes de lanzar un worker.
- Sin carreras: el panel solo lee `state.json`; las escrituras las hacen el bot o un worker con lock. `.env` se actualiza con el mismo patrón atómico del servidor.

## 4. UI

- **Auto-sincronización**: Automatización (Normal) muestra los interruptores y el flujo; no hay botones de refresco en Normal (barra superior, ficha, torneos y cuentas).
- **Antigüedad**: la ficha muestra «Leído hace X · al día / obsoleto» o «Sincronizando…»; el ticker global actualiza todos los `[data-fresh-ts]` cada segundo. La barra superior muestra «Actualizado hace X s».
- **Emergencia (Avanzado)**: «Sincronizar bruto», «Sincronizar torneos», «Actualizar datos» y el botón de torneo por cuenta quedan visibles solo en Avanzado.

## 5. Tests

- `tests/automation-freshness.test.mjs`: TTL por tipo, estados, backoff con tope, fuente única de pasos y mapeo env → `AppConfig`.
- `tests/integration.test.mjs`: combinaciones de interruptores en DRY_RUN contra el sitio simulado (solo torneo, solo combates, todo, nada).
- `tests/e2e/panel.e2e.mjs`: interruptor de torneo en Automatización Normal (persistencia en `.env`), interruptores inmediatos, ausencia de botones de refresco en Normal y cambio del sitio simulado visible en la ficha sin pulsar nada (panel con `AUTO_SYNC=true` y TTL de 30 s; el mínimo válido de `SYNC_TTL_SECONDS` es 30).
- `tests/sse.test.mjs`: cliente SSE con backoff y `Last-Event-ID` (existente).

## 6. Verificación real (solo lectura, `sdaadsdasf123`)

- `scripts/verify-freshness-real.mjs` contra `labruta-web` en `:3000`: `ok: true`. Interruptores activos por defecto y guardado por `POST /api/config` verificado (TTL temporal 30 s y restauración a 600 s).
- Al abrir la ficha sin pulsar ningún botón, `freshness.syncing` incluyó `sdaadsdasf123` y `build.updatedAt` pasó de `2026-12-23T14:23:25.996Z` a `2026-12-23T14:28:38.987Z`; elementos leídos: Treat, Agility, Sai, Lightning Bolt, Speed, Knife.
- No se ejecutaron combates, inscripciones reales, mejoras ni gastos; el bot real no se lanzó en esta verificación.
