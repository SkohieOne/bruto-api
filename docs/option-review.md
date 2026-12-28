# Auditoría opción por opción (panel y bot)

Fecha: 2026-12-23 · Versión auditada: 1.11.0 → cambios de esta entrega.
Alcance: cada pestaña, ajuste, botón, selector y flujo del panel, y su efecto real en el bot.
«Probado en UI real» = comprobado en el navegador contra el panel y el sitio simulado; la verificación con la cuenta real `sdaadsdasf123` es de solo lectura y se detalla al final.

Prioridades: **Alta** (rompe una función o engaña al usuario) · **Media** (fricción, estado poco claro, riesgo de error) · **Baja** (mejora de pulido).

## 1. Acceso, navegación y modo Normal / Avanzado

| Opción | Qué hace | ¿Funciona de verdad? (UI real) | Problemas detectados | Mejora propuesta | Prioridad |
|---|---|---|---|---|---|
| Login con token / sesión / Recordarme | Crea sesión con cookie, CSRF y caducidad | Sí (e2e de login, logout, Recordarme) | Sin problemas altos; el error de token es genérico | Mantener mensaje actual; mostrar «Sesión caducada» al recibir 401 | Baja |
| Selector de modo Normal / Avanzado | Filtra pestañas y ajustes por `ui-registry.js` | Sí | El modo se guardaba por navegador pero varias tarjetas de Automatización estaban ocultas también en Normal, incluida la inscripción a torneo | Automatización visible en Normal con el bloque de interruptores; el resto de tarjetas solo en Avanzado | Alta (corregida) |
| Pestañas del panel | Navegan entre vistas; estado por SSE | Sí | Algunas vistas no re-renderizaban con cambios del servidor (ficha de bruto) | `onOverview` recarga lista y detalle sin pisar inputs; repintado por SSE | Media (corregida) |
| Botón «Actualizar datos» de la barra superior | Fuerza recarga manual del overview | Sí, pero ya no debe ser necesario | En Normal era un botón de refresco más, contrario a la estrategia de frescura | Oculto en Normal (`.advanced-only`); queda como emergencia en Avanzado | Media (corregida) |
| Indicador «En vivo» / «Actualizado …» | Estado de la conexión SSE y antigüedad del overview | Sí | Usaba `EventSource` nativo sin backoff ni Last-Event-ID; el texto «Actualizado 12:01» no envejecía | Cliente SSE común con backoff+jitter+Last-Event-ID y texto relativo «Actualizado hace X s» actualizado cada segundo | Alta (corregida) |

## 2. Automatización

| Opción | Qué hace | ¿Funciona de verdad? (UI real) | Problemas detectados | Mejora propuesta | Prioridad |
|---|---|---|---|---|---|
| **Inscripción a torneo (interruptor global)** | Persiste `AUTO_TOURNAMENT_REGISTER=on/off` y el bot inscribe o no | **No aparecía en Normal**; el valor sí se guardaba desde la tarjeta antigua de Ajustes | **Causa raíz**: (1) la pestaña `automation` tenía `level:'advanced'` en `ui-registry.js`; (2) los pasos de ejecución no existían en el registro de ajustes; (3) Normal usaba una tarjeta propia `#normal-tournament-auto` fuera del registro y fuera de `/api/meta`; (4) `/api/config` tenía validaciones manuales por campo, no derivadas de una lista compartida | Fuente única `src/automation-steps.ts` (servida al cliente como `/automation.js` y expuesta en `/api/meta`), pestaña Automatización en Normal y bloque «Qué hace la ejecución automática» con 4 interruptores; `/api/config` acepta los campos desde esa misma definición | Alta (corregida) |
| Bloque «Qué hace la ejecución automática» | Interruptores de Sincronizar datos, Combates diarios, Subida de nivel y Torneo | Sí (e2e): cada cambio guarda al instante en `.env`, se refleja tras recargar y en la siguiente ejecución | Antes no existía; no había estado de guardado ni flujo visible | Interruptores con estado (Activo/Omitido), descripción, «Guardando…» y confirmación «Se aplica en la próxima ejecución»; flujo ordenado con pasos activos | Alta (corregida) |
| Orden real del flujo | Muestra sincronizar → combates → subida de nivel → torneo → resumen | Sí | No se mostraba en ninguna vista | Lista `AUTOMATION_FLOW` con estado Activo/Omitido por paso | Media (corregida) |
| Última acción de cada paso | Resumen de la última actividad conocida por paso | Sí (solo Avanzado) | Antes solo había un resumen general de ejecución | `overview.automationLast` derivado de `state.json` y pintado en Avanzado | Media (corregida) |
| Scheduler systemd (activar, hora, jitter, días, recargar) | Genera y aplica unidad de usuario; botón guardar | Sí (e2e/panel) | El aviso «Hay cambios sin aplicar» era correcto, pero no se deshabilitaba el botón durante el guardado | Estado de guardado y deshabilitado mientras aplica | Baja (pendiente) |
| Notificaciones por evento | Guarda `notifyEvents` | Sí | Ternario duplicado en `renderNotifications` (código muerto; mostraba siempre «No configurado» si el webhook estaba configurado) | Corregido a un único badge según `webhookConfigured` | Media (corregida) |
| Probar webhook | Envía un evento de prueba | Sí | Sin bloqueo de doble clic | Botón deshabilitado durante la prueba (ya existía) | Baja |
| Parámetros del bot (DRY_RUN, estrategia) | Guarda modo y estrategia | Sí | Solo visibles en Avanzado; correcto | Mantener | Baja |
| Configuración de solo lectura | Muestra URL, escucha, TLS, proxy, jitter | Sí | Sin problemas | Mantener | Baja |

## 3. Ajustes (Normal y Avanzado)

| Opción | Qué hace | ¿Funciona de verdad? (UI real) | Problemas detectados | Mejora propuesta | Prioridad |
|---|---|---|---|---|---|
| Estrategia de subida de nivel (Normal) | Guarda `levelUpStrategy` | Sí | — | Mantener | Baja |
| Horario simple Normal | Guarda scheduler (enabled, hora) | Sí | — | Mantener | Baja |
| Tarjeta «Torneos» antigua (Normal) | Interruptor duplicado de torneo | Sí | Duplicaba el ajuste y vivía fuera del registro | **Retirada**; en su lugar un enlace a Automatización | Alta (corregida) |
| Tema oscuro/claro | Preferencia local | Sí | — | Mantener | Baja |
| Guardar ajustes Normal | Aplica estrategia, horario | Sí | Si el scheduler fallaba tras guardar config podía quedar estado parcial | Se mantiene; avisos de error por toast | Baja (pendiente) |
| Ajustes avanzados por grupo (registro) | Estrategia, prioridades, DRY_RUN, creación, slots, notificaciones, etc. | Sí | Algunos textos largos y controles sin ayuda contextual | Microcopy revisado en esta entrega; resto documentado | Baja |
| Hora preferida de torneo / jitter (Avanzado) | Ventana del torneo y margen aleatorio | Sí | Debía ajustarse por cuenta/bruto y precedencia no era visible | Precedencia explicada en Automatización Avanzado; lógica ya existente en `effectiveTournamentAuto`/`effectiveTournamentSchedule` | Media (corregida) |

## 4. Brutos y ficha

| Opción | Qué hace | ¿Funciona de verdad? (UI real) | Problemas detectados | Mejora propuesta | Prioridad |
|---|---|---|---|---|---|
| Buscar / filtrar / abrir ficha | Lista y detalle | Sí | La ficha no se refrescaba con eventos SSE aunque cambiara el estado | `onOverview` recarga el detalle abierto (debounced) y la firma incluye frescura | Media (corregida) |
| **Sincronizar bruto** | Lanza worker `sync` (Playwright) | Sí | Botón visible en Normal; no debe ser necesario para mantener datos frescos | Solo Avanzado (`.advanced-only`); refresco automático por TTL y perezoso al abrir ficha | Alta (corregida) |
| **Sincronizar torneos** | Lanza worker `sync` de historial | Sí | Igual que el anterior; textos «pulsa Sincronizar…» en Normal | Solo Avanzado; copy «se sincronizará automáticamente»; TTL propio de torneos | Media (corregida) |
| Badge de frescura de la ficha | «Leído hace X» con estado fresco/obsoleto/sincronizando | Sí | No existía | Badge `data-fresh-ts`/`data-fresh-ttl` actualizado cada segundo por ticker global; estado «Sincronizando…» desde `overview.freshness.syncing` | Alta (corregida) |
| Inscribir (torneo de mañana) | Inscripción manual puntual | Sí (mock/DRY_RUN) | Sin confirmación explícita en el flujo real | Se mantiene; en DRY_RUN solo planifica | Baja (pendiente) |
| Elegir mejora LEVEL UP | Envía opción al sitio | Sí | Sin cambios | Mantener | Baja |
| Preferencias de torneo por bruto | Hora/jitter/exclusión por bruto | Sí | Precedencia poco visible | Explicada en Automatización Avanzado | Baja |
| Descripciones de armas/habilidades | Catálogo en español + tooltip original | Sí (unit/e2e; real en Treat/Lightning Bolt) | Ninguna alta | Mantener | Baja |
| Capturar personaje | PNG del bruto | Sí | — | Mantener | Baja |

## 5. Cuentas, combates, torneos, rankings, clanes, creación, ejecuciones, registros y sistema

| Opción | Qué hace | ¿Funciona de verdad? (UI real) | Problemas detectados | Mejora propuesta | Prioridad |
|---|---|---|---|---|---|
| Cuentas: alta/editar/excluir/chip activa | Gestiona `accounts.json` y sesiones | Sí (e2e) | — | Mantener | Baja |
| Cuenta: botón «Inscribir a torneo» | Inscribe a los brutos de la cuenta | Sí (e2e, DRY_RUN) | Solo Avanzado (correcto); sin cambios | Mantener | Baja |
| Cuenta: última inscripción / hora preferida / jitter | Muestra resumen y guarda ajustes | Sí | — | Mantener | Baja |
| Cuentas: botones de sincronización | Sincroniza sesión/perfil | Sí | Visibles solo en Avanzado (`accounts-advanced`) | Mantener | Baja |
| Combates: lanzar ejecución, filtros, repeticiones | Ejecuta y muestra historial | Sí | — | Mantener | Baja |
| Torneos: historial, filtros, sincronizar | Muestra torneos y lanza sync | Sí | Botón de sync también visible en Normal | Oculto en Normal; lectura automática por TTL | Media (corregida) |
| Rankings: escalera y evolución | Muestra rango y cambios | Sí | — | Mantener | Baja |
| Clanes: listado y detalle | Muestra clanes | Sí | Sin problemas conocidos | Mantener | Baja |
| Creación: nombre, apariencia, slots, compra | Crea brutos o planifica | Sí (unit/e2e) | Acciones reales requieren confirmación (ya existía) | Mantener | Baja |
| Ejecuciones: detalle, reintentar, cancelar | Gestiona cola de jobs | Sí | Sin cambios | Mantener | Baja |
| Registros / auditoría | Visor de logs y auditoría | Sí | — | Mantener | Baja |
| Sistema: estado, backups, diagnóstico | Salud del panel/servicio | Sí | — | Mantener | Baja |
| En vivo | SSE de actividad del bot | Sí | — | Reutiliza cliente SSE con backoff; sin cambios funcionales | Baja |

## 6. Hallazgos corregidos en esta entrega (resumen)

1. **Alta** — Inscripción a torneo sin interruptor en Normal: causa raíz en el registro (`automation` solo Avanzado) y en la falta de una lista única de pasos. Corregido con `src/automation-steps.ts` → `/automation.js`, `/api/meta`, `/api/config`, `ui-registry.js` y bloque en Automatización Normal.
2. **Alta** — El cliente SSE no se reanudaba ni aplicaba backoff; ahora ambos flujos usan `createSseClient` y `/api/events` emite `id:` con buffer de reanudación.
3. **Alta** — Ficha de bruto sin refresco automático ni frescura visible; ahora refresco por TTL, perezoso al abrir y insignia «Leído hace X».
4. **Alta** — Botones «Sincronizar» en Normal; ahora solo Avanzado.
5. **Media** — Tarjeta de torneo duplicada en Ajustes Normal; retirada.
6. **Media** — Ternario duplicado en notificaciones; corregido.
7. **Media** — La firma de la lista de brutos no cambiaba al actualizar datos; ampliada con frescura y última lectura.

## 7. Pendiente (documentado, no corregido)

- Scheduler: bloquear doble envío del formulario durante la petición (Baja).
- Guardado Normal: si falla el scheduler después de guardar la config, el estado queda parcial (Baja).
- «Inscribir» manual en la ficha sin confirmación (Baja).
- Textos del sitio en inglés (`lang=en`): no se pudo cambiar el idioma real; las descripciones se traducen por catálogo y el resto queda como «unknown» cuando no hay texto (no bloquea).

## 8. Verificación real (solo lectura, `sdaadsdasf123`)

Script `scripts/verify-freshness-real.mjs` (sin combates, inscripciones reales, mejoras ni gastos):

- Panel `labruta-web` activo y HTTP 200 tras desplegar la nueva versión.
- Interruptores presentes y activos por defecto (`autoSync`, `runFights`, `runLevelUp`, `autoTournamentRegister`); guardar un TTL temporal de 30 s por `POST /api/config` respondió 200 y se reflejó en `/api/overview`; al terminar se restauró `SYNC_TTL_SECONDS=600`.
- Al abrir la ficha sin pulsar ningún botón, el refresco automático (perezoso + TTL) releyó el sitio con Playwright y actualizó `build.updatedAt` de `2026-12-23T14:23:25.996Z` a `2026-12-23T14:28:38.987Z`, con `freshness.syncing` visible mientras tanto. Armas/habilidades leídas: Treat, Agility, Sai, Lightning Bolt, Speed, Knife.
- Las combinaciones de interruptores (solo torneo, solo combates, todo y nada) se verificaron en DRY_RUN contra el sitio simulado en `tests/integration.test.mjs`; el estado real de la cuenta no se modificó.

## 9. Capturas

- Antes: `docs/screenshots/06-automatizacion.png` (Automatización solo en Avanzado), `docs/screenshots/02-brute-detalle.png` y `docs/screenshots/10-movil-brutos.png` (ficha sin insignia de frescura y con botón de sincronizar en Normal).
- Después (panel real, solo lectura): `docs/screenshots/after-automatizacion-normal-escritorio.png`, `after-automatizacion-normal-movil.png`, `after-ficha-normal-escritorio.png`, `after-ficha-normal-movil.png`, `after-automatizacion-avanzado-escritorio.png`.
