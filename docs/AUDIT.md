# Auditoría de La Bruta (bot + panel web)

Fecha: 2026-12-20. Alcance: `src/`, `web/`, `scripts/`, `config/`, tests y despliegue en la VM.
Estado de partida verificado: `npm run typecheck`, `npm run build` y `npm test` (53/53) en verde antes de tocar nada.

Severidad: **Crítica** (compromete credenciales o control total), **Alta** (impacto directo de seguridad/robustez),
**Media** (degrada operación o funcionalidad), **Baja** (deuda o mejora).

## 1. Seguridad y acceso

| ID | Sev. | Hallazgo | Impacto |
|---|---|---|---|
| S1 | Crítica | El token `WEB_ADMIN_TOKEN` se guarda en `localStorage`/`sessionStorage` y se envía en la cabecera `X-Admin-Token` en cada petición (`web/auth-store.js`, `web/app.js`). | Un XSS o una extensión del navegador exfiltra el token maestro. No hay cookie HttpOnly ni sesión de servidor. |
| S2 | Alta | No hay protección CSRF ni comprobación de `Origin` en los POST/PUT/DELETE. | Cualquier petición same-origin (o navegador con la cabecera filtrada) puede lanzar acciones reales. |
| S3 | Alta | Sin límite de intentos ni bloqueo temporal en el login; el endpoint de acciones permite fuerza bruta ilimitada del token. | Fuerza bruta del único factor de autenticación. |
| S4 | Alta | El panel solo habla HTTP y las cabeceras de seguridad son parciales (sin HSTS, Permissions-Policy, COOP/CORP; CSP solo en estáticos). | Tráfico y cookie expuestos en tránsito; superficie de ataque mayor. |
| S5 | Alta | No existe registro de auditoría: no se sabe quién hizo qué ni cuándo. | Sin trazabilidad de acciones reales (ejecuciones, cambios de configuración, borrados). |
| S6 | Media | Rotar `WEB_ADMIN_TOKEN` exige editar `.env` por SSH y reiniciar el servicio; no invalida sesiones existentes. | Rotación lenta y con ventana de exposición. |
| S7 | Media | El cuerpo JSON se castea con `as Record<string, unknown>` sin validar tipo: `null`, arrays o tipos inesperados provocan errores 500 o lógica incorrecta. | Respuestas 500 y validación débil. |
| S8 | Media | No hay límite de tasa en endpoints caros (`sync`, `levelup-*`, `webhook/test`, `run`): se pueden lanzar en ráfaga contra el juego o el webhook. | Abuso accidental o bloqueo del sitio externo. |
| S9 | Baja | `/api/health` no informa versión ni estado; no existe `/metrics`. | Monitorización pobre. |
| S10 | Baja | Los errores del servidor muestran `err.message` en algunos flujos sin sanear; no se redactan detalles. | Posible fuga de rutas o detalles internos. |

## 2. Robustez y operación

| ID | Sev. | Hallazgo | Impacto |
|---|---|---|---|
| R1 | Alta | El historial de trabajos (`activeJob`/`lastJob`) vive solo en memoria del proceso; un reinicio pierde ejecuciones y su resultado. | Sin trazabilidad de ejecuciones; no hay reintentos controlados. |
| R2 | Alta | `startJob` usa `stdio: 'ignore'`; no se captura salida ni resumen, y los workers de level-up/sync no pasan por cola ni historial. | No se puede saber cómo terminó una ejecución ni recuperar su resumen. |
| R3 | Media | Los workers de sincronización y level-up compiten por el lock sin reserva previa en el servidor (dos peticiones simultáneas fallan de forma poco clara). | Errores 409 confusos y carreras. |
| R4 | Media | El estado del timer de usuario se consulta sin `XDG_RUNTIME_DIR`/bus de usuario; en el servicio de sistema suele aparecer como no disponible. | El panel no refleja el scheduler real. |
| R5 | Media | Sin SSE: el cliente hace polling cada 4 s de todo (overview, cuentas, logs); los logs se releen enteros. | Latencia, carga innecesaria y peor experiencia en vivo. |
| R6 | Media | Sin copias de seguridad de `state.json`/`accounts.json`; la rotación de logs solo cubre el log del bot. | Pérdida de datos ante corrupción o error humano. |
| R7 | Media | No hay página de salud del sistema (disco, RAM, sesión, lock, timer, versión). | Incidencias difíciles de diagnosticar desde el panel. |
| R8 | Media | `readLock()` trata un lockfile vacío como huérfano y el servidor no comprueba si el PID es realmente un proceso del bot. | Posible doble ejecución si otro proceso reutiliza el PID (baja probabilidad). |
| R9 | Baja | Sin `requestTimeout`, `headersTimeout` ni límite de cabeceras en el servidor HTTP. | Superficie para conexiones lentas o abuso. |
| R10 | Baja | El apagado del servidor solo mata el hijo activo; no cierra clientes SSE ni espera al hijo. | Reinicios con procesos huérfanos o cortes abruptos. |

## 3. Huecos funcionales

| ID | Sev. | Hallazgo | Impacto |
|---|---|---|---|
| F1 | Alta | Renovar la sesión de EternalTwin exige SSH + `npm run login` en la VM; no hay flujo guiado desde el panel ni aviso de caducidad más allá de la última sincronización. | El usuario depende de SSH para operar. |
| F2 | Alta | Multi-cuenta incompleto: las cuentas no se pueden excluir, no tienen límites ni horario propio, y el bot siempre ejecuta todos los brutos con el perfil principal. `applyBrutePolicy` no conoce cuentas excluidas. | El "multi-cuenta" no es real. |
| F3 | Alta | No hay vista de detalle por bruto ni historial de combates: `state.json` no guarda rival, resultado ni XP por combate; no hay evolución de nivel, torneos ni mejoras por bruto. | El panel no explica qué pasó con cada bruto. |
| F4 | Alta | Scheduler no editable desde el panel: hora y días exigen editar unidades a mano; no se puede activar/desactivar el timer ni crear timers por cuenta. | Automatización solo por SSH. |
| F5 | Media | Sin cola de ejecuciones, historial persistente ni reintento controlado. | Ejecuciones fallidas se pierden. |
| F6 | Media | Notificaciones no configurables por evento; la prueba de webhook no da duración ni detalle del error. | Ruido o silencios no deseados. |
| F7 | Media | El panel no ofrece backups ni auditoría; el usuario no puede rotar el token. | Operación manual. |
| F8 | Media | Sin asistente de primera configuración ni estado inicial guiado. | Curva de entrada alta. |

## 4. UX y accesibilidad del panel

| ID | Sev. | Hallazgo | Impacto |
|---|---|---|---|
| U1 | Media | Tema único oscuro; tokens de color parciales; sin modo claro. | Preferencia del usuario ignorada; contraste no verificado en claro. |
| U2 | Media | Sin iconos (solo texto), sin skeleton loaders (textos "Cargando…"), toasts sin jerarquía visual clara. | Percepción de producto inacabado. |
| U3 | Media | Tablas sin orden, filtro ni paginación (brutos, historial, ejecuciones, logs): crecen sin límite y son difíciles de leer. | Mala usabilidad con datos reales. |
| U4 | Media | Sin gráficos de victorias/derrotas ni XP por día. | Falta de visión temporal. |
| U5 | Media | Modal sin trampa de foco, sin `aria-describedby` y sin restaurar foco; sin enlace "saltar al contenido"; `aria-current` ausente en la navegación; contraste de texto atenuado justo en el límite. | Accesibilidad insuficiente (teclado y lectores de pantalla). |
| U6 | Baja | El login no informa de bloqueo temporal ni de intentos restantes; el botón «Cerrar sesión» no notifica al servidor (no existe sesión). | Mala realimentación en errores. |
| U7 | Baja | Actualización por polling (4 s) sin indicador de conexión en vivo. | Sensación de lentitud y estados obsoletos. |

## 5. Calidad e ingeniería

| ID | Sev. | Hallazgo | Impacto |
|---|---|---|---|
| Q1 | Alta | Cero tests de API/seguridad del panel (auth, CSRF, rate limit, cabeceras) y cero tests e2e del panel. | Regresiones probables en la capa más sensible. |
| Q2 | Media | Sin ESLint, Prettier ni CI. | Estilo y errores no automatizados. |
| Q3 | Media | Sin repositorio git, sin commits convencionales ni CHANGELOG. | Sin historial ni trazabilidad de cambios. |
| Q4 | Media | Sin scripts `install.sh`/`update.sh` idempotentes; el README describe el acceso con `X-Admin-Token` y no cubre arquitectura, API nueva ni runbook. | Despliegue y recuperación manual y frágil. |
| Q5 | Baja | El servidor es un único archivo de ~1150 líneas con responsabilidades mezcladas. | Difícil de mantener y probar. |

## 6. Plan de implementación por prioridad

1. **P0 – Seguridad:** sesiones en servidor con cookie `HttpOnly` + `SameSite=Strict` (+ `Secure` en HTTPS),
   CSRF por token de sesión, rate limiting y bloqueo temporal, rotación de token, log de auditoría,
   cabeceras completas, HTTPS con proxy inverso (nginx + certificado autofirmado) y validación estricta de cuerpos.
2. **P1 – Robustez:** cola de trabajos persistente con historial y reintento, SSE para estado/logs/eventos,
   `/api/health` completo y `/metrics`, backups automáticos, salud del sistema, validación y cierres limpios.
3. **P2 – Funcionalidad:** login guiado desde el panel (navegador remoto con captura y control, sin guardar
   contraseña), multi-cuenta real (cuentas excluidas, límites y horario por cuenta, ejecución `--account`),
   editor del scheduler con timers systemd por cuenta, vista de detalle por bruto con historial de combates,
   notificaciones por evento y prueba de webhook detallada.
4. **P3 – Panel:** rediseño con sistema de diseño (tokens, tipografía, espaciado), modo claro/oscuro,
   iconos SVG, skeletons, toasts, confirmaciones, tablas ordenables/filtrables/paginadas, gráficos SVG,
   onboarding, accesibilidad y responsive.
5. **P4 – Calidad:** tests de API/seguridad y e2e con Playwright, ESLint + Prettier + CI, git con commits
   convencionales y CHANGELOG, `install.sh`/`update.sh`, runbook y README actualizados.

Las decisiones y el resultado de cada punto se documentan en el `CHANGELOG.md` y en el README (sección 16).

## Actualización 2026-12-23 (versión 1.9.0)

Alcance: torneos con historial, rangos, estrategia `priority`, ficha de bruto
con personaje y rediseño de UI. Sin cambios en `.env` real ni credenciales.

| Área | Estado | Notas |
| --- | --- | --- |
| Restricción Playwright | Cumple | La lectura de torneos y la captura del personaje usan Playwright y solo DOM/elemento oficial; `tests/restriction.test.mjs` sigue en verde y el screenshot se hace con `locator.screenshot`. |
| Privacidad del retrato | Cumple | PNG en `data/portraits/` (fuera de git), retención 30 días, máximo 8 MB; no se copian assets del juego al repositorio. |
| Datos no verificables | Cumple | Rango, victorias de torneo y opciones no validadas quedan `unknown`; `priority` pausa con `paused_level_up` en vez de adivinar; un resultado verificado no se degrada. |
| Reinicio por ascenso | Corregido | Un nivel que vuelve a 1 con rango menor se registra como `rank_up` verificado (o `ascend`/`level_reset_unknown`), no como error de ejecución. |
| Robustez del panel | Mejorada | `el.sections` de `app.js` incluye `ranks`; tests e2e cubren la vista. El mock de pruebas libera sockets keep-alive y no retiene el runner. |
| Seguridad | Sin cambios | No hay tokens en el frontend ni credenciales en disco; el retrato se sirve autenticado con `Cache-Control: private`. |
| Deuda pendiente | Abierta | Selectores exactos del historial/rango en producción (hoy tolerantes por texto), ascensiones no automatizadas, torneos globales/otros no automatizados; `docs/tournaments.md` y `docs/ranks.md` lo documentan. |
