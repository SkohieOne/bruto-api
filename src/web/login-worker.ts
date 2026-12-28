// Worker de login asistido desde el panel: abre un Chromium headless con el perfil
// de la cuenta y lo controla por stdin/stdout (líneas JSON):
//   salida: {type:'hello'} | {type:'state', state, message?} | {type:'frame', seq, jpeg}
//   entrada: {cmd:'click', x, y} | {cmd:'type', text} | {cmd:'key', key} | {cmd:'stop'}
// El usuario escribe sus credenciales directamente en la página remota (capturas);
// este worker NO las lee, NO las guarda y NO las imprime. Solo emite JSON resumido.

import readline from 'node:readline';
import { loadAccounts, resolveProfileDir, writeAccounts } from '../accounts.js';
import { BrowserSession } from '../browser.js';
import { loadConfig } from '../config.js';
import { errorMessage } from '../errors.js';
import { Logger } from '../logger.js';
import { Notifier } from '../notifier.js';
import { AuthFlow } from '../pages/auth.js';
import { SELECTORS } from '../selectors.js';
import { acquireRunLock, type RunLock } from '../storage.js';
import { findFirstVisible, getVisibleAlerts } from '../ui.js';

const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const KEYS = new Set([
  'Enter',
  'Tab',
  'Backspace',
  'Escape',
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageDown',
  'PageUp',
  'Delete',
]);
const FRAME_INTERVAL_MS = 700;
const MAX_TEXT_LENGTH = 300;

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

interface Command {
  cmd?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
}

async function main(): Promise<number> {
  const accountId = process.argv[2] ?? '';
  if (!ACCOUNT_ID_RE.test(accountId)) {
    emit({ type: 'state', state: 'error', message: 'Cuenta no válida.' });
    return 2;
  }
  const baseConfig = loadConfig({});
  const ctx = { defaultProfileDir: baseConfig.userDataDir };
  const data = loadAccounts(baseConfig.accountsFile, ctx);
  const account = data.accounts[accountId];
  if (!account) {
    emit({ type: 'state', state: 'error', message: 'La cuenta no existe.' });
    return 1;
  }
  const config = { ...baseConfig, userDataDir: resolveProfileDir(account.profileDir), headless: true };
  const runId = `login-${Date.now()}`;
  const logger = new Logger({
    runId,
    level: config.logLevel,
    dir: config.logDir,
    maxBytes: config.logMaxBytes,
    maxFiles: config.logMaxFiles,
    console: false,
  });
  const signal = new AbortController().signal;
  let lock: RunLock | null = null;
  let browser: BrowserSession | null = null;
  const commands: Command[] = [];
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) commands.push(parsed as Command);
    } catch {
      // Comando inválido: se ignora.
    }
  });
  let closed = false;
  rl.on('close', () => {
    closed = true;
  });

  let stopRequested = false;
  emit({ type: 'hello', accountId });
  emit({ type: 'state', state: 'starting', message: 'Abriendo el navegador del perfil…' });

  try {
    lock = acquireRunLock(config.lockFile, logger);
    browser = await BrowserSession.launch(config, logger, signal);
    const notifier = new Notifier(config, logger, runId);
    const auth = new AuthFlow(browser, notifier);
    const page = browser.page;
    await browser.goto('/');
    emit({ type: 'state', state: 'waiting', message: 'Completa el login de EternalTwin en la vista remota.' });

    // Si la página inicial muestra el botón de login, se pulsa una vez (el usuario continúa después).
    let clickedLogin = false;
    const initial = await auth.detectOnce();
    if (initial === 'unauthenticated' && !clickedLogin) {
      clickedLogin = true;
      const button = await findFirstVisible(page, SELECTORS.auth.loginButton, { timeoutMs: 1500, signal });
      if (button) {
        await button.click().catch(() => undefined);
        logger.info('guided_login_button_clicked');
      }
    }

    const deadline = Date.now() + Math.min(config.timeouts.login, 10 * 60 * 1000);
    let lastState = initial;
    let lastFrameAt = 0;
    let seq = 0;
    while (Date.now() < deadline && !stopRequested && !closed) {
      // Comandos del panel (nunca se registran: pueden contener credenciales).
      while (commands.length > 0) {
        const command = commands.shift();
        if (!command) continue;
        if (command.cmd === 'stop') {
          stopRequested = true;
          break;
        }
        if (
          command.cmd === 'click' &&
          typeof command.x === 'number' &&
          typeof command.y === 'number' &&
          Number.isFinite(command.x) &&
          Number.isFinite(command.y)
        ) {
          const x = Math.min(1365, Math.max(0, Math.round(command.x)));
          const y = Math.min(899, Math.max(0, Math.round(command.y)));
          await page.mouse.click(x, y).catch(() => undefined);
        } else if (command.cmd === 'type' && typeof command.text === 'string' && command.text.length <= MAX_TEXT_LENGTH) {
          const text = command.text.replace(/[\r\n\t]+/g, ' ');
          if (text.length > 0) await page.keyboard.type(text, { delay: 12 }).catch(() => undefined);
        } else if (command.cmd === 'key' && typeof command.key === 'string' && KEYS.has(command.key)) {
          await page.keyboard.press(command.key).catch(() => undefined);
        }
      }
      if (stopRequested) break;

      const state = await auth.detectOnce();
      if (state === 'authenticated') {
        const now = new Date();
        account.session = { state: 'active', checkedAt: now.toISOString(), message: null };
        writeAccounts(config.accountsFile, data, now);
        logger.info('guided_login_authenticated', { accountId });
        emit({ type: 'state', state: 'authenticated', message: 'Sesión iniciada y guardada en el perfil de la cuenta.' });
        return 0;
      }
      if (state !== lastState) {
        const previous = lastState;
        lastState = state;
        if (state === 'challenge') {
          emit({ type: 'state', state: 'challenge', message: 'Captcha o 2FA detectado: complétalo en la vista remota.' });
        } else if (state === 'unauthenticated' && previous !== 'unauthenticated') {
          emit({ type: 'state', state: 'waiting', message: 'Esperando el login en la vista remota…' });
        }
      }

      if (Date.now() - lastFrameAt >= FRAME_INTERVAL_MS) {
        lastFrameAt = Date.now();
        try {
          const buffer = await page.screenshot({ type: 'jpeg', quality: 55, timeout: 4000 });
          if (buffer.length > 0 && buffer.length < 700 * 1024) {
            seq += 1;
            emit({ type: 'frame', seq, jpeg: buffer.toString('base64') });
          }
        } catch {
          // Captura fallida: se reintenta en el siguiente ciclo.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }

    if (stopRequested || closed) {
      emit({ type: 'state', state: 'closed', message: 'Login cancelado.' });
      return 0;
    }
    const alerts = await getVisibleAlerts(page).catch(() => [] as string[]);
    logger.warn('guided_login_timeout', { accountId, alerts: alerts.length });
    emit({ type: 'state', state: 'timeout', message: 'Tiempo agotado esperando el login. Puedes intentarlo de nuevo.' });
    return 1;
  } catch (err) {
    const raw = errorMessage(err);
    const locked = /LOCKED|lock/i.test(raw) && /activo|activa|otra ejecución/i.test(raw);
    logger.warn('guided_login_error', { accountId, error: raw.slice(0, 200) });
    emit({
      type: 'state',
      state: 'error',
      message: locked ? 'El bot está en ejecución o el lock está ocupado. Espera y vuelve a intentarlo.' : raw.slice(0, 300),
    });
    return 1;
  } finally {
    rl.close();
    if (browser) await browser.close();
    if (lock) lock.release();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    emit({ type: 'state', state: 'error', message: errorMessage(err).slice(0, 300) });
    process.exitCode = 1;
  });
