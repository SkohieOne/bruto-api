// Persistencia JSON con escritura atómica, deduplicación diaria por fecha de
// juego y lock de instancia única. En DRY_RUN el store es de solo lectura.

import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CellProfile, FateEntry, SiteFight } from './cell-dom.js';
import { BotPauseError, errorMessage } from './errors.js';
import { itemCacheFileFor, recordItemTexts } from './item-descriptions.js';
import type { Logger } from './logger.js';
import type { RunSummary } from './types.js';

const MAX_DAYS_PER_BRUTE = 90;
const MAX_FIGHTS_PER_BRUTE = 100;
const MAX_RUN_HISTORY = 30;

const bruteLastKnownSchema = z.object({
  level: z.number().int().nullable().default(null),
  xp: z.number().int().nullable().default(null),
  fightsLeft: z.number().int().nullable().default(null),
  wins: z.number().int().nullable().default(null),
  losses: z.number().int().nullable().default(null),
  updatedAt: z.string().default(''),
});

const bruteDaySchema = z.object({
  date: z.string(),
  fightsAttempted: z.number().int().nonnegative().default(0),
  fightsCompleted: z.number().int().nonnegative().default(0),
  fightsFailed: z.number().int().nonnegative().default(0),
  wins: z.number().int().nonnegative().default(0),
  losses: z.number().int().nonnegative().default(0),
  xpGained: z.number().int().nonnegative().default(0),
  tournamentAttempted: z.number().int().nonnegative().default(0),
  tournamentFailed: z.number().int().nonnegative().default(0),
  tournamentRegistered: z.boolean().default(false),
  tournamentRegisteredAt: z.string().nullable().default(null),
  levelUpPending: z.boolean().default(false),
  updatedAt: z.string().default(''),
});

const levelUpAlternativeSchema = z.object({
  index: z.number().int(),
  choiceId: z.string().nullable().default(null),
  label: z.string().nullable().default(null),
  type: z.string().default('unknown'),
  total: z.number(),
  known: z.boolean().default(true),
  breakdown: z
    .object({
      effect: z.number().default(0),
      synergy: z.number().default(0),
      diminishing: z.number().default(0),
      phase: z.number().default(0),
      risk: z.number().default(0),
    })
    .default({ effect: 0, synergy: 0, diminishing: 0, phase: 0, risk: 0 }),
  notes: z.array(z.string()).default([]),
});

const levelUpRecordSchema = z.object({
  at: z.string(),
  date: z.string(),
  strategy: z.string(),
  source: z.enum(['bot', 'webhook', 'web']),
  confirmedBy: z.enum(['api', 'ui']).nullable().default(null),
  choiceId: z.string().nullable().default(null),
  choiceLabel: z.string().nullable().default(null),
  choiceType: z.string().nullable().default(null),
  choiceCategory: z.string().nullable().default(null),
  previousLevel: z.number().int().nullable().default(null),
  newLevel: z.number().int().nullable().default(null),
  unlockedFights: z.number().int().nullable().default(null),
  // Auditoría del motor smart (opcional; ausente en registros antiguos).
  engineVersion: z.string().nullable().default(null),
  profile: z.string().nullable().default(null),
  confidence: z.number().nullable().default(null),
  lowConfidence: z.boolean().default(false),
  recommendationOnly: z.boolean().default(false),
  reason: z.string().nullable().default(null),
  alternatives: z.array(levelUpAlternativeSchema).default([]),
});

const creationRecordSchema = z.object({
  at: z.string(),
  date: z.string(),
  accountId: z.string().nullable().default(null),
  name: z.string(),
  cost: z.number().int().nullable().default(null),
  goldBefore: z.number().int().nullable().default(null),
  goldAfter: z.number().int().nullable().default(null),
  source: z.enum(['bot', 'web']),
  status: z.enum(['completed', 'planned', 'failed']),
  confirmedBy: z.enum(['api', 'ui']).nullable().default(null),
  recommendationOnly: z.boolean().default(false),
  reason: z.string().nullable().default(null),
});

const slotPurchaseRecordSchema = z.object({
  at: z.string(),
  date: z.string(),
  accountId: z.string().nullable().default(null),
  name: z.string().nullable().default(null),
  cost: z.number().int().nullable().default(null),
  goldBefore: z.number().int().nullable().default(null),
  goldAfter: z.number().int().nullable().default(null),
  source: z.enum(['bot', 'web']),
  status: z.enum(['completed', 'planned', 'failed']),
  confirmedBy: z.enum(['api', 'ui']).nullable().default(null),
  recommendationOnly: z.boolean().default(false),
  reason: z.string().nullable().default(null),
});

const fightRecordSchema = z.object({
  at: z.string(),
  date: z.string(),
  fightId: z.string().nullable().default(null),
  opponent: z.string().nullable().default(null),
  outcome: z.enum(['win', 'loss', 'unknown']),
  xpWon: z.number().int().nullable().default(null),
});

const profileItemSchema = z.object({
  kind: z.enum(['weapon', 'skill', 'pet', 'stat']),
  name: z.string(),
  label: z.string(),
  description: z.string().nullable().default(null),
  effect: z.string().nullable().default(null),
  icon: z.string().nullable().default(null),
});

const fateEntrySchema = z.object({
  level: z.number().int(),
  kind: z.enum(['weapon', 'skill', 'pet', 'stat']),
  name: z.string(),
  label: z.string(),
});

const siteFightSchema = z.object({
  fightId: z.string().nullable().default(null),
  text: z.string().default(''),
  outcome: z.enum(['win', 'loss', 'levelup', 'unknown']).default('unknown'),
  xp: z.number().int().nullable().default(null),
});

const bruteBuildSchema = z.object({
  level: z.number().int().nullable().default(null),
  hp: z.number().nullable().default(null),
  strength: z.number().nullable().default(null),
  agility: z.number().nullable().default(null),
  speed: z.number().nullable().default(null),
  weapons: z.array(z.string()).default([]),
  skills: z.array(z.string()).default([]),
  pets: z.array(z.string()).default([]),
  /** Clase/destino visible en la celda (p. ej. "Padawan"). */
  destiny: z.string().nullable().default(null),
  xpCurrent: z.number().int().nullable().default(null),
  xpNeeded: z.number().int().nullable().default(null),
  rankingPosition: z.number().int().nullable().default(null),
  /** Objetos con etiqueta, descripción e icono capturados del DOM. */
  items: z.array(profileItemSchema).default([]),
  /** Hitos de nivel leídos de /:bruto/destiny. */
  fate: z.array(fateEntrySchema).default([]),
  source: z.enum(['cell_dom', 'cell_data', 'unknown']).default('unknown'),
  updatedAt: z.string().default(''),
});

const rankChangeSchema = z.object({
  at: z.string(),
  date: z.string().default(''),
  type: z.enum(['rank_up', 'ascend', 'level_reset_unknown']),
  verified: z.boolean().default(false),
  previousLevel: z.number().int().nullable().default(null),
  newLevel: z.number().int().nullable().default(null),
  previousRank: z.number().int().nullable().default(null),
  newRank: z.number().int().nullable().default(null),
  previousAscensions: z.number().int().nullable().default(null),
  newAscensions: z.number().int().nullable().default(null),
  reason: z.string().nullable().default(null),
});

const brutePortraitSchema = z.object({
  ok: z.boolean().default(false),
  file: z.string().nullable().default(null),
  capturedAt: z.string().nullable().default(null),
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
  reason: z.string().nullable().default(null),
});

const bruteStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  lastKnown: bruteLastKnownSchema,
  /** Ranking oficial 11..0 (null = unknown). */
  rank: z.number().int().min(0).max(11).nullable().default(null),
  /** Ascensiones verificadas en el DOM (null = unknown). */
  ascensions: z.number().int().nonnegative().nullable().default(null),
  rankHistory: z.array(rankChangeSchema).default([]),
  /** Último aviso de inscripción leído en la celda: true = puede inscribirse, false = sin aviso, null = sin leer. */
  tournamentPrompt: z.boolean().nullable().default(null),
  /** Última lectura del historial /:bruto/tournaments (null = nunca leído). */
  tournamentsReadAt: z.string().nullable().default(null),
  build: bruteBuildSchema.nullable().default(null),
  portrait: brutePortraitSchema.nullable().default(null),
  /** Últimos combates vistos en la celda real (/:bruto/cell). */
  siteFights: z.array(siteFightSchema).default([]),
  days: z.record(z.string(), bruteDaySchema).default({}),
  totals: z
    .object({
      fightsCompleted: z.number().int().nonnegative().default(0),
      wins: z.number().int().nonnegative().default(0),
      losses: z.number().int().nonnegative().default(0),
      tournamentRegistrations: z.number().int().nonnegative().default(0),
      levelUpsCompleted: z.number().int().nonnegative().default(0),
    })
    .default({ fightsCompleted: 0, wins: 0, losses: 0, tournamentRegistrations: 0, levelUpsCompleted: 0 }),
  levelUps: z.array(levelUpRecordSchema).default([]),
  fights: z.array(fightRecordSchema).default([]),
  lastRunId: z.string().nullable().default(null),
});

const tournamentResultSchema = z.object({
  brute: z.string(),
  date: z.string(),
  type: z.enum(['daily', 'global', 'unlimited_global', 'battle_royale', 'unknown']).default('daily'),
  status: z.enum(['registered', 'completed', 'unknown']).default('unknown'),
  outcome: z.enum(['winner', 'eliminated', 'unknown']).default('unknown'),
  roundReached: z.number().int().nullable().default(null),
  wins: z.number().int().nullable().default(null),
  losses: z.number().int().nullable().default(null),
  place: z.number().int().nullable().default(null),
  rewardGold: z.number().int().nullable().default(null),
  rewardXp: z.number().int().nullable().default(null),
  rounds: z.number().int().nullable().default(null),
  verified: z.boolean().default(false),
  source: z.enum(['dom', 'state', 'backfill']).default('dom'),
  registeredAt: z.string().nullable().default(null),
  readAt: z.string().default(''),
  /** Ruta relativa del torneo en el sitio (p. ej. /bruto/tournament/2026-12-21). */
  url: z.string().nullable().default(null),
});

const runSummarySchema = z.custom<RunSummary>((value) => typeof value === 'object' && value !== null, {
  message: 'RunSummary inválido',
});

const botStateSchema = z.object({
  schemaVersion: z.literal(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  brutes: z.record(z.string(), bruteStateSchema).default({}),
  runs: z.array(runSummarySchema).max(100).default([]),
  creations: z.array(creationRecordSchema).default([]),
  slotPurchases: z.array(slotPurchaseRecordSchema).default([]),
  tournaments: z.array(tournamentResultSchema).max(2000).default([]),
});

export type BruteDayState = z.infer<typeof bruteDaySchema>;
export type LevelUpRecord = z.infer<typeof levelUpRecordSchema>;
export type CreationRecord = z.infer<typeof creationRecordSchema>;
export type SlotPurchaseRecord = z.infer<typeof slotPurchaseRecordSchema>;
export type TournamentResultState = z.infer<typeof tournamentResultSchema>;
export type RankChangeRecord = z.infer<typeof rankChangeSchema>;
export type BruteBuildState = z.infer<typeof bruteBuildSchema>;
export type BruteSiteFight = z.infer<typeof siteFightSchema>;
export type BrutePortraitState = z.infer<typeof brutePortraitSchema>;
export type BruteState = z.infer<typeof bruteStateSchema>;
export type BotState = z.infer<typeof botStateSchema>;

function freshState(): BotState {
  const now = new Date().toISOString();
  return { schemaVersion: 1, createdAt: now, updatedAt: now, brutes: {}, runs: [], creations: [], slotPurchases: [], tournaments: [] };
}

export interface BruteSnapshotUpdate {
  level: number | null;
  fightsLeft: number | null;
  /** XP no está visible como texto en la celda actual (solo tooltip); suele ser null. */
  xp?: number | null;
}

export interface FightStateResult {
  outcome: 'win' | 'loss' | 'unknown';
  xpWon: number | null;
  fightsLeft: number | null;
}

export interface FightStateMeta {
  fightId?: string | null;
  opponent?: string | null;
}

export class StateStore {
  private state: BotState = freshState();

  constructor(
    private readonly filePath: string,
    private readonly logger: Logger,
    private readonly readOnly: boolean,
  ) {}

  get current(): BotState {
    return this.state;
  }

  load(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    if (!existsSync(this.filePath)) {
      this.state = freshState();
      this.logger.info('state_fresh', { file: this.filePath, readOnly: this.readOnly });
      if (!this.readOnly) this.save();
      return;
    }
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf8');
    } catch (err) {
      throw new BotPauseError('STORAGE', `No se pudo leer el estado (${this.filePath}): ${errorMessage(err)}`);
    }
    try {
      const json: unknown = JSON.parse(raw);
      const parsed = botStateSchema.safeParse(json);
      if (!parsed.success) {
        const detail = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
        throw new Error(detail);
      }
      this.state = parsed.data;
      this.logger.info('state_loaded', {
        file: this.filePath,
        brutes: Object.keys(this.state.brutes).length,
        runs: this.state.runs.length,
        readOnly: this.readOnly,
      });
    } catch (err) {
      if (this.readOnly) {
        this.logger.warn('state_invalid_read_only', { file: this.filePath, error: errorMessage(err) });
        this.state = freshState();
        return;
      }
      const backup = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        renameSync(this.filePath, backup);
      } catch {
        // Si no se puede respaldar, se continúa con estado nuevo.
      }
      this.logger.warn('state_corrupt_backup_created', { backup, error: errorMessage(err) });
      this.state = freshState();
      this.save();
    }
  }

  save(): void {
    if (this.readOnly) return;
    this.state.updatedAt = new Date().toISOString();
    const dir = path.dirname(this.filePath);
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      try {
        renameSync(tmp, this.filePath);
      } catch {
        rmSync(this.filePath, { force: true });
        renameSync(tmp, this.filePath);
      }
      try {
        chmodSync(this.filePath, 0o600);
      } catch {
        // Windows no aplica permisos POSIX.
      }
    } catch (err) {
      throw new BotPauseError('STORAGE', `No se pudo guardar el estado (${this.filePath}): ${errorMessage(err)}`);
    }
  }

  touchBrute(brute: string, runId: string, now: Date = new Date()): BruteState {
    const bruteState = this.ensureBrute(brute, now);
    bruteState.lastSeenAt = now.toISOString();
    bruteState.lastRunId = runId;
    this.pruneDays(bruteState);
    return bruteState;
  }

  peekDay(brute: string, date: string): BruteDayState | undefined {
    return this.state.brutes[brute]?.days[date];
  }

  getDay(brute: string, date: string, now: Date = new Date()): BruteDayState {
    return this.ensureDay(this.ensureBrute(brute, now), date, now);
  }

  updateBruteSnapshot(brute: string, snapshot: BruteSnapshotUpdate, now: Date = new Date()): void {
    const bruteState = this.ensureBrute(brute, now);
    const known = bruteState.lastKnown;
    if (snapshot.level !== null) known.level = snapshot.level;
    if (snapshot.xp !== undefined && snapshot.xp !== null) known.xp = snapshot.xp;
    if (snapshot.fightsLeft !== null) known.fightsLeft = snapshot.fightsLeft;
    known.updatedAt = now.toISOString();
  }

  recordFightAttempt(brute: string, date: string, now: Date = new Date()): void {
    const day = this.getDay(brute, date, now);
    day.fightsAttempted += 1;
    day.updatedAt = now.toISOString();
  }

  recordFightFailure(brute: string, date: string, now: Date = new Date()): void {
    const day = this.getDay(brute, date, now);
    day.fightsFailed += 1;
    day.updatedAt = now.toISOString();
  }

  recordFightResult(brute: string, date: string, result: FightStateResult, meta: FightStateMeta = {}, now: Date = new Date()): void {
    const bruteState = this.ensureBrute(brute, now);
    const day = this.ensureDay(bruteState, date, now);
    const iso = now.toISOString();
    bruteState.fights.push({
      at: iso,
      date,
      fightId: meta.fightId ?? null,
      opponent: meta.opponent ?? null,
      outcome: result.outcome,
      xpWon: result.xpWon,
    });
    if (bruteState.fights.length > MAX_FIGHTS_PER_BRUTE) bruteState.fights = bruteState.fights.slice(-MAX_FIGHTS_PER_BRUTE);
    day.fightsCompleted += 1;
    bruteState.totals.fightsCompleted += 1;
    if (result.outcome === 'win') {
      day.wins += 1;
      bruteState.totals.wins += 1;
    } else if (result.outcome === 'loss') {
      day.losses += 1;
      bruteState.totals.losses += 1;
    }
    const xp = Math.max(0, Math.trunc(result.xpWon ?? 0));
    day.xpGained += xp;
    day.updatedAt = iso;
    if (result.fightsLeft !== null) bruteState.lastKnown.fightsLeft = result.fightsLeft;
    bruteState.lastKnown.updatedAt = iso;
  }

  setLevelUpPending(brute: string, date: string, pending: boolean, now: Date = new Date()): void {
    const day = this.getDay(brute, date, now);
    day.levelUpPending = pending;
    day.updatedAt = now.toISOString();
  }

  /** Registra una subida de nivel completada (el nivel nuevo y los combates desbloqueados). */
  recordLevelUp(
    brute: string,
    record: {
      date: string;
      strategy: string;
      source: 'bot' | 'webhook' | 'web';
      confirmedBy?: 'api' | 'ui' | null;
      choiceId: string | null;
      choiceLabel: string | null;
      choiceType: string | null;
      previousLevel: number | null;
      newLevel: number | null;
      unlockedFights: number | null;
      choiceCategory?: string | null;
      engineVersion?: string | null;
      profile?: string | null;
      confidence?: number | null;
      lowConfidence?: boolean;
      recommendationOnly?: boolean;
      reason?: string | null;
      alternatives?: LevelUpRecord['alternatives'];
    },
    now: Date = new Date(),
  ): void {
    const bruteState = this.ensureBrute(brute, now);
    const day = this.ensureDay(bruteState, record.date, now);
    bruteState.levelUps.push({
      at: now.toISOString(),
      date: record.date,
      strategy: record.strategy,
      source: record.source,
      confirmedBy: record.confirmedBy ?? null,
      choiceId: record.choiceId,
      choiceLabel: record.choiceLabel,
      choiceType: record.choiceType,
      previousLevel: record.previousLevel,
      newLevel: record.newLevel,
      unlockedFights: record.unlockedFights,
      choiceCategory: record.choiceCategory ?? null,
      engineVersion: record.engineVersion ?? null,
      profile: record.profile ?? null,
      confidence: record.confidence ?? null,
      lowConfidence: record.lowConfidence ?? false,
      recommendationOnly: record.recommendationOnly ?? false,
      reason: record.reason ?? null,
      alternatives: record.alternatives ?? [],
    });
    if (bruteState.levelUps.length > 30) bruteState.levelUps = bruteState.levelUps.slice(-30);
    bruteState.totals.levelUpsCompleted += 1;
    if (record.newLevel !== null) bruteState.lastKnown.level = record.newLevel;
    day.levelUpPending = false;
    const iso = now.toISOString();
    day.updatedAt = iso;
    bruteState.lastKnown.updatedAt = iso;
    this.logger.info('state_level_up', {
      brute,
      date: record.date,
      strategy: record.strategy,
      source: record.source,
      previousLevel: record.previousLevel,
      newLevel: record.newLevel,
      choiceLabel: record.choiceLabel,
      unlockedFights: record.unlockedFights,
    });
  }

  /** Registra una creación de bruto (completada, planificada en recommend/DRY_RUN o fallida). */
  recordCreation(record: Omit<CreationRecord, 'at'>, now: Date = new Date()): void {
    this.state.creations.push({ ...record, at: now.toISOString() });
    if (this.state.creations.length > 100) this.state.creations = this.state.creations.slice(-100);
    this.logger.info('state_creation', {
      accountId: record.accountId,
      name: record.name,
      cost: record.cost,
      status: record.status,
      source: record.source,
      confirmedBy: record.confirmedBy,
      reason: record.reason,
    });
  }

  /** Registra la compra de un slot (en la práctica ocurre dentro de la creación del bruto). */
  recordSlotPurchase(record: Omit<SlotPurchaseRecord, 'at'>, now: Date = new Date()): void {
    this.state.slotPurchases.push({ ...record, at: now.toISOString() });
    if (this.state.slotPurchases.length > 100) this.state.slotPurchases = this.state.slotPurchases.slice(-100);
    this.logger.info('state_slot_purchase', {
      accountId: record.accountId,
      name: record.name,
      cost: record.cost,
      status: record.status,
      source: record.source,
      confirmedBy: record.confirmedBy,
      reason: record.reason,
    });
  }

  /** Guarda el build leído de la celda (stats, armas, habilidades y mascotas). */
  updateBruteBuild(
    brute: string,
    build: {
      level: number | null;
      hp: number | null;
      strength: number | null;
      agility: number | null;
      speed: number | null;
      weapons: string[];
      skills: string[];
      pets: string[];
    },
    source: 'cell_dom' | 'cell_data' | 'unknown' = 'cell_data',
    now: Date = new Date(),
  ): void {
    const bruteState = this.ensureBrute(brute, now);
    const previous = bruteState.build;
    bruteState.build = {
      level: build.level,
      hp: build.hp,
      strength: build.strength,
      agility: build.agility,
      speed: build.speed,
      weapons: [...build.weapons],
      skills: [...build.skills],
      pets: [...build.pets],
      destiny: previous?.destiny ?? null,
      xpCurrent: previous?.xpCurrent ?? null,
      xpNeeded: previous?.xpNeeded ?? null,
      rankingPosition: previous?.rankingPosition ?? null,
      items: previous?.items ?? [],
      fate: previous?.fate ?? [],
      source,
      updatedAt: now.toISOString(),
    };
  }

  /** Guarda el perfil completo leído del DOM real (celda + /destiny). */
  updateBruteProfile(
    brute: string,
    profile: CellProfile,
    source: 'cell_dom' | 'cell_data' | 'unknown' = 'cell_dom',
    now: Date = new Date(),
  ): void {
    const bruteState = this.ensureBrute(brute, now);
    const items = profile.items.slice(0, 40).map((item) => ({ ...item, effect: item.effect ?? null }));
    if (!this.readOnly) {
      // Los textos leídos del sitio (tooltips) se cachean solo en data/ privado.
      recordItemTexts(itemCacheFileFor(this.filePath), items, { lang: profile.lang ?? null, now });
    }
    const fate: FateEntry[] = profile.fate.slice(0, 60);
    bruteState.build = {
      level: profile.level,
      hp: profile.hp,
      strength: profile.strength,
      agility: profile.agility,
      speed: profile.speed,
      weapons: [...profile.weapons].slice(0, 40),
      skills: [...profile.skills].slice(0, 40),
      pets: [...profile.pets].slice(0, 20),
      destiny: profile.destiny,
      xpCurrent: profile.xpCurrent,
      xpNeeded: profile.xpNeeded,
      rankingPosition: profile.rankingPosition,
      items,
      fate,
      source,
      updatedAt: now.toISOString(),
    };
    const fights: SiteFight[] = profile.fights.slice(0, 12);
    if (fights.length > 0) bruteState.siteFights = fights.map((fight) => ({ ...fight }));
  }

  /** Guarda si la celda mostró el aviso de inscripción al próximo torneo. */
  setTournamentPrompt(brute: string, canRegister: boolean, now: Date = new Date()): void {
    const bruteState = this.ensureBrute(brute, now);
    bruteState.tournamentPrompt = canRegister;
    bruteState.lastKnown.updatedAt = now.toISOString();
  }

  /** Marca que el historial de torneos se leyó del sitio en este momento. */
  setTournamentsReadAt(brute: string, now: Date = new Date()): void {
    const bruteState = this.ensureBrute(brute, now);
    bruteState.tournamentsReadAt = now.toISOString();
  }

  /** Fija el ranking oficial (11..0) cuando el DOM lo muestra; null = unknown. */
  setBruteRank(brute: string, ranking: number | null, ascensions: number | null = null, now: Date = new Date()): void {
    const bruteState = this.ensureBrute(brute, now);
    bruteState.rank = typeof ranking === 'number' && Number.isInteger(ranking) && ranking >= 0 && ranking <= 11 ? ranking : null;
    if (typeof ascensions === 'number' && Number.isInteger(ascensions) && ascensions >= 0) bruteState.ascensions = ascensions;
    bruteState.lastKnown.updatedAt = now.toISOString();
  }

  /** Registra un ascenso de rango, una ascensión o un reinicio de nivel no verificado. */
  recordRankChange(
    brute: string,
    change: {
      date: string;
      type: 'rank_up' | 'ascend' | 'level_reset_unknown';
      verified: boolean;
      previousLevel: number | null;
      newLevel: number | null;
      previousRank: number | null;
      newRank: number | null;
      previousAscensions: number | null;
      newAscensions: number | null;
      reason?: string | null;
    },
    now: Date = new Date(),
  ): void {
    const bruteState = this.ensureBrute(brute, now);
    bruteState.rankHistory.push({ at: now.toISOString(), ...change, reason: change.reason ?? null });
    if (bruteState.rankHistory.length > 50) bruteState.rankHistory = bruteState.rankHistory.slice(-50);
    if (change.verified && change.newRank !== null) bruteState.rank = change.newRank;
    if (change.type === 'ascend' && change.newAscensions !== null) bruteState.ascensions = change.newAscensions;
    bruteState.lastKnown.updatedAt = now.toISOString();
    this.logger.info('state_rank_change', {
      brute,
      type: change.type,
      verified: change.verified,
      previousLevel: change.previousLevel,
      newLevel: change.newLevel,
      previousRank: change.previousRank,
      newRank: change.newRank,
    });
  }

  /**
   * Inserta o actualiza un resultado de torneo. Clave idempotente: bruto+fecha+tipo.
   * Un registro verificado nunca se degrada a unknown.
   */
  upsertTournament(record: TournamentResultState): void {
    const index = this.state.tournaments.findIndex(
      (item) => item.brute === record.brute && item.date === record.date && item.type === record.type,
    );
    if (index === -1) {
      this.state.tournaments.push(record);
      if (this.state.tournaments.length > 2000) this.state.tournaments = this.state.tournaments.slice(-2000);
    } else {
      const previous = this.state.tournaments[index]!;
      if (previous.verified && !record.verified) return;
      this.state.tournaments[index] = {
        ...previous,
        ...record,
        registeredAt: record.registeredAt ?? previous.registeredAt,
      };
    }
    this.logger.info('state_tournament_record', {
      brute: record.brute,
      date: record.date,
      type: record.type,
      outcome: record.outcome,
      verified: record.verified,
      source: record.source,
    });
  }

  setBrutePortrait(brute: string, portrait: BrutePortraitState, now: Date = new Date()): void {
    const bruteState = this.ensureBrute(brute, now);
    bruteState.portrait = portrait;
  }

  recordTournamentAttempt(brute: string, date: string, now: Date = new Date()): void {
    const day = this.getDay(brute, date, now);
    day.tournamentAttempted += 1;
    day.updatedAt = now.toISOString();
  }

  recordTournamentFailure(brute: string, date: string, now: Date = new Date()): void {
    const day = this.getDay(brute, date, now);
    day.tournamentFailed += 1;
    day.updatedAt = now.toISOString();
  }

  recordTournamentRegistered(brute: string, date: string, source: 'bot' | 'ui', now: Date = new Date()): void {
    const bruteState = this.ensureBrute(brute, now);
    const day = this.ensureDay(bruteState, date, now);
    if (!day.tournamentRegistered) {
      day.tournamentRegistered = true;
      day.tournamentRegisteredAt = now.toISOString();
      bruteState.totals.tournamentRegistrations += 1;
      this.logger.info('state_tournament_registered', { brute, date, source });
    }
    day.updatedAt = now.toISOString();
  }

  addRun(summary: RunSummary): void {
    this.state.runs.push(summary);
    if (this.state.runs.length > MAX_RUN_HISTORY) {
      this.state.runs = this.state.runs.slice(-MAX_RUN_HISTORY);
    }
  }

  private ensureBrute(brute: string, now: Date): BruteState {
    const iso = now.toISOString();
    let bruteState = this.state.brutes[brute];
    if (!bruteState) {
      bruteState = {
        id: brute,
        name: brute,
        firstSeenAt: iso,
        lastSeenAt: iso,
        lastKnown: { level: null, xp: null, fightsLeft: null, wins: null, losses: null, updatedAt: iso },
        days: {},
        totals: { fightsCompleted: 0, wins: 0, losses: 0, tournamentRegistrations: 0, levelUpsCompleted: 0 },
        rank: null,
        ascensions: null,
        rankHistory: [],
        tournamentPrompt: null,
        tournamentsReadAt: null,
        build: null,
        portrait: null,
        siteFights: [],
        levelUps: [],
        fights: [],
        lastRunId: null,
      };
      this.state.brutes[brute] = bruteState;
    }
    return bruteState;
  }

  private ensureDay(bruteState: BruteState, date: string, now: Date): BruteDayState {
    let day = bruteState.days[date];
    if (!day) {
      day = {
        date,
        fightsAttempted: 0,
        fightsCompleted: 0,
        fightsFailed: 0,
        wins: 0,
        losses: 0,
        xpGained: 0,
        tournamentAttempted: 0,
        tournamentFailed: 0,
        tournamentRegistered: false,
        tournamentRegisteredAt: null,
        levelUpPending: false,
        updatedAt: now.toISOString(),
      };
      bruteState.days[date] = day;
    }
    return day;
  }

  private pruneDays(bruteState: BruteState): void {
    const dates = Object.keys(bruteState.days).sort();
    while (dates.length > MAX_DAYS_PER_BRUTE) {
      const oldest = dates.shift();
      if (oldest) delete bruteState.days[oldest];
    }
  }
}

export interface RunLock {
  release(): void;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Lock por archivo con PID. Limpia locks huérfanos de procesos que ya no existen. */
export function acquireRunLock(lockFile: string, logger: Logger): RunLock {
  mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockFile, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      let released = false;
      return {
        release: (): void => {
          if (released) return;
          released = true;
          try {
            rmSync(lockFile, { force: true });
          } catch (err) {
            logger.warn('lock_release_failed', { error: errorMessage(err) });
          }
        },
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        throw new BotPauseError('STORAGE', `No se pudo crear el lock ${lockFile}: ${errorMessage(err)}`);
      }
      let pid: number | null = null;
      let startedAt = '';
      try {
        const parsed: unknown = JSON.parse(readFileSync(lockFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          const record = parsed as Record<string, unknown>;
          if (typeof record.pid === 'number') pid = record.pid;
          if (typeof record.startedAt === 'string') startedAt = record.startedAt;
        }
      } catch {
        // Lock corrupto o creación a medias: se considera huérfano.
      }
      if (pid !== null && isProcessAlive(pid)) {
        throw new BotPauseError('LOCKED', `Ya hay otra ejecución activa (pid ${pid}${startedAt ? `, desde ${startedAt}` : ''}).`);
      }
      logger.warn('stale_lock_removed', { lockFile, pid });
      rmSync(lockFile, { force: true });
    }
  }
  throw new BotPauseError('LOCKED', 'No se pudo adquirir el lock de ejecución.');
}
