# Mapa de funciones del juego → bot/panel

Fecha de verificación: 2026-12-22. Fuente oficial: repositorio `Zenoo/labrute`
(GitHub, rama `main`), en concreto `client/src/routes.tsx`,
`client/src/views/*`, y documentación `docs/engineering/*` del propio repo.
No se ha copiado código ni assets: la licencia es PolyForm Noncommercial 1.0.0
(código) y CC BY-NC-SA 4.0 (assets). Las funciones marcadas como **unknown** no
se han podido verificar en el cliente en ejecución o en el repo y no se inventan.

Estados: **Sí** = automatizado y visible en el panel; **Parcial** = alguna parte
(lectura, registro o acción puntual) sin cubrir el flujo completo; **No** = no se
automatiza; **Unknown** = sin verificar.

| # | Función del juego | Ruta / componente oficial (fuente) | Bot/panel | Evidencia y notas |
| --- | --- | --- | --- | --- |
| 1 | Creación de brutos | Flujo de creación del cliente (`HallView`, `/:bruteName/cell` tras crear; `PUT /api/brute` con `Generate`/nombre) | **Sí** | `src/creation.ts`, `src/pages/create.ts`, `src/web/creation-worker.ts`, vista Crear brutos; confirmación explícita, DRY_RUN, límites y auditoría. |
| 2 | Borrado de brutos | No aparece ruta de borrado en `client/src/routes.tsx` (sí `change-name`, `reset-visuals`, `ascend`, `transfer-brute`) | **Unknown** | No se implementa: acción irreversible, sin ruta/selector verificado. Documentado como no cubierto. |
| 3 | Celda: stats | `/:bruteName/cell` → `CellView`, `components/Cell/CellMain.tsx` | **Parcial** | El bot lee stats del DOM de la celda (`[data-stat]`) y del build pasivo (`hpValue`, `strengthValue`, `agilityValue`, `speedValue`), con origen `cell_dom`/`cell_data`/`unknown`; se muestran con barras en la ficha del bruto. Sin edición (el juego no permite editar stats). |
| 4 | Celda: armas | `CellView` (build del bruto; `core/src/brute/weapons.ts`) | **Parcial** | `build.weapons` se lee del DOM (`[data-weapon]`/imgs) y de la respuesta pasiva `for-hook`, se guarda en `state.json` y se muestra en la ficha; sin inventario ni armería (`/:bruteName/inventory`). |
| 5 | Celda: habilidades | `CellView` (`core/src/brute/skills.ts`) | **Parcial** | `build.skills` se lee del DOM (`[data-skill]`) y del build pasivo; visible en la ficha; sin vista de detalle/wiki. |
| 6 | Celda: mascotas | `CellView` (`core/src/brute/pets.ts`) | **Parcial** | `build.pets` se lee del DOM (`[data-pet]`) y del build pasivo; visible en la ficha; sin acciones sobre mascotas. |
| 7 | Subida de nivel | `/:bruteName/level-up` → `LevelUpView`; `DestinyView` (`/:bruteName/destiny`) | **Sí** (level-up) / **No** (destiny) | `src/pages/levelup.ts`, `src/levelup-smart.ts`, `src/levelup-priority.ts`, worker del panel; estrategias manual/first/cheapest/heuristic/smart/priority/webhook con confirmación; `priority` pausa con `paused_level_up` si hay datos unknown. `DestinyView` no se toca. |
| 8 | Combates diarios | `/:bruteName/arena` → `ArenaView`; `/:bruteName/versus/:opponentName` → `VersusView` | **Sí** | `src/pages/arena.ts`, `src/bot.ts`; límite de acciones, pausas por captcha/2FA/sesión, DRY_RUN. `VersusView` no se usa aparte. |
| 9 | Arena y selección de rival | `ArenaView` (lista de rivales, botón de combate) y `VersusView` | **Sí** | Selección de rival en la arena con página real; sin llamadas directas a la API. |
| 10 | Torneos diarios | `/:bruteName/tournament/:date` → `TournamentView`; `/:bruteName/tournaments` → `TournamentHistoryView` | **Parcial** | Inscripción idempotente si la celda muestra el aviso; lectura por DOM del historial `/:bruto/tournaments` con backfill acotado (10) a `state.tournaments[]` (`docs/tournaments.md`); panel Torneos con hoy, historial filtrable, tasa por bruto y gráfico. No abre el cuadro ni combates individuales del torneo. |
| 11 | Torneos globales | `/:bruteName/tournament/global/:date` → `GlobalTournamentView`; `GeneratingView` (`/generating-tournaments`) | **No** | Sin selectores verificados ni flujo de inscripción en el bot; reglas de horario/recompensa documentadas en `docs/tournaments.md` como referencia. Se enlaza al sitio oficial. |
| 11b | Rangos y ascensiones | `/:bruteName/ascend`, reset por ascenso (`resetBrute`), `BruteRankings` en `core/src/brute/` | **Parcial** | Lectura del rango/ascensiones por DOM en la celda, detección automática de `rank_up`/`ascend`/`level_reset_unknown` sin tratarlo como error, historial en `state.json`, insignia y vista Rangos (`docs/ranks.md`). No pulsa ascensiones ni elige mejora permanente. |
| 12 | Recompensas y logros | `/:bruteName/achievements` → `AchievementsView`; `/achievements/rankings` → `AchievementRankingView` | **No** | Sin verificar selectores; no afecta a los combates diarios. |
| 13 | Inventario y desbloqueos | `/:bruteName/inventory` → `InventoryView`; `unlock-color`, `reset-visuals`, `ascend`, `transfer-brute` | **No** | No automatizado; varias son acciones irreversibles. |
| 14 | Clan y guerras | `/:bruteName/clan/...` → `ClanView`, `ClanCreateView`, `ClanForumView`, `ClanWarView`, `ClanWarHistoryView`, `ClanRankingView` | **No** | Función social; alto riesgo de moderación. Vista Clan informativa con enlace oficial. |
| 15 | Ranking | `/:bruteName/ranking/:rank` → `RankingView`; `/user/:userId/stats` → `StatsView` | **No** | Solo lectura pública; no se raspa para no ampliar la interacción. |
| 16 | Historial de combates | `/:bruteName/fight/:fightId` y `/fight/:fightId` → `FightView`; historial en la celda/estado | **Sí** (propio) | El bot guarda combates en `state.json` y repeticiones en `data/fights`; vista Combates con filtros y detalle por bruto. No descarga el historial completo del juego. |
| 17 | Visor de peleas | `/fight/:fightId` → `FightView`; `FightComponent`, `FightMobileView`, `FightClock` (motor Pixi/WebGL) | **Sí** | Grabación del render real con Playwright (`src/web/replay-worker.ts`) y reproductor `<video>` propio con Range, velocidad, fotograma y descarga. |
| 18 | Ajustes de cuenta | `/user/:userId` → `UserView`; `/settings/theme` → `ThemeSettingsView`; `NameChangeView` (`/:bruteName/change-name`) | **Parcial** | El bot gestiona cuentas/sesiones/perfil local y límites; no cambia ajustes del sitio (tema, nombre, idioma) porque son acciones de cuenta no verificadas o irreversibles. |
| 19 | Idioma | Traducciones del cliente (`client/src/i18n.ts`, `public/i18n`), selector de idioma del usuario | **No** | El bot no cambia el idioma del sitio; el panel tiene i18n propia (`web/js/i18n.js`, es). |
| 20 | Eventos temporales | `/:bruteName/event/current`, `/:bruteName/event/history`, `/:bruteName/event/:id`, `/event/:id/round/:round` → `CurrentEventsView`, `EventHistoryView`, `EventView`, `EventRoundView` | **No** | Sin verificar en el sitio; no se automatiza. |
| 21 | Dojo, wiki y notas de parche | `/:bruteName/dojo` → `DojoView`; `/wiki` → `WikiView`; `/patch-notes/:version?` → `PatchNotesView`; `/terms` | **No** | Solo lectura; se consultan en el sitio oficial. |
| 22 | Salón y seguimiento | `/hall` → `HallView`; `/user/:userId/feed` → `FollowingFeedView` | **No** | Funciones sociales; fuera de alcance. |
| 23 | Autenticación | OAuth de EternalTwin (`/oauth/callback`); `Fetch.ts` + CSRF del cliente | **Parcial** | Login guiado manual con navegador remoto por capturas (sin guardar contraseña); sin OAuth programático. |
| 24 | Administración y moderación | `/admin-panel/*`, `/moderator-panel/*` | **No** | Fuera de alcance (solo staff del juego). |

## Cobertura resumida

- **Sí (5)**: creación de brutos, subida de nivel, combates diarios/arena, historial propio de combates y visor de repeticiones.
- **Parcial (9)**: celda (stats, armas, habilidades, mascotas), torneo diario (inscripción + historial por DOM), rangos/ascensiones (detección y vista), ajustes de cuenta y autenticación.
- **No (10)**: torneos globales, logros, inventario/desbloqueos, clan/guerras, ranking, idioma del juego, eventos, dojo/wiki/notas, salón/seguimiento, administración.
- **Unknown (1)**: borrado de brutos (sin ruta verificada; no se implementa por riesgo).

## Restricción y licencia

- Toda interacción con el juego se hace con Playwright sobre la web real (el contrato
  de `tests/restriction.test.mjs` impide `fetch`/HTTP propio y listeners nuevos;
  queda un módulo pasivo de observación documentado en `docs/audit.md` como
  prioridad alta a retirar).
- No se reutiliza código ni assets de `Zenoo/labrute`; las rutas se citan solo
  como referencia funcional.
