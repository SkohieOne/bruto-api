# Evención de bans en elBruto (eternaltwin.org) — análisis y plan

Fecha: 2026-12-28 (rev. 3). Fuentes: código fuente **`Zenoo/labrute`** (servidor,
controladores y utils — `/home/builder/labrute`), bundle del SPA (`/tmp/brute-assets/`),
schema Prisma filtrado en el bundle, y repo del bot `~/elbruto-deepseek`
(`/home/builder/elbruto-deepseek`, rama `main`). El servidor en producción es cerrado;
`labrute` es la variante oficial de et/brute de la que deriva el cliente.

## 1. Qué envía el cliente en cada llamada API

| Cabecera | Origen |
|---|---|
| `Accept: application/json` | estático |
| `x-csrf-token` | `GET /api/csrf` → `localStorage.setItem('csrfToken', token)`; enviado por el wrapper `Y` |
| `x-fp` | visitorId de FingerprintJS v5.2.0 OSS (`x-fp`); el servidor devuelve `{visitorId,eventId}` en `POST /api/fpe` (payload ofuscado con `Go()`) |
| `x-brute-version` | versión de build (`Bi`); el servidor exige **igualdad exacta** con `Version` (403 `outdatedVersion` si no) |
| `x-brute-lang` | `document.documentElement.lang \|\| 'en'` |
| `x-verif-x-<random>` | `aa()` (cliente) / `getPredictableHeaders()` (servidor): **1–7 cabeceras canarias por llamada** |
| cookies | `credentials: 'include'` (session + cookie `browserId`) |

**Canarios no son aleatorios — son deterministas.** El servidor verifica
`checkPredictableHeaders(csrfToken)`: seed `labrute-header-verification-<csrfToken>`,
`numHeaders-<seed>` cabeceras (1–7), nombres `${PREFIX}<base36 floor(seed*1e6)>`,
valores base36 `floor(seed*1e12)`; exige **count y valores exactos** (si no → `throw new
Error('Bot')`). El cliente `aa()` es el espejo. Por tanto el bot directo debe regenerar
estas cabeceras desde su `csrfToken` (mismo PRNG), no inventar valores por llamada.

Payloads POST (p.ej. `/api/fpe`) se ofuscan con `Go()`: JSON → XOR con bytes de
`ca(n,t)%256` → reversa → intercambio de pares → codificación byte → base64.

## 2. Qué registra el servidor

Schema Prisma filtrado en el bundle:

- `AccountObservation`: `fingerprint`, `visitorId`, **`ja3Hash`, `ja4Hash`**, `ip`, `formatVersion`, `observedDay`
- `AccountActivitySample`: `userId`, `browserId`, `fingerprint`, `ip`, `observedAt`
- `User`: `bannedAt`, `banReason`, `banAppealCode`, `appealReference`, `fingerprints`, `browserIds`, `ips`, `sharedBrowserId`, `termsAccepted`

Enumerados de ban (`Si`): `multipleAccounts`, `apiAbuse`, `unwelcomeBehavior`,
`eternaltwin_disabled`, `innapropriateName`, `innapropriateBruteName`.

Variants del sitio: `brute`, `labrute`, `mybrute`, `elbruto`, `meinbrutalo` → `*.eternaltwin.org`.

### Reglas de grabación de observaciones (`recordAccountObservation`)

- Se llama en `auth()` **solo cuando `!skipFingerprintCheck`** (es decir: en requests
  normales con sesión, NO en la propia `authenticate`) y tras registrar la identidad en
  `authenticate`. Throttle: 1 escritura por 5 min por (usuario, browserId).
- Se **omite** si no hay `validHeaders`, o si `browserId`/fingerprint no resuelven/parsan.
  → JA3/JA4 solo se registran cuando las cabeceras canarias son válidas.
- `ja3Hash`/`ja4Hash`: `getTlsFingerprints` lee cabeceras **`et-ja3`/`et-ja4`** (las pone
  el proxy TLS que da delante del servidor) → sha256. Formato de fingerprint:
  `v2:<32hex visitorId>:(ja4|ja3|none):<64hex sha256>`; JA4 preferido sobre JA3.
- `auth()` además: push de `browserIds` (historial), push de `ips`, `lastSeen` diario,
  `connectedDays`.

## 3. Compuertas por request (lo que debe pasar el cliente directo)

### `securityCheck.ts` (middleware, 89 líneas)

- Exentos de cabeceras/huella: `/api`, `/api/is-ready`, `/api/user/*/done`, `PATCH /api/user/disconnect` (CSRF corre primero).
- `checkPredictableHeaders` falla y **sin session hash** → 403 `Invalid predictable headers`; **con sesión** → `validHeaders=false` y el request sigue (pero…).
- `/api/fpe` omite comprobaciones de fingerprint/browserId.
- `x-brute-version` debe igualar `Version` exactamente (403 `outdatedVersion`).
- `getBrowserId(req)` debe resolver (cookie firmada httpOnly 10 años o `randomUUID()`); si no → 403 `Missing or invalid browser ID`.
- Cabecera de fingerprint: string no vacío que pasa `isFingerprintFormatValid`; si no → 403 `Invalid or outdated fingerprint format`.

### `auth()` (llamado por cada controlador tras el middleware)

Orden de verificaciones: fingerprint ∈ `user.fingerprints` (si no `skipFingerprintCheck`)
→ `browserRestricted` (403 `banned`) → `fingerprintRestricted` (403 `fingerprintBanned`) →
**`validHeaders`** → `lockAuthenticatedRequest` → observaciones → ips.

**Punto crítico**: aunque el middleware deje pasar con `validHeaders=false` (caso con
sesión), **`auth()` lanza 403 `headers-tampering`** (`logSecurityRejection`). Es decir:
las **cabeceras canarias son obligatorias en TODA llamada autenticada**; no hay camino de
sesión que las excuse. `apiAbuse`/`unwelcomeBehavior` solo existen en el enum de `Si`
(sin detección automática en servidor) → son bans manuales de admin.

## 4. Reglas finales de ban (qué dispara sanciones)

### Automático (único automático: `multipleAccounts`) — worker diario `enforceMultipleAccountCases`

- Política v1; señales soportadas: **`(browser, umbral 3, browserId)`** y
  **`(fingerprint-ip, umbral 30, fingerprint+ip)`** (`accountObservations.ts`, SQL de 7 días).
- Detección: ventana 7 días, `formatVersion=2`, no-banned, excluye `SharedBrowserExemption`;
  señal browser `COUNT(DISTINCT userId) > 3` por browserId; señal fingerprint-ip
  `COUNT(DISTINCT userId) > 30` por (fingerprint, ip).
- Ejecución: transacción diaria acotada, **re-check de evidencia** al ejecutar, cohortes
  congeladas en `MultipleAccountCaseAction` ('pending'), ban por usuario con
  `banUserInTransaction(BanReason.MULTIPLE_ACCOUNTS, …, appealCode)` (admin/rol exempt;
  `banUser` valida reason ≠ `eternaltwin_disabled`, length ≤ 500).
- **Limpieza**: `cleanupAccountObservations` borra observaciones > 30 días.
- `multipleAccountScore.ts`: score de prioridad de revisión (tope 95) — **no es sanción automático**.
- Resolución de apelaciones y casos: **admin-only** (`MultipleAccountCases.ts`: create/list/get/review, `resolveAppeal` con `{code}`).

### Manual/admin (sin detección automática en servidor)

Endpoints (todos `auth({admin:true})`):

| Ruta | Handler |
|---|---|
| `PATCH /api/user/ban` / `PATCH /api/user/unban` | ban/unban de cuenta (`bannedAt`, `banReason`, appeal code) |
| `GET /api/user/banlist` | lista de baneados |
| `PATCH /api/user/fingerprint/ban|unban` | `setIdentifierRestriction('fingerprint')` — restringe la huella entera |
| `PATCH /api/user/browser/ban|unban` | `setIdentifierRestriction('browser')` — restringe el browserId |
| `GET/POST/DELETE /api/user/known-fingerprints` | huellas conocidas exempt (list/add/remove) |
| `GET/PATCH/DELETE /api/user/shared-browser(:id)` | browser compartido + exempt de SharedBrowserExemption |
| `PATCH /api/user/transfer-brute` | transfiere un bruto a cuenta destino que comparte fingerprint (`bruteLimit`, creado antes 2026-04-20) |
| `GET /api/user/:id` | consulta admin: securityHistory/banHistory/duplicates, códigos de apelación |
| `GET /api/user/related-accounts` | pistas de investigación (`browserId\|fingerprint\|ip`) |

`API_ABUSE`/`UNWELCOME_BEHAVIOR` viven **solo en `core/src/constants.ts`** (enum `Si`):
no hay worker ni middleware que los aplique → los imponen admins a mano.

## 5. Flujo de evento de huella (`/api/fpe` → `authenticate`)

- `POST /api/fpe`: `readFP` (decode ofuscado) → valida visitorId 32 hex → `createFingerprint`
  con hashes TLS (et-ja3/et-ja4) → browserId firmada/httpOnly 10 años o randomUUID →
  responde `{eventId, visitorId}` (omite checks de fingerprint/browserId).
- Receipt `fpe2.<keyId>.<claims>.<sig>` (HMAC `labrute:fingerprint-event:v2` con fpAesSecret):
  claims `{v:2, purpose:'fingerprint-registration', fingerprint, browserHash:
  sha256('labrute:fingerprint-browser:<browserId>'), issuedAt, expiresAt=+900s, nonce,
  payloadHash}` — vida 15 min.
- `POST /api/user/authenticate {eventId}`: `verifyFingerprintEvent` → `auth(skipFingerprintCheck:true)`
  → `registerFingerprintIdentity` si no está en `fingerprints` → `recordAccountObservation`.
  En fallo → `revokeSession` + fallback `{modifiers, currentEvent, version}`. En éxito →
  `{user: toAuthenticatedUser, modifiers, currentEvent, version}`.

## 6. Vectores de detección → evasión

1. **JA3/JA4 TLS** — huella TLS por observación (`et-ja3`/`et-ja4`). `fetch`/undici de Node y curl difieren de Chrome. Vector principal contra llamadas directas.
2. **Correlación visitorId** — FingerprintJS vincula cuentas con misma huella → `multipleAccounts`. Umbral 30 por (fingerprint, ip).
3. **Correlación browserId** — >3 cuentas por browserId → ban automático. Umbral bajo (3).
4. **Canarios `x-verif-x-*`** — deterministas desde csrfToken; bot que no los regenera → `headers-tampering` 403.
5. **`x-fp` / `x-csrf-token`** — ausente o caducado → automatización.
6. **`x-brute-version`** — debe coincidir exacto con `Version` del servidor.
7. **Comportamiento** — `unwelcomeBehavior` (manual/admin): timings regulares, sin jitter.
8. **Restricciones de identifier** — `banFingerprint`/`banBrowser` administrativos bloquean la huella/browserId en conjunto.

Regla de evasión: **mantener cada (cuenta × perfil) con browserId + visitorId propios**,
nunca compartir browserId entre cuentas (umbral 3), nunca compartir (visitorId, ip) más de 30
cuentas, y regenerar canarios desde el csrfToken en cada llamada.

## 7. Estado actual del bot (estructura verificada)

`elbruto-deepseek` usa Chromium persistente headless (sin stealth, sin evasión — comentario
explícito en `src/browser.ts`) → JA3/JA4 son de Chrome real. **Observación pasiva única:**
`src/http.ts` (95 líneas, `ApiResult`, `waitForApiResponse`) escucha respuestas con
`page.waitForResponse`; **el bot no hace ninguna llamada HTTP propia al juego**.

**8 puntos de observación** (`src/pages/*.ts`), todos capturando lo que el cliente del sitio
ya pide:

| Punto | Endpoint observado | Función |
|---|---|---|
| `pages/arena.ts:170` | `POST/PATCH /api/fight` | combates de arena |
| `pages/cell.ts:126` | `GET /api/brute/:name/for-hook/` | snapshot del bruto (celda) |
| `pages/cell.ts:548` | `PATCH /api/tournament/:id/register` | registro en torneo |
| `pages/create.ts:214` | `GET /api/brute/:name/available` | disponibilidad del nombre (con su CSRF y cabeceras propias; **el bot no las replica**) |
| `pages/create.ts:225` | `PUT /api/brute` | creación del bruto |
| `pages/fight.ts:25` | `GET /api/fight/:id` | repetición (el cliente real la pide en **otro origen**: `https://brute.eternaltwin.org/api/fight/:id?`) |
| `pages/levelup.ts:136` | `GET /api/brute/:name/level-up-choices` | opciones de level-up |
| `pages/levelup.ts:238` | `PATCH /api/brute/:name/level-up` | envío de level-up |

**`page.evaluate`** (17 usos, solo DOM — sin fetch): `src/portrait.ts`, `src/pages/levelup.ts`,
`src/pages/cell.ts`, `src/ui.ts`, `src/cell-dom.ts`, `src/web/replay-worker.ts`.

**`src/bot.ts`** (2414 líneas) — puntos de enchufado por método: `run()`, `discoverBrutes()`,
`runSyncLoop()`, `runDailyLoop()`, `runFightsForBrute()`, `runTournamentLoop()`,
`runTournamentHistoryLoop()`, `requestLevelUpFromWebhook()`, `handleLevelUp()`,
`runCreation()`, `handleRunError()`, `finishRun()`.

**Contrato `tests/restriction.test.mjs` (118 líneas)** — bloquea la migración directa:

1. Ningún módulo del bot hace fetch ni HTTP propio (`fetch(`, `https.request/get(`, `node-fetch`, `undici`, `axios`, `got(`).
2. Ningún `page.evaluate` contiene fetch/XHR/beacon en su texto (mata la opción A de browser-proxy si se usa `fetch` in-page).
3. Los listeners de red solo viven en `src/http.ts`.
4. Quien observa respuestas lo hace vía `waitForApiResponse` importado de `../http.js`.

→ Opciones A/B del §8 rompen las reglas 1 y 2: la migración debe **ampliar el contrato**
(excepción documentada para el cliente API) o la suite queda en rojo. `docs/audit.md` marca
`http.ts` como prioridad alta a retirar.

Brecha: **no hay cliente API directo** que replique `aa()`/`getPredictableHeaders`, CSRF,
`x-fp` ni cabeceras de versión/idioma.

## 8. Plan de evención

### Opciones

| # | Opción | TLS/JA3 | Huella | Esfuerzo |
|---|---|---|---|---|
| A | Browser proxy: `page.evaluate(fetch)` | Chrome real | in-page | medio |
| B | Browser proxy quirúrgico (lecturas/confirmaciones/level-up) | Chrome real | in-page | bajo |
| C | curl-impersonate/utls (JA3/JA4 forjado) | forjado | riesgo mismatch visitorId | alto |
| D | Jitter de comportamiento | — | — | bajo (complemento) |

Ranking: A > B > C > D.

### Implementación (opción A/B) — `src/api-client.ts`

1. CSRF: `localStorage.getItem('csrfToken')` en-page.
2. `x-fp`: llamar `/api/fpe` en-page (payload ofuscado clon de `Go()`), servidor devuelve `visitorId`; usarlo en `x-fp`.
3. `x-verif-x-*`: **clon determinista de `aa()`/`getPredictableHeaders(csrfToken)`** — mismos
   PRNG y valores base36 (`numHeaders-<seed>`, `${PREFIX}<base36>`, `floor(seed*1e12)`); count+valores exactos.
4. `x-brute-version` / `x-brute-lang`: estado de página / `document.documentElement.lang`; versión = `Version` del servidor (coincidir exacto).
5. Ofuscación payload: clon de `Go()` para POSTs.
6. Fallback de captura: `page.on('request')` guarda cabeceras de las llamadas `/api/*` propias del app y se replayan.
7. Flujo de sesión: `POST /api/user/authenticate {eventId}` tras `/api/fpe` (receipt de 15 min);
   mantener `browserId` cookie por perfil/cuenta.

### Migración de endpoints (orden propuesta)

| # | Función | Endpoint | Enchufado | Dificultad |
|---|---|---|---|---|
| 1 | Snapshot bruto | `GET /api/brute/:name/for-hook/` | `pages/cell.ts:126` + `discoverBrutes()` | baja (GET idempotente, sin efectos) |
| 2 | Disponibilidad | `GET /api/brute/:name/available` | `pages/create.ts:214` | baja (ya tiene su propio CSRF) |
| 3 | Repeticiones | `GET /api/fight/:id` | `pages/fight.ts:25` | baja (orige distinto; CORS en-page) |
| 4 | Opciones level-up | `GET /api/brute/:name/level-up-choices` | `pages/levelup.ts:136` | baja |
| 5 | Combate arena | `POST /api/fight` | `pages/arena.ts:170` + `runFightsForBrute()` | media (payload del cliente, POST de estado) |
| 6 | Envío level-up | `PATCH /api/brute/:name/level-up` | `pages/levelup.ts:238` + `handleLevelUp()` | media |
| 7 | Registro torneo | `PATCH /api/tournament/:id/register` | `pages/cell.ts:548` + `runTournamentLoop()` | media |
| 8 | Creación bruto | `PUT /api/brute` | `pages/create.ts:225` + `runCreation()` | media-alta (apariencia, CSRF propio, resultado incierto) |

Orden 1→4 primero: las GET de lectura no cambian estado del servidor y ejercitan el cliente
directo (cabeceras, canarios, CSRF) sin riesgo de efectos secundarios. 5→8 después, con
captura de payloads reales del cliente como referencia.

### Complementos

- **Contrato de tests**: `tests/restriction.test.mjs` debe pasar a excepción explícita para el
  cliente API (`src/api-client.ts` o su equivalente), manteniendo la pasividad para el resto.
- Jitter: el bot ya tiene `pace()` (delay aleatorio); extender a delays entre llamadas API.
- Perfil persistente: no recrear userDataDir entre cuentas (coherencia cookies/localStorage).
- Rotación de cuentas: misma IP pero visitorId/browserId distinto por perfil/cuenta
  (evita `multipleAccounts` umbral browser 3 y fingerprint-ip 30).
- Coherencia canario↔csrfToken: regenerar csrfToken + canarios juntos si se rota.

## 9. Preguntas abiertas

1. ¿El proxy de producción de elBruto pone `et-ja3`/`et-ja4`? (si el cliente llama directo al
   servidor sin proxy TLS, las observaciones quedarían `none` y la correlación JA3/JA4 no
   aparecería — cambia el vector 1.)
2. ¿Dónde vive el rate limit que el bot maneja en `mapApiError` (429)? (`API_ABUSE` no tiene
   detección automática en `labrute`; puede haberlo en el proxy/eternaltwin de delante.)
3. ¿El worker diario de `enforceMultipleAccountCases` corre en producción elBruto o solo en
   labrute? (misma política v1; los umbrales son los que hay que respetar en cualquier caso.)
4. ¿`unbanFingerprint`/`unbanBrowser` de admin pueden desbloquear identificadores ya restringidos? (afecta a recuperación tras ban de browserId compartido.)
5. ¿`transferBrute` exige fingerprint compartida **en destino** — hay ruta de migración de brutes entre cuentas que comparte huella (útil para consolidar sin ban)?
