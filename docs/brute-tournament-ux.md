# Rango y torneos en la ficha del bruto (1.10.0)

Análisis previo de datos y decisión de presentación. Fecha de la inspección del
sitio: 2026-12-23 (solo lectura, Playwright headless; ver `scripts/inspect-tournaments.mjs`).

## 1. Qué datos existen y cuáles faltan

### Existentes antes de esta iteración

| Dato | Origen | Estado |
| --- | --- | --- |
| Rango oficial 11..0 | Celda: enlace `a[href="/:bruto/ranking/N"]` (`Ranking: 406804`) y `extractCellRaw` | Verificado por DOM |
| Puesto global | Mismo enlace (texto del enlace) | Verificado por DOM |
| Ascensiones | Atributo `data-ascensions` de la celda | Verificado por DOM, `null` = unknown |
| Historial de ascensos `rankHistory[]` | `detectRankReset` + `recordRankChange` en el bot y `portrait-worker` | Verificado cuando el DOM muestra rango y nivel |
| `state.tournaments[]` | Inscripciones del bot, resultados leídos de `/:bruto/tournaments` | Verificado si hay lectura |
| Reglas de recompensa | `docs/tournaments.md` (diario 100 oro + 1 XP, global 150 oro + 1 XP) | Documentado |

### Faltantes y por qué (leídos ahora del DOM)

| Dato | Por qué faltaba | Cómo se obtiene ahora |
| --- | --- | --- |
| Historial de torneos estructurado | El parser anterior trabajaba sobre texto libre; el sitio real sirve una tabla MUI `Date (th, DD/MM/YYYY) \| Tournament (a[href*="/tournament/"]) \| Result (td, ordinal "8192nd")`. Sin leer la tabla, la fecha con `/` y el ordinal se perdían. | `extractTournamentRowsRaw` (`src/cell-dom.ts`, selectores en `SELECTORS.cell.dom` + fallback a enlaces) y `parseTournamentRows` (`src/tournaments.ts`) con fecha normalizada a ISO, tipo por `href`/etiqueta, puesto ordinal y URL del torneo. |
| Rondas y victorias del torneo diario | El historial solo muestra el puesto. | Fórmula oficial `wins = 6 − log2(puesto)` cuando el puesto es potencia de 2 (1..64); ronda alcanzada = victorias. El global no permite deducir ronda: queda `null`/unknown. |
| Progreso hacia el siguiente rango | `winsNeeded = 12 − ranking` (+1 por ascensión en el máximo) es regla conocida, pero faltaba contar victorias verificadas. | `verifiedTournamentWins`: solo torneos diarios con `outcome=winner` y `verified=true` desde la fecha del último ascenso verificado. Si el historial no se ha leído (`tournamentsReadAt = null`) → unknown. |
| Estado del torneo de hoy | La celda solo dice si se puede inscribir; no hay fecha visible del próximo torneo. | `state.brutes[].tournamentPrompt` (`true`/`false`/`null`) leído en cada apertura de celda + `state.tournaments[]` (inscripción con `date` futura, inscripción con `date ≤ hoy` sin resultado = en curso, resultado con `date = hoy` = finalizado). |
| Rango antes/después de cada torneo | No existía. | Derivado de `rankHistory` verificado con `rankAtDate`; sin historial se muestra el rango actual; si el rango es unknown, también. |
| Línea de tiempo unificada | Había timeline de ascensos y de niveles por separado. | `buildBruteJourney`: ascensos (con aviso de reinicio a nivel 1), reinicios no verificados (unknown), subidas de nivel y torneos, ordenados. |
| Nivel por rango | No existía. | `levelAcrossRanks`: máximo nivel conocido en cada rango, solo rangos con datos. |

Lo no verificable se conserva como `null`/unknown y la UI lo indica (nunca se
inventan rondas, victorias ni recompensas).

## 2. Opciones de presentación

| Opción | Claridad | Uso diario | Móvil | Coste |
| --- | --- | --- | --- | --- |
| A. Pestaña dedicada «Torneos y rango» dentro de la ficha | Alta, pero separa rango/torneo del estado del bruto y duplica la navegación de la ficha. | Peor: el dato más consultado (¿está inscrito hoy?, ¿cuánto falta para subir?) exige cambiar de pestaña. | Pestaña extra en una cabecera ya densa. | Medio |
| B. Bloque en cabecera + panel lateral | Cabecera clara; el panel lateral compite con retrato, stats y rejillas, y en móvil se apila al final (queda lejos). | Bueno en escritorio, malo en móvil. | Malo: mucho scroll y duplicación. | Medio-alto |
| C. Cabecera con insignia + chip de hoy y sección «Torneos y rango» en la ficha con línea de tiempo unificada | **Elegida**: lo urgente siempre visible; el detalle queda en una sección ordenada debajo de la cabecera, sin pestañas nuevas. | **Mejor**: estado de hoy e inscripción a un clic sin salir de la ficha; escalera, resumen, historial y evolución en un solo sitio. | **Mejor**: una columna, escalera en rejilla de 3 columnas, gráficos apilados, sección plegada por modo Normal/Avanzado. | Bajo |

### Decisión

**Opción C**. En la cabecera del bruto, siempre visible:

- **Insignia de rango** (`[data-rank-hero]`): icono y color por categoría (Bronce/Plata/Oro/Leyenda, nombre visual propio; no son nombres oficiales), `Rango N/12`, barra de progreso y requisito en una frase («Gana 2 torneos para ascender.», «Gana un torneo para ascender.», y en el máximo «Gana 12 torneos diarios para la siguiente ascensión.»).
- **Chip del torneo de hoy** (`[data-tournament-today]`): no inscrito, inscrito (hora), en curso, finalizado (campeón / ronda / puesto), no disponible, sin leer. Botón «Inscribir» solo si la celda mostró el aviso, el bruto no está excluido y no hay inscripción futura; siempre con confirmación.

En la ficha, tarjeta «Torneos y rango» (`#detail-tournaments-range`):

1. **Escalera de rangos** de 12 pasos: actual resaltado (`aria-current="step"`), superados marcados, futuros atenuados; nota de qué se conserva (primer bonus, recompensas de ascensión) y qué se reinicia (nivel, XP, victorias acumuladas).
2. **Resumen**: torneos jugados, títulos y tasa de éxito, mejor ronda/puesto, racha, recompensas verificadas y victorias diarias que cuentan para el rango.
3. **Rendimiento por torneo** y **nivel a lo largo de los rangos** (SVG ligero, sin librerías).
4. **Victorias y derrotas por ronda** (solo diario).
5. **Historial** en tabla con orden, filtros (resultado, desde, hasta), paginación y enlace «Ver en el sitio»: fecha, tipo, ronda alcanzada, resultado, recompensa, rango antes → después.
6. **Línea de tiempo del bruto** unificada (ascensos, reinicios, subidas de nivel, torneos).
7. **Estados vacíos** con acción «Sincronizar torneos», distinguiendo «Sin leer todavía» de «El sitio no mostró torneos jugados».

En modo **Normal** se ocultan escalera, gráficos, tabla por ronda y línea de
tiempo (`.advanced-only`); quedan insignia, chip de hoy, aviso de reinicio,
resumen e historial. En **Avanzado** se ve todo.

### Vista global «Torneos»

Tabla «Torneo de hoy» por bruto con rango, estado de hoy, última ronda y botón
«Inscribir» por fila; botón «Inscribir pendientes (N)» con confirmación que
respeta `settings.excluded`, inscripciones futuras y el máximo de 25. La tabla
histórica y la tasa de éxito por bruto se mantienen.

## 3. Datos, DOM y sincronización

- Selectores en `src/selectors.ts` (`SELECTORS.cell.dom.tournaments*`) y
  `extractTournamentRowsRaw` en `src/cell-dom.ts` con respaldo por enlaces.
- Parser puro en `src/tournaments.ts` (`parseTournamentDate`,
  `parseOrdinalPlace`, `dailyWinsFromPlace`, `parseTournamentRow(s)`), probado con
  la fixture anonimizada `tests/fixtures/tournaments-history-anonymized.html`.
- Backfill acotado (`BACKFILL_MAX_ENTRIES`, `slice(0, 40)` en la extracción) y
  dedupe por fecha + tipo; el ritmo lo marcan `MIN_DELAY_MS`/`MAX_DELAY_MS`.
- Worker `src/web/tournament-worker.ts`: `sync` (celda + historial) y `register`
  (solo pulsa el aviso si existe). `POST /api/brutes/:name/tournaments/sync`,
  `POST /api/brutes/:name/tournament/register` (409 si excluido o bot ocupado),
  `POST /api/tournaments/register-bulk`.
- Eventos en vivo: `tournament_registered`, `tournament_result`, `rank_changed`;
  el panel los reenvía al bus (`ingestLiveEvent`) y `views.brutes.onLive`
  recarga la ficha abierta.

## 4. Calidad visual y accesibilidad

- Tokens del sistema (`--surface*`, `--text*`, `--border`, `--sp-*`, `--accent`,
  `--success/--warning/--info/--danger`) y tokens propios de categoría de rango
  con variante clara (`[data-theme='light']`) para contraste AA.
- Foco visible heredado de `.btn`/`select`; `role="meter"` con `aria-valuemin/max/now`
  (y `aria-valuetext="Desconocido"` si no hay historial); chips con `role="status"`.
- Una sola hoja adicional `web/styles-rank-tourney.css` (sin estilos en línea,
  compatible con CSP `style-src 'self'`).
- `prefers-reduced-motion` desactiva transiciones; móvil primero: escalera
  12 → 6 → 3 columnas, gráficos en una columna por debajo de 820 px.

## 5. Límites conocidos

- La ronda alcanzada en torneos globales no es deducible del historial (solo el
  puesto): queda `null`/unknown.
- El «estado de hoy» depende de la última lectura de la celda (`tournamentPrompt`)
  y de las inscripciones/resultados registrados; si la celda no se ha leído, se
  muestra «Sin leer todavía».
- La hora de inscripción mostrada es la hora UTC del registro (`registeredAt`).
