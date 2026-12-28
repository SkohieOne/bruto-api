// Diccionario central de selectores y timeouts de sondeo.
// Cada objetivo tiene varios candidatos (role/text/test-id/CSS) para resistir
// cambios del frontend. Los textos están en inglés y español (i18n del sitio).
// Fecha de referencia: My Brute / La Brute (Zenoo/labrute, UI React + MUI).

import type { Page } from 'playwright';

export type AriaRole = Parameters<Page['getByRole']>[0];

export type SelectorCandidate =
  | { kind: 'role'; role: AriaRole; name?: string | RegExp; exact?: boolean }
  | { kind: 'text'; text: string | RegExp; exact?: boolean }
  | { kind: 'testId'; testId: string }
  | { kind: 'css'; selector: string };

// Timeouts cortos de sondeo/confirmación (los grandes vienen de config.ts).
export const SELECTOR_TIMEOUTS = {
  pollIntervalMs: 200,
  navigationPollMs: 150,
  uiConfirmMs: 3000,
} as const;

export const SELECTORS = {
  auth: {
    // Indicadores de sesión activa: botón de oro y botón de cuenta en la barra superior.
    loggedIn: [
      { kind: 'css', selector: 'button:has(img[src*="/images/gold.png"])' },
      { kind: 'css', selector: 'img[src*="/images/gold.png"]' },
      { kind: 'css', selector: 'button:has(svg[data-testid="PersonIcon"])' },
    ],
    // Botón "Log in" (barra superior) o "Connect" (celda). StyledButton es un div,
    // por eso se incluye el candidato por texto además del rol button.
    loginButton: [
      { kind: 'role', role: 'button', name: /^(log\s?in|connect|iniciar sesi[oó]n|conectarse)$/i },
      { kind: 'text', text: /^(log\s?in|connect|iniciar sesi[oó]n|conectarse)$/i },
      { kind: 'role', role: 'button', name: /^(login|connect|conectar)$/i },
    ],
    // Formulario de EternalTwin (login con credenciales desde el panel): candidatos
    // con respaldo; si el sitio cambia de formulario se devuelve error de selector.
    usernameInput: [
      { kind: 'css', selector: 'input#username' },
      { kind: 'css', selector: 'input[name="username"], input[name="login"], input[name="email"]' },
      { kind: 'css', selector: 'input[autocomplete="username"], input[type="email"]' },
    ],
    passwordInput: [
      { kind: 'css', selector: 'input#password' },
      { kind: 'css', selector: 'input[name="password"]' },
      { kind: 'css', selector: 'input[autocomplete="current-password"], input[type="password"]' },
    ],
    loginSubmit: [
      { kind: 'css', selector: 'button#signin' },
      { kind: 'css', selector: 'input[name="sign_in"]' },
      { kind: 'css', selector: 'button[type="submit"], input[type="submit"]' },
      { kind: 'role', role: 'button', name: /^(sign\s?in|log\s?in|continue|next|iniciar sesi[oó]n|entrar|continuar)$/i },
    ],
    // Solo detección: el bot nunca intenta resolver captchas ni 2FA.
    manualChallenge: [
      { kind: 'css', selector: 'iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="challenges.cloudflare.com" i]' },
      { kind: 'css', selector: 'input[autocomplete="one-time-code"], [class*="captcha" i], [id*="captcha" i]' },
      {
        kind: 'text',
        text: /captcha|verify you are human|verifica que eres humano|two[- ]factor|verificaci[oó]n en dos pasos|verification code|authenticator|\b2fa\b/i,
      },
    ],
  },

  global: {
    // Contenedores de alertas/toasts de MUI (se leen desde ui.ts).
    alertContainers: '[role="alert"], .MuiAlert-message, .MuiSnackbarContent-message',
  },

  hall: {
    // Las tarjetas de bruto son divs con background-image que contiene "brute-bg"
    // (StyledButton). Se localizan por estilo calculado, no por clases hash de MUI.
    cardBackgroundImageFragment: 'brute-bg',
    cardAttribute: 'data-mb-card',
  },

  cell: {
    fightsLeftMany: [/You have\s+(\d+)\s+fights?\s+left today/i, /Te quedan\s+(\d+)\s+combates?\s+para el d[ií]a de hoy/i],
    fightsLeftOne: [/You have one fight left today/i, /Te queda\s+1\s+combate\s+para el d[ií]a de hoy/i],
    restingBody: [
      /is resting\b|new fights will be available tomorrow/i,
      /est[aá]\s+descansando|nuevos combates estar[aá]n disponibles ma[nñ]ana/i,
    ],
    levelBody: [/\bLevel\s+(\d+)\b/i, /\bNivel\s+(\d+)\b/i],
    // En la UI real es un <button> "Level up!" (sin href); se conservan los enlaces como respaldo.
    levelUpLink: [
      { kind: 'role', role: 'button', name: /^level up!?$|^¡?sube de nivel!?$/i },
      { kind: 'css', selector: 'a[href$="/level-up"]' },
      { kind: 'role', role: 'link', name: /level up|sube de nivel/i },
    ],
    arenaLink: [{ kind: 'css', selector: 'a[href$="/arena"]' }],
    tournamentPromptBody: [/You can register your Brute for the next tournament/i, /Inscribe tu Bruto para el pr[oó]ximo torneo/i],
    tournamentRegisteredBody: [/Brute successfully registered/i, /Inscripci[oó]n registrada con [eé]xito/i],
    // El botón de inscripción es un div con background-image ".../cell/tournament.webp".
    tournamentButtonBackgroundImageFragment: '/cell/tournament.webp',
    tournamentButtonAttribute: 'data-mb-tournament',
    // DOM real verificado el 2026-12-23 (ver docs/cell-dom.md).
    dom: {
      main: 'main',
      levelHeading: 'h3',
      rankLink: 'a[href*="/ranking/"]',
      skillIcon: 'img[src*="/images/skills/"]',
      fightLink: 'a[href*="/fight/"]',
      logIcon: 'img[src*="/images/log/"]',
      // Página /:bruto/tournaments (DOM real verificado el 2026-12-23, ver docs/cell-dom.md).
      // Tabla MUI: Date (DD/MM/YYYY) | Tournament (enlace /:bruto/tournament/...) | Result (p. ej. 8192nd).
      tournamentsTable: 'table',
      tournamentsRow: 'tbody tr',
      tournamentsDate: 'th, td:first-child',
      tournamentsLink: 'a[href*="/tournament/"]',
      tournamentsResult: 'td:last-child',
      // Respaldo cuando no hay tabla: enlaces de torneos visibles en el cuerpo.
      tournamentsFallbackLink: 'a[href*="/tournament/"]',
    },
    // Página /:bruto/destiny (historial de mejoras por nivel).
    destinyEntry: 'li > aside',
  },

  levelUp: {
    // Pantalla /:bruto/level-up: cada opción válida tiene un div clicable con fondo
    // "/level-up/button.png" y texto Validate/Validar (las opciones maxeadas no lo tienen).
    validateBackgroundImageFragment: '/level-up/button.png',
    validateAttribute: 'data-mb-levelup-validate',
    validateText: /^(validate|validar)$/i,
    // "sdaadsdasf123 reached level 2 !" / "... alcanzó el nivel 2"
    reachedLevelBody: [/\breached level\s+(\d+)\b/i, /\balcanz[oó]\s+(?:el\s+)?nivel\s+(\d+)\b/i],
  },

  arena: {
    // Tarjetas de oponente: mismo StyledButton con fondo "brute-bg" (o "brute-bg-high").
    opponentBackgroundImageFragment: 'brute-bg',
    opponentAttribute: 'data-mb-opponent',
    levelInCard: [/\bLevel\s*(\d+)\b/i, /\bNivel\s*(\d+)\b/i],
    startFightButton: [
      { kind: 'text', text: /^\s*(start fight|comenzar el combate)\s*$/i },
      { kind: 'role', role: 'button', name: /start fight|comenzar el combate/i },
      { kind: 'css', selector: 'a[href*="/versus/"]' },
    ],
  },

  create: {
    // Portada (/) con sesión iniciada: "Choose a name" + input + Validate.
    nameInput: [
      { kind: 'css', selector: 'input[placeholder*="Choose a name" i], input[placeholder*="nombre" i]' },
      { kind: 'css', selector: 'input[data-mb-create-name]' },
      // Real (2026-12-21): input MUI sin placeholder y fuera de <main>; el único
      // otro input de texto de la portada es el buscador «Search a Brute».
      {
        kind: 'css',
        selector: 'input[type="text"]:not([placeholder*="Search" i]):not([aria-label*="Search" i]):not([placeholder*="Buscar" i])',
      },
      { kind: 'css', selector: 'main input[type="text"]:not([placeholder*="Search" i]):not([aria-label*="Search" i])' },
    ],
    validateButton: [
      { kind: 'role', role: 'button', name: /^\s*validate\s*$/i },
      { kind: 'text', text: /^\s*validate\s*$/i },
      { kind: 'css', selector: '[data-mb-create-validate]' },
    ],
    lockAppearanceButton: [
      { kind: 'role', role: 'button', name: /lock appearance/i },
      { kind: 'css', selector: 'button[aria-label*="Lock appearance" i], [data-mb-create-lock]' },
    ],
    // El botón de oro de la cabecera lleva el oro en el texto y el coste en el aria-label
    // ("You need N Gold to create a new Brute.").
    goldButton: { kind: 'css', selector: 'button:has(img[src*="/images/gold.png"])' },
    tooltip: { kind: 'css', selector: '[role="tooltip"]' },
    /** Textos del aria-label/tooltip con el coste del siguiente bruto. */
    goldNeededLabel: [/you need\s+(\d+)\s+gold to create a new brute/i, /necesitas\s+(\d+)\s+de oro para crear un nuevo bruto/i],
    /** Errores mostrados por el cliente antes de llamar a la API. */
    nameUnavailableAlert: [/unavailable|already taken|already exists|no disponible|ya existe|en uso/i],
    invalidNameAlert: [/invalid name|nombre no v[aá]lido|invalidName/i],
  },

  labels: {
    authRequired: [
      /unauthorized|no autorizado|invalid csrf|csrf token|session expired|sesi[oó]n expirada|log\s?in required|inicia sesi[oó]n|inicie sesi[oó]n/i,
    ],
    rateLimited: [/too many requests|demasiadas solicitudes|rate limit|\b429\b/i],
    challenge: [/captcha|cloudflare|verify you are human|verifica que eres humano|two[- ]factor|2fa|verificaci[oó]n en dos pasos/i],
    fingerprint: [/fingerprint|huella digital/i],
    tournamentSuccess: [/successfully registered|registrada con [eé]xito|registered!/i],
  },
} as const;
