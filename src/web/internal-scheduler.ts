// Scheduler interno del panel para despliegues en contenedor (Podman/Docker),
// donde systemd --user y linger no están disponibles. Mantiene en memoria la
// próxima ejecución de cada horario (global y por cuenta), comprueba cada pocos
// segundos y encola un trabajo 'scheduled' en la cola del panel cuando toca.
// La persistencia vive en schedule.json y en el horario de cada cuenta.

import type { AppliedUnit, ApplySchedulerResult, ScheduleSpec } from './scheduler.js';

export interface InternalSchedulerAccount {
  id: string;
  label: string;
  excluded: boolean;
  schedule: ScheduleSpec;
}

export interface InternalSchedulerConfig {
  global: ScheduleSpec;
  accounts: readonly InternalSchedulerAccount[];
}

export interface InternalScheduleEntry {
  key: string;
  unit: string;
  kind: 'global' | 'account';
  accountId: string | null;
  label: string;
  spec: ScheduleSpec;
  /** Próxima ejecución en ms epoch (UTC). */
  nextRunAt: number;
  nextRun: string;
}

export interface InternalDueResult {
  queued: boolean;
  jobId?: string;
  reason?: string;
}

export interface InternalFireRecord {
  unit: string;
  accountId: string | null;
  at: string;
  queued: boolean;
  jobId?: string;
  reason?: string;
}

export interface InternalSchedulerEvent {
  type: 'reload' | 'fire' | 'skip';
  unit: string;
  accountId: string | null;
  at: string;
  detail?: string;
  jobId?: string;
}

export interface InternalSchedulerOptions {
  readConfig: () => InternalSchedulerConfig;
  onDue: (entry: InternalScheduleEntry) => InternalDueResult;
  onEvent?: (event: InternalSchedulerEvent) => void;
  now?: () => Date;
  tickMs?: number;
  /** Máximo de disparos atrasados que se procesan en un tick (evita ráfagas). */
  maxFiresPerTick?: number;
}

export interface InternalSchedulerStatus {
  running: boolean;
  entries: InternalScheduleEntry[];
  nextRun: string | null;
  lastFire: InternalFireRecord | null;
}

interface EntryState extends InternalScheduleEntry {
  signature: string;
}

const UNIT_PREFIX = 'mybrute-bot';
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const DAY_MS = 86_400_000;

/** Próxima ejecución estrictamente posterior a `from` para el horario (hora UTC). */
export function computeNextRun(spec: ScheduleSpec, from: Date = new Date()): Date | null {
  if (!spec.enabled) return null;
  const days = new Set(spec.days);
  if (days.size === 0) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(spec.time);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const fromMs = from.getTime();
  // Se recorre desde el día UTC actual hasta 8 días después (cubre cualquier combinación de días).
  const baseDay = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  for (let offset = 0; offset <= 8; offset += 1) {
    const candidate = new Date(baseDay + offset * DAY_MS + hour * 3_600_000 + minute * 60_000);
    if (candidate.getTime() <= fromMs) continue;
    if (days.has(candidate.getUTCDay())) return candidate;
  }
  return null;
}

function specSignature(spec: ScheduleSpec): string {
  return `${spec.enabled ? '1' : '0'}|${spec.time}|${[...new Set(spec.days)].sort((a, b) => a - b).join(',')}|${spec.jitterMaxSeconds}`;
}

export class InternalScheduler {
  private readonly entries = new Map<string, EntryState>();
  private readonly now: () => Date;
  private readonly tickMs: number;
  private readonly maxFiresPerTick: number;
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private lastFire: InternalFireRecord | null = null;

  constructor(private readonly options: InternalSchedulerOptions) {
    this.now = options.now ?? (() => new Date());
    this.tickMs = Math.max(1000, options.tickMs ?? 15_000);
    this.maxFiresPerTick = Math.max(1, options.maxFiresPerTick ?? 10);
  }

  /** Relee la configuración y conserva la próxima ejecución de los horarios sin cambios. */
  reconcile(now: Date = this.now()): { added: string[]; removed: string[] } {
    let config: InternalSchedulerConfig;
    try {
      config = this.options.readConfig();
    } catch {
      return { added: [], removed: [] };
    }
    const desired = new Map<string, Omit<EntryState, 'nextRunAt' | 'nextRun' | 'signature'>>();
    if (config.global.enabled) {
      desired.set(UNIT_PREFIX, {
        key: UNIT_PREFIX,
        unit: UNIT_PREFIX,
        kind: 'global',
        accountId: null,
        label: 'Todas las cuentas',
        spec: config.global,
      });
    }
    for (const account of config.accounts) {
      if (!account.schedule.enabled || account.excluded || !ACCOUNT_ID_RE.test(account.id)) continue;
      const unit = `${UNIT_PREFIX}-${account.id}`;
      desired.set(unit, {
        key: unit,
        unit,
        kind: 'account',
        accountId: account.id,
        label: account.label,
        spec: account.schedule,
      });
    }
    const added: string[] = [];
    const removed: string[] = [];
    for (const key of [...this.entries.keys()]) {
      if (!desired.has(key)) {
        this.entries.delete(key);
        removed.push(key);
      }
    }
    for (const [key, wanted] of desired) {
      const signature = specSignature(wanted.spec);
      const existing = this.entries.get(key);
      if (existing && existing.signature === signature && existing.nextRunAt > 0) {
        existing.label = wanted.label;
        continue;
      }
      const next = computeNextRun(wanted.spec, now);
      if (!next) continue;
      this.entries.set(key, {
        ...wanted,
        signature,
        nextRunAt: next.getTime(),
        nextRun: next.toISOString(),
      });
      added.push(key);
    }
    if (added.length > 0 || removed.length > 0) {
      this.options.onEvent?.({
        type: 'reload',
        unit: added.join(',') || removed.join(','),
        accountId: null,
        at: now.toISOString(),
        detail: `added=${added.join(',') || '-'} removed=${removed.join(',') || '-'}`,
      });
    }
    return { added, removed };
  }

  /** Comprueba horarios vencidos, los encola y avanza su próxima ejecución. */
  tick(now: Date = this.now()): InternalFireRecord[] {
    this.reconcile(now);
    const fired: InternalFireRecord[] = [];
    const due = [...this.entries.values()]
      .filter((entry) => entry.nextRunAt <= now.getTime())
      .sort((a, b) => a.nextRunAt - b.nextRunAt)
      .slice(0, this.maxFiresPerTick);
    for (const entry of due) {
      // Se avanza la próxima ejecución antes de encolar para no re-disparar si onDue lanza.
      const next = computeNextRun(entry.spec, new Date(now.getTime() + 60_000));
      if (next) {
        entry.nextRunAt = next.getTime();
        entry.nextRun = next.toISOString();
      } else {
        this.entries.delete(entry.key);
      }
      let outcome: InternalDueResult;
      try {
        outcome = this.options.onDue({
          key: entry.key,
          unit: entry.unit,
          kind: entry.kind,
          accountId: entry.accountId,
          label: entry.label,
          spec: entry.spec,
          nextRunAt: entry.nextRunAt,
          nextRun: entry.nextRun ?? '',
        });
      } catch (err) {
        outcome = { queued: false, reason: err instanceof Error ? err.message : String(err) };
      }
      const record: InternalFireRecord = {
        unit: entry.unit,
        accountId: entry.accountId,
        at: now.toISOString(),
        queued: outcome.queued,
        ...(outcome.jobId ? { jobId: outcome.jobId } : {}),
        ...(outcome.reason ? { reason: outcome.reason } : {}),
      };
      this.lastFire = record;
      fired.push(record);
      this.options.onEvent?.({
        type: outcome.queued ? 'fire' : 'skip',
        unit: entry.unit,
        accountId: entry.accountId,
        at: now.toISOString(),
        ...(outcome.reason ? { detail: outcome.reason } : {}),
        ...(outcome.jobId ? { jobId: outcome.jobId } : {}),
      });
    }
    return fired;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.reconcile();
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch {
        // Un fallo del tick no debe tumbar el panel; se reintenta en el siguiente intervalo.
      }
    }, this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.started = false;
  }

  isRunning(): boolean {
    return this.started;
  }

  status(): InternalSchedulerStatus {
    const entries = [...this.entries.values()]
      .map((entry) => ({
        key: entry.key,
        unit: entry.unit,
        kind: entry.kind,
        accountId: entry.accountId,
        label: entry.label,
        spec: entry.spec,
        nextRunAt: entry.nextRunAt,
        nextRun: entry.nextRun,
      }))
      .sort((a, b) => a.nextRunAt - b.nextRunAt || a.unit.localeCompare(b.unit));
    return {
      running: this.started,
      entries,
      nextRun: entries[0]?.nextRun ?? null,
      lastFire: this.lastFire,
    };
  }

  /** Aplica la configuración actual y devuelve un resultado compatible con la UI de scheduler. */
  apply(now: Date = this.now()): ApplySchedulerResult {
    this.reconcile(now);
    const warnings: string[] = [];
    let accountConfig: InternalSchedulerAccount[] = [];
    try {
      accountConfig = [...this.options.readConfig().accounts];
    } catch {
      accountConfig = [];
    }
    for (const account of accountConfig) {
      if (account.schedule.enabled && account.excluded) {
        warnings.push(`La cuenta «${account.label}» está excluida: no se activa su timer.`);
      }
    }
    const units: AppliedUnit[] = [...this.entries.values()]
      .sort((a, b) => a.nextRunAt - b.nextRunAt || a.unit.localeCompare(b.unit))
      .map((entry) => ({
        unit: entry.unit,
        kind: entry.kind,
        accountId: entry.accountId,
        timerFile: `internal:${entry.unit}`,
        serviceFile: `internal:${entry.unit}`,
        nextRun: entry.nextRun,
      }));
    return {
      ok: true,
      unitDir: 'scheduler interno (contenedor)',
      units,
      removed: [],
      warnings,
      systemctl: { ok: true, skipped: true, errors: [] },
    };
  }
}
