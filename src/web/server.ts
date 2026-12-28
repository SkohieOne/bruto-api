// Servidor del panel web de La Bruta (sin dependencias nuevas).
// Seguridad: sesiones en servidor con cookie HttpOnly + SameSite=Strict (+ Secure en HTTPS),
// token CSRF por sesión, rate limiting, bloqueo temporal por intentos fallidos, auditoría,
// cabeceras de seguridad completas y validación estricta de los cuerpos JSON.
// Nunca devuelve URLs de webhook, tokens, cookies ni credenciales al navegador.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  AccountsError,
  STRATEGY_OR_INHERIT_VALUES,
  accountIdForBrute,
  accountsErrorMessage,
  createAccount,
  effectiveBruteSettings,
  loadAccounts,
  loginCommandFor,
  removeAccount,
  resolveProfileDir,
  setAccountOptions,
  setBruteSettings,
  updateAccountSession,
  writeAccounts,
  type AccountOptionsPatch,
  type AccountRecord,
  type AccountsFile,
  type BruteSettingsPatch,
} from '../accounts.js';
import { loadConfig, type AppConfig, type LevelUpStrategy } from '../config.js';
import { creationRulesInfo, validateBruteName } from '../data/creation-rules.js';
import {
  describeChoiceForDisplay,
  itemCacheFileFor,
  readItemTextCache,
  resolveItemDescription,
} from '../item-descriptions.js';
import { EventHub, EventTail, LiveTracker, type HubEvent, type LiveEvent } from '../events.js';
import { FightStore } from '../fight-store.js';
import { buildReplay } from '../fights.js';
import { ReplayQueue } from '../replay-queue.js';
import { ReplayStore } from '../replay-store.js';
import { smartEngineInfo } from '../levelup-smart.js';
import { clientStrategiesModule, LEVEL_UP_STRATEGIES, LEVEL_UP_STRATEGY_META, STRATEGY_OR_INHERIT } from '../levelup-strategies.js';
import { AUTOMATION_FLOW, AUTOMATION_STEPS, clientAutomationModule, envValueForStep } from '../automation-steps.js';
import { backoffMs, isDataStale, tournamentDataIsStale } from '../freshness.js';
import { rankLadder, rankProgress } from '../ranks.js';
import {
  buildBruteJourney,
  buildRankProgress,
  buildTournamentSummary,
  decorateTournamentHistory,
  levelAcrossRanks,
  rankLadderView,
  tournamentToday,
} from '../brute-journey.js';
import { summarizeByBrute, tournamentSeries, type TournamentResultRecord } from '../tournaments.js';
import type { BruteBuildState, BrutePortraitState, RankChangeRecord } from '../storage.js';
import { detectWebhookKind, Notifier } from '../notifier.js';
import { CredentialsError, CredentialStore, loadMasterKey, redactSecretText } from '../credentials.js';
import { deriveSessionState, LoginAttemptLimiter, planNextKeepalive } from '../login-detect.js';
import type { Logger } from '../logger.js';
import { AuditLog } from './audit.js';
import { AuthManager, type Session } from './auth.js';
import { JobQueue, type JobRecord } from './jobs.js';
import {
  applyScheduler,
  defaultUnitDir,
  getUserTimerStatus,
  normalizeSchedule,
  readScheduleFile,
  writeScheduleFile,
  type ApplySchedulerResult,
  type ScheduleSpec,
} from './scheduler.js';
import { InternalScheduler } from './internal-scheduler.js';
import {
  FixedWindowLimiter,
  applySecurityHeaders,
  clientIp,
  isSecureRequest,
  rateLimitHeaders,
  safeEqualText,
  sameOriginRequest,
} from './security.js';
import { collectSystemHealth, listBackups, readVersion, renderMetrics } from './system.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB_DIR = path.join(ROOT, 'web');
const ENV_FILE = process.env.LABRUTA_ENV_FILE?.trim() ? path.resolve(ROOT, process.env.LABRUTA_ENV_FILE.trim()) : path.join(ROOT, '.env');
// Las estrategias vienen de la única fuente de verdad (src/levelup-strategies.ts).
const STRATEGIES: readonly LevelUpStrategy[] = LEVEL_UP_STRATEGIES;
const NOTIFY_EVENT_NAMES = [
  'paused_auth',
  'paused_challenge',
  'paused_level_up',
  'paused_creation',
  'paused_rate_limit',
  'paused_http',
  'paused_selector',
  'run_completed',
  'error',
] as const;
const BRUTE_NAME = /^[A-Za-z0-9_-]{1,60}$/;
const ACCOUNT_ID = /^[a-z0-9][a-z0-9_-]{1,31}$/;

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/styles-rank-tourney.css': { file: 'styles-rank-tourney.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/auth-store.js': { file: 'auth-store.js', type: 'text/javascript; charset=utf-8' },
  '/ui-registry.js': { file: 'ui-registry.js', type: 'text/javascript; charset=utf-8' },
  '/theme-init.js': { file: 'theme-init.js', type: 'text/javascript; charset=utf-8' },
};

const config: AppConfig = loadConfig({});
let adminToken = config.web.adminToken ?? '';
if (!adminToken) {
  process.stderr.write('[labruta-web] Falta WEB_ADMIN_TOKEN en .env. Genera uno con: openssl rand -hex 24\n');
  process.exit(2);
}

const STARTED_AT_MS = Date.now();
const VERSION = readVersion(ROOT);
const DATA_DIR = path.dirname(config.stateFile);
const resolveLocal = (value: string | undefined, fallback: string): string =>
  value && value.trim() ? path.resolve(ROOT, value.trim()) : fallback;
const JOBS_FILE = resolveLocal(process.env.JOBS_FILE, path.join(DATA_DIR, 'jobs.json'));
const AUDIT_FILE = resolveLocal(process.env.AUDIT_FILE, path.join(DATA_DIR, 'audit.jsonl'));
const SCHEDULE_FILE = resolveLocal(process.env.SCHEDULER_FILE, path.join(DATA_DIR, 'schedule.json'));
/** 'internal' ejecuta el scheduler dentro del propio proceso (contenedor); 'systemd' usa timers de usuario. */
const SCHEDULER_MODE = (process.env.SCHEDULER_MODE ?? 'systemd').trim().toLowerCase() === 'internal' ? 'internal' : 'systemd';
const UI_PREFS_FILE = resolveLocal(process.env.UI_PREFS_FILE, path.join(DATA_DIR, 'ui-prefs.json'));
const BACKUPS_DIR = resolveLocal(process.env.BACKUP_DIR, path.join(ROOT, 'backups'));
const BACKUP_KEEP = (() => {
  const raw = Number.parseInt(process.env.BACKUP_KEEP ?? '', 10);
  return Number.isFinite(raw) && raw >= 1 && raw <= 365 ? raw : 14;
})();

// --- Actividad en vivo (data/events.jsonl), repeticiones (data/fights) y SSE ---
const EVENTS_FILE = config.eventsFile;
const fightStore = new FightStore({
  dir: config.fightReplay.dir,
  retentionDays: config.fightReplay.retentionDays,
  maxMb: config.fightReplay.maxMb,
  logger: { warn: (message, data) => console.warn(`[labruta-web] ${message}`, data ?? '') },
});
// Grabación del render real de la pelea: vídeo en data/fights/<id>/ y cola con un solo worker.
const replayStore = new ReplayStore({
  dir: config.fightReplay.dir,
  retentionDays: config.fightReplay.retentionDays,
  maxMb: config.fightReplay.maxMb,
  logger: { warn: (message, data) => console.warn(`[labruta-web] ${message}`, data ?? '') },
});
const REPLAY_QUEUE_FILE = resolveLocal(process.env.REPLAY_QUEUE_FILE, path.join(DATA_DIR, 'replays.json'));
const replayQueue = new ReplayQueue({
  store: replayStore,
  enabled: config.replayVideo.enabled,
  maxRetries: config.replayVideo.maxRetries,
  retryDelayMs: config.replayVideo.retryDelayMs,
  stateFile: REPLAY_QUEUE_FILE,
  runner: async (job) => {
    // Lockfile compartido con el bot: si el bot está ejecutándose, se espera a que termine.
    for (let i = 0; i < 120 && readLock().active; i += 1) await new Promise((resolve) => setTimeout(resolve, 500));
    const payload = JSON.stringify({
      fightId: job.id,
      brute: job.brute,
      opponent: job.opponent,
      outcome: job.outcome,
      date: job.date,
      source: config.baseUrl.includes('eternaltwin') ? 'site' : 'mock',
    });
    const result = await runWorker('replay-worker.js', [payload], config.replayVideo.timeoutMs + config.replayVideo.maxDurationMs + 30_000);
    if (result.ok && result.data?.recording) {
      try {
        replayStore.prune();
      } catch {
        // la retención se reintenta en la siguiente limpieza periódica
      }
      return { ok: true };
    }
    return { ok: false, error: typeof result.data?.error === 'string' ? result.data.error : 'La grabación falló.' };
  },
  logger: {
    info: (message, data) => console.log(`[labruta-web] ${message}`, data ?? ''),
    warn: (message, data) => console.warn(`[labruta-web] ${message}`, data ?? ''),
  },
});
const eventHub = new EventHub(config.eventBufferSize);
const liveTracker = new LiveTracker();
const eventTail = new EventTail(EVENTS_FILE);
const LIVE_TAIL_BYTES = 512 * 1024;
const LIVE_WRITE_LIMIT = 256 * 1024;
const fightListQuerySchema = z.object({
  brute: z.string().trim().max(60).optional(),
  result: z.enum(['win', 'loss', 'unknown', 'all']).optional(),
  from: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha YYYY-MM-DD')
    .optional(),
  to: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha YYYY-MM-DD')
    .optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
});

const auth = new AuthManager({ token: adminToken, cookieSecure: false });
const audit = new AuditLog(AUDIT_FILE);
const apiLimiter = new FixedWindowLimiter({ windowMs: 60_000, max: 900 });
const heavyLimiter = new FixedWindowLimiter({ windowMs: 60_000, max: 40 });
const credentialStore = new CredentialStore(config.credentials.file);
const loginAttempts = new LoginAttemptLimiter(10 * 60_000, 3);
const accountLoginState: { running: string | null; last: Record<string, unknown> | null } = { running: null, last: null };
const quietLogger = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as unknown as Logger;

// ---------------------------------------------------------------------------
// Tipos y lectura de datos del bot
// ---------------------------------------------------------------------------

interface DayState {
  date?: string;
  fightsAttempted?: number;
  fightsCompleted?: number;
  fightsFailed?: number;
  wins?: number;
  losses?: number;
  xpGained?: number;
  tournamentAttempted?: number;
  tournamentFailed?: number;
  tournamentRegistered?: boolean;
  tournamentRegisteredAt?: string | null;
  levelUpPending?: boolean;
  updatedAt?: string;
}

interface LevelUpRecord {
  at: string;
  date: string;
  strategy: string;
  source: string;
  confirmedBy?: string | null;
  choiceLabel: string | null;
  choiceType: string | null;
  previousLevel: number | null;
  newLevel: number | null;
  unlockedFights: number | null;
}

interface FightRecord {
  at: string;
  date: string;
  fightId?: string | null;
  opponent?: string | null;
  outcome: 'win' | 'loss' | 'unknown';
  xpWon?: number | null;
}

interface BruteState {
  name?: string;
  lastSeenAt?: string;
  lastKnown?: { level?: number | null; fightsLeft?: number | null; updatedAt?: string };
  days?: Record<string, DayState>;
  totals?: {
    fightsCompleted?: number;
    wins?: number;
    losses?: number;
    tournamentRegistrations?: number;
    levelUpsCompleted?: number;
  };
  levelUps?: LevelUpRecord[];
  fights?: FightRecord[];
  rank?: number | null;
  ascensions?: number | null;
  rankHistory?: RankChangeRecord[];
  tournamentPrompt?: boolean | null;
  tournamentsReadAt?: string | null;
  build?: BruteBuildState | null;
  portrait?: BrutePortraitState | null;
  siteFights?: Array<{ fightId?: string | null; text?: string; outcome?: 'win' | 'loss' | 'levelup' | 'unknown'; xp?: number | null }>;
}

interface RunDetail {
  brute?: string;
  levelUpPending?: boolean;
  error?: string | null;
}

interface RunSummary {
  runId?: string;
  startedAt?: string;
  finishedAt?: string | null;
  status?: string;
  gameDate?: string;
  mode?: { dryRun?: boolean; headless?: boolean };
  fightsAttempted?: number;
  fightsCompleted?: number;
  wins?: number;
  losses?: number;
  xpGained?: number;
  levelUpsCompleted?: number;
  levelUpsPaused?: number;
  tournamentsRegistered?: number;
  errors?: string[];
  details?: RunDetail[];
}

interface BotStateFile {
  brutes?: Record<string, BruteState>;
  runs?: RunSummary[];
  tournaments?: TournamentResultRecord[];
  updatedAt?: string;
}

interface LogEntry {
  ts?: string;
  level?: string;
  runId?: string;
  msg: string;
  data?: Record<string, unknown>;
}

function readStateFile(): { state: BotStateFile; error: string | null } {
  if (!existsSync(config.stateFile)) return { state: {}, error: null };
  try {
    const parsed: unknown = JSON.parse(readFileSync(config.stateFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { state: {}, error: 'formato inesperado' };
    return { state: parsed as BotStateFile, error: null };
  } catch (err) {
    return { state: {}, error: err instanceof Error ? err.message : String(err) };
  }
}

function readEnvFile(): Record<string, string> {
  const map: Record<string, string> = {};
  if (!existsSync(ENV_FILE)) return map;
  try {
    for (const raw of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      map[key] = value;
    }
  } catch {
    // Archivo de entorno ilegible: se usan variables de proceso.
  }
  return map;
}

function updateEnvFile(updates: Record<string, string>): void {
  for (const [key, value] of Object.entries(updates)) {
    // Cada actualización es una línea KEY=value: nunca permitir saltos de línea ni claves raras.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /[\r\n\u0000]/.test(value)) {
      throw new Error(`Valor inválido para ${key} en .env`);
    }
  }
  const original = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';
  const lines = original.length > 0 ? original.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const pending = { ...updates };
  const out = lines.map((line) => {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const key = match?.[1];
    if (key && Object.prototype.hasOwnProperty.call(pending, key)) {
      const value = pending[key] ?? '';
      delete pending[key];
      return `${key}=${value}`;
    }
    return line;
  });
  for (const [key, value] of Object.entries(pending)) out.push(`${key}=${value}`);
  const dir = path.dirname(ENV_FILE);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${ENV_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, `${out.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    renameSync(tmp, ENV_FILE);
  } catch {
    writeFileSync(ENV_FILE, `${out.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}

/** Preferencias de UI por usuario del panel (no sensibles): solo el modo Normal/Avanzado. */
function readUiPrefs(): { mode: 'normal' | 'advanced'; updatedAt: string | null } {
  if (!existsSync(UI_PREFS_FILE)) return { mode: 'normal', updatedAt: null };
  try {
    const parsed: unknown = JSON.parse(readFileSync(UI_PREFS_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object' && (parsed as { mode?: unknown }).mode === 'advanced') {
      return {
        mode: 'advanced',
        updatedAt: typeof (parsed as { updatedAt?: unknown }).updatedAt === 'string' ? (parsed as { updatedAt: string }).updatedAt : null,
      };
    }
  } catch {
    // Archivo corrupto o ilegible: se usa el modo por defecto.
  }
  return { mode: 'normal', updatedAt: null };
}

function writeUiPrefs(mode: 'normal' | 'advanced'): void {
  const payload = { mode, updatedAt: new Date().toISOString() };
  mkdirSync(path.dirname(UI_PREFS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${UI_PREFS_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    renameSync(tmp, UI_PREFS_FILE);
  } catch {
    writeFileSync(UI_PREFS_FILE, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}

/** Variables para procesos hijos: el entorno del proceso y encima lo guardado en .env (los cambios del panel mandan). */
function envForChild(): NodeJS.ProcessEnv {
  return { ...process.env, ...readEnvFile() };
}

interface Settings {
  dryRun: boolean;
  levelUpStrategy: LevelUpStrategy;
  levelUpRecommendOnly: boolean;
  levelUpMinConfidence: number;
  levelUpMaxChained: number;
  // Pasos de la ejecución automática (fuente única: src/automation-steps.ts)
  runFights: boolean;
  runLevelUp: boolean;
  autoSync: boolean;
  autoTournamentRegister: boolean;
  runTournaments: boolean;
  syncTtlSeconds: number;
  tournamentSyncTtlSeconds: number;
  syncMinIntervalSeconds: number;
  tournamentPreferredTime: string | null;
  tournamentJitterMaxSeconds: number;
  // Creación de brutos y compra de slots
  createEnabled: boolean;
  createTargetBrutes: number;
  createAppearance: 'random' | 'fixed';
  createNameTemplate: string;
  createNames: string[];
  createNameMaxAttempts: number;
  createMaxPerRun: number;
  slotPurchase: 'off' | 'auto' | 'recommend';
  slotMinReserve: number;
  slotMaxBrutes: number;
  slotMaxSpendPerRun: number;
  slotAutoConfirm: boolean;
  scheduleJitterMaxSeconds: number;
  siteUrl: string;
  notifyEvents: string[] | null;
  availableNotifyEvents: readonly string[];
  webhooks: {
    webhookConfigured: boolean;
    webhookKind: string | null;
    telegramConfigured: boolean;
    levelUpWebhookConfigured: boolean;
  };
}

function effectiveSettings(env: Record<string, string> = readEnvFile()): Settings {
  const strategyRaw = env.LEVEL_UP_STRATEGY ?? 'manual';
  const strategy = (STRATEGIES as readonly string[]).includes(strategyRaw) ? (strategyRaw as LevelUpStrategy) : 'manual';
  const dryRun = ['1', 'true', 'yes', 'on', 'si', 'sí'].includes((env.DRY_RUN ?? 'false').toLowerCase());
  const jitterRaw = env.SCHEDULE_JITTER_MAX_SECONDS ?? '';
  const jitter = /^\d+$/.test(jitterRaw) ? Math.min(7200, Number(jitterRaw)) : 300;
  const recommendOnly = ['1', 'true', 'yes', 'on', 'si', 'sí'].includes((env.LEVEL_UP_RECOMMEND_ONLY ?? 'false').toLowerCase());
  const minConfRaw = Number(env.LEVEL_UP_MIN_CONFIDENCE);
  const minConfidence = Number.isFinite(minConfRaw) && minConfRaw >= 0 && minConfRaw <= 1000 ? minConfRaw : 5;
  const maxChainedRaw = Number(env.LEVEL_UP_MAX_CHAINED);
  const maxChained = Number.isInteger(maxChainedRaw) && maxChainedRaw >= 1 && maxChainedRaw <= 10 ? maxChainedRaw : 3;
  const truthy = (value: string | undefined, fallback = false): boolean =>
    value === undefined || value === '' ? fallback : ['1', 'true', 'yes', 'on', 'si', 'sí'].includes(value.toLowerCase());
  const intInRange = (value: string | undefined, fallback: number, min: number, max: number): number => {
    const num = Number(value);
    return Number.isInteger(num) && num >= min && num <= max ? num : fallback;
  };
  const slotPurchaseRaw = env.SLOT_PURCHASE ?? 'off';
  const slotPurchase = (['off', 'auto', 'recommend'] as const).includes(slotPurchaseRaw as 'off' | 'auto' | 'recommend')
    ? (slotPurchaseRaw as 'off' | 'auto' | 'recommend')
    : 'off';
  const createNames = (env.CREATE_NAMES ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const webhookUrl = env.WEBHOOK_URL ?? '';
  const notifyEvents = (env.NOTIFY_EVENTS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return {
    dryRun,
    levelUpStrategy: strategy,
    levelUpRecommendOnly: recommendOnly,
    levelUpMinConfidence: minConfidence,
    levelUpMaxChained: maxChained,
    autoTournamentRegister: (env.AUTO_TOURNAMENT_REGISTER ?? 'on').toLowerCase() !== 'off',
    runTournaments: truthy(env.RUN_TOURNAMENTS, true) && (env.AUTO_TOURNAMENT_REGISTER ?? 'on').toLowerCase() !== 'off',
    runFights: truthy(env.RUN_FIGHTS, true),
    runLevelUp: truthy(env.RUN_LEVEL_UP, true),
    autoSync: truthy(env.AUTO_SYNC, true),
    syncTtlSeconds: intInRange(env.SYNC_TTL_SECONDS, 600, 30, 86400),
    tournamentSyncTtlSeconds: intInRange(env.TOURNAMENT_SYNC_TTL_SECONDS, 21600, 300, 604800),
    syncMinIntervalSeconds: intInRange(env.SYNC_MIN_INTERVAL_SECONDS, 15, 0, 3600),
    tournamentPreferredTime: /^([01]\d|2[0-3]):[0-5]\d$/.test((env.TOURNAMENT_PREFERRED_TIME ?? '').trim())
      ? (env.TOURNAMENT_PREFERRED_TIME ?? '').trim()
      : null,
    tournamentJitterMaxSeconds: intInRange(env.TOURNAMENT_JITTER_MAX_SECONDS, 300, 0, 7200),
    createEnabled: truthy(env.CREATE_ENABLED, false),
    createTargetBrutes: intInRange(env.CREATE_TARGET_BRUTES, 0, 0, 50),
    createAppearance: env.CREATE_APPEARANCE === 'fixed' ? 'fixed' : 'random',
    createNameTemplate: (env.CREATE_NAME_TEMPLATE ?? '').trim() || 'Brute-{n}',
    createNames,
    createNameMaxAttempts: intInRange(env.CREATE_NAME_MAX_ATTEMPTS, 5, 1, 20),
    createMaxPerRun: intInRange(env.CREATE_MAX_PER_RUN, 1, 1, 10),
    slotPurchase,
    slotMinReserve: intInRange(env.SLOT_MIN_RESERVE, 0, 0, 1000000),
    slotMaxBrutes: intInRange(env.SLOT_MAX_BRUTES, 0, 0, 100),
    slotMaxSpendPerRun: intInRange(env.SLOT_MAX_SPEND_PER_RUN, 1000, 0, 1000000),
    slotAutoConfirm: truthy(env.SLOT_AUTO_CONFIRM, false),
    scheduleJitterMaxSeconds: jitter,
    siteUrl: env.BASE_URL || 'https://mybrute.eternaltwin.org',
    notifyEvents: notifyEvents.length > 0 ? notifyEvents : null,
    availableNotifyEvents: NOTIFY_EVENT_NAMES,
    webhooks: {
      webhookConfigured: webhookUrl.length > 0,
      webhookKind: webhookUrl.length > 0 ? detectWebhookKind(webhookUrl) : null,
      telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
      levelUpWebhookConfigured: Boolean(env.LEVEL_UP_WEBHOOK_URL),
    },
  };
}

// ---------------------------------------------------------------------------
// Estado, lock y cuentas
// ---------------------------------------------------------------------------

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface LockInfo {
  exists: boolean;
  active: boolean;
  stale: boolean;
  pid: number | null;
  startedAt: string | null;
}

function readLock(): LockInfo {
  if (!existsSync(config.lockFile)) return { exists: false, active: false, stale: false, pid: null, startedAt: null };
  let pid: number | null = null;
  let startedAt: string | null = null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(config.lockFile, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      if (typeof record.pid === 'number') pid = record.pid;
      if (typeof record.startedAt === 'string') startedAt = record.startedAt;
    }
  } catch {
    // Lock corrupto o vacío: se trata como huérfano.
  }
  const active = pid !== null && pid !== process.pid && isAlive(pid);
  return { exists: true, active, stale: !active, pid, startedAt };
}

function accountsCtx(): { cwd: string; defaultProfileDir: string } {
  return { cwd: ROOT, defaultProfileDir: config.userDataDir };
}

function currentAccounts(): AccountsFile {
  return loadAccounts(config.accountsFile, accountsCtx());
}

function ensureAccountsFile(): void {
  if (!existsSync(config.accountsFile)) writeAccounts(config.accountsFile, currentAccounts());
}

function accountInfo(account: AccountRecord) {
  return {
    id: account.id,
    label: account.label,
    profileDir: account.profileDir,
    isDefault: account.isDefault,
    createdAt: account.createdAt,
    lastSyncAt: account.lastSyncAt,
    session: account.session,
    levelUpStrategy: account.levelUpStrategy,
    excluded: account.excluded,
    schedule: account.schedule,
    limits: account.limits,
    tournamentPreferredTime: account.tournamentPreferredTime ?? null,
    tournamentJitterMaxSeconds: account.tournamentJitterMaxSeconds ?? null,
    createTargetBrutes: account.createTargetBrutes,
    slotPurchase: account.slotPurchase,
    slotSpendConfirmedAt: account.slotSpendConfirmedAt,
    creation: account.creation,
    username: account.username ?? null,
    loginCommand: loginCommandFor(account),
    credentialsStored: credentialStore.has(account.id),
    sessionView: {
      state: deriveSessionState({
        state: account.session.state,
        checkedAt: account.session.checkedAt,
        expiresAt: account.session.expiresAt ?? null,
      }),
      lastLoginAt: account.session.lastLoginAt ?? null,
      nextCheckAt: account.session.nextKeepaliveAt ?? null,
      expiresAt: account.session.expiresAt ?? null,
    },
  };
}

function sortedAccounts(data: AccountsFile): AccountRecord[] {
  return Object.values(data.accounts).sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.label.localeCompare(b.label));
}

interface Alert {
  level: 'danger' | 'warning' | 'info';
  title: string;
  message: string;
}

const HOUR_MS = 60 * 60 * 1000;

function buildAccountAlerts(data: AccountsFile, nowMs: number): Alert[] {
  const alerts: Alert[] = [];
  for (const account of sortedAccounts(data)) {
    const label = account.label;
    if (account.excluded) continue;
    const state = account.session.state;
    const checked = account.session.checkedAt ? Date.parse(account.session.checkedAt) : NaN;
    const staleHours = Number.isFinite(checked) ? Math.floor((nowMs - checked) / HOUR_MS) : null;
    if (state === 'expired') {
      alerts.push({
        level: 'danger',
        title: `Sesión caducada en la cuenta «${label}»`,
        message: 'Abre «Cuentas» → «Renovar sesión» para iniciar sesión desde el panel (o usa el comando SSH) y pulsa Sincronizar.',
      });
    } else if (state === 'challenge') {
      alerts.push({
        level: 'warning',
        title: `Captcha o 2FA pendiente en la cuenta «${label}»`,
        message: 'Abre «Cuentas» → «Renovar sesión» y completa la verificación en la vista remota; después pulsa Sincronizar.',
      });
    } else if (state === 'pending_login') {
      alerts.push({
        level: 'warning',
        title: `Cuenta «${label}» sin sesión iniciada`,
        message: 'Abre «Cuentas» → «Renovar sesión» para iniciar sesión desde el panel y pulsa Sincronizar.',
      });
    } else if (state === 'error') {
      alerts.push({
        level: 'warning',
        title: `Última sincronización con error en «${label}»`,
        message: account.session.message || 'Revisa los registros y vuelve a sincronizar.',
      });
    } else if (state === 'active' && staleHours !== null && staleHours >= 24) {
      alerts.push({
        level: 'info',
        title: `Sesión de «${label}» sin comprobar desde hace ${staleHours} h`,
        message: 'La sesión puede haber caducado. Pulsa Sincronizar para comprobarla o «Renovar sesión» si falla.',
      });
    }
  }
  return alerts;
}

function buildAlerts(args: {
  stateError: string | null;
  lastRun: RunSummary | null;
  status: string;
  lock: LockInfo;
  pendingBrutes: string[];
  settings: Settings;
  jobActive: boolean;
}): Alert[] {
  const { stateError, lastRun, status, lock, pendingBrutes, settings, jobActive } = args;
  const alerts: Alert[] = [];
  if (stateError) {
    alerts.push({ level: 'danger', title: 'state.json ilegible', message: `No se pudo leer el estado del bot (${stateError}).` });
  }
  if (status === 'paused_auth') {
    alerts.push({
      level: 'danger',
      title: 'Sesión caducada',
      message:
        'La última ejecución se pausó por sesión no válida. Renueva la sesión desde «Cuentas» → «Renovar sesión» y vuelve a lanzar el bot.',
    });
  }
  if (status === 'paused_challenge') {
    alerts.push({
      level: 'warning',
      title: 'Captcha o 2FA pendiente',
      message: 'Completa la verificación desde «Cuentas» → «Renovar sesión». El bot no resuelve captchas ni 2FA.',
    });
  }
  if (status === 'error') {
    alerts.push({
      level: 'danger',
      title: 'Última ejecución con error',
      message: `Estado de la última ejecución: ${lastRun?.status ?? 'failed'}. Revisa «Ejecuciones» y los registros recientes.`,
    });
  }
  if (pendingBrutes.length > 0) {
    alerts.push({
      level: 'warning',
      title: 'LEVEL UP! pendiente',
      message:
        settings.levelUpStrategy === 'manual'
          ? `Subida de nivel pendiente en ${pendingBrutes.join(', ')}. Elige la mejora en «Brutos» o cambia la estrategia.`
          : `Subida de nivel pendiente en ${pendingBrutes.join(', ')}. Se resolverá en la próxima ejecución.`,
    });
  }
  if (lock.stale) {
    alerts.push({
      level: 'warning',
      title: 'Lock huérfano',
      message: `Existe un lockfile de un proceso que ya no está activo (pid ${lock.pid ?? '?'}). Se limpiará al lanzar el bot.`,
    });
  }
  if (jobActive) {
    alerts.push({ level: 'info', title: 'Ejecución en curso', message: 'Hay un trabajo en ejecución. El estado se actualiza en vivo.' });
  }
  return alerts;
}

function compactRun(run: RunSummary) {
  return {
    runId: run.runId ?? null,
    startedAt: run.startedAt ?? null,
    finishedAt: run.finishedAt ?? null,
    status: run.status ?? null,
    gameDate: run.gameDate ?? null,
    dryRun: Boolean(run.mode?.dryRun),
    fightsAttempted: run.fightsAttempted ?? 0,
    fightsCompleted: run.fightsCompleted ?? 0,
    wins: run.wins ?? 0,
    losses: run.losses ?? 0,
    xpGained: run.xpGained ?? 0,
    levelUpsCompleted: run.levelUpsCompleted ?? 0,
    levelUpsPaused: run.levelUpsPaused ?? 0,
    tournamentsRegistered: run.tournamentsRegistered ?? 0,
    errors: (run.errors ?? []).slice(0, 3),
  };
}

interface BruteView {
  name: string;
  level: number | null;
  fightsLeft: number | null;
  levelUpPending: boolean;
  tournamentRegisteredToday: boolean;
  latestDayDate: string | null;
  totalFights: number;
  wins: number;
  losses: number;
  xpGained: number;
  levelUpsCompleted: number;
  tournamentRegistrations: number;
  lastSeenAt: string | null;
  lastKnownUpdatedAt: string | null;
  /** Ranking oficial 11..0 (null = unknown). */
  rank: number | null;
  ascensions: number | null;
  /** Último aviso de inscripción leído en la celda (true = puede inscribirse; null = sin leer). */
  tournamentPrompt: boolean | null;
  /** Última lectura del historial de torneos (null = nunca leído). */
  tournamentsReadAt: string | null;
  portrait: BruteState['portrait'];
  build: BruteState['build'];
  siteFights: NonNullable<BruteState['siteFights']>;
  rankHistory: NonNullable<BruteState['rankHistory']>;
  levelUps: LevelUpRecord[];
}

function bruteView(name: string, brute: BruteState): BruteView {
  const days = brute.days ?? {};
  const dayDates = Object.keys(days).sort();
  const latestKey = dayDates[dayDates.length - 1];
  const latestDay = latestKey !== undefined ? days[latestKey] : undefined;
  const levelUps = Array.isArray(brute.levelUps) ? brute.levelUps : [];
  return {
    name: brute.name ?? name,
    level: brute.lastKnown?.level ?? null,
    fightsLeft: brute.lastKnown?.fightsLeft ?? null,
    levelUpPending: Boolean(latestDay?.levelUpPending),
    tournamentRegisteredToday: Boolean(latestDay?.tournamentRegistered),
    latestDayDate: latestDay?.date ?? null,
    totalFights: brute.totals?.fightsCompleted ?? 0,
    wins: brute.totals?.wins ?? 0,
    losses: brute.totals?.losses ?? 0,
    xpGained: dayDates.reduce((acc, date) => acc + (days[date]?.xpGained ?? 0), 0),
    levelUpsCompleted: brute.totals?.levelUpsCompleted ?? levelUps.length,
    tournamentRegistrations: brute.totals?.tournamentRegistrations ?? 0,
    lastSeenAt: brute.lastSeenAt ?? null,
    lastKnownUpdatedAt: brute.lastKnown?.updatedAt ?? null,
    rank: brute.rank ?? null,
    ascensions: brute.ascensions ?? null,
    tournamentPrompt: brute.tournamentPrompt ?? null,
    tournamentsReadAt: brute.tournamentsReadAt ?? null,
    portrait: brute.portrait ?? null,
    build: brute.build ?? null,
    siteFights: brute.siteFights ?? [],
    rankHistory: [...(brute.rankHistory ?? [])].reverse(),
    levelUps: [...levelUps].reverse(),
  };
}

function allBruteViews(state: BotStateFile): BruteView[] {
  return Object.entries(state.brutes ?? {})
    .map(([name, brute]) => bruteView(name, brute))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function buildSeries(state: BotStateFile): Array<{ date: string; wins: number; losses: number; xp: number }> {
  const map = new Map<string, { wins: number; losses: number; xp: number }>();
  for (const brute of Object.values(state.brutes ?? {})) {
    for (const [date, day] of Object.entries(brute.days ?? {})) {
      const entry = map.get(date) ?? { wins: 0, losses: 0, xp: 0 };
      entry.wins += day.wins ?? 0;
      entry.losses += day.losses ?? 0;
      entry.xp += day.xpGained ?? 0;
      map.set(date, entry);
    }
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
    .map(([date, value]) => ({ date, ...value }));
}

function mapRunStatus(status: string | undefined): string {
  switch (status) {
    case 'completed':
    case 'completed_with_errors':
    case 'skipped_window':
      return 'completed';
    case 'paused_auth':
      return 'paused_auth';
    case 'paused_challenge':
      return 'paused_challenge';
    case 'paused_level_up':
      return 'paused_level_up';
    case 'failed':
    case 'paused_rate_limit':
    case 'paused_http':
    case 'paused_selector':
      return 'error';
    default:
      return 'idle';
  }
}

// ---------------------------------------------------------------------------
// Cola de trabajos
// ---------------------------------------------------------------------------

function buildJobCommand(job: JobRecord): { file: string; args: string[]; env?: NodeJS.ProcessEnv } {
  const env = envForChild();
  if (job.kind === 'run') return { file: process.execPath, args: [path.join(ROOT, 'dist', 'index.js')], env };
  if (job.kind === 'dry-run') return { file: process.execPath, args: [path.join(ROOT, 'dist', 'index.js'), '--dry-run'], env };
  if (job.kind === 'scheduled') {
    const args = [path.join(ROOT, 'scripts', 'run-scheduled.mjs')];
    if (job.accountId) args.push('--account', job.accountId);
    if (job.jitterMaxSeconds !== null && job.jitterMaxSeconds !== undefined) args.push('--jitter', String(job.jitterMaxSeconds));
    return { file: process.execPath, args, env };
  }
  return {
    file: process.execPath,
    args: [path.join(ROOT, 'scripts', 'backup.mjs'), '--json', '--dir', BACKUPS_DIR, '--data', DATA_DIR, '--keep', String(BACKUP_KEEP)],
    env,
  };
}

const jobQueue = new JobQueue({
  file: JOBS_FILE,
  maxRetries: 2,
  isLockActive: () => readLock().active,
  buildCommand: buildJobCommand,
  onSummary: (job) => {
    if (job.kind === 'backup') return { run: null };
    const { state } = readStateFile();
    const runs = Array.isArray(state.runs) ? state.runs : [];
    const started = job.startedAt ? Date.parse(job.startedAt) : 0;
    const match = [...runs].reverse().find((run) => typeof run.startedAt === 'string' && Date.parse(run.startedAt) >= started - 1000);
    return { run: match ? (compactRun(match) as unknown as Record<string, unknown>) : null };
  },
});

const internalScheduler =
  SCHEDULER_MODE === 'internal'
    ? new InternalScheduler({
        readConfig: () => ({
          global: readScheduleFile(SCHEDULE_FILE),
          accounts: sortedAccounts(currentAccounts()).map((account) => ({
            id: account.id,
            label: account.label,
            excluded: account.excluded,
            schedule: account.schedule,
          })),
        }),
        onDue: (entry) => {
          const result = jobQueue.enqueue('scheduled', {
            trigger: 'scheduler',
            allowQueue: true,
            accountId: entry.accountId,
            jitterMaxSeconds: entry.spec.jitterMaxSeconds,
          });
          if (result.ok) {
            audit.append({
              action: 'scheduler.run',
              actor: 'scheduler',
              ip: '-',
              target: entry.unit,
              result: 'ok',
              detail: `job=${result.job.id} cuenta=${entry.accountId ?? 'global'}`,
            });
            broadcast('jobs', jobsView());
            broadcast('overview', buildOverview());
            return { queued: true, jobId: result.job.id };
          }
          audit.append({
            action: 'scheduler.run',
            actor: 'scheduler',
            ip: '-',
            target: entry.unit,
            result: 'denied',
            detail: result.error,
          });
          return { queued: false, reason: result.error };
        },
        onEvent: (event) => {
          if (event.type === 'skip') {
            console.warn(`[labruta-web] scheduler interno: ${event.unit} omitido (${event.detail ?? 'sin detalle'})`);
          }
        },
      })
    : null;

function jobView(job: JobRecord) {
  return {
    id: job.id,
    kind: job.kind,
    trigger: job.trigger,
    accountId: job.accountId ?? null,
    status: job.status,
    queuedAt: job.queuedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    durationMs: job.durationMs,
    exitCode: job.exitCode,
    signal: job.signal,
    retryOf: job.retryOf,
    retries: job.retries,
    summary: job.summary,
    error: job.error,
  };
}

function jobsView() {
  const active = jobQueue.active();
  return {
    jobs: jobQueue.list().slice(0, 60).map(jobView),
    active: active ? jobView(active) : null,
    pending: jobQueue.pendingCount(),
    maxRetries: 2,
  };
}

// ---------------------------------------------------------------------------
// SSE y sesiones de login guiado
// ---------------------------------------------------------------------------

interface SseClient {
  id: number;
  res: ServerResponse;
  sessionId: string;
}

interface LiveClient {
  id: number;
  res: ServerResponse;
  sessionId: string;
  heartbeat: NodeJS.Timeout;
}

const liveClients = new Map<number, LiveClient>();
let liveClientSeq = 0;

function closeLiveClient(id: number): void {
  const client = liveClients.get(id);
  if (!client) return;
  clearInterval(client.heartbeat);
  liveClients.delete(id);
  try {
    client.res.end();
  } catch {
    // ya cerrada
  }
}

function liveWrite(client: LiveClient, chunk: string): void {
  try {
    // Cliente lento: se descartan eventos para él en vez de acumular RAM.
    if (client.res.writableLength > LIVE_WRITE_LIMIT) return;
    client.res.write(chunk);
  } catch {
    closeLiveClient(client.id);
  }
}

function liveFrame(entry: HubEvent): string {
  const payload = {
    event: { seq: entry.seq, ...entry.event },
    brute: entry.event.brute ? liveTracker.getBrute(entry.event.brute) : null,
    counts: liveTracker.counts(),
    activeRun: liveTracker.getActiveRun(),
  };
  return `id: ${entry.seq}\nevent: live\ndata: ${JSON.stringify(payload)}\n\n`;
}

function ingestLiveEvent(event: LiveEvent): void {
  const entry = eventHub.ingest(event);
  liveTracker.apply(entry);
  // Combate recién jugado: si el bot guardó su repetición, se encola la grabación del render real.
  if (
    event.type === 'fight_finished' &&
    !event.data.planned &&
    event.data.replaySaved &&
    event.data.replayId &&
    config.replayVideo.enabled &&
    config.replayVideo.auto
  ) {
    const fight = fightStore.get(event.data.replayId);
    if (fight) {
      replayQueue.enqueue({
        id: fight.id,
        brute: fight.brute,
        opponent: fight.opponent ?? null,
        outcome: fight.outcome,
        date: fight.date ?? null,
      });
    }
  }
  if (liveClients.size === 0) return;
  const chunk = liveFrame(entry);
  for (const client of liveClients.values()) {
    liveWrite(client, chunk);
  }
}

function pollLiveEvents(): void {
  try {
    for (const event of eventTail.readNew()) ingestLiveEvent(event);
  } catch (err) {
    console.error('[labruta-web] error leyendo eventos:', err instanceof Error ? err.message : String(err));
  }
}

/** Al arrancar: nombres conocidos de state.json y últimos eventos del archivo. */
function initLiveFromDisk(): void {
  try {
    const { state } = readStateFile();
    liveTracker.seedBruteNames(Object.keys(state.brutes ?? {}));
    eventTail.skipToEnd(LIVE_TAIL_BYTES);
    pollLiveEvents();
  } catch (err) {
    console.error('[labruta-web] no se pudo inicializar la actividad en vivo:', err instanceof Error ? err.message : String(err));
  }
}

const sseClients = new Map<number, SseClient>();
let sseSeq = 0;
let sseEventSeq = 0;
const SSE_LOG_MAX = 200;
const sseEventLog: Array<{ seq: number; frame: string; event: string }> = [];
let lastOverviewJson = '';
let lastLogsKey = '';
let lastJobsJson = '';
let lastLoginJson = '';

function closeSseClient(client: SseClient): void {
  sseClients.delete(client.id);
  try {
    client.res.end();
  } catch {
    // Conexión ya cerrada.
  }
}

function closeSseForSession(sessionId: string): void {
  for (const client of [...sseClients.values()]) {
    if (client.sessionId === sessionId) closeSseClient(client);
  }
}

function closeAllSse(): void {
  for (const client of [...sseClients.values()]) closeSseClient(client);
}

function rawSseFrame(event: string, data: unknown, id?: number): string {
  return `${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Registra un evento con id monótono para permitir Last-Event-ID. */
function nextSseFrame(event: string, data: unknown): string {
  sseEventSeq += 1;
  const frame = rawSseFrame(event, data, sseEventSeq);
  sseEventLog.push({ seq: sseEventSeq, frame, event });
  if (sseEventLog.length > SSE_LOG_MAX) sseEventLog.shift();
  return frame;
}

function broadcast(event: string, data: unknown): void {
  if (sseClients.size === 0) return;
  const payload = nextSseFrame(event, data);
  for (const client of sseClients.values()) {
    try {
      client.res.write(payload);
    } catch {
      sseClients.delete(client.id);
    }
  }
}

// ---------------------------------------------------------------------------
// Frescura automática Servidor ↔ juego (solo Playwright, vía worker con lock)
// ---------------------------------------------------------------------------
interface FreshnessRuntime {
  inFlight: Set<string>;
  attempts: Map<string, { count: number; nextAt: number }>;
  lastStartAt: number;
  lastResult: { brute: string; mode: string; at: string; ok: boolean; error?: string } | null;
}
const freshnessRuntime: FreshnessRuntime = { inFlight: new Set(), attempts: new Map(), lastStartAt: 0, lastResult: null };

function freshnessMeta(): Record<string, unknown> {
  const settings = effectiveSettings();
  return {
    autoSync: settings.autoSync,
    ttlSeconds: settings.syncTtlSeconds,
    tournamentTtlSeconds: settings.tournamentSyncTtlSeconds,
    minIntervalSeconds: settings.syncMinIntervalSeconds,
    syncing: [...freshnessRuntime.inFlight],
    lastResult: freshnessRuntime.lastResult,
  };
}

/** Elige el refresco que toca para un bruto: perfil (TTL corto) o torneos (TTL largo). */
function dueFreshnessMode(bruteName: string): 'refresh' | 'sync' | null {
  const settings = effectiveSettings();
  if (!settings.autoSync) return null;
  const { state } = readStateFile();
  const brute = state.brutes?.[bruteName];
  if (!brute) return null;
  const accountsData = currentAccounts();
  const eff = effectiveBruteSettings(accountsData, bruteName, settings.levelUpStrategy);
  if (eff.excluded) return null;
  if (eff.accountId && accountsData.accounts[eff.accountId]?.excluded) return null;
  const profileLast = brute.build?.updatedAt || brute.lastKnown?.updatedAt || null;
  if (isDataStale(profileLast, settings.syncTtlSeconds)) return 'refresh';
  if (tournamentDataIsStale(brute.tournamentsReadAt, settings.tournamentSyncTtlSeconds)) return 'sync';
  return null;
}

/** Refresco automático (TTL/evento) o perezoso (abrir ficha). Una sola sincronización a la vez. */
async function triggerFreshnessRefresh(
  bruteName: string,
  mode: 'refresh' | 'sync',
  reason: 'ttl' | 'lazy_open' | 'after_action' = 'ttl',
): Promise<{ started: boolean; ok: boolean; reason?: string }> {
  const settings = effectiveSettings();
  if (!settings.autoSync) return { started: false, ok: false, reason: 'auto_sync_off' };
  if (freshnessRuntime.inFlight.has(bruteName)) return { started: false, ok: false, reason: 'in_flight' };
  if (guideBusy()) return { started: false, ok: false, reason: 'busy' };
  const now = Date.now();
  const attempt = freshnessRuntime.attempts.get(bruteName);
  if (attempt && now < attempt.nextAt) return { started: false, ok: false, reason: 'backoff' };
  if (now - freshnessRuntime.lastStartAt < settings.syncMinIntervalSeconds * 1000) {
    return { started: false, ok: false, reason: 'rate_limited' };
  }
  freshnessRuntime.lastStartAt = now;
  freshnessRuntime.inFlight.add(bruteName);
  broadcast('overview', buildOverview());
  let result: { ok: boolean; data: Record<string, unknown> | null } = { ok: false, data: null };
  try {
    result = await runWorker('tournament-worker.js', [mode, bruteName], 120_000);
  } catch {
    result = { ok: false, data: null };
  }
  freshnessRuntime.inFlight.delete(bruteName);
  if (result.ok) {
    freshnessRuntime.attempts.delete(bruteName);
    freshnessRuntime.lastResult = { brute: bruteName, mode, at: new Date().toISOString(), ok: true };
    audit.append({ action: 'sync.auto', actor: 'system', ip: '', target: bruteName, result: 'ok', detail: `${mode} (${reason})` });
  } else {
    const count = (freshnessRuntime.attempts.get(bruteName)?.count ?? 0) + 1;
    freshnessRuntime.attempts.set(bruteName, { count, nextAt: Date.now() + backoffMs(count - 1) });
    const error = typeof result.data?.error === 'string' ? result.data.error : 'worker_failed';
    freshnessRuntime.lastResult = { brute: bruteName, mode, at: new Date().toISOString(), ok: false, error };
    audit.append({ action: 'sync.auto', actor: 'system', ip: '', target: bruteName, result: 'error', detail: `${mode}: ${error}`.slice(0, 120) });
  }
  broadcast('overview', buildOverview());
  return { started: true, ok: result.ok, reason: result.ok ? undefined : 'worker_failed' };
}

/** Refresco perezoso al abrir una ficha: si el dato supera su TTL, se lanza en segundo plano. */
function maybeRefreshOnOpen(bruteName: string): void {
  const mode = dueFreshnessMode(bruteName);
  if (!mode) return;
  void triggerFreshnessRefresh(bruteName, mode, 'lazy_open');
}

/** Bucle de frescura: un bruto obsoleto por tick, con ritmo, jitter y backoff. */
function startFreshnessPoller(): void {
  const timer = setInterval(() => {
    if (!effectiveSettings().autoSync) return;
    if (guideBusy()) return;
    const settings = effectiveSettings();
    if (Date.now() - freshnessRuntime.lastStartAt < settings.syncMinIntervalSeconds * 1000) return;
    if (freshnessRuntime.inFlight.size > 0) return;
    const { state } = readStateFile();
    const names = Object.keys(state.brutes ?? {});
    for (const name of names) {
      const mode = dueFreshnessMode(name);
      if (!mode) continue;
      const attempt = freshnessRuntime.attempts.get(name);
      if (attempt && Date.now() < attempt.nextAt) continue;
      const jitterMs = Math.round(Math.random() * 1500);
      setTimeout(() => void triggerFreshnessRefresh(name, mode, 'ttl'), jitterMs).unref?.();
      return;
    }
  }, 5000);
  timer.unref?.();
}

interface GuidedLogin {
  accountId: string;
  child: ChildProcess;
  state: string;
  message: string;
  startedAt: string;
  seq: number;
  frame: Buffer | null;
  frameAt: number;
  stdoutBuffer: string;
  stderrTail: string;
  terminal: boolean;
}

let guidedLogin: GuidedLogin | null = null;
let guidedCleanupTimer: NodeJS.Timeout | null = null;
let guidedKillTimer: NodeJS.Timeout | null = null;

function loginView() {
  if (!guidedLogin) return null;
  return {
    accountId: guidedLogin.accountId,
    state: guidedLogin.state,
    message: guidedLogin.message,
    startedAt: guidedLogin.startedAt,
    frameSeq: guidedLogin.seq,
    frameAt: guidedLogin.frameAt ? new Date(guidedLogin.frameAt).toISOString() : null,
  };
}

function clearGuidedLogin(entry: GuidedLogin | null): void {
  if (guidedCleanupTimer) {
    clearTimeout(guidedCleanupTimer);
    guidedCleanupTimer = null;
  }
  if (guidedKillTimer) {
    clearTimeout(guidedKillTimer);
    guidedKillTimer = null;
  }
  if (guidedLogin && (!entry || guidedLogin === entry)) guidedLogin = null;
}

function startGuidedLogin(
  accountId: string,
  actor: string,
  ip: string,
): { ok: true } | { ok: false; status: number; error: string; message: string } {
  const data = currentAccounts();
  const account = data.accounts[accountId];
  if (!account) return { ok: false, status: 404, error: 'unknown_account', message: 'La cuenta no existe.' };
  if (guidedLogin) {
    const alive = guidedLogin.child.exitCode === null && guidedLogin.child.signalCode === null && !guidedLogin.terminal;
    if (alive)
      return {
        ok: false,
        status: 409,
        error: 'login_in_progress',
        message: 'Ya hay un login guiado en curso. Termínalo o cancélalo antes.',
      };
    clearGuidedLogin(guidedLogin);
  }
  if (jobQueue.active() || readLock().active) {
    return {
      ok: false,
      status: 409,
      error: 'bot_busy',
      message: 'El bot está en ejecución o el lock está ocupado. Espera y vuelve a intentarlo.',
    };
  }
  ensureAccountsFile();
  const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'web', 'login-worker.js'), accountId], {
    cwd: ROOT,
    env: {
      ...envForChild(),
      USER_DATA_DIR: resolveProfileDir(account.profileDir, ROOT),
      ACCOUNTS_FILE: config.accountsFile,
      HEADLESS: 'true',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const entry: GuidedLogin = {
    accountId,
    child,
    state: 'starting',
    message: 'Iniciando el navegador remoto…',
    startedAt: new Date().toISOString(),
    seq: 0,
    frame: null,
    frameAt: 0,
    stdoutBuffer: '',
    stderrTail: '',
    terminal: false,
  };
  guidedLogin = entry;
  audit.append({ action: 'account.login.start', actor, ip, target: accountId, result: 'ok' });
  broadcast('login', { login: loginView() });

  const applyState = (state: string, message: string | undefined): void => {
    entry.state = state;
    entry.message = message ?? '';
    if (['authenticated', 'error', 'timeout', 'closed'].includes(state)) entry.terminal = true;
    broadcast('login', { login: loginView() });
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    entry.stdoutBuffer += chunk.toString('utf8');
    let newline = entry.stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = entry.stdoutBuffer.slice(0, newline).trim();
      entry.stdoutBuffer = entry.stdoutBuffer.slice(newline + 1);
      newline = entry.stdoutBuffer.indexOf('\n');
      if (!line) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object') continue;
        const message = parsed as Record<string, unknown>;
        if (message.type === 'state' && typeof message.state === 'string') {
          applyState(message.state, typeof message.message === 'string' ? message.message : undefined);
        } else if (message.type === 'frame' && typeof message.jpeg === 'string' && typeof message.seq === 'number') {
          const buffer = Buffer.from(message.jpeg, 'base64');
          if (buffer.length > 0 && buffer.length < 800 * 1024) {
            entry.frame = buffer;
            entry.seq = message.seq;
            entry.frameAt = Date.now();
          }
        }
      } catch {
        // Línea no JSON: se ignora.
      }
    }
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    entry.stderrTail = `${entry.stderrTail}${chunk.toString('utf8')}`.slice(-400);
  });
  child.on('error', () => {
    applyState('error', 'No se pudo iniciar el navegador remoto.');
    entry.terminal = true;
  });
  child.on('exit', () => {
    if (!entry.terminal) applyState('closed', 'El navegador remoto se cerró.');
    entry.frame = null;
    entry.child.stdin?.end();
    broadcast('login', { login: loginView() });
    broadcast('overview', buildOverview());
    audit.append({
      action: 'account.login.result',
      actor,
      ip,
      target: accountId,
      result: entry.state === 'authenticated' ? 'ok' : 'error',
      detail: entry.state,
    });
    // Mantiene el estado final visible 30 s y después libera la sesión de login.
    guidedLoginCleanup();
  });
  return { ok: true };
}

function guidedLoginCleanup(): boolean {
  const entry = guidedLogin;
  if (!entry) return false;
  if (guidedCleanupTimer) clearTimeout(guidedCleanupTimer);
  guidedCleanupTimer = setTimeout(() => {
    if (guidedLogin === entry) {
      guidedLogin = null;
      broadcast('login', { login: null });
    }
  }, 30_000);
  guidedCleanupTimer.unref?.();
  return true;
}

function guidedLoginAction(
  accountId: string,
  body: Record<string, unknown>,
): { ok: true } | { ok: false; status: number; error: string; message: string } {
  const entry = guidedLogin;
  if (!entry || entry.accountId !== accountId)
    return { ok: false, status: 404, error: 'no_login_session', message: 'No hay login guiado activo para esta cuenta.' };
  if (entry.terminal || entry.child.exitCode !== null)
    return { ok: false, status: 409, error: 'login_finished', message: 'La sesión de login ya terminó.' };
  const cmd = body.cmd;
  let payload: Record<string, unknown>;
  if (cmd === 'click') {
    const x = Number(body.x);
    const y = Number(body.y);
    if (!Number.isFinite(x) || !Number.isFinite(y))
      return { ok: false, status: 400, error: 'invalid_click', message: 'Coordenadas no válidas.' };
    payload = { cmd: 'click', x, y };
  } else if (cmd === 'type') {
    if (typeof body.text !== 'string' || body.text.length > 300)
      return { ok: false, status: 400, error: 'invalid_text', message: 'Texto no válido.' };
    payload = { cmd: 'type', text: body.text };
  } else if (cmd === 'key') {
    if (typeof body.key !== 'string') return { ok: false, status: 400, error: 'invalid_key', message: 'Tecla no válida.' };
    payload = { cmd: 'key', key: body.key };
  } else {
    return { ok: false, status: 400, error: 'invalid_command', message: 'Comando no válido.' };
  }
  try {
    entry.child.stdin?.write(`${JSON.stringify(payload)}\n`);
    return { ok: true };
  } catch {
    return { ok: false, status: 409, error: 'login_finished', message: 'La sesión de login ya terminó.' };
  }
}

function stopGuidedLogin(
  accountId: string,
  actor: string,
  ip: string,
): { ok: true } | { ok: false; status: number; error: string; message: string } {
  const entry = guidedLogin;
  if (!entry || entry.accountId !== accountId)
    return { ok: false, status: 404, error: 'no_login_session', message: 'No hay login guiado activo para esta cuenta.' };
  if (!entry.terminal && entry.child.exitCode === null) {
    try {
      entry.child.stdin?.write(`${JSON.stringify({ cmd: 'stop' })}\n`);
    } catch {
      // El proceso ya no acepta entrada.
    }
    if (guidedKillTimer) clearTimeout(guidedKillTimer);
    guidedKillTimer = setTimeout(() => {
      if (entry.child.exitCode === null) entry.child.kill('SIGTERM');
    }, 4000);
    guidedKillTimer.unref?.();
  }
  audit.append({ action: 'account.login.stop', actor, ip, target: accountId, result: 'ok' });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Logs y scheduler
// ---------------------------------------------------------------------------

function readTail(filePath: string, maxBytes: number): string {
  const size = statSync(filePath).size;
  if (size <= maxBytes) return readFileSync(filePath, 'utf8');
  const fd = openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    readSync(fd, buffer, 0, maxBytes, size - maxBytes);
    const text = buffer.toString('utf8');
    const firstNewline = text.indexOf('\n');
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
  } finally {
    closeSync(fd);
  }
}

function readLogs(filters: { level: string | null; event: string | null; q: string | null; limit: number }) {
  const files = ['mybrute-bot.log', 'mybrute-bot.log.1', 'mybrute-bot.log.2', 'mybrute-bot.log.3', 'mybrute-bot.log.4'];
  const all: LogEntry[] = [];
  const events = new Set<string>();
  for (const file of files) {
    const full = path.join(config.logDir, file);
    if (!existsSync(full)) continue;
    let text = '';
    try {
      text = readTail(full, 384 * 1024);
    } catch {
      continue;
    }
    const parsedEntries: LogEntry[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as LogEntry;
        if (parsed && typeof parsed.msg === 'string') {
          parsedEntries.push(parsed);
          events.add(parsed.msg);
        }
      } catch {
        // Línea parcial o no JSON.
      }
    }
    for (let i = parsedEntries.length - 1; i >= 0; i -= 1) {
      const entry = parsedEntries[i];
      if (entry) all.push(entry);
    }
    if (all.length >= 1200) break;
  }
  const q = filters.q?.trim().toLowerCase() ?? '';
  const filtered = all.filter((entry) => {
    if (filters.level && entry.level !== filters.level) return false;
    if (filters.event && entry.msg !== filters.event) return false;
    if (q) {
      const haystack = `${entry.msg} ${entry.data ? JSON.stringify(entry.data) : ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
  return {
    entries: filtered.slice(0, filters.limit),
    events: [...events].sort(),
    levels: ['debug', 'info', 'warn', 'error'],
  };
}

function logFingerprint(): string {
  const files = ['mybrute-bot.log', 'mybrute-bot.log.1'];
  return files
    .map((file) => {
      const full = path.join(config.logDir, file);
      try {
        const stats = statSync(full);
        return `${file}:${stats.size}:${stats.mtimeMs}`;
      } catch {
        return `${file}:-`;
      }
    })
    .join('|');
}

function runCommand(file: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 3000 }, (err, stdout) => {
      resolve({ ok: !err, stdout: String(stdout ?? '').trim() });
    });
  });
}

function parseUnitProps(output: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) props[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return props;
}

async function systemTimerStatus(unit: string) {
  const show = await runCommand('systemctl', [
    'show',
    unit,
    '-p',
    'LoadState',
    '-p',
    'UnitFileState',
    '-p',
    'ActiveState',
    '-p',
    'NextElapseUSecRealtime',
  ]);
  const props = parseUnitProps(show.stdout);
  if (!show.ok && !show.stdout)
    return { available: false, installed: false, enabled: false, active: false, unitFileState: null, activeState: null, nextRun: null };
  return {
    available: true,
    installed: props.LoadState === 'loaded',
    enabled: ['enabled', 'enabled-runtime'].includes(props.UnitFileState ?? ''),
    active: props.ActiveState === 'active',
    unitFileState: props.UnitFileState ?? null,
    activeState: props.ActiveState ?? null,
    nextRun: props.NextElapseUSecRealtime && props.NextElapseUSecRealtime !== 'n/a' ? props.NextElapseUSecRealtime : null,
  };
}

function lingerEnabled(): boolean | null {
  try {
    const user = os.userInfo().username;
    return existsSync(path.join('/var/lib/systemd/linger', user));
  } catch {
    return null;
  }
}

interface SchedulerStatus {
  mode: 'systemd' | 'internal';
  internal?: ReturnType<InternalScheduler['status']> & { accountsActive: number };
  systemTimer: Awaited<ReturnType<typeof systemTimerStatus>>;
  userTimer: Awaited<ReturnType<typeof getUserTimerStatus>>;
  cron: { configured: boolean; entries: number };
  schedule: ScheduleSpec;
  accounts: Array<{ id: string; label: string; excluded: boolean; schedule: ScheduleSpec }>;
  unitDir: string;
  linger: boolean | null;
}

let schedulerCache: { at: number; data: SchedulerStatus } | null = null;

async function getSchedulerStatus(useCache = true): Promise<SchedulerStatus> {
  if (useCache && schedulerCache && Date.now() - schedulerCache.at < 8000) return schedulerCache.data;
  if (internalScheduler) {
    internalScheduler.reconcile();
    const internal = internalScheduler.status();
    const schedule = readScheduleFile(SCHEDULE_FILE);
    const accountsData = currentAccounts();
    const accountsActive = internal.entries.filter((entry) => entry.kind === 'account').length;
    const hasAny = internal.entries.length > 0;
    const data: SchedulerStatus = {
      mode: 'internal',
      internal: { ...internal, accountsActive },
      systemTimer: {
        available: false,
        installed: false,
        enabled: false,
        active: false,
        unitFileState: null,
        activeState: null,
        nextRun: null,
      },
      userTimer: {
        available: true,
        installed: true,
        enabled: hasAny,
        active: hasAny,
        unitFileState: hasAny ? 'enabled' : 'disabled',
        activeState: hasAny ? 'active' : 'inactive',
        nextRun: internal.nextRun,
      },
      cron: { configured: false, entries: 0 },
      schedule,
      accounts: sortedAccounts(accountsData).map((account) => ({
        id: account.id,
        label: account.label,
        excluded: account.excluded,
        schedule: account.schedule,
      })),
      unitDir: 'scheduler interno (contenedor)',
      linger: null,
    };
    schedulerCache = { at: Date.now(), data };
    return data;
  }
  const accountsData = currentAccounts();
  const [systemTimer, userTimer, cronList] = await Promise.all([
    systemTimerStatus('mybrute-bot.timer'),
    getUserTimerStatus('mybrute-bot.timer'),
    runCommand('crontab', ['-l']),
  ]);
  const cronLines = cronList.ok
    ? cronList.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#') && /mybrute|labruta|run-scheduled|scheduled/.test(line))
    : [];
  const data: SchedulerStatus = {
    mode: 'systemd',
    systemTimer,
    userTimer,
    cron: { configured: cronLines.length > 0, entries: cronLines.length },
    schedule: readScheduleFile(SCHEDULE_FILE),
    accounts: sortedAccounts(accountsData).map((account) => ({
      id: account.id,
      label: account.label,
      excluded: account.excluded,
      schedule: account.schedule,
    })),
    unitDir: defaultUnitDir(),
    linger: lingerEnabled(),
  };
  schedulerCache = { at: Date.now(), data };
  return data;
}

async function applySchedulerNow(): Promise<ApplySchedulerResult> {
  schedulerCache = null;
  if (internalScheduler) {
    const result = internalScheduler.apply();
    schedulerCache = null;
    return result;
  }
  const data = currentAccounts();
  const result = await applyScheduler({
    global: readScheduleFile(SCHEDULE_FILE),
    accounts: sortedAccounts(data).map((account) => ({
      id: account.id,
      label: account.label,
      excluded: account.excluded,
      schedule: account.schedule,
    })),
    projectRoot: ROOT,
    nodePath: process.execPath,
  });
  schedulerCache = null;
  return result;
}

// ---------------------------------------------------------------------------
// Vistas (overview, brutos, salud)
// ---------------------------------------------------------------------------

function buildOverview() {
  const { state, error: stateError } = readStateFile();
  const brutes = allBruteViews(state);
  const runs = Array.isArray(state.runs) ? state.runs : [];
  const lastRun = runs.length > 0 ? (runs[runs.length - 1] ?? null) : null;
  const lock = readLock();
  const active = jobQueue.active();
  const status = active || lock.active ? 'running' : mapRunStatus(lastRun?.status);
  const settings = effectiveSettings();
  const pendingBrutes = brutes.filter((brute) => brute.levelUpPending).map((brute) => brute.name);
  const sum = (pick: (brute: BruteView) => number): number => brutes.reduce((acc, brute) => acc + pick(brute), 0);
  const accountsData = currentAccounts();
  const accountsList = sortedAccounts(accountsData);
  return {
    updatedAt: new Date().toISOString(),
    version: VERSION,
    server: {
      host: config.web.host,
      port: config.web.port,
      tls: config.web.tls.enabled,
      trustProxy: config.web.trustProxy,
    },
    status,
    accounts: accountsList.map((account) => ({
      id: account.id,
      label: account.label,
      isDefault: account.isDefault,
      excluded: account.excluded,
      lastSyncAt: account.lastSyncAt,
      session: account.session,
    })),
    lastRunStatus: lastRun?.status ?? null,
    lock,
    job: {
      active: active ? { id: active.id, kind: active.kind, pid: 0, startedAt: active.startedAt ?? active.queuedAt } : null,
      last: jobQueue.list().find((job) => job.status === 'succeeded' || job.status === 'failed') ?? null,
    },
    jobs: {
      active: active ? jobView(active) : null,
      pending: jobQueue.pendingCount(),
      recent: jobQueue.list().slice(0, 8).map(jobView),
    },
    lastRun: lastRun ? compactRun(lastRun) : null,
    recentRuns: runs.slice(-12).reverse().map(compactRun),
    series: buildSeries(state),
    totals: {
      brutes: brutes.length,
      fightsCompleted: sum((brute) => brute.totalFights),
      wins: sum((brute) => brute.wins),
      losses: sum((brute) => brute.losses),
      xpGained: sum((brute) => brute.xpGained),
      levelUpsCompleted: sum((brute) => brute.levelUpsCompleted),
      tournamentsRegistered: sum((brute) => brute.tournamentRegistrations),
      fightsLeft: brutes.reduce((acc, brute) => acc + (brute.fightsLeft ?? 0), 0),
    },
    pendingBrutes,
    automationLast: buildAutomationLast(state),
    freshness: freshnessMeta(),
    alerts: [
      ...buildAlerts({ stateError, lastRun, status, lock, pendingBrutes, settings, jobActive: Boolean(active) }),
      ...buildAccountAlerts(accountsData, Date.now()),
      ...(guidedLogin && !guidedLogin.terminal
        ? [{ level: 'info' as const, title: 'Login guiado en curso', message: 'Hay una sesión de login remoto abierta en «Cuentas».' }]
        : []),
    ],
    settings,
    schedule: readScheduleFile(SCHEDULE_FILE),
    brutes: brutes.map((brute) => ({
      name: brute.name,
      level: brute.level,
      fightsLeft: brute.fightsLeft,
      levelUpPending: brute.levelUpPending,
      tournamentRegisteredToday: brute.tournamentRegisteredToday,
      xpGained: brute.xpGained,
      rank: brute.rank,
      wins: brute.wins,
      losses: brute.losses,
    })),
    stateError,
  };
}

/** Última acción conocida de cada paso de la ejecución automática (para Avanzado). */
function buildAutomationLast(state: BotStateFile): Record<string, { at: string; text: string } | null> {
  const out: Record<string, { at: string; text: string } | null> = { sync: null, fights: null, levelUp: null, tournament: null };
  const newer = (slot: string, at: unknown, text: string) => {
    if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return;
    const prev = out[slot];
    if (!prev || Date.parse(at) > Date.parse(prev.at)) out[slot] = { at, text };
  };
  for (const [name, raw] of Object.entries(state.brutes ?? {})) {
    const brute = raw as unknown as Record<string, any>;
    const syncAt = brute.build?.updatedAt || brute.lastKnown?.updatedAt;
    newer('sync', syncAt, `${name}: perfil leído del sitio`);
    for (const [date, day] of Object.entries((brute.days ?? {}) as Record<string, any>)) {
      if ((day.fightsCompleted ?? 0) > 0) newer('fights', day.lastFightAt || day.updatedAt || `${date}T12:00:00.000Z`, `${name}: ${day.fightsCompleted} combate(s) el ${date}`);
    }
    for (const record of (brute.levelUps ?? []) as any[]) {
      newer('levelUp', record.at || record.completedAt, `${name}: nivel ${record.level ?? '?'} · ${record.choiceLabel || record.choice || record.strategy || 'mejora aplicada'}`);
    }
    for (const record of (brute.tournaments ?? []) as any[]) {
      newer('tournament', record.registeredAt || record.at, `${name}: ${record.status || 'torneo'} ${record.date || ''}`.trim());
    }
  }
  for (const record of (state.tournaments ?? []) as any[]) {
    const slot = String(record.brute || '');
    newer('tournament', record.registeredAt || record.at, `${slot}: ${record.outcome || record.status || 'torneo'} ${record.date || ''}`.trim());
  }
  return out;
}

function buildBruteDetail(name: string) {
  const { state, error: stateError } = readStateFile();
  const brute = state.brutes?.[name];
  if (!brute) return null;
  const view = bruteView(name, brute);
  const days = Object.values(brute.days ?? {}).sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  const fights = [...(Array.isArray(brute.fights) ? brute.fights : [])].reverse();
  const levelUps = [...(Array.isArray(brute.levelUps) ? brute.levelUps : [])].reverse();
  const levelHistory = [...(Array.isArray(brute.levelUps) ? brute.levelUps : [])]
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))
    .map((record) => ({ at: record.at, previousLevel: record.previousLevel, newLevel: record.newLevel }));
  const tournaments = days
    .filter((day) => (day.tournamentAttempted ?? 0) > 0 || day.tournamentRegistered || (day.tournamentFailed ?? 0) > 0)
    .map((day) => ({
      date: day.date ?? '',
      registered: Boolean(day.tournamentRegistered),
      registeredAt: day.tournamentRegisteredAt ?? null,
      attempted: day.tournamentAttempted ?? 0,
      failed: day.tournamentFailed ?? 0,
    }));
  const rawRecords = ((state.tournaments ?? []) as TournamentResultRecord[])
    .filter((rec) => rec.brute === name)
    .sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type));
  const accountsData = currentAccounts();
  const settings = effectiveBruteSettings(accountsData, name, effectiveSettings().levelUpStrategy);
  const account = settings.accountId ? accountsData.accounts[settings.accountId] : undefined;
  const siteBase = config.baseUrl.replace(/\/+$/, '');
  const absoluteSiteUrl = (href: string | null): string | null => {
    if (!href) return null;
    if (/^https?:\/\//i.test(href)) return href;
    return href.startsWith('/') ? `${siteBase}${href}` : null;
  };
  const rankChanges = Array.isArray(brute.rankHistory) ? brute.rankHistory : [];
  const historyRead = Boolean(brute.tournamentsReadAt);
  const lastReadAt = brute.tournamentsReadAt ?? (rawRecords.reduce((max, rec) => (rec.readAt > max ? rec.readAt : max), '') || null);
  const rankInfo = view.rank !== null ? buildRankProgress(view.rank, view.ascensions, rawRecords, rankChanges, historyRead) : null;
  const tournamentInsights = buildTournamentSummary(rawRecords, historyRead, lastReadAt);
  const tournamentResults = decorateTournamentHistory(rawRecords, view.rank, rankChanges).map((row) => ({
    ...row,
    url: absoluteSiteUrl(row.url),
  }));
  const todayUtc = new Date().toISOString().slice(0, 10);
  const todayTournament = tournamentToday({
    records: rawRecords,
    prompt: view.tournamentPrompt,
    todayUtc,
    excluded: settings.excluded,
    historyRead,
  });
  const journey = buildBruteJourney({
    rankChanges,
    levelUps: Array.isArray(brute.levelUps) ? brute.levelUps : [],
    tournaments: rawRecords,
  });
  const levelByRank = levelAcrossRanks({
    levelUps: Array.isArray(brute.levelUps) ? brute.levelUps : [],
    rankChanges,
    currentRank: view.rank,
    currentLevel: view.level,
  });
  const ladder = rankLadderView(view.rank);
  // Descripciones en español: catálogo propio + caché privada de textos del sitio.
  const itemCache = readItemTextCache(itemCacheFileFor(config.stateFile));
  const buildWithText = view.build
    ? {
        ...view.build,
        items: (view.build.items ?? []).map((item) => ({
          ...item,
          ...resolveItemDescription(
            { kind: item.kind, name: item.name, label: item.label, description: item.description, effect: item.effect ?? null },
            itemCache,
          ),
        })),
      }
    : view.build;
  const levelUpsWithText = levelUps.map((record) => ({
    ...record,
    text: describeChoiceForDisplay({ label: String(record.choiceLabel ?? ''), type: record.choiceType ?? null }, itemCache),
  }));
  const registeredRecords = rawRecords
    .filter((rec) => rec.status === 'registered')
    .sort((a, b) => String(b.registeredAt ?? b.date).localeCompare(String(a.registeredAt ?? a.date)));
  const lastTournamentRegistration = registeredRecords[0]
    ? {
        date: registeredRecords[0].date,
        type: registeredRecords[0].type,
        registeredAt: registeredRecords[0].registeredAt ?? null,
        source: registeredRecords[0].source,
        brute: registeredRecords[0].brute,
      }
    : null;
  return {
    brute: {
      ...view,
      build: buildWithText,
      days,
      fights,
      levelUps: levelUpsWithText,
      levelHistory,
      lastTournamentRegistration,
      tournaments,
      tournamentResults,
      rankInfo,
      rankLadder: rankLadder(),
      rankSteps: ladder,
      todayTournament,
      tournamentInsights,
      journey,
      levelByRank,
      siteBaseUrl: siteBase,
      portraitUrl: view.portrait?.ok ? `/api/brutes/${encodeURIComponent(name)}/portrait` : null,
      stateError,
    },
    settings,
    account: account ? { id: account.id, label: account.label, excluded: account.excluded, session: account.session } : null,
    smart: smartEngineInfo(),
    stateError,
  };
}

// ---------------------------------------------------------------------------
// Utilidades HTTP
// ---------------------------------------------------------------------------

class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

function sendText(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': typeof body === 'string' ? Buffer.byteLength(body) : body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendBuffer(res: ServerResponse, status: number, type: string, body: Buffer, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonObject(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: ApiError): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new ApiError(413, 'body_too_large', 'El cuerpo de la petición es demasiado grande.'));
        // Drenar el resto sin acumularlo para poder responder 413 en vez de cortar el socket.
        req.removeAllListeners('data');
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        settled = true;
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          fail(new ApiError(400, 'invalid_body', 'El cuerpo debe ser un objeto JSON.'));
          return;
        }
        settled = true;
        resolve(parsed as Record<string, unknown>);
      } catch {
        fail(new ApiError(400, 'invalid_json', 'JSON no válido.'));
      }
    });
    req.on('error', () => fail(new ApiError(400, 'body_read_error', 'No se pudo leer el cuerpo de la petición.')));
  });
}

function safeDecode(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function actorOf(session: Session): string {
  return `session:${session.id.slice(0, 6)}`;
}

function secureCookieFor(req: IncomingMessage): boolean {
  if (config.web.cookieSecure === 'always') return true;
  if (config.web.cookieSecure === 'never') return false;
  return isSecureRequest(req, config.web.trustProxy) || config.web.tls.enabled;
}

function parseJsonLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line === undefined) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // No es la línea JSON.
    }
  }
  return null;
}

function runWorker(
  script: string,
  args: string[],
  timeoutMs: number,
  extraEnv: Record<string, string> = {},
): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.join(ROOT, 'dist', 'web', script), ...args],
      { cwd: ROOT, env: { ...envForChild(), ...extraEnv }, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        const data = parseJsonLine(String(stdout ?? ''));
        resolve({ ok: !err && Boolean(data?.ok), data });
      },
    );
  });
}

function runLoginWorker(
  mode: 'login' | 'renew' | 'keepalive',
  accountId: string,
  profileDir: string,
  payload: { username?: string; password?: string },
  timeoutMs = 90_000,
): Promise<{ data: Record<string, unknown> | null; error: string | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'web', 'account-login-worker.js'), mode, accountId], {
      cwd: ROOT,
      env: {
        ...envForChild(),
        USER_DATA_DIR: profileDir,
        ACCOUNTS_FILE: config.accountsFile,
        HEADLESS: 'true',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderrTail = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = `${stdout}${chunk.toString('utf8')}`.slice(-16_000);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-800);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ data: null, error: 'worker_error' });
    });
    child.on('exit', () => {
      clearTimeout(timer);
      const data = parseJsonLine(stdout);
      resolve({ data, error: data ? null : stderrTail.trim().slice(-240) || 'worker_no_output' });
    });
    // Solo las credenciales viajan por stdin; nunca por argumentos ni entorno.
    child.stdin?.end(JSON.stringify(payload));
  });
}

function broadcastLoginStage(accountId: string, stage: string, message: string, extra: Record<string, unknown> = {}): void {
  const payload = { accountId, stage, message, at: new Date().toISOString(), ...extra };
  accountLoginState.last = payload;
  broadcast('account-login', { accountLogin: payload });
}

async function notifyAuthPaused(accountId: string, label: string, state: string, message: string): Promise<void> {
  if (config.dryRun) return;
  try {
    const notifier = new Notifier(config, quietLogger, `account-${accountId}`);
    const level = state === 'challenge' ? 'warning' : 'critical';
    await notifier.notify(level, state === 'challenge' ? 'paused_challenge' : 'paused_auth', `Cuenta «${label}»: ${message}`, {
      accountId,
      state,
    });
  } catch {
    // El webhook no debe bloquear la respuesta del panel.
  }
}

function masterKeyOrNull(): Buffer | null {
  try {
    return loadMasterKey({ key: config.credentials.key, keyFile: config.credentials.keyFile });
  } catch {
    return null;
  }
}

interface LoginFlowResult {
  ok: boolean;
  outcome: string;
  state: string;
  message: string;
  sync: Record<string, unknown> | null;
  credentialsStored: boolean;
}

/** Ejecuta intento de login/renovación con Playwright, sincroniza si va bien y guarda credenciales si se pidió. */
async function performAccountLogin(args: {
  accountId: string;
  label: string;
  profileDir: string;
  username: string;
  password: string;
  saveCredentials: boolean;
  mode: 'login' | 'renew';
  actor: string;
  ip: string;
}): Promise<LoginFlowResult> {
  const { accountId, label, profileDir, username, mode } = args;
  let password = args.password;
  broadcastLoginStage(accountId, 'connecting', 'Conectando con EternalTwin…');
  const worker = await runLoginWorker(mode, accountId, profileDir, password ? { username, password } : {});
  password = '';
  broadcastLoginStage(accountId, 'verifying', 'Verificando la sesión…');
  const data = worker.data ?? {};
  const outcome = typeof data.outcome === 'string' ? data.outcome : 'unknown';
  const message = redactSecretText(
    typeof data.message === 'string'
      ? data.message
      : worker.error
        ? `No se pudo ejecutar el intento de login: ${worker.error}`
        : 'Resultado desconocido.',
    [args.password],
  ).slice(0, 400);
  const accountsData = currentAccounts();
  if (!accountsData.accounts[accountId]) {
    return { ok: false, outcome, state: 'error', message, sync: null, credentialsStored: false };
  }
  if (outcome === 'authenticated') {
    const now = new Date();
    updateAccountSession(accountsData, accountId, 'active', null, now, {
      lastLoginAt: now.toISOString(),
      nextKeepaliveAt: planNextKeepalive(now),
    });
    writeAccounts(config.accountsFile, accountsData);
    broadcastLoginStage(accountId, 'syncing', 'Sincronizando brutos…');
    const sync = await runWorker('account-worker.js', ['sync', accountId], 180_000, {
      USER_DATA_DIR: profileDir,
      HEADLESS: 'true',
      ACCOUNTS_FILE: config.accountsFile,
    });
    let stored = credentialStore.has(accountId);
    if (args.saveCredentials && args.password) {
      const key = masterKeyOrNull();
      if (key) {
        try {
          credentialStore.save(accountId, args.password, key);
          stored = true;
        } catch {
          stored = credentialStore.has(accountId);
        }
      }
    }
    const syncOk = Boolean(sync.data?.ok);
    const finalMessage = syncOk
      ? 'Sesión iniciada y brutos sincronizados.'
      : `${message} La sincronización falló: ${String(sync.data?.message ?? 'error')}`;
    audit.append({
      action: mode === 'login' ? 'account.login' : 'account.renew',
      actor: args.actor,
      ip: args.ip,
      target: accountId,
      result: 'ok',
      detail: 'authenticated',
    });
    broadcastLoginStage(accountId, syncOk ? 'done' : 'error', finalMessage, { ok: syncOk, outcome });
    broadcast('overview', buildOverview());
    return { ok: true, outcome, state: 'active', message: finalMessage, sync: sync.data ?? null, credentialsStored: stored };
  }
  const sessionState =
    outcome === 'challenge'
      ? 'challenge'
      : outcome === 'site_unavailable' || outcome === 'unknown' || outcome === 'timeout'
        ? 'error'
        : 'expired';
  const now = new Date();
  updateAccountSession(accountsData, accountId, sessionState, message, now, {
    nextKeepaliveAt: sessionState === 'challenge' ? (accountsData.accounts[accountId].session.nextKeepaliveAt ?? null) : null,
  });
  writeAccounts(config.accountsFile, accountsData);
  audit.append({
    action: mode === 'login' ? 'account.login' : 'account.renew',
    actor: args.actor,
    ip: args.ip,
    target: accountId,
    result: 'error',
    detail: outcome,
  });
  broadcastLoginStage(accountId, 'error', message, { ok: false, outcome, state: sessionState });
  broadcast('overview', buildOverview());
  if (outcome === 'challenge') await notifyAuthPaused(accountId, label, 'challenge', message);
  return { ok: false, outcome, state: sessionState, message, sync: null, credentialsStored: credentialStore.has(accountId) };
}

function accountLoginBusy(res: ServerResponse, accountId?: string): boolean {
  if (accountLoginState.running) {
    sendJson(res, 409, { error: 'login_in_progress', message: 'Ya hay un login o renovación en curso. Espera a que termine.' });
    return true;
  }
  if (guidedLogin && !guidedLogin.terminal) {
    sendJson(res, 409, { error: 'login_in_progress', message: 'Hay un login asistido en curso. Termínalo antes de continuar.' });
    return true;
  }
  if (jobQueue.active() || readLock().active) {
    sendJson(res, 409, {
      error: 'bot_busy',
      message: 'El bot está en ejecución o el lockfile está ocupado. Espera y vuelve a intentarlo.',
    });
    return true;
  }
  void accountId;
  return false;
}

function assetAccountUsername(account: AccountRecord, username: string): boolean {
  if (account.username === username) return false;
  account.username = username;
  return true;
}

async function finishRenewFailed(
  res: ServerResponse,
  id: string,
  label: string,
  state: 'expired' | 'error',
  message: string,
  error: string,
): Promise<void> {
  const now = new Date();
  const fresh = currentAccounts();
  if (fresh.accounts[id]) {
    updateAccountSession(fresh, id, state, message, now, { nextKeepaliveAt: null });
    writeAccounts(config.accountsFile, fresh);
  }
  broadcastLoginStage(id, 'error', message, { ok: false, outcome: error, state });
  broadcast('overview', buildOverview());
  await notifyAuthPaused(id, label, state, message);
  sendJson(res, error === 'site_unavailable' ? 503 : 422, { ok: false, error, outcome: error, state, message });
}

async function runScheduledKeepalive(): Promise<void> {
  if (!config.keepalive.enabled) return;
  if (accountLoginState.running || (guidedLogin && !guidedLogin.terminal) || jobQueue.active() || readLock().active) return;
  // Dentro de la ventana horaria configurada (comparación simple en hora local del servidor).
  const now = new Date();
  const hour = now.getHours();
  const startHour = Number((config.timeWindowStart || '00:00').slice(0, 2));
  const endHour = Number((config.timeWindowEnd || '23:59').slice(0, 2));
  const inWindow = startHour <= endHour ? hour >= startHour && hour <= endHour : hour >= startHour || hour <= endHour;
  if (!inWindow) return;
  const accountsData = currentAccounts();
  const due = sortedAccounts(accountsData).find(
    (account) =>
      !account.excluded &&
      account.session.state === 'active' &&
      account.session.nextKeepaliveAt !== null &&
      Date.parse(account.session.nextKeepaliveAt ?? '') <= now.getTime(),
  );
  if (!due) return;
  accountLoginState.running = due.id;
  try {
    const id = due.id;
    const profileDir = resolveProfileDir(due.profileDir, ROOT);
    broadcastLoginStage(id, 'connecting', 'Comprobación ligera programada de la sesión…');
    const result = await runLoginWorker('keepalive', id, profileDir, {});
    const outcome = typeof result.data?.outcome === 'string' ? result.data.outcome : 'unknown';
    const at = new Date();
    const fresh = currentAccounts();
    if (!fresh.accounts[id]) return;
    if (outcome === 'authenticated') {
      updateAccountSession(fresh, id, 'active', null, at, { nextKeepaliveAt: planNextKeepalive(at) });
      writeAccounts(config.accountsFile, fresh);
      audit.append({ action: 'account.keepalive', actor: 'scheduler', ip: '-', target: id, result: 'ok', detail: 'sesi\u00f3n activa' });
      broadcastLoginStage(id, 'done', 'La sesión sigue activa.', { ok: true, outcome });
    } else if (outcome === 'challenge') {
      const message = 'El sitio pide captcha o 2FA. Completa el login asistido; no se evade.';
      updateAccountSession(fresh, id, 'challenge', message, at);
      writeAccounts(config.accountsFile, fresh);
      audit.append({ action: 'account.keepalive', actor: 'scheduler', ip: '-', target: id, result: 'error', detail: 'challenge' });
      broadcastLoginStage(id, 'error', message, { ok: false, outcome, state: 'challenge' });
      await notifyAuthPaused(id, due.label, 'challenge', message);
    } else {
      const message = 'La sesión caducó. Renueva desde el panel o introduce las credenciales de nuevo.';
      updateAccountSession(fresh, id, 'expired', message, at, { nextKeepaliveAt: null });
      writeAccounts(config.accountsFile, fresh);
      audit.append({ action: 'account.keepalive', actor: 'scheduler', ip: '-', target: id, result: 'error', detail: outcome });
      broadcastLoginStage(id, 'error', message, { ok: false, outcome, state: 'expired' });
      await notifyAuthPaused(id, due.label, 'expired', message);
    }
    broadcast('overview', buildOverview());
  } finally {
    accountLoginState.running = null;
  }
}

function sendAccountsError(res: ServerResponse, err: unknown): void {
  if (err instanceof AccountsError) {
    const status = err.code === 'unknown_account' ? 404 : 400;
    sendJson(res, status, { error: err.code, message: accountsErrorMessage(err.code) });
    return;
  }
  throw err;
}

function rateLimited(res: ServerResponse, result: ReturnType<FixedWindowLimiter['check']>, message: string): void {
  sendJson(res, 429, { error: 'rate_limited', message, retryAfterSeconds: result.retryAfterSeconds }, rateLimitHeaders(result));
}

// ---------------------------------------------------------------------------
// Rutas API
// ---------------------------------------------------------------------------

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const pathname = url.pathname;
  const ip = clientIp(req, config.web.trustProxy);

  // --- Público ---
  if (pathname === '/api/health' && method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      status: 'ok',
      service: 'labruta-web',
      version: VERSION,
      time: new Date().toISOString(),
      uptimeSeconds: Math.round((Date.now() - STARTED_AT_MS) / 1000),
    });
    return;
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!sameOriginRequest(req, config.web.publicOrigin)) {
      sendJson(res, 403, { error: 'bad_origin', message: 'Origen no permitido.' });
      return;
    }
    const limited = apiLimiter.check(ip);
    if (!limited.allowed) {
      rateLimited(res, limited, 'Demasiadas peticiones. Espera un momento.');
      return;
    }
    const body = await readJsonObject(req, 8 * 1024);
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const remember = body.remember === true;
    const result = auth.login(token, remember, ip);
    if (result.ok) {
      audit.append({
        action: 'auth.login',
        actor: actorOf(result.session),
        ip,
        result: 'ok',
        detail: remember ? 'recordarme' : 'sesión de navegador',
      });
      sendJson(
        res,
        200,
        {
          ok: true,
          csrfToken: result.session.csrfToken,
          expiresAt: new Date(result.session.expiresAtMs).toISOString(),
          remember: result.session.remember,
          version: VERSION,
        },
        { 'Set-Cookie': auth.sessionCookie(result.session, secureCookieFor(req)) },
      );
      return;
    }
    if (result.code === 'locked') {
      audit.append({ action: 'auth.login', actor: 'anonymous', ip, result: 'denied', detail: 'bloqueo temporal' });
      sendJson(
        res,
        429,
        {
          error: 'locked',
          message: `Demasiados intentos fallidos. Vuelve a intentarlo en ${result.retryAfterSeconds} s.`,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        { 'Retry-After': String(result.retryAfterSeconds) },
      );
      return;
    }
    audit.append({
      action: 'auth.login',
      actor: 'anonymous',
      ip,
      result: 'denied',
      detail: `token inválido; intentos restantes ${result.remainingAttempts}`,
    });
    sendJson(res, 401, {
      error: 'invalid_token',
      message:
        result.remainingAttempts > 0
          ? `Token inválido. Te quedan ${result.remainingAttempts} intento(s) antes del bloqueo temporal.`
          : 'Token inválido.',
      remainingAttempts: result.remainingAttempts,
    });
    return;
  }

  if (pathname === '/api/auth/session' && method === 'GET') {
    const session = auth.authenticate(req.headers.cookie);
    if (!session) {
      sendJson(res, 200, { authenticated: false, version: VERSION });
      return;
    }
    sendJson(res, 200, {
      authenticated: true,
      version: VERSION,
      csrfToken: session.csrfToken,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      expiresInSeconds: auth.expiresInSeconds(session),
      remember: session.remember,
      actor: actorOf(session),
    });
    return;
  }

  if (pathname === '/metrics' && method === 'GET') {
    const bearer =
      typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '';
    const session = auth.authenticate(req.headers.cookie);
    if (!session && !safeEqualText(bearer, adminToken)) {
      sendJson(res, 401, { error: 'unauthorized', message: 'Sesión o token Bearer requerido.' });
      return;
    }
    const { state } = readStateFile();
    const brutes = allBruteViews(state);
    const accountsData = currentAccounts();
    const accountStates: Record<string, number> = {};
    for (const account of Object.values(accountsData.accounts)) {
      accountStates[account.session.state] = (accountStates[account.session.state] ?? 0) + 1;
    }
    const lock = readLock();
    const text = renderMetrics({
      version: VERSION,
      startedAtMs: STARTED_AT_MS,
      lockActive: lock.active,
      jobActive: Boolean(jobQueue.active()),
      jobsQueued: jobQueue.pendingCount(),
      jobs: jobQueue.list(),
      brutes: brutes.length,
      fights: brutes.reduce((acc, brute) => acc + brute.totalFights, 0),
      wins: brutes.reduce((acc, brute) => acc + brute.wins, 0),
      losses: brutes.reduce((acc, brute) => acc + brute.losses, 0),
      xp: brutes.reduce((acc, brute) => acc + brute.xpGained, 0),
      levelUps: brutes.reduce((acc, brute) => acc + brute.levelUpsCompleted, 0),
      tournaments: brutes.reduce((acc, brute) => acc + brute.tournamentRegistrations, 0),
      accounts: accountStates,
      sessionsActive: auth.activeCount(),
    });
    sendText(res, 200, 'text/plain; version=0.0.4; charset=utf-8', text);
    return;
  }

  // --- Autenticación de sesión + CSRF ---
  const session = auth.authenticate(req.headers.cookie);
  if (!session) {
    sendJson(res, 401, { error: 'unauthorized', message: 'Sesión no válida o caducada. Vuelve a entrar.' });
    return;
  }
  const actor = actorOf(session);
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (isMutation && !auth.csrfMatches(session, req.headers['x-csrf-token'])) {
    audit.append({ action: 'auth.csrf', actor, ip, result: 'denied', detail: `${method} ${pathname}` });
    sendJson(res, 403, { error: 'csrf_failed', message: 'Token CSRF ausente o no válido. Recarga la página.' });
    return;
  }
  const apiLimited = apiLimiter.check(ip);
  if (!apiLimited.allowed) {
    rateLimited(res, apiLimited, 'Demasiadas peticiones. Espera un momento.');
    return;
  }
  const heavyPattern =
    /^\/api\/(run|backup|webhook\/test|scheduler|auth\/rotate-token|jobs\/[^/]+\/retry|accounts\/[^/]+\/(sync|login\/start|login\/action|settings|tournament\/register)|brutes\/[^/]+\/(levelup-options|levelup-choose|settings|tournament\/register|tournaments\/sync)|tournaments\/register-bulk)/;
  if (isMutation && heavyPattern.test(pathname)) {
    const heavy = heavyLimiter.check(`session:${session.id}`);
    if (!heavy.allowed) {
      rateLimited(res, heavy, 'Demasiadas operaciones seguidas. Espera unos segundos.');
      return;
    }
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    auth.destroy(session.id);
    closeSseForSession(session.id);
    for (const client of [...liveClients.values()]) {
      if (client.sessionId === session.id) closeLiveClient(client.id);
    }
    audit.append({ action: 'auth.logout', actor, ip, result: 'ok' });
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie(secureCookieFor(req)) });
    return;
  }

  if (pathname === '/api/auth/rotate-token' && method === 'POST') {
    const newToken = randomBytes(24).toString('hex');
    updateEnvFile({ WEB_ADMIN_TOKEN: newToken });
    adminToken = newToken;
    const rotated = auth.rotateToken(newToken, session);
    // Los identificadores de sesión cambian: cerrar streams de todas las sesiones antiguas.
    closeAllSse();
    for (const client of [...liveClients.values()]) closeLiveClient(client.id);
    audit.append({ action: 'auth.rotate_token', actor, ip, result: 'ok', detail: 'token rotado; resto de sesiones cerradas' });
    sendJson(
      res,
      200,
      {
        ok: true,
        token: newToken,
        csrfToken: rotated?.csrfToken ?? session.csrfToken,
        message: 'Token rotado. Guárdalo ahora: no se volverá a mostrar. Las demás sesiones se han cerrado.',
      },
      { 'Set-Cookie': auth.sessionCookie(rotated ?? session, secureCookieFor(req)) },
    );
    return;
  }

  // --- Actividad en vivo y repeticiones de combate ---
  if (pathname === '/api/stream' && method === 'GET') {
    if (liveClients.size >= config.stream.maxClients) {
      sendJson(res, 429, {
        error: 'too_many_connections',
        message: 'Demasiadas conexiones en vivo. Cierra alguna pestaña o espera.',
      });
      return;
    }
    const headerLast = req.headers['last-event-id'];
    const headerValue = Array.isArray(headerLast) ? (headerLast[0] ?? '') : (headerLast ?? '');
    const lastRaw = headerValue.trim() !== '' ? headerValue.trim() : (url.searchParams.get('lastEventId') ?? '');
    const lastSeq = /^\d{1,12}$/.test(lastRaw) ? Number.parseInt(lastRaw, 10) : null;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const client: LiveClient = {
      id: (liveClientSeq += 1),
      res,
      sessionId: session.id,
      heartbeat: setInterval(() => undefined, 2_147_483_647),
    };
    clearInterval(client.heartbeat);
    client.heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        closeLiveClient(client.id);
      }
    }, config.stream.heartbeatMs);
    client.heartbeat.unref?.();
    liveClients.set(client.id, client);
    res.write('retry: 2000\n\n');
    const hello = (event: string, data: unknown, id?: number): string =>
      `${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    try {
      res.write(
        hello('hello', {
          seq: eventHub.lastSeq,
          time: new Date().toISOString(),
          intervalMs: config.stream.heartbeatMs,
          maxClients: config.stream.maxClients,
        }),
      );
      if (lastSeq !== null && eventHub.canResume(lastSeq)) {
        // Reanudación exacta: solo los eventos perdidos tras Last-Event-ID.
        for (const entry of eventHub.since(lastSeq)) {
          liveWrite(client, liveFrame(entry));
        }
      } else {
        // Primera conexión (o buffer reiniciado): snapshot completo del estado.
        liveWrite(client, hello('snapshot', liveTracker.snapshot(), eventHub.lastSeq));
      }
    } catch {
      closeLiveClient(client.id);
      return;
    }
    req.on('close', () => closeLiveClient(client.id));
    req.on('error', () => closeLiveClient(client.id));
    return;
  }

  if (pathname === '/api/live' && method === 'GET') {
    sendJson(res, 200, { ok: true, ...liveTracker.snapshot() });
    return;
  }

  if (pathname === '/api/fights' && method === 'GET') {
    const raw: Record<string, string> = {};
    for (const key of ['brute', 'result', 'from', 'to', 'page', 'pageSize'] as const) {
      const value = url.searchParams.get(key);
      if (value !== null && value.trim() !== '') raw[key] = value.trim();
    }
    const parsed = fightListQuerySchema.safeParse(raw);
    if (!parsed.success) {
      sendJson(res, 400, { error: 'invalid_query', message: 'Filtros de peleas no válidos.' });
      return;
    }
    const list = fightStore.list({
      brute: parsed.data.brute ?? null,
      result: parsed.data.result === 'all' ? null : (parsed.data.result ?? null),
      from: parsed.data.from ?? null,
      to: parsed.data.to ?? null,
      page: parsed.data.page ?? 1,
      pageSize: parsed.data.pageSize ?? 10,
    });
    sendJson(res, 200, {
      ok: true,
      ...list,
      retention: { days: config.fightReplay.retentionDays, maxMb: config.fightReplay.maxMb },
    });
    return;
  }

  const fightMatch = /^\/api\/fights\/([^/]+)$/.exec(pathname);
  if (fightMatch && method === 'GET') {
    const fightId = safeDecode(fightMatch[1]);
    if (!fightId || !/^[A-Za-z0-9_-]{1,120}$/.test(fightId)) {
      sendJson(res, 400, { error: 'invalid_fight_id', message: 'Identificador de combate no válido.' });
      return;
    }
    const fight = fightStore.get(fightId);
    if (!fight) {
      sendJson(res, 404, { error: 'not_found', message: 'Ese combate no está guardado o caducó por retención.' });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      fight,
      replay: buildReplay(fight),
      recording: replayQueue.view(fight.id),
      siteUrl: `https://mybrute.eternaltwin.org/${encodeURIComponent(fight.brute)}/fight/${encodeURIComponent(fight.id)}`,
    });
    return;
  }

  // --- Grabación del render real de la pelea: pedir, ver (Range) y miniatura ---
  const replayMatch = /^\/api\/fights\/([^/]+)\/(recording|video|poster)$/.exec(pathname);
  if (replayMatch) {
    const fightId = safeDecode(replayMatch[1]);
    const action = replayMatch[2];
    if (!fightId || !/^[A-Za-z0-9_-]{1,120}$/.test(fightId)) {
      sendJson(res, 400, { error: 'invalid_fight_id', message: 'Identificador de combate no válido.' });
      return;
    }
    if (action === 'recording' && method === 'POST') {
      if (!sameOriginRequest(req, config.web.publicOrigin)) {
        sendJson(res, 403, { error: 'bad_origin', message: 'Origen no permitido.' });
        return;
      }
      const limited = heavyLimiter.check(`session:${session.id}`);
      if (!limited.allowed) {
        rateLimited(res, limited, 'Demasiadas operaciones seguidas. Espera unos segundos.');
        return;
      }
      const fight = fightStore.get(fightId);
      if (!fight) {
        sendJson(res, 404, { error: 'not_found', message: 'Ese combate no está guardado o caducó por retención.' });
        return;
      }
      const enqueued = replayQueue.enqueue({
        id: fight.id,
        brute: fight.brute,
        opponent: fight.opponent ?? null,
        outcome: fight.outcome,
        date: fight.date ?? null,
      });
      if (!enqueued.ok) {
        const status = enqueued.code === 'disabled' ? 409 : 400;
        sendJson(res, status, { error: enqueued.code ?? 'replay_error', message: enqueued.message ?? 'No se pudo encolar la grabación.' });
        return;
      }
      audit.append({
        action: 'fight.recording.request',
        actor,
        ip,
        target: fight.id,
        result: 'ok',
        detail: enqueued.view.status,
      });
      sendJson(res, 202, { ok: true, recording: enqueued.view });
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Método no permitido.' });
      return;
    }
    const meta = replayStore.getMeta(fightId);
    if (!meta) {
      sendJson(res, 404, { error: 'not_found', message: 'Este combate todavía no tiene grabación.' });
      return;
    }
    if (action === 'poster') {
      const posterFile = replayStore.posterPath(fightId);
      if (!posterFile || !existsSync(posterFile)) {
        sendJson(res, 404, { error: 'not_found', message: 'Sin miniatura para esta grabación.' });
        return;
      }
      sendBuffer(res, 200, 'image/jpeg', readFileSync(posterFile), { 'Cache-Control': 'private, no-store' });
      return;
    }
    const videoFile = replayStore.videoPath(fightId);
    if (!videoFile || !existsSync(videoFile)) {
      sendJson(res, 404, { error: 'not_found', message: 'No se encontró el archivo de la grabación.' });
      return;
    }
    streamReplayVideo(req, res, videoFile, fightId, url.searchParams.get('download') === '1');
    return;
  }

  if (pathname === '/api/events' && method === 'GET') {
    if (sseClients.size >= 20) {
      sendJson(res, 429, { error: 'too_many_connections', message: 'Demasiadas conexiones en vivo.' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const client: SseClient = { id: (sseSeq += 1), res, sessionId: session.id };
    sseClients.set(client.id, client);
    res.write('retry: 3000\n\n');
    // Reanudación: si el cliente envía Last-Event-ID y el buffer lo cubre, solo eventos perdidos.
    const lastHeader = req.headers['last-event-id'];
    const lastValue = (Array.isArray(lastHeader) ? lastHeader[0] : lastHeader) ?? url.searchParams.get('lastEventId') ?? '';
    const resumeFrom = /^\d{1,12}$/.test(String(lastValue).trim()) ? Number.parseInt(String(lastValue).trim(), 10) : null;
    let resumed = false;
    if (resumeFrom !== null && resumeFrom <= sseEventSeq) {
      const oldest = sseEventLog[0]?.seq ?? sseEventSeq + 1;
      if (resumeFrom + 1 >= oldest) {
        const missed = sseEventLog.filter((entry) => entry.seq > resumeFrom);
        res.write(': reanudado\n\n');
        for (const entry of missed) res.write(entry.frame);
        resumed = true;
      }
    }
    if (!resumed) {
      res.write(rawSseFrame('hello', { version: VERSION, time: new Date().toISOString(), seq: sseEventSeq }, sseEventSeq));
      res.write(rawSseFrame('overview', buildOverview(), sseEventSeq));
      res.write(rawSseFrame('jobs', jobsView(), sseEventSeq));
      res.write(rawSseFrame('logs', readLogs({ level: null, event: null, q: null, limit: 150 }), sseEventSeq));
      res.write(rawSseFrame('login', { login: loginView() }, sseEventSeq));
    }
    const heartbeat = setInterval(() => {
      if (!auth.hasSession(client.sessionId)) {
        clearInterval(heartbeat);
        closeSseClient(client);
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(client.id);
      }
    }, 20_000);
    heartbeat.unref?.();
    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(client.id);
    });
    return;
  }

  if (pathname === '/api/ui-prefs' && method === 'GET') {
    sendJson(res, 200, readUiPrefs());
    return;
  }

  if (pathname === '/api/ui-prefs' && method === 'POST') {
    const body = await readJsonObject(req, 4 * 1024);
    if (body.mode !== 'normal' && body.mode !== 'advanced') {
      sendJson(res, 400, { error: 'invalid_mode', message: 'Modo de interfaz no válido.' });
      return;
    }
    writeUiPrefs(body.mode);
    audit.append({ action: 'ui_prefs.update', actor, ip, target: 'ui-prefs.json', result: 'ok', detail: `mode=${body.mode}` });
    sendJson(res, 200, { ok: true, ...readUiPrefs() });
    return;
  }

  if (pathname === '/api/meta' && method === 'GET') {
    sendJson(res, 200, {
      strategies: STRATEGY_OR_INHERIT,
      strategyMeta: LEVEL_UP_STRATEGY_META,
      automationSteps: AUTOMATION_STEPS,
      automationFlow: AUTOMATION_FLOW,
      freshness: { syncTtlSeconds: effectiveSettings().syncTtlSeconds, tournamentSyncTtlSeconds: effectiveSettings().tournamentSyncTtlSeconds },
    });
    return;
  }

  if (pathname === '/api/overview' && method === 'GET') {
    sendJson(res, 200, buildOverview());
    return;
  }

  if (pathname === '/api/brutes' && method === 'GET') {
    const { state, error: stateError } = readStateFile();
    const brutes = allBruteViews(state);
    const history = brutes
      .flatMap((brute) => brute.levelUps.map((record) => ({ brute: brute.name, ...record })))
      .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
    const globalSettings = effectiveSettings();
    const accountsData = currentAccounts();
    sendJson(res, 200, {
      brutes: brutes.map((brute) => ({
        ...brute,
        settings: effectiveBruteSettings(accountsData, brute.name, globalSettings.levelUpStrategy),
      })),
      history,
      settings: globalSettings,
      pendingBrutes: brutes.filter((brute) => brute.levelUpPending).map((brute) => brute.name),
      stateError,
    });
    return;
  }

  if (pathname === '/api/tournaments' && method === 'GET') {
    const { state, error: stateError } = readStateFile();
    const brutes = allBruteViews(state);
    const records = (state.tournaments ?? []) as TournamentResultRecord[];
    const rows: Array<{
      date: string;
      brute: string;
      registered: boolean;
      registeredAt: string | null;
      attempted: number;
      failed: number;
    }> = [];
    for (const [name, brute] of Object.entries(state.brutes ?? {})) {
      for (const [date, day] of Object.entries(brute.days ?? {})) {
        if ((day.tournamentAttempted ?? 0) <= 0 && !day.tournamentRegistered && (day.tournamentFailed ?? 0) <= 0) continue;
        rows.push({
          brute: name,
          date: day.date ?? date,
          registered: Boolean(day.tournamentRegistered),
          registeredAt: day.tournamentRegisteredAt ?? null,
          attempted: day.tournamentAttempted ?? 0,
          failed: day.tournamentFailed ?? 0,
        });
      }
    }
    rows.sort((a, b) => b.date.localeCompare(a.date) || a.brute.localeCompare(b.brute));
    const latestDate = rows.reduce((max, row) => (row.date > max ? row.date : max), '');
    const latestRows = rows.filter((row) => row.date === latestDate);
    const latestRegistered = new Set(latestRows.filter((row) => row.registered).map((row) => row.brute)).size;
    const pendingLatest = brutes.filter(
      (brute) => brute.latestDayDate === latestDate && brute.tournamentRegistrations === 0 && !brute.tournamentRegisteredToday,
    ).length;
    const todayUtc = new Date().toISOString().slice(0, 10);
    const tomorrowUtc = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const globalSettings = effectiveSettings();
    const accountsData = currentAccounts();
    const siteBase = config.baseUrl.replace(/\/+$/, '');
    const absoluteSiteUrl = (href: string | null): string | null => {
      if (!href) return null;
      if (/^https?:\/\//i.test(href)) return href;
      return href.startsWith('/') ? `${siteBase}${href}` : null;
    };
    const today = brutes.map((brute) => {
      const bruteRecords = records.filter((rec) => rec.brute === brute.name);
      const result = [...bruteRecords]
        .filter((rec) => rec.date === todayUtc)
        .sort((a, b) => Number(b.verified) - Number(a.verified))[0];
      const registration = [...bruteRecords]
        .filter((rec) => rec.status === 'registered' && (rec.date === tomorrowUtc || rec.registeredAt !== null))
        .sort((a, b) => (b.registeredAt ?? '').localeCompare(a.registeredAt ?? ''))[0];
      const settings = effectiveBruteSettings(accountsData, brute.name, globalSettings.levelUpStrategy);
      const state = tournamentToday({
        records: bruteRecords,
        prompt: brute.tournamentPrompt,
        todayUtc,
        excluded: settings.excluded,
        historyRead: Boolean(brute.tournamentsReadAt),
      });
      const lastCompleted = [...bruteRecords]
        .filter((r) => r.outcome === 'winner' || r.outcome === 'eliminated')
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      return {
        brute: brute.name,
        level: brute.level,
        rank: brute.rank,
        excluded: settings.excluded,
        registeredForNext: state.state === 'registered' || state.state === 'in_progress' || brute.tournamentRegisteredToday,
        nextDate: state.nextDate ?? (brute.tournamentRegisteredToday ? tomorrowUtc : null),
        registeredAt: state.registeredAt ?? registration?.registeredAt ?? null,
        todayResult: result
          ? {
              date: result.date,
              type: result.type,
              outcome: result.outcome,
              place: result.place,
              wins: result.wins,
              verified: result.verified,
            }
          : null,
        todayState: state.state,
        todayLabel: state.label,
        todayDetail: state.detail,
        todayTone: state.tone,
        canRegister: state.canRegister,
        lastRound: lastCompleted
          ? {
              date: lastCompleted.date,
              type: lastCompleted.type,
              outcome: lastCompleted.outcome,
              roundReached: lastCompleted.roundReached,
              place: lastCompleted.place,
              verified: lastCompleted.verified,
            }
          : null,
      };
    });
    const decoratedRecords = records.map((rec) => ({ ...rec, url: absoluteSiteUrl(rec.url ?? null) }));
    sendJson(res, 200, {
      rows,
      records: decoratedRecords,
      siteBaseUrl: siteBase,
      summary: {
        totalRegistrations: brutes.reduce((acc, brute) => acc + brute.tournamentRegistrations, 0),
        latestDate,
        latestRegistered,
        latestPending: pendingLatest,
        lastReadAt: records.reduce((max, rec) => (rec.readAt > max ? rec.readAt : max), ''),
        byBrute: summarizeByBrute(records),
        series: tournamentSeries(records),
        today,
        todayDate: todayUtc,
        bulkEligible: today.filter((t) => t.canRegister && !t.excluded).map((t) => t.brute),
        rules: {
          dailyRounds: 6,
          dailyParticipants: 64,
          dailyRewardGold: 100,
          dailyRewardXp: 1,
          globalStartHourUtc: 6,
          globalRewardGold: 150,
          globalRewardXp: 1,
        },
        brutes: brutes.map((brute) => {
          const settings = effectiveBruteSettings(accountsData, brute.name, globalSettings.levelUpStrategy);
          const entry = today.find((t) => t.brute === brute.name);
          return {
            name: brute.name,
            level: brute.level,
            rank: brute.rank,
            excluded: settings.excluded,
            registeredToday: brute.tournamentRegisteredToday,
            latestDayDate: brute.latestDayDate,
            registrations: brute.tournamentRegistrations,
            todayState: entry?.todayState ?? 'unread',
            todayLabel: entry?.todayLabel ?? 'Sin leer todavía',
            canRegister: Boolean(entry?.canRegister),
            lastRound: entry?.lastRound ?? null,
          };
        }),
      },
      stateError,
    });
    return;
  }

  if (pathname === '/api/ranks' && method === 'GET') {
    const { state, error: stateError } = readStateFile();
    const brutes = allBruteViews(state);
    const timeline = brutes
      .flatMap((brute) => brute.rankHistory.map((change) => ({ brute: brute.name, ...change })))
      .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
    sendJson(res, 200, {
      ladder: rankLadder(),
      brutes: brutes.map((brute) => ({
        name: brute.name,
        level: brute.level,
        rank: brute.rank,
        ascensions: brute.ascensions,
        progress: brute.rank !== null ? rankProgress(brute.rank, brute.ascensions) : null,
        history: brute.rankHistory,
      })),
      timeline,
      rules: {
        rankCount: 12,
        baseRanking: 11,
        maxRanking: 0,
        winsFormula: '12 - ranking; en el rango 0 (ascender): 12 + ascensiones',
        levelResetOnRankUp: true,
        source: 'Zenoo/labrute core/src/brute/getWinsNeededToRankUp.ts y server/src/utils/brute/resetBrute.ts',
      },
      stateError,
    });
    return;
  }

  const bruteDetailMatch = /^\/api\/brutes\/([^/]+)$/.exec(pathname);
  if (bruteDetailMatch && method === 'GET') {
    const brute = safeDecode(bruteDetailMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    const detail = buildBruteDetail(brute);
    if (!detail) {
      sendJson(res, 404, { error: 'brute_not_found', message: 'El bruto no está en state.json.' });
      return;
    }
    // Refresco perezoso: si el dato supera su TTL, se pide en segundo plano (SSE avisará).
    maybeRefreshOnOpen(brute);
    sendJson(res, 200, { ...detail, freshness: freshnessMeta() });
    return;
  }

  // Sincronizar un bruto: lee su celda + /destiny, actualiza la ficha y captura el personaje.
  const bruteSyncMatch = /^\/api\/brutes\/([^/]+)\/sync$/.exec(pathname);
  if (bruteSyncMatch && method === 'POST') {
    const brute = safeDecode(bruteSyncMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine y reintenta.' });
      return;
    }
    const result = await runWorker('portrait-worker.js', [brute], 180_000);
    const data = result.data ?? { ok: false, captured: false, error: 'worker_failed', message: 'El worker de sincronización no devolvió resultado.' };
    audit.append({
      action: 'brute.sync',
      actor,
      ip,
      target: brute,
      result: data.ok === false ? 'error' : 'ok',
      detail: String(data.reason ?? data.error ?? 'ok').slice(0, 120),
    });
    broadcast('overview', buildOverview());
    sendJson(res, 200, data);
    return;
  }

  const portraitMatch = /^\/api\/brutes\/([^/]+)\/portrait$/.exec(pathname);
  if (portraitMatch && method === 'GET') {
    const brute = safeDecode(portraitMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    const file = path.join(DATA_DIR, 'portraits', `${brute}.png`);
    if (!existsSync(file)) {
      const { state } = readStateFile();
      sendJson(res, 404, {
        error: 'portrait_not_captured',
        message: 'Todavía no hay una captura del personaje para este bruto.',
        reason: state.brutes?.[brute]?.portrait?.reason ?? null,
      });
      return;
    }
    try {
      const stats = statSync(file);
      if (!stats.isFile() || stats.size > 2 * 1024 * 1024) {
        sendJson(res, 404, { error: 'portrait_not_captured', message: 'La captura no es válida.' });
        return;
      }
      const buffer = readFileSync(file);
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': buffer.length,
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(buffer);
    } catch {
      sendJson(res, 404, { error: 'portrait_not_captured', message: 'No se pudo leer la captura.' });
    }
    return;
  }

  if (portraitMatch && method === 'POST') {
    const brute = safeDecode(portraitMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine.' });
      return;
    }
    const result = await runWorker('portrait-worker.js', [brute], 120_000);
    const data = result.data ?? { ok: false, captured: false, error: 'worker_failed', fallback: 'avatar_generic' };
    audit.append({
      action: 'brute.portrait.capture',
      actor,
      ip,
      target: brute,
      result: data.captured ? 'ok' : 'error',
      detail: String(data.reason ?? data.error ?? '').slice(0, 120),
    });
    broadcast('overview', buildOverview());
    sendJson(res, 200, data);
    return;
  }

  // --- Torneos y rango del bruto: sincronizar historial / inscribir / inscripción masiva ---
  const pushPanelLive = (event: Record<string, unknown>): void => {
    try {
      ingestLiveEvent({ runId: 'panel', brute: null, account: null, ts: new Date().toISOString(), ...event } as unknown as LiveEvent);
    } catch {
      // Los eventos en vivo nunca bloquean la operación pedida.
    }
  };
  const pushRankChangeLive = (brute: string, rankChange: Record<string, unknown> | null): void => {
    if (!rankChange) return;
    pushPanelLive({ type: 'rank_changed', brute, data: rankChange });
  };

  const tournamentSyncMatch = /^\/api\/brutes\/([^/]+)\/tournaments\/sync$/.exec(pathname);
  if (tournamentSyncMatch && method === 'POST') {
    const brute = safeDecode(tournamentSyncMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine y reintenta.' });
      return;
    }
    const result = await runWorker('tournament-worker.js', ['sync', brute], 180_000);
    const data = result.data ?? { ok: false, error: 'worker_failed', reason: 'El worker de torneos no devolvió resultado.' };
    const rankChange = (data.rankChange ?? null) as Record<string, unknown> | null;
    pushRankChangeLive(brute, rankChange);
    audit.append({
      action: 'brute.tournaments.sync',
      actor,
      ip,
      target: brute,
      result: data.ok === false ? 'error' : 'ok',
      detail: String(data.error ?? `entries=${String(data.entries ?? 0)}`).slice(0, 120),
    });
    broadcast('overview', buildOverview());
    sendJson(res, 200, data);
    return;
  }

  const tournamentRegisterMatch = /^\/api\/brutes\/([^/]+)\/tournament\/register$/.exec(pathname);
  if (tournamentRegisterMatch && method === 'POST') {
    const brute = safeDecode(tournamentRegisterMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    const accountsData = currentAccounts();
    const settings = effectiveBruteSettings(accountsData, brute, effectiveSettings().levelUpStrategy);
    if (settings.excluded) {
      sendJson(res, 409, { error: 'brute_excluded', message: 'El bruto está excluido: inclúyelo antes de inscribirlo en torneos.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine y reintenta.' });
      return;
    }
    const result = await runWorker('tournament-worker.js', ['register', brute], 120_000);
    const data = result.data ?? { ok: false, error: 'worker_failed', reason: 'El worker de torneos no devolvió resultado.' };
    const outcome = data.outcome === 'registered' || data.outcome === 'already' ? data.outcome : data.outcome === 'unavailable' ? 'unavailable' : 'failed';
    pushPanelLive({ type: 'tournament_registered', brute, data: { outcome } });
    pushRankChangeLive(brute, (data.rankChange ?? null) as Record<string, unknown> | null);
    audit.append({
      action: 'brute.tournament.register',
      actor,
      ip,
      target: brute,
      result: data.ok === false ? 'error' : 'ok',
      detail: String(data.error ?? outcome).slice(0, 120),
    });
    broadcast('overview', buildOverview());
    sendJson(res, 200, data);
    return;
  }

  if (pathname === '/api/tournaments/register-bulk' && method === 'POST') {
    const body = await readJsonObject(req, 8 * 1024);
    const requested = Array.isArray(body.brutes) ? body.brutes.filter((name): name is string => typeof name === 'string' && BRUTE_NAME.test(name)) : null;
    const { state } = readStateFile();
    const brutes = allBruteViews(state);
    const records = (state.tournaments ?? []) as TournamentResultRecord[];
    const todayUtc = new Date().toISOString().slice(0, 10);
    const tomorrowUtc = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const globalSettings = effectiveSettings();
    const accountsData = currentAccounts();
    const candidates = brutes
      .filter((brute) => {
        if (requested && !requested.includes(brute.name)) return false;
        const settings = effectiveBruteSettings(accountsData, brute.name, globalSettings.levelUpStrategy);
        if (settings.excluded) return false;
        const bruteRecords = records.filter((rec) => rec.brute === brute.name);
        const futureRegistration = bruteRecords.some((rec) => rec.status === 'registered' && rec.date >= todayUtc);
        if (futureRegistration || brute.tournamentRegisteredToday) return false;
        return brute.tournamentPrompt === true;
      })
      .slice(0, 25);
    const skipped = brutes
      .filter((brute) => requested?.includes(brute.name) && !candidates.some((c) => c.name === brute.name))
      .map((brute) => ({ brute: brute.name, reason: effectiveBruteSettings(accountsData, brute.name, globalSettings.levelUpStrategy).excluded ? 'excluded' : 'not_eligible' }));
    if (candidates.length === 0) {
      sendJson(res, 200, { ok: true, registered: [], planned: [], skipped, failed: [], message: 'No hay brutos pendientes de inscripción.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine y reintenta.' });
      return;
    }
    const registered: Array<{ brute: string; outcome: string; reason?: string }> = [];
    const planned: Array<{ brute: string; reason?: string }> = [];
    const failed: Array<{ brute: string; error: string; reason?: string }> = [];
    for (const brute of candidates) {
      const result = await runWorker('tournament-worker.js', ['register', brute.name], 120_000);
      const data = result.data ?? { ok: false, error: 'worker_failed' };
      const rawOutcome = String(data.outcome ?? '');
      const outcome = rawOutcome === 'registered' || rawOutcome === 'already' || rawOutcome === 'planned' || rawOutcome === 'unavailable' ? rawOutcome : 'failed';
      const reason = typeof data.reason === 'string' ? data.reason : undefined;
      pushPanelLive({ type: 'tournament_registered', brute: brute.name, data: { outcome, reason: reason ?? null } });
      pushRankChangeLive(brute.name, (data.rankChange ?? null) as Record<string, unknown> | null);
      if (outcome === 'planned') {
        planned.push({ brute: brute.name, reason });
      } else if (outcome === 'registered' || outcome === 'already') {
        registered.push({ brute: brute.name, outcome, ...(reason ? { reason } : {}) });
      } else {
        failed.push({ brute: brute.name, error: String(data.error ?? outcome), reason });
      }
      audit.append({
        action: 'tournaments.register_bulk',
        actor,
        ip,
        target: brute.name,
        result: data.ok === false ? 'error' : 'ok',
        detail: String(data.error ?? outcome).slice(0, 120),
      });
    }
    audit.append({
      action: 'tournaments.register_bulk',
      actor,
      ip,
      target: null,
      result: failed.length === 0 ? 'ok' : 'error',
      detail: `registered=${registered.length} failed=${failed.length} skipped=${skipped.length} tomorrow=${tomorrowUtc}`,
    });
    broadcast('overview', buildOverview());
    sendJson(res, 200, { ok: true, registered, planned, failed, skipped });
    return;
  }

  if (pathname === '/api/accounts' && method === 'GET') {
    const { state, error: stateError } = readStateFile();
    const brutes = allBruteViews(state);
    const globalSettings = effectiveSettings();
    const accountsData = currentAccounts();
    const accounts = sortedAccounts(accountsData);
    const defaultAccount = accounts.find((account) => account.isDefault) ?? accounts[0];
    const validIds = new Set(accounts.map((account) => account.id));
    const grouped = new Map<string, Array<BruteView & { settings: ReturnType<typeof effectiveBruteSettings> }>>();
    for (const account of accounts) grouped.set(account.id, []);
    for (const brute of brutes) {
      const eff = effectiveBruteSettings(accountsData, brute.name, globalSettings.levelUpStrategy);
      const accountId = eff.accountId && validIds.has(eff.accountId) ? eff.accountId : (defaultAccount?.id ?? '');
      const list = grouped.get(accountId);
      if (!list) continue;
      eff.accountId = accountId;
      list.push({ ...brute, settings: eff });
    }
    const registeredRecords = [...((state.tournaments ?? []) as TournamentResultRecord[])]
      .filter((rec) => rec.status === 'registered')
      .sort((a, b) => String(b.registeredAt ?? b.date).localeCompare(String(a.registeredAt ?? a.date)));
    const lastRegistrationFor = (accountId: string) => {
      const rec = registeredRecords.find((row) => accountIdForBrute(accountsData, row.brute) === accountId);
      return rec ? { brute: rec.brute, date: rec.date, type: rec.type, registeredAt: rec.registeredAt ?? null, source: rec.source } : null;
    };
    sendJson(res, 200, {
      accounts: accounts.map((account) => ({
        ...accountInfo(account),
        brutes: grouped.get(account.id) ?? [],
        lastTournamentRegistration: lastRegistrationFor(account.id),
      })),
      globalTournament: {
        autoTournamentRegister: globalSettings.autoTournamentRegister,
        tournamentPreferredTime: globalSettings.tournamentPreferredTime,
        tournamentJitterMaxSeconds: globalSettings.tournamentJitterMaxSeconds,
      },
      globalStrategy: globalSettings.levelUpStrategy,
      strategies: STRATEGY_OR_INHERIT_VALUES,
      strategyMeta: LEVEL_UP_STRATEGY_META,
      smart: smartEngineInfo(),
      stateError,
    });
    return;
  }

  if (pathname === '/api/accounts' && method === 'POST') {
    const body = await readJsonObject(req);
    const accountsData = currentAccounts();
    try {
      const account = createAccount(
        accountsData,
        {
          label: typeof body.label === 'string' ? body.label : '',
          id: typeof body.id === 'string' ? body.id : null,
        },
        accountsCtx(),
      );
      writeAccounts(config.accountsFile, accountsData);
      audit.append({ action: 'account.create', actor, ip, target: account.id, result: 'ok', detail: account.label });
      sendJson(res, 201, { ok: true, account: { ...accountInfo(account), brutes: [] } });
    } catch (err) {
      audit.append({
        action: 'account.create',
        actor,
        ip,
        target: typeof body.id === 'string' ? body.id : typeof body.label === 'string' ? body.label : null,
        result: 'error',
        detail: err instanceof AccountsError ? err.code : 'error',
      });
      sendAccountsError(res, err);
    }
    return;
  }

  // --- Añadir cuenta con usuario y contraseña (login Playwright + sincronización) ---
  if (pathname === '/api/accounts/add' && method === 'POST') {
    const limited = heavyLimiter.check(ip);
    if (!limited.allowed) {
      rateLimited(res, limited, 'Demasiadas operaciones seguidas. Espera un momento.');
      return;
    }
    const body = await readJsonObject(req, 8 * 1024);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    let password = typeof body.password === 'string' ? body.password : '';
    const saveCredentials = body.saveCredentials === true;
    if (!username || username.length > 120 || password.length === 0 || password.length > 512) {
      sendJson(res, 400, { error: 'invalid_credentials_input', message: 'Introduce usuario y contraseña válidos.' });
      return;
    }
    if (saveCredentials && !masterKeyOrNull()) {
      sendJson(res, 400, {
        error: 'credential_key_missing',
        message:
          'Para guardar credenciales cifradas configura CREDENTIAL_KEY (o CREDENTIAL_KEY_FILE con permisos 0600) en el .env del servidor.',
      });
      return;
    }
    const attemptKey = `user:${username.toLowerCase()}`;
    const attempt = loginAttempts.check(attemptKey);
    if (!attempt.allowed) {
      sendJson(
        res,
        429,
        {
          error: 'too_many_attempts',
          message: 'Demasiados intentos fallidos para este usuario. Espera unos minutos antes de reintentar.',
          retryAfterSeconds: attempt.retryAfterSeconds,
        },
        rateLimitHeaders({
          allowed: false,
          remaining: 0,
          retryAfterSeconds: attempt.retryAfterSeconds,
          limit: 3,
          resetAtMs: Date.now() + attempt.retryAfterSeconds * 1000,
        }),
      );
      return;
    }
    if (accountLoginBusy(res)) {
      password = '';
      return;
    }
    const accountsData = currentAccounts();
    let account: AccountRecord;
    try {
      account = createAccount(
        accountsData,
        {
          label: typeof body.label === 'string' && body.label.trim() ? body.label : username,
          id: typeof body.id === 'string' ? body.id : null,
          username,
        },
        accountsCtx(),
      );
      writeAccounts(config.accountsFile, accountsData);
    } catch (err) {
      password = '';
      audit.append({
        action: 'account.create',
        actor,
        ip,
        target: typeof body.id === 'string' ? body.id : null,
        result: 'error',
        detail: err instanceof AccountsError ? err.code : 'error',
      });
      sendAccountsError(res, err);
      return;
    }
    audit.append({ action: 'account.create', actor, ip, target: account.id, result: 'ok', detail: account.label });
    accountLoginState.running = account.id;
    try {
      const result = await performAccountLogin({
        accountId: account.id,
        label: account.label,
        profileDir: resolveProfileDir(account.profileDir, ROOT),
        username,
        password,
        saveCredentials,
        mode: 'login',
        actor,
        ip,
      });
      password = '';
      if (result.ok) {
        loginAttempts.reset(attemptKey);
      } else if (result.outcome === 'invalid_credentials' || result.outcome === 'blocked') {
        loginAttempts.fail(attemptKey);
        loginAttempts.fail(`ip:${ip}`);
      }
      const fresh = currentAccounts();
      const updated = fresh.accounts[account.id];
      sendJson(res, result.ok ? 200 : 422, {
        ok: result.ok,
        accountId: account.id,
        account: updated ? { ...accountInfo(updated), brutes: [] } : null,
        outcome: result.outcome,
        state: result.state,
        message: result.message,
        sync: result.sync,
        credentialsStored: result.credentialsStored,
        ...(result.outcome === 'challenge' ? { error: 'paused_challenge' } : {}),
        ...(!result.ok && result.outcome !== 'challenge'
          ? { error: result.outcome === 'invalid_credentials' ? 'invalid_credentials' : result.outcome }
          : {}),
      });
    } finally {
      password = '';
      accountLoginState.running = null;
    }
    return;
  }

  // --- Creación de brutos y compra de slots (por cuenta) ---
  const creationMatch = /^\/api\/accounts\/([^/]+)\/creation(?:\/(create|buy-slot))?$/.exec(pathname);
  if (creationMatch && (method === 'GET' || method === 'POST')) {
    const id = safeDecode(creationMatch[1]);
    const action = creationMatch[2] ?? '';
    if (!id || !ACCOUNT_ID.test(id)) {
      sendJson(res, 400, { error: 'invalid_account', message: 'ID de cuenta no válido.' });
      return;
    }
    const accountsData = currentAccounts();
    const account = accountsData.accounts[id];
    if (!account) {
      sendJson(res, 404, { error: 'unknown_account', message: 'La cuenta no existe.' });
      return;
    }
    if (method === 'GET' && action === '') {
      const rawState = readStateFile().state as unknown as {
        creations?: Array<Record<string, unknown>>;
        slotPurchases?: Array<Record<string, unknown>>;
      };
      const forAccount = (record: Record<string, unknown>): boolean =>
        record.accountId === id || record.accountId === null || record.accountId === undefined;
      const creations = (Array.isArray(rawState.creations) ? rawState.creations : []).filter(forAccount).reverse();
      const purchases = (Array.isArray(rawState.slotPurchases) ? rawState.slotPurchases : []).filter(forAccount).reverse();
      sendJson(res, 200, {
        ok: true,
        account: accountInfo(account),
        rules: creationRulesInfo(),
        history: { creations, purchases },
      });
      return;
    }
    if (method === 'POST' && (action === 'create' || action === 'buy-slot')) {
      const limited = heavyLimiter.check(ip);
      if (!limited.allowed) {
        rateLimited(res, limited, 'Demasiadas operaciones seguidas. Espera un momento.');
        return;
      }
      const body = await readJsonObject(req, 8 * 1024);
      if (guidedLogin && guidedLogin.terminal) {
        for (let i = 0; i < 40 && readLock().active; i += 1) await new Promise((resolve) => setTimeout(resolve, 150));
      }
      if (jobQueue.active() || readLock().active) {
        sendJson(res, 409, {
          error: 'bot_busy',
          message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine.',
        });
        return;
      }
      if (guidedLogin && !guidedLogin.terminal) {
        sendJson(res, 409, { error: 'login_in_progress', message: 'Hay un login guiado en curso. Termínalo antes de crear brutos.' });
        return;
      }
      const appearance = body.appearance === 'fixed' ? 'fixed' : 'random';
      let args: string[];
      if (action === 'create') {
        const nameRaw = typeof body.name === 'string' ? body.name.trim() : '';
        if (nameRaw) {
          const validation = validateBruteName(nameRaw);
          if (!validation.valid) {
            sendJson(res, 400, { error: 'invalid_name', message: validation.issues.join(' ') });
            return;
          }
        }
        // Si el siguiente slot cuesta oro, el gasto exige confirmación explícita.
        const cost = account.creation.nextSlotCost;
        if (cost !== null && cost > 0 && body.confirmSpend !== true) {
          sendJson(res, 409, {
            error: 'confirm_required',
            cost,
            message: `Crear un bruto cuesta ${cost} de oro (slot). Confirma el gasto para continuar.`,
          });
          return;
        }
        args = ['create', id, nameRaw, appearance, body.confirmSpend === true ? '1' : '0'];
      } else {
        if (body.confirm !== true) {
          sendJson(res, 409, {
            error: 'confirm_required',
            cost: account.creation.nextSlotCost,
            message: 'La compra de un slot gasta oro. Confirma el gasto para continuar.',
          });
          return;
        }
        args = ['buy-slot', id, appearance, '1'];
      }
      const data = await runWorker('creation-worker.js', args, 180_000, {
        USER_DATA_DIR: resolveProfileDir(account.profileDir, ROOT),
        HEADLESS: 'true',
        ACCOUNTS_FILE: config.accountsFile,
      });
      const payload = data.data ?? { ok: false, error: 'worker_failed', message: 'No se pudo completar la creación.' };
      const ok = Boolean(payload.ok);
      audit.append({
        action: action === 'create' ? 'account.creation.create' : 'account.creation.buy_slot',
        actor,
        ip,
        target: id,
        result: ok ? 'ok' : 'error',
        detail: ok
          ? `bruto=${String((payload.created as Record<string, unknown> | undefined)?.name ?? '')} coste=${String((payload.created as Record<string, unknown> | undefined)?.cost ?? 0)}`
          : String(payload.error ?? 'error'),
      });
      broadcast('overview', buildOverview());
      sendJson(res, 200, payload);
      return;
    }
    sendJson(res, 405, { error: 'method_not_allowed', message: 'Método no permitido.' });
    return;
  }

  // Inscripción a torneo por cuenta (todos sus brutos no excluidos).
  const accountTournamentRegister = /^\/api\/accounts\/([^/]+)\/tournament\/register$/.exec(pathname);
  if (accountTournamentRegister && method === 'POST') {
    const id = safeDecode(accountTournamentRegister[1]);
    if (!id || !ACCOUNT_ID.test(id)) {
      sendJson(res, 400, { error: 'invalid_account', message: 'ID de cuenta no válido.' });
      return;
    }
    const accountsData = currentAccounts();
    const account = accountsData.accounts[id];
    if (!account) {
      sendJson(res, 404, { error: 'unknown_account', message: 'La cuenta no existe.' });
      return;
    }
    if (account.excluded) {
      sendJson(res, 409, { error: 'account_excluded', message: 'La cuenta está excluida: inclúyela antes de inscribir sus brutos.' });
      return;
    }
    const { state } = readStateFile();
    const brutes = allBruteViews(state);
    const members: string[] = [];
    const skipped: Array<{ brute: string; reason: string }> = [];
    for (const brute of brutes) {
      if (accountIdForBrute(accountsData, brute.name) !== id) continue;
      const eff = effectiveBruteSettings(accountsData, brute.name, effectiveSettings().levelUpStrategy);
      if (eff.excluded) {
        skipped.push({ brute: brute.name, reason: 'excluded' });
        continue;
      }
      members.push(brute.name);
    }
    if (members.length === 0) {
      sendJson(res, 200, { ok: true, registered: [], planned: [], failed: [], skipped, message: 'La cuenta no tiene brutos elegibles.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine y reintenta.' });
      return;
    }
    const registered: Array<{ brute: string; outcome: string; reason?: string }> = [];
    const planned: Array<{ brute: string; reason?: string }> = [];
    const failed: Array<{ brute: string; error: string; reason?: string }> = [];
    for (const brute of members.slice(0, 25)) {
      const result = await runWorker('tournament-worker.js', ['register', brute], 120_000);
      const data = result.data ?? { ok: false, error: 'worker_failed' };
      const rawOutcome = String(data.outcome ?? '');
      const outcome = rawOutcome === 'registered' || rawOutcome === 'already' || rawOutcome === 'planned' || rawOutcome === 'unavailable' ? rawOutcome : 'failed';
      const reason = typeof data.reason === 'string' ? data.reason : undefined;
      pushPanelLive({ type: 'tournament_registered', brute, data: { outcome, reason: reason ?? null } });
      pushRankChangeLive(brute, (data.rankChange ?? null) as Record<string, unknown> | null);
      if (outcome === 'planned') planned.push({ brute, reason });
      else if (outcome === 'registered' || outcome === 'already') registered.push({ brute, outcome, ...(reason ? { reason } : {}) });
      else failed.push({ brute, error: String(data.error ?? outcome), ...(reason ? { reason } : {}) });
      audit.append({
        action: 'account.tournament.register',
        actor,
        ip,
        target: brute,
        result: data.ok === false ? 'error' : 'ok',
        detail: String(data.error ?? outcome).slice(0, 120),
      });
    }
    broadcast('overview', buildOverview());
    sendJson(res, 200, { ok: true, registered, planned, failed, skipped });
    return;
  }

  const accountActionMatch =
    /^\/api\/accounts\/([^/]+)\/(sync|settings|login\/start|login\/action|login\/stop|login\/frame|renew|keepalive|reauth|credentials)$/.exec(
      pathname,
    );
  if (accountActionMatch) {
    const id = safeDecode(accountActionMatch[1]);
    const action = accountActionMatch[2] ?? '';
    if (!id || !ACCOUNT_ID.test(id)) {
      sendJson(res, 400, { error: 'invalid_account', message: 'ID de cuenta no válido.' });
      return;
    }

    if (action === 'settings' && method === 'POST') {
      const body = await readJsonObject(req);
      const accountsData = currentAccounts();
      try {
        const patch: AccountOptionsPatch = {};
        if (body.levelUpStrategy !== undefined) {
          if (typeof body.levelUpStrategy !== 'string') throw new AccountsError('invalid_strategy');
          patch.levelUpStrategy = body.levelUpStrategy;
        }
        if (body.excluded !== undefined) {
          if (typeof body.excluded !== 'boolean') throw new AccountsError('invalid_account_ref');
          patch.excluded = body.excluded;
        }
        if (body.schedule !== undefined) patch.schedule = body.schedule;
        if (body.limits !== undefined) patch.limits = body.limits;
        if (body.createTargetBrutes !== undefined) patch.createTargetBrutes = body.createTargetBrutes;
        if (body.slotPurchase !== undefined) patch.slotPurchase = body.slotPurchase;
        if (body.tournamentPreferredTime !== undefined) patch.tournamentPreferredTime = body.tournamentPreferredTime;
        if (body.tournamentJitterMaxSeconds !== undefined) patch.tournamentJitterMaxSeconds = body.tournamentJitterMaxSeconds;
        if (Object.keys(patch).length === 0) {
          sendJson(res, 400, { error: 'no_changes', message: 'No hay cambios válidos que guardar.' });
          return;
        }
        const account = setAccountOptions(accountsData, id, patch);
        writeAccounts(config.accountsFile, accountsData);
        let schedulerResult: ApplySchedulerResult | null = null;
        if (patch.schedule !== undefined || patch.excluded !== undefined) {
          schedulerResult = await applySchedulerNow();
        }
        audit.append({
          action: 'account.update',
          actor,
          ip,
          target: id,
          result: 'ok',
          detail: Object.keys(patch).join(','),
        });
        sendJson(res, 200, { ok: true, account: accountInfo(account), scheduler: schedulerResult });
      } catch (err) {
        sendAccountsError(res, err);
      }
      return;
    }

    if (action === 'reauth' && method === 'POST') {
      const limited = heavyLimiter.check(ip);
      if (!limited.allowed) {
        rateLimited(res, limited, 'Demasiadas operaciones seguidas. Espera un momento.');
        return;
      }
      const body = await readJsonObject(req, 8 * 1024);
      const accountsData = currentAccounts();
      const account = accountsData.accounts[id];
      if (!account) {
        sendJson(res, 404, { error: 'unknown_account', message: 'La cuenta no existe.' });
        return;
      }
      const username = typeof body.username === 'string' && body.username.trim() ? body.username.trim() : (account.username ?? '');
      let password = typeof body.password === 'string' ? body.password : '';
      const saveCredentials = body.saveCredentials === true;
      if (!username || password.length === 0 || password.length > 512) {
        sendJson(res, 400, { error: 'invalid_credentials_input', message: 'Introduce usuario y contraseña válidos.' });
        return;
      }
      if (saveCredentials && !masterKeyOrNull()) {
        sendJson(res, 400, {
          error: 'credential_key_missing',
          message:
            'Para guardar credenciales cifradas configura CREDENTIAL_KEY (o CREDENTIAL_KEY_FILE con permisos 0600) en el .env del servidor.',
        });
        return;
      }
      const attemptKey = `user:${username.toLowerCase()}`;
      const attempt = loginAttempts.check(attemptKey);
      if (!attempt.allowed) {
        sendJson(res, 429, {
          error: 'too_many_attempts',
          message: 'Demasiados intentos fallidos para este usuario. Espera unos minutos antes de reintentar.',
          retryAfterSeconds: attempt.retryAfterSeconds,
        });
        return;
      }
      if (accountLoginBusy(res)) {
        password = '';
        return;
      }
      if (assetAccountUsername(account, username)) writeAccounts(config.accountsFile, accountsData);
      accountLoginState.running = id;
      try {
        const result = await performAccountLogin({
          accountId: id,
          label: account.label,
          profileDir: resolveProfileDir(account.profileDir, ROOT),
          username,
          password,
          saveCredentials,
          mode: 'login',
          actor,
          ip,
        });
        password = '';
        if (result.ok) loginAttempts.reset(attemptKey);
        else if (result.outcome === 'invalid_credentials' || result.outcome === 'blocked') loginAttempts.fail(attemptKey);
        const updated = currentAccounts().accounts[id];
        sendJson(res, result.ok ? 200 : 422, {
          ok: result.ok,
          accountId: id,
          account: updated ? { ...accountInfo(updated), brutes: [] } : null,
          outcome: result.outcome,
          state: result.state,
          message: result.message,
          sync: result.sync,
          credentialsStored: result.credentialsStored,
          ...(result.outcome === 'challenge' ? { error: 'paused_challenge' } : {}),
        });
      } finally {
        password = '';
        accountLoginState.running = null;
      }
      return;
    }

    if (action === 'credentials' && method === 'DELETE') {
      let removed = false;
      try {
        removed = credentialStore.remove(id);
      } catch (err) {
        sendJson(res, 500, {
          error: 'credentials_store_error',
          message: err instanceof CredentialsError ? 'El almacén de credenciales está dañado.' : 'No se pudieron borrar las credenciales.',
        });
        return;
      }
      audit.append({
        action: 'account.credentials.delete',
        actor,
        ip,
        target: id,
        result: 'ok',
        detail: removed ? 'borradas' : 'no hab\u00eda',
      });
      broadcast('overview', buildOverview());
      sendJson(res, 200, { ok: true, credentialsStored: false });
      return;
    }

    if ((action === 'renew' || action === 'keepalive') && method === 'POST') {
      const limited = heavyLimiter.check(ip);
      if (!limited.allowed) {
        rateLimited(res, limited, 'Demasiadas operaciones seguidas. Espera un momento.');
        return;
      }
      const accountsData = currentAccounts();
      const account = accountsData.accounts[id];
      if (!account) {
        sendJson(res, 404, { error: 'unknown_account', message: 'La cuenta no existe.' });
        return;
      }
      if (accountLoginBusy(res, id)) return;
      const profileDir = resolveProfileDir(account.profileDir, ROOT);
      const isRenew = action === 'renew';
      accountLoginState.running = id;
      try {
        broadcastLoginStage(id, 'connecting', 'Conectando con EternalTwin…');
        const lightweight = await runLoginWorker(isRenew ? 'renew' : 'keepalive', id, profileDir, {});
        broadcastLoginStage(id, 'verifying', 'Verificando la sesión…');
        const lightData = lightweight.data ?? {};
        const lightOutcome = typeof lightData.outcome === 'string' ? lightData.outcome : 'unknown';
        const now = new Date();
        if (lightOutcome === 'authenticated') {
          const fresh = currentAccounts();
          updateAccountSession(fresh, id, 'active', null, now, {
            lastLoginAt: isRenew ? now.toISOString() : (fresh.accounts[id]?.session.lastLoginAt ?? null),
            nextKeepaliveAt: planNextKeepalive(now),
          });
          writeAccounts(config.accountsFile, fresh);
          audit.append({
            action: isRenew ? 'account.renew' : 'account.keepalive',
            actor,
            ip,
            target: id,
            result: 'ok',
            detail: 'sesi\u00f3n activa',
          });
          broadcastLoginStage(id, 'done', isRenew ? 'Sesión renovada sin credenciales.' : 'Sesión comprobada: sigue activa.', {
            ok: true,
            outcome: 'authenticated',
          });
          broadcast('overview', buildOverview());
          sendJson(res, 200, {
            ok: true,
            outcome: 'authenticated',
            state: 'active',
            usedStoredCredentials: false,
            message: isRenew ? 'Sesión renovada con el perfil existente.' : 'La sesión sigue activa.',
          });
          return;
        }
        if (lightOutcome === 'challenge') {
          const message = 'El sitio pide captcha o 2FA. Completa el login asistido; no se evade.';
          const fresh = currentAccounts();
          updateAccountSession(fresh, id, 'challenge', message, now);
          writeAccounts(config.accountsFile, fresh);
          audit.append({
            action: isRenew ? 'account.renew' : 'account.keepalive',
            actor,
            ip,
            target: id,
            result: 'error',
            detail: 'challenge',
          });
          broadcastLoginStage(id, 'error', message, { ok: false, outcome: 'challenge', state: 'challenge' });
          broadcast('overview', buildOverview());
          await notifyAuthPaused(id, account.label, 'challenge', message);
          sendJson(res, 422, { ok: false, error: 'paused_challenge', outcome: 'challenge', state: 'challenge', message });
          return;
        }
        // La sesión ya no es válida con el perfil: si es renovación y hay credenciales
        // cifradas + clave maestra, se descifran solo en memoria y se reintenta el login.
        if (isRenew && credentialStore.has(id)) {
          const key = masterKeyOrNull();
          const username = account.username ?? '';
          let storedPassword = '';
          try {
            if (!key) {
              const message =
                'La sesión caducó y hay credenciales guardadas, pero falta CREDENTIAL_KEY en el servidor. Configura la clave o reintroduce las credenciales.';
              return await finishRenewFailed(res, id, account.label, 'error', message, 'credential_key_missing');
            }
            if (!username) {
              const message = 'La sesión caducó y no se conoce el usuario guardado. Reintroduce las credenciales.';
              return await finishRenewFailed(res, id, account.label, 'expired', message, 'paused_auth');
            }
            storedPassword = credentialStore.load(id, key);
            const result = await performAccountLogin({
              accountId: id,
              label: account.label,
              profileDir,
              username,
              password: storedPassword,
              saveCredentials: false,
              mode: 'renew',
              actor,
              ip,
            });
            storedPassword = '';
            if (result.ok) {
              sendJson(res, 200, {
                ok: true,
                outcome: result.outcome,
                state: result.state,
                usedStoredCredentials: true,
                message: 'Sesión renovada automáticamente con las credenciales cifradas.',
                sync: result.sync,
              });
              return;
            }
            if (result.outcome === 'challenge') {
              sendJson(res, 422, {
                ok: false,
                error: 'paused_challenge',
                outcome: result.outcome,
                state: result.state,
                message: result.message,
              });
              return;
            }
            return await finishRenewFailed(
              res,
              id,
              account.label,
              result.state === 'error' ? 'error' : 'expired',
              result.message,
              result.outcome === 'site_unavailable' ? 'site_unavailable' : 'paused_auth',
            );
          } catch {
            storedPassword = '';
            const message = 'No se pudieron descifrar las credenciales guardadas. Reintroduce las credenciales o revisa CREDENTIAL_KEY.';
            return await finishRenewFailed(res, id, account.label, 'error', message, 'paused_auth');
          }
        }
        const message = isRenew
          ? 'La sesión caducó por completo y no hay credenciales cifradas guardadas. Reintroduce las credenciales para volver a iniciar sesión.'
          : 'La sesión caducó. Renueva desde el panel o introduce las credenciales de nuevo.';
        return await finishRenewFailed(res, id, account.label, 'expired', message, 'paused_auth');
      } finally {
        accountLoginState.running = null;
      }
    }

    if (action === 'sync' && method === 'POST') {
      ensureAccountsFile();
      const accountsData = currentAccounts();
      const account = accountsData.accounts[id];
      if (!account) {
        sendJson(res, 404, { error: 'unknown_account', message: 'La cuenta no existe.' });
        return;
      }
      // Tras un login guiado el worker puede tardar unos ms en cerrar el navegador y liberar el lockfile.
      if (guidedLogin && guidedLogin.terminal) {
        for (let i = 0; i < 40 && readLock().active; i += 1) await new Promise((resolve) => setTimeout(resolve, 150));
      }
      if (jobQueue.active() || readLock().active) {
        sendJson(res, 409, {
          error: 'bot_busy',
          message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine para sincronizar.',
        });
        return;
      }
      if (guidedLogin && !guidedLogin.terminal) {
        sendJson(res, 409, { error: 'login_in_progress', message: 'Hay un login guiado en curso. Termínalo antes de sincronizar.' });
        return;
      }
      const data = await runWorker('account-worker.js', ['sync', id], 180_000, {
        USER_DATA_DIR: resolveProfileDir(account.profileDir, ROOT),
        HEADLESS: 'true',
        ACCOUNTS_FILE: config.accountsFile,
      });
      const ok = Boolean(data.data?.ok);
      audit.append({
        action: 'account.sync',
        actor,
        ip,
        target: id,
        result: ok ? 'ok' : 'error',
        detail: typeof data.data?.error === 'string' ? data.data.error : ok ? 'sincronizada' : 'worker_failed',
      });
      broadcast('overview', buildOverview());
      sendJson(res, 200, data.data ?? { ok: false, error: 'worker_failed', message: 'No se pudo completar la sincronización.' });
      return;
    }

    if (action === 'login/start' && method === 'POST') {
      const result = startGuidedLogin(id, actor, ip);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error, message: result.message });
        return;
      }
      sendJson(res, 202, { ok: true, login: loginView() });
      return;
    }

    if (action === 'login/action' && method === 'POST') {
      const body = await readJsonObject(req, 8 * 1024);
      const result = guidedLoginAction(id, body);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error, message: result.message });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (action === 'login/stop' && method === 'POST') {
      const result = stopGuidedLogin(id, actor, ip);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error, message: result.message });
        return;
      }
      sendJson(res, 202, { ok: true });
      return;
    }

    if (action === 'login/frame' && method === 'GET') {
      const entry = guidedLogin;
      if (!entry || entry.accountId !== id) {
        sendJson(res, 404, { error: 'no_login_session', message: 'No hay login guiado activo para esta cuenta.' });
        return;
      }
      if (!entry.frame) {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      sendBuffer(res, 200, 'image/jpeg', entry.frame, { 'X-Frame-Seq': String(entry.seq), 'X-Login-State': entry.state });
      return;
    }
    return;
  }

  const accountItemMatch = /^\/api\/accounts\/([^/]+)$/.exec(pathname);
  if (accountItemMatch && method === 'DELETE') {
    const id = safeDecode(accountItemMatch[1]);
    if (!id) {
      sendJson(res, 400, { error: 'invalid_account' });
      return;
    }
    const accountsData = currentAccounts();
    if (accountLoginState.running === id || (guidedLogin && guidedLogin.accountId === id && !guidedLogin.terminal)) {
      sendJson(res, 409, {
        error: 'login_in_progress',
        message: 'Hay un login o renovación en curso para esta cuenta. Espera a que termine antes de eliminarla.',
      });
      return;
    }
    try {
      if (guidedLogin && guidedLogin.accountId === id) clearGuidedLogin(guidedLogin);
      const existing = accountsData.accounts[id];
      const profilePath = existing ? resolveProfileDir(existing.profileDir, ROOT) : null;
      removeAccount(accountsData, id);
      writeAccounts(config.accountsFile, accountsData);
      try {
        credentialStore.remove(id);
      } catch {
        // Si el almacén está dañado, se sigue con la eliminación de la cuenta.
      }
      if (profilePath && profilePath !== ROOT && profilePath !== path.parse(profilePath).root) {
        rmSync(profilePath, { recursive: true, force: true });
      }
      const schedulerResult = await applySchedulerNow();
      audit.append({ action: 'account.delete', actor, ip, target: id, result: 'ok', detail: 'perfil y credenciales eliminados' });
      broadcast('overview', buildOverview());
      sendJson(res, 200, { ok: true, scheduler: schedulerResult });
    } catch (err) {
      sendAccountsError(res, err);
    }
    return;
  }

  const bruteSettingsMatch = /^\/api\/brutes\/([^/]+)\/settings$/.exec(pathname);
  if (bruteSettingsMatch && method === 'POST') {
    const brute = safeDecode(bruteSettingsMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    const { state: bruteState } = readStateFile();
    if (!bruteState.brutes || !Object.prototype.hasOwnProperty.call(bruteState.brutes, brute)) {
      audit.append({ action: 'brute.update', actor, ip, target: brute, result: 'denied', detail: 'brute_not_found' });
      sendJson(res, 404, { error: 'brute_not_found', message: 'El bruto no está en state.json.' });
      return;
    }
    const body = await readJsonObject(req);
    const accountsData = currentAccounts();
    try {
      const patch: BruteSettingsPatch = {};
      if (body.primary !== undefined) {
        if (typeof body.primary !== 'boolean') throw new AccountsError('invalid_brute');
        patch.primary = body.primary;
      }
      if (body.excluded !== undefined) {
        if (typeof body.excluded !== 'boolean') throw new AccountsError('invalid_brute');
        patch.excluded = body.excluded;
      }
      if (body.levelUpStrategy !== undefined) {
        if (typeof body.levelUpStrategy !== 'string') throw new AccountsError('invalid_strategy');
        patch.levelUpStrategy = body.levelUpStrategy;
      }
      if (body.accountId !== undefined) {
        if (body.accountId !== null && typeof body.accountId !== 'string') throw new AccountsError('invalid_account_ref');
        patch.accountId = body.accountId as string | null;
      }
      if (body.buildProfile !== undefined) {
        if (typeof body.buildProfile !== 'string') throw new AccountsError('invalid_profile');
        patch.buildProfile = body.buildProfile;
      }
      if (body.buildWeights !== undefined) {
        patch.buildWeights = body.buildWeights;
      }
      if (body.tournamentAuto !== undefined) patch.tournamentAuto = body.tournamentAuto;
      if (body.tournamentPreferredTime !== undefined) patch.tournamentPreferredTime = body.tournamentPreferredTime;
      if (body.tournamentJitterMaxSeconds !== undefined) patch.tournamentJitterMaxSeconds = body.tournamentJitterMaxSeconds;
      if (Object.keys(patch).length === 0) {
        sendJson(res, 400, { error: 'no_changes', message: 'No hay cambios válidos que guardar.' });
        return;
      }
      setBruteSettings(accountsData, brute, patch);
      writeAccounts(config.accountsFile, accountsData);
      audit.append({ action: 'brute.update', actor, ip, target: brute, result: 'ok', detail: Object.keys(patch).join(',') });
      sendJson(res, 200, {
        ok: true,
        settings: effectiveBruteSettings(accountsData, brute, effectiveSettings().levelUpStrategy),
      });
    } catch (err) {
      sendAccountsError(res, err);
    }
    return;
  }

  if (pathname === '/api/logs' && method === 'GET') {
    const level = url.searchParams.get('level');
    const event = url.searchParams.get('event');
    const q = url.searchParams.get('q');
    const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '200', 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(1000, Math.max(10, limitRaw)) : 200;
    sendJson(res, 200, readLogs({ level: level || null, event: event || null, q: q || null, limit }));
    return;
  }

  if (pathname === '/api/audit' && method === 'GET') {
    const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
    const offsetRaw = Number.parseInt(url.searchParams.get('offset') ?? '0', 10);
    sendJson(
      res,
      200,
      audit.read({
        limit: Number.isFinite(limitRaw) ? limitRaw : 50,
        offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
        action: url.searchParams.get('action'),
        q: url.searchParams.get('q'),
      }),
    );
    return;
  }

  if (pathname === '/api/jobs' && method === 'GET') {
    sendJson(res, 200, jobsView());
    return;
  }

  const retryMatch = /^\/api\/jobs\/([^/]+)\/retry$/.exec(pathname);
  if (retryMatch && method === 'POST') {
    const id = safeDecode(retryMatch[1]);
    if (!id) {
      sendJson(res, 400, { error: 'invalid_job' });
      return;
    }
    const result = jobQueue.retry(id);
    if (!result.ok) {
      const message =
        result.error === 'job_not_found'
          ? 'El trabajo no existe.'
          : result.error === 'retry_limit'
            ? 'Se alcanzó el límite de reintentos (2) para este trabajo.'
            : 'Solo se pueden reintentar trabajos fallidos.';
      audit.append({ action: 'job.retry', actor, ip, target: id, result: 'denied', detail: result.error });
      sendJson(res, result.code, { error: result.error, message });
      return;
    }
    audit.append({ action: 'job.retry', actor, ip, target: result.job.id, result: 'ok', detail: `reintento de ${id}` });
    broadcast('jobs', jobsView());
    sendJson(res, 202, { ok: true, job: jobView(result.job), queued: result.queued });
    return;
  }

  if (pathname === '/api/scheduler' && method === 'GET') {
    sendJson(res, 200, await getSchedulerStatus(false));
    return;
  }

  if (pathname === '/api/scheduler' && method === 'POST') {
    const body = await readJsonObject(req);
    const spec = normalizeSchedule(body);
    if (!spec) {
      sendJson(res, 400, { error: 'invalid_schedule', message: 'Horario no válido: hora HH:MM, al menos un día y jitter entre 0 y 7200.' });
      return;
    }
    writeScheduleFile(SCHEDULE_FILE, spec);
    updateEnvFile({ SCHEDULE_JITTER_MAX_SECONDS: String(spec.jitterMaxSeconds) });
    const result = await applySchedulerNow();
    audit.append({
      action: 'scheduler.apply',
      actor,
      ip,
      target: 'mybrute-bot.timer',
      result: result.ok ? 'ok' : 'error',
      detail: `${spec.enabled ? 'activado' : 'desactivado'} ${spec.time} UTC · unidades ${result.units.length}${result.systemctl.errors.length ? ` · ${result.systemctl.errors[0]}` : ''}`,
    });
    broadcast('overview', buildOverview());
    sendJson(res, 200, { ok: result.ok, schedule: spec, result });
    return;
  }

  if (pathname === '/api/config' && method === 'POST') {
    const body = await readJsonObject(req);
    const updates: Record<string, string> = {};
    if (body.dryRun !== undefined) {
      if (typeof body.dryRun !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_dry_run', message: 'dryRun debe ser booleano.' });
        return;
      }
      updates.DRY_RUN = body.dryRun ? 'true' : 'false';
    }
    if (body.levelUpStrategy !== undefined) {
      const strategy = String(body.levelUpStrategy);
      if (!(STRATEGIES as readonly string[]).includes(strategy)) {
        sendJson(res, 400, { error: 'invalid_strategy', message: 'Estrategia de level-up no válida.' });
        return;
      }
      const env = readEnvFile();
      if (strategy === 'webhook' && !env.LEVEL_UP_WEBHOOK_URL) {
        sendJson(res, 400, { error: 'webhook_url_required', message: 'LEVEL_UP_STRATEGY=webhook requiere LEVEL_UP_WEBHOOK_URL en .env.' });
        return;
      }
      updates.LEVEL_UP_STRATEGY = strategy;
    }
    if (body.levelUpRecommendOnly !== undefined) {
      if (typeof body.levelUpRecommendOnly !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_recommend_only', message: 'levelUpRecommendOnly debe ser booleano.' });
        return;
      }
      updates.LEVEL_UP_RECOMMEND_ONLY = body.levelUpRecommendOnly ? 'true' : 'false';
    }
    if (body.levelUpMinConfidence !== undefined) {
      const value = Number(body.levelUpMinConfidence);
      if (!Number.isFinite(value) || value < 0 || value > 1000) {
        sendJson(res, 400, { error: 'invalid_min_confidence', message: 'levelUpMinConfidence debe estar entre 0 y 1000.' });
        return;
      }
      updates.LEVEL_UP_MIN_CONFIDENCE = String(value);
    }
    if (body.levelUpMaxChained !== undefined) {
      const value = Number(body.levelUpMaxChained);
      if (!Number.isInteger(value) || value < 1 || value > 10) {
        sendJson(res, 400, { error: 'invalid_max_chained', message: 'levelUpMaxChained debe ser un entero entre 1 y 10.' });
        return;
      }
      updates.LEVEL_UP_MAX_CHAINED = String(value);
    }
    if (body.slotPurchase !== undefined) {
      const value = String(body.slotPurchase);
      if (!['off', 'auto', 'recommend'].includes(value)) {
        sendJson(res, 400, { error: 'invalid_slot_strategy', message: 'slotPurchase debe ser off, auto o recommend.' });
        return;
      }
      updates.SLOT_PURCHASE = value;
    }
    if (body.autoTournamentRegister !== undefined) {
      if (typeof body.autoTournamentRegister !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_auto_tournament', message: 'autoTournamentRegister debe ser booleano.' });
        return;
      }
      updates.AUTO_TOURNAMENT_REGISTER = body.autoTournamentRegister ? 'on' : 'off';
    }
    if (body.tournamentPreferredTime !== undefined) {
      const value = body.tournamentPreferredTime === null ? '' : String(body.tournamentPreferredTime).trim();
      if (value !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        sendJson(res, 400, { error: 'invalid_tournament_time', message: 'tournamentPreferredTime debe tener formato HH:MM o ser null.' });
        return;
      }
      updates.TOURNAMENT_PREFERRED_TIME = value;
    }
    if (body.tournamentJitterMaxSeconds !== undefined) {
      const value = Number(body.tournamentJitterMaxSeconds);
      if (!Number.isInteger(value) || value < 0 || value > 7200) {
        sendJson(res, 400, { error: 'invalid_tournament_jitter', message: 'tournamentJitterMaxSeconds debe ser un entero entre 0 y 7200.' });
        return;
      }
      updates.TOURNAMENT_JITTER_MAX_SECONDS = String(value);
    }
    if (body.createEnabled !== undefined) {
      if (typeof body.createEnabled !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_create_enabled', message: 'createEnabled debe ser booleano.' });
        return;
      }
      updates.CREATE_ENABLED = body.createEnabled ? 'true' : 'false';
    }
    if (body.createTargetBrutes !== undefined) {
      const value = Number(body.createTargetBrutes);
      if (!Number.isInteger(value) || value < 0 || value > 50) {
        sendJson(res, 400, { error: 'invalid_creation_target', message: 'createTargetBrutes debe ser un entero entre 0 y 50.' });
        return;
      }
      updates.CREATE_TARGET_BRUTES = String(value);
    }
    if (body.createAppearance !== undefined) {
      if (body.createAppearance !== 'random' && body.createAppearance !== 'fixed') {
        sendJson(res, 400, { error: 'invalid_appearance', message: 'createAppearance debe ser random o fixed.' });
        return;
      }
      updates.CREATE_APPEARANCE = body.createAppearance;
    }
    if (body.createNameTemplate !== undefined) {
      const value = String(body.createNameTemplate).trim();
      if (value.length < 1 || value.length > 60 || /[\u0000-\u001f\u007f]/.test(value)) {
        sendJson(res, 400, { error: 'invalid_name_template', message: 'La plantilla de nombre debe tener entre 1 y 60 caracteres sin saltos de línea.' });
        return;
      }
      updates.CREATE_NAME_TEMPLATE = value;
    }
    if (body.createNames !== undefined) {
      const raw = Array.isArray(body.createNames)
        ? body.createNames
        : typeof body.createNames === 'string'
          ? body.createNames.split(',')
          : null;
      if (!raw || raw.some((item) => typeof item !== 'string' || /[\u0000-\u001f\u007f]/.test(item))) {
        sendJson(res, 400, { error: 'invalid_names', message: 'createNames debe ser una lista de nombres sin saltos de línea.' });
        return;
      }
      updates.CREATE_NAMES = (raw as string[])
        .map((item) => item.trim())
        .filter(Boolean)
        .join(',');
    }
    if (body.createMaxPerRun !== undefined) {
      const value = Number(body.createMaxPerRun);
      if (!Number.isInteger(value) || value < 1 || value > 10) {
        sendJson(res, 400, { error: 'invalid_create_max', message: 'createMaxPerRun debe ser un entero entre 1 y 10.' });
        return;
      }
      updates.CREATE_MAX_PER_RUN = String(value);
    }
    if (body.createNameMaxAttempts !== undefined) {
      const value = Number(body.createNameMaxAttempts);
      if (!Number.isInteger(value) || value < 1 || value > 20) {
        sendJson(res, 400, { error: 'invalid_name_attempts', message: 'createNameMaxAttempts debe ser un entero entre 1 y 20.' });
        return;
      }
      updates.CREATE_NAME_MAX_ATTEMPTS = String(value);
    }
    if (body.slotMinReserve !== undefined || body.slotMaxBrutes !== undefined || body.slotMaxSpendPerRun !== undefined) {
      const checks: Array<[string, string, number, number]> = [
        ['slotMinReserve', 'SLOT_MIN_RESERVE', 0, 1000000],
        ['slotMaxSpendPerRun', 'SLOT_MAX_SPEND_PER_RUN', 0, 1000000],
        ['slotMaxBrutes', 'SLOT_MAX_BRUTES', 0, 100],
      ];
      for (const [field, envName, min, max] of checks) {
        if (body[field] === undefined) continue;
        const value = Number(body[field]);
        if (!Number.isInteger(value) || value < min || value > max) {
          sendJson(res, 400, { error: `invalid_${field}`, message: `${field} debe ser un entero entre ${min} y ${max}.` });
          return;
        }
        updates[envName] = String(value);
      }
    }
    if (body.slotAutoConfirm !== undefined) {
      if (typeof body.slotAutoConfirm !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_slot_auto_confirm', message: 'slotAutoConfirm debe ser booleano.' });
        return;
      }
      updates.SLOT_AUTO_CONFIRM = body.slotAutoConfirm ? 'true' : 'false';
    }
    if (body.scheduleJitterMaxSeconds !== undefined) {
      const jitter = Number(body.scheduleJitterMaxSeconds);
      if (!Number.isInteger(jitter) || jitter < 0 || jitter > 7200) {
        sendJson(res, 400, { error: 'invalid_jitter', message: 'El jitter debe ser un entero entre 0 y 7200 segundos.' });
        return;
      }
      updates.SCHEDULE_JITTER_MAX_SECONDS = String(jitter);
    }
    // Interruptores de la ejecución automática: misma definición que el cliente.
    for (const step of AUTOMATION_STEPS) {
      const value = body[step.configField];
      if (value === undefined) continue;
      if (typeof value !== 'boolean') {
        sendJson(res, 400, { error: `invalid_${step.configField}`, message: `${step.configField} debe ser booleano.` });
        return;
      }
      updates[step.envKey] = envValueForStep(step, value);
      if (step.id === 'tournament') updates.RUN_TOURNAMENTS = value ? 'true' : 'false';
    }
    if (body.syncTtlSeconds !== undefined) {
      const value = Number(body.syncTtlSeconds);
      if (!Number.isInteger(value) || value < 30 || value > 86400) {
        sendJson(res, 400, { error: 'invalid_sync_ttl', message: 'syncTtlSeconds debe ser un entero entre 30 y 86400.' });
        return;
      }
      updates.SYNC_TTL_SECONDS = String(value);
    }
    if (body.notifyEvents !== undefined) {
      if (body.notifyEvents !== null && !Array.isArray(body.notifyEvents)) {
        sendJson(res, 400, { error: 'invalid_notify_events', message: 'notifyEvents debe ser una lista de eventos o null.' });
        return;
      }
      const list = Array.isArray(body.notifyEvents) ? body.notifyEvents : [];
      const invalid = list.find((item) => typeof item !== 'string' || !(NOTIFY_EVENT_NAMES as readonly string[]).includes(item));
      if (invalid !== undefined) {
        sendJson(res, 400, { error: 'invalid_notify_events', message: 'Hay eventos de notificación no válidos.' });
        return;
      }
      updates.NOTIFY_EVENTS = (list as string[]).join(',');
    }
    if (Object.keys(updates).length === 0) {
      sendJson(res, 400, { error: 'no_changes', message: 'No hay cambios válidos que guardar.' });
      return;
    }
    updateEnvFile(updates);
    audit.append({ action: 'config.update', actor, ip, target: '.env', result: 'ok', detail: Object.keys(updates).join(',') });
    broadcast('overview', buildOverview());
    sendJson(res, 200, { ok: true, changed: Object.keys(updates), settings: effectiveSettings() });
    return;
  }

  if (pathname === '/api/run' && method === 'POST') {
    const body = await readJsonObject(req);
    const mode = String(body.mode ?? '');
    if (mode !== 'run' && mode !== 'dry-run' && mode !== 'scheduled') {
      sendJson(res, 400, { error: 'invalid_mode', message: 'Modo no válido.' });
      return;
    }
    if (mode === 'run' && body.confirm !== true) {
      sendJson(res, 409, { error: 'confirm_required', message: 'La ejecución real exige confirmación explícita.' });
      return;
    }
    const allowQueue = body.queue === true;
    const result = jobQueue.enqueue(mode, { allowQueue });
    if (!result.ok) {
      const message =
        result.error === 'queue_full'
          ? 'La cola de ejecuciones está llena (máximo 5). Espera a que terminen.'
          : 'El bot ya está en ejecución o el lockfile está activo.';
      sendJson(res, result.code, { error: result.error, message });
      return;
    }
    audit.append({
      action: 'job.start',
      actor,
      ip,
      target: result.job.id,
      result: 'ok',
      detail: `${mode}${allowQueue ? ' (encolado)' : ''}`,
    });
    broadcast('jobs', jobsView());
    sendJson(res, 202, { ok: true, job: jobView(result.job), queued: result.queued });
    return;
  }

  if (pathname === '/api/webhook/test' && method === 'POST') {
    const result = await runWorker('webhook-test.js', [], 60_000);
    audit.append({
      action: 'webhook.test',
      actor,
      ip,
      result: result.ok ? 'ok' : 'error',
      detail: typeof result.data?.error === 'string' ? result.data.error : result.ok ? 'entregado' : 'falló',
    });
    sendJson(res, 200, result.data ?? { ok: false, error: 'worker_failed' });
    return;
  }

  if (pathname === '/api/backups' && method === 'GET') {
    sendJson(res, 200, {
      backups: listBackups(BACKUPS_DIR),
      retention: BACKUP_KEEP,
      scheduleHint: 'Backup automático diario con labruta-backup.timer (lo instala config/systemd o scripts/install.sh).',
    });
    return;
  }

  if (pathname === '/api/backup' && method === 'POST') {
    const result = jobQueue.enqueue('backup', {});
    if (!result.ok) {
      sendJson(res, result.code, {
        error: result.error,
        message: 'El bot está en ejecución o el lockfile está activo. Espera para crear el backup.',
      });
      return;
    }
    audit.append({ action: 'backup.create', actor, ip, target: result.job.id, result: 'ok' });
    broadcast('jobs', jobsView());
    sendJson(res, 202, { ok: true, job: jobView(result.job) });
    return;
  }

  if (pathname === '/api/system/health' && method === 'GET') {
    const scheduler = await getSchedulerStatus();
    const accountsData = currentAccounts();
    const login = guidedLogin && !guidedLogin.terminal ? { accountId: guidedLogin.accountId, state: guidedLogin.state } : null;
    const health = collectSystemHealth({
      root: ROOT,
      version: VERSION,
      startedAtMs: STARTED_AT_MS,
      dataFiles: [
        { name: 'state.json', path: config.stateFile },
        { name: 'accounts.json', path: config.accountsFile },
        { name: 'jobs.json', path: JOBS_FILE },
        { name: 'audit.jsonl', path: AUDIT_FILE },
        { name: 'schedule.json', path: SCHEDULE_FILE },
        { name: '.env', path: ENV_FILE },
      ],
      lock: readLock(),
      job: {
        active: jobQueue.active()
          ? { id: jobQueue.active()?.id ?? '', kind: jobQueue.active()?.kind ?? '', startedAt: jobQueue.active()?.startedAt ?? null }
          : null,
        queued: jobQueue.pendingCount(),
      },
      sessions: { active: auth.activeCount() },
      login,
      scheduler,
      backupsDir: BACKUPS_DIR,
      diskPath: ROOT,
    });
    sendJson(res, 200, {
      ...health,
      accounts: sortedAccounts(accountsData).map((account) => ({
        id: account.id,
        label: account.label,
        state: account.session.state,
        checkedAt: account.session.checkedAt,
        lastSyncAt: account.lastSyncAt,
        excluded: account.excluded,
      })),
    });
    return;
  }

  const optionsMatch = /^\/api\/brutes\/([^/]+)\/levelup-options$/.exec(pathname);
  if (optionsMatch && method === 'GET') {
    const brute = safeDecode(optionsMatch[1]);
    if (!brute || !BRUTE_NAME.test(brute)) {
      sendJson(res, 400, { error: 'invalid_brute', message: 'Nombre de bruto no válido.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine.' });
      return;
    }
    const result = await runWorker('levelup-worker.js', ['list', brute], 120_000);
    audit.append({
      action: 'brute.levelup.list',
      actor,
      ip,
      target: brute,
      result: result.ok ? 'ok' : 'error',
      detail: typeof result.data?.error === 'string' ? result.data.error : 'opciones cargadas',
    });
    sendJson(res, 200, result.data ?? { ok: false, error: 'worker_failed' });
    return;
  }

  const chooseMatch = /^\/api\/brutes\/([^/]+)\/levelup-choose$/.exec(pathname);
  if (chooseMatch && method === 'POST') {
    const brute = safeDecode(chooseMatch[1]);
    const body = await readJsonObject(req);
    const index = Number(body.index);
    if (!brute || !BRUTE_NAME.test(brute) || !Number.isInteger(index) || index < 0) {
      sendJson(res, 400, { error: 'invalid_choice', message: 'Opción no válida.' });
      return;
    }
    if (guideBusy()) {
      sendJson(res, 409, { error: 'bot_busy', message: 'El bot está en ejecución o el lockfile está activo. Espera a que termine.' });
      return;
    }
    const result = await runWorker('levelup-worker.js', ['choose', brute, String(index)], 120_000);
    audit.append({
      action: 'brute.levelup.choose',
      actor,
      ip,
      target: brute,
      result: result.ok ? 'ok' : 'error',
      detail: result.ok
        ? `opción ${index}: ${String(result.data?.choiceLabel ?? '')}`.slice(0, 120)
        : typeof result.data?.error === 'string'
          ? result.data.error
          : 'error',
    });
    broadcast('overview', buildOverview());
    sendJson(res, 200, result.data ?? { ok: false, error: 'worker_failed' });
    return;
  }

  sendJson(res, 404, { error: 'not_found', message: 'Ruta no encontrada.' });
}

function guideBusy(): boolean {
  return Boolean(jobQueue.active()) || readLock().active || Boolean(guidedLogin && !guidedLogin.terminal);
}

// ---------------------------------------------------------------------------
// Estáticos y servidor
// ---------------------------------------------------------------------------

function streamReplayVideo(req: IncomingMessage, res: ServerResponse, file: string, fightId: string, download: boolean): void {
  let size = 0;
  try {
    const stats = statSync(file);
    if (!stats.isFile()) throw new Error('no es archivo');
    size = stats.size;
  } catch {
    sendJson(res, 404, { error: 'not_found', message: 'No se encontró el archivo de la grabación.' });
    return;
  }
  const headers: Record<string, string> = {
    'Content-Type': 'video/webm',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="pelea-${fightId}.webm"`,
  };
  const range = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
  let start = 0;
  let end = size - 1;
  let status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (match[1] === '' && match[2] === '')) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' });
      res.end();
      return;
    }
    const startRaw = match[1] ?? '';
    const endRaw = match[2] ?? '';
    if (startRaw === '') {
      const suffix = Number.parseInt(endRaw, 10);
      start = Math.max(0, size - suffix);
    } else {
      start = Number.parseInt(startRaw, 10);
      if (endRaw !== '') end = Math.min(size - 1, Number.parseInt(endRaw, 10));
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' });
      res.end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(end - start + 1);
  res.writeHead(status, headers);
  if ((req.method ?? '').toUpperCase() === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function resolveStatic(pathname: string): { full: string; type: string } | null {
  if (Object.prototype.hasOwnProperty.call(STATIC_FILES, pathname)) {
    const entry = STATIC_FILES[pathname];
    if (!entry) return null;
    return { full: path.join(WEB_DIR, entry.file), type: entry.type };
  }
  if (pathname.startsWith('/js/') && pathname.endsWith('.js')) {
    const rel = pathname.slice(1);
    if (rel.includes('..') || rel.includes('\\') || rel.includes('//') || rel.includes('\0')) return null;
    const base = path.resolve(WEB_DIR, 'js');
    const full = path.resolve(WEB_DIR, rel);
    if (!full.startsWith(`${base}${path.sep}`)) return null;
    return { full, type: 'text/javascript; charset=utf-8' };
  }
  return null;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();

    if (url.pathname.startsWith('/api/') || url.pathname === '/metrics') {
      await handleApi(req, res, url);
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Método no permitido.' });
      return;
    }
    if (url.pathname === '/strategies.js') {
      sendText(res, 200, 'text/javascript; charset=utf-8', clientStrategiesModule());
      return;
    }
    if (url.pathname === '/automation.js') {
      sendText(res, 200, 'text/javascript; charset=utf-8', clientAutomationModule());
      return;
    }
    const staticFile = resolveStatic(url.pathname);
    if (!staticFile) {
      sendText(res, 404, 'text/plain; charset=utf-8', 'No encontrado');
      return;
    }
    if (!existsSync(staticFile.full)) {
      sendText(res, 503, 'text/plain; charset=utf-8', 'Panel no compilado: faltan archivos en web/.');
      return;
    }
    sendText(res, 200, staticFile.type, readFileSync(staticFile.full));
  } catch (err) {
    if (err instanceof ApiError) {
      sendJson(res, err.status, { error: err.code, message: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('[labruta-web] error interno:', message);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal_error', message: 'Error interno del panel.' });
    else res.end();
  }
}

function requestHandler(req: IncomingMessage, res: ServerResponse): void {
  applySecurityHeaders(res, { isHttps: isSecureRequest(req, config.web.trustProxy) });
  void handleRequest(req, res);
}

const server = http.createServer(requestHandler);
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 100;
server.on('clientError', (_err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

let httpsServer: https.Server | null = null;

function startSsePoller(): void {
  const liveTimer = setInterval(pollLiveEvents, 400);
  liveTimer.unref?.();
  const timer = setInterval(() => {
    if (sseClients.size === 0) return;
    try {
      const overview = buildOverview();
      const overviewJson = JSON.stringify(overview);
      if (overviewJson !== lastOverviewJson) {
        lastOverviewJson = overviewJson;
        broadcast('overview', overview);
      }
      const logsKey = logFingerprint();
      if (logsKey !== lastLogsKey) {
        lastLogsKey = logsKey;
        broadcast('logs', readLogs({ level: null, event: null, q: null, limit: 150 }));
      }
      const jobsJson = JSON.stringify(jobsView());
      if (jobsJson !== lastJobsJson) {
        lastJobsJson = jobsJson;
        broadcast('jobs', JSON.parse(jobsJson) as unknown);
      }
      const loginJson = JSON.stringify({ login: loginView() });
      if (loginJson !== lastLoginJson) {
        lastLoginJson = loginJson;
        broadcast('login', JSON.parse(loginJson) as unknown);
      }
    } catch (err) {
      console.error('[labruta-web] error en el bucle SSE:', err instanceof Error ? err.message : String(err));
    }
  }, 1500);
  timer.unref?.();
}

initLiveFromDisk();
replayQueue.init();
try {
  replayStore.prune();
} catch {
  // La retención se reintenta en el siguiente arranque o limpieza periódica.
}
const replayPruneTimer = setInterval(
  () => {
    try {
      replayStore.prune();
    } catch {
      // sin permiso o directorio ocupado
    }
  },
  6 * 3600 * 1000,
);
replayPruneTimer.unref?.();

if (internalScheduler) {
  internalScheduler.start();
  console.log(`[labruta-web] scheduler interno activo (tick ${Math.round(15)}s)`);
}

if (config.keepalive.enabled) {
  const keepaliveTimer = setInterval(
    () => {
      void runScheduledKeepalive().catch(() => undefined);
    },
    Math.max(60_000, config.keepalive.intervalMinutes * 60_000),
  );
  keepaliveTimer.unref();
}

server.listen(config.web.port, config.web.host, () => {
  console.log(`[labruta-web] escuchando en http://${config.web.host}:${config.web.port} (v${VERSION})`);
  startSsePoller();
  startFreshnessPoller();
});

if (config.web.tls.enabled) {
  try {
    const cert = readFileSync(config.web.tls.certFile);
    const key = readFileSync(config.web.tls.keyFile);
    httpsServer = https.createServer({ cert, key }, requestHandler);
    httpsServer.requestTimeout = 30_000;
    httpsServer.headersTimeout = 15_000;
    httpsServer.listen(config.web.tls.port, config.web.host, () => {
      console.log(`[labruta-web] escuchando en https://${config.web.host}:${config.web.tls.port}`);
    });
    httpsServer.on('error', (err) => {
      console.error('[labruta-web] no se pudo iniciar HTTPS:', err.message);
    });
  } catch (err) {
    console.error(
      `[labruta-web] HTTPS nativo desactivado: no se pudo leer el certificado (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

function shutdown(signal: string): void {
  console.log(`[labruta-web] ${signal} recibido; cerrando panel`);
  closeAllSse();
  for (const client of [...liveClients.values()]) closeLiveClient(client.id);
  if (guidedLogin && guidedLogin.child.exitCode === null) guidedLogin.child.kill('SIGTERM');
  replayQueue.stop();
  internalScheduler?.stop();
  jobQueue.stop();
  server.close(() => process.exit(0));
  httpsServer?.close();
  setTimeout(() => process.exit(0), 4000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
