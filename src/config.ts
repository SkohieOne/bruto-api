// Carga y validación de configuración (variables de entorno + flags CLI) con Zod.
// Los flags CLI tienen prioridad sobre .env para --dry-run y --headed.

import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import { parseNameList, type CreationAppearance, type SlotPurchaseStrategy } from './creation.js';
import { ConfigError } from './errors.js';
import { LEVEL_UP_STRATEGIES, type LevelUpStrategy } from './levelup-strategies.js';

export type { LevelUpStrategy } from './levelup-strategies.js';
export type OpponentStrategy = 'first' | 'random' | 'lowest-level' | 'highest-level';
export type LogLevelName = 'debug' | 'info' | 'warn' | 'error';

export interface CliOptions {
  dryRun?: boolean;
  headed?: boolean;
  brute?: string;
  account?: string;
  /** Solo combates diarios: omite la inscripción en torneos. */
  fightsOnly?: boolean;
  /** Solo inscripción en torneos: omite el bucle de combates. */
  tournamentsOnly?: boolean;
}

export interface TimeoutsConfig {
  nav: number;
  action: number;
  authProbe: number;
  login: number;
  content: number;
  fightCreate: number;
}

export interface RetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface NotifierConfig {
  webhookUrl: string | null;
  telegramBotToken: string | null;
  telegramChatId: string | null;
  maxRetries: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  timeoutMs: number;
  /** Lista de eventos permitidos (NOTIFY_EVENTS) o null para notificar todos. */
  notifyEvents: string[] | null;
}

export interface AppConfig {
  baseUrl: string;
  gameTimezone: string;
  timeWindowStart: string;
  timeWindowEnd: string;
  headless: boolean;
  dryRun: boolean;
  bruteFilter: string | null;
  accountFilter: string | null;
  userDataDir: string;
  stateFile: string;
  accountsFile: string;
  lockFile: string;
  logDir: string;
  logLevel: LogLevelName;
  logMaxBytes: number;
  logMaxFiles: number;
  minDelayMs: number;
  maxDelayMs: number;
  maxActionsPerRun: number;
  maxFightsPerBrutePerDay: number;
  /** Inscripción automática global (AUTO_TOURNAMENT_REGISTER). */
  autoTournamentRegister: boolean;
  /** Compatibilidad: TOURNAMENTS_ENABLED y AUTO_TOURNAMENT_REGISTER activos. */
  tournamentsEnabled: boolean;
  /** Paso de combates diarios activado (RUN_FIGHTS; --fights-only/--tournaments-only). */
  runFights: boolean;
  /** Paso de inscripción en torneos activado (RUN_TOURNAMENTS; --fights-only/--tournaments-only). */
  runTournaments: boolean;
  /** Subida de nivel automática (RUN_LEVEL_UP). Si es false se pausa para elegir a mano. */
  runLevelUp: boolean;
  /** Sincronización automática de datos del sitio (AUTO_SYNC) y TTL en segundos. */
  autoSync: boolean;
  syncTtlSeconds: number;
  /** TTL de la lectura del historial de torneos (TOURNAMENT_SYNC_TTL_SECONDS). */
  tournamentSyncTtlSeconds: number;
  /** Hora preferida global (HH:MM, zona del juego) para inscribir; null = sin preferencia. */
  tournamentPreferredTime: string | null;
  /** Jitter máximo (s) de la ventana de inscripción global. */
  tournamentJitterMaxSeconds: number;
  opponentStrategy: OpponentStrategy;
  levelUpStrategy: LevelUpStrategy;
  /** Modo recomendación: la estrategia smart calcula y guarda la sugerencia sin pulsar nada. */
  levelUpRecommendOnly: boolean;
  /** Diferencia mínima (puntos) entre la mejor y la segunda opción para elegir sin pausar. */
  levelUpMinConfidence: number;
  /** Máximo de subidas de nivel encadenadas por bruto y ejecución. */
  levelUpMaxChained: number;
  /** Creación de brutos: desactivada por defecto. */
  createEnabled: boolean;
  /** Objetivo de brutos por cuenta (0 = sin objetivo). */
  createTargetBrutes: number;
  createNames: string[];
  createNameTemplate: string;
  createNameSuffixes: string[];
  createNameMaxAttempts: number;
  createMaxPerRun: number;
  createAppearance: CreationAppearance;
  /** Compra de slots con oro: off | auto | recommend. */
  slotPurchase: SlotPurchaseStrategy;
  slotMinReserve: number;
  /** Tope propio de brutos (0 = sin tope). */
  slotMaxBrutes: number;
  slotMaxSpendPerRun: number;
  slotAutoConfirm: boolean;
  /** Archivo JSONL de eventos en vivo (por defecto junto a STATE_FILE). */
  eventsFile: string;
  eventMaxBytes: number;
  eventMaxFiles: number;
  eventBufferSize: number;
  fightReplay: {
    enabled: boolean;
    retentionDays: number;
    maxMb: number;
    dir: string;
  };
  stream: {
    maxClients: number;
    heartbeatMs: number;
  };
  /** Grabación en vídeo del render real de la pelea (data/fights/<id>/replay.webm). */
  replayVideo: {
    enabled: boolean;
    width: number;
    height: number;
    fps: number;
    bitrateKbps: number;
    timeoutMs: number;
    maxDurationMs: number;
    settleMs: number;
    maxRetries: number;
    retryDelayMs: number;
    auto: boolean;
  };
  /** Almacén opcional de credenciales cifradas (AES-256-GCM). */
  credentials: {
    file: string;
    key: string | null;
    keyFile: string | null;
  };
  keepalive: {
    enabled: boolean;
    intervalMinutes: number;
  };
  levelUpWebhook: {
    url: string | null;
    token: string | null;
  };
  timeouts: TimeoutsConfig;
  retry: RetryConfig;
  notifier: NotifierConfig;
  web: {
    host: string;
    port: number;
    adminToken: string | null;
    trustProxy: boolean;
    cookieSecure: 'auto' | 'always' | 'never';
    publicOrigin: string | null;
    tls: {
      enabled: boolean;
      port: number;
      certFile: string;
      keyFile: string;
    };
  };
}

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const TRUE_VALUES = new Set(['1', 'true', 'yes', 'y', 'on', 'si', 'sí']);
const FALSE_VALUES = new Set(['0', 'false', 'no', 'n', 'off']);

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function boolEnv(fallback: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || value === '') return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (TRUE_VALUES.has(normalized)) return true;
      if (FALSE_VALUES.has(normalized)) return false;
    }
    return value;
  }, z.boolean().default(fallback));
}

function intEnv(fallback: number, min: number, max: number) {
  return z.preprocess(
    (value) => (value === undefined || value === '' ? undefined : value),
    z.coerce.number().int().min(min).max(max).default(fallback),
  );
}

function optionalUrlEnv() {
  return z.preprocess((value) => {
    if (value === undefined) return undefined;
    if (typeof value === 'string' && value.trim() === '') return undefined;
    return value;
  }, z.string().trim().refine(isHttpUrl, 'Debe ser una URL http(s) válida').optional());
}

function optionalTokenEnv() {
  return z.preprocess((value) => {
    if (value === undefined) return undefined;
    if (typeof value === 'string' && value.trim() === '') return undefined;
    return value;
  }, z.string().trim().min(1).optional());
}

const envSchema = z.object({
  BASE_URL: z.string().trim().refine(isHttpUrl, 'Debe ser una URL http(s) válida').default('https://mybrute.eternaltwin.org'),
  GAME_TIMEZONE: z.string().trim().refine(isValidTimezone, 'Zona horaria IANA inválida (ejemplos: UTC, Europe/Paris)').default('UTC'),
  TIME_WINDOW_START: z.string().regex(TIME_REGEX, 'Formato HH:MM (00:00-23:59)').default('00:00'),
  TIME_WINDOW_END: z.string().regex(TIME_REGEX, 'Formato HH:MM (00:00-23:59)').default('23:59'),

  HEADLESS: boolEnv(true),
  DRY_RUN: boolEnv(false),
  USER_DATA_DIR: z.string().trim().min(1).default('./data/browser-profile'),
  STATE_FILE: z.string().trim().min(1).default('./data/state.json'),
  ACCOUNTS_FILE: z.string().trim().optional(),
  LOCK_FILE: z.string().trim().min(1).default('./data/bot.lock'),

  MIN_DELAY_MS: intEnv(1200, 0, 600000),
  MAX_DELAY_MS: intEnv(4000, 0, 600000),
  MAX_ACTIONS_PER_RUN: intEnv(20, 1, 500),
  MAX_FIGHTS_PER_BRUTE_PER_DAY: intEnv(0, 0, 100),
  TOURNAMENTS_ENABLED: boolEnv(true),
  // Inscripción automática en torneos (on por defecto = comportamiento anterior).
  AUTO_TOURNAMENT_REGISTER: z.enum(['on', 'off']).default('on'),
  RUN_FIGHTS: boolEnv(true),
  RUN_TOURNAMENTS: boolEnv(true),
  RUN_LEVEL_UP: boolEnv(true),
  AUTO_SYNC: boolEnv(true),
  SYNC_TTL_SECONDS: intEnv(600, 30, 86400),
  TOURNAMENT_SYNC_TTL_SECONDS: intEnv(21600, 300, 604800),
  TOURNAMENT_PREFERRED_TIME: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional()
    .or(z.literal('')),
  TOURNAMENT_JITTER_MAX_SECONDS: intEnv(300, 0, 7200),
  OPPONENT_STRATEGY: z.enum(['first', 'random', 'lowest-level', 'highest-level']).default('first'),
  LEVEL_UP_STRATEGY: z.enum(LEVEL_UP_STRATEGIES).default('manual'),
  LEVEL_UP_RECOMMEND_ONLY: boolEnv(false),
  LEVEL_UP_MIN_CONFIDENCE: z.preprocess(
    (value) => (value === undefined || value === '' ? undefined : value),
    z.coerce.number().min(0).max(1000).default(5),
  ),
  LEVEL_UP_MAX_CHAINED: intEnv(3, 1, 10),
  CREATE_ENABLED: boolEnv(false),
  CREATE_TARGET_BRUTES: intEnv(0, 0, 50),
  CREATE_NAMES: z.string().trim().optional(),
  CREATE_NAME_TEMPLATE: z.string().trim().min(1).max(60).default('Brute-{n}'),
  CREATE_NAME_SUFFIXES: z.string().trim().optional(),
  CREATE_NAME_MAX_ATTEMPTS: intEnv(5, 1, 20),
  CREATE_MAX_PER_RUN: intEnv(1, 1, 10),
  CREATE_APPEARANCE: z.enum(['random', 'fixed']).default('random'),
  SLOT_PURCHASE: z.enum(['off', 'auto', 'recommend']).default('off'),
  SLOT_MIN_RESERVE: intEnv(0, 0, 1000000),
  SLOT_MAX_BRUTES: intEnv(0, 0, 100),
  SLOT_MAX_SPEND_PER_RUN: intEnv(1000, 0, 1000000),
  SLOT_AUTO_CONFIRM: boolEnv(false),
  LEVEL_UP_WEBHOOK_URL: optionalUrlEnv(),
  LEVEL_UP_WEBHOOK_TOKEN: optionalTokenEnv(),

  NAV_TIMEOUT_MS: intEnv(30000, 1000, 300000),
  ACTION_TIMEOUT_MS: intEnv(10000, 500, 300000),
  CONTENT_TIMEOUT_MS: intEnv(20000, 1000, 300000),
  AUTH_TIMEOUT_MS: intEnv(15000, 500, 300000),
  FIGHT_TIMEOUT_MS: intEnv(30000, 1000, 300000),
  LOGIN_TIMEOUT_MS: intEnv(300000, 5000, 3600000),

  MAX_TRANSIENT_RETRIES: intEnv(2, 0, 10),
  RETRY_BASE_DELAY_MS: intEnv(1000, 50, 60000),
  RETRY_MAX_DELAY_MS: intEnv(15000, 100, 600000),

  LOG_DIR: z.string().trim().min(1).default('./logs'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_MAX_SIZE_MB: intEnv(5, 1, 500),
  LOG_MAX_FILES: intEnv(5, 0, 50),

  WEBHOOK_URL: optionalUrlEnv(),
  TELEGRAM_BOT_TOKEN: optionalTokenEnv(),
  TELEGRAM_CHAT_ID: optionalTokenEnv(),
  WEBHOOK_MAX_RETRIES: intEnv(2, 0, 10),
  WEBHOOK_RETRY_BASE_DELAY_MS: intEnv(500, 50, 60000),
  WEBHOOK_RETRY_MAX_DELAY_MS: intEnv(5000, 100, 600000),
  WEBHOOK_TIMEOUT_MS: intEnv(8000, 1000, 60000),

  WEB_HOST: z.string().trim().min(1).default('127.0.0.1'),
  WEB_PORT: intEnv(3000, 1024, 65535),
  WEB_ADMIN_TOKEN: optionalTokenEnv(),
  // Confiar en X-Forwarded-For / X-Forwarded-Proto solo detrás de un proxy propio (nginx/Caddy).
  WEB_TRUST_PROXY: boolEnv(false),
  WEB_COOKIE_SECURE: z.enum(['auto', 'always', 'never']).default('auto'),
  WEB_PUBLIC_ORIGIN: optionalUrlEnv(),
  // HTTPS nativo opcional (alternativa al proxy inverso): certificado y clave PEM.
  WEB_TLS_ENABLED: boolEnv(false),
  WEB_TLS_PORT: intEnv(3443, 1024, 65535),
  WEB_TLS_CERT: z.string().trim().min(1).default('./certs/panel.crt'),
  WEB_TLS_KEY: z.string().trim().min(1).default('./certs/panel.key'),
  // Lista separada por comas de eventos a notificar (vacío = todos).
  NOTIFY_EVENTS: z.string().trim().optional(),

  // --- Actividad en vivo (data/events.jsonl) y repeticiones (data/fights) -----
  EVENTS_FILE: z.string().trim().optional(),
  EVENTS_MAX_SIZE_MB: intEnv(5, 1, 100),
  EVENTS_MAX_FILES: intEnv(3, 1, 20),
  EVENT_BUFFER_SIZE: intEnv(500, 50, 5000),
  FIGHT_REPLAY_ENABLED: boolEnv(true),
  FIGHT_REPLAY_RETENTION_DAYS: intEnv(30, 0, 3650),
  FIGHT_REPLAY_MAX_MB: intEnv(50, 1, 5000),
  FIGHT_REPLAY_DIR: z.string().trim().optional(),
  STREAM_MAX_CLIENTS: intEnv(8, 1, 50),
  STREAM_HEARTBEAT_MS: intEnv(15000, 1000, 60000),
  // --- Grabación del render real de la pelea (vídeo WebM del canvas oficial) ---
  FIGHT_VIDEO_ENABLED: boolEnv(true),
  REPLAY_WIDTH: intEnv(1000, 320, 1920),
  REPLAY_HEIGHT: intEnv(600, 180, 1080),
  REPLAY_FPS: intEnv(30, 5, 60),
  REPLAY_BITRATE_KBPS: intEnv(2000, 200, 20000),
  REPLAY_TIMEOUT_MS: intEnv(60000, 5000, 300000),
  REPLAY_MAX_DURATION_MS: intEnv(120000, 2000, 600000),
  REPLAY_SETTLE_MS: intEnv(1500, 0, 10000),
  REPLAY_MAX_RETRIES: intEnv(1, 0, 3),
  REPLAY_RETRY_DELAY_MS: intEnv(3000, 0, 60000),
  REPLAY_AUTO: boolEnv(true),
  // --- Login de cuentas del juego, credenciales cifradas y keepalive ---
  CREDENTIALS_FILE: z.string().trim().optional(),
  CREDENTIAL_KEY: z.string().trim().optional(),
  CREDENTIAL_KEY_FILE: z.string().trim().optional(),
  KEEPALIVE_ENABLED: boolEnv(true),
  KEEPALIVE_INTERVAL_MINUTES: intEnv(30, 5, 720),
});

function formatIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues
    .map((issue) => {
      const field = issue.path.length > 0 ? issue.path.map(String).join('.') : '(env)';
      return `- ${field}: ${issue.message}`;
    })
    .join('\n');
}

/** Subconjunto mínimo que necesita el cliente de API: el origen del sitio. */
export interface MyBruteConfig {
  baseUrl: string;
}

export function loadConfig(options: CliOptions = {}): AppConfig {
  // LABRUTA_ENV_FILE permite aislar tests y ejecuciones con otro archivo de entorno.
  const customEnv = process.env.LABRUTA_ENV_FILE?.trim();
  const envFile = customEnv ? path.resolve(process.cwd(), customEnv) : path.resolve(process.cwd(), '.env');
  const result = dotenv.config({ path: envFile, quiet: true, override: false });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code && code !== 'ENOENT') {
      throw new ConfigError(`No se pudo leer el archivo de entorno ${envFile}: ${result.error.message}`);
    }
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new ConfigError(`Variables de entorno inválidas:\n${formatIssues(parsed.error.issues)}`);
  }
  const env = parsed.data;

  if (env.TIME_WINDOW_START === env.TIME_WINDOW_END) {
    throw new ConfigError('TIME_WINDOW_START y TIME_WINDOW_END deben ser distintos (para 24 h usa 00:00 y 23:59).');
  }
  if (env.MAX_DELAY_MS < env.MIN_DELAY_MS) {
    throw new ConfigError('MAX_DELAY_MS debe ser mayor o igual que MIN_DELAY_MS.');
  }
  if (env.LEVEL_UP_STRATEGY === 'webhook' && !env.LEVEL_UP_WEBHOOK_URL) {
    throw new ConfigError('LEVEL_UP_STRATEGY=webhook requiere LEVEL_UP_WEBHOOK_URL.');
  }
  if (env.WEBHOOK_RETRY_MAX_DELAY_MS < env.WEBHOOK_RETRY_BASE_DELAY_MS) {
    throw new ConfigError('WEBHOOK_RETRY_MAX_DELAY_MS debe ser mayor o igual que WEBHOOK_RETRY_BASE_DELAY_MS.');
  }

  const brute = options.brute?.trim();
  const account = options.account?.trim();
  const autoTournamentRegister = env.AUTO_TOURNAMENT_REGISTER === 'on';
  const tournamentsEnabled = env.TOURNAMENTS_ENABLED && autoTournamentRegister;
  const runFights = env.RUN_FIGHTS && options.tournamentsOnly !== true;
  const runTournaments = env.RUN_TOURNAMENTS && tournamentsEnabled && options.fightsOnly !== true;
  const preferredRaw = typeof env.TOURNAMENT_PREFERRED_TIME === 'string' ? env.TOURNAMENT_PREFERRED_TIME.trim() : '';
  if (account && !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(account)) {
    throw new ConfigError('El ID de cuenta (--account) no es válido.');
  }
  const notifyEvents = (env.NOTIFY_EVENTS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const cwd = process.cwd();
  const stateFile = path.resolve(cwd, env.STATE_FILE);
  const accountsFile =
    env.ACCOUNTS_FILE && env.ACCOUNTS_FILE.length > 0
      ? path.resolve(cwd, env.ACCOUNTS_FILE)
      : path.join(path.dirname(stateFile), 'accounts.json');
  const eventsFile =
    env.EVENTS_FILE && env.EVENTS_FILE.length > 0 ? path.resolve(cwd, env.EVENTS_FILE) : path.join(path.dirname(stateFile), 'events.jsonl');
  const fightReplayDir =
    env.FIGHT_REPLAY_DIR && env.FIGHT_REPLAY_DIR.length > 0
      ? path.resolve(cwd, env.FIGHT_REPLAY_DIR)
      : path.join(path.dirname(stateFile), 'fights');
  const credentialsFile =
    env.CREDENTIALS_FILE && env.CREDENTIALS_FILE.length > 0
      ? path.resolve(cwd, env.CREDENTIALS_FILE)
      : path.join(path.dirname(stateFile), 'credentials.json');

  return {
    baseUrl: env.BASE_URL.replace(/\/+$/, ''),
    gameTimezone: env.GAME_TIMEZONE,
    timeWindowStart: env.TIME_WINDOW_START,
    timeWindowEnd: env.TIME_WINDOW_END,
    headless: options.headed === true ? false : env.HEADLESS,
    dryRun: env.DRY_RUN || options.dryRun === true,
    bruteFilter: brute && brute.length > 0 ? brute : null,
    accountFilter: account && account.length > 0 ? account : null,
    userDataDir: path.resolve(cwd, env.USER_DATA_DIR),
    stateFile,
    accountsFile,
    lockFile: path.resolve(cwd, env.LOCK_FILE),
    logDir: path.resolve(cwd, env.LOG_DIR),
    logLevel: env.LOG_LEVEL,
    logMaxBytes: env.LOG_MAX_SIZE_MB * 1024 * 1024,
    logMaxFiles: env.LOG_MAX_FILES,
    minDelayMs: env.MIN_DELAY_MS,
    maxDelayMs: env.MAX_DELAY_MS,
    maxActionsPerRun: env.MAX_ACTIONS_PER_RUN,
    maxFightsPerBrutePerDay: env.MAX_FIGHTS_PER_BRUTE_PER_DAY,
    autoTournamentRegister,
    tournamentsEnabled,
    runFights,
    runTournaments,
    runLevelUp: env.RUN_LEVEL_UP,
    autoSync: env.AUTO_SYNC,
    syncTtlSeconds: env.SYNC_TTL_SECONDS,
    tournamentSyncTtlSeconds: env.TOURNAMENT_SYNC_TTL_SECONDS,
    tournamentPreferredTime: preferredRaw.length > 0 ? preferredRaw : null,
    tournamentJitterMaxSeconds: env.TOURNAMENT_JITTER_MAX_SECONDS,
    opponentStrategy: env.OPPONENT_STRATEGY,
    levelUpStrategy: env.LEVEL_UP_STRATEGY,
    levelUpRecommendOnly: env.LEVEL_UP_RECOMMEND_ONLY,
    levelUpMinConfidence: env.LEVEL_UP_MIN_CONFIDENCE,
    levelUpMaxChained: env.LEVEL_UP_MAX_CHAINED,
    createEnabled: env.CREATE_ENABLED,
    createTargetBrutes: env.CREATE_TARGET_BRUTES,
    createNames: parseNameList(env.CREATE_NAMES),
    createNameTemplate: env.CREATE_NAME_TEMPLATE,
    createNameSuffixes: parseNameList(env.CREATE_NAME_SUFFIXES ?? 'x,q,z'),
    createNameMaxAttempts: env.CREATE_NAME_MAX_ATTEMPTS,
    createMaxPerRun: env.CREATE_MAX_PER_RUN,
    createAppearance: env.CREATE_APPEARANCE,
    slotPurchase: env.SLOT_PURCHASE,
    slotMinReserve: env.SLOT_MIN_RESERVE,
    slotMaxBrutes: env.SLOT_MAX_BRUTES,
    slotMaxSpendPerRun: env.SLOT_MAX_SPEND_PER_RUN,
    slotAutoConfirm: env.SLOT_AUTO_CONFIRM,
    eventsFile,
    eventMaxBytes: env.EVENTS_MAX_SIZE_MB * 1024 * 1024,
    eventMaxFiles: env.EVENTS_MAX_FILES,
    eventBufferSize: env.EVENT_BUFFER_SIZE,
    fightReplay: {
      enabled: env.FIGHT_REPLAY_ENABLED,
      retentionDays: env.FIGHT_REPLAY_RETENTION_DAYS,
      maxMb: env.FIGHT_REPLAY_MAX_MB,
      dir: fightReplayDir,
    },
    stream: {
      maxClients: env.STREAM_MAX_CLIENTS,
      heartbeatMs: env.STREAM_HEARTBEAT_MS,
    },
    replayVideo: {
      enabled: env.FIGHT_VIDEO_ENABLED,
      width: env.REPLAY_WIDTH,
      height: env.REPLAY_HEIGHT,
      fps: env.REPLAY_FPS,
      bitrateKbps: env.REPLAY_BITRATE_KBPS,
      timeoutMs: env.REPLAY_TIMEOUT_MS,
      maxDurationMs: env.REPLAY_MAX_DURATION_MS,
      settleMs: env.REPLAY_SETTLE_MS,
      maxRetries: env.REPLAY_MAX_RETRIES,
      retryDelayMs: env.REPLAY_RETRY_DELAY_MS,
      auto: env.REPLAY_AUTO,
    },
    credentials: {
      file: credentialsFile,
      key: env.CREDENTIAL_KEY && env.CREDENTIAL_KEY.length > 0 ? env.CREDENTIAL_KEY : null,
      keyFile: env.CREDENTIAL_KEY_FILE && env.CREDENTIAL_KEY_FILE.length > 0 ? path.resolve(cwd, env.CREDENTIAL_KEY_FILE) : null,
    },
    keepalive: {
      enabled: env.KEEPALIVE_ENABLED,
      intervalMinutes: env.KEEPALIVE_INTERVAL_MINUTES,
    },
    levelUpWebhook: {
      url: env.LEVEL_UP_WEBHOOK_URL ?? null,
      token: env.LEVEL_UP_WEBHOOK_TOKEN ?? null,
    },
    timeouts: {
      nav: env.NAV_TIMEOUT_MS,
      action: env.ACTION_TIMEOUT_MS,
      authProbe: env.AUTH_TIMEOUT_MS,
      login: env.LOGIN_TIMEOUT_MS,
      content: env.CONTENT_TIMEOUT_MS,
      fightCreate: env.FIGHT_TIMEOUT_MS,
    },
    retry: {
      maxRetries: env.MAX_TRANSIENT_RETRIES,
      baseDelayMs: env.RETRY_BASE_DELAY_MS,
      maxDelayMs: env.RETRY_MAX_DELAY_MS,
    },
    notifier: {
      webhookUrl: env.WEBHOOK_URL ?? null,
      telegramBotToken: env.TELEGRAM_BOT_TOKEN ?? null,
      telegramChatId: env.TELEGRAM_CHAT_ID ?? null,
      maxRetries: env.WEBHOOK_MAX_RETRIES,
      retryBaseDelayMs: env.WEBHOOK_RETRY_BASE_DELAY_MS,
      retryMaxDelayMs: env.WEBHOOK_RETRY_MAX_DELAY_MS,
      timeoutMs: env.WEBHOOK_TIMEOUT_MS,
      notifyEvents: notifyEvents.length > 0 ? notifyEvents : null,
    },
    web: {
      host: env.WEB_HOST,
      port: env.WEB_PORT,
      adminToken: env.WEB_ADMIN_TOKEN ?? null,
      trustProxy: env.WEB_TRUST_PROXY,
      cookieSecure: env.WEB_COOKIE_SECURE,
      publicOrigin: env.WEB_PUBLIC_ORIGIN ?? null,
      tls: {
        enabled: env.WEB_TLS_ENABLED,
        port: env.WEB_TLS_PORT,
        certFile: path.resolve(cwd, env.WEB_TLS_CERT),
        keyFile: path.resolve(cwd, env.WEB_TLS_KEY),
      },
    },
  };
}
