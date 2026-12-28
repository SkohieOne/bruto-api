# Matriz de cobertura funcional de My Brute

Fecha de análisis: 2026-12-23. Alcance: inventario, estado real contrastado, deuda y fases.
Este documento es un plan: no se ha modificado código ni ejecutado acciones de juego.

## 1. Fuentes y versiones

| Elemento | Valor | Cómo se obtuvo |
| --- | --- | --- |
| Referencia oficial de funciones | `Zenoo/labrute`, rama `main`, commit `2c2c0a0588043247b879e72ddc05c3da2388771c` (release `2.104.9`), fecha `2026-12-22T13:33:04Z` | API de commits de GitHub y lectura en bruto de `client/src/routes.tsx`, `server/src/routes.ts` y controladores citados |
| Repo local `mybrute-bot` | rama `main`, commit `c614aed5976063b1b8b7f2e970d14c39e6eede4e`, `2026-12-22T13:49:48+01:00` | `git log -1`, `git branch` |
| Árbol de trabajo local | 40 archivos modificados (`M`) y 89 sin seguimiento (`??`) | `git status --short` |
| URL por defecto del bot | `https://mybrute.eternaltwin.org` | `src/config.ts:239`, `.env.example:9` |
| Versión del sitio real | **unknown** | No hay marcador de versión verificado en el DOM. No se asume que el sitio real corresponda exactamente a `2.104.9` |
| Evidencia real disponible | Solo lectura: `data/state.json`, `data/audit.jsonl`, `data/accounts.json` (3 brutos reales: `sdaadsdasf123`, `BrutoSonda1`, `Brute-2`), panel `labruta-web` activo y `/api/health` = 200 | Consulta SSH de solo lectura el 2026-12-23; `docs/option-review.md` §8; capturas `docs/screenshots/after-*.png` |

Licencia de `Zenoo/labrute`: PolyForm Noncommercial 1.0.0 (código) y CC BY-NC-SA 4.0 (assets). No se copia código ni assets; solo se citan rutas y funciones.

Estados usados: **verificado en real** (observado en el sitio real o en la auditoría/estado real), **parcial** (parte real y parte solo mock o sin cubrir), **solo en mock** (probado contra el sitio simulado, sin evidencia real), **falta**, **no automatizable** (con motivo).

`Implementado` es independiente del estado real: `S` = completo en bot/panel, `P` = parcial, `N` = no existe.

## 2. Resumen de cobertura

| Métrica | Valor |
| --- | --- |
| IDs funcionales | 43 |
| Implementado completo (`S`) | 10 / 43 = **23,3 %** |
| Implementado completo o parcial (`S` + `P`) | 20 / 43 = **46,5 %** |
| Verificado en real estricto | 8 / 43 = **18,6 %** |
| Verificado en real (estricto o parcial) | 16 / 43 = **37,2 %** |
| Solo en mock | 2 / 43 = **4,7 %** |
| Falta | 19 / 43 = **44,2 %** |
| No automatizable | 6 / 43 = **14,0 %** |

Los porcentajes son sobre los 43 IDs, incluidos los no automatizables. De lo implementado (`S` + `P`, 20 IDs), el 80 % tiene alguna evidencia real y el 40 % está verificado en real de forma estricta. Los estados y porcentajes se recalculan al cerrar cada fase.

## 3. Inventario y estado por ID

Requisitos: `nivel` = depende del nivel o del progreso del bruto; `rango` = ranking/ascensión; `clan` = pertenencia, rol o guerra de clan; `evento` = evento temporal activo; `dinero` = oro o coste. `?` = no verificado en el controlador, se trata como unknown. No se han inventado umbrales.

| ID | Función | Fuente cliente / servidor (Zenoo/labrute) | Requisitos | Imp | Estado real | Evidencia | Fase |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AUTH-01 | Login OAuth de EternalTwin y sesión | `/oauth/callback`; `/api/oauth/redirect`, `/api/oauth/token`, `/api/user/authenticate` | — | P | parcial | Sesión real reutilizada (`account.login`, `auth.login` en `audit.jsonl`); login guiado por Playwright en `src/pages/auth.ts`, `tests/account-sync.test.mjs`; sin OAuth programático | F0 + EXCL-03 |
| AUTH-02 | Cerrar sesión / desconectar cuenta del sitio | `POST /api/user/disconnect` | — | P | solo en mock | Panel borra credenciales y cuenta local (`tests/accounts.test.mjs`, `tests/panel-api.test.mjs`); desconexión en el sitio no verificada | F6 |
| AUTH-03 | Ajustes de cuenta: idioma, velocidad de combate, música, tema, términos | `/user/:userId`, `/settings/theme`; `/api/user/settings`, `change-language`, `change-fight-speed`, `toggle-background-music`, `accept-terms` | — | N | falta | Solo se lee `lang=en` del sitio real; el tema del panel es propio | F6 |
| AUTH-04 | Multi-cuenta y perfiles aislados | `/api/user` (POST/DELETE), `/api/user/shared-browser` | — | S | verificado en real | 3 brutos reales y `account.create` en `audit.jsonl`; `src/accounts.ts`, vistas `accounts.js`, `tests/accounts.test.mjs`, `tests/account-sync.test.mjs` | F0 |
| AUTH-05 | Login guiado con credenciales sin guardar contraseña | `/api/oauth/redirect`, `/api/user/authenticate` | — | S | verificado en real | `account.login.start/stop/result`, `account.login`, `account.keepalive` en `audit.jsonl`; `src/web/account-login-worker.ts`; `tests/e2e/panel.e2e.mjs` (login guiado) | F0 |
| AUTH-06 | Transferir bruto a otra cuenta | `/user/:userId/transfer-brute`; `/api/user/transfer-brute`, `/api/brute/transfer` | `?` | N | falta | Sin código; operación irreversible entre cuentas | EXCL-02 |
| AUTH-07 | Borrar cuenta del juego | `DELETE /api/user` | — | P | falta | Solo existe borrado de cuenta local del panel; borrado en el sitio no implementado | EXCL-02 |
| USER-01 | Perfil público, estadísticas, feed y seguir bruto | `/user/:userId` (+ `/stats`, `/feed`); `/api/user/profile`, `/api/log/user-feed/:page`, `/api/brute/toggle-follow` | — | N | falta | Sin código; `tests/e2e/features.e2e.mjs` solo cubre la ficha propia del panel | F2 |
| USER-02 | Notificaciones | `/api/notification/list`, `/api/notification/read`, `/api/notification/read/:id` | — | N | falta | Sin código | F6 |
| USER-03 | Recompensa DinoRPG | `/api/user/get-dinorpg-reward` | `?`, dinero | N | falta | Sin código; recompensa externa de un solo uso | EXCL-04 |
| BRUTE-01 | Hall, descubrimiento, pupils, disponibilidad, `for-versus`, `fights-left`, `for-hook` | `/hall`, `/:bruteName`; `/api/brute/available`, `exists`, `fights-left`, `for-versus`, `for-hook`, `pupils`, `logs` | nivel (oponentes) | S | verificado en real | 3 brutos descubiertos en `data/state.json`; `brute.sync` en auditoría; `src/pages/hall.ts`, `src/web/account-worker.ts`. `for-hook` usa la escucha pasiva que se mantiene (D2) | F2 |
| BRUTE-02 | Crear bruto y comprar slot | `PUT /api/brute` (nombre/apariencia); `DELETE /api/brute/:name/sacrifice` no aplica | dinero (slot: 4.º=500, 5.º=667, 6.º=833) | S | verificado en real | `account.creation.create` en auditoría, 2 creaciones en `state.creations` y 3 brutos reales; `slotPurchases` = 0 (compra de slot solo en mock). `src/creation.ts`, `src/pages/create.ts`, `tests/creation*.test.mjs` | F0 (compra real: EXCL-04) |
| BRUTE-03 | Celda: stats, oro, items, retrato, rango, contadores | `/:bruteName/cell`; `/api/brute/:name` (datos), `/api/brute/for-versus` | — | S | verificado en real | `state.json`: build completo (nivel 4, 6 items, 7 nodos de destino), `portrait.ok`; `scripts/verify-freshness-real.mjs` (`ok:true`); capturas `after-ficha-*.png`; `src/pages/cell.ts` | F2 |
| BRUTE-04 | Subida de nivel: opciones y validación | `/:bruteName/level-up`; `/api/brute/:name/level-up-choices`, `PATCH /api/brute/:name/level-up` | nivel (al subir XP) | S | verificado en real | `brute.levelup.list` y `brute.levelup.choose` en auditoría; `state.levelUps` = 2/1/1; `src/pages/levelup.ts`, `src/levelup-priority.ts`, `tests/integration.test.mjs`, `tests/features-integration.test.mjs`, vista `levelup-worker.ts` | F0 |
| BRUTE-05 | Árbol de destino | `/:bruteName/destiny`; `GET /api/brute/:name/destiny` | nivel | S | verificado en real | `build.fate` con 7/3/3 nodos en `state.json`; ficha y selección de mejora en `tests/e2e/features.e2e.mjs` | F2 |
| BRUTE-06 | Inventario y detalle de item | `/:bruteName/inventory`; `GET /api/brute/:name/inventory`, `GET /api/brute/:name/item/:item` | — | P | parcial | Items leídos del build real (6 en `sdaadsdasf123`); ruta de inventario y detalle no abiertas; sin uso de items | F4 |
| BRUTE-07 | Rankings, vecinos y ranking de bruto | `/:bruteName/ranking/:rank`; `/api/brute/ranking-data`, `neighbors`, `ranking`, `GET /api/brute/rankings/:type` | rango, nivel | P | parcial | Rango real 11 leído de la celda (`state.rank`) y vista Rangos (`docs/screenshots/escritorio-rangos.png`); no se navega el ranking del sitio | F4 |
| BRUTE-08 | Subir de rango y ascender | `/:bruteName/ascend`; `/api/brute/:name/rank-up`, `ascend` | rango, nivel, `?` (ganancias) | P | parcial | Detección pasiva de `rank_up`/`ascend` con `rankHistory` real (`src/ranks.ts`, `tests/ranks.test.mjs`, `tests/features-integration.test.mjs`); nunca se pulsa Ascend | F4 |
| BRUTE-09 | Marcar bruto favorito | `/api/brute/:name/favorite` | — | N | falta | Sin código | F8 |
| BRUTE-10 | Cambiar nombre de bruto | `/:bruteName/change-name`; `/api/brute/:name/change-name` | dinero o `?` | N | falta | Sin código; coste/condición no verificados | F8 |
| BRUTE-11 | Reiniciar visuales y desbloquear color | `/:bruteName/reset-visuals`, `/:bruteName/unlock-color`; `/api/brute/:name/reset-visuals`, `unlock-color` | dinero o `?` | N | falta | Sin código | F8 |
| BRUTE-12 | Reiniciar bruto o sacrificarlo | `/:bruteName/reset`?; `/api/brute/:name/reset`, `DELETE /api/brute/:name/sacrifice` | nivel, rango | N | no automatizable | Acción destructiva e irreversible sobre progreso; no hay ruta de borrado en el cliente | EXCL-02 |
| BRUTE-13 | Dojo | `/:bruteName/dojo` | nivel | N | falta | Sin código | F2 |
| BRUTE-14 | Logros, títulos y ranking de logros | `/:bruteName/achievements`, `/achievements/rankings`; `POST /api/achievements`, `GET /api/achievements/:name`, `/api/achievements/rankings/all` | nivel, `?` | N | falta | Sin código | F4 |
| FIGHT-01 | Combate de arena y selección de rival | `/:bruteName/arena`; `/api/brute/get-opponents/:level`, `PATCH /api/fight` (arena) | nivel, `fights-left` | S | parcial | Oponentes y plan en DRY_RUN/mock (`tests/integration.test.mjs`); 6 `siteFights` reales leídos; en la auditoría consultada no hay `PATCH /api/fight` real. Usa `waitForResponse` (D2, se mantiene) | F5 |
| FIGHT-02 | Combate amistoso / versus / guerra | `/:bruteName/versus/:opponentName`; `PATCH /api/fight` (no arena), `/api/clan-war/fight` | nivel, límite amistoso/? | N | falta | `VersusView` no se usa; solo existe arena | F5 |
| FIGHT-03 | Ver repetición y marcar combate favorito | `/fight/:fightId`, `/:bruteName/fight/:fightId`; `GET /api/fight/:id`, `PATCH /api/fight/:id/toggle-favorite` | `?` | S | solo en mock | Grabación del render y visor propio: `src/web/replay-worker.ts`, `tests/e2e/panel.e2e.mjs`; `fight.recording.request` aparece en auditoría real pero sin resultado de grabación real verificado | F5 |
| FIGHT-04 | Historial y logs de combate | `/:bruteName/fight/:fightId`; `/api/log/list/:name`, `/api/log/user-feed/:page` | — | P | parcial | `state.fights` (11/6/6) y `siteFights` (6) reales; no se descarga el historial completo ni se abre `/api/log/list` | F5 |
| TOUR-01 | Inscripción en torneo diario | `/:bruteName/tournament/:date`; `PATCH /api/tournament/:name/register` | nivel, no poder subir de rango (`canRankUpSince`), ventana diaria | S | verificado en real | Inscripción real vía botón de la celda el 2026-12-24 con `sdaadsdasf123` (`outcome: registered`): la celda mostró «Brute successfully registered.» y `state.tournaments` guardó `date: 2026-12-25, status: registered`. Fix de espera de la SPA en `src/pages/cell.ts`; prueba de regresión en `tests/tournaments-integration.test.mjs`. Endpoint y flujo verificados en `Zenoo/labrute` (`CellTournament.tsx`, `Server.ts`, `routes.ts`) | F3 |
| TOUR-02 | Resultados, historial y marcas de visto del torneo diario | `/:bruteName/tournaments`, `/:bruteName/tournament/:date`; `/api/tournament/history`, `update-step-watched`, `set-daily-watched` | nivel | P | parcial | 2 registros diarios reales `verified:true, source:dom` en `state.tournaments`; `scripts/real-sync-tournaments.mjs`, `tests/tournaments-integration.test.mjs`; no se marcan vistos | F3 |
| TOUR-03 | Torneo global: ver, rondas, historial y marcas | `/:bruteName/tournament/global/:date`, `/generating-tournaments`; `/api/tournament/global/:date`, `update-global-round-watched`, `skip-watching-global`, `history` | nivel, horario por ronda | P | parcial | 2 registros `global` reales `eliminated` en `state.tournaments`; reglas en `docs/tournaments.md`; sin cuadro/rondas ni marcas de visto | F3 |
| TOUR-04 | Otros torneos (Battle Royale, global ilimitado) | Tipos en el esquema; sin ruta de inscripción/resultado verificada | `?` | N | falta | **unknown**: solo aparecen como tipos; no se automatizan | EXCL-05 |
| CLAN-01 | Listar, ver, crear, solicitar, aceptar/rechazar, expulsar, maestro, salir y roles | `/:bruteName/clan/...` (`ranking`, `create/:id`, `forum`); `/api/clan/*` | clan, rango/rol, `?` dinero al crear | N | falta | Sin código; el servidor exige permisos de rol (`ClanPermission`) | F7 (lectura); mutaciones EXCL-02 |
| CLAN-02 | Foro de clan: hilos, posts, editar, fijar, bloquear, borrar | `/:bruteName/clan/forum/thread/:tid`, `post/:tid/edit`; `/api/clan/:id/threads`, `posts`, `lock`, `pin`, `delete`, `update`, `unpin` | clan, rol | N | falta | Sin código | F7 (lectura); escritura EXCL-02 |
| CLAN-03 | Guerra de clanes: amistosa, luchadores, historial, aceptar/cancelar, combate | `/:bruteName/clan/war`, `history/:warId`, `fight/:fightId`; `/api/clan-war/*` | clan, nivel, inscripción en guerra | N | falta | Sin código | F7 (lectura); mutaciones EXCL-02 |
| CLAN-04 | Jefe de clan | `/api/clan/challenge-boss` | clan, crédito de combate | N | no automatizable | Consume crédito de combate y modifica vida/recompensas del clan; requiere coordinación entre miembros | EXCL-02 |
| CLAN-05 | Ranking de clanes | `/:bruteName/clan/ranking`; `/api/clan/list` | — | N | falta | Sin código | F7 |
| EVENT-01 | Eventos: actuales, historial, bruto de evento, rondas y visto | `/:bruteName/event/current`, `history/:id`, `round/:round`; `/api/event/list`, `brute/:name`, `round/:name/:round`, `currents` | evento, nivel, reglas de XP propias | N | falta | Sin código; `docs/game-feature-map.md` lo declara no verificado | F2 |
| REPORT-01 | Reportar bruto y moderación de reportes | `/api/report`, `/api/reports` | — | N | no automatizable | Herramienta de moderación; no es función del jugador y la resolución requiere staff | EXCL-01 |
| ADMIN-01 | Panel admin/moderador: usuarios, brutos, clanes, config, bans, fingerprints, logs, reportes | `/admin-panel/*`, `/moderator-panel/*`; `/api/admin/*`, `/api/user/admin`, `/api/brute/for-admin`, `admin-update`, `restore`, `/api/fpe`, `/api/config/*`, `/api/user-log/list` | rol staff, `?` (fingerprints) | N | no automatizable | Requiere rol de staff; prohibido evadir bans o huellas | EXCL-01 |
| ADMIN-02 | Job diario, torneos globales y mantenimiento | `PATCH /api/run-daily-job`; `/api/tournament/is-valid`, `global` (validar), `delete-daily`, `delete-global`; `PUT /api/brute/event-round-watched` | staff | N | no automatizable | Afecta a todos los jugadores y exige rol admin (`auth(..., {admin:true})`) | EXCL-01 |
| INFO-01 | Wiki, notas de parche, términos, generación de torneos, 404, rankings de logros | `/wiki`, `/patch-notes/:version?`, `/terms`, `/achievements/rankings`, `/generating-tournaments`, `*` | — | P | falta | El panel enlaza al sitio y tiene su propio i18n; no se leen esas páginas reales | F2 |
| SYS-01 | Infraestructura de API: raíz, readiness, redirección OAuth, `fpe`, `done` | `/api`, `/api/is-ready`, `/api/oauth/redirect`, `/api/fpe`, `/api/user/done`, `/api/user/next-modifiers` | — | N | no automatizable | No son funciones de usuario; el bot no llama a la API directamente | EXCL-05 |

### Apéndice A. Rutas del cliente → ID

`/` → INFO-01 · `/oauth/callback` → AUTH-01 · `/achievements/rankings` → BRUTE-14 · `/unknown-brute` → INFO-01 · `/generating-tournaments` → TOUR-03/INFO-01 · `/hall` → BRUTE-01 · `/patch-notes/:version?` → INFO-01 · `/wiki` → INFO-01 · `/terms` → INFO-01 · `/settings/theme` → AUTH-03 · `/fight/:fightId` → FIGHT-03 · `/user/:userId` (+ `stats`, `feed`, `transfer-brute`) → USER-01/AUTH-06 · `/:bruteName` → BRUTE-03 · `cell` → BRUTE-03 · `level-up` → BRUTE-04 · `arena` → FIGHT-01 · `inventory` → BRUTE-06 · `versus/:opponentName` → FIGHT-02 · `fight/:fightId` → FIGHT-03/04 · `tournament/global/:date` → TOUR-03 · `tournament/:date` → TOUR-01/02 · `ranking/:rank` → BRUTE-07 · `destiny` → BRUTE-05 · `ascend` → BRUTE-08 · `tournaments` → TOUR-02 · `achievements` → BRUTE-14 · `reset-visuals` → BRUTE-11 · `unlock-color` → BRUTE-11 · `change-name` → BRUTE-10 · `dojo` → BRUTE-13 · `clan/ranking` → CLAN-05 · `clan/create/:id` → CLAN-01 · `clan/forum/thread/:tid` (+ `post`, `edit`) → CLAN-02 · `clan/war` (+ `history/:warId`, `fight/:fightId`) → CLAN-03 · `event/current` (+ `history/:id`, `round/:round`) → EVENT-01 · `/admin-panel/*`, `/moderator-panel/*` → ADMIN-01 · `*` → INFO-01. La ruta de reset de bruto aparece como `reset` del servidor y no está listada como vista del cliente.

### Apéndice B. Endpoints del servidor → ID

- Sistema: `/api`, `/api/is-ready` → SYS-01; `/api/oauth/redirect`, `/api/oauth/token` → AUTH-01/SYS-01; `/api/fpe` → ADMIN-01/SYS-01; `PATCH /api/run-daily-job` → ADMIN-02.
- Usuario: `stats`, `authenticate`, `change-language`, `change-fight-speed`, `toggle-background-music`, `profile`, `done`, `next-modifiers` → AUTH-03/USER-01/AUTH-01; `toggle-follow`, `log/user-feed/:page` → USER-01; `settings` → AUTH-03; `disconnect` → AUTH-02; `DELETE /api/user`, `transfer-brute` → AUTH-07/AUTH-06; `shared-browser`, `accept-terms` → AUTH-04/AUTH-03; `give-item` → BRUTE-06; `bans`, `multiple-accounts`, `known-fingerprints`, `admin`, `get-dinorpg-reward` → ADMIN-01/USER-03.
- Bruto: `for-versus`, `for-hook`, `fights-left`, `available`, `exists`, `pupils` → BRUTE-01; `PUT /api/brute`, `DELETE sacrifice` → BRUTE-02/BRUTE-12; `for-admin`, `admin-update`, `restore` → ADMIN-01; `level-up-choices`, `PATCH level-up` → BRUTE-04; `get-opponents/:level` → FIGHT-01; `ranking-data`, `neighbors`, `ranking` → BRUTE-07; `rank-up`, `ascend` → BRUTE-08; `destiny` → BRUTE-05; `grant-xp` → ADMIN-01/EVENT-01; `favorite` → BRUTE-09; `reset`, `reset-visuals`, `unlock-color`, `change-name` → BRUTE-12/BRUTE-11/BRUTE-10; `inventory`, `item` → BRUTE-06; `master-clan-id`, `update-event-round-watched`, `delete` → CLAN-01/EVENT-01/BRUTE-12.
- Logs: `/api/log/list/:name`, `/api/log/user-feed/:page` → FIGHT-04/USER-01.
- Combate: `PATCH /api/fight` → FIGHT-01/FIGHT-02; `GET /api/fight/:id` → FIGHT-03; `toggle-favorite` → FIGHT-03.
- Torneos: `is-valid`, `global` (validar) → ADMIN-02; `register` → TOUR-01; `history` → TOUR-02/TOUR-03; `update-step-watched`, `set-daily-watched` → TOUR-02; `update-global-round-watched`, `skip-watching-global`, `global/:date` → TOUR-03; `delete daily/global` → ADMIN-02.
- Logros: `POST /api/achievements`, `GET /api/achievements/:name`, `rankings/all` → BRUTE-14.
- Reportes: `/api/report`, `/api/reports` → REPORT-01.
- Clan: `list`, `get`, `create`, `request`, `accept`, `reject`, `remove`, `master`, `leave`, `update`, `roles` → CLAN-01; `threads`, `posts`, `lock`, `pin`, `delete`, `unpin` → CLAN-02; `challenge-boss` → CLAN-04.
- Guerra de clanes: `friendly`, `fighters`, `used`, `toggle`, `history`, `get`, `cancel`, `accept`, `fight` → CLAN-03.
- Evento: `list`, `brute`, `round`, `currents` → EVENT-01.
- Notificaciones: `list`, `read`, `read/:id` → USER-02.
- Config: `list`, `set`, `decrypt`, `delete` → ADMIN-01.
- Log de usuario: `/api/user-log/list` → ADMIN-01.

## 4. Deuda pendiente

- **D1. Cambios sin commit.** 40 archivos `M` y 89 `??` (incluye `docs/`, capturas `after-*`, `.agents/`). No se ha hecho commit ni push.
- **D2. Escucha de red pasiva (decisión del usuario, 2026-12-24).** `src/http.ts:25` usa `page.waitForResponse` en `waitForApiResponse`. Lo usan `src/pages/arena.ts`, `cell.ts`, `create.ts`, `fight.ts` y `levelup.ts`. `tests/restriction.test.mjs` solo permite listeners en ese módulo. El usuario descartó F1a/F1b: se mantiene la escucha pasiva porque quitaría datos sin alternativa (`GET /api/fight/:id`, `choiceId`, cifras exactas de confirmación). No se añaden listeners nuevos. Es el único uso de escucha de red encontrado en `src/`.
- **D3. No verificado en real.** 36 de 43 IDs no están verificados en real de forma estricta (19 faltan, 2 solo mock, 9 parciales y 6 no automatizables). La versión del sitio real es unknown. El real está en `lang=en`; no se ha cambiado el idioma.
- **D4. Documentación previa no fiable.** `docs/game-feature-map.md` declara «Sí» funciones que solo tienen evidencia mock o parcial (p. ej. torneos diarios, combate de arena) y no incluye rutas/endpoints nuevos como guerras, jefe de clan, notificaciones o reportes. Esta matriz la sustituye como fuente de verdad.
- **D5. Comprobaciones no repetidas.** En esta tarea no se ejecutaron tests (solo lectura). Último resultado conocido: `npm test` 262/262, e2e de panel 14/14, features 8/8, modes 6/6. Queda pendiente reejecutarlos al cerrar cada fase.
- **D6. Fallos y riesgos abiertos.** No hay constancia de un fallo funcional abierto en el código; los riesgos son: selectores del sitio no verificados (versión unknown), la observación pasiva D2, la compra real de slots y las escrituras reales sin autorización, y que el E2E exige `AUTO_SYNC=false` y `SYNC_TTL_SECONDS` ≥ 30.

## 5. Cobertura ID → fase

| Fase | IDs | Trabajo principal |
| --- | --- | --- |
| F0 | AUTH-01 (parte OAuth: EXCL-03), AUTH-04, AUTH-05, BRUTE-02 (compra real: EXCL-04) | Base ya entregada; no requiere fase, solo mantener |
| F1a/F1b | — | Descartadas el 2026-12-24: se mantiene la escucha pasiva. IDs reasignados a F2/F0/F5 |
| F2 | USER-01, BRUTE-13, EVENT-01, INFO-01 | Lectura real de páginas públicas/informativas y evidencias |
| F3 | TOUR-01, TOUR-02, TOUR-03 | Torneos diarios/globales: inscripción mock, historial real, sin escrituras reales |
| F4 | BRUTE-06, BRUTE-07, BRUTE-08, BRUTE-14 | Inventario, rankings, ascenso pasivo y logros |
| F5 | FIGHT-02, FIGHT-03, FIGHT-04 | Versus, repetición e historial de combates |
| F6 | AUTH-02, AUTH-03, USER-02 | Ajustes de cuenta, desconexión y notificaciones (lectura/mock) |
| F7 | CLAN-01, CLAN-02, CLAN-03, CLAN-05 | Clanes solo lectura: ficha, foro, guerra, ranking |
| F8 | BRUTE-09, BRUTE-10, BRUTE-11 | Escrituras reversibles con confirmación (favorito, nombre, visuales) |
| EXCL-01 | REPORT-01, ADMIN-01, ADMIN-02 | Staff/moderación: fuera de alcance |
| EXCL-02 | AUTH-06, AUTH-07, BRUTE-12, CLAN-04 | Destructivo, irreversible o coordinado: no se automatiza |
| EXCL-03 | AUTH-01 (OAuth programático), parte de AUTH-04 (fingerprint/shared-browser) | No evadir captcha/2FA ni automatizar OAuth |
| EXCL-04 | USER-03, compra real de slot de BRUTE-02 | Recompensa externa / gasto real de oro sin autorización |
| EXCL-05 | TOUR-04, SYS-01 | Unknown sin flujo verificado / infraestructura sin acción de usuario |

Cada ID tiene fase o exclusión. Las fases con escrituras reales (F8) y cualquier gasto o inscripción real quedan condicionadas a autorización explícita; por defecto se ejecutan en mock o `DRY_RUN`.
