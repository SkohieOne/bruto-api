# Flujo de login de cuentas (auditoría previa al rediseño)

Fecha: 2026-12-22. Fuentes: código del repositorio (`src/pages/auth.ts`, `src/accounts.ts`,
`src/web/account-worker.ts`, `src/web/login-worker.ts`, `src/web/server.ts`, `src/selectors.ts`)
y observaciones del sitio real únicamente mediante Playwright. Lo que no se ha podido
comprobar en producción se marca como **unknown**; no se inventan duraciones ni selectores.

## 1. Flujo anterior (1.6.0)

1. **Alta sin credenciales**: «Añadir cuenta» solo creaba una entrada en `data/accounts.json`
   con `label`, `id` y `profileDir` (`data/profiles/<id>`). El perfil de Chromium persistente
   se crea vacío en el primer uso.
2. **Login guiado (`npm run login` o botón «Renovar sesión»)**: `src/web/login-worker.ts` abre
   Chromium persistente sobre `USER_DATA_DIR`, navega a la portada, pulsa el botón de login y
   emite capturas JPEG por stdout cada ~700 ms. El panel las muestra y reenvía clics/teclas.
   Detecta el resultado con `AuthFlow.detectOnce()` y escribe `session.state` en accounts.json.
   El usuario debe teclear usuario y contraseña en la vista remota (o pegar texto).
3. **Sincronización (`account-worker.ts sync`)**: adquiere el lockfile compartido, abre el
   perfil de la cuenta, comprueba `ensureAuthenticated()`, descubre brutos en `/hall` y lee
   cada celda; guarda `state.json` y `accounts.json`.
4. **Caducidad**: `ensureAuthenticated()` detecta sesión no autenticada y el bot pasa a
   `paused_auth`/`session.state = expired`. No existía keepalive, ni renovación sin
   credenciales, ni almacén cifrado.

## 2. Duración real de la sesión de EternalTwin

- La cookie de sesión observada en el sitio simulado (`mock_session`) usa `Max-Age=2592000`
  (30 días) solo como aproximación de prueba; **no** es una medición del sitio real.
- Sesión real de EternalTwin: **unknown**. No se ha medido en esta auditoría la duración
  exacta de la cookie ni si se renueva deslizantemente con cada visita. El keepalive (1–2
  visitas ligeras al día con jitter) es una estrategia conservadora; no garantiza por sí solo
  que la sesión no caduque si el sitio aplica un TTL absoluto.
- Cómo caduca: el sitio deja de reconocer la cookie (redirección a portada con botón «Log in»
  o a formulario de login). `AuthFlow.detectOnce()` lo clasifica como `unauthenticated`;
  `session.state` pasa a `expired` y el panel muestra aviso. La fecha exacta de expiración no
  se expone en la sesión; `session.expiresAt` queda `null` salvo que el sitio la publique
  (no verificado → unknown).

## 3. Qué ve Playwright en cada caso

| Caso | Evidencia en DOM/URL (código y mock) | Detección nueva | Notas |
| --- | --- | --- | --- |
| Login correcto | Portada con marcador `SELECTORS.auth.loggedIn` (botón de oro/`Log out`) y/o `AuthFlow` autenticado; cookie de sesión HttpOnly guardada en el perfil | `authenticated` → `active` | Se sincronizan brutos tras el login |
| Credenciales erróneas | Formulario sigue visible y aparece texto tipo «Invalid credentials» / «Usuario o contraseña incorrectos» | `invalid_credentials` → `expired` + error claro | Límite de 3 fallos/10 min por usuario; la prueba real no supera 2 |
| Captcha | Reto visible (`iframe` de captcha, texto «Captcha verification required» o `SELECTORS.auth.manualChallenge`) | `challenge` → `challenge` (equivalente a `paused_challenge`) | Nunca se evade; se ofrece login asistido |
| 2FA | Campo `autocomplete="one-time-code"` o texto «Two-factor verification required / verification code» | `challenge` → `challenge` | Ídem |
| Cuenta bloqueada | Texto «Account blocked / suspended / too many failed attempts» | `blocked` → error claro | No se reintenta automáticamente |
| Sitio no disponible | Error de navegación `net::ERR_*`, timeout de carga | `site_unavailable` / `timeout` → `error` | Mensaje con acción sugerida |

Los textos y selectores reales de EternalTwin pueden variar; `selectors.ts` incluye varios
candidatos y, si el formulario no se encuentra, el resultado es `unknown` con mensaje claro.
La verificación en el sitio real de cada caso (salvo login correcto y caducidad de perfil)
queda como **unknown** hasta que el sitio lo muestre.

## 4. Riesgos y decisiones del rediseño

- **Contraseña solo en memoria**: llega por HTTPS/túnel SSH/localhost al panel, viaja al
  worker por `stdin` (nunca por argumentos ni entorno), se rellena con `locator.fill()`, no se
  registra y se descarta al terminar. No se toman capturas durante el relleno.
- **Almacén opcional**: AES-256-GCM por cuenta en `data/credentials.json` (modo 0600), clave
  `CREDENTIAL_KEY` o `CREDENTIAL_KEY_FILE` (0600) fuera del repo. Desactivado por defecto.
  La UI nunca devuelve la contraseña; solo indica si hay credenciales guardadas y permite
  borrarlas.
- **Un login simultáneo**: flag en proceso + lockfile compartido con el bot.
- **Restricción Playwright**: el worker de login no usa `fetch`, HTTP propio, XHR ni escucha
  de red; solo navegación y DOM.
