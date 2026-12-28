# My Brute Bot (EternalTwin)

Bot semi/totalmente automatizado para el cliente web de **My Brute** en EternalTwin (`https://mybrute.eternaltwin.org/`), escrito en **TypeScript estricto + Playwright (Chromium)**.

> ⚠️ **Advertencia importante (léela antes de usar)**
> Los Términos de Servicio de My Brute / EternalTwin prohíben expresamente el uso de bots y las multicuentas: *"Using bots or any automated means to play the game is strictly prohibited"* (`https://mybrute.eternaltwin.org/terms`). Este proyecto es material educativo/técnico para automatizar **tu propia cuenta** de forma moderada; aun así, **puede provocar el baneo permanente de tu cuenta**. No incluye evasión de CAPTCHA, stealth, spoofing de huellas, granjas multi-cuenta ni llamadas directas a la API. Si usas el bot, es bajo tu responsabilidad y respetando las reglas del servicio.

---

## 1. Qué hace y qué no hace

**Sí hace**

- Reutiliza un **perfil persistente de Chromium** (`USER_DATA_DIR`) para conservar la sesión OAuth de EternalTwin. Nunca guarda usuario/contraseña.
- Detecta si la sesión está activa. Si no lo está:
  - con `--headed`, inicia el flujo de login y **espera** a que una persona lo complete (incluido 2FA/CAPTCHA);
  - en headless, se **pausa** con `paused_auth`, registra el incidente y notifica.
- Distingue tres pausas distintas entre sí: sesión caducada (`paused_auth`), captcha/2FA (`paused_challenge`) y subida de nivel pendiente (`paused_level_up`).
- Descubre los brutos de la cuenta en `/hall` y los procesa de forma idempotente:
  - lee en la celda cuántos combates quedan hoy, nivel, level-up pendiente y estado del torneo;
  - **gestiona LEVEL UP!** si la celda muestra `<button>Level up!</button>`, antes de combatir o cuando aparece tras un combate, según `LEVEL_UP_STRATEGY` (por defecto `manual`: no pulsa nada y pausa ese bruto con `paused_level_up`);
  - combate en la Arena solo entre los oponentes que el servidor ofrece en ese momento, con criterio configurable (`first`, `random`, `lowest-level`, `highest-level`);
  - registra al bruto en el **torneo diario** (inscripción manual) si la celda muestra el aviso, sin marcar como error una inscripción ya existente (`tournament_already_registered_state` / `tournament_already_registered_ui`);
  - evita repetir tareas ya hechas en el día (estado por fecha UTC + estado real del servidor).
- Persiste todo en `data/state.json` (escritura atómica): brutos, combates diarios, torneos, victorias/derrotas, XP ganada, nivel visible, historial de subidas de nivel, timestamps y errores.
- Control de ritmo: delays aleatorios (`MIN_DELAY_MS`–`MAX_DELAY_MS`), ventana horaria, `MAX_ACTIONS_PER_RUN`, tope opcional de combates por bruto/día.
- Resiliencia: backoff exponencial **solo en lecturas/navegación** con fallos transitorios; selectores con múltiples fallbacks en `src/selectors.ts`; nunca reintenta a ciegas un combate, una inscripción o una subida de nivel ya enviados.
- `DRY_RUN`: navega, valida selectores, elige oponente, registra qué haría con LEVEL UP! pendiente (`dry_run_would_level_up`) y no pulsa "Fight"/"Validate"/inscribir ni modifica el estado.
- Observabilidad: logs JSONL (consola + archivo rotativo por tamaño) con timestamp y `runId`, resumen final por ejecución y webhooks opcionales (Discord, Slack, JSON genérico o Telegram) con reintentos y backoff.
- Ejecución programada: `npm run scheduled` aplica un **jitter** aleatorio y lanza el bot compilado; el lockfile interno evita solapes. Hay ejemplos de cron y systemd timer.
- Cierre limpio del navegador y del lock en `SIGINT`/`SIGTERM`.

**No hace (por diseño)**

- No resuelve CAPTCHA ni 2FA: los detecta, registra, notifica y espera o pausa (`paused_challenge`).
- No elige recompensas de nivel por defecto (`LEVEL_UP_STRATEGY=manual`): las estrategias automáticas (`first`, `cheapest`, `heuristic`, `smart`, `priority`, `webhook`) son opt-in. `smart` solo elige cuando los datos están verificados y la confianza supera `LEVEL_UP_MIN_CONFIDENCE`; si faltan datos o la confianza es baja, pausa ese bruto con `paused_level_up` y avisa por webhook. `LEVEL_UP_RECOMMEND_ONLY=true` calcula y guarda la recomendación sin pulsar nada. Ver sección 7.1.
- No reclama recompensas de torneos/rondas: la inscripción diaria es la acción disponible en la celda; las rondas y recompensas las gestiona el servidor.
- No usa la API directamente ni hace scraping fuera de la UI: pulsa en la interfaz y **observa de forma pasiva** la respuesta que el propio frontend recibe (`PATCH /api/fight` —el bot acepta también `POST`—, `PATCH /api/tournament/:name/register`, `GET /api/brute/:name/level-up-choices`, `PATCH /api/brute/:name/level-up`) para confirmar el resultado.
- No hace bypass de límites: si no quedan combates, no recarga la Arena para obtener otros oponentes.

---

## 2. Estructura del proyecto

```text
mybrute-bot/
├── src/
│   ├── index.ts          # CLI (--dry-run, --headed, --brute=<id>), señales, resumen legible
│   ├── config.ts         # Validación de entorno con Zod + overrides de CLI
│   ├── selectors.ts      # Diccionario de selectores con fallbacks + timeouts de sondeo
│   ├── parsing.ts        # Parseo de textos EN/ES y clasificación de alertas
│   ├── http.ts           # Observación pasiva de respuestas API y mapeo de errores HTTP
│   ├── browser.ts        # Perfil persistente Chromium, goto con reintentos, cierre
│   ├── pages/
│   │   ├── auth.ts       # Detección de sesión y login manual asistido
│   │   ├── hall.ts       # Descubrimiento de brutos en /hall
│   │   ├── cell.ts       # Celda: estado, Arena, inscripción al torneo
│   │   ├── arena.ts      # Oponentes, elección y combate (versus opcional)
│   │   ├── levelup.ts    # Pantalla LEVEL UP!: opciones, Validate y confirmación
│   │   └── create.ts     # Creación de brutos: portada, Validate, Lock appearance y PUT /api/brute
│   ├── levelup.ts        # Estrategias puras: first, cheapest, heuristic, webhook
│   ├── levelup-smart.ts  # Motor de decisión "smart": puntuación, confianza y auditoría
│   ├── creation.ts       # Lógica pura: nombres, decisión de compra de slot y estado de creación
│   ├── data/             # Tablas del juego versionadas + perfiles de build (Zod); creation-rules.ts
│   ├── bot.ts            # Máquina de estados y contadores del resumen
│   ├── storage.ts        # Estado JSON atómico, deduplicación diaria, lock, historial level-up
│   ├── accounts.ts       # Cuentas del juego, preferencias por cuenta/bruto y sincronización
│   ├── logger.ts         # Logs JSONL + rotación
│   ├── notifier.ts       # Webhooks Discord/Slack/genérico/Telegram (+ reintentos)
│   ├── webhook.ts        # POST JSON con reintentos y backoff exponencial + jitter
│   ├── errors.ts         # Errores tipados
│   ├── types.ts          # Tipos del resumen de ejecución
│   ├── ui.ts             # Helpers de locators, esperas cooperativas, retry/backoff
│   └── web/
│       ├── server.ts     # Panel web: API + estáticos + auth por WEB_ADMIN_TOKEN
│       ├── levelup-worker.ts # Worker de LEVEL UP! para el panel (reutiliza páginas y lock)
│       ├── creation-worker.ts # Worker de creación de brutos y compra de slots para el panel
│       ├── account-worker.ts # Worker de sincronización de cuentas (sesión + brutos)
│       └── webhook-test.ts   # Worker de prueba de webhook (sin exponer URL/token)
├── web/
│   ├── index.html        # Panel web (SPA oscura, sin bundler)
│   ├── styles.css
│   ├── auth-store.js     # Token del panel: «Recordarme» (localStorage) y cierre de sesión
│   └── app.js
├── scripts/
│   └── run-scheduled.mjs # Runner programado: jitter + lanza dist/index.js
├── tests/
│   ├── fixtures/         # Respuestas reales anonimizadas (fight, level-up, celda)
│   ├── helpers/          # Sitio simulado local y config aislada
│   ├── fixtures.test.mjs # Parseo de fixtures (PATCH /api/fight, levelUpPending, fights_left_unknown)
│   ├── levelup.test.mjs  # Estrategias de level-up
│   ├── creation.test.mjs # Reglas, nombres, decisión de compra de slots y reservas
│   ├── creation-integration.test.mjs # CLI completa: creación y compra contra el sitio local
│   ├── notifier.test.mjs # Destinos, cuerpos, reintentos y DRY_RUN
│   └── integration.test.mjs # CLI completa contra el sitio local (Chromium headless)
├── config/
│   ├── cron.example
│   └── systemd/mybrute-bot.{service,timer}.example, labruta-web.service.example
├── data/                 # Ignorado por git: perfil, state.json, lock (.gitkeep incluido)
├── logs/                 # Se crea al ejecutar; ignorado por git
├── .env.example
├── .gitignore
├── package.json
├── package-lock.json
├── tsconfig.json
└── README.md
```

### Máquina de estados (`src/bot.ts`)

```text
init ──► authCheck ──► discoverBrutes ──► runDailyLoop ──► tournamentLoop ──► summary ──► cleanup
  │            │                │                │                 │
  └─ ventana horaria fuera → skipped_window      └─ pausa global (sesión, captcha/2FA, 429, HTTP, selector)
                                                   → handleRunError → summary → cleanup
```

- `init`: valida ventana horaria, adquiere lock, carga estado, lanza Chromium.
- `authCheck`: detecta sesión; login manual asistido si `--headed`.
- `discoverBrutes`: `/hall` → nombres reales desde la URL `/:bruteName/cell`.
- `runDailyLoop`: por bruto, lee la celda, resuelve el level-up pendiente si la estrategia lo permite y combate en la Arena hasta agotar combates/límites. Si tras un combate aparece un level-up, lo gestiona y vuelve a la celda para seguir con los combates desbloqueados.
- `tournamentLoop`: por bruto, inscribe en el torneo diario si procede (dedupe por estado y UI).
- `summary`: agrega contadores, fija `paused_level_up` si alguna subida quedó pendiente/fallida, escribe `run_summary`, guarda el resumen en `state.json` (salvo `DRY_RUN`) y envía la notificación de cierre (`run_completed` o `paused_level_up`).
- `cleanup`: cierra Chromium y libera el lock (también en error, aborto o pausa).

Estados de salida: `completed`, `completed_with_errors`, `skipped_window`, `paused_locked`, `paused_auth`, `paused_challenge`, `paused_level_up`, `paused_rate_limit`, `paused_http`, `paused_selector`, `failed`, `aborted`.

---

## 3. Requisitos

- **Node.js 22 o superior** (recomendado Node 24 LTS) y npm.
- **Chromium de Playwright** (`npx playwright install chromium`).
- Linux: si faltan librerías del sistema, `npx playwright install --with-deps chromium` (usa `sudo`; en la VM `builder` tiene sudo sin contraseña).
- Una cuenta de EternalTwin con acceso a My Brute. El **idioma de la interfaz** debe ser **inglés o español** (los textos de `selectors.ts` cubren ambos). Si usas otro idioma, cámbialo en los ajustes del juego o añade tus regex en `src/selectors.ts`.

---

## 4. Instalación paso a paso

### 4.1 En la VM Ubuntu (`builder@127.0.0.1 -p 2222`)

Desde tu equipo local, copia la carpeta del proyecto a la VM (ejemplo con `scp`/`tar`; también puedes clonar/copiar de otra forma):

```bash
# En la VM (si aún no tienes Node):
#   ~/.local/opt/node/bin/node ya está instalado en esta VM (v24).
# Añade Node al PATH en cada sesión o en ~/.bashrc:
export PATH="$HOME/.local/opt/node/bin:$PATH"

cd ~/mybrute-bot
npm install
npx playwright install chromium
# Si Chromium no arranca por librerías faltantes:
#   npx playwright install --with-deps chromium

npm run typecheck
npm run build
npm test
```

### 4.2 En tu máquina local (Windows/macOS/Linux)

```bash
cd mybrute-bot
npm install
npx playwright install chromium
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env
npm run typecheck
npm run build
npm test
```

> En Windows, ejecuta los comandos en Git Bash o PowerShell. El perfil del navegador se guarda por defecto en `./data/browser-profile` (ignorado por git).

---

## 5. Configuración (`.env`)

Copia `.env.example` a `.env` y ajusta lo necesario. Todas las variables se validan con Zod al arrancar; un valor inválido sale con código `2` y un mensaje claro.

| Variable | Default | Descripción |
|---|---|---|
| `BASE_URL` | `https://mybrute.eternaltwin.org` | URL del sitio. |
| `HEADLESS` | `true` | `false` = ventana visible (login manual). `--headed` lo fuerza a `false`. |
| `DRY_RUN` | `false` | `true` = simulación sin acciones. `--dry-run` lo fuerza. |
| `USER_DATA_DIR` | `./data/browser-profile` | Perfil persistente de Chromium. Fuera de git. |
| `STATE_FILE` | `./data/state.json` | Estado JSON. |
| `ACCOUNTS_FILE` | `accounts.json` junto a `STATE_FILE` | Cuentas del juego, estado de sesión y preferencias del panel (sin credenciales). |
| `LOCK_FILE` | `./data/bot.lock` | Lock de instancia única. |
| `GAME_TIMEZONE` | `UTC` | Zona para fecha de juego y ventana. El juego reinicia a medianoche UTC. |
| `TIME_WINDOW_START` / `TIME_WINDOW_END` | `00:00` / `23:59` | Ventana inclusiva `HH:MM`; si inicio > fin cruza medianoche. |
| `MIN_DELAY_MS` / `MAX_DELAY_MS` | `1200` / `4000` | Jitter entre acciones reales. |
| `MAX_ACTIONS_PER_RUN` | `20` | Tope de acciones reales (subidas de nivel intentadas + combates intentados + inscripciones intentadas) o simuladas en dry-run. |
| `MAX_FIGHTS_PER_BRUTE_PER_DAY` | `0` | Tope extra por bruto/día; `0` = solo límite del servidor (6/día, 8 con regeneración). |
| `TOURNAMENTS_ENABLED` | `true` | Inscripción al torneo diario. |
| `OPPONENT_STRATEGY` | `first` | `first`, `random`, `lowest-level`, `highest-level` (solo entre los oponentes ofrecidos). |
| `LEVEL_UP_STRATEGY` | `manual` | `manual`, `first`, `cheapest`, `heuristic`, `smart`, `priority`, `webhook`. Ver sección 7.1 y 23. |
| `LEVEL_UP_RECOMMEND_ONLY` | `false` | Con `smart`: calcula y guarda la recomendación **sin pulsar Validate** (modo recomendación; válido también con `DRY_RUN=true`). |
| `LEVEL_UP_MIN_CONFIDENCE` | `5` | Con `smart`: diferencia mínima en puntos entre la mejor y la segunda opción. Si es menor (o faltan datos), el bruto se pausa (`paused_level_up`) y se notifica. `0` desactiva el umbral (los datos desconocidos siguen bloqueando). |
| `LEVEL_UP_MAX_CHAINED` | `3` | Máximo de subidas de nivel encadenadas por bruto y ejecución (1-10). |
| `LEVEL_UP_WEBHOOK_URL` | vacío | Solo con estrategia `webhook`: URL que recibe la petición de decisión. Obligatoria si `LEVEL_UP_STRATEGY=webhook`. |
| `LEVEL_UP_WEBHOOK_TOKEN` | vacío | Opcional: se envía como `Authorization: Bearer <token>` al webhook de level-up. |
| `NAV_TIMEOUT_MS` | `30000` | Timeout de navegación. |
| `ACTION_TIMEOUT_MS` | `10000` | Timeout de clics/cambios de UI. |
| `CONTENT_TIMEOUT_MS` | `20000` | Espera de carga de tarjetas/celda/opciones de level-up. |
| `AUTH_TIMEOUT_MS` | `15000` | Espera para decidir el estado de sesión. |
| `FIGHT_TIMEOUT_MS` | `30000` | Espera de la respuesta `PATCH /api/fight`. |
| `LOGIN_TIMEOUT_MS` | `300000` | Espera máxima del login manual con `--headed`. |
| `MAX_TRANSIENT_RETRIES` | `2` | Reintentos de lecturas/navegación. |
| `RETRY_BASE_DELAY_MS` / `RETRY_MAX_DELAY_MS` | `1000` / `15000` | Backoff exponencial con jitter (mínimos `50` / `100`). |
| `LOG_DIR` / `LOG_LEVEL` | `./logs` / `info` | Logs JSONL; `debug`, `info`, `warn`, `error`. |
| `LOG_MAX_SIZE_MB` / `LOG_MAX_FILES` | `5` / `5` | Rotación por tamaño y copias conservadas. |
| `WEBHOOK_URL` | vacío | Webhook Discord (`discord.com`/`discordapp.com`), Slack (`hooks.slack.com`) o JSON genérico. |
| `WEBHOOK_MAX_RETRIES` | `2` | Reintentos de webhook en fallos transitorios (red/timeout/429/5xx). |
| `WEBHOOK_RETRY_BASE_DELAY_MS` / `WEBHOOK_RETRY_MAX_DELAY_MS` | `500` / `5000` | Backoff exponencial con jitter (mínimos `50` / `100`). |
| `WEBHOOK_TIMEOUT_MS` | `8000` | Timeout por intento de webhook. |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | vacío | Alternativa Telegram. |
| `SCHEDULE_JITTER_MAX_SECONDS` | `300` | Solo para `npm run scheduled`: retardo aleatorio máximo en segundos (0–7200; `0` = sin jitter). |
| `WEB_HOST` | `127.0.0.1` | Interfaz de escucha del panel web (`127.0.0.1` = solo local; usa túnel SSH). |
| `WEB_PORT` | `3000` | Puerto del panel web (1024–65535). |
| `WEB_ADMIN_TOKEN` | vacío | Token obligatorio del panel (cabecera `X-Admin-Token`). Sin él, el servidor sale con código `2`. Genera con `openssl rand -hex 24`. |

**Secretos:** solo en `.env` (ignorado por git). Los logs redactan claves que contengan `token`, `secret`, `password`, `cookie`, `authorization` o `webhook`. La sesión vive en `data/browser-profile` (ignorado por git, permisos `0700` en Linux). El bot no guarda usuario, contraseña ni tokens en `state.json`.

---

## 6. Primer login manual (guardar sesión)

El bot **no pide ni escribe credenciales**. El login es el OAuth de EternalTwin y lo completas tú en la ventana del navegador:

```bash
# En la carpeta del proyecto (headless=false + dry-run)
npm run login
# Equivale a: npm run daily -- --headed --dry-run
```

1. Se abre Chromium con el perfil `data/browser-profile`.
2. En la barra superior pulsa **Log in** (o **Connect**). El bot ya pulsa el botón por ti y te lleva a EternalTwin.
3. Completa usuario/contraseña y, si aplica, 2FA/CAPTCHA **manualmente**. El bot solo detecta el paso y lo registra; nunca lo resuelve.
4. Al volver a My Brute verás la interfaz autenticada. El bot detecta la sesión, la guarda en el perfil, descubre tus brutos y hace un **DRY_RUN** (elige oponente y enseña el plan sin enviar nada).
5. Cierra la ventana o espera a que termine. La sesión queda persistida para futuras ejecuciones headless.

Verificación rápida: ejecuta `npm run dry-run` (headless). Si la sesión se guardó, debe detectar la sesión y listar tus brutos; si no, saldrá con código `3` y `AUTH_REQUIRED` (pausa `paused_auth`).

> La sesión OAuth caduca o puede invalidarse (logout, cambio de contraseña, limpieza de cookies). En headless el bot se pausará con `paused_auth` (evento webhook `paused_auth`) y notificará; repite `npm run login` para renovarla.

---

## 7. Ejecución local

```bash
# Simulación (no envía combates ni mejoras, no inscribe, no modifica state.json, no notifica)
npm run dry-run
npm run dry-run -- --brute=MiBruto

# Simulación con navegador visible
npm run daily -- --headed --dry-run

# Ejecución real acotada a un bruto
npm run daily -- --brute=MiBruto

# Ejecución real completa (compilada)
npm run build
npm start
npm start -- --brute=MiBruto

# Ejecución programada (jitter + lockfile interno)
npm run scheduled
```

- `--brute=<id>`: el "ID" en esta web es el **nombre del bruto** que aparece en la URL `/:bruteName/cell` (los nombres son únicos en el juego). La comparación no distingue mayúsculas.
- Flags: `--dry-run`, `--headed`, `--brute=<id>`, `--help`.
- Códigos de salida: `0` OK / con errores por bruto / fuera de ventana; `1` fallo inesperado o de almacenamiento; `2` configuración/argumentos; `3` pausa por sesión (`paused_auth`), captcha/2FA (`paused_challenge`) o nivel pendiente (`paused_level_up`); `4` lock, 429, HTTP inesperado o selector; `130` cancelado.
- `SIGINT`/`SIGTERM` (Ctrl+C): aborta la espera en curso, cierra Chromium y libera el lock. Una segunda señal fuerza la salida.

### Qué hace exactamente en un combate

1. Abre `/:bruto/cell` y lee "You have N fights left today" / "You have one fight left today", nivel, enlace `arena`, botón/enlace `level-up` y estado del torneo.
2. Si hay `Level up!` pendiente, lo gestiona antes de combatir (sección 7.1).
3. Pulsa el enlace **Arena** (`a[href$="/arena"]`). Si la Arena redirige a la celda, no quedan combates.
4. Detecta las tarjetas de oponente (divs con `background-image` que contiene `brute-bg`), elige según `OPPONENT_STRATEGY` y pulsa la tarjeta.
5. Si el usuario tiene activada la página **versus**, pulsa **Start fight**; si no, el frontend crea el combate directamente.
6. Captura de forma pasiva la respuesta de `PATCH /api/fight` (`{ id, xpWon, fightsLeft, victories, losses }`), la registra en el estado y vuelve a la celda. No espera la animación del combate. El resultado (`win` si `victories > 0`, `loss` si no), el marcador (`victories`/`losses`) y `xpWon` se guardan con `confirmedBy: "api"`; solo si no hubo respuesta capturada y se confirmó por la URL `/fight/:id` queda `confirmedBy: "url"`.
7. Si la respuesta 2xx no tiene la forma esperada, el combate cuenta como completado pero sin marcador inventado (`fight_response_unexpected_shape`, `outcome: "unknown"`, `confirmedBy: "url"`). Si la celda tampoco permite leer `fightsLeft`, el bucle de ese bruto se corta con `fights_left_unknown` (no se adivina ni se reintenta).
8. Repite hasta que `fightsLeft` sea 0, se alcance el tope, aparezca un level-up pendiente (que se resuelve y continúa si la estrategia lo permite) o se agote `MAX_ACTIONS_PER_RUN`.

### 7.1 Subida de nivel (LEVEL UP!)

Cuando la celda muestra `<button>Level up!</button>` (antes de combatir o tras un combate), el bot pulsa el botón, espera `/:bruto/level-up`, lee las tarjetas que tienen botón **Validate** (las opciones maxeadas no lo tienen) y las correlaciona con la respuesta pasiva de `GET /api/brute/:bruto/level-up-choices`. Después pulsa **Validate** y captura la respuesta de `PATCH /api/brute/:bruto/level-up` (`{ choiceId }` → objeto `Brute` con `level`/`xp`), relee la celda y registra:

- log `level_up_options_loaded` con las opciones y su tipo; `level_up_completed` con `choiceId`, `choiceLabel`, `choiceType`, `previousLevel`, `newLevel`, `unlockedFights`, `fightsUnlocked`, `stillPending`, `confirmedBy: "api"|"ui"`;
- en el resumen por bruto (`details[].levelUps[]`) y en `state.json` (`brutes.<bruto>.levelUps[]`, `totals.levelUpsCompleted`, `lastKnown.level`, `days[fecha].levelUpPending=false`);
- en `state.json` y el resumen: si la mejora desbloqueó combates (`unlockedFights` = combates que muestra la celda tras la subida).

Estrategias:

| Estrategia | Comportamiento |
|---|---|
| `manual` (por defecto) | No pulsa nada. Pausa los combates de ese bruto con motivo `level_up_pending` / `manual_strategy`, **sigue con los demás brutos y el torneo**, y al final el run queda en `paused_level_up` (salida `3`). |
| `first` | Elige la primera opción con botón Validate. |
| `cheapest` | Coste estimado (el juego no muestra precio): stats `0`, habilidad/arma `1`, mascota `2 + %HP` de penalización, desconocido `9`. Empate: stats con más puntos totales y mayor incremento único; si no, orden de pantalla. |
| `heuristic` | Heurística conservadora: mejora de habilidad propia (700) > arma propia (690) > mascota propia (680 − %HP) > stats (600 + fuerza 30 / agilidad 20 / velocidad 10; +3 en una stat suma 5) > habilidad nueva (500) > arma nueva (490) > mascota nueva (480 − %HP) > desconocida (0). Empate: orden de pantalla. |
| `smart` | Motor de decisión con puntuación desglosada, sinergias, rendimientos decrecientes, fase y riesgo; solo elige si la opción recomendada tiene datos verificados y la diferencia con la segunda opción es ≥ `LEVEL_UP_MIN_CONFIDENCE`. Perfil de build y pesos por bruto (`balanced`, `glass_cannon`, `tank`, `speed`, `custom`). Ver "Motor smart" abajo. |
| `webhook` | Hace `POST` a `LEVEL_UP_WEBHOOK_URL` (con `Authorization: Bearer $LEVEL_UP_WEBHOOK_TOKEN` si está definido) y body `{ source:"mybrute-bot", event:"level_up_choice_request", runId, brute, currentLevel, nextLevel, choices:[{ index, choiceId, type, label, weapon, skill, pet, stat1, stat1Value, stat2, stat2Value, upgrade, hpMalusPct }] }`. La respuesta debe ser `{ "choiceId": "..." }`, `{ "index": n }` o `{ "choice": "<label>" }`. Si no responde 2xx o la respuesta no identifica una opción válida, el bruto queda en `paused_level_up`. Usa los mismos reintentos/backoff que los webhooks de notificación. |

#### Motor smart (`LEVEL_UP_STRATEGY=smart`)

Motor puro y determinista en `src/levelup-smart.ts` (`ENGINE_VERSION = smart-1.0.0`) con tablas versionadas en `src/data/game-data.ts` (`GAME_DATA_VERSION = labrute-2026-12-21`).

- **Build del bruto**: la celda real pide `GET /api/brute/:bruto/for-hook` (armas, habilidades, mascotas y stats); el bot captura esa respuesta sin peticiones extra y, si el cuerpo no está disponible, la vuelve a pedir desde la propia página. Si no se obtiene el build (o falta `hpValue`), `dataComplete=false` y el motor no elige (`missing_build_data`).
- **Opciones**: cada `choiceId` se normaliza a `stats` (+puntos por estadística), `weapon`, `skill` o `pet`, con su efecto cuantificado desde las tablas. Si el tipo, el nombre o el efecto numérico no está en las tablas (p. ej. skills de efecto especial como `treat`), la opción queda `known=false`.
- **Puntuación**: `total = efecto·w.effect + sinergia·w.synergy + decrecientes·w.diminishing + fase·w.phase + riesgo·w.risk`, redondeada a 2 decimales.
  - *Efecto*: stats = `6 × puntos × pesoStat`; arma = daño del tier + velocidad (`(1,2 − tempo) × 4`) + alcance (`×1,5`) + rasgos (`bloqueo, evasión, desarme×0,5, combo×0,8, crítico×1,5, precisión×0,5, destreza×0,3, reversión×0,4` ×10) + `2` por tier; habilidad = modificadores de `SkillModifiers` (plano: `6 × valor × pesoStat × 0,8`; porcentaje: `45 × %` según stat, condicionado por tipo de arma si aplica); mascota = `fuerza×0,6 + agilidad×0,6 + velocidad×0,5 + vida×0,18 + daño×1,2 + combo×10 + evasión×10 + precisión×5 − %HP × vidaBruto × 0,35`. En mejoras (tier 2/3) se usa el valor marginal.
  - *Sinergia*: `Weapons Master` con armas `sharp` (+14), `Martial Arts` sin arma/mug (+12), `Bodybuilder` con `heavy` (+10), `Tamer` con mascotas (+12), stats que refuerzan la estadística dominante, defensas en perfil `tank`, arma `sharp` con `Weapons Master` (+10), etc.
  - *Rendimientos decrecientes*: penaliza subir la estadística que ya destaca sobre la media (`−(stat − media) × 2 × pesoStat`, máx. 25) y las copias repetidas (`−5 × (tier − 1)`; tope de tier 3).
  - *Fase*: nivel ≤5 prima stats (+6) y armas (+4); 6-15 prima habilidades (+4); >15 prima habilidades (+7) y mascotas (+5).
  - *Riesgo*: `−0,8 × %HP` de la mascota, `−25` si se alcanza el tope de 13 armas limitadas distintas, `−40` por opción desconocida y `−40` por build incompleto.
- **Perfiles** (`src/data/build-profiles.ts`, validados con Zod): `balanced`, `glass_cannon`, `tank`, `speed` y `custom`. Cada uno define los 5 pesos y los 4 pesos de estadística; `custom` usa los pesos guardados del bruto (si no hay, los de `balanced`). Se configuran por bruto en el panel (ficha del bruto → "Motor smart") y se guardan en `accounts.json` (`buildProfile`, `buildWeights`).
- **Desempate determinista**: mayor `total` → mayor `efecto` → mayor `sinergia` → menor `index`. Misma entrada ⇒ misma decisión.
- **Confianza**: si hay ≥2 opciones, `confianza = total(1.ª) − total(2.ª)`; con una sola opción, `total(1.ª)`. El motor pausa sin elegir si no hay opciones (`no_valid_choice`), si la recomendada no está verificada (`unknown_data`), si falta el build (`missing_build_data`) o si `confianza < LEVEL_UP_MIN_CONFIDENCE` (`low_confidence`). En esos casos registra `level_up_paused` con el desglose y notifica `paused_level_up` por webhook.
- **Modo recomendación** (`LEVEL_UP_RECOMMEND_ONLY=true`): abre la pantalla, calcula la recomendación y registra `level_up_recommendation` + `details[].levelUps[]` (`status: planned`, `recommendationOnly: true`) sin pulsar Validate ni escribir en el historial de subidas completadas. Con `DRY_RUN=true` ocurre lo mismo.
- **Auditoría**: `details[].levelUps[]` y `state.json → brutes[].levelUps[]` guardan `engineVersion`, `profile`, `confidence`, `lowConfidence`, `recommendationOnly`, `reason` y `alternatives[]` (cada opción con `index`, `choiceId`, `label`, `type`, `total`, `known`, `breakdown` y `notes`). El panel muestra la tabla de puntuación, el badge «Recomendada», botones «Aceptar recomendación»/«Elegir» y el razonamiento en el historial.
- **Evaluación por simulación**: **desactivada** (`SIMULATION_SUPPORTED = false`). El motor de combate oficial no es reproducible de forma fiable con datos verificados: faltan `BASE_FIGHTER_STATS`, las fórmulas de impacto/iniciativa/orden de turnos y varias skills de efecto especial; una simulación Monte Carlo daría números inventados y sin validar contra combates reales.
- **Límites conocidos**: las skills sin modificador numérico en `SkillModifiers` (`treat`, `thief`, `bomb`, `hammer`, `hypnosis`, `tamer`, etc.) quedan como desconocidas y bloquean la elección automática si son la mejor opción; la fórmula de daño de `getDamage.ts` se usó para valorar fuerza/armas, pero la iniciativa/velocidad y el bloqueo/evasión no están verificados (se valoran con pesos heurísticos); los valores de armas/habilidades/mascotas provienen de `Zenoo/labrute` y pueden no coincidir con el servidor de EternalTwin si cambia.

Seguridad y límites:

- `manual` es el valor por defecto; para activar una estrategia automática hay que ponerla explícitamente en `.env`.
- Si `LEVEL_UP_STRATEGY=webhook` sin `LEVEL_UP_WEBHOOK_URL`, la configuración falla con código `2`.
- Si no hay opciones con Validate, la pantalla no abre o el `PATCH` es rechazado, **no se reintenta a ciegas**: ese bruto se marca `paused_level_up` (`status: paused|failed` y `reason` en `details[].levelUps[]`), se registra `level_up_failed`/`level_up_paused` y se notifica `paused_level_up`. Los errores de sesión, rate limit o HTTP globales sí pausan todo el run como siempre.
- Un nivel puede desbloquear combates: tras confirmar, el bot vuelve a la celda y, si ya no hay level-up pendiente, continúa con los combates restantes (hasta `MAX_ACTIONS_PER_RUN`). Como máximo intenta `LEVEL_UP_MAX_CHAINED` (3 por defecto) subidas encadenadas por bruto y ejecución (`level_up_round_limit`).
- `DRY_RUN` detecta el level-up, abre la pantalla, elige según la estrategia (o consulta el webhook si es `webhook`) y registra `dry_run_would_level_up`; no pulsa Validate ni modifica nada. Con `smart` + `LEVEL_UP_RECOMMEND_ONLY=true` se registra la recomendación sin pulsar nada ni siquiera en modo real.

### Torneo diario

- En la celda, si aparece "You can register your Brute for the next tournament." / "Inscribe tu Bruto para el próximo torneo.", pulsa el botón con fondo `.../cell/tournament.webp`.
- Confirma por la respuesta `PATCH /api/tournament/:name/register` y por el texto "Brute successfully registered." / toast de éxito.
- Si el estado del día ya tiene `tournamentRegistered: true`, no se vuelve a pulsar: el resumen lo marca como omitido con `tournament_already_registered_state` y **no** como error.
- Si el panel no aparece o la celda ya muestra "Brute successfully registered.", se registra como omitido (`tournament_already_registered_ui` / `tournament_unavailable`) sin error.
- Un fallo real de la inscripción (4xx de negocio) sí queda en `details[].error` y `tournamentsFailed`.

---

## 8. Programación (cron / systemd / Task Scheduler)

El reinicio diario de combates es a **medianoche UTC**. Programa la tarea después de esa hora (ejemplo: 00:20 UTC). En cron usa `CRON_TZ=UTC` o ajusta la hora a tu zona.

Para evitar patrones fijos y solapes:

- `npm run scheduled` (`scripts/run-scheduled.mjs`) espera un retardo aleatorio entre `0` y `SCHEDULE_JITTER_MAX_SECONDS` (por defecto `300` s) y luego lanza `node dist/index.js` con los mismos argumentos y entorno. Necesita `npm run build` hecho (`dist/index.js`).
- El **lockfile interno** del bot (`LOCK_FILE`, por defecto `data/bot.lock`) impide dos ejecuciones simultáneas: la segunda sale con `paused_locked` (código `4`) sin tocar el perfil. Un lock huérfano (PID muerto) se limpia solo.
- Si la ejecución programada coincide con un fallo de red, el estado y el servidor evitan repetir combates/inscripciones ya hechos; una segunda pasada más tarde es segura.

### 8.1 Linux / VM (cron)

```bash
crontab -e
```

```cron
CRON_TZ=UTC
20 0 * * * cd /home/builder/mybrute-bot && PATH=/home/builder/.local/opt/node/bin:/usr/local/bin:/usr/bin:/bin flock -n /tmp/mybrute-bot.cron.lock npm run scheduled >> logs/cron.log 2>&1
```

- `npm run scheduled` aplica el jitter; `flock -n` es una barrera extra opcional a nivel de cron (el lock real es `data/bot.lock`).
- `logs/` debe existir antes de redirigir: `mkdir -p logs` (el bot también lo crea, pero el shell redirige antes).
- Para ejecutar como servicio de usuario, hay ejemplos systemd en `config/systemd/`:
  ```bash
  mkdir -p ~/.config/systemd/user
  cp config/systemd/mybrute-bot.service.example ~/.config/systemd/user/mybrute-bot.service
  cp config/systemd/mybrute-bot.timer.example ~/.config/systemd/user/mybrute-bot.timer
  # ajusta WorkingDirectory/PATH en el .service si es necesario
  systemctl --user daemon-reload
  systemctl --user enable --now mybrute-bot.timer
  systemctl --user list-timers mybrute-bot.timer
  ```
  (Si quieres que funcione sin sesión abierta: `loginctl enable-linger builder`.)

### 8.2 GitHub Actions (opcional, runner en la nube)

No se incluye workflow para no commitear secretos. Si lo usas, guarda el perfil de Chromium como artefacto/caché cifrado o usa un runner self-hosted; el flujo sería `npm ci`, `npx playwright install --with-deps chromium`, `npm run build`, `npm run scheduled` con `USER_DATA_DIR` y `STATE_FILE` persistentes entre ejecuciones y `WEBHOOK_URL` como secreto. Sin un perfil persistente, el bot no tiene sesión y saldrá con `paused_auth` (código `3`).

### 8.3 Windows (Programador de tareas)

1. Crea `run-daily.cmd` en la carpeta del proyecto:
   ```bat
   @echo off
   cd /d C:\ruta\mybrute-bot
   if not exist logs mkdir logs
   npm run scheduled >> logs\cron.log 2>&1
   ```
2. Programa la tarea (ajusta la hora a tu zona para que sea después de las 00:00 UTC):
   ```powershell
   schtasks /Create /TN "MyBruteBot" /SC DAILY /ST 00:20 /RL LIMITED /TR "C:\ruta\mybrute-bot\run-daily.cmd"
   ```
   O por GUI: *Programador de tareas → Crear tarea básica → Diariamente → Iniciar un programa → `run-daily.cmd`*. En las propiedades de la tarea, marca *"Ejecutar tanto si el usuario inició sesión como si no"* si quieres que corra sin sesión interactiva.
3. Usa `HEADLESS=true` en `.env` para tareas programadas. Si la sesión caduca, la tarea terminará con código `3` y (si hay webhook) te avisará con `paused_auth`; ejecuta `npm run login` manualmente en la misma cuenta de Windows para renovar el perfil.
4. Comprueba la tarea: `schtasks /Run /TN "MyBruteBot"` y revisa `logs\cron.log` y `logs\mybrute-bot.log`.

> En macOS/Linux con `launchd`/cron aplica la misma idea: `cd` al proyecto, `PATH` con Node, `npm run scheduled` y el lockfile interno.

---

## 9. Notificaciones (webhook opcional)

Configura **una** o ambas:

- **Discord:** `WEBHOOK_URL=https://discord.com/api/webhooks/...` (se detecta el host y se envía `{ "content": "..." }`).
- **Slack:** `WEBHOOK_URL=https://hooks.slack.com/services/...` (se envía `{ "text": "..." }`).
- **JSON genérico:** cualquier otra URL `http(s)` recibe `{ source, runId, level, event, text, message, context, timestamp }`.
- **Telegram:** `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (se llama a `sendMessage`).

Eventos (`event`) y nivel (`level`):

| Evento | Nivel | Cuándo |
|---|---|---|
| `paused_auth` | `critical` | Sesión ausente/caducada o login manual requerido en headless. |
| `paused_challenge` | `critical` (o `warning` durante el login asistido `--headed`) | Captcha/2FA detectado. El bot no intenta resolverlo. |
| `paused_level_up` | `critical` | Algún bruto quedó con level-up pendiente o fallido (`manual` o error al elegir/confirmar). |
| `paused_creation` | `critical` | Creación o compra de slot detenida por datos dudosos o sin fondos/slots/nombres (`context.reason`: `name_taken`, `no_slots`, `insufficient_funds`, `unknown_data`). |
| `paused_rate_limit` | `critical` | HTTP 429. |
| `paused_http` | `critical` | HTTP inesperado, 5xx o reintentos de red agotados. |
| `paused_selector` | `critical` | Selector roto o UI inesperada. |
| `error` | `critical` | Fallo inesperado o de almacenamiento (`STORAGE`). |
| `run_completed` | `info` (`warning` si `completed_with_errors`) | Cierre normal de la ejecución. |

- `paused_locked` (solapamiento con otra ejecución) y `aborted` (Ctrl+C) no notifican.
- Una subida de nivel `manual`/fallida añade `LEVEL_UP_REQUIRED: <bruto>: <motivo>` a `errors` y deja el run en `paused_level_up` (salida `3`).
- **Reintentos:** cada envío usa `POST` JSON con timeout `WEBHOOK_TIMEOUT_MS` y hasta `WEBHOOK_MAX_RETRIES` reintentos con backoff exponencial + jitter (`WEBHOOK_RETRY_BASE_DELAY_MS`–`WEBHOOK_RETRY_MAX_DELAY_MS`) solo en fallos transitorios (error de red, timeout, HTTP 429 o 5xx). Respeta `Retry-After` (máximo 30 s). Un 4xx distinto de 429 no se reintenta. Logs: `webhook_attempt_failed`, `webhook_retry_scheduled`, `notification_sent`, `notification_failed` (sin URL ni tokens).
- **El webhook de decisión de level-up** (`LEVEL_UP_WEBHOOK_URL`, estrategia `webhook`) usa el mismo cliente con reintentos y backoff.
- En `DRY_RUN` no se envían notificaciones (se registra `notification_suppressed_dry_run`).

---

## 10. Estado y deduplicación diaria

`data/state.json` (escritura atómica con archivo temporal + rename; permisos `0600` en Linux; nunca se escribe en `DRY_RUN`):

```jsonc
{
  "schemaVersion": 1,
  "createdAt": "...",
  "updatedAt": "...",
  "brutes": {
    "MiBruto": {
      "id": "MiBruto",              // nombre usado por la web en la URL
      "name": "MiBruto",
      "firstSeenAt": "...",
      "lastSeenAt": "...",
      "lastKnown": { "level": 7, "xp": null, "fightsLeft": 0, "wins": null, "losses": null, "updatedAt": "..." },
      "days": {
        "2026-12-19": {             // fecha YYYY-MM-DD en GAME_TIMEZONE (UTC por defecto)
          "date": "2026-12-19",
          "fightsAttempted": 6, "fightsCompleted": 6, "fightsFailed": 0,
          "wins": 4, "losses": 2, "xpGained": 12,
          "tournamentAttempted": 1, "tournamentFailed": 0,
          "tournamentRegistered": true, "tournamentRegisteredAt": "...",
          "levelUpPending": false, "updatedAt": "..."
        }
      },
      "totals": { "fightsCompleted": 6, "wins": 4, "losses": 2, "tournamentRegistrations": 1, "levelUpsCompleted": 1 },
      "levelUps": [
        { "at": "...", "date": "2026-12-19", "strategy": "first", "source": "bot",
          "choiceId": "...", "choiceLabel": "+2 in Agility", "choiceType": "stats",
          "previousLevel": 1, "newLevel": 2, "unlockedFights": 1 }
      ],
      "lastRunId": "..."
    }
  },
  "runs": [ /* últimos 30 RunSummary completos */ ]
}
```

- **Fecha de juego:** `getGameDate(now, GAME_TIMEZONE)` con `GAME_TIMEZONE=UTC` por defecto, porque el cliente oficial calcula los combates restantes con `dayjs.utc()` (medianoche UTC). Si alguna vez cambia, ajusta `GAME_TIMEZONE` y/o `TIME_WINDOW_*`.
- **Deduplicación de combates:** el estado cuenta `fightsCompleted` por día; si defines `MAX_FIGHTS_PER_BRUTE_PER_DAY`, no se supera. Además, el servidor es la autoridad: cada run lee `fightsLeft` de la celda y la respuesta del combate, así que un reinicio/caída del bot nunca gasta combates de más.
- **Deduplicación de torneo:** `days[fecha].tournamentRegistered` evita volver a pulsar; si el estado no lo sabe pero la UI muestra "Brute successfully registered", se marca sin pulsar.
- **Level-up:** `levelUps[]` guarda hasta 30 subidas por bruto (mejora, nivel anterior/nuevo, combates desbloqueados, estrategia y origen); `days[fecha].levelUpPending` refleja el último estado visto de la celda.
- **XP/nivel:** el nivel se lee del texto visible ("Level N") y se actualiza también con la respuesta de `PATCH /api/brute/:name/level-up`. El XP de la barra solo existe como tooltip en la UI actual, por eso `lastKnown.xp` queda en `null` (no se inventa); la XP ganada por combate sí se registra con `xpWon` de la respuesta.
- **Estado corrupto:** si `state.json` no valida, en modo real se renombra a `state.json.corrupt-<timestamp>` y se empieza de cero (con aviso en logs). En `DRY_RUN` solo se ignora y se usa estado vacío en memoria. Los estados antiguos sin `levelUps`/`levelUpsCompleted` se migran solos (defaults `[]`/`0`).
- **Lock:** `data/bot.lock` contiene `{ pid, startedAt }`. Si el PID sigue vivo, la segunda ejecución sale con `paused_locked` (código 4); si está muerto, se limpia como lock huérfano.
- **Retención:** se guardan hasta 90 días por bruto y los últimos 30 resúmenes de ejecución. Las ejecuciones que no llegan a cargar el estado (fuera de ventana horaria o con el lock ocupado) no se escriben en `state.json`.

---

## 11. Selectores y mantenimiento

Todos los selectores viven en `src/selectors.ts`. Cada objetivo es una lista de candidatos; `findFirstVisible` prueba en orden y usa el primero visible:

- `{ kind: 'role', role, name, exact }` → `getByRole`
- `{ kind: 'text', text, exact }` → `getByText`
- `{ kind: 'testId', testId }` → `getByTestId`
- `{ kind: 'css', selector }` → `locator`

Puntos clave del frontend real de My Brute (verificado contra el código oficial `Zenoo/labrute` y contra el sitio real):

| Objetivo | Cómo se localiza | Fallbacks |
|---|---|---|
| Sesión activa | Botón de oro de la barra superior (`button:has(img[src*="/images/gold.png"])`) | `img[src*="/images/gold.png"]`, botón con icono `Person` |
| Login | Botón "Log in" (barra) / "Connect" (celda, es un `div`) | role button + texto, EN/ES |
| Captcha/2FA | Solo detección: iframes/inputs/textos de captcha, OTP, 2FA | nunca se interactúa |
| Tarjetas de bruto en `/hall` | `div` con `background-image` calculado que contiene `brute-bg` (StyledButton) | se marcan con `data-mb-card`; se pulsa y se lee el nombre de la URL |
| Combates restantes | Texto "You have N fights left today." / "You have one fight left today." | mismas frases en español |
| Level-up pendiente | Botón `<button>` "Level up!" (el texto se ve en mayúsculas por CSS) | enlace `a[href$="/level-up"]` + role link "Level up" / "Sube de nivel" |
| Opciones de level-up | Divs clicables visibles con `background-image` que contiene `/level-up/button.png` (texto `Validate`/`Validar`); se marcan con `data-mb-levelup-validate` | la tarjeta se lee del primer hijo del contenedor padre; se correlaciona con `GET /api/brute/:bruto/level-up-choices` por índice/nombre |
| Nivel nuevo en level-up | Texto "… reached level N !" / "… alcanzó el nivel N" | `snapshot.level` de la celda |
| Arena | Enlace `a[href$="/arena"]` | — |
| Oponentes | `div` con fondo `brute-bg` / `brute-bg-high`; texto con nombre + "Level N" | atributo temporal `data-mb-opponent` |
| Página versus | Texto "Start fight" / "Comenzar el combate" | role button, enlace `/versus/` |
| Inscripción torneo | Aviso de texto + `div` clicable con fondo `.../cell/tournament.webp` | atributo temporal `data-mb-tournament` |
| Confirmación torneo | Texto "Brute successfully registered." o toast de éxito | respuesta 2xx de `PATCH /api/tournament/:name/register` |
| Alertas de error | `[role="alert"]`, `.MuiAlert-message`, `.MuiSnackbarContent-message` | clasificación por texto (sesión, 429, captcha/fingerprint) |

**Hidratación de la sesión:** al cargar una página, la web pinta `LOG IN`/`CONNECT` durante ~1–2 s aunque la sesión siga activa (el indicador de oro aparece después de `POST /api/user/authenticate`). Por eso el bot no da la sesión por cerrada con ver el botón: `isLoginConfirmed` (en `src/ui.ts`) exige que el botón siga visible 3 s sin ningún indicador de sesión activa. Si la sesión es realmente inválida, la pausa `paused_auth` tarda esos 3 s más.

**Reglas para actualizar selectores**

1. No uses clases generadas por MUI/Emotion (hashes) ni `nth-child` frágiles.
2. Añade candidatos nuevos al principio o al final de la lista sin borrar los existentes hasta confirmar con `DRY_RUN`.
3. Si cambia un texto, añade el nuevo patrón a `SELECTORS.cell.*`, `SELECTORS.levelUp.*`, `SELECTORS.arena.*` o `SELECTORS.labels.*` (inglés y español).
4. Si cambia un fondo o estructura, ajusta el fragmento (`cardBackgroundImageFragment`, `opponentBackgroundImageFragment`, `tournamentButtonBackgroundImageFragment`, `validateBackgroundImageFragment`) o añade un candidato CSS/role/testId.
5. Si el idioma de tu cuenta no es inglés ni español, cambia el idioma del juego a inglés o amplía las regex.

### Cómo inspeccionar los selectores reales en DevTools antes del primer run

Hazlo con un navegador normal (Chrome/Edge), en **modo escritorio** (ventana ancha, > 935 px) y con tu cuenta:

1. Inicia sesión en `https://mybrute.eternaltwin.org/` y abre DevTools (F12).
2. **Sesión:** en la barra superior, inspecciona el botón con el número de oro (`img[src="/images/gold.png"]`) y el botón de cuenta (icono de persona). Cierra sesión y comprueba que aparece el botón "Log in".
3. **`/hall`:** ve a `https://mybrute.eternaltwin.org/hall`. Inspecciona una tarjeta de bruto: en *Elements* verás un `div`; en *Computed* busca `background-image` y confirma que contiene `brute-bg.webp`. Comprueba que al pulsarla navega a `/:nombre/cell` (el nombre de la URL es el ID que usa el bot).
4. **Celda (`/:bruto/cell`):** verifica los textos "You have N fights left today." / "You have one fight left today." / "…is resting."; el enlace `<a href="/:bruto/arena">`; "Level N"; y, si está disponible, el panel "Tournament of …" con el texto "You can register your Brute for the next tournament." y el `div` con `background-image` que termina en `/cell/tournament.webp` (en *Computed*). Si ya estás inscrito verás "Brute successfully registered.".
5. **Level-up:** con un `Level up!` pendiente, pulsa el botón con **Network → Fetch/XHR** abierta: verás `GET /api/brute/:bruto/level-up-choices` (`{ choices: [...] }`); en la pantalla `/:bruto/level-up` cada opción válida tiene un `div` clicable con fondo `.../level-up/button.png` y texto `Validate`; al pulsarlo sale `PATCH /api/brute/:bruto/level-up` con `{ choiceId }` y responde el objeto `Brute` actualizado (`level`, `xp`, …).
6. **Arena (`/:bruto/arena`):** inspecciona una tarjeta de oponente: `div` con fondo `brute-bg.webp` (o `brute-bg-high.webp`) y texto con nombre + "Level N". Pulsa una tarjeta con la pestaña **Network → Fetch/XHR** abierta: verás `PATCH /api/fight` (cuerpo `{ brute1, brute2 }`; versiones antiguas usaban `POST /api/fight`); si tu cuenta tiene activada la página versus, primero pasarás por `/:bruto/versus/:oponente` y el PATCH saldrá al pulsar "Start fight". La respuesta debe tener `{ id, xpWon, fightsLeft, victories, losses }`.
7. **Torneo:** en la celda, con Network abierto, pulsa el botón de inscripción; verás `PATCH /api/tournament/:bruto/register` y el panel cambiará a "Brute successfully registered.".
8. **Alertas:** provoca un error suave (por ejemplo, abre una URL de bruto inexistente) y comprueba el contenedor `[role="alert"]` de MUI.
9. Si algo no coincide con `src/selectors.ts`, añade el candidato correspondiente y valida con `npm run dry-run` (no envía nada).

---

## 12. Tests y checklist de verificación

### 12.1 Tests automáticos (`npm test`)

`npm test` compila (`npm run build`) y ejecuta `node --test tests/*.test.mjs` (no necesita cuenta real ni red externa):

- `tests/fixtures.test.mjs`: fixtures reales anonimizadas (`tests/fixtures/`) con `PATCH /api/fight` (victoria/derrota), respuesta incompleta, celda con `levelUpPending`, celda `fights_left_unknown`, pantalla level-up y `level-up-choices`.
- `tests/levelup.test.mjs`: estrategias puras `first`, `cheapest`, `heuristic`, `pickChoiceFromWebhookResponse`, `inferChoiceType`, `parseHpMalusPct`.
- `tests/levelup-smart.test.mjs`: motor smart con fixtures reales anonimizadas (`brute-build.json`, `level-up-choices.json`): normalización, datos desconocidos, desglose y determinismo, sinergias, rendimientos decrecientes, fase, riesgo (HP de mascota, tope de armas limitadas, build ausente), perfiles y pesos Zod, umbral de confianza, `decisionAudit` y validación de `buildProfile`/`buildWeights` en cuentas.
- `tests/auth-store.test.mjs`: «Recordarme» (`localStorage`), sesión sin recordar (`sessionStorage`), cierre de sesión (`clear()` de ambos) y fallback en memoria si el almacenamiento no está disponible.
- `tests/accounts.test.mjs`: cuentas (validación, perfil aislado, `accounts.json` 0600), precedencia de estrategia, bruto principal/excluido, sincronización y borrado seguro.
- `tests/account-sync.test.mjs`: worker de sincronización contra el sitio local: detección y sincronización de brutos (cuenta principal y secundaria con perfil aislado), `auth_required` con sesión `expired`, `challenge_required` con sesión `challenge`, lock activo y cuenta inexistente.
- `tests/notifier.test.mjs`: detección Discord/Slack/genérico, cuerpos de cada destino, reintento 500→204, 400 sin reintento, DRY_RUN.
- `tests/integration.test.mjs`: lanza el CLI compilado con Chromium headless contra `tests/helpers/mock-site.mjs` (sitio local que imita el frontend): level-up `first`/`heuristic`/`webhook`/`smart` (elección con confianza, modo recomendación sin Validate, confianza baja con webhook, datos desconocidos y build ausente), `manual` con dos brutos, `DRY_RUN`, level-up tras combate, captura de `PATCH /api/fight` con `confirmedBy: "api"`, `fights_left_unknown`, `paused_auth`, `paused_challenge`, torneo con `tournament_already_registered_state`/`_ui` sin error, fallo de `PATCH` de level-up, sin opciones válidas, webhook inválido, error de almacenamiento (`error`) y reintentos de webhook.

### 12.2 Checklist manual antes de dejar el bot en automático

- [ ] **Instalación y tipos:** `npm install`, `npx playwright install chromium`, `npm run typecheck`, `npm run build` y `npm test` terminan sin errores.
- [ ] **Sin sesión (headless):** con el perfil vacío, `npm run dry-run` sale con código `3`, en logs aparece `run_paused`/`AUTH_REQUIRED` y (si hay webhook) llega `paused_auth`; no se envía nada. Revisa `echo $?` (bash) o `$LASTEXITCODE` (PowerShell).
- [ ] **Primer login manual:** `npm run login` abre la ventana; completa el login (y 2FA/CAPTCHA si aparece). El log muestra `session_established`; se crea `data/browser-profile/`; el DRY_RUN lista tus brutos (`hall_discovery_complete`), entra en la celda y la Arena, registra `dry_run_would_fight` / `dry_run_would_register_tournament` (o `dry_run_would_level_up`) y **no** cambia `state.json` ni envía combates/inscripciones/mejoras.
- [ ] **Persistencia de sesión:** `npm run dry-run` (headless) detecta `session_active` y vuelve a listar los brutos sin pedir login.
- [ ] **Selectores reales:** con DevTools, confirma los puntos de la sección 11. Si algún `dry_run_would_*` no aparece o hay `paused_selector`, corrige `src/selectors.ts` antes de un run real.
- [ ] **Ventana horaria:** configura temporalmente `TIME_WINDOW_START`/`END` fuera de la hora actual y ejecuta `npm run dry-run`: debe salir con `0` y `skipped_window` sin abrir el navegador. En modo real, `state.json` no debe cambiar. Restaura los valores.
- [ ] **Run real acotado:** edita `.env` con `MAX_ACTIONS_PER_RUN=1`, `HEADLESS=false` (o `HEADLESS=true` si ya tienes sesión) y ejecuta `npm run daily -- --brute=TuBruto`. Debe hacer como máximo una acción (una subida de nivel, un combate o una inscripción) y terminar con `0`. Revisa `data/state.json`: `brutes.<TuBruto>.days.<fecha UTC>` con contadores y `runs` con el resumen.
- [ ] **Level-up manual:** con `LEVEL_UP_STRATEGY=manual` y un `Level up!` pendiente, el run sale con `3`, estado `paused_level_up`, sin pulsar Validate, con `LEVEL_UP_REQUIRED` en `errors` y webhook `paused_level_up`; los demás brutos se procesan igualmente.
- [ ] **Level-up automático:** con `LEVEL_UP_STRATEGY=first` (o `heuristic`/`webhook`), el log muestra `level_up_completed` con mejora, nivel anterior/nuevo, `unlockedFights`, `fightsUnlocked` y `confirmedBy: "api"`; `state.json` guarda `levelUps[0]` y `lastKnown.level`; si desbloquea combates, el bot los juega en la misma ejecución.
- [ ] **Idempotencia:** repite el mismo comando el mismo día UTC. Si ya no quedan combates o el torneo ya está inscrito, el resumen debe mostrar `fightsSkipped`/`tournamentsSkipped` (con `tournament_already_registered_state`, sin error) y no gastar acciones nuevas (el servidor y `state.json` coinciden).
- [ ] **Resumen:** el log `run_summary` y la salida legible muestran brutos procesados/omitidos/fallidos, combates intentados/completados/omitidos/fallidos, victorias/derrotas, XP, torneos, nivel (`levelUpsCompleted/Planned/Paused/Failed`) y límite de acciones.
- [ ] **Sesión caducada:** en `npm run login`, pulsa "Log out" en el menú de cuenta y cierra; ejecuta `npm run dry-run` en headless: debe salir con `3`, `paused_auth` y (si configuraste webhook) enviar `paused_auth`. Vuelve a hacer login manual.
- [ ] **CAPTCHA/2FA:** no se puede forzar de forma fiable; si aparece durante el login asistido, verifica en logs `manual_challenge_detected` y el webhook `paused_challenge` (warning), y que el bot **no** intenta resolverlo. Si expira `LOGIN_TIMEOUT_MS`, sale con `3`.
- [ ] **Rate limit / HTTP inesperado (opcional, sin tocar producción):** `tests/integration.test.mjs` cubre los caminos de pausa y error contra el sitio local; no los pruebes contra el sitio real.
- [ ] **Lock:** lanza dos ejecuciones a la vez (o crea `data/bot.lock` con el PID de un proceso vivo): la segunda debe salir con `4` y `paused_locked` sin tocar el perfil ni notificar. Un lock con PID muerto debe limpiarse solo.
- [ ] **Señales:** durante una ejecución con `--headed`, pulsa Ctrl+C: debe registrar `signal_received`, cerrar Chromium, liberar `data/bot.lock` y terminar con `130` sin dejar procesos huérfanos.
- [ ] **Logs:** `logs/mybrute-bot.log` contiene líneas JSON con `ts`, `level`, `runId`, `msg`, `data`; al superar `LOG_MAX_SIZE_MB` rota a `.1`, `.2`, etc. `logs/` y `data/` no aparecen en `git status`.
- [ ] **Webhook:** configura `WEBHOOK_URL` (Discord/Slack/genérico) o Telegram y provoca una pausa; confirma que llega el mensaje (`run_completed` al terminar bien, `paused_auth`/`paused_challenge`/`paused_level_up`/`error` en pausas) y que en los logs no aparece la URL/token completos. Prueba `WEBHOOK_MAX_RETRIES` apuntando a un receptor local que devuelva 500 una vez (`webhook_retry_scheduled`, `notification_sent` con `attempts: 2`).
- [ ] **Programación:** ejecuta una vez `npm run scheduled` (con `HEADLESS=true`, `SCHEDULE_JITTER_MAX_SECONDS=5` para probar) y revisa `logs/cron.log`; si usas systemd, `systemctl --user list-timers` y `journalctl --user -u mybrute-bot.service`.

---

## 13. Resumen de la salida y contadores

- `brutesDiscovered`: brutos vistos en `/hall`; `brutesSelected`: tras `--brute`; `brutesProcessed`: detalles creados; `brutesSkipped`: sin acción completada/planificada; `brutesFailed`: con error propio.
- `fightsAttempted`: envíos de combate intentados (modo real); `fightsCompleted`: confirmados por 2xx o página `/fight/:id`; `fightsFailed`: rechazados o con resultado desconocido; `fightsSkipped`: brutos a los que se omitió el bucle de combates (nivel pendiente, tope diario, límite de acciones, sin combates, dry-run).
- `fightsPlanned`: combates que se harían en `DRY_RUN`.
- `wins` / `losses` / `xpGained`: según `victories`/`losses`/`xpWon` de la respuesta (si la forma cambia, el combate cuenta como completado pero sin marcador; `fights_left_unknown` corta el bucle de ese bruto).
- `levelUpsCompleted` / `levelUpsPlanned` / `levelUpsPaused` / `levelUpsFailed`: subidas de nivel confirmadas, planificadas en dry-run, pausadas (manual, sin opciones, webhook inválido) o fallidas (PATCH rechazado). El detalle por bruto está en `details[].levelUps[]`: `strategy`, `status`, `choiceId`, `choiceLabel`, `choiceType`, `previousLevel`, `newLevel`, `unlockedFights`, `reason`.
- `creationsCompleted` / `creationsPlanned` / `creationsFailed` y `slotPurchasesCompleted` / `slotPurchasesPlanned`: brutos creados y slots comprados (planificados en `recommend`/`DRY_RUN`); `creationReasons[]` con los motivos de pausa (`name_taken`, `no_slots`, `insufficient_funds`, `unknown_data`). El detalle queda en `state.json.creations[]` y `state.json.slotPurchases[]`.
- `tournamentsAttempted` / `tournamentsRegistered` / `tournamentsSkipped` / `tournamentsFailed` / `tournamentsPlanned`.
- `actionsExecuted`: subidas de nivel intentadas + combates intentados + inscripciones intentadas; `actionsSimulated` en dry-run; `actionsLimitReached` si se alcanzó `MAX_ACTIONS_PER_RUN`.
- `errors`: errores de ejecución/pausa global y `LEVEL_UP_REQUIRED: <bruto>: <motivo>` cuando el run termina en `paused_level_up`; los errores por bruto están en `details[].error`.
- `notificationEvents`: eventos de webhook emitidos durante el run.

---

## 14. Solución de problemas

| Síntoma | Causa probable | Acción |
|---|---|---|
| `Executable doesn't exist` | Falta Chromium | `npx playwright install chromium` (o `--with-deps`). |
| `paused_auth` / código 3 | Sesión caducada o perfil vacío | `npm run login` con `--headed`; completa login/2FA manualmente. |
| `paused_challenge` / código 3 | Captcha o 2FA en la página | Resuélvelo manualmente con `--headed` o revisa la cuenta; el bot no lo evade. |
| `paused_level_up` / código 3 | `LEVEL_UP_STRATEGY=manual`, sin opciones válidas, webhook inválido o PATCH rechazado; con `smart`: `low_confidence`, `unknown_data` o `missing_build_data` | Elige la mejora manualmente en el panel ("Cargar opciones LEVEL UP"), o configura `first`/`cheapest`/`heuristic`/`smart`/`webhook`; con `smart` revisa `details[].levelUps[].reason`, el desglose `alternatives[]` y baja `LEVEL_UP_MIN_CONFIDENCE` solo si entiendes el riesgo. Si falta el build, comprueba que `for-hook` cargó en la celda. |
| `paused_selector` | Cambió el frontend o idioma no soportado | Inspecciona con DevTools (sección 11) y actualiza `src/selectors.ts`. |
| `selector_not_found` en botón de torneo | El panel no estaba visible o ya estabas inscrito | Revisa la celda; el estado/UI suele omitirlo sin error. |
| `tournament_already_registered_state` repetido | El estado del día ya tiene la inscripción | Es normal: no es un error y no gasta acciones. |
| `fights_left_unknown` | Respuesta de combate sin `fightsLeft` y celda sin texto de combates | No se adivina; el bruto se corta por seguridad. Revisa el log `fight_response_unexpected_shape` y la UI. |
| `paused_rate_limit` | HTTP 429 | No insistas: espera y revisa si compartes IP/VPN o hay mantenimiento. |
| `level_up_pending` repetido en `skippedReasons` | Level-up sin elegir | Elige la recompensa o usa una estrategia automática. |
| `profile` bloqueado / Chromium no abre | Otra ejecución usa el mismo `USER_DATA_DIR` o la VM se quedó sin recursos | Espera a que termine; comprueba `data/bot.lock`; en VirtualBox un estado `gurumeditation` exige reiniciar la VM. |
| `hall_empty_or_unrecognized` | Cuenta sin brutos o UI distinta | Crea un bruto o revisa selectores de `/hall`. |
| `error` / código 1 con `STORAGE` | `STATE_FILE` ilegible/inválido (p. ej. es un directorio o sin permisos) | Revisa la ruta y permisos; el estado corrupto se respalda como `state.json.corrupt-*`. |
| La tarea programada no hace nada | Ruta de Node/`cwd`, `.env` o `dist/` incorrectos | Ejecuta `npm run build`, usa rutas absolutas en cron/Task Scheduler y revisa `logs/cron.log` y `logs/mybrute-bot.log`. |
| El estado se reinició | `state.json` inválido | Busca `state.json.corrupt-*` y el aviso en logs. |

---

## 15. Referencias útiles

- Términos de servicio de My Brute: `https://mybrute.eternaltwin.org/terms`
- Wiki del juego (reglas de torneos, rangos, XP): `https://mybrute.eternaltwin.org/wiki`
- Código público del cliente oficial: `https://github.com/Zenoo/labrute` (frontend `client/src/views` y `client/src/components`).
- Playwright: `https://playwright.dev/docs/`

Hecho con fines educativos y de automatización personal responsable. Usa delays amplios, no aumentes `MAX_ACTIONS_PER_RUN` sin necesidad y respeta las reglas de EternalTwin.

---

## 16. Panel web La Bruta (`labruta-web.service`)

Panel profesional de gestión y monitorización: servidor HTTP nativo de Node (sin framework), frontend estático con ES modules (sin bundler), SSE para estado/logs/progreso en vivo y workers hijos para las acciones que tocan el navegador del juego. Reutiliza `data/state.json`, `logs/`, `.env`, `data/accounts.json` y los comandos compilados; no duplica la lógica del bot ni ejecuta combates por su cuenta.

- **Código:** `src/web/server.ts` (auth, SSE, API, seguridad), `src/web/{auth,security,audit,jobs,scheduler,system}.ts`, workers `login-worker.ts` (login guiado), `account-worker.ts` (sync), `levelup-worker.ts` y `webhook-test.ts`; frontend en `web/` (`index.html`, `styles.css`, `theme-init.js`, `app.js`, `auth-store.js`, `js/api.js`, `js/ui.js`, `js/charts.js`, `js/views/*`).
- **Diseño:** tokens de color/tipografía/espaciado con modo claro y oscuro persistido (`localStorage` solo guarda preferencias no secretas), iconos SVG (sprite), skeleton loaders, toasts, modales accesibles con trampa de foco, confirmación en acciones destructivas, tablas con orden/filtro/paginación, gráficos SVG propios (victorias/derrotas y XP por día, evolución de nivel), aria-live, enlace de salto al contenido y vista móvil con drawer.
- **Datos en vivo (SSE):** `GET /api/events` mantiene un flujo `text/event-stream` autenticado con eventos `hello`, `overview`, `logs`, `jobs`, `login` y `heartbeat`. El indicador «En vivo» de la cabecera muestra el estado de la conexión; no hay polling del panel completo.
- **Acceso y sesión:** `GET /api/health` es público (y `GET /metrics` admite cookie o `Authorization: Bearer <token>`); el resto exige sesión. `POST /api/auth/login { token, remember }` canjea `WEB_ADMIN_TOKEN` por una cookie **`labruta_session` HttpOnly + SameSite=Strict** (+ `Secure` en HTTPS o con `WEB_COOKIE_SECURE=always`). Sin «Recordarme» la cookie es de navegador (12 h de inactividad); con «Recordarme» dura 30 días. El token **no** se guarda en `localStorage`/`sessionStorage`. Las mutaciones exigen la cabecera `X-CSRF-Token` de la sesión. 5 fallos de login por IP → bloqueo temporal de 15 minutos con intentos restantes visibles. `POST /api/auth/logout` invalida la sesión.
- **Protección:** rate limiting por IP (API general y operaciones pesadas 40/min con `429` + `Retry-After`), comparación de tokens en tiempo constante, validación estricta de cuerpos JSON, cabeceras `Content-Security-Policy` (`default-src 'self'`, sin inline), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` y HSTS cuando hay TLS. Los secretos (URLs/tokens de webhook, token admin, contraseñas) nunca se envían al frontend ni se escriben en logs o auditoría.
- **Rotación de token:** desde *Sistema → Rotar token de administración*: se genera un token nuevo, se guarda en `.env` (modo `0600`), se invalidan las demás sesiones, la sesión actual se regenera y el token nuevo se muestra una sola vez.
- **Auditoría:** `data/audit.jsonl` (modo `0600`, rotación simple) guarda quién (sesión/IP), cuándo, qué acción, objetivo, resultado y detalle (sin secretos). Se consulta y filtra desde *Sistema* y `GET /api/audit`.

### 16.1 Puesta en marcha y actualización

```bash
export PATH="$HOME/.local/opt/node/bin:$PATH"
cd ~/mybrute-bot
bash scripts/install.sh            # idempotente: deps, Chromium, build, .env, servicio, timer de backups
bash scripts/update.sh --backup    # idempotente: backup previo, npm ci, typecheck, build, reinicio y salud
```

`install.sh` crea `.env` desde `.env.example` si no existe, genera `WEB_ADMIN_TOKEN` si está vacío (no lo imprime), crea `data/`, `backups/`, `certs/` y `logs/` con permisos privados, instala `/etc/systemd/system/labruta-web.service` y las unidades de usuario `labruta-backup.service/.timer` (con `loginctl enable-linger`). Opciones: `--skip-browser`, `--no-systemd`, `--no-backup-timer`. `update.sh` admite `--backup` y `--no-restart`. Ninguno de los dos ejecuta combates reales ni activa `mybrute-bot.timer`.

Unidad del panel (`config/systemd/labruta-web.service.example`): `Restart=on-failure`, `RestartSec=5`. El token está en `~/mybrute-bot/.env` (`grep ^WEB_ADMIN_TOKEN= ~/mybrute-bot/.env`); no se muestra en el panel ni en logs.

### 16.2 Acceso desde tu equipo (HTTPS con túnel SSH)

El panel escucha solo en `127.0.0.1:3000`. El acceso recomendado es **nginx con TLS autofirmado en 127.0.0.1:8443** haciendo proxy al panel:

```bash
# En la VM (una vez; ver config/nginx/labruta.conf.example):
sudo apt-get install -y nginx
sudo mkdir -p /etc/labruta/tls
sudo openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=127.0.0.1/O=La Bruta" \
  -keyout /etc/labruta/tls/panel.key -out /etc/labruta/tls/panel.crt
sudo chmod 600 /etc/labruta/tls/panel.key
sudo cp config/nginx/labruta.conf.example /etc/nginx/sites-available/labruta.conf
sudo ln -sf /etc/nginx/sites-available/labruta.conf /etc/nginx/sites-enabled/labruta.conf
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl enable --now nginx && sudo systemctl reload nginx
# En .env: WEB_TRUST_PROXY=true  (confía en X-Forwarded-For/Proto del proxy local)
```

Desde tu equipo, con el túnel SSH (`LocalForward 8443 127.0.0.1:8443` en `~/.ssh/config`, host `labruta`, o a mano):

```bash
ssh -p 2222 -N -L 8443:127.0.0.1:8443 builder@127.0.0.1
```

Abre **https://127.0.0.1:8443** y acepta el certificado autofirmado. Alternativas: `config/caddy/Caddyfile.example` (Caddy 2 con `tls internal`) o TLS nativo de Node (`WEB_TLS_ENABLED=true`, `WEB_TLS_PORT=3443`, `WEB_TLS_CERT/KEY`). El proxy no debe añadir cabeceras de seguridad duplicadas: ya las envía el panel.

### 16.3 Secciones del panel

- **Resumen:** estado del bot, lockfile, trabajo activo, alertas (sesión caducada, captcha/2FA, level-up pendiente, lock huérfano, errores), 8 tarjetas de totales, gráficos SVG de victorias/derrotas y XP por día, últimas ejecuciones y tabla de brutos.
- **Brutos:** subidas de nivel pendientes (carga las opciones reales en el navegador y confirma la mejora elegida; nada se envía hasta confirmar), tabla de brutos con estrategia/exclusión/principal, historial de mejoras y **detalle por bruto**: nivel, combates restantes, torneo, gráfico de evolución de nivel, historial de combates (rival, resultado, XP, fecha), mejoras elegidas, torneos y días.
- **Cuentas:** multi-cuenta real. Alta/baja de cuentas con perfil aislado, estado de sesión con aviso de caducidad, **«Renovar sesión»** con login guiado en navegador remoto (capturas JPEG en vivo + clic/teclado; la contraseña viaja directa a la página y no se guarda ni registra), «Sincronizar» (worker real), estrategia y límites por cuenta (acciones, combates por bruto/día, torneos), horario propio por cuenta (hora UTC, días, jitter), exclusión de cuenta y preferencias por bruto.
- **Ejecuciones:** lanzar simulación (`DRY_RUN`), ejecución real o programada con confirmación; estado del trabajo activo y progreso; cola persistente (`data/jobs.json`) con historial (tipo, inicio, duración, resultado, resumen), reintento controlado (máx. 2) y cancelación; logs JSONL en vivo por SSE con filtros.
- **Automatización:** editor del scheduler global (activado, hora UTC, días, jitter) que genera/aplica `mybrute-bot.timer` y los timers de usuario por cuenta (`~/.config/systemd/user`), estado de los timers y linger; configuración de notificaciones por evento (sin exponer URLs ni tokens), prueba de webhook con resultado detallado (canal, HTTP, intentos, duración) y parámetros del bot (`DRY_RUN`, estrategia, jitter).
- **Crear brutos:** por cuenta: brutos y slots usados/disponibles, saldo de oro, coste del siguiente slot, barra de progreso hacia la próxima compra, formulario de creación (nombre propio o generador, con vista previa de reglas verificadas), botón «Comprar slot» con diálogo de confirmación, historial de creaciones y compras y aviso de sesión caducada. Los gastos siempre piden confirmación explícita; la primera compra confirmada autoriza los gastos `auto` posteriores de esa cuenta.
- **Sistema:** salud del sistema (servicio, versión, RAM, disco, lock, trabajo en curso, sesiones, scheduler, backups, cuentas y archivos de datos), seguridad de la sesión, copias de seguridad bajo demanda (rotación `BACKUP_KEEP`), auditoría filtrable y rotación del token.
- **Asistente de inicio (onboarding):** se abre solo en una instalación vacía o desde la barra lateral; 5 pasos (cuenta/sesión, sincronización, estrategia, notificaciones/backups, revisión).

Capturas de referencia en `docs/screenshots/`: `00-login-real.png` (login del panel desplegado en la VM por HTTPS), `00-login.png`, `01-resumen.png`, `02-brute-detalle.png`, `03-cuentas.png`, `04-login-guiado.png`, `05-ejecuciones.png`, `06-automatizacion.png`, `07-onboarding.png`, `08-sistema.png`, `09-movil-resumen.png` y `10-movil-brutos.png`. Las capturas `01`–`10` se generan con el entorno e2e aislado (`E2E_SCREENSHOTS=docs/screenshots npm run test:e2e`), con sitio simulado local y datos de demostración; no contienen secretos reales.

### 16.4 API del panel

Todas las rutas exigen cookie de sesión salvo `GET /api/health`, `POST /api/auth/login` y archivos estáticos. Las mutaciones exigen `X-CSRF-Token`.

| Método y ruta | Uso |
|---|---|
| `GET /api/health` | Público: `{ ok, service, version, time, uptimeSeconds }`. |
| `GET /metrics` | Prometheus (cookie o `Bearer` token): estado, sesiones, cuentas, jobs, contadores de ejecuciones. |
| `POST /api/auth/login` | `{ token, remember }` → `{ ok, csrfToken, expiresAt, remember }` + `Set-Cookie`. |
| `GET /api/auth/session` | Sesión actual y `csrfToken`. |
| `POST /api/auth/logout` | Cierra la sesión y borra la cookie. |
| `POST /api/auth/rotate-token` | Rota `WEB_ADMIN_TOKEN`; devuelve el token nuevo una sola vez. |
| `GET /api/events` | Flujo SSE (`overview`, `logs`, `jobs`, `login`, `heartbeat`). |
| `GET /api/overview` | Estado, totales, series para gráficos, alertas, cuentas, settings, schedule, brutos, lock, job, versión y servidor. |
| `GET /api/brutes` / `GET /api/brutes/:name` | Lista y detalle por bruto (combates, `levelUps`, `days`, `levelHistory`, torneos, settings, cuenta). |
| `POST /api/brutes/:name/settings` | `{ primary?, excluded?, levelUpStrategy?, accountId? }` (`404` si el bruto no está en `state.json`). |
| `GET /api/brutes/:name/levelup-options` / `POST .../levelup-choose` | Opciones reales LEVEL UP! y confirmación de la mejora elegida (`{ index }`). |
| `GET/POST /api/accounts` · `DELETE /api/accounts/:id` | Listar, crear (`{ label, id? }`) y quitar cuentas. |
| `POST /api/accounts/:id/settings` | Estrategia, exclusión, límites y horario de la cuenta. |
| `POST /api/accounts/:id/sync` | Sincroniza la cuenta (worker real); `409` si el bot/lock/login están ocupados. |
| `GET /api/accounts/:id/creation` | Estado de creación de la cuenta (brutos, saldo, coste del siguiente slot, slots, `canCreate`, `canBuySlot`), reglas verificadas e historial (`creations[]`, `slotPurchases[]`). |
| `POST /api/accounts/:id/creation/create` | `{ name?, appearance?, confirmSpend? }`: crea un bruto (worker real). Con coste > 0 exige `confirmSpend: true` (`409 confirm_required`); nombre inválido → `400 invalid_name`; ocupado o sin nombres libres → `name_taken`; slot gratis + `buy-slot` → `no_purchase_needed`; sin oro → `insufficient_funds`; `409 bot_busy` si hay lock o login en curso. |
| `POST /api/accounts/:id/creation/buy-slot` | `{ confirm: true, appearance? }`: compra un slot creando un bruto con nombre generado; sin `confirm: true` → `409 confirm_required`; si hay slot gratis → `no_purchase_needed`. |
| `POST /api/accounts/:id/login/start\|action\|stop` · `GET .../login/frame` | Login guiado: iniciar, enviar `click/type/key`, cancelar y obtener la última captura JPEG. |
| `POST /api/run` | `{ mode: "run" \| "dry-run" \| "scheduled", allowQueue? }`; `409 bot_busy` si hay lock o trabajo activo. |
| `GET /api/jobs` · `POST /api/jobs/:id/retry` · `DELETE /api/jobs/:id` | Cola, historial, reintento y cancelación. |
| `GET/POST /api/scheduler` | Estado y edición del scheduler global y por cuenta. |
| `POST /api/config` | `{ dryRun?, levelUpStrategy?, scheduleJitterMaxSeconds?, notifyEvents?, createEnabled?, createTargetBrutes?, createNames?, createNameTemplate?, createNameSuffixes?, createNameMaxAttempts?, createMaxPerRun?, createAppearance?, slotPurchase?, slotMinReserve?, slotMaxBrutes?, slotMaxSpendPerRun?, slotAutoConfirm? }`. |
| `POST /api/webhook/test` | Prueba de webhook con resultado por canal (sin exponer URLs/tokens). |
| `POST /api/backup` · `GET /api/backups` | Crear copia (job `backup`) y listar copias. |
| `GET /api/logs?level=&event=&q=&limit=` | Logs JSONL filtrados. |
| `GET /api/audit?action=&q=&limit=&offset=` | Auditoría filtrable. |
| `GET /api/system/health` | Salud completa del sistema. |

### 16.5 Variables de entorno del panel

Además de las generales (sección 5) y de `WEB_HOST`, `WEB_PORT`, `WEB_ADMIN_TOKEN`: `WEB_TRUST_PROXY` (confiar en `X-Forwarded-*` del proxy local), `WEB_COOKIE_SECURE` (`auto`/`always`/`never`), `WEB_PUBLIC_ORIGIN` (origen esperado opcional), `WEB_TLS_ENABLED/WEB_TLS_PORT/WEB_TLS_CERT/WEB_TLS_KEY` (HTTPS nativo), `NOTIFY_EVENTS` (lista de eventos a notificar; vacío = todos), `JOBS_FILE`, `AUDIT_FILE`, `SCHEDULER_FILE`, `BACKUP_DIR`, `BACKUP_KEEP` (14 por defecto), `SCHEDULER_UNIT_DIR` (por defecto `~/.config/systemd/user`), `SCHEDULER_CTL` (`off` solo para tests) y `LABRUTA_ENV_FILE` (archivo `.env` alternativo). Todas documentadas en `.env.example`.

### 16.6 Runbook de incidencias

| Síntoma | Causa probable | Acción |
|---|---|---|
| `labruta-web.service` en `failed` o reiniciándose | `.env` inválido, falta `WEB_ADMIN_TOKEN` o puerto ocupado | `journalctl -u labruta-web.service -n 80 --no-pager`; corrige `.env`; `sudo systemctl restart labruta-web.service`. |
| `502 Bad Gateway` en https://127.0.0.1:8443 | El panel no escucha en 127.0.0.1:3000 o nginx no llega al upstream | `systemctl status labruta-web` y `curl -s http://127.0.0.1:3000/api/health`; `sudo nginx -t`; `sudo systemctl reload nginx`. |
| El navegador rechaza el certificado | Certificado autofirmado | Acepta la excepción en `https://127.0.0.1:8443` o importa `/etc/labruta/tls/panel.crt` como autoridad de confianza. |
| «Token inválido» o bloqueo temporal | Token incorrecto o 5 fallos en 15 min | Espera al desbloqueo (el mensaje indica los minutos); usa el valor actual de `WEB_ADMIN_TOKEN` en `.env`. |
| Has perdido el token admin | — | En la VM: `grep ^WEB_ADMIN_TOKEN= ~/mybrute-bot/.env` (o rota el token desde *Sistema* si conservas una sesión abierta). |
| Cuenta en `Caducada` / captcha / 2FA | La sesión del sitio expiró o pide verificación | *Cuentas → Renovar sesión*, completa el login en la vista remota y pulsa «Sincronizar» (se hace solo al detectar el login). |
| Lock activo permanente o «Lock huérfano» | Proceso del bot interrumpido | El panel marca el lock huérfano si el PID ya no vive y lo limpia al lanzar el bot; si no, borra `data/bot.lock` con el bot detenido. |
| Ejecución en `409 bot_busy` | Hay un job activo, un login guiado o el lockfile ocupado | Espera a que termine el trabajo activo; revisa *Ejecuciones* y *Resumen*. |
| Job en `Fallido` | Salida ≠ 0 (sesión, nivel pendiente, lock, error del sitio) | Abre el resumen del job; corrige la causa y pulsa «Reintentar» (máx. 2) o relanza. |
| El timer no se ejecuta | `mybrute-bot.timer` o timer de usuario deshabilitado, o falta linger | `systemctl status mybrute-bot.timer`, `systemctl --user list-timers`, `loginctl enable-linger builder`; revisa el horario en *Automatización*. |
| No llegan notificaciones | `NOTIFY_EVENTS` filtra el evento o webhook mal configurado | *Automatización → Notificaciones*: revisa eventos activos y pulsa «Probar webhook» para ver canal, HTTP y error. |
| Disco o RAM altos | Logs, backups o perfil de Chromium | Revisa *Sistema*; `BACKUP_KEEP` controla la rotación de backups; los logs rotan por tamaño (`LOG_MAX_SIZE_MB`/`LOG_MAX_FILES`). |
| Scheduler no aplica cambios | `systemctl --user` sin sesión D-Bus en el servicio | Comprueba `linger` y `XDG_RUNTIME_DIR`; el resultado de `scheduler.apply` en la auditoría indica el error de `systemctl`. |

### 16.7 Tests, calidad y CI

```bash
npm run typecheck && npm run lint && npm run format:check
npm test          # build + tests unitarios, API, seguridad, integración y workers (Chromium + mock local)
npm run test:e2e  # Playwright: login/logout/Recordarme, tema, sync, level-up, login guiado, dry-run, lock, onboarding, rotación de token y móvil
```

Los tests nunca contactan el sitio real: usan `tests/helpers/mock-site.mjs` y entornos temporales. `npm run test:e2e` cubre el panel completo con Chromium headless, incluida la creación de brutos y la compra de slots con el worker real contra el mock. CI en `.github/workflows/ci.yml` (Node 24: typecheck, lint, formato, `npm test` y e2e). ESLint cubre el JavaScript (frontend, scripts y tests); el backend TypeScript se valida con `tsc --strict`. `README` y `CHANGELOG` documentan los cambios de esta versión.

### 16.8 Comandos rápidos del servicio

```bash
systemctl status labruta-web.service                 # estado
sudo systemctl restart labruta-web.service            # reiniciar
sudo systemctl stop labruta-web.service               # detener
journalctl -u labruta-web.service -f                  # logs en vivo
journalctl -u labruta-web.service -n 100 --no-pager   # últimas 100 líneas
curl -s http://127.0.0.1:3000/api/health              # salud del panel
curl -sk https://127.0.0.1:8443/api/health            # salud a través de nginx
```

---

## 17. Creación de brutos y compra de slots (`CREATE_*` / `SLOT_*`)

Fase `creation` del bot (entre el descubrimiento en `/hall` y el ciclo diario) y pestaña **Crear brutos** del panel. Reglas versionadas en `src/data/creation-rules.ts` (`labrute-create-2026-12-21`), lógica pura en `src/creation.ts` y Page Object en `src/pages/create.ts`.

### 17.1 Tabla de reglas verificadas

| Regla | Valor | Fuente (verificada 2026-12-21) |
|---|---|---|
| Longitud del nombre | 3–16 caracteres | Bundle real `index-fmB3veLo.js` v2.104.6; `Zenoo/labrute` `core/src/brute/isNameValid.ts` |
| Caracteres del nombre | `^[a-zA-Z0-9_-]*$` (sin tildes ni espacios) | Bundle real; `Zenoo/labrute` `isNameValid.ts` |
| Unicidad | Sin distinguir mayúsculas; al pulsar Validate el cliente consulta `GET /api/brute/:name/available` y solo envía `PUT /api/brute` si está libre. En la web real ese GET exige CSRF y las cabeceras anti-bot propias del cliente (`x-verif-x-*`): el bot no las replica, observa la respuesta del cliente | Bundle real; controlador `Brutes.ts`; sonda real 2026-12-21 |
| Creación | `PUT /api/brute` con `{ name, user, gender, body, colors, master, eventId }` → `{ brute, goldLost, newLimit }` | Bundle real; `Brutes.ts` |
| Apariencia | La genera el cliente (cuerpo y colores aleatorios); el servidor la valida. Botón real «Lock appearance» | Bundle real; `HomeView.tsx`, `getRandomBody.ts`, `getRandomColors.ts` |
| Límite por defecto | 3 brutos por cuenta | `prisma` `User.bruteLimit @default(3)`; `Brutes.ts` |
| Compra del slot | No hay endpoint separado: el cargo ocurre dentro de `PUT /api/brute` cuando brutos ≥ límite; el límite sube en 1 | Bundle real (`goldLost`, `newLimit`); `Brutes.ts` |
| Coste del slot | `round(500 + max(brutos − 3, 0) × 500 / 3)`: 4.º = 500, 5.º = 667, 6.º = 833 de oro | `getGoldNeededForNewBrute.ts`, `constants.ts` (`NEW_BRUTE_BASE_COST = 500`); wiki; `aria-label` real «You need N Gold to create a new Brute.» |
| Moneda | Oro (`gold`) | Wiki; UI real |
| Errores del servidor | 409 nombre ocupado / límite / palabras prohibidas; 501 nombre inválido; 400 parámetros; 403 usuario bloqueado | `Brutes.ts` |

### 17.2 Sin verificar (unknown → el bot se detiene)

| Dato | Estado | Comportamiento del bot |
|---|---|---|
| Lista de palabras prohibidas (`BannedWord`) y nombres reservados | unknown | Si el servidor rechaza el nombre por esta causa se clasifica como rechazo y se reintenta con el siguiente candidato; si se agotan, `paused_creation` (`name_taken`) y webhook. No se inventa la lista. |
| Tope máximo de brutos/slots (`maxSlots`) | unknown (no se encontró en el código oficial) | Solo se aplica el tope propio `SLOT_MAX_BRUTES` (0 = sin tope propio). |
| Tablas de paleta de apariencia | unknown | Se usa la apariencia aleatoria del cliente real; `CREATE_APPEARANCE=fixed` no inventa partes: reutiliza la apariencia generada y la bloquea. |
| Límite total de la cuenta en la UI | No visible | Si el coste mostrado es 0 (`canCreate`), los slots disponibles quedan como `null`; si es > 0, `slotsAvailable = 0`. |

### 17.3 Estrategia de compra (`SLOT_PURCHASE`)

- `off`: nunca compra ni crea si el coste es > 0; con coste 0 crea si `CREATE_ENABLED=true` y no se alcanzó `CREATE_TARGET_BRUTES`.
- `recommend`: calcula y registra `creation_planned` / `slot_purchase_planned` y entradas `status: "planned"` (`recommendationOnly: true`) en `state.json`; no pulsa Validate, no hace `PUT` ni gasta oro. También se usa con `DRY_RUN=true`.
- `auto`: compra solo si el coste está verificado por la UI (aria-label del botón de oro / tooltip), el saldo cubre `coste + SLOT_MIN_RESERVE`, no se supera `SLOT_MAX_BRUTES` (si > 0), el gasto del run no supera `SLOT_MAX_SPEND_PER_RUN`, no se supera `CREATE_MAX_PER_RUN` y hay confirmación (`SLOT_AUTO_CONFIRM=true` o `slotSpendConfirmedAt` en la cuenta, marcada tras una compra confirmada desde el panel). La primera vez sin confirmación se pausa con `confirm_required`.
- Datos dudosos (coste o saldo no verificables, cambio de UI) → `paused_creation` con motivo `unknown_data` y aviso por webhook; no se adivina.
- Motivos de pausa: `name_taken` (sin nombres libres tras `CREATE_NAME_MAX_ATTEMPTS`), `no_slots` (coste > 0 con compra `off`), `insufficient_funds` (saldo < coste + reserva), `confirm_required`, `unknown_data`. Salida del CLI: `3`. Evento webhook: `paused_creation` (`context.reason`).

### 17.4 Nombres e idempotencia

Orden de candidatos: `CREATE_NAMES` (lista propia) → plantilla (`CREATE_NAME_TEMPLATE`, `{n}` = 1, 2, …) → sufijos (`CREATE_NAME_SUFFIXES`) → números (`2`, `3`, …). Se omiten los candidatos inválidos y los ocupados: los ya conocidos en el estado y los que el cliente rechaza al pulsar Validate (`available: false`, sin `PUT`), con jitter entre intentos. En `recommend`/`DRY_RUN` no se pulsa Validate ni se consulta disponibilidad: se planifica el primer candidato válido y se marca `recommend_only`/`dry_run`. Si el número de brutos de la cuenta ya alcanzó `CREATE_TARGET_BRUTES`, no se hace nada. Cada creación se registra en `state.json.creations[]` (`name`, `at`, `cost`, `confirmedBy`, `status`, `recommendationOnly`) y cada compra en `slotPurchases[]`.

### 17.5 Ejemplo de DRY_RUN / recomendación

```bash
# Simulación: lee el estado real, calcula qué haría y lo registra sin crear ni gastar
CREATE_ENABLED=true CREATE_TARGET_BRUTES=2 SLOT_PURCHASE=recommend SLOT_MIN_RESERVE=100 npm run daily -- --dry-run

# Equivalente real solo cuando lo pidas explícitamente (requiere confirmación):
CREATE_ENABLED=true CREATE_TARGET_BRUTES=2 SLOT_PURCHASE=auto SLOT_AUTO_CONFIRM=true SLOT_MIN_RESERVE=100 npm run daily
```

Salida esperada en `recommend`/`DRY_RUN` (sin `PUT /api/brute` y sin cambio de oro):

```json
{"msg":"creation_planned","data":{"name":"Brute-1","cost":500,"gold":1200,"reason":"recommend_only"}}
{"msg":"slot_purchase_planned","data":{"cost":500,"goldBefore":1200,"goldAfter":700}}
```

Variables nuevas (ver `.env.example`): `CREATE_ENABLED`, `CREATE_TARGET_BRUTES`, `CREATE_NAMES`, `CREATE_NAME_TEMPLATE`, `CREATE_NAME_SUFFIXES`, `CREATE_NAME_MAX_ATTEMPTS`, `CREATE_MAX_PER_RUN`, `CREATE_APPEARANCE`, `SLOT_PURCHASE`, `SLOT_MIN_RESERVE`, `SLOT_MAX_BRUTES`, `SLOT_MAX_SPEND_PER_RUN`, `SLOT_AUTO_CONFIRM`.

Uso responsable: una sola cuenta por sesión, sin granjas multi-cuenta ni evasión de captcha/2FA; respeta los términos de EternalTwin.

## 18. Actividad en vivo y visor de peleas (`/api/stream`, `/api/live`, `/api/fights`)

### 18.1 Bus de eventos y persistencia

- `src/events.ts`: bus tipado con Zod (`liveEventSchema`) y 10 tipos: `run_started`, `brute_started`, `fight_started`, `fight_finished`, `level_up_pending`, `level_up_chosen`, `tournament_started`, `tournament_registered`, `paused`, `run_completed`. Cada evento lleva `runId`, `brute`, `account`, `ts` y `data`; los textos se sanean (`sanitizeText`/`sanitizeName`).
- El bot publica con `EventPublisher` en `data/events.jsonl` (`EVENTS_FILE`) sin duplicar lógica de negocio. Rotación por tamaño: `EVENTS_MAX_SIZE_MB` (5) y `EVENTS_MAX_FILES` (3). Un fallo de disco solo deja un `logger.warn` y nunca rompe la ejecución.
- El panel lee solo las líneas nuevas con `EventTail` (arranca desde el final del archivo, máx. 512 KB), las mete en un buffer circular acotado (`EventHub`, `EVENT_BUFFER_SIZE=500`) y deriva el estado por bruto con `LiveTracker` (misma lógica para el snapshot y para el directo).
- Eventos en vivo por SSE: `GET /api/stream` (sesión por cookie obligatoria). Emite `hello`, `snapshot` (al conectar o si `Last-Event-ID` ya no está en el buffer), `live` (con `id:` = `seq` del servidor, el evento, el bruto afectado, contadores y `activeRun`) y comentarios `: ping` cada `STREAM_HEARTBEAT_MS` (15 s). Límite `STREAM_MAX_CLIENTS` (8) → `429 too_many_connections`. El cupo se libera al cerrar la pestaña o al hacer logout.
- Cliente `web/js/sse.js`: `fetch` streaming con reconexión y backoff exponencial (2 s → 20 s + jitter), `Last-Event-ID` en cabecera y `?lastEventId=`, y estado visible (conectando / en directo / reconectando / sin conexión / límite / sesión caducada). La vista nunca queda congelada: mantiene los últimos datos y muestra un aviso con «Reconectar ahora».

### 18.2 Vista «En vivo»

- Estado actual por bruto (`idle`, `fighting`, `leveling`, `tournament`, `paused`), combate en curso (rival y nivel), último resultado y XP, última subida de nivel y pausa, contadores y línea de tiempo de las últimas acciones (máx. 20 por bruto y 60 globales en memoria).
- Indicador de conexión y «Último evento: hace X s». Estados de carga (skeleton), vacío y error con reintento.
- Render con `requestAnimationFrame` (throttling), `prefers-reduced-motion` respetado y región `aria-live="polite"` moderada (como mucho un anuncio cada 4 s y solo en eventos relevantes).

### 18.3 Vista «Peleas» y visor de la grabación real

- Cada combate guarda un registro compacto en `data/fights/<id>.json` con pasos, participantes, resultado, `seed` (null: no existe en la API actual), resumen y marca de degradado. Formato y esquema real en [`docs/fight-format.md`](docs/fight-format.md).
- Retención: `FIGHT_REPLAY_RETENTION_DAYS=30` (0 = sin límite de días) y `FIGHT_REPLAY_MAX_MB=50`; se aplica al guardar y antes de listar. La captura es pasiva (`FightPage.capture`): el bot navega a `/:bruto/fight/:id` y lee la respuesta `GET /api/fight/:id` del propio cliente; no replica CSRF ni cabeceras anti-bot. Desactivable con `FIGHT_REPLAY_ENABLED=false`.
- Página «Peleas»: tabla con filtros (bruto o rival, resultado, desde/hasta) y paginación (`pageSize` 10/20/50), estados de carga/vacío/error.
- Visor por defecto (`web/js/fight-viewer.js` + `web/js/turn-summary.js`): reproductor `<video>` propio con la grabación del render real del juego (`data/fights/<id>/replay.webm`). Controles: reproducir/pausa, velocidad 0,5×–4×, fotograma anterior/siguiente, barra de progreso, tiempo, pantalla completa y descarga; estados de carga, vacío («Generar grabación» y «Ver en el sitio oficial»), grabando (sondeo del estado) y error con reintento. El antiguo Canvas propio se retiró: los pasos de la repetición quedan como «Resumen de turnos» plegable solo si hay datos. Detalle del render oficial y de la licencia en [`docs/fight-render.md`](docs/fight-render.md).
- «Seguir en directo» (activado por defecto en Peleas): al llegar un `fight_finished` con repetición guardada, la lista se refresca y aparece un aviso flotante «Ver repetición» sin cambiar de pestaña ni interrumpir la reproducción actual. En «En vivo» cada tarjeta ofrece también «Ver repetición».

### 18.4 API y seguridad

| Método y ruta | Descripción |
| --- | --- |
| `GET /api/stream` | SSE en vivo (cookie de sesión; sin token CSRF por ser solo lectura). |
| `GET /api/live` | Snapshot actual: `activeRun`, `lastEventAt`, `brutes[]`, `counts`. |
| `GET /api/fights?brute=&result=win\|loss\|unknown\|all&from=YYYY-MM-DD&to=YYYY-MM-DD&page=&pageSize=` | Lista paginada de resúmenes (`items`, `total`, `page`, `pages`, `retention`). Validación Zod; query inválida → `400 invalid_query`. |
| `GET /api/fights/:id` | `{ fight, replay, recording, siteUrl }`; `recording` = `{ status: none\|pending\|recording\|ready\|failed, error, attempts, meta, videoUrl, posterUrl, downloadUrl }`; `id` con `^[A-Za-z0-9_-]{1,120}$`; `404` si no existe o caducó; `400` si el id no es válido. |
| `POST /api/fights/:id/recording` | Encola la grabación del render real de una pelea ya guardada (sesión + CSRF + `Origin`). Nunca lanza combates. `202` con `recording`; `409 replay_disabled` si `FIGHT_VIDEO_ENABLED=false`. |
| `GET /api/fights/:id/video` | Vídeo WebM con soporte de `Range` (`200`/`206`/`416`, `Accept-Ranges: bytes`); `?download=1` añade `Content-Disposition: attachment`. Exige sesión; nunca expone rutas internas. |
| `GET /api/fights/:id/poster` | Miniatura JPEG de la grabación (exige sesión). |

- Todos exigen sesión válida (mismo rate limit general de API); no exponen cookies, rutas internas, tokens ni URLs secretas. Los datos del juego se sanean al guardar y se escapan en el frontend (`esc`).
- Límites de memoria: buffer de eventos acotado, timelines acotadas, escritura SSE descartada para clientes lentos (>256 KB pendientes) y listado que solo lee resúmenes.

### 18.5 Tests y operación

- Unitarios: `tests/events.test.mjs` (esquema, saneado, rotación, tail, hub, tracker) y `tests/fights.test.mjs` (parser, degradado, motor determinista, FightStore).
- Integración: `tests/live-stream.test.mjs` (auth, snapshot, heartbeat, eventos en vivo, reconexión con `Last-Event-ID` y por query, snapshot con id inválido, límite 429, API de peleas, cierre en logout, reinicio desde `events.jsonl`).
- E2E (`tests/e2e/panel.e2e.mjs`): vista «En vivo» durante DRY_RUN, combate real contra el mock con repetición guardada, grabación automática del render (canvas animado del mock) y `replay.webm` listo, aviso «Seguir en directo», visor de vídeo (reproducir, pausa, velocidad 2×, fotograma ±, barra de progreso, descarga, enlaces, resumen de turnos), streaming con sesión y `Range` (401 sin sesión, 206 con sesión, 416 fuera de rango), fallo de grabación con visor roto y reintento manual, fallo de conexión SSE y reconexión, y capturas móviles.
- Cleanup: los archivos `data/fights/*.json` y las carpetas `data/fights/<id>/` (vídeo) caducan por retención (`FIGHT_REPLAY_RETENTION_DAYS`, `FIGHT_REPLAY_MAX_MB`); `data/events.jsonl` rota por tamaño. El panel no crece en RAM con el tiempo (buffer y timelines acotados).
- Referencias: `docs/fight-format.md` (esquema real, tabla de pasos, fixtures anonimizados en `tests/fixtures/`), `docs/fight-render.md` (render oficial, licencia y método de grabación), `.env.example` (variables nuevas), `CHANGELOG.md` (1.5.0).

## 19. Grabación del render real de la pelea (vídeo del visor)

### 19.1 Qué hace

- Un worker Playwright aparte (`src/web/replay-worker.ts`, `dist/web/replay-worker.js`) abre la página oficial `/:bruto/fight/:id` de una pelea **ya terminada** en un contexto anónimo y aislado (sin perfil ni credenciales en disco). Nunca lanza combates: solo abre la página y observa.
- Graba el canvas del juego con `canvas.captureStream()` + `MediaRecorder` (WebM VP8) a resolución y bitrate configurables (`REPLAY_WIDTH`×`REPLAY_HEIGHT`, `REPLAY_FPS`, `REPLAY_BITRATE_KBPS`). Copia el canvas oficial (500×300) a un lienzo 2D del tamaño configurado (por defecto 1000×600, 2×).
- Inicio: cuando el canvas es visible y el botón `aria-label="Pause"` existe. Final: aparece el botón `aria-label="Replay"` y el canvas queda estable `REPLAY_SETTLE_MS`; topes `REPLAY_TIMEOUT_MS` y `REPLAY_MAX_DURATION_MS`.
- Guarda en `data/fights/<id>/`: `replay.webm`, `poster.jpg` y `meta.json` (Zod). Retención compartida con las repeticiones: `FIGHT_REPLAY_RETENTION_DAYS` y `FIGHT_REPLAY_MAX_MB` (también borra la carpeta del vídeo al caducar el JSON del combate).
- Cola (`src/replay-queue.ts`, persistida en `data/replays.json`): estados `pending → recording → ready | failed`, máximo una grabación simultánea, reintento automático controlado (`REPLAY_MAX_RETRIES`, `REPLAY_RETRY_DELAY_MS`) y recuperación al reiniciar (lo que estaba «recording» vuelve a `pending`). Lockfile compartido con el bot (`LOCK_FILE`): si el bot se está ejecutando, el worker espera o falla sin grabar.
- Se encola sola al terminar un combate real (`fight_finished` con `replaySaved`, `REPLAY_AUTO=true`) o a mano con «Generar grabación» en el visor (`POST /api/fights/:id/recording`).

### 19.2 Variables nuevas

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `FIGHT_VIDEO_ENABLED` | `true` | Activa la grabación del render real. |
| `REPLAY_WIDTH` / `REPLAY_HEIGHT` | `1000` / `600` | Resolución del vídeo grabado (320–1920 × 180–1080). |
| `REPLAY_FPS` | `30` | Fotogramas por segundo de la captura (5–60). |
| `REPLAY_BITRATE_KBPS` | `2000` | Bitrate de vídeo en kbps (200–20000). |
| `REPLAY_TIMEOUT_MS` | `60000` | Espera máxima de carga y del canvas. |
| `REPLAY_MAX_DURATION_MS` | `120000` | Duración máxima de una grabación. |
| `REPLAY_SETTLE_MS` | `1500` | Espera de estabilidad del canvas tras aparecer «Replay». |
| `REPLAY_MAX_RETRIES` / `REPLAY_RETRY_DELAY_MS` | `1` / `3000` | Reintento automático y espera entre intentos. |
| `REPLAY_AUTO` | `true` | Encola automáticamente los combates recién jugados con repetición guardada. |
| `REPLAY_QUEUE_FILE` | `data/replays.json` | Estado persistido de la cola (junto a `STATE_FILE`). |

### 19.3 Tests

- `tests/replay-store.test.mjs`: guardado atómico, validación Zod/EBML, rutas seguras, retención por días y por tamaño, limpieza de temporales.
- `tests/replay-queue.test.mjs`: una sola grabación simultánea, orden FIFO, duplicados, deshabilitada, reintento automático, fallo permanente con reintento manual, «ok sin archivo» = fallo y recuperación desde disco.
- `tests/replay-worker.test.mjs`: integración contra el sitio simulado con canvas animado (WebM reproducible en Chromium, dimensiones, miniatura), fallo sin canvas y lockfile compartido con el bot.
- E2E del panel: grabación automática del combate simulado, visor de vídeo con todos los controles, streaming con `Range`, fallo de grabación y reintento.

### 19.4 Licencia y límites

- No se reutiliza código ni assets de `Zenoo/labrute` (código PolyForm Noncommercial 1.0.0; assets CC BY-NC-SA 4.0; ambos prohíben uso comercial). Solo se graba la página pública de la propia pelea para verla en local; ver [`docs/fight-render.md`](docs/fight-render.md).
- La página oficial no envía `X-Frame-Options` ni CSP en el documento de la pelea, pero no se incrusta en iframe: se enlaza con «Ver en el sitio oficial».
- Sin verificar: render en móvil real, cambios futuros de los `aria-label` del sitio, audio del juego (no se captura).

## 20. Auditoría 1.6, mapa del juego y rediseño del panel

- **Auditoría**: [`docs/audit.md`](docs/audit.md) revisa funcionalidades, deuda técnica, restricción «solo Playwright», seguridad, UX y riesgos de ban, con prioridades alta/media/baja y estado tras 1.6. El antiguo `docs/AUDIT.md` queda sustituido.
- **Mapa de funciones del juego**: [`docs/game-feature-map.md`](docs/game-feature-map.md) cruza rutas/componentes oficiales de `Zenoo/labrute` (`client/src/routes.tsx`) con lo soportado (Sí/Parcial/No/Unknown). No se reutiliza código ni assets (PolyForm Noncommercial / CC BY-NC-SA).
- **Restricción**: `tests/restriction.test.mjs` falla si el bot introduce `fetch`, HTTP propio, XHR, `route` o listeners de red fuera del módulo único de observación pasiva `src/http.ts` (ver auditoría, hallazgo R1). `cell.ts` ya no hace `fetch` dentro de `page.evaluate`.
- **Nuevas secciones del panel**: Inicio, Cuentas, Brutos, Crear brutos, Combates, Torneos (`GET /api/tournaments`, solo lectura), Clan (informativa, sin automatizar), Automatización, Ejecuciones, En vivo, Registros (`/api/logs` + SSE, exportable), Ajustes y Salud del sistema.
- **Barra superior**: búsqueda rápida (`/` o clic; Enter abre la primera coincidencia), selector de cuenta (filtra Brutos, Combates y Torneos) y estado SSE global. Barra lateral colapsable en escritorio (preferencia local `labruta_sidebar_collapsed`).
- **Ajustes**: tema claro/oscuro, barra compacta, idioma (tabla `es` en `web/js/i18n.js`), movimiento reducido, atajos (`Alt+1…9`, `Alt+B/T/A/S/I/C/F/L`, `/`, `Esc`), exportar/restablecer preferencias.
- **Exportación**: CSV (BOM, `;`) y JSON en Combates, Torneos y Registros.
- **Validación**: `tests/restriction.test.mjs` y e2e de navegación por las 13 secciones con capturas de escritorio (`sec-<tab>.png`) y móvil (`sec-mobile-<tab>.png`), búsqueda rápida, colapso, selector de cuenta y Ajustes.
- **Runbook rápido**: `npm ci && npm run build && npm test`; e2e con `npm run test:e2e` (`E2E_SCREENSHOTS=docs/screenshots` para capturas); despliegue con `scripts/install.sh`/`scripts/update.sh`; servicio `labruta-web.service` y comprobación `curl -fsS http://127.0.0.1:3000/api/health`.

## 21. Login de cuentas del juego (1.7.0)

- **Auditoría**: [`docs/login-flow.md`](docs/login-flow.md) documenta el flujo anterior, qué ve Playwright en cada caso y qué queda como *unknown* (duración real de la sesión de EternalTwin, selectores exactos de captcha/2FA/bloqueo en producción).
- **Añadir cuenta**: «Cuentas → Añadir cuenta» pide usuario, contraseña, etiqueta y (opcional) ID. El servidor abre un contexto Playwright aislado, rellena el formulario de EternalTwin, confirma la sesión, sincroniza la cuenta y sus brutos y guarda solo el perfil de navegador. La contraseña viaja por la conexión del panel (usa HTTPS o túnel SSH/localhost), se pasa al worker por `stdin`, se usa en memoria y nunca aparece en logs, SSE, errores, `state.json`, `accounts.json`, auditoría ni respuestas JSON.
- **Errores diferenciados**: credenciales incorrectas, captcha/2FA (`paused_challenge`, sin evadir; se ofrece «Login asistido»), cuenta bloqueada y sitio no disponible, con acción sugerida. Límite de 3 fallos/10 min por usuario y rate limit del panel. Un único login/renovación simultáneo con lockfile compartido con el bot.
- **Renovación sin credenciales**: keepalive ligero programado (≈2 veces al día con jitter; el servidor lo comprueba según `KEEPALIVE_ENABLED`/`KEEPALIVE_INTERVAL_MINUTES`) y botón «Renovar sesión» que reutiliza el perfil existente. Si la sesión caducó por completo y no hay credenciales guardadas, el estado pasa a `expired`/`paused_auth`, con aviso en el panel y webhook; la UI indica que hay que reintroducir las credenciales.
- **Almacén opcional cifrado**: casilla «Guardar credenciales cifradas para renovar automáticamente» (desactivada por defecto) con aviso de riesgo. AES-256-GCM por cuenta en `data/credentials.json` (0600); clave maestra `CREDENTIAL_KEY` en `.env` (0600) o `CREDENTIAL_KEY_FILE` (0600) fuera del repo. «Borrar credenciales» elimina la entrada; la contraseña no se puede ver desde la UI y solo se descifra en memoria durante la renovación.
- **UX**: tarjeta con badge (activa, caduca pronto, caducada, reto pendiente), usuario, último login, próxima comprobación y caducidad si se conoce; acciones «Renovar sesión», «Reintroducir credenciales», «Sincronizar», «Login asistido», «Borrar credenciales» y «Eliminar cuenta» (borra perfil y credenciales con confirmación). Asistente paso a paso con SSE (`account-login`: conectando → verificando → sincronizando brutos), campo de contraseña con mostrar/ocultar y `autocomplete` correcto.
- **Seguridad y modelo de amenazas**: endpoints tras cookie HttpOnly + CSRF + rate limit + auditoría sin secretos; perfiles aislados por cuenta; sin capturas del formulario de contraseña; sin multicuenta masiva. Si alguien accede al disco del servidor *y* a la clave maestra podría descifrar las credenciales guardadas: por eso el almacén es opcional y desactivado por defecto. El panel debe exponerse solo en localhost, túnel SSH o HTTPS.
- **Límites conocidos**: la duración real de la sesión de EternalTwin no está medida; el keepalive reduce el riesgo pero no garantiza renovación si el sitio aplica un TTL absoluto; los selectores del formulario y de captcha/2FA pueden cambiar (se informa como error claro, sin evadir).
- **Tests**: `tests/login-flow.test.mjs` (AES-256-GCM, clave maestra/permisos, almacén, redacción, estados, límite de intentos, keepalive; integración Playwright contra el sitio simulado con login correcto, credenciales erróneas, captcha, 2FA, bloqueada, caducidad sin/con credenciales y keepalive; la contraseña no aparece en stdout/stderr/logs/accounts.json). E2E del asistente, renovación con perfil y con credenciales cifradas, borrado de credenciales y eliminación de cuenta.

---

## 22. Guía de modos de interfaz: Normal y Avanzado (1.8.0)

El panel tiene dos modos con las mismas funciones, pero con distinto nivel de
detalle. La preferencia se guarda por usuario en el servidor
(`data/ui-prefs.json`, solo el modo; sin secretos) y se replica en
`localStorage` como respaldo. El conmutador «Normal / Avanzado» está siempre en
la barra superior y también responde a `Alt + M`.

### Modo Normal (por defecto)

Pensado para el uso diario. Máximo 5 entradas de navegación:

- **Inicio**: frase de estado («Todo en orden» o «Necesita tu atención»),
  alertas accionables («Renovar sesión», «Elegir mejora»), resumen del día
  (combates, victorias, derrotas y XP), botón **Ejecutar ahora** e interruptor
  **Automático** (activa o pausa el horario diario). «Ejecutar ahora» siempre
  pide confirmación porque puede jugar combates reales.
- **Mis brutos**: tarjetas simples con nombre, nivel, combates restantes y
  aviso de subida de nivel con **Elegir mejora**.
- **Cuentas**: añadir cuenta, ver el estado de la sesión y **Renovar sesión**.
  Las opciones técnicas (credenciales cifradas, borrar, eliminar, login
  asistido, límites) quedan en Avanzado.
- **Peleas**: últimas 5 peleas con resultado y botón **Ver**.
- **Ajustes**: estrategia de mejora («Recomendada», «Preguntarme», «Primera
  opción») y horario simple («Cada día a las…», UTC) más el tema claro/oscuro.

Un enlace discreto **Más opciones** lleva a la sección avanzada relacionada y
ofrece activar el modo Avanzado.

### Modo Avanzado

Muestra todas las pestañas y opciones que ya existían: Crear brutos, Torneos,
Clan, Automatización (scheduler detallado, límites, jitter, webhooks),
Ejecuciones, En vivo, Registros y Salud del sistema. En Ajustes aparecen
secciones plegables con descripción y valor por defecto para: estrategias por
bruto/cuenta, perfiles y pesos de build, credenciales cifradas, scheduler,
límites y jitter, ventana horaria, DRY_RUN, creación/compra de slots, webhooks,
logs y eventos, cola de grabaciones, retención, salud, auditoría, exportaciones
y configuración `.env` no sensible.

El botón **Restaurar valores por defecto** guarda valores seguros: simulación
activada (`DRY_RUN=true`), estrategia manual, sin creación ni compra de slots,
notificaciones para todos los eventos, jitter 300 s y horario desactivado. No
borra cuentas, brutos ni credenciales. Las acciones de riesgo (ejecución real,
borrados, credenciales, gastos, desactivar DRY_RUN, activar horario en real)
siguen pidiendo confirmación explícita en ambos modos.

### Detalles de diseño

- Registro único `web/ui-registry.js`: cada pestaña y ajuste declara
  `level: 'normal' | 'advanced'`; la navegación, la búsqueda rápida y las
  secciones avanzadas se generan desde ahí. Inventario completo en
  `docs/ui-inventory.md`.
- Enlaces profundos: `#seccion` funciona en ambos modos. Si la ruta es
  avanzada estando en Normal, el panel ofrece activar Avanzado.
- Asistente de primera configuración en 3 pasos: añadir cuenta → elegir
  estrategia → activar automático. Se puede omitir y reabrir desde la barra
  lateral.
- Accesibilidad: foco visible, `aria-pressed` en el conmutador, `aria-current`
  en la navegación, diálogos `role="dialog"` + `aria-modal`, skip link,
  `prefers-reduced-motion` y contraste con los tokens del tema.
- Tests: `tests/ui-registry.test.mjs` (registro y filtrado) y
  `tests/e2e/modes.e2e.mjs` (arranque, asistente, persistencia, tareas de
  Normal, avanzado, riesgo con confirmación, enlaces profundos y accesibilidad
  básica).

## 23. Torneos, rangos, prioridad y ficha de bruto (1.9.0)

### Torneos (`docs/tournaments.md`)

- Inscripción diaria idempotente por bruto (clave `bruto + fecha + tipo`),
  con jitter y respeto a exclusiones. La fecha es `hoy + 1 día` en UTC.
- Tras el ciclo diario, la fase `tournamentResults` abre `/:bruto/tournaments`
  con Playwright y lee **solo el DOM** (texto visible). Backfill acotado a los
  últimos 10 resultados por bruto con ritmo (`tournament_history_read`).
- Resultados en `state.tournaments[]`: fecha, tipo, resultado, ronda, V/D,
  puesto (`2^(6 − victorias)`), oro, XP y verificación. Un resultado verificado
  nunca se degrada a `unknown`; lo no verificable queda `unknown`.
- Panel (Avanzado → Torneos): torneo de hoy, historial filtrable/exportable,
  tasa de éxito por bruto (sin contar inscripciones sin resultado) y gráfico SVG
  ligero; eventos SSE `tournament_registered` y `tournament_result`.

### Rangos (`docs/ranks.md`)

- Escalera oficial de 12 rangos (`ranking` 11 → 0; el panel muestra
  `Rango 1/12` … `Rango 12/12`). Victorias de torneo necesarias: `12 − ranking`
  y `12 + ascensiones` en el rango máximo.
- Al subir de rango el sitio reinicia el bruto a nivel 1 (conserva primer bonus
  y ascensiones). El bot lo detecta (`rank_up`, `ascend` o
  `level_reset_unknown`) y **no lo trata como error**: guarda `rank`,
  `ascensions`, `rankHistory[]`, emite `rank_changed` y lo muestra en la
  insignia de cada bruto y en la pestaña Avanzado → Rangos (escalera, progreso,
  requisitos y línea de tiempo).

### Estrategia `priority` (`src/levelup-priority.ts`)

- Prioridad fija: **mascotas > habilidades > armas > estadísticas**.
- Desempate determinista dentro de la categoría: sinergia con lo ya poseído >
  efecto verificado (mascota con menor `hpMalusPct`, estadística con más puntos
  y preferencia fuerza > agilidad > velocidad > vida, mejora) > no repetir
  habilidad/arma con 3 copias > orden de pantalla.
- Solo elige opciones validadas (nombre de API para pet/skill/weapon; valor
  numérico para stats). Si ninguna opción se puede validar en el DOM, pausa con
  `paused_level_up`, notifica y no pulsa nada (`no_valid_option_or_unknown_data`).
- `LEVEL_UP_RECOMMEND_ONLY=true` y `DRY_RUN=true` recomiendan sin pulsar.
- Registra en `levelUps[]`: `choiceCategory`, `alternatives`, `reason`,
  `engineVersion` (`priority-1.0.0`). Disponible por bruto, cuenta y global en
  el panel y en `.env.example`.

### Ficha de bruto

- Retrato: captura del elemento visual oficial de la celda con Playwright
  (`POST /api/brutes/:name/portrait`, worker `src/web/portrait-worker.ts`),
  guardada en `data/portraits/<bruto>.png` (uso privado, retención 30 días,
  máximo 8 MB; no se copian assets del juego al repositorio). Si falla, avatar
  SVG genérico propio y motivo visible.
- Stats con barras, rejillas de armas/habilidades/mascotas, rango, nivel, XP e
  historial de mejoras y combates. El build se lee del DOM (`cell_dom`) y se
  completa con el build pasivo (`cell_data`); si falta, `unknown`.

### Rediseño y verificación

- Crítica y sistema de diseño en `docs/design-critique.md`; tokens de
  elevación, componentes nuevos (escalera, barras, gráfico SVG, ficha),
  responsive a 720 px y `prefers-reduced-motion`.
- Tests nuevos: `tests/tournaments.test.mjs`, `tests/ranks.test.mjs`,
  `tests/levelup-priority.test.mjs`, `tests/storage-model.test.mjs`,
  `tests/features-integration.test.mjs` y `tests/e2e/features.e2e.mjs`.
- Capturas: `docs/screenshots/escritorio-{torneos,rangos,ficha-bruto,ficha-bruto-capturada}.png`
  y `docs/screenshots/movil-{torneos,rangos,ficha-bruto}.png`.

### Correcciones 1.9.1 (lectura real, retrato y única fuente de estrategias)

- **Estrategia `priority` en una única fuente de verdad**: `src/levelup-strategies.ts`
  define ids, etiquetas y descripciones. La usan `config.ts` (Zod), `accounts.ts`,
  el servidor, el bot y el cliente: el panel sirve `/strategies.js` generado desde
  ese módulo (no hay listas duplicadas en `web/`) y expone `GET /api/meta`. El fallo
  «Estrategia LEVEL_UP no válida» venía de un backend antiguo en ejecución; el
  código actual acepta `priority` en global, cuenta y bruto (probado por API y e2e).
- **Lectura real de la celda** (`docs/cell-dom.md`): nivel, XP (`aria-label="a / b"`),
  clase/destino, Vida/Fuerza/Agilidad/Velocidad, rango (`href` `/ranking/N` y puesto
  global), habilidades poseídas (icono con opacidad completa + tooltip de descripción
  e icono capturado del DOM), armas/mascotas y hitos por nivel desde `/:bruto/destiny`,
  y últimos combates de la celda. Lo que el sitio no expone (icono/descripción por
  arma, XP total, ascensiones) queda «No disponible en el sitio», nunca inventado.
  Selectores en `src/selectors.ts` (`SELECTORS.cell.dom`), parsers puros en
  `src/cell-dom.ts`, fixtures anonimizadas en `tests/fixtures/cell-*.html`.
- **Retrato real**: se guarda el PNG oficial que el sitio pinta en `<img alt="<bruto>"
  src="data:image/png;base64,…">` (resolución nativa ~2×, transparente); si no está,
  screenshot del elemento a 2× sin fondo, y `[data-mb-brute-visual]`/canvas como
  respaldo de mock. `POST /api/brutes/:name/sync` (lee celda + `/destiny` y captura) y
  captura automática al sincronizar la cuenta y tras cada subida de nivel.
- **Ficha profesional**: cabecera con retrato real, nivel, rango, clase y barra de XP
  (`a / b`); estadísticas con barras; rejillas de armas/habilidades/mascotas con icono,
  nombre y descripción; línea de tiempo de evolución de nivel; combates recientes del
  sitio y registrados por el bot; estados «Sin leer todavía» vs «No disponible en el
  sitio»; botones «Sincronizar bruto» y «Recapturar personaje».
- **Verificación real (solo lectura) con `sdaadsdasf123`**: retrato 378×620, nivel 4,
  rango 1/12, clase Padawan, XP 2/9, Vida 82 / Fuerza 2 / Agilidad 5 / Velocidad 7,
  armas Sai y Knife, habilidades Treat y Lightning Bolt con descripción e icono,
  subidas de estadística y 6 combates recientes. Capturas:
  `docs/screenshots/real-ficha-desktop.png` y `real-ficha-movil.png`; la captura de la
  entrega anterior se conserva como `real-ficha-antes-entrega-anterior.png`.

## 24. Rango y torneos en la ficha del bruto (1.10.0)

Diseño y decisiones en `docs/brute-tournament-ux.md`.

- **Cabecera de la ficha**: insignia de rango con color de categoría, barra de
  progreso (`role="meter"`) y requisito en una frase; chip del torneo de hoy
  (`No inscrito`, `Inscrito · HH:MM`, `En curso`, `Finalizado · ronda/puesto`,
  `No disponible`, `Sin leer todavía`) y botón «Inscribir» solo si procede, con
  confirmación. El progreso cuenta solo torneos diarios ganados y verificados
  desde el último ascenso; sin historial leído queda unknown.
- **Sección «Torneos y rango»** en la ficha: escalera de 12 rangos (actual,
  superados y futuros), resumen (jugados, títulos, mejor ronda, tasa de éxito,
  recompensas, racha), rendimiento por torneo y nivel por rango (SVG ligero),
  victorias/derrotas por ronda, historial filtrable y paginado con rango antes →
  después y enlace «Ver en el sitio», línea de tiempo unificada (ascensos con
  aviso de reinicio a nivel 1, subidas de nivel y torneos) y estados vacíos con
  «Sincronizar torneos». En modo Normal solo lo esencial; escalera, gráficos,
  tabla por ronda y línea de tiempo se muestran en Avanzado.
- **Vista global Torneos**: tabla de hoy por bruto con rango, estado, última
  ronda y «Inscribir»; botón «Inscribir pendientes (N)» que respeta brutos
  excluidos e inscripciones futuras (máx. 25).
- **Lectura DOM**: `SELECTORS.cell.dom.tournaments*`, `extractTournamentRowsRaw`
  (tabla MUI `Date | Tournament | Result` con fallback a enlaces),
  `parseTournamentRows` (fecha `DD/MM/YYYY` → ISO, ordinales, `wins = 6 − log2(puesto)`
  solo en diario), backfill acotado y dedupe. `tournamentPrompt` y
  `tournamentsReadAt` en `state.json`.
- **Worker y API**: `dist/web/tournament-worker.js` (`sync` y `register`),
  `POST /api/brutes/:name/tournaments/sync`, `POST /api/brutes/:name/tournament/register`
  (409 `brute_excluded` / `bot_busy`) y `POST /api/tournaments/register-bulk`.
  Eventos en vivo `tournament_registered`, `tournament_result`, `rank_changed`.
- **Estilos**: `web/styles-rank-tourney.css` (tokens, tema claro, responsive y
  `prefers-reduced-motion`).
- **Tests**: `tests/brute-tournament-ux.test.mjs` (parser con fixture
  anonimizada, progreso, estados de hoy, resumen, rango antes/después y línea de
  tiempo), `tests/tournaments-integration.test.mjs` (worker: historial DOM,
  ascenso con reinicio, inscripción y torneo en curso/sin datos),
  `tests/tournaments-panel.test.mjs` (API, exclusión, CSRF, estáticos) y e2e en
  `tests/e2e/features.e2e.mjs` (ficha Normal/Avanzado, historial filtrado,
  Inscribir con confirmación y vista global).

## 25. Inscripción automática en torneos y descripciones en español (1.11.0)

- `AUTO_TOURNAMENT_REGISTER=on|off` (por defecto `on` = comportamiento anterior)
  con precedencia bruto → cuenta → global. Respeta exclusiones, ventana horaria
  (`TIME_WINDOW_START/END`) y hora preferida con jitter
  (`TOURNAMENT_PREFERRED_TIME`, `TOURNAMENT_JITTER_MAX_SECONDS`).
- `RUN_FIGHTS`/`RUN_TOURNAMENTS` o `--fights-only`/`--tournaments-only` separan
  combates e inscripción. Botones «Inscribir» en ficha, cuenta y masivo, con
  confirmación, bloqueo por lockfile e idempotencia
  (`tournament_already_registered_*`). `DRY_RUN` y modo recomendación solo
  planifican (`outcome: "planned"`).
- Descripciones en español: catálogo propio (`src/data/catalog.es.ts`, Zod),
  parser de tooltips, caché privada en `data/item-descriptions.json` (fuera de
  git) y «Descripción no disponible» con motivo si no hay texto verificado.
  Detalle de fuentes, licencia y UI en `docs/i18n-descriptions.md`.

## 26. Cliente de API directa (`src/api-client.ts`)

- **Módulo HTTP único autorizado** del workspace (lo regula
  `tests/restriction.test.mjs`): ninguna otra parte del bot hace fetch propio;
  el observador pasivo `src/http.ts` sigue solo registrando tráfico.
- **Primitivas de labrute**: `ta`/`na` (PRNGs de canary), `canaryHeaders`
  (cabecillas `x-verif-x-*` con valor base6→base36 ×1e12, cuenta exacta
  exigida por `checkPredictableHeaders`) y `fpeTransform` (transformación FPE).
- **`synthesizeVisitorId`**: visitorId `v2:<32hex>:none` para el cliente
  directo; en flujo de navegador el `x-fp` es el visitorId devuelto por
  `POST /api/fpe`.
- **`ApiClient`**: cabecera de versión `Bi='2.105.2'`, prefijo de sitio
  `https://brute.eternaltwin.org` en orígenes conocidos y **11 endpoints**
  (celda bruta, combates disponibles/oponentes, level-up, combates y torneos).
- Plan de evasión de baneos (rev 3, mapa de endpoints y orden de migración):
  `docs/ban-evasion.md`. La migración de las funciones de juego del navegador
  a API directa sigue el orden §8 del plan.
