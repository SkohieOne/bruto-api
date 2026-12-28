// Worker del panel: abre la celda del bruto (solo lectura), captura el personaje
// oficial con Playwright (PNG data URL del propio sitio o screenshot 2x del
// elemento) y guarda data/portraits/<bruto>.png con retención acotada.
// También actualiza el perfil leído del DOM (stats, XP, rango, objetos, combates).
// Imprime SOLO JSON por stdout. Si falla, devuelve el motivo exacto y nunca inventa.

import { errorMessage } from '../errors.js';
import { buildApiClient } from '../api-client.js';
import { Logger } from '../logger.js';
import { CellPage } from '../pages/cell.js';
import { captureBrutePortrait, portraitsDir, savePortrait } from '../portrait.js';
import { acquireRunLock, StateStore, type RunLock } from '../storage.js';
import { loadConfig } from '../config.js';
import { BrowserSession } from '../browser.js';
import { BotPauseError } from '../errors.js';
import { detectRankReset } from '../ranks.js';

const BRUTE_NAME = /^[A-Za-z0-9_-]{1,60}$/;

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function pauseCode(err: unknown): string {
  if (!(err instanceof BotPauseError)) return 'error';
  switch (err.code) {
    case 'AUTH_REQUIRED':
      return 'auth_required';
    case 'CHALLENGE_REQUIRED':
      return 'challenge_required';
    case 'LOCKED':
      return 'locked';
    case 'RATE_LIMITED':
      return 'rate_limited';
    case 'SELECTOR_NOT_FOUND':
      return 'selector_not_found';
    case 'HTTP_ERROR':
    case 'TRANSIENT_EXHAUSTED':
      return 'http_error';
    default:
      return 'error';
  }
}

async function main(): Promise<number> {
  const brute = process.argv[2];
  if (!brute || !BRUTE_NAME.test(brute)) {
    emit({ ok: false, captured: false, error: 'bad_arguments', fallback: 'avatar_generic' });
    return 2;
  }
  const config = loadConfig({ brute });
  const runId = `portrait-${Date.now()}`;
  const logger = new Logger({
    runId,
    level: config.logLevel,
    dir: config.logDir,
    maxBytes: config.logMaxBytes,
    maxFiles: config.logMaxFiles,
    console: false,
  });
  const signal = new AbortController().signal;
  const dir = portraitsDir(config);
  let lock: RunLock | null = null;
  let browser: BrowserSession | null = null;
  let store: StateStore | null = null;
  const storeLoaded = { value: false };
  const getStore = (): StateStore => {
    if (!store) {
      store = new StateStore(config.stateFile, logger, false);
      if (!storeLoaded.value) {
        store.load();
        storeLoaded.value = true;
      }
    }
    return store;
  };

  try {
    lock = acquireRunLock(config.lockFile, logger);
    browser = await BrowserSession.launch(config, logger, signal);
    const api = buildApiClient(config, browser);
    const cell = new CellPage(browser, api);
    const snapshot = await cell.open(brute);

    const capture = await captureBrutePortrait(browser.page, brute);

    const now = new Date();
    const state = getStore();
    const previous = state.current.brutes[brute];
    const previousLevel = previous?.lastKnown.level ?? null;
    const previousRank = previous?.rank ?? null;
    const previousAscensions = previous?.ascensions ?? null;
    state.touchBrute(brute, runId, now);
    state.setTournamentPrompt(brute, snapshot.tournament === 'can_register', now);
    if (snapshot.profile) {
      state.updateBruteProfile(brute, snapshot.profile, 'cell_dom', now);
    } else if (snapshot.build) {
      state.updateBruteBuild(
        brute,
        { ...snapshot.build, level: snapshot.level ?? snapshot.build.level },
        snapshot.domBuildSource ?? 'cell_data',
        now,
      );
    }
    if (snapshot.rank !== null || snapshot.ascensions !== null) state.setBruteRank(brute, snapshot.rank, snapshot.ascensions, now);
    // Un reinicio de nivel por ascenso no es un error: se registra para la ficha y la línea de tiempo.
    const nextLevel = snapshot.level ?? snapshot.profile?.level ?? snapshot.build?.level ?? null;
    const change = detectRankReset({
      previousLevel,
      nextLevel,
      previousRank,
      nextRank: snapshot.rank ?? previousRank,
      previousAscensions,
      nextAscensions: snapshot.ascensions ?? previousAscensions,
    });
    if (change) {
      const today = new Date().toISOString().slice(0, 10);
      state.recordRankChange(
        brute,
        {
          date: today,
          type: change.type,
          verified: change.verified,
          previousLevel: change.previousLevel,
          newLevel: change.nextLevel,
          previousRank: change.previousRank,
          newRank: change.nextRank,
          previousAscensions: change.previousAscensions,
          newAscensions: change.nextAscensions,
          reason: change.reason,
        },
        now,
      );
    }

    if (capture.ok) {
      savePortrait(dir, brute, capture.buffer);
      state.setBrutePortrait(
        brute,
        { ok: true, file: `${brute}.png`, capturedAt: now.toISOString(), width: capture.width, height: capture.height, reason: null },
        now,
      );
      state.save();
      emit({
        ok: true,
        captured: true,
        brute,
        width: capture.width,
        height: capture.height,
        source: capture.source,
        selector: capture.selector,
        url: `/api/brutes/${encodeURIComponent(brute)}/portrait`,
      });
      return 0;
    }
    state.setBrutePortrait(brute, { ok: false, file: null, capturedAt: null, width: null, height: null, reason: capture.reason }, now);
    state.save();
    emit({ ok: false, captured: false, brute, error: 'capture_failed', reason: capture.reason, fallback: 'avatar_generic' });
    return 0;
  } catch (err) {
    try {
      const state = getStore();
      state.setBrutePortrait(
        brute,
        { ok: false, file: null, capturedAt: null, width: null, height: null, reason: pauseCode(err) },
        new Date(),
      );
      state.save();
    } catch {
      // Si el estado no se puede escribir, se informa igualmente del fallo.
    }
    emit({ ok: false, captured: false, brute, error: pauseCode(err), reason: errorMessage(err).slice(0, 200), fallback: 'avatar_generic' });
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
    emit({ ok: false, captured: false, error: 'error', reason: errorMessage(err).slice(0, 200), fallback: 'avatar_generic' });
    process.exitCode = 1;
  });
