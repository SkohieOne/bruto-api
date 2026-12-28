// Scheduler del bot: especificación editable (hora, días, jitter), generación de
// unidades systemd de usuario (una global + una por cuenta) y activación con
// `systemctl --user`. Sin privilegios de root: requiere linger activado para el usuario.

import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export interface ScheduleSpec {
  enabled: boolean;
  /** HH:MM en UTC (el día del juego reinicia a medianoche UTC). */
  time: string;
  /** Días de la semana: 0=domingo … 6=sábado. */
  days: number[];
  jitterMaxSeconds: number;
}

export const DEFAULT_SCHEDULE_DAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

export const DEFAULT_SCHEDULE: ScheduleSpec = {
  enabled: false,
  time: '00:20',
  days: [...DEFAULT_SCHEDULE_DAYS],
  jitterMaxSeconds: 300,
};

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MANAGED_UNIT_RE = /^mybrute-bot(-[a-z0-9_-]+)?\.(service|timer)$/;
const UNIT_PREFIX = 'mybrute-bot';

const scheduleSchema = z.object({
  enabled: z.boolean(),
  time: z.string().regex(TIME_RE),
  days: z.array(z.number().int().min(0).max(6)).min(1),
  jitterMaxSeconds: z.number().int().min(0).max(7200),
});

/** Valida y normaliza una especificación de horario. Devuelve null si no es válida. */
export function normalizeSchedule(input: unknown, base: ScheduleSpec = DEFAULT_SCHEDULE): ScheduleSpec | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const candidate = {
    enabled: raw.enabled === undefined ? base.enabled : raw.enabled,
    time: raw.time === undefined ? base.time : raw.time,
    days: raw.days === undefined ? base.days : raw.days,
    jitterMaxSeconds: raw.jitterMaxSeconds === undefined ? base.jitterMaxSeconds : raw.jitterMaxSeconds,
  };
  const parsed = scheduleSchema.safeParse(candidate);
  if (!parsed.success) return null;
  return {
    enabled: parsed.data.enabled,
    time: parsed.data.time,
    days: [...new Set(parsed.data.days)].sort((a, b) => a - b),
    jitterMaxSeconds: parsed.data.jitterMaxSeconds,
  };
}

export function readScheduleFile(file: string): ScheduleSpec {
  if (!existsSync(file)) return { ...DEFAULT_SCHEDULE, days: [...DEFAULT_SCHEDULE.days] };
  try {
    const normalized = normalizeSchedule(JSON.parse(readFileSync(file, 'utf8')));
    if (normalized) return normalized;
  } catch {
    // Archivo ausente o corrupto: se usa el horario por defecto (desactivado).
  }
  return { ...DEFAULT_SCHEDULE, days: [...DEFAULT_SCHEDULE.days] };
}

export function writeScheduleFile(file: string, spec: ScheduleSpec, now: Date = new Date()): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify({ schemaVersion: 1, ...spec, updatedAt: now.toISOString() }, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    renameSync(tmp, file);
  } catch {
    rmSync(file, { force: true });
    renameSync(tmp, file);
  }
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows no aplica permisos POSIX.
  }
}

/** Expresión OnCalendar de systemd para la especificación (en UTC). */
export function calendarFor(spec: ScheduleSpec): string {
  const time = spec.time.padEnd(5, '0');
  const days = [...new Set(spec.days)].sort((a, b) => a - b);
  if (days.length === 0) return `*-*-* ${time}:00 UTC`;
  if (days.length === 7) return `*-*-* ${time}:00 UTC`;
  const names = days.map((day) => DAY_NAMES[day]).filter((name): name is (typeof DAY_NAMES)[number] => Boolean(name));
  return `${names.join(',')} *-*-* ${time}:00 UTC`;
}

function safeDescription(value: string): string {
  return value.replace(/[\r\n\u0000]+/g, ' ').trim();
}

export function renderTimerUnit(spec: ScheduleSpec, options: { unitName: string; serviceName: string; description: string }): string {
  return `# Generado por el panel de La Bruta. Editar desde el panel (Automatización) o con systemctl --user.
[Unit]
Description=${safeDescription(options.description)}

[Timer]
OnCalendar=${calendarFor(spec)}
Persistent=true
AccuracySec=30s
Unit=${options.serviceName}

[Install]
WantedBy=timers.target
`;
}

export interface ServiceUnitOptions {
  unitName: string;
  description: string;
  projectRoot: string;
  nodePath: string;
  accountId?: string | null;
  jitterMaxSeconds: number;
}

export function renderServiceUnit(options: ServiceUnitOptions): string {
  const jitter = Math.max(0, Math.trunc(options.jitterMaxSeconds));
  const accountArg = options.accountId ? ` --account ${options.accountId}` : '';
  const nodeDir = path.dirname(options.nodePath);
  const lockName = `/tmp/labruta-${options.unitName}.lock`;
  return `# Generado por el panel de La Bruta.
[Unit]
Description=${safeDescription(options.description)}
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=${options.projectRoot}
Environment=PATH=${nodeDir}:/usr/local/bin:/usr/bin:/bin
Environment=NODE_ENV=production
ExecStart=/usr/bin/flock -n ${lockName} ${options.nodePath} ${path.join(options.projectRoot, 'scripts', 'run-scheduled.mjs')}${accountArg} --jitter ${jitter}
TimeoutStartSec=3600
`;
}

export interface SchedulerAccount {
  id: string;
  label: string;
  excluded: boolean;
  schedule: ScheduleSpec;
}

export interface ApplySchedulerInput {
  global: ScheduleSpec;
  accounts: readonly SchedulerAccount[];
  unitDir?: string;
  projectRoot: string;
  nodePath: string;
  /** Ruta al binario systemctl, o 'off' para no invocar systemd (tests). */
  ctl?: string;
  runtimeDir?: string;
  timeoutMs?: number;
}

export interface AppliedUnit {
  unit: string;
  kind: 'global' | 'account';
  accountId: string | null;
  timerFile: string;
  serviceFile: string;
  nextRun: string;
}

export interface ApplySchedulerResult {
  ok: boolean;
  unitDir: string;
  units: AppliedUnit[];
  removed: string[];
  warnings: string[];
  systemctl: { ok: boolean; skipped: boolean; errors: string[] };
}

export function defaultUnitDir(): string {
  if (process.env.SCHEDULER_UNIT_DIR && process.env.SCHEDULER_UNIT_DIR.trim()) return path.resolve(process.env.SCHEDULER_UNIT_DIR);
  return path.join(os.homedir(), '.config', 'systemd', 'user');
}

export function userSystemdEnv(runtimeDir?: string): NodeJS.ProcessEnv {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const dir = runtimeDir ?? process.env.XDG_RUNTIME_DIR ?? `/run/user/${uid}`;
  return {
    ...process.env,
    XDG_RUNTIME_DIR: dir,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? `unix:path=${dir}/bus`,
  };
}

export function runSystemctl(
  args: string[],
  options: { ctl?: string; runtimeDir?: string; timeoutMs?: number } = {},
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const ctl = options.ctl ?? process.env.SCHEDULER_CTL ?? 'systemctl';
  if (ctl === 'off') return Promise.resolve({ ok: true, stdout: '', stderr: '' });
  return new Promise((resolve) => {
    execFile(
      ctl,
      ['--user', ...args],
      { env: userSystemdEnv(options.runtimeDir), timeout: options.timeoutMs ?? 8000 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout ?? '').trim(),
          stderr: String(stderr ?? '').trim() || (err ? err.message : ''),
        });
      },
    );
  });
}

export async function getUserTimerStatus(
  unit: string,
  options: { ctl?: string; runtimeDir?: string; timeoutMs?: number } = {},
): Promise<{
  available: boolean;
  installed: boolean;
  enabled: boolean;
  active: boolean;
  unitFileState: string | null;
  activeState: string | null;
  nextRun: string | null;
}> {
  const result = await runSystemctl(
    ['show', unit, '-p', 'LoadState', '-p', 'UnitFileState', '-p', 'ActiveState', '-p', 'NextElapseUSecRealtime'],
    options,
  );
  if ((options.ctl ?? process.env.SCHEDULER_CTL) === 'off') {
    return { available: true, installed: false, enabled: false, active: false, unitFileState: null, activeState: null, nextRun: null };
  }
  const props: Record<string, string> = {};
  for (const line of result.stdout.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) props[line.slice(0, eq)] = line.slice(eq + 1);
  }
  if (!result.ok && !result.stdout) {
    return { available: false, installed: false, enabled: false, active: false, unitFileState: null, activeState: null, nextRun: null };
  }
  return {
    available: props.LoadState !== undefined,
    installed: props.LoadState === 'loaded',
    enabled: ['enabled', 'enabled-runtime'].includes(props.UnitFileState ?? ''),
    active: props.ActiveState === 'active',
    unitFileState: props.UnitFileState ?? null,
    activeState: props.ActiveState ?? null,
    nextRun: props.NextElapseUSecRealtime && props.NextElapseUSecRealtime !== 'n/a' ? props.NextElapseUSecRealtime : null,
  };
}

/**
 * Escribe las unidades deseadas (global + cuentas con horario activo y no excluidas),
 * elimina las unidades gestionadas obsoletas y las activa con systemctl --user.
 */
export async function applyScheduler(input: ApplySchedulerInput): Promise<ApplySchedulerResult> {
  const unitDir = input.unitDir ?? defaultUnitDir();
  const ctl = input.ctl ?? process.env.SCHEDULER_CTL ?? 'systemctl';
  mkdirSync(unitDir, { recursive: true, mode: 0o755 });
  const warnings: string[] = [];

  const desired = new Map<string, { spec: ScheduleSpec; kind: 'global' | 'account'; accountId: string | null; description: string }>();
  if (input.global.enabled) {
    desired.set(UNIT_PREFIX, {
      spec: input.global,
      kind: 'global',
      accountId: null,
      description: 'My Brute Bot - ejecucion programada (todas las cuentas)',
    });
  }
  for (const account of input.accounts) {
    if (!account.schedule.enabled) continue;
    if (account.excluded) {
      warnings.push(`La cuenta «${account.label}» está excluida: no se activa su timer.`);
      continue;
    }
    if (!ACCOUNT_ID_RE.test(account.id)) continue;
    const unit = `${UNIT_PREFIX}-${account.id}`;
    desired.set(unit, {
      spec: account.schedule,
      kind: 'account',
      accountId: account.id,
      description: `My Brute Bot - cuenta ${account.label}`,
    });
  }

  const units: AppliedUnit[] = [];
  for (const [unit, wanted] of desired) {
    const serviceName = `${unit}.service`;
    const timerFile = path.join(unitDir, `${unit}.timer`);
    const serviceFile = path.join(unitDir, serviceName);
    const spec: ScheduleSpec = wanted.spec;
    writeFileSync(
      serviceFile,
      renderServiceUnit({
        unitName: unit,
        description: wanted.description,
        projectRoot: input.projectRoot,
        nodePath: input.nodePath,
        accountId: wanted.accountId,
        jitterMaxSeconds: spec.jitterMaxSeconds,
      }),
      { encoding: 'utf8', mode: 0o644 },
    );
    writeFileSync(
      timerFile,
      renderTimerUnit(spec, {
        unitName: unit,
        serviceName,
        description: `${wanted.description} (timer)`,
      }),
      { encoding: 'utf8', mode: 0o644 },
    );
    units.push({
      unit,
      kind: wanted.kind,
      accountId: wanted.accountId,
      timerFile,
      serviceFile,
      nextRun: calendarFor(spec),
    });
  }

  const removed: string[] = [];
  for (const name of readdirSync(unitDir)) {
    if (!MANAGED_UNIT_RE.test(name)) continue;
    const unit = name.replace(/\.(service|timer)$/, '');
    if (desired.has(unit)) continue;
    const full = path.join(unitDir, name);
    try {
      rmSync(full, { force: true });
    } catch {
      // Si no se puede borrar, systemd lo ignorará al no estar habilitado.
    }
    if (!removed.includes(unit)) removed.push(unit);
  }

  if (ctl === 'off') {
    return { ok: true, unitDir, units, removed, warnings, systemctl: { ok: true, skipped: true, errors: [] } };
  }

  const errors: string[] = [];
  const opts = { ctl, runtimeDir: input.runtimeDir, timeoutMs: input.timeoutMs };
  const reload = await runSystemctl(['daemon-reload'], opts);
  if (!reload.ok) errors.push(`daemon-reload: ${reload.stderr || 'error'}`);
  for (const unit of removed) {
    await runSystemctl(['disable', '--now', `${unit}.timer`], opts);
  }
  for (const unit of units) {
    const enable = await runSystemctl(['enable', `${unit.unit}.timer`], opts);
    if (!enable.ok) {
      errors.push(`enable ${unit.unit}.timer: ${enable.stderr || 'error'}`);
      continue;
    }
    const restart = await runSystemctl(['restart', `${unit.unit}.timer`], opts);
    if (!restart.ok) errors.push(`restart ${unit.unit}.timer: ${restart.stderr || 'error'}`);
  }
  return { ok: errors.length === 0, unitDir, units, removed, warnings, systemctl: { ok: errors.length === 0, skipped: false, errors } };
}
