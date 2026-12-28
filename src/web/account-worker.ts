// Worker del panel web: comprueba la sesión de una cuenta del juego y
// sincroniza sus brutos (nombre, nivel, combates restantes, torneo y
// levelUpPending) reutilizando las páginas y el lock del bot.
// No guarda ni imprime cookies, tokens ni credenciales: imprime SOLO JSON.

import {
  AccountsError,
  applyAccountCreationState,
  applySyncResult,
  loadAccounts,
  resolveProfileDir,
  writeAccounts,
  type AccountSessionState,
  type SyncBruteResult,
} from '../accounts.js';
import { getGameDate } from '../bot.js';
import { buildApiClient } from '../api-client.js';
import { BrowserSession } from '../browser.js';
import { loadConfig } from '../config.js';
import { deriveCreationState } from '../creation.js';
import { BotPauseError, errorMessage } from '../errors.js';
import { Logger } from '../logger.js';
import { Notifier } from '../notifier.js';
import { AuthFlow } from '../pages/auth.js';
import { CellPage } from '../pages/cell.js';
import { CreationPage } from '../pages/create.js';
import { HallPage } from '../pages/hall.js';
import { captureBrutePortrait, portraitsDir, savePortrait } from '../portrait.js';
import { acquireRunLock, StateStore, type RunLock } from '../storage.js';

const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

interface ErrorInfo {
  code: string;
  message: string;
  sessionState: AccountSessionState | null;
}

function describeError(err: unknown): ErrorInfo {
  if (err instanceof AccountsError) {
    return { code: err.code, message: 'La cuenta no existe.', sessionState: null };
  }
  if (err instanceof BotPauseError) {
    switch (err.code) {
      case 'AUTH_REQUIRED':
        return {
          code: 'auth_required',
          message: 'La sesión no está activa. Renuévala desde el panel (Cuentas → Renovar sesión) y vuelve a sincronizar.',
          sessionState: 'expired',
        };
      case 'CHALLENGE_REQUIRED':
        return {
          code: 'challenge_required',
          message: 'Se detectó captcha o 2FA. Completa la verificación en «Cuentas → Renovar sesión» y vuelve a sincronizar.',
          sessionState: 'challenge',
        };
      case 'LOCKED':
        return {
          code: 'locked',
          message: 'El bot está en ejecución o el lock está activo. Espera y vuelve a intentarlo.',
          sessionState: null,
        };
      case 'RATE_LIMITED':
        return {
          code: 'rate_limited',
          message: 'El sitio respondió HTTP 429 (límite de peticiones). Espera antes de reintentar.',
          sessionState: 'error',
        };
      case 'HTTP_ERROR':
      case 'TRANSIENT_EXHAUSTED':
        return { code: 'http_error', message: 'El sitio respondió con un error. Inténtalo más tarde.', sessionState: 'error' };
      case 'SELECTOR_NOT_FOUND':
        return {
          code: 'selector_not_found',
          message: 'No se pudo leer la página del juego (¿cambió la interfaz?).',
          sessionState: 'error',
        };
      case 'STORAGE':
        return { code: 'storage', message: 'No se pudo guardar el estado de la sincronización.', sessionState: 'error' };
      default:
        return { code: 'error', message: errorMessage(err).slice(0, 300), sessionState: 'error' };
    }
  }
  return { code: 'error', message: errorMessage(err).slice(0, 300), sessionState: 'error' };
}

async function main(): Promise<number> {
  const [mode, accountId] = process.argv.slice(2);
  if (mode !== 'sync' || !accountId || !ACCOUNT_ID_RE.test(accountId)) {
    emit({ ok: false, error: 'bad_arguments' });
    return 2;
  }

  const baseConfig = loadConfig({});
  const accountsCtx = { defaultProfileDir: baseConfig.userDataDir };
  const data = loadAccounts(baseConfig.accountsFile, accountsCtx);
  const account = data.accounts[accountId];
  if (!account) {
    emit({ ok: false, error: 'unknown_account', message: 'La cuenta no existe.' });
    return 1;
  }

  // Cada cuenta usa su propio perfil aislado de Chromium; sin ventana.
  const config = { ...baseConfig, userDataDir: resolveProfileDir(account.profileDir), headless: true };
  const runId = `sync-${Date.now()}`;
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

  try {
    lock = acquireRunLock(config.lockFile, logger);
    browser = await BrowserSession.launch(config, logger, signal);
    const notifier = new Notifier(config, logger, runId);
    const auth = new AuthFlow(browser, notifier);
    await auth.ensureAuthenticated();

    const names = await new HallPage(browser).discoverBrutes();
    const api = buildApiClient(config, browser);
    const cell = new CellPage(browser, api);
    const store = new StateStore(config.stateFile, logger, false);
    store.load();
    const results: SyncBruteResult[] = [];

    for (const name of names) {
      const snapshot = await cell.open(name);
      const now = new Date();
      const date = getGameDate(now, config.gameTimezone);
      store.touchBrute(name, runId, now);
      store.updateBruteSnapshot(name, { level: snapshot.level, fightsLeft: snapshot.fightsLeft, xp: null }, now);
      store.setLevelUpPending(name, date, snapshot.levelUpPending, now);
      if (snapshot.profile) store.updateBruteProfile(name, snapshot.profile, 'cell_dom', now);
      else if (snapshot.build) store.updateBruteBuild(name, { ...snapshot.build, level: snapshot.level ?? snapshot.build.level }, snapshot.domBuildSource ?? 'cell_data', now);
      if (snapshot.rank !== null || snapshot.ascensions !== null) store.setBruteRank(name, snapshot.rank, snapshot.ascensions, now);
      // Captura automática del personaje oficial al sincronizar; si falla se guarda el motivo.
      const capture = await captureBrutePortrait(browser.page, name);
      if (capture.ok) {
        savePortrait(portraitsDir(config), name, capture.buffer);
        store.setBrutePortrait(name, { ok: true, file: `${name}.png`, capturedAt: now.toISOString(), width: capture.width, height: capture.height, reason: null }, now);
      } else {
        store.setBrutePortrait(name, { ok: false, file: null, capturedAt: null, width: null, height: null, reason: capture.reason }, now);
      }
      if (snapshot.tournament === 'registered' && !store.peekDay(name, date)?.tournamentRegistered) {
        store.recordTournamentRegistered(name, date, 'ui', now);
      }
      store.save();
      results.push({
        name,
        level: snapshot.level,
        fightsLeft: snapshot.fightsLeft,
        levelUpPending: snapshot.levelUpPending,
        tournament: snapshot.tournament,
        resting: snapshot.resting,
      });
    }

    // Estado de creación: oro y coste del siguiente slot desde la portada (lectura pasiva).
    let creationView: Record<string, unknown> | null = null;
    try {
      const creationPage = new CreationPage(browser, api);
      await creationPage.openHome();
      const ui = await creationPage.readState();
      const derived = deriveCreationState({
        bruteCount: names.length,
        gold: ui.gold,
        nextSlotCost: ui.nextSlotCost,
        reserve: Math.max(0, Number(process.env.SLOT_MIN_RESERVE ?? '0') || 0),
      });
      const nowCreation = new Date();
      applyAccountCreationState(data, accountId, derived, nowCreation);
      creationView = { ...derived, updatedAt: nowCreation.toISOString() };
    } catch (err) {
      logger.warn('sync_creation_state_failed', { error: errorMessage(err).slice(0, 200) });
    }

    const now = new Date();
    applySyncResult(data, accountId, results, now);
    writeAccounts(config.accountsFile, data, now);
    emit({
      ok: true,
      accountId,
      session: { state: 'active' },
      syncedAt: now.toISOString(),
      brutes: results,
      creation: creationView,
    });
    return 0;
  } catch (err) {
    const info = describeError(err);
    if (info.sessionState) {
      const now = new Date();
      account.session = { state: info.sessionState, checkedAt: now.toISOString(), message: info.message };
      data.updatedAt = now.toISOString();
      try {
        writeAccounts(config.accountsFile, data, now);
      } catch {
        // Si no se puede guardar el estado de sesión, se informa igualmente del error.
      }
    }
    emit({ ok: false, error: info.code, message: info.message });
    return 1;
  } finally {
    if (browser) await browser.close();
    if (lock) lock.release();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    emit({ ok: false, error: 'error', message: errorMessage(err).slice(0, 300) });
    process.exitCode = 1;
  });
