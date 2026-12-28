// Máquina de estados del bot:
// init -> authCheck -> discoverBrutes -> runDailyLoop -> tournamentLoop -> summary -> cleanup
// Cualquier pausa global (sesión, captcha/2FA, 429, HTTP inesperado, selector roto)
// salta a summary/cleanup, registra el incidente y notifica si hay webhook.
// La subida de nivel en modo manual (o fallida) pausa solo ese bruto (paused_level_up)
// y el resto del ciclo continúa con los demás brutos y el torneo.

import path from 'node:path';
import type { AppConfig, LevelUpStrategy, MyBruteConfig } from './config.js';
import { isDataStale } from './freshness.js';
import { isWithinPreferredTournamentWindow, isWithinTimeWindow as isWithinGlobalTimeWindow } from './tournament-schedule.js';
import {
  accountIdForBrute,
  applyAccountCreationState,
  applyBrutePolicy,
  effectiveBruteSettings,
  effectiveTournamentAuto,
  effectiveTournamentSchedule,
  loadAccountsSafe,
  resolveProfileDir,
  writeAccounts,
  type AccountRecord,
  type AccountsFile,
} from './accounts.js';
import { BrowserSession } from './browser.js';
import { captureBrutePortrait, portraitsDir, savePortrait } from './portrait.js';
import { EventPublisher, type PublishInput } from './events.js';
import { FightStore } from './fight-store.js';
import { compactFightFromRaw } from './fights.js';
import { decideCreationPlan, decideSlotPurchase, deriveCreationState, planNameAttempts, type SlotPurchaseStrategy } from './creation.js';
import {
  ActionOutcomeUnknownError,
  ActionRejectedError,
  AuthRequiredError,
  BotPauseError,
  RunAbortedError,
  UiTimeoutError,
  errorMessage,
  type BotPauseCode,
} from './errors.js';
import type { Logger } from './logger.js';
import type { Notifier } from './notifier.js';
import { chooseLevelUpChoice, pickChoiceFromWebhookResponse, type LevelUpChoice } from './levelup.js';
import { choosePriorityLevelUp } from './levelup-priority.js';
import { decisionAudit, scoreLevelUpChoices, type SmartAuditFields } from './levelup-smart.js';
import { detectRankReset } from './ranks.js';
import { DAILY_TOURNAMENT_ROUNDS, parseTournamentHistoryText, parseTournamentRows, type TournamentResultRecord } from './tournaments.js';
import { ArenaPage, chooseOpponent, type FightConfirmation } from './pages/arena.js';
import { ApiClient, buildApiClient } from './api-client.js';
import { AuthFlow } from './pages/auth.js';
import { CellPage, type CellSnapshot } from './pages/cell.js';
import { CreationPage } from './pages/create.js';
import { FightPage } from './pages/fight.js';
import { HallPage } from './pages/hall.js';
import { LevelUpPage, type LevelUpConfirmation, type LevelUpScreen } from './pages/levelup.js';
import { acquireRunLock, StateStore, type RunLock } from './storage.js';
import { deriveBruteStatus, type BruteRunSummary, type LevelUpRunSummary, type RunStatus, type RunSummary } from './types.js';
import { throwIfAborted } from './ui.js';
import { postJson } from './webhook.js';

export type Phase =
  | 'init'
  | 'authCheck'
  | 'discoverBrutes'
  | 'creation'
  | 'syncData'
  | 'runDailyLoop'
  | 'tournamentLoop'
  | 'tournamentResults'
  | 'summary'
  | 'cleanup';

export interface BotDeps {
  config: AppConfig;
  logger: Logger;
  store: StateStore;
  notifier: Notifier;
  runId: string;
  signal: AbortSignal;
  /** Bus de eventos en vivo (opcional; si falta no se publica nada). */
  events?: EventPublisher | null;
}

const PAUSE_STATUS: Record<BotPauseCode, RunStatus> = {
  LOCKED: 'paused_locked',
  AUTH_REQUIRED: 'paused_auth',
  CHALLENGE_REQUIRED: 'paused_challenge',
  RATE_LIMITED: 'paused_rate_limit',
  HTTP_ERROR: 'paused_http',
  TRANSIENT_EXHAUSTED: 'paused_http',
  SELECTOR_NOT_FOUND: 'paused_selector',
  STORAGE: 'failed',
};

const PAUSE_EVENT: Record<BotPauseCode, string | null> = {
  LOCKED: null,
  AUTH_REQUIRED: 'paused_auth',
  CHALLENGE_REQUIRED: 'paused_challenge',
  RATE_LIMITED: 'paused_rate_limit',
  HTTP_ERROR: 'paused_http',
  TRANSIENT_EXHAUSTED: 'paused_http',
  SELECTOR_NOT_FOUND: 'paused_selector',
  STORAGE: 'error',
};

/** Máximo de subidas de nivel encadenadas que se intentan por bruto y ejecución. */

function pushReason(detail: BruteRunSummary, reason: string): void {
  if (!detail.skippedReasons.includes(reason)) detail.skippedReasons.push(reason);
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

interface ZonedParts {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
}

function zonedParts(now: Date, timezone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const pick = (type: 'year' | 'month' | 'day' | 'hour' | 'minute'): string => parts.find((part) => part.type === type)?.value ?? '';
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: Number.parseInt(pick('hour'), 10) || 0,
    minute: Number.parseInt(pick('minute'), 10) || 0,
  };
}

/** Fecha YYYY-MM-DD en la zona horaria del juego (por defecto UTC). */
export function getGameDate(now: Date, timezone: string): string {
  const parts = zonedParts(now, timezone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function hhmmToMinutes(value: string): number {
  const [hours = '0', minutes = '0'] = value.split(':');
  return (Number.parseInt(hours, 10) || 0) * 60 + (Number.parseInt(minutes, 10) || 0);
}

/**
 * Ventana horaria inclusiva en la zona del juego. Si inicio > fin, cruza medianoche.
 * inicio === fin se considera ventana completa.
 */
function isWithinTimeWindow(now: Date, window: { timezone: string; start: string; end: string }): boolean {
  const parts = zonedParts(now, window.timezone);
  const current = parts.hour * 60 + parts.minute;
  const start = hhmmToMinutes(window.start);
  const end = hhmmToMinutes(window.end);
  if (start === end) return true;
  if (start < end) return current >= start && current <= end;
  return current >= start || current <= end;
}

function createSummary(config: AppConfig, runId: string, startedAt: Date): RunSummary {
  return {
    runId,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    mode: { dryRun: config.dryRun, headless: config.headless },
    status: 'completed',
    gameDate: getGameDate(startedAt, config.gameTimezone),
    bruteFilter: config.bruteFilter,
    brutesDiscovered: 0,
    brutesSelected: 0,
    brutesProcessed: 0,
    brutesSkipped: 0,
    brutesFailed: 0,
    fightsAttempted: 0,
    fightsCompleted: 0,
    fightsFailed: 0,
    fightsSkipped: 0,
    fightsPlanned: 0,
    wins: 0,
    losses: 0,
    xpGained: 0,
    tournamentsAttempted: 0,
    tournamentsRegistered: 0,
    tournamentsSkipped: 0,
    tournamentsFailed: 0,
    tournamentsPlanned: 0,
    levelUpsCompleted: 0,
    levelUpsPlanned: 0,
    levelUpsPaused: 0,
    levelUpsFailed: 0,
    creationsCompleted: 0,
    creationsPlanned: 0,
    creationsFailed: 0,
    slotPurchasesCompleted: 0,
    slotPurchasesPlanned: 0,
    creationReasons: [],
    actionsExecuted: 0,
    actionsSimulated: 0,
    actionsLimitReached: false,
    details: [],
    errors: [],
    notificationEvents: [],
  };
}

function newBruteDetail(brute: string): BruteRunSummary {
  return {
    brute,
    fightsAttempted: 0,
    fightsCompleted: 0,
    fightsFailed: 0,
    fightsSkipped: false,
    fightsPlanned: 0,
    wins: 0,
    losses: 0,
    xpGained: 0,
    fightsLeftBefore: null,
    fightsLeftAfter: null,
    levelUpPending: false,
    levelUps: [],
    tournamentAttempted: 0,
    tournamentRegistered: false,
    tournamentFailed: false,
    tournamentSkipped: false,
    tournamentPlanned: false,
    skippedReasons: [],
    error: null,
  };
}

export class MyBruteBot {
  private phase: Phase = 'init';
  private browser: BrowserSession | null = null;
  private apiClient: ApiClient | null = null;
  private authFlow: AuthFlow | null = null;
  private hallPage: HallPage | null = null;
  private cellPage: CellPage | null = null;
  private levelUpPage: LevelUpPage | null = null;
  private arenaPage: ArenaPage | null = null;
  private creationPage: CreationPage | null = null;
  private fightPage: FightPage | null = null;
  private replayStore: FightStore | null = null;
  private creationPause: { reason: string; message: string } | null = null;
  private releaseLock: RunLock | null = null;
  /** true solo tras cargar el estado con el lock en mano; evita guardar sobre un estado vacío. */
  private stateLoaded = false;

  private readonly summary: RunSummary;
  private readonly details = new Map<string, BruteRunSummary>();
  private discovered: string[] = [];
  private targets: string[] = [];
  private actionsExecuted = 0;
  private actionsSimulated = 0;
  private accounts: AccountsFile | null = null;

  constructor(private readonly deps: BotDeps) {
    this.summary = createSummary(deps.config, deps.runId, new Date());
  }

  async run(): Promise<RunSummary> {
    const { config, logger } = this.deps;
    try {
      this.transition('init');
      logger.info('run_started', {
        mode: config.dryRun ? 'dry_run' : 'real',
        headless: config.headless,
        baseUrl: config.baseUrl,
        bruteFilter: config.bruteFilter,
        timezone: config.gameTimezone,
        window: `${config.timeWindowStart}-${config.timeWindowEnd}`,
        maxActionsPerRun: config.maxActionsPerRun,
        maxFightsPerBrutePerDay: config.maxFightsPerBrutePerDay,
        tournamentsEnabled: config.tournamentsEnabled,
        opponentStrategy: config.opponentStrategy,
        levelUpStrategy: config.levelUpStrategy,
      });

      if (
        !isWithinTimeWindow(new Date(), {
          timezone: config.gameTimezone,
          start: config.timeWindowStart,
          end: config.timeWindowEnd,
        })
      ) {
        this.summary.status = 'skipped_window';
        logger.info('outside_time_window', {
          timezone: config.gameTimezone,
          window: `${config.timeWindowStart}-${config.timeWindowEnd}`,
          message: 'Fuera de la ventana horaria; no se abre el navegador.',
        });
        return this.summary;
      }

      this.releaseLock = acquireRunLock(config.lockFile, logger);
      logger.info('lock_acquired', { lockFile: config.lockFile });
      this.deps.store.load();
      this.stateLoaded = true;
      this.accounts = loadAccountsSafe(config.accountsFile, config.userDataDir);

      const browser = await BrowserSession.launch(config, logger, this.deps.signal);
      this.browser = browser;
      this.authFlow = new AuthFlow(browser, this.deps.notifier);
      this.hallPage = new HallPage(browser);
      this.apiClient = this.buildApiClient(config, browser);
      this.cellPage = new CellPage(browser, this.apiClient);
      this.levelUpPage = new LevelUpPage(browser, this.apiClient);
      this.arenaPage = new ArenaPage(browser, this.apiClient);
      this.creationPage = new CreationPage(browser, this.apiClient);
      this.fightPage = new FightPage(browser, this.apiClient);
      if (config.fightReplay.enabled) {
        this.replayStore = new FightStore({
          dir: config.fightReplay.dir,
          retentionDays: config.fightReplay.retentionDays,
          maxMb: config.fightReplay.maxMb,
          logger,
        });
      }
      this.publish({
        type: 'run_started',
        brute: null,
        data: { mode: config.dryRun ? 'dry_run' : 'real', headless: config.headless, brutes: 0 },
      });

      this.transition('authCheck');
      await this.authFlow.ensureAuthenticated();

      this.transition('discoverBrutes');
      await this.discoverBrutes();

      this.transition('creation');
      await this.runCreation();

      this.transition('syncData');
      await this.runSyncLoop();

      if (config.runFights) {
        this.transition('runDailyLoop');
        await this.runDailyLoop();
      } else {
        logger.info('fights_loop_disabled');
        for (const brute of this.targets) {
          const detail = this.ensureDetail(brute);
          detail.fightsSkipped = true;
          detail.skippedReasons.push('fights_loop_disabled');
        }
      }

      this.transition('tournamentLoop');
      await this.runTournamentLoop();

      if (config.runTournaments) {
        this.transition('tournamentResults');
        await this.runTournamentHistoryLoop();
      }

      this.summary.status =
        this.summary.fightsFailed > 0 || this.summary.tournamentsFailed > 0 || this.summary.brutesFailed > 0
          ? 'completed_with_errors'
          : 'completed';
    } catch (err) {
      await this.handleRunError(err);
    } finally {
      await this.finishRun();
    }
    return this.summary;
  }

  private transition(next: Phase): void {
    const from = this.phase;
    this.phase = next;
    this.deps.logger.info('state_transition', { from, to: next });
  }

  /** Cuenta del juego asociada a un bruto (o la cuenta del run si no se indica). */
  private accountIdFor(brute: string | null): string | null {
    if (brute) return accountIdForBrute(this.accounts, brute) ?? null;
    return this.accountForRun()?.id ?? null;
  }

  /** Publica un evento en vivo; nunca lanza hacia el flujo del bot. */
  private publish(input: PublishInput): void {
    const events = this.deps.events;
    if (!events) return;
    try {
      events.publish({ ...input, account: input.account ?? this.accountIdFor(input.brute) });
    } catch {
      // El bus de eventos es auxiliar: no debe tumbar una ejecución.
    }
  }

  private publishLevelUp(brute: string, detail: BruteRunSummary): void {
    const entry = detail.levelUps[detail.levelUps.length - 1];
    if (!entry) return;
    this.publish({
      type: 'level_up_chosen',
      brute,
      data: {
        status: entry.status,
        strategy: entry.strategy,
        choiceLabel: entry.choiceLabel,
        choiceType: entry.choiceType,
        previousLevel: entry.previousLevel,
        newLevel: entry.newLevel,
      },
    });
  }

  private requireBrowser(): BrowserSession {
    if (!this.browser) throw new Error('La sesión de navegador no está inicializada.');
    return this.browser;
  }

  /**
   * Cliente de API directo (ban-evasion fase 1): mismo origen que el navegador,
   * credenciales por cookies del contexto Chromium y fetch propio que inyecta la
   * cabecera Cookie (el Chromium no expone cookies al fetch del renderer).
   */
  private buildApiClient(config: MyBruteConfig, browser: BrowserSession): ApiClient {
    return buildApiClient(config, browser);
  }

  private requirePages(): { cell: CellPage; arena: ArenaPage; hall: HallPage; levelUp: LevelUpPage } {
    if (!this.cellPage || !this.arenaPage || !this.hallPage || !this.levelUpPage) {
      throw new Error('Las páginas no están inicializadas.');
    }
    return { cell: this.cellPage, arena: this.arenaPage, hall: this.hallPage, levelUp: this.levelUpPage };
  }

  private ensureDetail(brute: string): BruteRunSummary {
    let detail = this.details.get(brute);
    if (!detail) {
      detail = newBruteDetail(brute);
      this.details.set(brute, detail);
    }
    return detail;
  }

  private gameDate(now: Date = new Date()): string {
    return getGameDate(now, this.deps.config.gameTimezone);
  }

  private actionsLimitReached(counter: number): boolean {
    return counter >= this.deps.config.maxActionsPerRun;
  }

  private applySnapshot(brute: string, snapshot: CellSnapshot, detail: BruteRunSummary): void {
    const { config, store, runId } = this.deps;
    if (detail.fightsLeftBefore === null && snapshot.fightsLeft !== null) {
      detail.fightsLeftBefore = snapshot.fightsLeft;
    }
    if (snapshot.fightsLeft !== null) detail.fightsLeftAfter = snapshot.fightsLeft;
    detail.levelUpPending = snapshot.levelUpPending;

    if (!config.dryRun) {
      const now = new Date();
      const date = this.gameDate(now);
      const previous = store.current.brutes[brute];
      const previousLevel = previous?.lastKnown.level ?? null;
      const previousRank = previous?.rank ?? null;
      const previousAscensions = previous?.ascensions ?? null;
      const nextRank = snapshot.rank ?? previousRank;
      const nextAscensions = snapshot.ascensions ?? previousAscensions;
      store.touchBrute(brute, runId, now);
      if (snapshot.rank !== null || snapshot.ascensions !== null) {
        store.setBruteRank(brute, snapshot.rank, snapshot.ascensions, now);
      }
      if (snapshot.profile) {
        store.updateBruteProfile(brute, { ...snapshot.profile, level: snapshot.level ?? snapshot.profile.level }, 'cell_dom', now);
      } else if (snapshot.build) {
        store.updateBruteBuild(
          brute,
          { ...snapshot.build, level: snapshot.level ?? snapshot.build.level },
          snapshot.domBuildSource ?? 'cell_data',
          now,
        );
      }
      // Un reinicio de nivel (ascenso de rango/ascensión) no es un error: se registra
      // como cambio de rango verificado o como reinicio desconocido si falta el rango.
      const change = detectRankReset({
        previousLevel,
        nextLevel: snapshot.level,
        previousRank,
        nextRank,
        previousAscensions,
        nextAscensions,
      });
      if (change) {
        store.recordRankChange(
          brute,
          {
            date,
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
        this.deps.logger.info('rank_change_detected', {
          brute,
          type: change.type,
          verified: change.verified,
          previousLevel: change.previousLevel,
          newLevel: change.nextLevel,
          previousRank: change.previousRank,
          newRank: change.nextRank,
          reason: change.reason,
        });
        this.publish({
          type: 'rank_changed',
          brute,
          data: {
            change: change.type,
            verified: change.verified,
            previousRank: change.previousRank,
            newRank: change.nextRank,
            previousLevel: change.previousLevel,
            newLevel: change.nextLevel,
            ascensions: change.nextAscensions,
          },
        });
      }
      store.updateBruteSnapshot(brute, { level: snapshot.level, fightsLeft: snapshot.fightsLeft }, now);
      store.setTournamentPrompt(brute, snapshot.tournament === 'can_register', now);
      store.setLevelUpPending(brute, date, snapshot.levelUpPending, now);
      store.save();
    }
  }

  /** Fecha UTC del próximo torneo diario (la inscripción de hoy es para mañana, 00:00 UTC). */
  private nextTournamentDate(now: Date = new Date()): string {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString().slice(0, 10);
  }

  /** Registro idempotente de la inscripción en state.tournaments[]. */
  private upsertTournamentRegistration(brute: string, now: Date = new Date()): void {
    this.deps.store.upsertTournament({
      brute,
      date: this.nextTournamentDate(now),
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
  }

  private async discoverBrutes(): Promise<void> {
    const { config, logger, store, runId } = this.deps;
    const { hall } = this.requirePages();
    this.discovered = await hall.discoverBrutes();
    this.summary.brutesDiscovered = this.discovered.length;
    logger.info('brutes_discovered', { count: this.discovered.length, brutes: this.discovered });

    if (config.bruteFilter) {
      const wanted = config.bruteFilter.toLowerCase();
      this.targets = this.discovered.filter((name) => name.toLowerCase() === wanted);
      if (this.targets.length === 0) {
        logger.warn('brute_filter_no_match', { bruteFilter: config.bruteFilter, discovered: this.discovered });
      }
    } else {
      this.targets = [...this.discovered];
    }
    // Preferencias del panel: quita brutos excluidos y prioriza el principal.
    const policy = applyBrutePolicy(this.targets, this.accounts);
    if (policy.excluded.length > 0) {
      logger.info('brutes_excluded_panel', {
        excluded: policy.excluded,
        message: 'Brutos excluidos de acciones automáticas desde el panel web.',
      });
    }
    this.targets = policy.targets;
    // Ejecución por cuenta (--account): solo los brutos vinculados a esa cuenta.
    if (config.accountFilter) {
      const accountId = config.accountFilter;
      const before = this.targets.length;
      this.targets = this.targets.filter((name) => accountIdForBrute(this.accounts, name) === accountId);
      logger.info('account_filter_applied', { accountId, before, after: this.targets.length });
    }
    this.summary.brutesSelected = this.targets.length;

    if (this.targets.length === 0) {
      logger.warn('no_brutes_to_process');
      return;
    }
    // Los detalles del resumen se crean cuando el bucle realmente alcanza cada bruto,
    // para no mostrar como procesados a los que no llegaron por una pausa.
    if (!config.dryRun) {
      for (const brute of this.targets) store.touchBrute(brute, runId, new Date());
      store.save();
    }
  }

  // ---------------------------------------------------------------------------
  // Sincronización de datos (paso 1 del flujo; respeta AUTO_SYNC y el TTL)
  // ---------------------------------------------------------------------------

  private async runSyncLoop(): Promise<void> {
    const { config, store, logger, signal } = this.deps;
    if (!config.autoSync) {
      logger.info('sync_disabled');
      for (const brute of this.targets) {
        this.ensureDetail(brute).skippedReasons.push('sync_disabled');
      }
      return;
    }
    if (this.targets.length === 0) return;
    const { cell } = this.requirePages();
    const browser = this.requireBrowser();
    for (const brute of this.targets) {
      throwIfAborted(signal);
      const current = store.current.brutes[brute];
      const lastIso = current?.build?.updatedAt || current?.lastKnown?.updatedAt || null;
      const now = new Date();
      if (!isDataStale(lastIso, config.syncTtlSeconds, now)) {
        logger.info('sync_skipped', { brute, reason: 'fresh', lastSyncAt: lastIso, ttlSeconds: config.syncTtlSeconds });
        continue;
      }
      // Primera lectura sin datos previos: el bucle de acciones ya abre la celda y sincroniza.
      if (!lastIso && (config.runFights || config.runTournaments)) {
        logger.info('sync_skipped', { brute, reason: 'initial_sync_in_action_loop' });
        continue;
      }
      try {
        if (typeof browser.pace === 'function') await browser.pace('profile_sync');
        const profile = await cell.readRealProfile(brute);
        if (!profile) {
          logger.warn('sync_failed', { brute, reason: 'profile_unavailable' });
          continue;
        }
        if (config.dryRun) {
          logger.info('dry_run_would_sync', {
            brute,
            items: profile.items.length,
            level: profile.level,
            message: 'DRY_RUN: solo se registra la sincronización que se haría.',
          });
          continue;
        }
        store.touchBrute(brute, this.deps.runId, now);
        store.updateBruteProfile(brute, profile, 'cell_dom', now);
        store.setBruteRank(brute, profile.rank ?? current?.rank ?? null, current?.ascensions ?? null, now);
        store.updateBruteSnapshot(brute, { level: profile.level, fightsLeft: current?.lastKnown?.fightsLeft ?? null }, now);
        store.save();
        logger.info('brute_profile_synced', { brute, items: profile.items.length, level: profile.level, ttlSeconds: config.syncTtlSeconds });
      } catch (err) {
        if (err instanceof BotPauseError) throw err;
        logger.warn('sync_failed', { brute, error: errorMessage(err) });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Bucle de combates diarios
  // ---------------------------------------------------------------------------

  private async runDailyLoop(): Promise<void> {
    const { config, logger, store, signal } = this.deps;
    for (const brute of this.targets) {
      throwIfAborted(signal);
      const detail = this.ensureDetail(brute);
      try {
        // Deduplicación diaria: si el estado ya alcanzó el tope configurado, no se visita.
        if (config.maxFightsPerBrutePerDay > 0) {
          const done = store.peekDay(brute, this.gameDate())?.fightsCompleted ?? 0;
          if (done >= config.maxFightsPerBrutePerDay) {
            detail.fightsSkipped = true;
            detail.skippedReasons.push('daily_cap_reached');
            logger.info('brute_fights_skipped', {
              brute,
              reason: 'daily_cap_reached',
              doneToday: done,
              cap: config.maxFightsPerBrutePerDay,
            });
            continue;
          }
        }

        const { cell } = this.requirePages();
        let snapshot = await cell.open(brute);
        this.applySnapshot(brute, snapshot, detail);
        logger.info('brute_state', {
          brute,
          fightsLeft: snapshot.fightsLeft,
          resting: snapshot.resting,
          levelUpPending: snapshot.levelUpPending,
          level: snapshot.level,
          arenaAvailable: snapshot.arenaAvailable,
          tournament: snapshot.tournament,
        });

        this.publish({
          type: 'brute_started',
          brute,
          data: { phase: snapshot.levelUpPending ? 'level_up' : 'daily', level: snapshot.level, fightsLeft: snapshot.fightsLeft },
        });
        if (snapshot.levelUpPending) {
          this.publish({ type: 'level_up_pending', brute, data: { level: snapshot.level } });
          if (!config.runLevelUp) {
            detail.skippedReasons.push('level_up_disabled');
            logger.info('level_up_disabled', { brute, level: snapshot.level });
            continue;
          }
          const afterLevelUp = await this.handleLevelUp(brute, snapshot, detail);
          this.publishLevelUp(brute, detail);
          if (!afterLevelUp) continue;
          snapshot = afterLevelUp;
          this.applySnapshot(brute, snapshot, detail);
          logger.info('brute_state_after_level_up', {
            brute,
            fightsLeft: snapshot.fightsLeft,
            resting: snapshot.resting,
            levelUpPending: snapshot.levelUpPending,
            level: snapshot.level,
            arenaAvailable: snapshot.arenaAvailable,
            tournament: snapshot.tournament,
            source: 'before_fights',
          });
        }

        if (config.dryRun) {
          await this.planFightsDryRun(brute, snapshot, detail);
          continue;
        }

        if (snapshot.fightsLeft === 0) {
          detail.fightsSkipped = true;
          detail.skippedReasons.push('no_fights_left');
          logger.info('brute_fights_skipped', { brute, reason: 'no_fights_left' });
          continue;
        }
        if (snapshot.fightsLeft === null && !snapshot.arenaAvailable) {
          detail.fightsSkipped = true;
          detail.skippedReasons.push('arena_unavailable');
          logger.warn('brute_fights_skipped', { brute, reason: 'arena_unavailable' });
          continue;
        }

        await this.runFightsForBrute(brute, snapshot.fightsLeft, detail);
      } catch (err) {
        if (err instanceof RunAbortedError || err instanceof BotPauseError) throw err;
        if (err instanceof ActionRejectedError || err instanceof ActionOutcomeUnknownError) {
          detail.error ??= errorMessage(err);
          logger.error('brute_failed', { brute, stage: 'fights', error: errorMessage(err) });
          continue;
        }
        throw err;
      }
    }
  }

  /** DRY_RUN: navega y valida selectores, elige oponente y registra el plan sin enviar nada. */
  private async planFightsDryRun(brute: string, snapshot: CellSnapshot, detail: BruteRunSummary): Promise<void> {
    const { config, logger, store } = this.deps;
    const { cell, arena } = this.requirePages();

    if (snapshot.fightsLeft === 0) {
      detail.fightsSkipped = true;
      detail.skippedReasons.push('no_fights_left');
      logger.info('brute_fights_skipped', { brute, reason: 'no_fights_left' });
      return;
    }
    if (snapshot.fightsLeft === null && !snapshot.arenaAvailable) {
      detail.fightsSkipped = true;
      detail.skippedReasons.push('arena_unavailable');
      return;
    }
    if (this.actionsLimitReached(this.actionsSimulated)) {
      this.summary.actionsLimitReached = true;
      detail.fightsSkipped = true;
      detail.skippedReasons.push('action_limit_reached');
      logger.info('action_limit_reached', { brute, stage: 'fights_dry_run', actionsSimulated: this.actionsSimulated });
      return;
    }

    await cell.clickArena();
    const arenaInfo = await arena.waitReady(brute);
    if (arenaInfo.redirectedToCell) {
      detail.fightsSkipped = true;
      detail.skippedReasons.push('no_fights_left');
      return;
    }
    const cards = await arena.listOpponents();
    if (cards.length === 0) {
      detail.fightsSkipped = true;
      detail.skippedReasons.push('no_opponents');
      return;
    }
    const opponent = chooseOpponent(cards, config.opponentStrategy);
    const fightsLeft = snapshot.fightsLeft ?? arenaInfo.fightsLeft ?? 1;
    let planned = Math.min(fightsLeft, config.maxActionsPerRun - this.actionsSimulated);
    if (config.maxFightsPerBrutePerDay > 0) {
      const done = store.peekDay(brute, this.gameDate())?.fightsCompleted ?? 0;
      planned = Math.min(planned, Math.max(0, config.maxFightsPerBrutePerDay - done));
    }
    if (planned <= 0) {
      this.summary.actionsLimitReached = true;
      detail.fightsSkipped = true;
      detail.skippedReasons.push('daily_cap_reached');
      return;
    }

    detail.fightsPlanned += planned;
    detail.fightsLeftBefore = snapshot.fightsLeft;
    detail.fightsLeftAfter = snapshot.fightsLeft;
    this.actionsSimulated += planned;
    if (this.actionsLimitReached(this.actionsSimulated)) this.summary.actionsLimitReached = true;

    logger.info('dry_run_would_fight', {
      brute,
      plannedFights: planned,
      fightsLeft,
      opponent: opponent.nameGuess,
      opponentLevel: opponent.level,
      strategy: config.opponentStrategy,
      opponentIndex: opponent.index,
      message: 'DRY_RUN: no se envía ningún combate.',
    });
    this.publish({
      type: 'fight_started',
      brute,
      data: { fightId: null, opponent: opponent.nameGuess, opponentLevel: opponent.level, planned: true },
    });
    this.publish({
      type: 'fight_finished',
      brute,
      data: {
        fightId: null,
        opponent: opponent.nameGuess,
        outcome: 'unknown',
        xpWon: null,
        fightsLeft: snapshot.fightsLeft,
        replaySaved: false,
        replayId: null,
        planned: true,
      },
    });
  }

  private async runFightsForBrute(brute: string, initialFightsLeft: number | null, detail: BruteRunSummary): Promise<void> {
    const { config, logger, store, runId, signal } = this.deps;
    const session = this.requireBrowser();
    const { cell, arena } = this.requirePages();
    let remaining = initialFightsLeft;
    let iterations = 0;

    for (;;) {
      throwIfAborted(signal);
      if (remaining !== null && remaining <= 0) break;
      // Si tras un combate no se pudo determinar cuántos quedan, se corta por seguridad.
      if (iterations > 0 && remaining === null) {
        detail.fightsSkipped = true;
        if (!detail.skippedReasons.includes('fights_left_unknown')) detail.skippedReasons.push('fights_left_unknown');
        logger.warn('fights_left_unknown', {
          brute,
          message: 'No se pudo determinar cuántos combates quedan tras el último; se detiene este bruto.',
        });
        break;
      }

      const date = this.gameDate();
      if (config.maxFightsPerBrutePerDay > 0) {
        const done = store.peekDay(brute, date)?.fightsCompleted ?? 0;
        if (done >= config.maxFightsPerBrutePerDay) {
          detail.fightsSkipped = true;
          if (!detail.skippedReasons.includes('daily_cap_reached')) detail.skippedReasons.push('daily_cap_reached');
          logger.info('brute_fights_skipped', {
            brute,
            reason: 'daily_cap_reached',
            doneToday: done,
            cap: config.maxFightsPerBrutePerDay,
          });
          break;
        }
      }

      if (this.actionsLimitReached(this.actionsExecuted)) {
        this.summary.actionsLimitReached = true;
        detail.fightsSkipped = true;
        if (!detail.skippedReasons.includes('action_limit_reached')) detail.skippedReasons.push('action_limit_reached');
        logger.info('action_limit_reached', {
          brute,
          stage: 'fights',
          actionsExecuted: this.actionsExecuted,
          maxActionsPerRun: config.maxActionsPerRun,
        });
        break;
      }

      // Estamos en la celda: pulsar Arena y esperar oponentes.
      await cell.clickArena();
      const arenaInfo = await arena.waitReady(brute);
      if (arenaInfo.redirectedToCell) {
        remaining = 0;
        detail.fightsLeftAfter = 0;
        detail.fightsSkipped = true;
        detail.skippedReasons.push('no_fights_left');
        logger.info('arena_redirected_to_cell', { brute, reason: 'no_fights_left' });
        break;
      }
      if (remaining === null && arenaInfo.fightsLeft !== null) remaining = arenaInfo.fightsLeft;

      const cards = await arena.listOpponents();
      if (cards.length === 0) {
        detail.fightsSkipped = true;
        detail.skippedReasons.push('no_opponents');
        logger.warn('arena_without_opponents', { brute });
        break;
      }
      const opponent = chooseOpponent(cards, config.opponentStrategy);

      logger.info('fight_starting', {
        brute,
        opponent: opponent.nameGuess,
        opponentLevel: opponent.level,
        opponentIndex: opponent.index,
        strategy: config.opponentStrategy,
        fightsLeft: remaining,
      });

      const attemptDate = this.gameDate();
      detail.fightsAttempted += 1;
      store.touchBrute(brute, runId, new Date());
      store.recordFightAttempt(brute, attemptDate, new Date());
      store.save();
      this.actionsExecuted += 1;
      await session.pace('before_fight');

      this.publish({
        type: 'fight_started',
        brute,
        data: { fightId: null, opponent: opponent.nameGuess, opponentLevel: opponent.level, planned: false },
      });
      let confirmation: FightConfirmation;
      try {
        confirmation = await arena.startFight(brute, opponent);
      } catch (err) {
        if (err instanceof ActionRejectedError || err instanceof ActionOutcomeUnknownError) {
          // No se reintenta el envío: se registra el fallo y se sigue con otro bruto.
          detail.fightsFailed += 1;
          detail.error ??= errorMessage(err);
          store.recordFightFailure(brute, attemptDate, new Date());
          store.save();
          logger.error('fight_failed', { brute, opponent: opponent.nameGuess, error: errorMessage(err) });
          break;
        }
        throw err;
      }

      const finishedDate = this.gameDate();
      const outcome: 'win' | 'loss' | 'unknown' = confirmation.known
        ? confirmation.victories !== null && confirmation.victories > 0
          ? 'win'
          : 'loss'
        : 'unknown';
      store.recordFightResult(
        brute,
        finishedDate,
        { outcome, xpWon: confirmation.xpWon, fightsLeft: confirmation.fightsLeft },
        { opponent: opponent.nameGuess, fightId: confirmation.fightId },
        new Date(),
      );
      store.save();

      detail.fightsCompleted += 1;
      if (outcome === 'win') detail.wins += 1;
      else if (outcome === 'loss') detail.losses += 1;
      detail.xpGained += confirmation.xpWon ?? 0;
      if (confirmation.fightsLeft !== null) {
        remaining = confirmation.fightsLeft;
        detail.fightsLeftAfter = confirmation.fightsLeft;
      } else {
        remaining = null;
      }
      iterations += 1;

      logger.info('fight_completed', {
        brute,
        opponent: opponent.nameGuess,
        outcome,
        xpWon: confirmation.xpWon,
        fightsLeft: confirmation.fightsLeft,
        fightId: confirmation.fightId,
        confirmedBy: confirmation.known ? 'api' : 'url',
      });

      // Repetición: se captura de forma pasiva en la página del combate. Un fallo aquí no afecta al run.
      let replaySaved = false;
      const replayId = confirmation.fightId;
      if (config.fightReplay.enabled && replayId && this.fightPage && this.replayStore) {
        try {
          const capture = await this.fightPage.capture(brute, replayId);
          if (capture.ok) {
            const record = compactFightFromRaw(capture.raw, {
              brute,
              opponent: opponent.nameGuess,
              outcome,
              xpWon: confirmation.xpWon,
              source: config.baseUrl.includes('eternaltwin') ? 'site' : 'mock',
              savedAt: new Date().toISOString(),
            });
            const saved = this.replayStore.save({ ...record, id: replayId });
            replaySaved = Boolean(saved);
            if (saved) {
              logger.info('fight_replay_saved', {
                brute,
                fightId: replayId,
                steps: saved.steps.length,
                degraded: saved.degraded,
                degradeReason: saved.degradeReason,
              });
            } else {
              logger.warn('fight_replay_not_saved', { brute, fightId: replayId });
            }
          } else {
            logger.warn('fight_replay_capture_failed', { brute, fightId: replayId, reason: capture.reason });
          }
        } catch (err) {
          logger.warn('fight_replay_capture_failed', { brute, fightId: replayId, error: errorMessage(err).slice(0, 200) });
        }
      }
      this.publish({
        type: 'fight_finished',
        brute,
        data: {
          fightId: confirmation.fightId,
          opponent: opponent.nameGuess,
          outcome,
          xpWon: confirmation.xpWon,
          fightsLeft: confirmation.fightsLeft,
          replaySaved,
          replayId: replaySaved ? replayId : null,
          planned: false,
        },
      });

      if (remaining !== null && remaining <= 0) break;

      // Volver a la celda para leer el estado real del servidor antes de seguir.
      await session.pace('return_to_cell');
      let snapshot = await cell.open(brute);
      this.applySnapshot(brute, snapshot, detail);
      if (snapshot.levelUpPending) {
        logger.info('level_up_pending_after_fight', {
          brute,
          message: 'Subida de nivel pendiente tras el combate.',
        });
        this.publish({ type: 'level_up_pending', brute, data: { level: snapshot.level } });
        const afterLevelUp = await this.handleLevelUp(brute, snapshot, detail);
        this.publishLevelUp(brute, detail);
        if (!afterLevelUp) break;
        snapshot = afterLevelUp;
        this.applySnapshot(brute, snapshot, detail);
        logger.info('brute_state_after_level_up', {
          brute,
          fightsLeft: snapshot.fightsLeft,
          resting: snapshot.resting,
          levelUpPending: snapshot.levelUpPending,
          level: snapshot.level,
          arenaAvailable: snapshot.arenaAvailable,
          source: 'after_fight',
        });
      }
      if (snapshot.fightsLeft !== null) {
        remaining = snapshot.fightsLeft;
      } else if (confirmation.fightsLeft === null) {
        remaining = null;
      } else {
        remaining = confirmation.fightsLeft;
      }
    }

    if (detail.fightsCompleted === 0 && detail.fightsFailed === 0 && detail.skippedReasons.length === 0) {
      detail.fightsSkipped = true;
      detail.skippedReasons.push('no_fights_performed');
    }
  }

  // ---------------------------------------------------------------------------
  // Bucle de torneos (inscripción diaria; las rondas se juegan solas)
  // ---------------------------------------------------------------------------

  private async runTournamentLoop(): Promise<void> {
    const { config, logger, store, runId, signal } = this.deps;

    if (!config.tournamentsEnabled || !config.runTournaments) {
      logger.info('tournaments_disabled');
      for (const brute of this.targets) {
        const detail = this.ensureDetail(brute);
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('tournaments_disabled');
      }
      return;
    }

    const { cell } = this.requirePages();
    for (const brute of this.targets) {
      throwIfAborted(signal);
      const detail = this.ensureDetail(brute);
      const today = this.gameDate();
      const now = new Date();

      // Precedencia bruto → cuenta → global (AUTO_TOURNAMENT_REGISTER).
      if (!effectiveTournamentAuto(this.accounts, brute, config.autoTournamentRegister)) {
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('auto_tournament_register_off');
        logger.info('tournament_skipped', { brute, reason: 'auto_tournament_register_off', date: today });
        this.publish({ type: 'tournament_registered', brute, data: { outcome: 'skipped' } });
        continue;
      }

      // Ventana horaria global (TIME_WINDOW_START/END, zona del juego).
      if (!isWithinGlobalTimeWindow(config.timeWindowStart, config.timeWindowEnd, now, config.gameTimezone)) {
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('outside_time_window');
        logger.info('tournament_skipped', { brute, reason: 'outside_time_window', date: today });
        this.publish({ type: 'tournament_registered', brute, data: { outcome: 'skipped' } });
        continue;
      }

      // Hora preferida con jitter (bruto → cuenta → global).
      const schedule = effectiveTournamentSchedule(this.accounts, brute, config.tournamentPreferredTime, config.tournamentJitterMaxSeconds);
      if (!isWithinPreferredTournamentWindow(schedule.preferredTime, schedule.jitterMaxSeconds, now, config.gameTimezone)) {
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('outside_preferred_tournament_window');
        logger.info('tournament_skipped', {
          brute,
          reason: 'outside_preferred_tournament_window',
          preferredTime: schedule.preferredTime,
          jitterMaxSeconds: schedule.jitterMaxSeconds,
        });
        this.publish({ type: 'tournament_registered', brute, data: { outcome: 'skipped' } });
        continue;
      }

      // Deduplicación diaria: si el estado ya dice inscrito hoy, no se vuelve a pulsar.
      if (store.peekDay(brute, today)?.tournamentRegistered) {
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('tournament_already_registered_state');
        logger.info('tournament_skipped', { brute, reason: 'already_registered_state', date: today });
        continue;
      }

      // DRY_RUN y modo recomendación solo registran lo que harían (sin pulsar).
      const simulated = config.dryRun || config.levelUpRecommendOnly;
      const counter = simulated ? this.actionsSimulated : this.actionsExecuted;
      if (this.actionsLimitReached(counter)) {
        this.summary.actionsLimitReached = true;
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('action_limit_reached');
        logger.info('action_limit_reached', {
          brute,
          stage: 'tournament',
          actionsExecuted: this.actionsExecuted,
          actionsSimulated: this.actionsSimulated,
        });
        break;
      }

      const snapshot = await cell.open(brute);
      this.applySnapshot(brute, snapshot, detail);

      if (snapshot.tournament === 'registered') {
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('tournament_already_registered_ui');
        if (!config.dryRun) {
          store.recordTournamentRegistered(brute, this.gameDate(), 'ui', new Date());
          this.upsertTournamentRegistration(brute);
          store.save();
        }
        logger.info('tournament_skipped', { brute, reason: 'already_registered_ui' });
        continue;
      }
      if (snapshot.tournament === 'unavailable') {
        detail.tournamentSkipped = true;
        detail.skippedReasons.push('tournament_unavailable');
        logger.info('tournament_skipped', {
          brute,
          reason: 'unavailable',
          message: 'Sin panel de inscripción (ya inscrito, rank-up pendiente o torneo no disponible).',
        });
        continue;
      }

      // snapshot.tournament === 'can_register'
      if (simulated) {
        detail.tournamentPlanned = true;
        this.actionsSimulated += 1;
        if (this.actionsLimitReached(this.actionsSimulated)) this.summary.actionsLimitReached = true;
        logger.info('dry_run_would_register_tournament', {
          brute,
          recommendationOnly: config.levelUpRecommendOnly && !config.dryRun,
          message: config.dryRun
            ? 'DRY_RUN: no se envía la inscripción al torneo.'
            : 'Modo recomendación: no se envía la inscripción al torneo.',
        });
        this.publish({ type: 'tournament_started', brute, data: { planned: true } });
        this.publish({ type: 'tournament_registered', brute, data: { outcome: 'planned' } });
        continue;
      }

      const attemptDate = this.gameDate();
      detail.tournamentAttempted += 1;
      this.actionsExecuted += 1;
      store.touchBrute(brute, runId, new Date());
      store.recordTournamentAttempt(brute, attemptDate, new Date());
      store.save();

      this.publish({ type: 'tournament_started', brute, data: { planned: false } });
      try {
        const outcome = await cell.registerTournament(brute);
        if (outcome === 'registered') {
          detail.tournamentRegistered = true;
          store.recordTournamentRegistered(brute, this.gameDate(), 'bot', new Date());
          this.upsertTournamentRegistration(brute);
          store.save();
          logger.info('tournament_registered', { brute });
          this.publish({ type: 'tournament_registered', brute, data: { outcome: 'registered' } });
        } else if (outcome === 'already') {
          detail.tournamentSkipped = true;
          detail.skippedReasons.push('tournament_already_registered_ui');
          store.recordTournamentRegistered(brute, this.gameDate(), 'ui', new Date());
          this.upsertTournamentRegistration(brute);
          store.save();
          logger.info('tournament_skipped', { brute, reason: 'already' });
          this.publish({ type: 'tournament_registered', brute, data: { outcome: 'already' } });
        } else {
          detail.tournamentSkipped = true;
          detail.skippedReasons.push('tournament_unavailable');
          logger.info('tournament_skipped', { brute, reason: outcome });
          this.publish({ type: 'tournament_registered', brute, data: { outcome: 'unavailable' } });
        }
      } catch (err) {
        if (err instanceof ActionRejectedError || err instanceof ActionOutcomeUnknownError) {
          detail.tournamentFailed = true;
          detail.error ??= errorMessage(err);
          store.recordTournamentFailure(brute, attemptDate, new Date());
          store.save();
          logger.error('tournament_failed', { brute, error: errorMessage(err) });
          this.publish({ type: 'tournament_registered', brute, data: { outcome: 'failed' } });
          continue;
        }
        throw err;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Resultados históricos de torneos (lectura por DOM, backfill acotado)
  // ---------------------------------------------------------------------------

  private async runTournamentHistoryLoop(): Promise<void> {
    const { config, logger, store, signal } = this.deps;
    if (!config.tournamentsEnabled || !config.runTournaments || this.targets.length === 0) return;
    if (config.dryRun) {
      logger.info('tournament_history_skipped', { reason: 'dry_run' });
      return;
    }
    const { cell } = this.requirePages();
    const browser = this.requireBrowser();
    for (const brute of this.targets) {
      throwIfAborted(signal);
      try {
        if (typeof browser.pace === 'function') await browser.pace('tournament_history_read');
        const { text, rows } = await cell.readTournamentHistory(brute);
        if (!text.trim() && rows.length === 0) {
          logger.info('tournament_history_empty', { brute });
          continue;
        }
        // Tabla real del sitio primero; texto visible como respaldo si el DOM cambia.
        const parsed = rows.length > 0 ? parseTournamentRows(brute, rows) : parseTournamentHistoryText(brute, text);
        store.setTournamentsReadAt(brute, new Date());
        let added = 0;
        let updated = 0;
        for (const entry of parsed.entries) {
          const existing = store.current.tournaments.find(
            (item) => item.brute === entry.brute && item.date === entry.date && item.type === entry.type,
          );
          if (existing?.verified && entry.verified) {
            if (existing.outcome === entry.outcome && existing.place === entry.place && existing.wins === entry.wins) continue;
            updated += 1;
          } else {
            added += 1;
          }
          const record: TournamentResultRecord = { ...entry, source: 'dom' };
          store.upsertTournament(record);
          this.publish({
            type: 'tournament_result',
            brute,
            data: {
              date: record.date,
              tournamentType: record.type,
              outcome: record.outcome,
              place: record.place,
              wins: record.wins,
              verified: record.verified,
            },
          });
        }
        if (added > 0 || updated > 0) store.save();
        logger.info('tournament_history_read', {
          brute,
          entries: parsed.entries.length,
          added,
          updated,
          skipped: parsed.skipped,
        });
      } catch (err) {
        if (err instanceof RunAbortedError || err instanceof AuthRequiredError) throw err;
        logger.warn('tournament_history_read_failed', { brute, error: errorMessage(err) });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Subida de nivel (LEVEL_UP_STRATEGY)
  // ---------------------------------------------------------------------------

  /** Errores que se tratan como pausa de nivel de ESE bruto, no como pausa global. */
  private isLevelUpScopedError(err: unknown): boolean {
    if (err instanceof ActionRejectedError || err instanceof ActionOutcomeUnknownError || err instanceof UiTimeoutError) {
      return true;
    }
    if (err instanceof BotPauseError) return err.code === 'SELECTOR_NOT_FOUND';
    return false;
  }

  private recordLevelUpFailure(
    brute: string,
    detail: BruteRunSummary,
    strategy: LevelUpStrategy,
    currentLevel: number | null,
    err: unknown,
    stage: 'open' | 'confirm' | 'verify',
    audit: SmartAuditFields | null = null,
  ): void {
    const message = errorMessage(err);
    const status: LevelUpRunSummary['status'] = err instanceof ActionRejectedError ? 'failed' : 'paused';
    const code = err instanceof BotPauseError ? err.code.toLowerCase() : 'error';
    const reason = `${stage}_${code}: ${message}`.slice(0, 300);
    detail.fightsSkipped = true;
    pushReason(detail, 'level_up_pending');
    detail.levelUps.push({
      strategy,
      status,
      choiceId: null,
      choiceLabel: null,
      choiceType: null,
      previousLevel: currentLevel,
      newLevel: null,
      unlockedFights: null,
      reason,
      ...(audit ? { ...audit } : {}),
    });
    this.deps.logger.warn('level_up_failed', {
      brute,
      strategy,
      stage,
      reason,
      error: message,
      message: 'No se completó la subida de nivel; se pausa este bruto (paused_level_up) y se sigue con los demás.',
    });
  }

  private async requestLevelUpFromWebhook(
    brute: string,
    screen: LevelUpScreen,
  ): Promise<{ choice: LevelUpChoice | null; reason: string | null }> {
    const { config, logger, runId } = this.deps;
    const url = config.levelUpWebhook.url;
    if (!url) return { choice: null, reason: 'webhook_not_configured' };
    const headers: Record<string, string> = {};
    if (config.levelUpWebhook.token) headers.Authorization = `Bearer ${config.levelUpWebhook.token}`;
    const payload = {
      source: 'mybrute-bot',
      event: 'level_up_choice_request',
      runId,
      brute,
      currentLevel: screen.previousLevel,
      nextLevel: screen.nextLevel,
      choices: screen.choices.map((choice) => ({
        index: choice.index,
        choiceId: choice.choiceId,
        type: choice.type,
        label: choice.label,
        weapon: choice.weapon,
        skill: choice.skill,
        pet: choice.pet,
        stat1: choice.stat1,
        stat1Value: choice.stat1Value,
        stat2: choice.stat2,
        stat2Value: choice.stat2Value,
        upgrade: choice.upgrade,
        hpMalusPct: choice.hpMalusPct,
      })),
    };
    logger.info('level_up_webhook_request', { brute, optionCount: screen.choices.length, host: safeHost(url) });
    const result = await postJson(url, payload, {
      headers,
      timeoutMs: config.notifier.timeoutMs,
      maxRetries: config.notifier.maxRetries,
      baseDelayMs: config.notifier.retryBaseDelayMs,
      maxDelayMs: config.notifier.retryMaxDelayMs,
      logger,
      label: 'level_up_webhook',
    });
    if (!result.ok) {
      return { choice: null, reason: `webhook_error_${result.status ?? 'network'}` };
    }
    const choice = pickChoiceFromWebhookResponse(screen.choices, result.json);
    if (!choice) {
      logger.warn('level_up_webhook_invalid_response', {
        brute,
        status: result.status,
        message: 'El webhook de level-up no devolvió choiceId/index/choice válidos.',
      });
      return { choice: null, reason: 'webhook_invalid_response' };
    }
    logger.info('level_up_webhook_selected', { brute, index: choice.index, choiceId: choice.choiceId, label: choice.label });
    return { choice, reason: null };
  }

  /**
   * Gestiona una o varias subidas de nivel pendientes para un bruto.
   * Devuelve la celda releída sin level-up pendiente si se puede seguir con los combates,
   * o null si hay que detener los combates de este bruto (manual, dry-run, fallo, límite).
   */
  private async handleLevelUp(brute: string, initial: CellSnapshot, detail: BruteRunSummary): Promise<CellSnapshot | null> {
    const { config, logger, signal } = this.deps;
    const { cell, levelUp } = this.requirePages();
    let snapshot = initial;

    for (let round = 0; round < config.levelUpMaxChained; round += 1) {
      throwIfAborted(signal);
      // Estrategia efectiva: preferencia del bruto > de la cuenta > global (.env).
      const smartSettings = effectiveBruteSettings(this.accounts, brute, config.levelUpStrategy);
      const strategy = smartSettings.effectiveStrategy;

      if (strategy === 'manual') {
        detail.fightsSkipped = true;
        pushReason(detail, 'level_up_pending');
        detail.levelUps.push({
          strategy,
          status: 'paused',
          choiceId: null,
          choiceLabel: null,
          choiceType: null,
          previousLevel: snapshot.level,
          newLevel: null,
          unlockedFights: null,
          reason: 'manual_strategy',
        });
        logger.info('level_up_paused', {
          brute,
          strategy,
          previousLevel: snapshot.level,
          reason: 'manual_strategy',
          message: 'LEVEL_UP_STRATEGY=manual: elige la mejora manualmente. Se omiten los combates de este bruto y se sigue con los demás.',
        });
        return null;
      }

      const simulated = config.dryRun;
      const counter = simulated ? this.actionsSimulated : this.actionsExecuted;
      if (this.actionsLimitReached(counter)) {
        this.summary.actionsLimitReached = true;
        detail.fightsSkipped = true;
        pushReason(detail, 'action_limit_reached');
        logger.info('action_limit_reached', {
          brute,
          stage: 'level_up',
          actionsExecuted: this.actionsExecuted,
          actionsSimulated: this.actionsSimulated,
          maxActionsPerRun: config.maxActionsPerRun,
        });
        return null;
      }

      let screen: LevelUpScreen;
      try {
        screen = await levelUp.open(brute, snapshot.level);
      } catch (err) {
        if (!this.isLevelUpScopedError(err)) throw err;
        this.recordLevelUpFailure(brute, detail, strategy, snapshot.level, err, 'open');
        return null;
      }

      const previousLevel = snapshot.level ?? screen.previousLevel;
      const nextLevel = screen.nextLevel;
      let selection: LevelUpChoice | null = null;
      let decisionReason: string | null = null;
      let audit: SmartAuditFields | null = null;
      let recommendationOnly = false;

      if (strategy === 'smart') {
        const decision = scoreLevelUpChoices({
          brute,
          currentLevel: previousLevel,
          nextLevel,
          build: snapshot.build,
          choices: screen.choices,
          profile: smartSettings.buildProfile,
          weights: smartSettings.buildWeights,
          minConfidence: config.levelUpMinConfidence,
        });
        audit = decisionAudit(decision);
        recommendationOnly = config.levelUpRecommendOnly;

        if (recommendationOnly) {
          this.actionsSimulated += 1;
          if (this.actionsLimitReached(this.actionsSimulated)) this.summary.actionsLimitReached = true;
          detail.fightsSkipped = true;
          pushReason(detail, 'level_up_pending');
          const recommended = decision.recommended;
          detail.levelUps.push({
            strategy,
            status: 'planned',
            choiceId: recommended?.choiceId ?? null,
            choiceLabel: recommended?.label ?? null,
            choiceType: recommended?.type ?? null,
            previousLevel,
            newLevel: nextLevel,
            unlockedFights: null,
            ...audit,
            reason: decision.lowConfidence ? `recommend_only:${decision.reason}` : 'recommend_only',
            recommendationOnly: true,
          });
          logger.info('level_up_recommendation', {
            brute,
            strategy,
            recommendationOnly: true,
            engineVersion: decision.engineVersion,
            profile: decision.profile,
            confidence: decision.confidence,
            minConfidence: decision.minConfidence,
            lowConfidence: decision.lowConfidence,
            reason: decision.reason,
            recommended: recommended
              ? { index: recommended.index, choiceId: recommended.choiceId, label: recommended.label, total: recommended.total }
              : null,
            explanation: decision.explanation,
            alternatives: audit.alternatives,
            message: 'LEVEL_UP_RECOMMEND_ONLY: recomendación guardada sin pulsar Validate.',
          });
          return null;
        }

        if (decision.lowConfidence || !decision.recommended) {
          const reason = decision.reason ?? 'low_confidence';
          detail.fightsSkipped = true;
          pushReason(detail, 'level_up_pending');
          detail.levelUps.push({
            strategy,
            status: 'paused',
            choiceId: decision.recommended?.choiceId ?? null,
            choiceLabel: decision.recommended?.label ?? null,
            choiceType: decision.recommended?.type ?? null,
            previousLevel,
            newLevel: nextLevel,
            unlockedFights: null,
            ...audit,
            reason,
          });
          logger.warn('level_up_paused', {
            brute,
            strategy,
            reason,
            confidence: decision.confidence,
            minConfidence: decision.minConfidence,
            profile: decision.profile,
            engineVersion: decision.engineVersion,
            explanation: decision.explanation,
            message: 'Motor smart sin confianza suficiente o con datos incompletos: no se elige; se requiere intervención manual.',
          });
          await this.deps.notifier.warning(
            'paused_level_up',
            `Subida de nivel pendiente en ${brute}: el motor smart no elige (${reason}). Confianza ${decision.confidence} / mínimo ${decision.minConfidence}.`,
            {
              phase: 'level_up',
              brute,
              reason,
              confidence: decision.confidence,
              minConfidence: decision.minConfidence,
              profile: decision.profile,
              engineVersion: decision.engineVersion,
              recommended: decision.recommended?.label ?? null,
            },
          );
          return null;
        }
        selection = screen.choices.find((choice) => choice.index === decision.recommended?.index) ?? null;
        if (!selection) decisionReason = 'recommended_not_found';
        else {
          logger.info('level_up_smart_selected', {
            brute,
            strategy,
            engineVersion: decision.engineVersion,
            profile: decision.profile,
            confidence: decision.confidence,
            choiceId: selection.choiceId,
            choiceLabel: selection.label,
            explanation: decision.explanation,
            alternatives: audit.alternatives,
          });
        }
      } else if (strategy === 'priority') {
        const decision = choosePriorityLevelUp(screen.choices, snapshot.build);
        audit = {
          engineVersion: decision.engineVersion,
          profile: 'priority',
          confidence: decision.confidence,
          lowConfidence: decision.status !== 'ok',
          reason: decision.reason,
          alternatives: decision.alternatives,
        };
        if (decision.status === 'ok' && decision.choice) {
          selection = decision.choice;
          decisionReason = decision.reason;
          recommendationOnly = config.levelUpRecommendOnly;
          if (recommendationOnly) {
            this.actionsSimulated += 1;
            if (this.actionsLimitReached(this.actionsSimulated)) this.summary.actionsLimitReached = true;
            detail.fightsSkipped = true;
            pushReason(detail, 'level_up_pending');
            detail.levelUps.push({
              strategy,
              status: 'planned',
              choiceId: selection.choiceId,
              choiceLabel: selection.label,
              choiceType: selection.type,
              choiceCategory: decision.category,
              previousLevel,
              newLevel: nextLevel,
              unlockedFights: null,
              ...audit,
              reason: 'recommend_only',
              recommendationOnly: true,
            });
            logger.info('level_up_recommendation', {
              brute,
              strategy,
              recommendationOnly: true,
              engineVersion: decision.engineVersion,
              category: decision.category,
              reason: decision.reason,
              recommended: { index: selection.index, choiceId: selection.choiceId, label: selection.label },
              message: 'LEVEL_UP_RECOMMEND_ONLY: recomendación guardada sin pulsar Validate.',
            });
            return null;
          }
          logger.info('level_up_priority_selected', {
            brute,
            strategy,
            engineVersion: decision.engineVersion,
            category: decision.category,
            reason: decision.reason,
            choiceId: selection.choiceId,
            choiceLabel: selection.label,
            alternatives: decision.alternatives,
          });
        } else {
          decisionReason = decision.reason;
        }
      } else if (strategy === 'webhook') {
        const decision = await this.requestLevelUpFromWebhook(brute, screen);
        selection = decision.choice;
        decisionReason = decision.reason;
      } else {
        selection = chooseLevelUpChoice(screen.choices, strategy);
        if (!selection) decisionReason = 'no_valid_choice';
      }

      if (!selection) {
        const reason = decisionReason ?? 'no_valid_choice';
        detail.fightsSkipped = true;
        pushReason(detail, 'level_up_pending');
        detail.levelUps.push({
          strategy,
          status: 'paused',
          choiceId: null,
          choiceLabel: null,
          choiceType: null,
          choiceCategory: null,
          previousLevel,
          newLevel: nextLevel,
          unlockedFights: null,
          reason,
          ...(audit ? { ...audit } : {}),
        });
        logger.warn('level_up_paused', {
          brute,
          strategy,
          reason,
          engineVersion: audit?.engineVersion ?? null,
          message: 'No se pudo elegir una mejora válida; se requiere intervención manual.',
        });
        if (strategy === 'priority') {
          await this.deps.notifier.warning(
            'paused_level_up',
            `Subida de nivel pendiente en ${brute}: la estrategia de prioridad no elige (${reason}).`,
            { phase: 'level_up', brute, reason, engineVersion: audit?.engineVersion ?? null },
          );
        }
        return null;
      }

      if (config.dryRun) {
        this.actionsSimulated += 1;
        if (this.actionsLimitReached(this.actionsSimulated)) this.summary.actionsLimitReached = true;
        detail.fightsSkipped = true;
        pushReason(detail, 'level_up_planned');
        detail.levelUps.push({
          strategy,
          status: 'planned',
          choiceId: selection.choiceId,
          choiceLabel: selection.label,
          choiceType: selection.type,
          choiceCategory: strategy === 'priority' ? selection.type : null,
          previousLevel,
          newLevel: nextLevel,
          unlockedFights: null,
          reason: strategy === 'priority' ? decisionReason : null,
          ...(audit ? { ...audit } : {}),
        });
        logger.info('dry_run_would_level_up', {
          brute,
          strategy,
          choiceId: selection.choiceId,
          choiceLabel: selection.label,
          choiceType: selection.type,
          previousLevel,
          nextLevel,
          ...(audit ? { engineVersion: audit.engineVersion, profile: audit.profile, confidence: audit.confidence } : {}),
          message: 'DRY_RUN: no se envía la elección de mejora.',
        });
        return null;
      }

      this.actionsExecuted += 1;
      let confirmation: LevelUpConfirmation;
      try {
        confirmation = await levelUp.confirm(brute, selection);
      } catch (err) {
        if (!this.isLevelUpScopedError(err)) throw err;
        this.recordLevelUpFailure(brute, detail, strategy, previousLevel, err, 'confirm', audit);
        return null;
      }

      let after: CellSnapshot;
      try {
        after = await cell.open(brute);
      } catch (err) {
        if (err instanceof RunAbortedError) throw err;
        if (!this.isLevelUpScopedError(err)) throw err;
        this.recordLevelUpFailure(brute, detail, strategy, previousLevel, err, 'verify', audit);
        return null;
      }

      const newLevel = after.level ?? confirmation.level;
      const unlockedFights = after.fightsLeft;
      const levelUpSummary: LevelUpRunSummary = {
        strategy,
        status: 'completed',
        choiceId: selection.choiceId,
        choiceLabel: selection.label,
        choiceType: selection.type,
        choiceCategory: strategy === 'priority' ? selection.type : null,
        previousLevel,
        newLevel,
        unlockedFights,
        reason: null,
        ...(audit ? { ...audit } : {}),
      };
      detail.levelUps.push(levelUpSummary);
      detail.levelUpPending = after.levelUpPending;

      this.deps.store.recordLevelUp(brute, {
        date: this.gameDate(),
        strategy,
        source: strategy === 'webhook' ? 'webhook' : 'bot',
        confirmedBy: confirmation.apiConfirmed ? 'api' : 'ui',
        choiceId: selection.choiceId,
        choiceLabel: selection.label,
        choiceType: selection.type,
        choiceCategory: strategy === 'priority' ? selection.type : null,
        previousLevel,
        newLevel,
        unlockedFights,
        reason: strategy === 'priority' ? decisionReason : null,
        ...(audit ? { ...audit, recommendationOnly } : {}),
      });
      this.deps.store.save();

      // Captura automática del personaje tras la subida de nivel (solo lectura del render oficial).
      if (!this.deps.config.dryRun && this.browser) {
        try {
          const capture = await captureBrutePortrait(this.browser.page, brute);
          const now = new Date();
          if (capture.ok) {
            savePortrait(portraitsDir(this.deps.config), brute, capture.buffer);
            this.deps.store.setBrutePortrait(brute, { ok: true, file: `${brute}.png`, capturedAt: now.toISOString(), width: capture.width, height: capture.height, reason: null }, now);
          } else {
            this.deps.store.setBrutePortrait(brute, { ok: false, file: null, capturedAt: null, width: null, height: null, reason: capture.reason }, now);
          }
          this.deps.store.save();
        } catch {
          // La captura no debe invalidar una subida de nivel ya confirmada.
        }
      }

      logger.info('level_up_completed', {
        brute,
        strategy,
        choiceId: selection.choiceId,
        choiceLabel: selection.label,
        choiceType: selection.type,
        previousLevel,
        newLevel,
        unlockedFights,
        fightsUnlocked: unlockedFights !== null && unlockedFights > 0,
        stillPending: after.levelUpPending,
        confirmedBy: confirmation.apiConfirmed ? 'api' : 'ui',
        ...(audit
          ? { engineVersion: audit.engineVersion, profile: audit.profile, confidence: audit.confidence, alternatives: audit.alternatives }
          : {}),
      });

      snapshot = after;
      if (!after.levelUpPending) return snapshot;
    }

    detail.fightsSkipped = true;
    pushReason(detail, 'level_up_pending');
    detail.levelUps.push({
      strategy: config.levelUpStrategy,
      status: 'paused',
      choiceId: null,
      choiceLabel: null,
      choiceType: null,
      previousLevel: snapshot.level,
      newLevel: null,
      unlockedFights: null,
      reason: 'level_up_round_limit',
    });
    logger.warn('level_up_paused', {
      brute,
      reason: 'level_up_round_limit',
      message: 'Quedan subidas de nivel pendientes tras varias rondas; se detiene este bruto.',
    });
    return null;
  }

  // ---------------------------------------------------------------------------
  // Creación de brutos y compra de slots
  // ---------------------------------------------------------------------------

  /** Cuenta del juego asociada al perfil de navegador de esta ejecución. */
  private accountForRun(): AccountRecord | null {
    if (!this.accounts) return null;
    const { config } = this.deps;
    if (config.accountFilter) {
      const filtered = this.accounts.accounts[config.accountFilter];
      if (filtered) return filtered;
    }
    const profile = path.resolve(config.userDataDir);
    const byProfile = Object.values(this.accounts.accounts).find((account) => resolveProfileDir(account.profileDir) === profile);
    if (byProfile) return byProfile;
    return Object.values(this.accounts.accounts).find((account) => account.isDefault) ?? null;
  }

  private persistAccounts(): void {
    if (!this.accounts || this.deps.config.dryRun) return;
    try {
      writeAccounts(this.deps.config.accountsFile, this.accounts);
    } catch (err) {
      this.deps.logger.warn('accounts_persist_failed', { error: errorMessage(err) });
    }
  }

  private pauseCreation(reason: string, message: string): void {
    if (this.creationPause) return;
    this.creationPause = { reason, message };
    if (!this.summary.creationReasons.includes(reason)) this.summary.creationReasons.push(reason);
    this.deps.logger.warn('creation_paused', { reason, message });
    this.publish({
      type: 'paused',
      brute: null,
      data: { code: 'paused_creation', message: message.slice(0, 300), reason, scope: 'creation' },
    });
  }

  private async runCreation(): Promise<void> {
    const { config, logger, store } = this.deps;
    if (!config.createEnabled) {
      logger.info('creation_skipped', { reason: 'create_disabled' });
      return;
    }
    const account = this.accountForRun();
    const accountId = account?.id ?? null;
    const creationPage = this.creationPage;
    if (!creationPage) return;

    const targetBrutes = account?.createTargetBrutes ?? config.createTargetBrutes;
    const initialCount = this.discovered.length;
    const plan = decideCreationPlan({
      enabled: true,
      bruteCount: initialCount,
      targetBrutes,
      maxPerRun: config.createMaxPerRun,
      createdThisRun: 0,
    });
    logger.info('creation_evaluated', {
      accountId,
      bruteCount: initialCount,
      targetBrutes,
      shouldCreate: plan.shouldCreate,
      reason: plan.reason,
    });
    if (!plan.shouldCreate) return;

    await creationPage.openHome();
    const ui = await creationPage.readState();
    let gold = ui.gold;
    let nextSlotCost = ui.nextSlotCost;
    let count = initialCount;
    const strategy: SlotPurchaseStrategy = account && account.slotPurchase !== 'inherit' ? account.slotPurchase : config.slotPurchase;
    const confirmed = config.slotAutoConfirm || Boolean(account?.slotSpendConfirmedAt);
    const planOnly = config.dryRun || strategy === 'recommend';
    let spentThisRun = 0;

    const saveCreationState = (): void => {
      if (!account || !this.accounts) return;
      const derived = deriveCreationState({ bruteCount: count, gold, nextSlotCost, reserve: config.slotMinReserve });
      applyAccountCreationState(this.accounts, account.id, {
        bruteCount: count,
        gold: derived.gold,
        nextSlotCost: derived.nextSlotCost,
        slotsAvailable: derived.slotsAvailable,
        freeSlotAvailable: derived.freeSlotAvailable,
        canCreate: derived.canCreate,
        canBuySlot: derived.canBuySlot,
      });
      this.persistAccounts();
    };
    saveCreationState();

    const maxCreates = Math.min(config.createMaxPerRun, Math.max(0, targetBrutes - count));
    for (let created = 0; created < maxCreates; created += 1) {
      if (count >= targetBrutes) break;
      const decision = decideSlotPurchase({
        strategy,
        gold,
        nextSlotCost,
        reserve: config.slotMinReserve,
        bruteCount: count,
        maxBrutes: config.slotMaxBrutes,
        spentThisRun,
        maxSpendPerRun: config.slotMaxSpendPerRun,
        confirmed,
        dryRun: config.dryRun,
      });
      logger.info('slot_purchase_evaluated', {
        accountId,
        strategy,
        gold,
        nextSlotCost,
        bruteCount: count,
        reserve: config.slotMinReserve,
        maxSpendPerRun: config.slotMaxSpendPerRun,
        spentThisRun,
        action: decision.action,
        reason: decision.reason,
        canBuy: decision.canBuy,
      });

      let plannedReason: string | null = null;
      if (planOnly) {
        plannedReason = decision.action === 'buy' ? 'automatic_purchase' : decision.reason;
        if (config.dryRun && decision.action === 'buy') plannedReason = 'dry_run';
      } else {
        if (decision.action === 'pause') {
          const reason = decision.reason === 'purchase_disabled' ? 'no_slots' : decision.reason;
          const messages: Record<string, string> = {
            no_slots: 'No hay slot libre y la compra de slots está desactivada o se alcanzó el tope propio.',
            insufficient_funds: `Oro insuficiente: hay ${gold ?? '?'} y se necesita ${nextSlotCost ?? '?'} + reserva ${config.slotMinReserve}.`,
            max_spend_per_run: `La compra supera SLOT_MAX_SPEND_PER_RUN (${config.slotMaxSpendPerRun}).`,
            confirmation_required:
              'Compra automática pendiente de confirmación: confirma una compra desde el panel o activa SLOT_AUTO_CONFIRM=true.',
            cost_unknown: 'No se pudo leer el coste del siguiente slot en la portada; no se adivina.',
            balance_unknown: 'No se pudo leer el oro de la cuenta en la portada; no se adivina.',
          };
          this.pauseCreation(reason, messages[reason] ?? `Compra bloqueada: ${decision.reason}.`);
          break;
        }
        if (decision.action === 'none' && decision.reason === 'purchase_disabled') {
          // Sin slot gratis y sin compra permitida: se pausa con no_slots.
          this.pauseCreation('no_slots', 'No hay slot libre y la compra de slots está desactivada (SLOT_PURCHASE=off).');
          break;
        }
      }

      const namePlan = planNameAttempts({
        names: config.createNames,
        template: config.createNameTemplate,
        suffixes: config.createNameSuffixes,
        maxAttempts: config.createNameMaxAttempts,
        taken: this.discovered,
      });
      if (namePlan.rejectedListEntries.length > 0) {
        logger.warn('creation_names_rejected', { names: namePlan.rejectedListEntries });
      }
      if (namePlan.attempts.length === 0) {
        if (!planOnly) this.pauseCreation('no_name_candidates', 'El generador de nombres no produjo ningún nombre válido y libre.');
        else {
          logger.info('creation_planned', { accountId, name: null, reason: 'no_name_candidates' });
          this.summary.creationReasons.push('no_name_candidates');
        }
        break;
      }

      const date = this.gameDate();
      let done = false;
      let stopAll = false;
      // En modo real la disponibilidad la comprueba el propio cliente al pulsar
      // Validate (GET /api/brute/:nombre/available); si está ocupado no hay PUT y se
      // pasa al siguiente candidato. En recommend/DRY_RUN no se pulsa nada: se
      // planifica el primer candidato válido y libre según el estado conocido.
      for (const candidate of namePlan.attempts) {
        if (planOnly) {
          const reason = plannedReason ?? 'dry_run';
          const plannedCost = nextSlotCost !== null && nextSlotCost > 0 ? nextSlotCost : 0;
          store.recordCreation({
            date,
            accountId,
            name: candidate,
            cost: plannedCost,
            goldBefore: gold,
            goldAfter: gold,
            source: 'bot',
            status: 'planned',
            confirmedBy: null,
            recommendationOnly: true,
            reason,
          });
          this.summary.creationsPlanned += 1;
          if (plannedCost > 0) {
            const goldAfterPlan = gold !== null ? gold - plannedCost : null;
            store.recordSlotPurchase({
              date,
              accountId,
              name: candidate,
              cost: plannedCost,
              goldBefore: gold,
              goldAfter: goldAfterPlan,
              source: 'bot',
              status: 'planned',
              confirmedBy: null,
              recommendationOnly: true,
              reason,
            });
            this.summary.slotPurchasesPlanned += 1;
            spentThisRun += plannedCost;
            logger.info('slot_purchase_planned', {
              name: candidate,
              cost: plannedCost,
              goldBefore: gold,
              goldAfter: goldAfterPlan,
              reason,
            });
          }
          logger.info('creation_planned', {
            accountId,
            name: candidate,
            cost: plannedCost,
            gold,
            bruteCount: count,
            targetBrutes,
            strategy,
            reason,
            appearance: config.createAppearance,
          });
          done = true;
          stopAll = true;
          break;
        }

        let outcome: Awaited<ReturnType<CreationPage['createBrute']>>;
        try {
          outcome = await creationPage.createBrute({ name: candidate, appearance: config.createAppearance });
        } catch (err) {
          if (err instanceof AuthRequiredError) throw err;
          if (err instanceof ActionOutcomeUnknownError) {
            this.pauseCreation('create_unconfirmed', err.message);
            stopAll = true;
            break;
          }
          throw err;
        }

        if (outcome.outcome === 'created') {
          const createdName = outcome.name;
          const costPaid = outcome.goldLost !== null ? outcome.goldLost : nextSlotCost !== null && nextSlotCost > 0 ? nextSlotCost : 0;
          const goldAfter = gold !== null ? gold - costPaid : null;
          store.recordCreation({
            date,
            accountId,
            name: createdName,
            cost: costPaid,
            goldBefore: gold,
            goldAfter,
            source: 'bot',
            status: 'completed',
            confirmedBy: outcome.confirmedBy,
            recommendationOnly: false,
            reason: 'created',
          });
          this.summary.creationsCompleted += 1;
          if (costPaid > 0) {
            store.recordSlotPurchase({
              date,
              accountId,
              name: createdName,
              cost: costPaid,
              goldBefore: gold,
              goldAfter,
              source: 'bot',
              status: 'completed',
              confirmedBy: outcome.confirmedBy,
              recommendationOnly: false,
              reason: 'slot_purchased_with_creation',
            });
            this.summary.slotPurchasesCompleted += 1;
            spentThisRun += costPaid;
          }
          logger.info('creation_completed', {
            accountId,
            name: createdName,
            cost: costPaid,
            goldBefore: gold,
            goldAfter,
            confirmedBy: outcome.confirmedBy,
            newLimit: outcome.newLimit,
            bruteCount: count + 1,
            targetBrutes,
          });
          count += 1;
          if (goldAfter !== null) gold = goldAfter;
          if (!this.discovered.includes(createdName)) this.discovered.push(createdName);
          if (!config.bruteFilter) this.targets.push(createdName);
          this.summary.brutesDiscovered = this.discovered.length;
          this.summary.brutesSelected = this.targets.length;
          saveCreationState();
          // Releer la portada para conocer el saldo y el coste reales del siguiente slot.
          try {
            await creationPage.openHome();
            const next = await creationPage.readState();
            if (next.gold !== null) gold = next.gold;
            nextSlotCost = next.nextSlotCost;
          } catch (err) {
            if (err instanceof AuthRequiredError) throw err;
            logger.warn('creation_state_refresh_failed', { error: errorMessage(err) });
            nextSlotCost = null;
          }
          saveCreationState();
          done = true;
          break;
        }

        if (outcome.outcome === 'login_required') {
          throw new AuthRequiredError(outcome.message || 'La sesión no está activa al crear un bruto.');
        }
        if (outcome.outcome === 'name_taken') {
          logger.info('creation_name_taken', { name: candidate, source: 'client', message: outcome.message });
          continue;
        }
        if (outcome.outcome === 'invalid_name') {
          logger.warn('creation_name_invalid', { name: candidate, message: outcome.message });
          continue;
        }
        // insufficient_funds | no_slots | rejected
        const reason = outcome.outcome === 'rejected' ? 'create_rejected' : outcome.outcome;
        this.pauseCreation(reason, outcome.message || `El servidor rechazó la creación (${outcome.outcome}).`);
        stopAll = true;
        break;
      }

      if (!done) {
        if (!stopAll && !this.creationPause) {
          this.pauseCreation('name_taken', `Ningún nombre libre tras ${namePlan.attempts.length} intento(s).`);
        }
        break;
      }
      if (stopAll) break;
    }

    saveCreationState();
    logger.info('creation_finished', {
      accountId,
      bruteCount: count,
      targetBrutes,
      gold,
      nextSlotCost,
      creationsCompleted: this.summary.creationsCompleted,
      creationsPlanned: this.summary.creationsPlanned,
      slotPurchasesCompleted: this.summary.slotPurchasesCompleted,
      slotPurchasesPlanned: this.summary.slotPurchasesPlanned,
      pausedReason: this.creationPause?.reason ?? null,
    });
  }

  // ---------------------------------------------------------------------------
  // Cierre, resumen y errores
  // ---------------------------------------------------------------------------

  private async handleRunError(err: unknown): Promise<void> {
    const { logger, notifier } = this.deps;
    if (err instanceof RunAbortedError) {
      this.summary.status = 'aborted';
      logger.warn('run_aborted', { phase: this.phase, message: 'Ejecución cancelada por el usuario (SIGINT/SIGTERM).' });
      return;
    }
    if (err instanceof BotPauseError) {
      this.summary.status = PAUSE_STATUS[err.code];
      this.summary.errors.push(`${err.code}: ${err.message}`);
      logger.error('run_paused', { code: err.code, message: err.message, details: err.details, phase: this.phase });
      this.publish({
        type: 'paused',
        brute: null,
        data: { code: err.code, message: err.message.slice(0, 300), reason: null, scope: 'run' },
      });
      const event = PAUSE_EVENT[err.code];
      if (event) {
        this.summary.notificationEvents.push(event);
        await notifier.critical(event, err.message, { code: err.code, phase: this.phase, ...err.details });
      }
      return;
    }
    const message = errorMessage(err);
    this.summary.status = 'failed';
    this.summary.errors.push(`UNEXPECTED: ${message}`);
    logger.error('run_failed', {
      error: message,
      phase: this.phase,
      stack: err instanceof Error ? err.stack : undefined,
    });
    this.summary.notificationEvents.push('error');
    await notifier.critical('error', message, { phase: this.phase });
  }

  private finalizeSummary(): void {
    const details = [...this.details.values()];
    const sum = (pick: (detail: BruteRunSummary) => number): number => details.reduce((acc, detail) => acc + pick(detail), 0);

    this.summary.details = details;
    this.summary.brutesProcessed = details.length;
    this.summary.brutesSkipped = details.filter((detail) => deriveBruteStatus(detail) === 'skipped').length;
    this.summary.brutesFailed = details.filter((detail) => deriveBruteStatus(detail) === 'failed').length;
    this.summary.fightsAttempted = sum((detail) => detail.fightsAttempted);
    this.summary.fightsCompleted = sum((detail) => detail.fightsCompleted);
    this.summary.fightsFailed = sum((detail) => detail.fightsFailed);
    this.summary.fightsSkipped = details.filter((detail) => detail.fightsSkipped).length;
    this.summary.fightsPlanned = sum((detail) => detail.fightsPlanned);
    this.summary.wins = sum((detail) => detail.wins);
    this.summary.losses = sum((detail) => detail.losses);
    this.summary.xpGained = sum((detail) => detail.xpGained);
    this.summary.tournamentsAttempted = sum((detail) => detail.tournamentAttempted);
    this.summary.tournamentsRegistered = details.filter((detail) => detail.tournamentRegistered).length;
    this.summary.tournamentsFailed = details.filter((detail) => detail.tournamentFailed).length;
    this.summary.tournamentsSkipped = details.filter((detail) => detail.tournamentSkipped).length;
    this.summary.tournamentsPlanned = details.filter((detail) => detail.tournamentPlanned).length;
    const levelUps = details.flatMap((detail) => detail.levelUps);
    this.summary.levelUpsCompleted = levelUps.filter((entry) => entry.status === 'completed').length;
    this.summary.levelUpsPlanned = levelUps.filter((entry) => entry.status === 'planned').length;
    this.summary.levelUpsPaused = levelUps.filter((entry) => entry.status === 'paused').length;
    this.summary.levelUpsFailed = levelUps.filter((entry) => entry.status === 'failed').length;
    const creationRecords = this.deps.store.current.creations;
    const purchaseRecords = this.deps.store.current.slotPurchases;
    // En DRY_RUN el store no persiste, pero los contadores planificados salen del run.
    this.summary.creationsCompleted = Math.max(
      this.summary.creationsCompleted,
      creationRecords.filter((r) => r.status === 'completed').length,
    );
    this.summary.creationsFailed = creationRecords.filter((r) => r.status === 'failed').length;
    this.summary.slotPurchasesCompleted = Math.max(
      this.summary.slotPurchasesCompleted,
      purchaseRecords.filter((r) => r.status === 'completed').length,
    );
    this.summary.actionsExecuted = this.actionsExecuted;
    this.summary.actionsSimulated = this.actionsSimulated;
    this.summary.finishedAt = new Date().toISOString();
  }

  /**
   * Ajusta el estado final: un level-up manual o fallido deja el run en paused_level_up
   * (sin marcar errores por bruto ni romper el resto del ciclo); si no, completed/run_completed.
   */
  private applyCloseStatus(): string[] {
    const blocked: string[] = [];
    for (const detail of this.details.values()) {
      for (const entry of detail.levelUps) {
        if (entry.status === 'paused' || entry.status === 'failed') {
          const reason = entry.reason ?? (entry.status === 'paused' ? 'level_up_pending' : 'level_up_failed');
          blocked.push(`${detail.brute}: ${reason}`);
          this.summary.errors.push(`LEVEL_UP_REQUIRED: ${detail.brute}: ${reason}`);
        }
      }
    }
    if (blocked.length > 0 && (this.summary.status === 'completed' || this.summary.status === 'completed_with_errors')) {
      this.summary.status = 'paused_level_up';
      this.summary.notificationEvents.push('paused_level_up');
    } else if (this.summary.status === 'completed' || this.summary.status === 'completed_with_errors') {
      if (this.creationPause) {
        this.summary.status = 'paused_creation';
        this.summary.errors.push(`CREATION_PAUSED: ${this.creationPause.reason}: ${this.creationPause.message}`);
        if (!this.summary.creationReasons.includes(this.creationPause.reason)) this.summary.creationReasons.push(this.creationPause.reason);
        this.summary.notificationEvents.push('paused_creation');
      } else {
        this.summary.notificationEvents.push('run_completed');
      }
    }
    return blocked;
  }

  private async finishRun(): Promise<void> {
    const { config, logger, store, notifier } = this.deps;
    this.finalizeSummary();
    this.transition('summary');
    const levelUpBlocked = this.applyCloseStatus();
    logger.info('run_summary', { ...this.summary });
    const startedMs = Date.parse(this.summary.startedAt);
    const finishedMs = Date.parse(this.summary.finishedAt ?? '');
    this.publish({
      type: 'run_completed',
      brute: null,
      data: {
        status: this.summary.status,
        fightsCompleted: this.summary.fightsCompleted,
        wins: this.summary.wins,
        losses: this.summary.losses,
        xpGained: this.summary.xpGained,
        levelUpsCompleted: this.summary.levelUpsCompleted,
        tournamentsRegistered: this.summary.tournamentsRegistered,
        durationMs: Number.isFinite(startedMs) && Number.isFinite(finishedMs) ? Math.max(0, finishedMs - startedMs) : null,
      },
    });
    // No se persiste si no se llegó a cargar el estado (ventana horaria fuera o lock ocupado).
    if (!config.dryRun && this.stateLoaded) {
      try {
        store.addRun(this.summary);
        store.save();
      } catch (err) {
        logger.error('summary_persist_failed', { error: errorMessage(err) });
      }
    }
    // Notificaciones de cierre (en DRY_RUN el notificador las suprime).
    if (this.summary.status === 'paused_level_up' && levelUpBlocked.length > 0) {
      await notifier.critical('paused_level_up', `Subida de nivel pendiente: ${levelUpBlocked.join('; ')}`, {
        strategy: config.levelUpStrategy,
        blocked: levelUpBlocked,
      });
    } else if (this.summary.status === 'paused_creation' && this.creationPause) {
      await notifier.critical(
        'paused_creation',
        `Creación de brutos pausada (${this.creationPause.reason}): ${this.creationPause.message}`,
        {
          reason: this.creationPause.reason,
          message: this.creationPause.message,
          creationReasons: this.summary.creationReasons,
        },
      );
    } else if (this.summary.status === 'completed' || this.summary.status === 'completed_with_errors') {
      const level: 'info' | 'warning' = this.summary.status === 'completed' ? 'info' : 'warning';
      const message = `Ejecución completada (${this.summary.status}): brutos=${this.summary.brutesProcessed}, combates=${this.summary.fightsCompleted}/${this.summary.fightsAttempted}, victorias=${this.summary.wins}, derrotas=${this.summary.losses}, xp=${this.summary.xpGained}, torneos=${this.summary.tournamentsRegistered}, subidas=${this.summary.levelUpsCompleted}`;
      await notifier.notify(level, 'run_completed', message, {
        status: this.summary.status,
        brutesProcessed: this.summary.brutesProcessed,
        fightsCompleted: this.summary.fightsCompleted,
        wins: this.summary.wins,
        losses: this.summary.losses,
        xpGained: this.summary.xpGained,
        tournamentsRegistered: this.summary.tournamentsRegistered,
        levelUpsCompleted: this.summary.levelUpsCompleted,
        creationsCompleted: this.summary.creationsCompleted,
        errors: this.summary.errors.slice(0, 5),
      });
    }
    this.transition('cleanup');
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
    if (this.releaseLock) {
      this.releaseLock.release();
      this.releaseLock = null;
      logger.info('lock_released');
    }
  }
}
