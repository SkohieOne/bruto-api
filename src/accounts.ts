// Cuentas del juego y preferencias por cuenta/bruto para el panel web y el bot.
// No guarda contraseñas, cookies ni tokens: solo metadatos (etiqueta, perfil
// aislado de Chromium, estado de sesión y última sincronización) y las
// preferencias de gestión (estrategia LEVEL_UP, bruto principal, excluido).

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { LevelUpStrategy } from './config.js';
import type { SlotPurchaseStrategyOrInherit } from './creation.js';
import { buildProfileNameSchema, smartWeightsSchema, type BuildProfileName, type SmartWeights } from './data/build-profiles.js';
import { isStrategyOrInherit, LEVEL_UP_STRATEGIES, STRATEGY_OR_INHERIT, type StrategyOrInherit } from './levelup-strategies.js';

export const DEFAULT_ACCOUNT_ID = 'default';
// Reexportadas desde la única fuente de verdad (src/levelup-strategies.ts).
export { LEVEL_UP_STRATEGIES };
export const STRATEGY_OR_INHERIT_VALUES = STRATEGY_OR_INHERIT;
export type { StrategyOrInherit };
export { isStrategyOrInherit };

export type AccountSessionState = 'unknown' | 'pending_login' | 'active' | 'expired' | 'challenge' | 'error';

export interface AccountSession {
  state: AccountSessionState;
  checkedAt: string | null;
  message: string | null;
  /** Último login correcto con credenciales o asistido. */
  lastLoginAt?: string | null;
  /** Próxima comprobación ligera (keepalive) programada. */
  nextKeepaliveAt?: string | null;
  /** Caducidad estimada si el sitio la da a conocer (si no, null = desconocida). */
  expiresAt?: string | null;
}

export interface AccountSchedule {
  enabled: boolean;
  /** Hora HH:MM en UTC. */
  time: string;
  /** Días de la semana (0=domingo … 6=sábado). */
  days: number[];
  jitterMaxSeconds: number;
}

export interface AccountLimits {
  /** null = heredar MAX_ACTIONS_PER_RUN global. */
  maxActionsPerRun: number | null;
  /** null = heredar MAX_FIGHTS_PER_BRUTE_PER_DAY global. */
  maxFightsPerBrutePerDay: number | null;
  /** null = heredar TOURNAMENTS_ENABLED global. */
  tournamentsEnabled: boolean | null;
}

export const DEFAULT_ACCOUNT_SCHEDULE: AccountSchedule = {
  enabled: false,
  time: '00:20',
  days: [0, 1, 2, 3, 4, 5, 6],
  jitterMaxSeconds: 300,
};

export const DEFAULT_ACCOUNT_LIMITS: AccountLimits = {
  maxActionsPerRun: null,
  maxFightsPerBrutePerDay: null,
  tournamentsEnabled: null,
};

export const SLOT_PURCHASE_OR_INHERIT_VALUES = ['inherit', 'off', 'auto', 'recommend'] as const;

/** Inscripción automática en torneos: heredar, activada u desactivada. */
export const TOURNAMENT_AUTO_VALUES = ['inherit', 'on', 'off'] as const;
export type TournamentAutoSetting = (typeof TOURNAMENT_AUTO_VALUES)[number];
export function isTournamentAuto(value: unknown): value is TournamentAutoSetting {
  return typeof value === 'string' && (TOURNAMENT_AUTO_VALUES as readonly string[]).includes(value);
}
const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Estado leído de la UI (oro, coste del siguiente slot, nº de brutos) y capacidades derivadas. */
export interface AccountCreationState {
  bruteCount: number | null;
  gold: number | null;
  nextSlotCost: number | null;
  slotsAvailable: number | null;
  freeSlotAvailable: boolean | null;
  canCreate: boolean | null;
  canBuySlot: boolean | null;
  updatedAt: string | null;
}

export function freshCreationState(): AccountCreationState {
  return {
    bruteCount: null,
    gold: null,
    nextSlotCost: null,
    slotsAvailable: null,
    freeSlotAvailable: null,
    canCreate: null,
    canBuySlot: null,
    updatedAt: null,
  };
}

export interface AccountRecord {
  id: string;
  label: string;
  /** Usuario de EternalTwin (no secreto; la contraseña nunca se guarda aquí). */
  username?: string | null;
  /** Ruta del perfil persistente de Chromium (relativa al proyecto o absoluta). */
  profileDir: string;
  isDefault: boolean;
  createdAt: string;
  lastSyncAt: string | null;
  session: AccountSession;
  levelUpStrategy: StrategyOrInherit;
  /** Cuenta excluida: sus brutos no se procesan en ejecuciones automáticas. */
  excluded: boolean;
  schedule: AccountSchedule;
  limits: AccountLimits;
  /** Hora preferida (HH:MM UTC) para inscribir en torneos; null = heredar global. */
  tournamentPreferredTime?: string | null;
  /** Jitter máximo (s) de la ventana de inscripción; null = heredar global. */
  tournamentJitterMaxSeconds?: number | null;
  /** Objetivo de brutos de la cuenta (null = heredar CREATE_TARGET_BRUTES global). */
  createTargetBrutes: number | null;
  /** Estrategia de compra de slots de la cuenta (inherit = usar SLOT_PURCHASE global). */
  slotPurchase: SlotPurchaseStrategyOrInherit;
  /** Instante de la última compra de slot confirmada por una persona (autoriza gastos auto). */
  slotSpendConfirmedAt: string | null;
  creation: AccountCreationState;
}

export interface BruteSettings {
  accountId: string | null;
  primary: boolean;
  excluded: boolean;
  levelUpStrategy: StrategyOrInherit;
  /** Perfil de build para la estrategia smart (por bruto). */
  buildProfile: BuildProfileName;
  /** Pesos personalizados del motor smart (null = usar los del perfil). */
  buildWeights: SmartWeights | null;
  /** Inscripción automática en torneos (inherit = cuenta → global). */
  tournamentAuto?: TournamentAutoSetting;
  /** Hora preferida (HH:MM UTC) por bruto; null = heredar de la cuenta/global. */
  tournamentPreferredTime?: string | null;
  /** Jitter máximo (s) por bruto; null = heredar de la cuenta/global. */
  tournamentJitterMaxSeconds?: number | null;
}

export interface AccountsFile {
  schemaVersion: 1;
  updatedAt: string;
  accounts: Record<string, AccountRecord>;
  brutes: Record<string, BruteSettings>;
}

export type AccountsErrorCode =
  | 'invalid_label'
  | 'invalid_id'
  | 'duplicate_id'
  | 'invalid_strategy'
  | 'unknown_account'
  | 'protected_account'
  | 'invalid_brute'
  | 'invalid_account_ref'
  | 'invalid_schedule'
  | 'invalid_limits'
  | 'invalid_profile'
  | 'invalid_weights'
  | 'invalid_tournament_time'
  | 'invalid_tournament_jitter'
  | 'invalid_tournament_auto'
  | 'invalid_slot_strategy'
  | 'invalid_creation_target';

export class AccountsError extends Error {
  constructor(public readonly code: AccountsErrorCode) {
    super(code);
    this.name = 'AccountsError';
  }
}

const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const BRUTE_NAME_RE = /^[A-Za-z0-9_-]{1,60}$/;

const sessionSchema = z.object({
  state: z.enum(['unknown', 'pending_login', 'active', 'expired', 'challenge', 'error']).default('unknown'),
  checkedAt: z.string().nullable().default(null),
  message: z.string().nullable().default(null),
  lastLoginAt: z.string().nullable().default(null),
  nextKeepaliveAt: z.string().nullable().default(null),
  expiresAt: z.string().nullable().default(null),
});

const accountScheduleSchema = z.object({
  enabled: z.boolean(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days: z.array(z.number().int().min(0).max(6)).min(1),
  jitterMaxSeconds: z.number().int().min(0).max(7200),
});

const accountLimitsSchema = z.object({
  maxActionsPerRun: z.number().int().min(1).max(500).nullable(),
  maxFightsPerBrutePerDay: z.number().int().min(0).max(100).nullable(),
  tournamentsEnabled: z.boolean().nullable(),
});

const creationStateSchema = z.object({
  bruteCount: z.number().int().nullable().default(null),
  gold: z.number().int().nullable().default(null),
  nextSlotCost: z.number().int().nullable().default(null),
  slotsAvailable: z.number().int().nullable().default(null),
  freeSlotAvailable: z.boolean().nullable().default(null),
  canCreate: z.boolean().nullable().default(null),
  canBuySlot: z.boolean().nullable().default(null),
  updatedAt: z.string().nullable().default(null),
});

const accountSchema = z.object({
  id: z.string(),
  label: z.string(),
  username: z.string().nullable().default(null),
  profileDir: z.string(),
  isDefault: z.boolean().default(false),
  createdAt: z.string(),
  lastSyncAt: z.string().nullable().default(null),
  session: sessionSchema.default({
    state: 'unknown',
    checkedAt: null,
    message: null,
    lastLoginAt: null,
    nextKeepaliveAt: null,
    expiresAt: null,
  }),
  levelUpStrategy: z.enum(STRATEGY_OR_INHERIT_VALUES).default('inherit'),
  excluded: z.boolean().default(false),
  tournamentPreferredTime: z.string().regex(TIME_HHMM_RE).nullable().default(null),
  tournamentJitterMaxSeconds: z.number().int().min(0).max(7200).nullable().default(null),
  schedule: accountScheduleSchema.default({ ...DEFAULT_ACCOUNT_SCHEDULE, days: [...DEFAULT_ACCOUNT_SCHEDULE.days] }),
  limits: accountLimitsSchema.default({ ...DEFAULT_ACCOUNT_LIMITS }),
  createTargetBrutes: z.number().int().min(1).max(50).nullable().default(null),
  slotPurchase: z.enum(SLOT_PURCHASE_OR_INHERIT_VALUES).default('inherit'),
  slotSpendConfirmedAt: z.string().nullable().default(null),
  creation: creationStateSchema.default({
    bruteCount: null,
    gold: null,
    nextSlotCost: null,
    slotsAvailable: null,
    freeSlotAvailable: null,
    canCreate: null,
    canBuySlot: null,
    updatedAt: null,
  }),
});

const bruteSettingsSchema = z.object({
  accountId: z.string().nullable().default(null),
  primary: z.boolean().default(false),
  excluded: z.boolean().default(false),
  levelUpStrategy: z.enum(STRATEGY_OR_INHERIT_VALUES).default('inherit'),
  buildProfile: buildProfileNameSchema.default('balanced'),
  buildWeights: smartWeightsSchema.nullable().default(null),
  tournamentAuto: z.enum(TOURNAMENT_AUTO_VALUES).default('inherit'),
  tournamentPreferredTime: z.string().regex(TIME_HHMM_RE).nullable().default(null),
  tournamentJitterMaxSeconds: z.number().int().min(0).max(7200).nullable().default(null),
});

const accountsFileSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string(),
  accounts: z.record(z.string(), accountSchema).default({}),
  brutes: z.record(z.string(), bruteSettingsSchema).default({}),
});

export function freshAccounts(): AccountsFile {
  return { schemaVersion: 1, updatedAt: new Date().toISOString(), accounts: {}, brutes: {} };
}

export function isValidAccountId(id: string): boolean {
  return ACCOUNT_ID_RE.test(id);
}

/** Convierte la ruta del perfil a relativa al proyecto si está dentro de él. */
export function relativizeProfileDir(profileDir: string, cwd: string = process.cwd()): string {
  const abs = path.resolve(cwd, profileDir);
  const rel = path.relative(path.resolve(cwd), abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return `./${rel.split(path.sep).join('/')}`;
  }
  return profileDir.split('\\').join('/');
}

export function resolveProfileDir(profileDir: string, cwd: string = process.cwd()): string {
  return path.resolve(cwd, profileDir);
}

export interface AccountContext {
  cwd?: string;
  defaultProfileDir: string;
}

/** Garantiza que existe la cuenta principal (perfil existente del bot). */
export function ensureDefaultAccount(data: AccountsFile, ctx: AccountContext, now: Date = new Date()): AccountRecord {
  const existing = Object.values(data.accounts).find((account) => account.isDefault);
  if (existing) return existing;
  const id = data.accounts[DEFAULT_ACCOUNT_ID] ? `principal-${Date.now().toString(36)}` : DEFAULT_ACCOUNT_ID;
  const account: AccountRecord = {
    id,
    label: 'Cuenta principal',
    profileDir: relativizeProfileDir(ctx.defaultProfileDir, ctx.cwd),
    isDefault: true,
    createdAt: now.toISOString(),
    lastSyncAt: null,
    session: { state: 'unknown', checkedAt: null, message: null },
    levelUpStrategy: 'inherit',
    excluded: false,
    tournamentPreferredTime: null,
    tournamentJitterMaxSeconds: null,
    schedule: { ...DEFAULT_ACCOUNT_SCHEDULE, days: [...DEFAULT_ACCOUNT_SCHEDULE.days] },
    limits: { ...DEFAULT_ACCOUNT_LIMITS },
    createTargetBrutes: null,
    slotPurchase: 'inherit',
    slotSpendConfirmedAt: null,
    creation: freshCreationState(),
  };
  data.accounts[id] = account;
  return account;
}

/** Lee accounts.json de forma tolerante (archivo ausente o corrupto → estructura nueva). */
export function readAccounts(filePath: string, _ctx: AccountContext): AccountsFile {
  if (!existsSync(filePath)) return freshAccounts();
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = accountsFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return freshAccounts();
    return parsed.data;
  } catch {
    return freshAccounts();
  }
}

/** Carga con la cuenta principal garantizada (sin escribir en disco). */
export function loadAccounts(filePath: string, ctx: AccountContext, now: Date = new Date()): AccountsFile {
  const data = readAccounts(filePath, ctx);
  ensureDefaultAccount(data, ctx, now);
  return data;
}

export function writeAccounts(filePath: string, data: AccountsFile, now: Date = new Date()): void {
  data.updatedAt = now.toISOString();
  const dir = path.dirname(filePath);
  const tmp = `${filePath}.tmp-${process.pid}`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    renameSync(tmp, filePath);
  } catch {
    rmSync(filePath, { force: true });
    renameSync(tmp, filePath);
  }
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows no aplica permisos POSIX.
  }
}

/** Igual que loadAccounts pero nunca lanza: devuelve null si no se puede leer. */
export function loadAccountsSafe(
  filePath: string,
  defaultProfileDir = './data/browser-profile',
  cwd: string = process.cwd(),
): AccountsFile | null {
  try {
    if (!filePath) return null;
    return loadAccounts(filePath, { cwd, defaultProfileDir });
  } catch {
    return null;
  }
}

function slugify(label: string): string {
  const base = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return base.length >= 2 ? base : 'cuenta';
}

/** Crea una cuenta nueva con perfil aislado y estado de sesión pendiente de login. */
export function createAccount(
  data: AccountsFile,
  input: { label: string; id?: string | null; username?: string | null },
  ctx: AccountContext,
  now: Date = new Date(),
): AccountRecord {
  ensureDefaultAccount(data, ctx, now);
  const label = (input.label ?? '').trim();
  // Sin caracteres de control: la etiqueta se usa en la Description de unidades systemd.
  if (label.length < 2 || label.length > 40 || /[\u0000-\u001f\u007f]/.test(label)) throw new AccountsError('invalid_label');

  let id: string;
  if (input.id && input.id.trim().length > 0) {
    id = input.id.trim().toLowerCase();
    if (!isValidAccountId(id)) throw new AccountsError('invalid_id');
    if (data.accounts[id]) throw new AccountsError('duplicate_id');
  } else {
    const base = slugify(label);
    id = base;
    let suffix = 2;
    while (data.accounts[id] || !isValidAccountId(id)) {
      id = `${base.slice(0, 26)}-${suffix}`;
      suffix += 1;
    }
  }

  const profileDir = relativizeProfileDir(path.join('data', 'profiles', id), ctx.cwd);
  const account: AccountRecord = {
    id,
    label,
    username: input.username ? input.username.trim().slice(0, 120) : null,
    profileDir,
    isDefault: false,
    createdAt: now.toISOString(),
    lastSyncAt: null,
    session: { state: 'pending_login', checkedAt: null, message: null, lastLoginAt: null, nextKeepaliveAt: null, expiresAt: null },
    levelUpStrategy: 'inherit',
    excluded: false,
    tournamentPreferredTime: null,
    tournamentJitterMaxSeconds: null,
    schedule: { ...DEFAULT_ACCOUNT_SCHEDULE, days: [...DEFAULT_ACCOUNT_SCHEDULE.days] },
    limits: { ...DEFAULT_ACCOUNT_LIMITS },
    createTargetBrutes: null,
    slotPurchase: 'inherit',
    slotSpendConfirmedAt: null,
    creation: freshCreationState(),
  };
  data.accounts[id] = account;
  return account;
}

export function removeAccount(data: AccountsFile, id: string): void {
  const account = data.accounts[id];
  if (!account) throw new AccountsError('unknown_account');
  if (account.isDefault) throw new AccountsError('protected_account');
  delete data.accounts[id];
  for (const settings of Object.values(data.brutes)) {
    if (settings.accountId === id) settings.accountId = null;
  }
}

export function updateAccountSession(
  data: AccountsFile,
  id: string,
  state: AccountSessionState,
  message: string | null = null,
  now: Date = new Date(),
  extra: Partial<Pick<AccountSession, 'lastLoginAt' | 'nextKeepaliveAt' | 'expiresAt'>> = {},
): AccountRecord {
  const account = data.accounts[id];
  if (!account) throw new AccountsError('unknown_account');
  account.session = {
    state,
    checkedAt: now.toISOString(),
    message,
    lastLoginAt: extra.lastLoginAt !== undefined ? extra.lastLoginAt : (account.session.lastLoginAt ?? null),
    nextKeepaliveAt: extra.nextKeepaliveAt !== undefined ? extra.nextKeepaliveAt : (account.session.nextKeepaliveAt ?? null),
    expiresAt: extra.expiresAt !== undefined ? extra.expiresAt : (account.session.expiresAt ?? null),
  };
  data.updatedAt = now.toISOString();
  return account;
}

export function setAccountStrategy(data: AccountsFile, id: string, strategy: string): AccountRecord {
  return setAccountOptions(data, id, { levelUpStrategy: strategy });
}

export interface AccountOptionsPatch {
  levelUpStrategy?: string;
  excluded?: boolean;
  schedule?: unknown;
  limits?: unknown;
  createTargetBrutes?: unknown;
  slotPurchase?: unknown;
  tournamentPreferredTime?: unknown;
  tournamentJitterMaxSeconds?: unknown;
}

/** Actualiza estrategia, exclusión, horario y límites de una cuenta con validación estricta. */
export function setAccountOptions(data: AccountsFile, id: string, patch: AccountOptionsPatch, now: Date = new Date()): AccountRecord {
  const account = data.accounts[id];
  if (!account) throw new AccountsError('unknown_account');
  if (patch.levelUpStrategy !== undefined) {
    if (!isStrategyOrInherit(patch.levelUpStrategy)) throw new AccountsError('invalid_strategy');
    account.levelUpStrategy = patch.levelUpStrategy;
  }
  if (patch.excluded !== undefined) {
    if (typeof patch.excluded !== 'boolean') throw new AccountsError('invalid_account_ref');
    account.excluded = patch.excluded;
  }
  if (patch.schedule !== undefined) {
    if (!patch.schedule || typeof patch.schedule !== 'object' || Array.isArray(patch.schedule)) throw new AccountsError('invalid_schedule');
    const merged = { ...account.schedule, ...(patch.schedule as Record<string, unknown>) };
    const parsed = accountScheduleSchema.safeParse(merged);
    if (!parsed.success) throw new AccountsError('invalid_schedule');
    account.schedule = { ...parsed.data, days: [...new Set(parsed.data.days)].sort((a, b) => a - b) };
  }
  if (patch.limits !== undefined) {
    if (!patch.limits || typeof patch.limits !== 'object' || Array.isArray(patch.limits)) throw new AccountsError('invalid_limits');
    const merged = { ...account.limits, ...(patch.limits as Record<string, unknown>) };
    const parsed = accountLimitsSchema.safeParse(merged);
    if (!parsed.success) throw new AccountsError('invalid_limits');
    account.limits = { ...parsed.data };
  }
  if (patch.createTargetBrutes !== undefined) {
    if (patch.createTargetBrutes === null) {
      account.createTargetBrutes = null;
    } else if (
      typeof patch.createTargetBrutes !== 'number' ||
      !Number.isInteger(patch.createTargetBrutes) ||
      patch.createTargetBrutes < 1 ||
      patch.createTargetBrutes > 50
    ) {
      throw new AccountsError('invalid_creation_target');
    } else {
      account.createTargetBrutes = patch.createTargetBrutes;
    }
  }
  if (patch.slotPurchase !== undefined) {
    if (typeof patch.slotPurchase !== 'string' || !(SLOT_PURCHASE_OR_INHERIT_VALUES as readonly string[]).includes(patch.slotPurchase)) {
      throw new AccountsError('invalid_slot_strategy');
    }
    account.slotPurchase = patch.slotPurchase as SlotPurchaseStrategyOrInherit;
  }
  if (patch.tournamentPreferredTime !== undefined) {
    if (patch.tournamentPreferredTime === null || patch.tournamentPreferredTime === '') {
      account.tournamentPreferredTime = null;
    } else if (typeof patch.tournamentPreferredTime === 'string' && TIME_HHMM_RE.test(patch.tournamentPreferredTime.trim())) {
      account.tournamentPreferredTime = patch.tournamentPreferredTime.trim();
    } else {
      throw new AccountsError('invalid_tournament_time');
    }
  }
  if (patch.tournamentJitterMaxSeconds !== undefined) {
    if (patch.tournamentJitterMaxSeconds === null || patch.tournamentJitterMaxSeconds === '') {
      account.tournamentJitterMaxSeconds = null;
    } else if (
      typeof patch.tournamentJitterMaxSeconds === 'number' &&
      Number.isInteger(patch.tournamentJitterMaxSeconds) &&
      patch.tournamentJitterMaxSeconds >= 0 &&
      patch.tournamentJitterMaxSeconds <= 7200
    ) {
      account.tournamentJitterMaxSeconds = patch.tournamentJitterMaxSeconds;
    } else {
      throw new AccountsError('invalid_tournament_jitter');
    }
  }
  data.updatedAt = now.toISOString();
  return account;
}

export function bruteSettingsFor(data: AccountsFile | null, brute: string): BruteSettings {
  const existing = data?.brutes[brute];
  return {
    accountId: existing?.accountId ?? null,
    primary: existing?.primary ?? false,
    excluded: existing?.excluded ?? false,
    levelUpStrategy: existing?.levelUpStrategy ?? 'inherit',
    buildProfile: existing?.buildProfile ?? 'balanced',
    buildWeights: existing?.buildWeights ?? null,
    tournamentAuto: existing?.tournamentAuto ?? 'inherit',
    tournamentPreferredTime: existing?.tournamentPreferredTime ?? null,
    tournamentJitterMaxSeconds: existing?.tournamentJitterMaxSeconds ?? null,
  };
}

export interface BruteSettingsPatch {
  accountId?: string | null;
  primary?: boolean;
  excluded?: boolean;
  levelUpStrategy?: string;
  buildProfile?: string;
  buildWeights?: unknown;
  tournamentAuto?: unknown;
  tournamentPreferredTime?: unknown;
  tournamentJitterMaxSeconds?: unknown;
}

export function setBruteSettings(data: AccountsFile, brute: string, patch: BruteSettingsPatch, now: Date = new Date()): BruteSettings {
  if (!BRUTE_NAME_RE.test(brute)) throw new AccountsError('invalid_brute');
  const current = bruteSettingsFor(data, brute);
  const next: BruteSettings = { ...current };
  if (patch.accountId !== undefined) {
    if (patch.accountId !== null) {
      if (typeof patch.accountId !== 'string' || !data.accounts[patch.accountId]) throw new AccountsError('invalid_account_ref');
      next.accountId = patch.accountId;
    } else {
      next.accountId = null;
    }
  }
  if (patch.levelUpStrategy !== undefined) {
    if (!isStrategyOrInherit(patch.levelUpStrategy)) throw new AccountsError('invalid_strategy');
    next.levelUpStrategy = patch.levelUpStrategy;
  }
  if (patch.primary !== undefined) {
    if (patch.primary) {
      for (const settings of Object.values(data.brutes)) settings.primary = false;
    }
    next.primary = Boolean(patch.primary);
  }
  if (patch.excluded !== undefined) next.excluded = Boolean(patch.excluded);
  if (patch.buildProfile !== undefined) {
    const parsedProfile = buildProfileNameSchema.safeParse(patch.buildProfile);
    if (!parsedProfile.success) throw new AccountsError('invalid_profile');
    next.buildProfile = parsedProfile.data;
  }
  if (patch.buildWeights !== undefined) {
    if (patch.buildWeights === null) {
      next.buildWeights = null;
    } else {
      const parsedWeights = smartWeightsSchema.safeParse(patch.buildWeights);
      if (!parsedWeights.success) throw new AccountsError('invalid_weights');
      next.buildWeights = parsedWeights.data;
    }
  }
  if (patch.tournamentAuto !== undefined) {
    if (!isTournamentAuto(patch.tournamentAuto)) throw new AccountsError('invalid_tournament_auto');
    next.tournamentAuto = patch.tournamentAuto;
  }
  if (patch.tournamentPreferredTime !== undefined) {
    if (patch.tournamentPreferredTime === null || patch.tournamentPreferredTime === '') {
      next.tournamentPreferredTime = null;
    } else if (typeof patch.tournamentPreferredTime === 'string' && TIME_HHMM_RE.test(patch.tournamentPreferredTime.trim())) {
      next.tournamentPreferredTime = patch.tournamentPreferredTime.trim();
    } else {
      throw new AccountsError('invalid_tournament_time');
    }
  }
  if (patch.tournamentJitterMaxSeconds !== undefined) {
    if (patch.tournamentJitterMaxSeconds === null || patch.tournamentJitterMaxSeconds === '') {
      next.tournamentJitterMaxSeconds = null;
    } else if (
      typeof patch.tournamentJitterMaxSeconds === 'number' &&
      Number.isInteger(patch.tournamentJitterMaxSeconds) &&
      patch.tournamentJitterMaxSeconds >= 0 &&
      patch.tournamentJitterMaxSeconds <= 7200
    ) {
      next.tournamentJitterMaxSeconds = patch.tournamentJitterMaxSeconds;
    } else {
      throw new AccountsError('invalid_tournament_jitter');
    }
  }
  data.brutes[brute] = next;
  data.updatedAt = now.toISOString();
  return next;
}

/** Estrategia efectiva: bruto > cuenta > global (.env). */
export function effectiveLevelUpStrategy(data: AccountsFile | null, brute: string, globalStrategy: LevelUpStrategy): LevelUpStrategy {
  if (!data) return globalStrategy;
  const settings = data.brutes[brute];
  if (settings && settings.levelUpStrategy !== 'inherit') return settings.levelUpStrategy;
  const accountId = accountIdForBrute(data, brute);
  const account = accountId ? data.accounts[accountId] : undefined;
  if (account && account.levelUpStrategy !== 'inherit') return account.levelUpStrategy;
  return globalStrategy;
}

/** Inscripción automática efectiva: bruto > cuenta (limits.tournamentsEnabled) > global. */
export function effectiveTournamentAuto(data: AccountsFile | null, brute: string, globalAuto: boolean): boolean {
  if (!data) return globalAuto;
  const settings = data.brutes[brute];
  if (settings && settings.tournamentAuto && settings.tournamentAuto !== 'inherit') return settings.tournamentAuto === 'on';
  const accountId = accountIdForBrute(data, brute);
  const account = accountId ? data.accounts[accountId] : undefined;
  if (account && account.limits.tournamentsEnabled !== null) return account.limits.tournamentsEnabled;
  return globalAuto;
}

/** Hora preferida y jitter efectivos: bruto > cuenta > global. */
export function effectiveTournamentSchedule(
  data: AccountsFile | null,
  brute: string,
  globalPreferredTime: string | null,
  globalJitterMaxSeconds: number,
): { preferredTime: string | null; jitterMaxSeconds: number } {
  const settings = data?.brutes[brute];
  if (settings?.tournamentPreferredTime) {
    return { preferredTime: settings.tournamentPreferredTime, jitterMaxSeconds: settings.tournamentJitterMaxSeconds ?? globalJitterMaxSeconds };
  }
  const accountId = data ? accountIdForBrute(data, brute) : null;
  const account = accountId ? data?.accounts[accountId] : undefined;
  if (account?.tournamentPreferredTime) {
    return { preferredTime: account.tournamentPreferredTime, jitterMaxSeconds: account.tournamentJitterMaxSeconds ?? globalJitterMaxSeconds };
  }
  return { preferredTime: globalPreferredTime, jitterMaxSeconds: globalJitterMaxSeconds };
}

/** Cuenta a la que pertenece un bruto (la asignada explícitamente o la principal). */
export function accountIdForBrute(data: AccountsFile | null, brute: string): string | null {
  if (!data) return null;
  const explicit = data.brutes[brute]?.accountId ?? null;
  if (explicit && data.accounts[explicit]) return explicit;
  const defaultAccount = Object.values(data.accounts).find((account) => account.isDefault);
  return defaultAccount?.id ?? null;
}

export interface EffectiveBruteSettings extends BruteSettings {
  effectiveStrategy: LevelUpStrategy;
}

export function effectiveBruteSettings(data: AccountsFile | null, brute: string, globalStrategy: LevelUpStrategy): EffectiveBruteSettings {
  const settings = bruteSettingsFor(data, brute);
  const resolved = accountIdForBrute(data, brute);
  if (!settings.accountId && resolved) settings.accountId = resolved;
  return { ...settings, effectiveStrategy: effectiveLevelUpStrategy(data, brute, globalStrategy) };
}

/**
 * Política del bot: quita los brutos excluidos y coloca los principales primero.
 * Sin archivo de cuentas (o sin preferencias) devuelve la lista tal cual.
 */
export function applyBrutePolicy(brutes: readonly string[], data: AccountsFile | null): { targets: string[]; excluded: string[] } {
  if (!data) return { targets: [...brutes], excluded: [] };
  const targets: string[] = [];
  const excluded: string[] = [];
  const defaultAccount = Object.values(data.accounts).find((account) => account.isDefault);
  const accountOf = (brute: string): AccountRecord | undefined => {
    const explicit = data.brutes[brute]?.accountId ?? null;
    const id = explicit && data.accounts[explicit] ? explicit : defaultAccount?.id;
    return id ? data.accounts[id] : undefined;
  };
  for (const brute of brutes) {
    const account = accountOf(brute);
    if (data.brutes[brute]?.excluded || account?.excluded) excluded.push(brute);
    else targets.push(brute);
  }
  const rank = (brute: string): number => (data.brutes[brute]?.primary ? 0 : 1);
  targets.sort((a, b) => rank(a) - rank(b));
  return { targets, excluded };
}

export interface SyncBruteResult {
  name: string;
  level: number | null;
  fightsLeft: number | null;
  levelUpPending: boolean;
  tournament: 'can_register' | 'registered' | 'unavailable';
  resting: boolean;
}

/** Registra en accounts.json el resultado de una sincronización (brutos y sesión activa). */
export function applySyncResult(
  data: AccountsFile,
  accountId: string,
  brutes: readonly SyncBruteResult[],
  now: Date = new Date(),
): AccountRecord {
  const account = data.accounts[accountId];
  if (!account) throw new AccountsError('unknown_account');
  const iso = now.toISOString();
  for (const brute of brutes) {
    const current = bruteSettingsFor(data, brute.name);
    data.brutes[brute.name] = { ...current, accountId };
  }
  account.lastSyncAt = iso;
  account.session = {
    state: 'active',
    checkedAt: iso,
    message: null,
    lastLoginAt: account.session.lastLoginAt ?? null,
    nextKeepaliveAt: account.session.nextKeepaliveAt ?? null,
    expiresAt: account.session.expiresAt ?? null,
  };
  data.updatedAt = iso;
  return account;
}

/** Guarda el estado de creación leído de la UI (oro, coste del siguiente slot, capacidades). */
export function applyAccountCreationState(
  data: AccountsFile,
  accountId: string,
  creation: Omit<AccountCreationState, 'updatedAt'>,
  now: Date = new Date(),
): AccountRecord {
  const account = data.accounts[accountId];
  if (!account) throw new AccountsError('unknown_account');
  account.creation = { ...creation, updatedAt: now.toISOString() };
  data.updatedAt = now.toISOString();
  return account;
}

/** Registra la confirmación humana de un gasto de slot (autoriza compras automáticas futuras). */
export function markSlotSpendConfirmed(data: AccountsFile, accountId: string, now: Date = new Date()): AccountRecord {
  const account = data.accounts[accountId];
  if (!account) throw new AccountsError('unknown_account');
  account.slotSpendConfirmedAt = now.toISOString();
  data.updatedAt = now.toISOString();
  return account;
}

/** Comando que el usuario ejecuta en la VM para iniciar sesión en el perfil aislado. */
export function loginCommandFor(account: Pick<AccountRecord, 'profileDir'>): string {
  return `cd ~/mybrute-bot && USER_DATA_DIR=${account.profileDir} npm run login`;
}

export function accountsErrorMessage(code: AccountsErrorCode): string {
  switch (code) {
    case 'invalid_label':
      return 'El nombre de la cuenta debe tener entre 2 y 40 caracteres.';
    case 'invalid_id':
      return 'El ID debe tener 2-32 caracteres en minúsculas, números, guion o guion bajo, y empezar por letra o número.';
    case 'duplicate_id':
      return 'Ya existe una cuenta con ese ID.';
    case 'invalid_strategy':
      return 'Estrategia LEVEL_UP no válida.';
    case 'unknown_account':
      return 'La cuenta no existe.';
    case 'protected_account':
      return 'La cuenta principal no se puede quitar.';
    case 'invalid_brute':
      return 'Nombre de bruto no válido.';
    case 'invalid_account_ref':
      return 'La cuenta indicada no existe.';
    case 'invalid_schedule':
      return 'Horario no válido: hora HH:MM, al menos un día y jitter entre 0 y 7200 segundos.';
    case 'invalid_limits':
      return 'Límites no válidos: acciones 1-500, combates/día 0-100 o null para heredar.';
    case 'invalid_profile':
      return 'Perfil de build no válido (balanced, glass_cannon, tank, speed o custom).';
    case 'invalid_weights':
      return 'Pesos del motor smart no válidos: cada peso entre 0 y 5, stats entre 0 y 5 y targetLevel entero 1-1000 o null.';
    case 'invalid_slot_strategy':
      return 'Estrategia de compra de slots no válida (inherit, off, auto o recommend).';
    case 'invalid_creation_target':
      return 'Objetivo de brutos no válido: entero entre 1 y 50, o null para heredar.';
    default:
      return 'Operación no válida.';
  }
}
