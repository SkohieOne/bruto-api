// Cola de ejecuciones del bot con historial persistente (data/jobs.json),
// un solo trabajo activo a la vez, espera al lockfile del bot y reintento controlado.

import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const JOB_KINDS = ['run', 'dry-run', 'scheduled', 'backup'] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobRecord {
  id: string;
  kind: JobKind;
  trigger: 'panel' | 'retry' | 'scheduler';
  /** Cuenta objetivo de un trabajo programado (null = todas / ejecución global). */
  accountId: string | null;
  /** Jitter máximo en segundos pasado a run-scheduled.mjs. */
  jitterMaxSeconds: number | null;
  status: JobStatus;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  exitCode: number | null;
  signal: string | null;
  retryOf: string | null;
  retries: number;
  summary: Record<string, unknown> | null;
  error: string | null;
}

const jobSchema = z.object({
  id: z.string(),
  kind: z.enum(JOB_KINDS),
  trigger: z.enum(['panel', 'retry', 'scheduler']).default('panel'),
  accountId: z.string().nullable().default(null),
  jitterMaxSeconds: z.number().int().min(0).max(7200).nullable().default(null),
  status: z.enum(JOB_STATUSES),
  queuedAt: z.string(),
  startedAt: z.string().nullable().default(null),
  finishedAt: z.string().nullable().default(null),
  durationMs: z.number().nullable().default(null),
  exitCode: z.number().nullable().default(null),
  signal: z.string().nullable().default(null),
  retryOf: z.string().nullable().default(null),
  retries: z.number().int().nonnegative().default(0),
  summary: z.record(z.string(), z.unknown()).nullable().default(null),
  error: z.string().nullable().default(null),
});

const jobsFileSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string(),
  jobs: z.array(jobSchema).default([]),
});

export interface JobCommand {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

export interface JobSummarySource {
  /** Ejecución del bot registrada en state.json desde que arrancó el trabajo. */
  run: Record<string, unknown> | null;
}

export interface JobQueueOptions {
  file: string;
  maxHistory?: number;
  maxPending?: number;
  maxRetries?: number;
  /** true si hay un lockfile de bot activo (proceso vivo). */
  isLockActive: () => boolean;
  buildCommand: (job: JobRecord) => JobCommand;
  /** Resumen a partir de state.json (solo ejecuciones del bot). */
  onSummary?: (job: JobRecord) => JobSummarySource;
  onEvent?: () => void;
  now?: () => Date;
  newId?: () => string;
  lockPollMs?: number;
  spawnFn?: typeof spawn;
}

export type EnqueueResult = { ok: true; job: JobRecord; queued: boolean } | { ok: false; code: number; error: string };

export class JobQueue {
  private jobs: JobRecord[] = [];
  private activeChild: ChildProcess | null = null;
  private activeJobId: string | null = null;
  private stopping = false;
  private drainTimer: NodeJS.Timeout | null = null;
  private stdoutTail = '';
  private readonly file: string;
  private readonly maxHistory: number;
  private readonly maxPending: number;
  private readonly maxRetries: number;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly spawnFn: typeof spawn;

  constructor(private readonly options: JobQueueOptions) {
    this.file = options.file;
    this.maxHistory = options.maxHistory ?? 60;
    this.maxPending = options.maxPending ?? 5;
    this.maxRetries = options.maxRetries ?? 2;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    this.spawnFn = options.spawnFn ?? spawn;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) {
      this.jobs = [];
      return;
    }
    try {
      const parsed = jobsFileSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      this.jobs = parsed.success ? parsed.data.jobs : [];
    } catch {
      this.jobs = [];
    }
    // Un trabajo que estaba en marcha cuando murió el proceso anterior quedó interrumpido.
    let changed = false;
    for (const job of this.jobs) {
      if (job.status === 'running') {
        job.status = 'failed';
        job.error = 'interrupted';
        job.finishedAt = this.now().toISOString();
        job.durationMs = job.startedAt ? Math.max(0, Date.parse(job.finishedAt) - Date.parse(job.startedAt)) : null;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private save(): void {
    const now = this.now();
    if (this.jobs.length > this.maxHistory) {
      const active = this.jobs.filter((job) => job.status === 'running' || job.status === 'queued');
      const rest = this.jobs.filter((job) => job.status !== 'running' && job.status !== 'queued');
      const keep = rest.slice(-(this.maxHistory - active.length));
      this.jobs = [...keep, ...active].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
    }
    const payload = { schemaVersion: 1 as const, updatedAt: now.toISOString(), jobs: this.jobs };
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      try {
        renameSync(tmp, this.file);
      } catch {
        rmSync(this.file, { force: true });
        renameSync(tmp, this.file);
      }
      try {
        chmodSync(this.file, 0o600);
      } catch {
        // Windows no aplica permisos POSIX.
      }
    } catch {
      // Si no se puede persistir el historial, la cola sigue funcionando en memoria.
    }
    this.options.onEvent?.();
  }

  list(): JobRecord[] {
    return [...this.jobs].sort((a, b) => b.queuedAt.localeCompare(a.queuedAt));
  }

  get(id: string): JobRecord | null {
    return this.jobs.find((job) => job.id === id) ?? null;
  }

  active(): JobRecord | null {
    return this.activeJobId ? this.get(this.activeJobId) : null;
  }

  pendingCount(): number {
    return this.jobs.filter((job) => job.status === 'queued').length;
  }

  isBusy(): boolean {
    return this.activeJobId !== null || this.pendingCount() > 0;
  }

  enqueue(
    kind: JobKind,
    options: {
      trigger?: 'panel' | 'retry' | 'scheduler';
      allowQueue?: boolean;
      retryOf?: string | null;
      retries?: number;
      accountId?: string | null;
      jitterMaxSeconds?: number | null;
    } = {},
  ): EnqueueResult {
    if (!(JOB_KINDS as readonly string[]).includes(kind)) return { ok: false, code: 400, error: 'invalid_kind' };
    const busy = this.isBusy();
    const lockActive = this.options.isLockActive();
    if ((busy || lockActive) && !options.allowQueue) {
      return { ok: false, code: 409, error: 'bot_busy' };
    }
    if (this.pendingCount() >= this.maxPending) return { ok: false, code: 429, error: 'queue_full' };
    const now = this.now();
    const job: JobRecord = {
      id: this.newId(),
      kind,
      trigger: options.trigger ?? 'panel',
      accountId: options.accountId ?? null,
      jitterMaxSeconds: options.jitterMaxSeconds === undefined ? null : options.jitterMaxSeconds,
      status: 'queued',
      queuedAt: now.toISOString(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      exitCode: null,
      signal: null,
      retryOf: options.retryOf ?? null,
      retries: options.retries ?? 0,
      summary: null,
      error: null,
    };
    this.jobs.push(job);
    this.save();
    this.drain();
    return { ok: true, job, queued: job.status === 'queued' };
  }

  retry(id: string): EnqueueResult {
    const original = this.get(id);
    if (!original) return { ok: false, code: 404, error: 'job_not_found' };
    if (original.status !== 'failed') return { ok: false, code: 409, error: 'job_not_retryable' };
    if ((original.retries ?? 0) >= this.maxRetries) return { ok: false, code: 409, error: 'retry_limit' };
    return this.enqueue(original.kind, {
      trigger: 'retry',
      allowQueue: true,
      retryOf: original.id,
      retries: (original.retries ?? 0) + 1,
      accountId: original.accountId ?? null,
      jitterMaxSeconds: original.jitterMaxSeconds ?? null,
    });
  }

  /** Mata el trabajo activo (apagado del servicio). Los jobs en cola quedan como fallidos al arrancar. */
  stop(): void {
    this.stopping = true;
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    if (this.activeChild && this.activeChild.exitCode === null) this.activeChild.kill('SIGTERM');
  }

  private scheduleDrain(): void {
    if (this.stopping || this.drainTimer) return;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drain();
    }, this.options.lockPollMs ?? 1500);
    this.drainTimer.unref?.();
  }

  private drain(): void {
    if (this.stopping || this.activeJobId !== null) return;
    const next = this.jobs.filter((job) => job.status === 'queued').sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))[0];
    if (!next) return;
    if (this.options.isLockActive()) {
      this.scheduleDrain();
      return;
    }
    this.start(next);
  }

  private start(job: JobRecord): void {
    const started = this.now();
    job.status = 'running';
    job.startedAt = started.toISOString();
    this.activeJobId = job.id;
    this.stdoutTail = '';
    this.activeChild = null;
    this.save();

    let command: JobCommand;
    try {
      command = this.options.buildCommand(job);
    } catch (err) {
      this.finish(job, null, 'spawn_error', '');
      return;
    }
    let child: ChildProcess;
    try {
      child = this.spawnFn(command.file, command.args, {
        cwd: undefined,
        env: { ...process.env, ...(command.env ?? {}) },
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      this.finish(job, null, 'spawn_error', '');
      return;
    }
    this.activeChild = child;
    child.stdout?.on('data', (chunk: Buffer) => {
      this.stdoutTail = `${this.stdoutTail}${chunk.toString('utf8')}`.slice(-64 * 1024);
    });
    child.on('error', () => {
      if (this.activeJobId === job.id) this.finish(job, null, 'spawn_error', this.stdoutTail);
    });
    child.on('exit', (code, signal) => {
      if (this.activeJobId === job.id) this.finish(job, code, signal, this.stdoutTail);
    });
  }

  private finish(job: JobRecord, code: number | null, signal: NodeJS.Signals | string | null, stdout: string): void {
    const finished = this.now();
    job.finishedAt = finished.toISOString();
    job.durationMs = job.startedAt ? Math.max(0, finished.getTime() - Date.parse(job.startedAt)) : null;
    job.exitCode = code;
    job.signal = signal;
    job.status = code === 0 ? 'succeeded' : 'failed';
    if (code === 0) {
      job.error = null;
    } else if (signal) {
      job.error = `signal_${signal}`;
    } else if (code !== null) {
      job.error = `exit_${code}`;
    } else {
      job.error = 'spawn_error';
    }

    let summary: Record<string, unknown> | null = null;
    try {
      const fromState = this.options.onSummary?.(job).run ?? null;
      if (fromState) summary = fromState;
    } catch {
      summary = null;
    }
    if (!summary) {
      const lines = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      let runSummaryLog: Record<string, unknown> | null = null;
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index];
        if (!line) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const record = parsed as Record<string, unknown>;
            // Las líneas de log del bot (ts+msg) no son el resumen: se usa el log run_summary como respaldo.
            if (typeof record.msg === 'string' && typeof record.ts === 'string') {
              if (
                record.msg === 'run_summary' &&
                record.data &&
                typeof record.data === 'object' &&
                !Array.isArray(record.data) &&
                !runSummaryLog
              ) {
                runSummaryLog = record.data as Record<string, unknown>;
              }
              continue;
            }
            summary = record;
            break;
          }
        } catch {
          // No es la línea JSON de resumen.
        }
      }
      if (!summary) summary = runSummaryLog;
    }
    job.summary = summary;
    // El bot sale con 3/4 en pausas controladas (sesión, nivel, lock): el resumen manda.
    const statusFromSummary = typeof summary?.status === 'string' ? summary.status : null;
    if (statusFromSummary && ['paused_auth', 'paused_challenge', 'paused_level_up', 'paused_locked'].includes(statusFromSummary)) {
      job.error = statusFromSummary;
    }

    this.activeJobId = null;
    this.activeChild = null;
    this.save();
    if (!this.stopping) {
      // Deja respirar al sistema de archivos y al lockfile antes de arrancar el siguiente.
      const timer = setTimeout(() => {
        this.drainTimer = null;
        this.drain();
      }, 150);
      timer.unref?.();
      this.drainTimer = timer;
    }
  }
}
