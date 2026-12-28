# Descripciones en español e inscripción automática en torneos (1.11.0)

## 1. Inscripción a torneo como paso opcional

### Variables y precedencia

| Nivel | Ajuste | Valores |
| --- | --- | --- |
| Global | `AUTO_TOURNAMENT_REGISTER` (.env) | `on` (por defecto, comportamiento anterior) / `off` |
| Global (compatibilidad) | `TOURNAMENTS_ENABLED` | `false` desactiva la inscripción automática |
| Cuenta | `limits.tournamentsEnabled` (panel Avanzado) | `null` heredar / `true` / `false` |
| Bruto | `tournamentAuto` (ficha, Avanzado) | `inherit` / `on` / `off` |

Precedencia: **bruto → cuenta → global**. Un bruto excluido nunca se procesa
(`applyBrutePolicy`) y la ventana horaria global (`TIME_WINDOW_START/END`, zona
`GAME_TIMEZONE`) se respeta antes de inscribir (`outside_time_window`).

Hora preferida con jitter: `TOURNAMENT_PREFERRED_TIME` (HH:MM, zona del juego),
`TOURNAMENT_JITTER_MAX_SECONDS` (0–7200 s, por defecto 300). La cuenta
(`tournamentPreferredTime`, `tournamentJitterMaxSeconds`) y el bruto pueden
sobrescribirlos. La inscripción solo se hace dentro de
`[hora preferida, hora preferida + jitter]`; fuera se omite con
`outside_preferred_tournament_window`.

**Cambio documentado**: antes la inscripción dependía solo de
`TOURNAMENTS_ENABLED=true`. Ahora `AUTO_TOURNAMENT_REGISTER=on` mantiene el
comportamiento y `off` lo desactiva sin tocar el resto.

### Pasos independientes del ciclo

- `RUN_FIGHTS=false` o `--tournaments-only`: solo inscripción (sin combates).
- `RUN_TOURNAMENTS=false` o `--fights-only`: solo combates (sin inscripción).
- Motivos omitidos: `fights_loop_disabled`, `tournaments_disabled`,
  `auto_tournament_register_off`, `outside_time_window`,
  `outside_preferred_tournament_window`.

### Idempotencia, DRY_RUN y modo recomendación

- Si el estado ya tiene inscripción vigente (registro `registered` con fecha
  ≥ hoy o `day.tournamentRegistered` de hoy), el worker no abre el sitio y
  devuelve `outcome: "already"` + `reason: "tournament_already_registered_state"`
  sin error.
- Si la celda muestra «ya inscrito», `outcome: "already"` +
  `reason: "tournament_already_registered_ui"`.
- `DRY_RUN=true` o `LEVEL_UP_RECOMMEND_ONLY=true`: el bot y el worker **no pulsan
  nada**; registran `outcome: "planned"` (`planned: true`) y el evento en vivo
  `tournament_registered` con `outcome: "planned"`.
- Torneo no disponible: `tournament_unavailable`, sin error y sin pulsar.

### Botones y API

| Nivel | UI | Endpoint |
| --- | --- | --- |
| Bruto (ficha) | «Inscribir» con confirmación | `POST /api/brutes/:name/tournament/register` |
| Cuenta (Avanzado) | «Inscribir a torneo» con confirmación | `POST /api/accounts/:id/tournament/register` |
| Masivo (Torneos) | «Inscribir pendientes (N)» | `POST /api/tournaments/register-bulk` |

Todos responden `409 bot_busy` si el lockfile está activo o hay un trabajo en
curso, y respetan exclusiones (`409 brute_excluded` / `account_excluded`, o
`skipped` en lote). Los eventos en vivo se emiten como `tournament_registered`.

UI: interruptor «Inscribir automáticamente en torneos» en Ajustes → Normal;
en Avanzado, configuración por cuenta y por bruto (heredar/activar/desactivar,
hora preferida, jitter) y resumen de la última inscripción.

## 2. Descripciones en español

### Fuentes investigadas y fiabilidad

| Fuente | Qué aporta | Fiabilidad |
| --- | --- | --- |
| DOM de la celda (`/:bruto/cell`) | stats, XP, rango, iconos de habilidades poseídas (`alt` camelCase), tooltip MUI `[role="tooltip"]` al hacer hover sobre el contenedor padre | Alta para nombres de habilidades e iconos; el texto del tooltip está en el idioma de la página (`<html lang>`), normalmente inglés |
| `/:bruto/destiny` | armas, habilidades, mascotas y subidas por nivel (`New weapon : Scimitar`, `+12 in HP`), **solo nombres**, sin descripción | Alta para nombres e hitos; sin descripciones |
| Inventario (`/:bruto/inventory`) | la página existe pero no lista armas con tooltip en el DOM observado | Baja / sin texto |
| Cambio de idioma del sitio a español | `localStorage.language='es'` + recarga se revirtió a `en`; no se encontró preferencia de cuenta/URL fiable | No verificable: lo leído del sitio se cachea con su `lang` y **no se muestra como español** si no lo es |
| Repositorio oficial Zenoo/labrute | `client/src/i18n/locales/<lang>/common.json` y `server/i18n/es.json` (claves = enums Prisma, sufijos `.desc`/`.effect`) | Textos con licencia **PolyForm Noncommercial 1.0.0** (código) y **CC BY-NC-SA 4.0** (assets). No se copian al repositorio |

Conclusión: la fuente fiable para el **texto en español** es el catálogo
propio versionado; el DOM/tooltip solo se usa para **capturar** nombre, icono y
texto literal en su idioma original, que se cachea en privado. Si no hay texto
verificable en español se muestra **«Descripción no disponible» con el motivo**;
nunca se traduce por suposición ni se inventan cifras.

### Catálogo versionado

- `src/data/catalog.es.ts`: `CATALOG_VERSION = 1`, esquema Zod
  (`catalogEntrySchema`: `key`, `kind` weapon/skill/pet/stat, `nameEs`,
  `descriptionEs`, `effectEs`, `aliases`, `source`) y `CATALOG_ENTRIES`
  (26 armas, 55 habilidades, 5 mascotas, 4 estadísticas).
- Redacción propia (`source: "catalogo-propio v1"`); los efectos numéricos
  solo se incluyen cuando son verificables. En armas y habilidades el sitio no
  publica cifras: se dice expresamente y no se inventan.
- El test `tests/tournament-descriptions.test.mjs` falla si falta nombre,
  descripción (< 20 caracteres), fuente, si hay claves duplicadas o si faltan
  elementos conocidos (`Scimitar`, `Knife`, `Lightning Bolt`, `Treat`, `Vida`).

### Lectura del sitio y caché privada

- `src/tooltip-parser.ts`: parser puro de tooltips (título, descripción,
  líneas de efecto, valores numéricos). El hover de `src/pages/cell.ts` espera
  a que exista el icono y pasa el ratón por el contenedor padre.
- `ProfileItem` guarda `description` (texto literal) y `effect` (línea de
  efecto literal); `state.json` los conserva.
- `src/item-descriptions.ts`: al actualizar el perfil (`StateStore.updateBruteProfile`,
  fuera de solo lectura), los textos leídos del sitio se guardan en
  `data/item-descriptions.json` (misma carpeta que `state.json`, **fuera de
  git**), junto con `lang` y `capturedAt`. El repositorio no recibe textos ni
  assets del sitio.

### Resolución y UI

`resolveItemDescription` / `describeChoiceForDisplay`:

1. Catálogo propio → `nameEs`, `descriptionEs`, `effectEs`.
2. Caché privada con `lang` español → texto verificado del sitio.
3. Si solo hay texto en otro idioma o nada → `available: false`,
   `descriptionEs: null` y `unavailableReason` («Solo hay texto del sitio en
   otro idioma…» / «Sin descripción verificada…»).

La ficha muestra nombre en español, descripción, efecto numérico cuando es
legible (catálogo o valores numéricos del tooltip) e icono capturado del DOM.
Se aplica a:
- rejillas de armas, habilidades, mascotas y subidas de estadística
  (`itemGrid`, con `nameEs`, `descriptionEs`, `effectEs`, `source`);
- historial de mejoras (`levelUps[]`, columna «Descripción» y línea de tiempo);
- opciones pendientes de subida de nivel (`levelup-worker.js` añade `info` a
  cada opción y `pendingCardHtml` la pinta).

### Tests

- `tests/tournament-descriptions.test.mjs`: precedencia, horario/jitter,
  catálogo completo, parser de tooltip con fixture anonimizada, resolución y
  «Descripción no disponible», caché privada y descripciones de mejoras.
- `tests/integration.test.mjs`: `--tournaments-only` sin combatir,
  `--fights-only` sin inscribir, `AUTO_TOURNAMENT_REGISTER=off`, exclusión,
  ventana preferida, DRY_RUN y torneo no disponible.
- `tests/e2e/panel.e2e.mjs`: interruptor Normal (persiste en `.env`), botón por
  cuenta con confirmación y ficha con Cuchillo/Cimitarra/Vida/Laser y
  `levelUps[]`.
