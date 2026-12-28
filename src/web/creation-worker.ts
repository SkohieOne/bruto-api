// Worker del panel para crear brutos y comprar slots con oro.
// Modos:
//   create  <accountId> <name|-> <random|fixed> <confirmSpend:0|1>
//   buy-slot <accountId> <random|fixed> <confirm:0|1>
// Reutiliza el perfil, el lock y el flujo de autenticación del bot. Nunca imprime
// cookies ni credenciales: emite una sola línea JSON por stdout.
// La compra del slot es implícita en PUT /api/brute: crear un bruto con coste > 0
// descuenta el oro y sube el límite de la cuenta en la misma operación.

import {
  AccountsError,
  applyAccountCreationState,
  applySyncResult,
  loadAccounts,
  markSlotSpendConfirmed,
  resolveProfileDir,
  writeAccounts,
  type AccountSessionState,
  type SyncBruteResult,
} from '../accounts.js';
import { getGameDate } from '../bot.js';
import { buildApiClient } from '../api-client.js';
import { BrowserSession } from '../browser.js';
import { loadConfig } from '../config.js';
import { deriveCreationState, planNameAttempts, type CreationAppearance, type SlotPurchaseStrategy } from '../creation.js';
import type { CreateOutcome } from '../pages/create.js';
import { validateBruteName } from '../data/creation-rules.js';
import { ActionOutcomeUnknownError, BotPauseError, errorMessage } from '../errors.js';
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
          message: 'La sesión no está activa. Renuévala desde el panel (Cuentas → Renovar sesión) y vuelve a intentarlo.',
          sessionState: 'expired',
        };
      case 'CHALLENGE_REQUIRED':
        return {
          code: 'challenge_required',
          message: 'Se detectó captcha o 2FA. Completa la verificación en «Cuentas → Renovar sesión».',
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
          message: 'No se pudo leer la página de creación (¿cambió la interfaz?).',
          sessionState: 'error',
        };
      case 'STORAGE':
        return { code: 'storage', message: 'No se pudo guardar el estado de la creación.', sessionState: 'error' };
      default:
        return { code: 'error', message: errorMessage(err).slice(0, 300), sessionState: 'error' };
    }
  }
  if (err instanceof ActionOutcomeUnknownError) {
    return {
      code: 'unconfirmed',
      message: 'No se pudo confirmar la creación (sin respuesta fiable del sitio). Revisa la cuenta antes de reintentar.',
      sessionState: null,
    };
  }
  return { code: 'error', message: errorMessage(err).slice(0, 300), sessionState: 'error' };
}

async function main(): Promise<number> {
  const [mode, accountId, arg3 = '', arg4 = '', arg5 = ''] = process.argv.slice(2);
  if ((mode !== 'create' && mode !== 'buy-slot') || !accountId || !ACCOUNT_ID_RE.test(accountId)) {
    emit({ ok: false, error: 'bad_arguments' });
    return 2;
  }
  const rawName = mode === 'create' ? arg3.trim() : '';
  const appearanceRaw = mode === 'create' ? arg4 : arg3;
  const confirmationRaw = mode === 'create' ? arg5 : arg4;
  const appearance: CreationAppearance = appearanceRaw === 'fixed' ? 'fixed' : 'random';
  const confirmed = confirmationRaw === '1' || confirmationRaw === 'true';

  if (rawName && rawName !== '-') {
    const validation = validateBruteName(rawName);
    if (!validation.valid) {
      emit({ ok: false, error: 'invalid_name', message: validation.issues.join(' ') });
      return 1;
    }
  }
  const requestedName = rawName && rawName !== '-' ? rawName : '';

  const baseConfig = loadConfig({});
  const accountsCtx = { defaultProfileDir: baseConfig.userDataDir };
  const data = loadAccounts(baseConfig.accountsFile, accountsCtx);
  const account = data.accounts[accountId];
  if (!account) {
    emit({ ok: false, error: 'unknown_account', message: 'La cuenta no existe.' });
    return 1;
  }

  const config = { ...baseConfig, userDataDir: resolveProfileDir(account.profileDir), headless: true };
  const runId = `creation-${Date.now()}`;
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

    const hall = new HallPage(browser);
    const existing = await hall.discoverBrutes();
    const api = buildApiClient(config, browser);
    const creationPage = new CreationPage(browser, api);
    await creationPage.openHome();
    const ui = await creationPage.readState();
    const store = new StateStore(config.stateFile, logger, false);
    store.load();

    const reserve = Math.max(0, config.slotMinReserve);
    const persistState = (bruteCount: number, gold: number | null, nextSlotCost: number | null): Record<string, unknown> => {
      const derived = deriveCreationState({ bruteCount, gold, nextSlotCost, reserve });
      const now = new Date();
      applyAccountCreationState(data, accountId, derived, now);
      writeAccounts(config.accountsFile, data, now);
      return { ...derived, updatedAt: now.toISOString() };
    };

    if (ui.nextSlotCost === null) {
      persistState(existing.length, ui.gold, null);
      emit({ ok: false, error: 'cost_unknown', message: 'No se pudo leer el coste del siguiente slot en la portada.' });
      return 1;
    }
    if (ui.gold === null) {
      persistState(existing.length, null, ui.nextSlotCost);
      emit({ ok: false, error: 'balance_unknown', message: 'No se pudo leer el oro de la cuenta en la portada.' });
      return 1;
    }
    if (mode === 'buy-slot' && ui.nextSlotCost === 0) {
      persistState(existing.length, ui.gold, ui.nextSlotCost);
      emit({ ok: false, error: 'no_purchase_needed', message: 'Ya hay un slot gratis: no hace falta comprar.' });
      return 1;
    }
    if (ui.nextSlotCost > 0) {
      const strategy: SlotPurchaseStrategy = account.slotPurchase === 'inherit' ? config.slotPurchase : account.slotPurchase;
      if (ui.gold < ui.nextSlotCost + reserve) {
        persistState(existing.length, ui.gold, ui.nextSlotCost);
        emit({
          ok: false,
          error: 'insufficient_funds',
          message: `Oro insuficiente: hay ${ui.gold}, el slot cuesta ${ui.nextSlotCost} y la reserva es ${reserve}.`,
          cost: ui.nextSlotCost,
          gold: ui.gold,
          reserve,
        });
        return 1;
      }
      if (!confirmed) {
        persistState(existing.length, ui.gold, ui.nextSlotCost);
        emit({
          ok: false,
          error: 'confirm_required',
          message: `Confirmar el gasto de ${ui.nextSlotCost} de oro es obligatorio.`,
          cost: ui.nextSlotCost,
          gold: ui.gold,
          strategy,
        });
        return 1;
      }
    }

    // Nombre: el pedido por el usuario o generado. La disponibilidad la comprueba
    // el propio cliente al pulsar Validate (GET /api/brute/:nombre/available); si
    // está ocupado no hay PUT y se prueba el siguiente candidato.
    const plan = planNameAttempts({
      names: config.createNames,
      template: config.createNameTemplate,
      suffixes: config.createNameSuffixes,
      maxAttempts: config.createNameMaxAttempts,
      taken: existing,
    });
    const candidates = requestedName ? [requestedName] : plan.attempts;
    let outcome: CreateOutcome | null = null;
    let name: string | null = null;
    for (const candidate of candidates) {
      if (candidate !== candidates[0]) {
        // El intento anterior pudo dejar alerta/estado en el formulario: se vuelve a la portada.
        await creationPage.openHome();
      }
      const attempt = await creationPage.createBrute({ name: candidate, appearance });
      if (attempt.outcome === 'name_taken') {
        logger.info('creation_name_taken', { name: candidate, source: 'client' });
        outcome = attempt;
        continue;
      }
      outcome = attempt;
      name = candidate;
      break;
    }
    if (!outcome) {
      emit({ ok: false, error: 'name_taken', message: 'No se pudo intentar ningún nombre.' });
      return 1;
    }
    if (name === null && outcome.outcome === 'name_taken') {
      emit({
        ok: false,
        error: 'name_taken',
        message: requestedName
          ? `El nombre "${requestedName}" ya está ocupado.`
          : `Ningún nombre generado quedó libre tras ${candidates.length} intento(s).`,
      });
      return 1;
    }
    name = name as string;
    const now = new Date();
    const date = getGameDate(now, config.gameTimezone);
    if (outcome.outcome === 'name_taken') {
      emit({ ok: false, error: 'name_taken', message: `El nombre "${name}" ya está ocupado.` });
      return 1;
    }
    if (outcome.outcome === 'login_required') {
      account.session = { state: 'expired', checkedAt: now.toISOString(), message: 'La sesión no está activa al crear un bruto.' };
      writeAccounts(config.accountsFile, data, now);
      emit({ ok: false, error: 'auth_required', message: 'La sesión no está activa. Renueva la sesión desde Cuentas.' });
      return 1;
    }
    if (outcome.outcome === 'invalid_name') {
      emit({ ok: false, error: 'invalid_name', message: outcome.message || 'Nombre no válido.' });
      return 1;
    }
    if (outcome.outcome !== 'created') {
      const code = outcome.outcome === 'rejected' ? 'rejected' : outcome.outcome;
      emit({ ok: false, error: code, message: outcome.message || `El sitio rechazó la creación (${code}).` });
      return 1;
    }

    const createdName = outcome.name;
    const costPaid = outcome.goldLost !== null ? outcome.goldLost : ui.nextSlotCost > 0 ? ui.nextSlotCost : 0;
    const goldAfter = ui.gold - costPaid;
    store.recordCreation({
      date,
      accountId,
      name: createdName,
      cost: costPaid,
      goldBefore: ui.gold,
      goldAfter,
      source: 'web',
      status: 'completed',
      confirmedBy: outcome.confirmedBy,
      recommendationOnly: false,
      reason: 'created_from_panel',
    });
    if (costPaid > 0) {
      store.recordSlotPurchase({
        date,
        accountId,
        name: createdName,
        cost: costPaid,
        goldBefore: ui.gold,
        goldAfter,
        source: 'web',
        status: 'completed',
        confirmedBy: outcome.confirmedBy,
        recommendationOnly: false,
        reason: 'slot_purchased_from_panel',
      });
      markSlotSpendConfirmed(data, accountId, now);
    }
    store.save();

    // El bruto reci?n creado ya existe en el sitio: leer su celda al momento para que el
    // panel lo muestre sin esperar al TTL de sincronizaci?n ni a un refresco manual.
    let refreshedBrute: Record<string, unknown> | null = null;
    try {
      const cell = new CellPage(browser, api);
      const snapshot = await cell.open(createdName);
      const refreshedAt = new Date();
      const refreshedDate = getGameDate(refreshedAt, config.gameTimezone);
      store.touchBrute(createdName, runId, refreshedAt);
      store.updateBruteSnapshot(createdName, { level: snapshot.level, fightsLeft: snapshot.fightsLeft, xp: null }, refreshedAt);
      store.setLevelUpPending(createdName, refreshedDate, snapshot.levelUpPending, refreshedAt);
      if (snapshot.profile) store.updateBruteProfile(createdName, snapshot.profile, 'cell_dom', refreshedAt);
      else if (snapshot.build) {
        store.updateBruteBuild(
          createdName,
          { ...snapshot.build, level: snapshot.level ?? snapshot.build.level },
          snapshot.domBuildSource ?? 'cell_data',
          refreshedAt,
        );
      }
      if (snapshot.rank !== null || snapshot.ascensions !== null) store.setBruteRank(createdName, snapshot.rank, snapshot.ascensions, refreshedAt);
      let portrait: { ok: boolean; reason: string | null } = { ok: false, reason: 'not_attempted' };
      try {
        const capture = await captureBrutePortrait(browser.page, createdName);
        if (capture.ok) {
          savePortrait(portraitsDir(config), createdName, capture.buffer);
          store.setBrutePortrait(
            createdName,
            { ok: true, file: `${createdName}.png`, capturedAt: refreshedAt.toISOString(), width: capture.width, height: capture.height, reason: null },
            refreshedAt,
          );
          portrait = { ok: true, reason: null };
        } else {
          store.setBrutePortrait(
            createdName,
            { ok: false, file: null, capturedAt: null, width: null, height: null, reason: capture.reason },
            refreshedAt,
          );
          portrait = { ok: false, reason: capture.reason };
        }
      } catch (err) {
        logger.warn('creation_portrait_failed', { brute: createdName, error: errorMessage(err).slice(0, 200) });
      }
      store.save();
      const syncResult: SyncBruteResult = {
        name: createdName,
        level: snapshot.level,
        fightsLeft: snapshot.fightsLeft,
        levelUpPending: snapshot.levelUpPending,
        tournament: snapshot.tournament,
        resting: snapshot.resting,
      };
      applySyncResult(data, accountId, [syncResult], refreshedAt);
      refreshedBrute = {
        name: createdName,
        level: snapshot.level,
        fightsLeft: snapshot.fightsLeft,
        levelUpPending: snapshot.levelUpPending,
        tournament: snapshot.tournament,
        resting: snapshot.resting,
        portrait,
        refreshedAt: refreshedAt.toISOString(),
      };
      logger.info('creation_brute_refreshed', {
        brute: createdName,
        level: snapshot.level,
        fightsLeft: snapshot.fightsLeft,
        portraitOk: portrait.ok,
      });
    } catch (err) {
      logger.warn('creation_refresh_failed', { brute: createdName, error: errorMessage(err).slice(0, 200) });
    }

    // Releer la portada para el saldo y coste reales; si falla, estimar de forma conservadora.
    let nextGold: number | null = goldAfter;
    let nextCost: number | null = null;
    try {
      await creationPage.openHome();
      const next = await creationPage.readState();
      if (next.gold !== null) nextGold = next.gold;
      nextCost = next.nextSlotCost;
    } catch (err) {
      logger.warn('creation_state_refresh_failed', { error: errorMessage(err).slice(0, 200) });
    }
    if (nextCost === null && costPaid > 0) {
      // Tras pagar un slot, el siguiente coste sigue la fórmula verificada con el nuevo número de brutos.
      nextCost = Math.round(500 + Math.max(existing.length + 1 - 3, 0) * (500 / 3));
    }
    if (nextCost === null) nextCost = ui.nextSlotCost;
    const creationView = persistState(existing.length + 1, nextGold, nextCost);

    emit({
      ok: true,
      accountId,
      mode,
      created: {
        name: createdName,
        cost: costPaid,
        goldBefore: ui.gold,
        goldAfter: nextGold,
        confirmedBy: outcome.confirmedBy,
        paidSlot: costPaid > 0,
      },
      brute: refreshedBrute,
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
        // Sin persistencia del estado de sesión; se informa igualmente.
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
