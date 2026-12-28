# Roadmap para cubrir el 100 % de las funciones de My Brute

Fecha: 2026-12-23. Basado en `docs/coverage-matrix.md` (43 IDs, commit de referencia `Zenoo/labrute` `2c2c0a0`, repo local `c614aed`).
Reglas de todas las fases: solo Playwright (sin `fetch` propio; la escucha pasiva existente en `src/http.ts` se mantiene por decisión del usuario de 2026-12-24; no se añaden listeners nuevos); sin evadir captcha/2FA; sin credenciales en texto plano; sin copiar assets; lo no verificado se marca **unknown**; por defecto `DRY_RUN=true` y sitio simulado; ninguna escritura real sin autorización explícita del usuario. Cada fase cabe en 45 minutos, deja el repo funcionando y se puede parar sin romper las demás.

Orden: verificación real de solo lectura y luego escrituras de bajo riesgo. F1a y F1b se descartaron el 2026-12-24 (ver nota); no se retira la escucha de red. El riesgo de baneo es bajo en lectura con pausas humanas; sube en escrituras reales.

## F0 — Base ya entregada (sin trabajo)

IDs: AUTH-01 (sesión), AUTH-04, AUTH-05, BRUTE-02 (creación).
Evidencia: `audit.jsonl` real (`account.create`, `account.login`, `account.creation.create`), 3 brutos reales en `data/state.json`, tests de cuentas/login/creación. No se toca. La parte OAuth programática de AUTH-01 queda en EXCL-03 y la compra real de slots en EXCL-04.

## F1a y F1b — Descartadas (decisión del usuario, 2026-12-24)

El usuario no aceptó la propuesta de quitar la escucha pasiva y confirmar solo por DOM, porque se pierden datos sin alternativa: `GET /api/fight/:id` (pasos, luchadores, semilla), `choiceId` UUID de las opciones de mejora y cifras exactas de confirmación (`fightId`, `xpWon`, `fightsLeft`, `goldLost`, `newLimit`). Se mantiene `src/http.ts` con `waitForApiResponse` y el test de restricción actual. No se retiran listeners ni se elimina `src/http.ts`.
IDs antes asignados a F1a/F1b se reasignan: BRUTE-01, BRUTE-03, BRUTE-05 → F2; BRUTE-04 y BRUTE-02 → F0; FIGHT-01 → F5.

## F2 — Lectura real de páginas públicas e informativas (40 min)

IDs cubiertos: USER-01, BRUTE-13, EVENT-01, INFO-01.
Objetivo: abrir con Playwright, en solo lectura y con pausas, las páginas que aún no se han visitado y guardar evidencia de lo que existe y lo que es unknown.

Archivos: nuevo `scripts/verify-real-readonly.mjs`; `docs/coverage-matrix.md`; `docs/screenshots/readonly-*.png`.

Tareas:
1. Recorrer `/hall`, `/wiki`, `/patch-notes`, `/terms`, `/:bruto/dojo`, `/:bruto/event/current`, `/:bruto/event/history`, `/user/:userId` (perfil público propio), `/achievements/rankings`, `/generating-tournaments`.
2. Registrar por ruta: URL final, título, presencia de selectores clave, texto mínimo, captura y `unknown` si no se encuentra.
3. No pulsar botones de escritura (seguir, inscribir, comprar, luchar).
4. Contrastar lo observado con el inventario y actualizar estados solo con evidencia.

Tests: ejecución del script dos veces (resultado estable); `npm test` no cambia.
Criterio de aceptación: informe JSON con todas las rutas listadas, al menos 8 con captura y estado explícito; ninguna acción de escritura; `docs/coverage-matrix.md` actualizado con la evidencia y la fecha.
Riesgo de baneo: bajo.
Autorizaciones necesarias: navegación real de solo lectura con la sesión existente.
Prompt listo:

> Ejecuta F2 del roadmap. Crea `scripts/verify-real-readonly.mjs` para abrir con Playwright, en solo lectura y con pausas, las rutas de USER-01, BRUTE-13, EVENT-01 e INFO-01; guarda JSON y capturas en `docs/screenshots/readonly-*.png`; marca unknown lo que no aparezca. No pulses acciones de escritura. Ejecuta el script y actualiza `docs/coverage-matrix.md`. Para.

## F3 — Torneos diarios y globales (45 min)

IDs cubiertos: TOUR-01, TOUR-02, TOUR-03.
Objetivo: cerrar la brecha entre «inscripción mock» y reality: mantener inscripción solo en mock/DRY_RUN, leer historial y estado del torneo global por DOM, y añadir las marcas de visto solo si se pueden disparar desde la UI.

Archivos: `src/web/tournament-worker.ts`, `src/pages/cell.ts`, `src/brute-tournament.ts` (o módulo equivalente), `web/js/views/tournaments.js`, `web/js/views/brutes.js`, tests `tests/tournaments-integration.test.mjs`, `tests/tournaments-panel.test.mjs`, `tests/brute-tournament-ux.test.mjs`, `tests/e2e/features.e2e.mjs`, capturas reales.

Tareas:
1. Revisar en el sitio real (solo lectura) `/:bruto/tournaments` y `/:bruto/tournament/global/:fecha`; registrar selectores y estados.
2. Cubrir en mock: diario finalizado/en curso/inscrito/no inscrito/no disponible; global con rondas, eliminado y pendiente.
3. No implementar `POST /api/tournament/register` real ni `PATCH` de vistos si no se dispara desde la UI; si se hace desde la UI, exigir confirmación explícita y ejecutarlo solo en mock.
4. Mostrar en el panel lo desconocido como unknown.

Tests: `npm test` (foco torneos) y el script E2E de features del panel.
Criterio de aceptación: tests de torneos verdes; `DRY_RUN` real abre historial diario y global sin inscribirse; captura real; los estados TOUR-01/02/03 actualizados (inscripción real sigue sin verificar).
Riesgo de baneo: medio si se pulsara Inscribir; prohibido en real.
Autorizaciones necesarias: lectura real de torneos; escritura solo en mock. Cualquier inscripción real requiere autorización aparte.
Prompt listo:

> Ejecuta F3 del roadmap. Lee en solo lectura el historial diario y el torneo global reales y guarda selectores y evidencia. Completa en mock los estados de TOUR-01/02/03 y la UI del panel; no inscribas ni marques visto en real. Ejecuta los tests de torneos y actualiza la matriz. Para.

## F4 — Inventario, rankings, ascenso y logros (45 min)

IDs cubiertos: BRUTE-06, BRUTE-07, BRUTE-08, BRUTE-14.
Objetivo: leer y mostrar inventario, rankings, requisitos de ascenso y logros; nunca pulsar Ascend ni reclamar nada.

Archivos: `src/pages/cell.ts` (lecturas adicionales si el DOM las da), nuevo parser de inventario/rankings/logros, `web/js/views/brutes.js`, `web/js/views/ranks.js`, `web/js/views/tournaments.js`, tests nuevos de parser y E2E, capturas reales.

Tareas:
1. Verificar en real (solo lectura) `/:bruto/inventory`, `/:bruto/ascend`, `/:bruto/achievements`, `/:bruto/ranking/:rank`, `/achievements/rankings`.
2. Parsear solo lo visible; si un dato no está, `unknown`. No abrir la API de rankings directamente.
3. Mostrar en la ficha: items con su detalle si está en el DOM, logros, ranking y requisito de ascenso; el botón Ascend solo informa, nunca pulsa.
4. Añadir tests unitarios con DOM fixture y E2E contra mock.

Tests: `npm test` (nuevos tests de parser + `cell-dom`, `ranks`), E2E de features.
Criterio de aceptación: tests verdes; `DRY_RUN` real abre las cinco rutas sin escribir; captura por ruta; BRUTE-06/07/08/14 con evidencia real o `unknown` documentado.
Riesgo de baneo: bajo (solo lectura).
Autorizaciones necesarias: navegación real de solo lectura; sin pulsar Ascend ni reclamar logros.
Prompt listo:

> Ejecuta F4 del roadmap. Implementa la lectura y presentación de inventario, rankings, requisitos de ascenso y logros desde el DOM, con tests de fixture y E2E mock. Haz una pasada real de solo lectura de esas rutas y guarda capturas; no pulses Ascend ni reclames nada. Actualiza la matriz y para.

## F5 — Versus, repetición e historial (45 min)

IDs cubiertos: FIGHT-02, FIGHT-03, FIGHT-04.
Objetivo: cubrir en mock el combate amistoso por `/:bruto/versus/:rival`, confirmar la repetición real y leer el historial de combates del sitio; sin combatir en real.

Archivos: `src/pages/fight.ts`, `src/pages/arena.ts` o nuevo `src/pages/versus.ts`, `src/web/replay-worker.ts`, `web/js/views/fights.js`, `tests/integration.test.mjs`, `tests/e2e/panel.e2e.mjs`, selectores.

Tareas:
1. Implementar en mock el flujo amistoso (abrir versus, planificar en DRY_RUN, confirmar por DOM); límites diarios como unknown si no se conocen.
2. Leer el historial visible de `/:bruto/fight/:id` y los enlaces de repetición; no llamar a `/api/log/list` directamente.
3. Verificar con una repetición real existente (solo abrir `/fight/:id` y grabar/ver) que el visor funciona; si no hay ID accesible, dejarlo documentado como unknown.
4. Probar en mock la grabación y el fallo controlado.

Tests: `npm test` (integración), E2E panel de repetición.
Criterio de aceptación: versus en mock sin llamadas directas; `DRY_RUN` real sin combatir; repetición real verificada o unknown justificado; tests verdes.
Riesgo de baneo: bajo en lectura; medio si se ejecutara un combate real (prohibido).
Autorizaciones necesarias: lectura real de un historial/repetición; escritura y combate solo en mock.
Prompt listo:

> Ejecuta F5 del roadmap. Implementa en mock el versus amistoso y la lectura del historial/repeticiones por DOM, sin listeners de red. Verifica en real solo abrir una repetición existente y leer el historial; no luches. Añade tests y actualiza la matriz. Para.

## F6 — Ajustes de cuenta, desconexión y notificaciones (40 min)

IDs cubiertos: AUTH-02, AUTH-03, USER-02.
Objetivo: cubrir en mock idioma/velocidad/música/tema/términos y notificaciones; documentar la desconexión del sitio; no cambiar ajustes reales.

Archivos: `src/pages/auth.ts`, nuevo `src/pages/settings.ts` (si aplica), `src/web/account-worker.ts`, `web/js/views/accounts.js`, `web/js/views/settings.js`, tests de integración y E2E.

Tareas:
1. Leer en real (solo lectura) el panel de usuario `/user/:userId` y la campana de notificaciones si existe; capturar y documentar selectores.
2. Implementar en mock: cambiar idioma, velocidad y música, y leer/marcar notificaciones; confirmación por DOM.
3. Desconexión: distinguir «borrar credenciales locales» (ya existe) de «cerrar sesión en el sitio»; no pulsar cerrar sesión real sin autorización.
4. Mantener los ajustes reales sin tocar.

Tests: `npm test` (cuentas, panel API) y E2E de modos/panel.
Criterio de aceptación: tests verdes; `DRY_RUN` real abre el perfil y notificaciones sin escribir; AUTH-02/03 y USER-02 con evidencia real de lectura o unknown.
Riesgo de baneo: bajo.
Autorizaciones necesarias: lectura real del perfil; escritura solo en mock.
Prompt listo:

> Ejecuta F6 del roadmap. Lee en real, sin escribir, el perfil de usuario y las notificaciones; documenta selectores. Implementa en mock idioma, velocidad, música, términos, notificaciones y desconexión del sitio, distinguiendo el borrado local. Añade tests, actualiza la matriz y para.

## F7 — Clanes solo lectura (45 min)

IDs cubiertos: CLAN-01, CLAN-02, CLAN-03, CLAN-05.
Objetivo: inventariar y leer la sección de clanes del sitio (listado, ficha, ranking, foro, guerra e historial) sin unirse, crear, postear ni aceptar guerras.

Archivos: nuevo `scripts/inspect-clan-readonly.mjs` o ampliación de `scripts/inspect-pages.mjs`; parser de solo lectura si aporta valor; `docs/clanes.md`; capturas `docs/screenshots/readonly-clan-*.png`; tests de fixture si se parsea.

Tareas:
1. Abrir en real, solo lectura: `/`, `/:bruto/clan/ranking` si está accesible, una ficha pública de clan, su foro y su historial de guerra.
2. Registrar rutas reales, selectores, campos visibles y lo que requiera pertenencia o rol (unknown).
3. No unirse, no crear, no postear, no aceptar guerra, no retar al jefe.
4. Documentar en `docs/clanes.md` la diferencia entre lectura y mutaciones excluidas.

Tests: script estable; `npm test` sin cambios.
Criterio de aceptación: informe con 4 IDs y capturas de lo público; lo que exija clan queda como unknown con motivo; sin acciones de escritura.
Riesgo de baneo: bajo.
Autorizaciones necesarias: navegación real de solo lectura en páginas públicas de clan.
Prompt listo:

> Ejecuta F7 del roadmap. Inspecciona en solo lectura el ranking, una ficha pública de clan, su foro y su historial de guerra; guarda capturas y `docs/clanes.md`. No te unas, no crees clan, no postees ni aceptes guerras. Actualiza la matriz y para.

## F8 — Escrituras reversibles con confirmación (45 min)

IDs cubiertos: BRUTE-09, BRUTE-10, BRUTE-11.
Objetivo: preparar favorito, cambio de nombre y visuales/color en mock con confirmación explícita y coste desconocido bloqueante. Nada real sin autorización.

Archivos: `src/pages/cell.ts` o nuevo `src/pages/customize.ts`, `src/web/brute-worker.ts` (si aplica), `web/js/views/brutes.js`, tests de integración y E2E.

Tareas:
1. Verificar en real (solo lectura) si las rutas `change-name`, `reset-visuals` y `unlock-color` existen y qué coste muestran; si no se puede saber, `unknown` y no habilitar.
2. Implementar en mock: favorito (toggle reversible), nombre y visuales con diálogo de confirmación, límite por ejecución y auditoría.
3. Bloquear la ejecución real si el coste es unknown; `DRY_RUN` solo planifica.
4. No tocar Ascend, reset de bruto ni sacrificio.

Tests: `npm test` (nuevos tests + E2E).
Criterio de aceptación: tests verdes en mock; `DRY_RUN` real planifica sin gastar; las tres rutas documentadas; ninguna escritura real ejecutada.
Riesgo de baneo: bajo en mock/DRY_RUN; medio en real por gasto de oro.
Autorizaciones necesarias: lectura real de las rutas; escritura real solo con autorización posterior y coste confirmado.
Prompt listo:

> Ejecuta F8 del roadmap. Lee en real, sin escribir, las rutas de cambiar nombre, reiniciar visuales y desbloquear color y su coste visible. Implémentalas en mock con confirmación, auditoría y bloqueo si el coste es unknown; `DRY_RUN` solo planifica. No hagas escrituras reales. Ejecuta tests, actualiza la matriz y para.

## F9 — Cierre y matriz viva (20 min)

Objetivo: tras F1a–F8 (sin F1a/F1b, descartadas), ejecutar la verificación final y recalcular porcentajes.
Tareas: `npm test`; E2E de panel/features/modes; una pasada real de solo lectura de todas las rutas verificadas; actualizar `docs/coverage-matrix.md` con fecha, resultados y deuda restante; confirmar que no se añadieron listeners de red nuevos (la escucha pasiva de `src/http.ts` se mantiene).
Criterio de aceptación: suite completa verde; matriz sin IDs sin fase ni exclusión; % de implementado y % de verificado en real recalculados por separado; lista de pendientes reales (solo escrituras que requieran autorización).
Riesgo de baneo: bajo (solo lectura).
Autorizaciones necesarias: ejecutar tests y lectura real de solo lectura.
Prompt listo:

> Ejecuta F9 del roadmap. Pasa la suite completa y una verificación real de solo lectura; comprueba que no se añadieron listeners de red nuevos; actualiza `docs/coverage-matrix.md` con porcentajes y deuda final. No hagas escrituras reales. Para y espera revisión.

## Exclusiones justificadas (no se automatizan)

| ID | Motivo |
| --- | --- |
| REPORT-01, ADMIN-01, ADMIN-02 | Requieren rol de staff/moderador; afectan a otros jugadores; prohibido evadir bans o huellas |
| AUTH-06, AUTH-07, BRUTE-12, CLAN-04 | Transferir/borrar cuenta, reiniciar o sacrificar bruto y jefe de clan son irreversibles, destructivos o consumen créditos compartidos |
| AUTH-01 (OAuth programático) y fingerprint/shared-browser de AUTH-04 | No se automatiza OAuth ni se evade captcha/2FA; el login guiado manual ya cubre el acceso |
| USER-03 y compra real de slot de BRUTE-02 | Recompensa externa de un solo uso y gasto real de oro; solo se prueban en mock, cualquier compra real requiere autorización explícita |
| TOUR-04, SYS-01 | Tipos de torneo sin flujo verificado y endpoints de infraestructura que no son funciones de usuario |
| Mutaciones de CLAN-01/02/03 | Crear/unirse/postear/aceptar guerras requiere clan, rol y coordinación; solo se lee en F7 |

## Preguntas para decidir antes de ejecutar

1. F1a y F1b quedan descartadas; se mantiene la escucha pasiva existente.
2. ¿Autorizas las lecturas reales de solo lectura de F2–F8 con la sesión actual, con pausas y sin pulsar acciones de escritura?
3. ¿Quieres que F8 (favorito, nombre, visuales) y una eventual inscripción real en torneo o compra de slot se habiliten en real, o se quedan permanentemente en mock/DRY_RUN?
4. ¿Aceptas que AUTH-01 (OAuth programático), admin/moderación, sacrificio/reset, transferencia/borrado de cuenta, jefe de clan y DinoRPG queden excluidos del 100 % automatizado?
5. Los cambios de cada fase se confirman con un commit local sin push.
