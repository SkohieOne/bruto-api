// Worker de login de una cuenta del juego (modos: login, renew, keepalive).
// - Solo Playwright: abre la web real, rellena el formulario si recibe credenciales
//   por stdin y detecta el resultado por DOM/URL (sin escuchar la red ni llamar a APIs).
// - La contraseña viaja solo por stdin (nunca por argumentos ni variables de entorno),
//   no se registra, no se imprime y se descarta al terminar el intento.
// - Salida: una línea JSON con {ok, outcome, state, message?}. Nada sensible.

import { existsSync, mkdirSync } from 'node:fs';
import { loadAccounts, resolveProfileDir, writeAccounts, type AccountSessionState } from '../accounts.js';
import { BrowserSession } from '../browser.js';
import { loadConfig } from '../config.js';
import { errorMessage } from '../errors.js';
import { Logger } from '../logger.js';
import { classifyLoginText, isSiteUnavailableError, planNextKeepalive, type LoginOutcome } from '../login-detect.js';
import { AuthFlow, type AuthState } from '../pages/auth.js';
import { SELECTORS, SELECTOR_TIMEOUTS } from '../selectors.js';
import { acquireRunLock, type RunLock } from '../storage.js';
import { abortableSleep, anyVisible, findFirstVisible, isLoginConfirmed, readBodyText } from '../ui.js';

const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

interface Payload {
  username?: unknown;
  password?: unknown;
}

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function readStdinJson(): Promise<Payload> {
  return new Promise((resolve) => {
    let text = '';
    const onData = (chunk: Buffer | string) => {
      text += String(chunk);
      if (text.length > 16 * 1024) text = text.slice(0, 16 * 1024);
    };
    process.stdin.on('data', onData);
    process.stdin.once('end', () => {
      process.stdin.off('data', onData);
      try {
        const parsed: unknown = JSON.parse(text || '{}');
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Payload) : {});
      } catch {
        resolve({});
      }
    });
    process.stdin.resume();
  });
}

function stateForOutcome(outcome: LoginOutcome): AccountSessionState {
  switch (outcome) {
    case 'authenticated':
      return 'active';
    case 'challenge':
      return 'challenge';
    case 'invalid_credentials':
    case 'blocked':
      return 'expired';
    case 'site_unavailable':
    case 'timeout':
    case 'unknown':
    default:
      return 'error';
  }
}

function messageForOutcome(outcome: LoginOutcome, blocked: boolean): string {
  switch (outcome) {
    case 'authenticated':
      return 'Sesión iniciada y guardada en el perfil de la cuenta.';
    case 'invalid_credentials':
      return 'Usuario o contraseña incorrectos. Revisa los datos e inténtalo de nuevo.';
    case 'challenge':
      return 'El sitio pide captcha o verificación en dos pasos. Usa el login asistido para completarlo; no se evade.';
    case 'blocked':
      return 'El sitio indica que la cuenta está bloqueada o ha recibido demasiados intentos. Espera antes de reintentar.';
    case 'site_unavailable':
      return 'El sitio del juego no responde en este momento. Inténtalo más tarde.';
    case 'timeout':
      return blocked
        ? 'El sitio no confirmó el acceso a tiempo. Puede haber un reto pendiente; usa el login asistido.'
        : 'El sitio no confirmó el acceso a tiempo. Inténtalo de nuevo o usa el login asistido.';
    default:
      return 'No se pudo determinar el resultado del login.';
  }
}

async function main(): Promise<number> {
  const [modeRaw, accountId] = process.argv.slice(2);
  const mode = modeRaw === 'renew' || modeRaw === 'keepalive' ? modeRaw : 'login';
  if (!accountId || !ACCOUNT_ID_RE.test(accountId)) {
    emit({ ok: false, outcome: 'bad_arguments', message: 'Cuenta no válida.' });
    return 2;
  }
  const payload = await readStdinJson();
  const username = typeof payload.username === 'string' ? payload.username.trim().slice(0, 120) : '';
  let password = typeof payload.password === 'string' ? payload.password.slice(0, 512) : '';

  const baseConfig = loadConfig({});
  const accountsCtx = { defaultProfileDir: baseConfig.userDataDir };
  const data = loadAccounts(baseConfig.accountsFile, accountsCtx);
  const account = data.accounts[accountId];
  if (!account) {
    emit({ ok: false, outcome: 'unknown_account', message: 'La cuenta no existe.' });
    password = '';
    return 1;
  }
  const profileDir = resolveProfileDir(account.profileDir);
  if (!existsSync(profileDir)) mkdirSync(profileDir, { recursive: true, mode: 0o700 });

  const config = { ...baseConfig, userDataDir: profileDir, headless: true };
  const runId = `${mode}-${Date.now()}`;
  const logger = new Logger({
    runId,
    level: config.logLevel === 'debug' ? 'debug' : 'warn',
    dir: config.logDir,
    maxBytes: config.logMaxBytes,
    maxFiles: config.logMaxFiles,
    console: false,
  });
  const signal = new AbortController().signal;
  let lock: RunLock | null = null;
  let browser: BrowserSession | null = null;
  let outcome: LoginOutcome = 'unknown';
  let detail = '';
  let sawBlocked = false;
  let finalState: AccountSessionState | null = null;

  try {
    lock = acquireRunLock(config.lockFile, logger);
    browser = await BrowserSession.launch(config, logger, signal);
    const page = browser.page;
    const auth = new AuthFlow(browser, {
      info: async () => undefined,
      warning: async () => undefined,
      critical: async () => undefined,
      notify: async () => undefined,
    } as never);

    const classify = async (): Promise<LoginOutcome | null> => {
      const text = await readBodyText(page).catch(() => '');
      if (/account\s+(is\s+)?(blocked|suspended|banned|locked|disabled)|cuenta\s+(est[aá]\s+)?(bloqueada|suspendida)/i.test(text)) {
        sawBlocked = true;
        return 'blocked';
      }
      const kind = classifyLoginText(text);
      if (kind === 'blocked') {
        sawBlocked = true;
        return 'blocked';
      }
      if (kind) return kind;
      if (await anyVisible(page, SELECTORS.auth.manualChallenge)) return 'challenge';
      return null;
    };

    // La web pinta el botón LOG IN mientras comprueba la sesión: hay que esperar a
    // que React se hidrate y confirmar si el botón persiste antes de dar la sesión
    // por cerrada (misma lógica que AuthFlow.waitForDecision).
    const settle = async (): Promise<AuthState> => {
      const deadline = Date.now() + 12_000;
      for (;;) {
        if (await anyVisible(page, SELECTORS.auth.loggedIn)) return 'authenticated';
        if (await anyVisible(page, SELECTORS.auth.manualChallenge)) return 'challenge';
        if (await anyVisible(page, SELECTORS.auth.loginButton)) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) return 'unauthenticated';
          if (await isLoginConfirmed(page, Math.min(2500, remaining), signal)) return 'unauthenticated';
          continue;
        }
        if (Date.now() >= deadline) return 'unknown';
        await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
      }
    };

    const openLoginForm = async (): Promise<{
      user: Awaited<ReturnType<typeof findFirstVisible>>;
      pass: Awaited<ReturnType<typeof findFirstVisible>>;
      submit: Awaited<ReturnType<typeof findFirstVisible>>;
    }> => {
      let userInput = null;
      for (let attempt = 0; attempt < 3 && !userInput; attempt += 1) {
        // Dar tiempo a que React hidrate el botón antes de pulsarlo.
        await abortableSleep(600, signal);
        const button = await findFirstVisible(page, SELECTORS.auth.loginButton, {
          timeoutMs: config.timeouts.action,
          signal,
        });
        if (button) {
          await button.click().catch(() => undefined);
        } else if (!/\/login\b/i.test(browser!.currentUrl().pathname)) {
          await browser!.goto('/login').catch(() => undefined);
        }
        userInput = await findFirstVisible(page, SELECTORS.auth.usernameInput, { timeoutMs: 8000, signal });
      }
      const passInput = await findFirstVisible(page, SELECTORS.auth.passwordInput, { timeoutMs: 8000, signal });
      const submit = await findFirstVisible(page, SELECTORS.auth.loginSubmit, { timeoutMs: config.timeouts.action, signal });
      return { user: userInput, pass: passInput, submit };
    };

    await browser.goto('/');
    let initial = await settle();

    // «Reintroducir credenciales» con una sesión aún activa: cerrar la sesión del
    // perfil para validar de verdad las credenciales escritas por la persona.
    if (initial === 'authenticated' && mode === 'login' && password.length > 0) {
      await page.context().clearCookies();
      await browser.goto('/');
      initial = await settle();
    }

    if (initial === 'authenticated') {
      outcome = 'authenticated';
    } else if (initial === 'challenge') {
      outcome = 'challenge';
    } else if (mode === 'keepalive' || (mode === 'renew' && !password)) {
      outcome = 'unknown';
      detail = 'La sesión no está activa en el perfil.';
    } else {
      const { user: userInput, pass: passInput, submit } = await openLoginForm();
      if (!userInput || !passInput || !submit) {
        const kind = await classify();
        outcome = kind ?? 'unknown';
        detail = 'No se encontró el formulario de login de EternalTwin.';
      } else if (!username || password.length === 0) {
        outcome = 'invalid_credentials';
        detail = 'Faltan usuario o contraseña.';
      } else {
        // La página de EternalTwin es React: si se rellena antes de hidratar, el
        // primer render controlado puede borrar los valores. Esperar y verificar.
        await abortableSleep(900, signal);
        const fillOnce = async (): Promise<void> => {
          await userInput.fill(username).catch(() => undefined);
          await passInput.fill(password).catch(() => undefined);
          await abortableSleep(150, signal);
        };
        await fillOnce();
        let uVal = await userInput.inputValue().catch(() => '');
        let pVal = await passInput.inputValue().catch(() => '');
        if (uVal !== username || pVal !== password) {
          await fillOnce();
          uVal = await userInput.inputValue().catch(() => '');
          pVal = await passInput.inputValue().catch(() => '');
        }
        if (uVal !== username || pVal !== password) {
          outcome = 'unknown';
          detail = 'No se pudieron rellenar las credenciales en el formulario.';
        } else {
          password = '';
          // Un único envío: clic DOM sobre el botón real (evita overlays que
          // interceptan el puntero). No se reenvía mientras el POST navega.
          await submit.evaluate((el) => (el as HTMLElement).click()).catch(() => undefined);
          await abortableSleep(400, signal);
          const deadline = Date.now() + Math.min(config.timeouts.login, 30_000);
          while (Date.now() < deadline) {
            if (await anyVisible(page, SELECTORS.auth.loggedIn)) {
              outcome = 'authenticated';
              break;
            }
            const kind = await classify();
            if (kind === 'challenge' || kind === 'blocked' || kind === 'invalid_credentials') {
              outcome = kind;
              break;
            }
            const detected = await auth.detectOnce();
            if (detected === 'authenticated') {
              outcome = 'authenticated';
              break;
            }
            if (detected === 'challenge') {
              outcome = 'challenge';
              break;
            }
            await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
          }
          if (outcome === 'unknown') {
            const kind = await classify();
            if (kind) {
              outcome = kind;
            } else if (browser.currentUrl().host.endsWith('eternaltwin.org') && browser.currentUrl().pathname === '/login') {
              // El sitio devolvió el formulario vacío sin mensaje: credenciales rechazadas.
              outcome = 'invalid_credentials';
            } else {
              outcome = 'timeout';
            }
          }
        }
      }
    }
    finalState = stateForOutcome(outcome);
    if (outcome === 'timeout') {
      const text = await readBodyText(page).catch(() => '');
      if (/captcha|two[- ]factor|verification code|2fa/i.test(text)) outcome = 'challenge';
    }
  } catch (err) {
    const raw = errorMessage(err);
    outcome = isSiteUnavailableError(raw) ? 'site_unavailable' : 'unknown';
    detail = outcome === 'site_unavailable' ? 'El sitio no está disponible.' : raw.slice(0, 200);
  } finally {
    password = '';
    if (browser) await browser.close().catch(() => undefined);
    if (lock) lock.release();
  }

  const message = messageForOutcome(outcome, sawBlocked);
  const now = new Date();
  try {
    const fresh = loadAccounts(baseConfig.accountsFile, accountsCtx);
    const current = fresh.accounts[accountId];
    if (current) {
      if (finalState === 'active') {
        current.session = {
          state: 'active',
          checkedAt: now.toISOString(),
          message: null,
          lastLoginAt: now.toISOString(),
          nextKeepaliveAt: planNextKeepalive(now),
          expiresAt: current.session.expiresAt ?? null,
        };
      } else if (mode === 'keepalive' && outcome !== 'challenge') {
        current.session = {
          ...current.session,
          state: outcome === 'authenticated' ? 'active' : 'expired',
          checkedAt: now.toISOString(),
          message: outcome === 'authenticated' ? null : 'La sesión caducó. Renueva desde el panel.',
          lastLoginAt: current.session.lastLoginAt ?? null,
          nextKeepaliveAt: outcome === 'authenticated' ? planNextKeepalive(now) : null,
          expiresAt: current.session.expiresAt ?? null,
        };
      } else if (outcome === 'challenge') {
        current.session = {
          ...current.session,
          state: 'challenge',
          checkedAt: now.toISOString(),
          message,
          lastLoginAt: current.session.lastLoginAt ?? null,
          nextKeepaliveAt: current.session.nextKeepaliveAt ?? null,
          expiresAt: current.session.expiresAt ?? null,
        };
      }
      writeAccounts(baseConfig.accountsFile, fresh, now);
    }
  } catch {
    // El panel actualizará el estado de sesión con el resultado devuelto.
  }

  emit({
    ok: outcome === 'authenticated',
    outcome,
    state: mode === 'keepalive' && outcome !== 'authenticated' ? (outcome === 'challenge' ? 'challenge' : 'expired') : finalState,
    message: detail ? `${message} ${detail}`.trim() : message,
  });
  return outcome === 'authenticated' ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    emit({ ok: false, outcome: 'unknown', state: 'error', message: errorMessage(err).slice(0, 200) });
    process.exitCode = 1;
  });
