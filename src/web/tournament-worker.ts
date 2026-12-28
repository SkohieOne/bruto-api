// Worker del panel para torneos (solo Playwright, sin fetch propio):
// - `sync <bruto>`: abre la celda (rango/aviso de torneo) y /:bruto/tournaments,
//   lee el historial por DOM y guarda los resultados verificados.
// - `register <bruto>`: inscribe al próximo torneo diario SOLO si la celda muestra
//   el aviso de inscripción (mismo botón real que usa el bot). Nunca inventa.
// Imprime SOLO JSON por stdout.

import { errorMessage, BotPauseError } from '../errors.js';
import { buildApiClient } from '../api-client.js';
import { Logger } from '../logger.js';
import { CellPage } from '../pages/cell.js';
import { detectRankReset } from '../ranks.js';
import {
  DAILY_TOURNAMENT_ROUNDS,
  parseTournamentHistoryText,
  parseTournamentRows,
  type TournamentResultRecord,
} from '../tournaments.js';
import { acquireRunLock, StateStore, type RunLock } from '../storage.js';
import { loadConfig } from '../config.js';
import { BrowserSession } from '../browser.js';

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
    default:
      return 'error';
  }
}

function nextTournamentDate(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString().slice(0, 10);
}

async function main(): Promise<number> {
  const rawMode = process.argv[2];
  const mode = rawMode === 'register' ? 'register' : rawMode === 'refresh' ? 'refresh' : 'sync';
  const brute = process.argv[3];
  if (!brute || !BRUTE_NAME.test(brute)) {
    emit({ ok: false, mode, error: 'bad_arguments' });
    return 2;
  }
  const config = loadConfig({ brute });
  const runId = `tournament-${mode}-${Date.now()}`;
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
  let store: StateStore | null = null;
  let loaded = false;
  const getStore = (): StateStore => {
    if (!store) {
      store = new StateStore(config.stateFile, logger, false);
      if (!loaded) {
        store.load();
        loaded = true;
      }
    }
    return store;
  };

  try {
    // Idempotencia: si el estado ya tiene una inscripción vigente, no se pulsa ni se abre el sitio.
    const preStore = getStore();
    const preNow = new Date();
    const preToday = preNow.toISOString().slice(0, 10);
    const nextDate = nextTournamentDate(preNow);
    const simulated = config.dryRun || config.levelUpRecommendOnly;
    if (mode === 'register') {
      const bruteState = preStore.current.brutes[brute];
      const futureRegistration = preStore.current.tournaments.some(
        (rec) => rec.brute === brute && rec.status === 'registered' && rec.date >= preToday,
      );
      if (futureRegistration || bruteState?.days?.[preToday]?.tournamentRegistered) {
        emit({
          ok: true,
          mode,
          brute,
          outcome: 'already',
          reason: 'tournament_already_registered_state',
          nextDate,
          dryRun: config.dryRun,
          rankChange: null,
        });
        return 0;
      }
    }
    lock = acquireRunLock(config.lockFile, logger);
    browser = await BrowserSession.launch(config, logger, signal);
    const api = buildApiClient(config, browser);
    const cell = new CellPage(browser, api);
    const snapshot = await cell.open(brute);
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const state = getStore();
    const previous = state.current.brutes[brute];
    const previousLevel = previous?.lastKnown.level ?? null;
    const previousRank = previous?.rank ?? null;
    const previousAscensions = previous?.ascensions ?? null;
    state.touchBrute(brute, runId, now);
    state.setTournamentPrompt(brute, snapshot.tournament === 'can_register', now);
    if (snapshot.profile) state.updateBruteProfile(brute, snapshot.profile, 'cell_dom', now);
    else if (snapshot.build) {
      state.updateBruteBuild(
        brute,
        { ...snapshot.build, level: snapshot.level ?? snapshot.build.level },
        snapshot.domBuildSource ?? 'cell_data',
        now,
      );
    }
    if (snapshot.rank !== null || snapshot.ascensions !== null) state.setBruteRank(brute, snapshot.rank, snapshot.ascensions, now);
    const nextLevel = snapshot.level ?? snapshot.profile?.level ?? snapshot.build?.level ?? null;
    if (nextLevel !== null || snapshot.fightsLeft !== null) {
      state.updateBruteSnapshot(brute, { level: nextLevel, fightsLeft: snapshot.fightsLeft }, now);
    }
    const change = detectRankReset({
      previousLevel,
      nextLevel,
      previousRank,
      nextRank: snapshot.rank ?? previousRank,
      previousAscensions,
      nextAscensions: snapshot.ascensions ?? previousAscensions,
    });
    if (change) {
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

    const rankChange = change
      ? {
          type: change.type,
          verified: change.verified,
          previousRank: change.previousRank,
          newRank: change.nextRank,
          previousLevel: change.previousLevel,
          newLevel: change.nextLevel,
          ascensions: change.nextAscensions,
        }
      : null;

    if (mode === 'refresh') {
      // Refresco automático de perfil (lectura del DOM de la celda y /destiny).
      state.save();
      emit({
        ok: true,
        mode,
        brute,
        refreshedAt: now.toISOString(),
        profileUpdated: Boolean(snapshot.profile),
        level: nextLevel,
        items: snapshot.profile?.items?.length ?? 0,
        rankChange,
      });
      return 0;
    }

    if (mode === 'register') {
      if (snapshot.tournament === 'registered') {
        state.recordTournamentRegistered(brute, today, 'ui', now);
        state.upsertTournament({
          brute,
          date: nextTournamentDate(now),
          type: 'daily',
          status: 'registered',
          outcome: 'unknown',
          roundReached: null,
          wins: null,
          losses: null,
          place: null,
          rewardGold: null,
          rewardXp: null,
          rounds: DAILY_TOURNAMENT_ROUNDS,
          verified: true,
          source: 'state',
          registeredAt: now.toISOString(),
          readAt: now.toISOString(),
          url: null,
        });
        state.save();
        emit({
          ok: true,
          mode,
          brute,
          outcome: 'already',
          reason: 'tournament_already_registered_ui',
          nextDate: nextTournamentDate(now),
          rankChange,
        });
        return 0;
      }
      if (snapshot.tournament === 'unavailable') {
        state.save();
        emit({
          ok: false,
          mode,
          brute,
          outcome: 'unavailable',
          error: 'tournament_unavailable',
          reason: 'La celda no mostró el aviso de inscripción al próximo torneo.',
        });
        return 1;
      }
      // DRY_RUN y modo recomendación: solo se registra lo que se habría hecho, sin pulsar.
      if (simulated) {
        state.save();
        logger.info('dry_run_would_register_tournament', {
          brute,
          source: 'panel',
          recommendationOnly: config.levelUpRecommendOnly && !config.dryRun,
          message: 'Simulación: no se envía la inscripción al torneo.',
        });
        emit({
          ok: true,
          mode,
          brute,
          outcome: 'planned',
          planned: true,
          dryRun: config.dryRun,
          reason: config.dryRun ? 'dry_run' : 'recommend_only',
          nextDate: nextTournamentDate(now),
          rankChange,
        });
        return 0;
      }
      state.recordTournamentAttempt(brute, today, now);
      state.save();
      try {
        const outcome = await cell.registerTournament(brute);
        if (outcome === 'registered' || outcome === 'already') {
          state.recordTournamentRegistered(brute, today, 'ui', now);
          state.upsertTournament({
            brute,
            date: nextTournamentDate(now),
            type: 'daily',
            status: 'registered',
            outcome: 'unknown',
            roundReached: null,
            wins: null,
            losses: null,
            place: null,
            rewardGold: null,
            rewardXp: null,
            rounds: DAILY_TOURNAMENT_ROUNDS,
            verified: true,
            source: 'state',
            registeredAt: now.toISOString(),
            readAt: now.toISOString(),
            url: null,
          });
          state.save();
          emit({ ok: true, mode, brute, outcome, nextDate: nextTournamentDate(now), rankChange });
          return 0;
        }
        state.save();
        emit({ ok: false, mode, brute, outcome: 'unavailable', error: 'tournament_unavailable', reason: 'El sitio no confirmó la inscripción.' });
        return 1;
      } catch (err) {
        state.recordTournamentFailure(brute, today, now);
        state.save();
        emit({ ok: false, mode, brute, outcome: 'failed', error: pauseCode(err), reason: errorMessage(err).slice(0, 200) });
        return 1;
      }
    }

    // mode === 'sync': historial de torneos por DOM.
    const { text, rows } = await cell.readTournamentHistory(brute);
    const parsed = rows.length > 0 ? parseTournamentRows(brute, rows) : parseTournamentHistoryText(brute, text);
    let added = 0;
    let updated = 0;
    for (const entry of parsed.entries) {
      const existing = state.current.tournaments.find(
        (item) => item.brute === entry.brute && item.date === entry.date && item.type === entry.type,
      );
      if (existing?.verified && entry.verified) {
        if (existing.outcome === entry.outcome && existing.place === entry.place && existing.wins === entry.wins) continue;
        updated += 1;
      } else {
        added += 1;
      }
      const record: TournamentResultRecord = { ...entry, source: 'dom' };
      state.upsertTournament(record);
    }
    state.setTournamentsReadAt(brute, now);
    state.save();
    logger.info('tournament_history_read', { brute, entries: parsed.entries.length, added, updated, skipped: parsed.skipped, via: 'panel' });
    emit({
      ok: true,
      mode,
      brute,
      entries: parsed.entries.length,
      added,
      updated,
      skipped: parsed.skipped,
      historyReadAt: now.toISOString(),
      rows: rows.length,
      rankChange,
      records: parsed.entries.map((r) => ({
        date: r.date,
        type: r.type,
        outcome: r.outcome,
        place: r.place,
        roundReached: r.roundReached,
        source: 'dom',
      })),
    });
    return 0;
  } catch (err) {
    emit({
      ok: false,
      mode,
      brute: brute ?? null,
      error: pauseCode(err),
      reason: errorMessage(err).slice(0, 200),
    });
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
    emit({ ok: false, error: 'error', reason: errorMessage(err).slice(0, 200) });
    process.exitCode = 1;
  });
