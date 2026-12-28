// Cola de grabación del render real de la pelea: una grabación simultánea como
// máximo, estados pending/recording/ready/failed, reintento automático controlado
// y persistencia ligera en JSON. Nunca lanza combates: solo graba peleas ya
// terminadas que el usuario pide o que el bot acaba de jugar.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SAFE_FIGHT_ID, type ReplayMeta, type ReplayStore } from './replay-store.js';

export type ReplayStatus = 'pending' | 'recording' | 'ready' | 'failed' | 'none';

export interface ReplayJob {
  id: string;
  brute: string;
  opponent: string | null;
  outcome: 'win' | 'loss' | 'unknown';
  date: string | null;
}

export interface ReplayItem extends ReplayJob {
  status: Exclude<ReplayStatus, 'none'>;
  attempts: number;
  autoRetries: number;
  error: string | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  nextAttemptAt: number;
}

export type ReplayRunnerResult = { ok: true } | { ok: false; error: string };

export interface ReplayView {
  status: ReplayStatus;
  error: string | null;
  attempts: number;
  meta: ReplayMeta | null;
  videoUrl: string | null;
  posterUrl: string | null;
  downloadUrl: string | null;
  requestedAt: string | null;
}

export interface ReplayQueueOptions {
  store: ReplayStore;
  enabled: boolean;
  maxRetries: number;
  retryDelayMs: number;
  stateFile: string;
  runner: (job: ReplayJob) => Promise<ReplayRunnerResult>;
  logger?: { info?(message: string, data?: Record<string, unknown>): void; warn(message: string, data?: Record<string, unknown>): void };
  now?: () => number;
  /** Programador inyectable (tests usan temporizadores controlados). */
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (handle: ReturnType<typeof setTimeout>) => void;
  onChange?: (id: string, view: ReplayView) => void;
}

interface Persisted {
  version: 1;
  items: ReplayItem[];
}

const MAX_ITEMS = 500;

export class ReplayQueue {
  private items = new Map<string, ReplayItem>();
  private activeId: string | null = null;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly cancelSchedule: (handle: ReturnType<typeof setTimeout>) => void;

  constructor(private readonly options: ReplayQueueOptions) {
    this.now = options.now ?? (() => Date.now());
    this.schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancelSchedule = options.cancelSchedule ?? ((handle) => clearTimeout(handle));
  }

  get enabled(): boolean {
    return this.options.enabled;
  }

  get activeJobId(): string | null {
    return this.activeId;
  }

  /** Carga la cola de disco: lo que quedó «recording» o «ready» sin archivo vuelve a pendiente. */
  init(): void {
    let data: Persisted | null = null;
    try {
      if (existsSync(this.options.stateFile)) {
        const raw = JSON.parse(readFileSync(this.options.stateFile, 'utf8')) as Partial<Persisted>;
        if (raw && raw.version === 1 && Array.isArray(raw.items)) data = raw as Persisted;
      }
    } catch {
      data = null;
    }
    if (data) {
      for (const item of data.items) {
        if (!item || typeof item.id !== 'string' || !SAFE_FIGHT_ID.test(item.id)) continue;
        if (item.status === 'recording') item.status = 'pending';
        if (item.status === 'ready' && !this.options.store.has(item.id)) {
          item.status = 'pending';
          item.autoRetries = 0;
        }
        this.items.set(item.id, {
          ...item,
          status: item.status,
          attempts: Number(item.attempts) || 0,
          autoRetries: Number(item.autoRetries) || 0,
          error: item.error ?? null,
          nextAttemptAt: Number(item.nextAttemptAt) || 0,
        });
      }
    }
    for (const item of this.items.values()) {
      // Si ya hay una grabación válida en disco, la cola lo refleja.
      if (this.options.store.has(item.id)) {
        item.status = 'ready';
        item.error = null;
        item.finishedAt ??= new Date(this.now()).toISOString();
      } else if (item.status === 'ready') {
        item.status = 'pending';
        item.autoRetries = 0;
      }
    }
    this.persist();
    this.drain();
  }

  /** Estado público de la grabación de un combate. */
  view(id: string): ReplayView {
    const item = this.items.get(id);
    const meta = this.options.store.getMeta(id);
    if (meta) {
      return {
        status: 'ready',
        error: null,
        attempts: item?.attempts ?? 0,
        meta,
        videoUrl: `/api/fights/${encodeURIComponent(id)}/video`,
        posterUrl: this.options.store.hasPoster(id) ? `/api/fights/${encodeURIComponent(id)}/poster` : null,
        downloadUrl: `/api/fights/${encodeURIComponent(id)}/video?download=1`,
        requestedAt: item?.requestedAt ?? null,
      };
    }
    if (!item) {
      return {
        status: 'none',
        error: null,
        attempts: 0,
        meta: null,
        videoUrl: null,
        posterUrl: null,
        downloadUrl: null,
        requestedAt: null,
      };
    }
    return {
      status: item.status,
      error: item.error,
      attempts: item.attempts,
      meta: null,
      videoUrl: null,
      posterUrl: null,
      downloadUrl: null,
      requestedAt: item.requestedAt,
    };
  }

  /**
   * Encola una grabación. Nunca duplica: si ya está pendiente/grabando/lista devuelve
   * el estado actual. Un reintento manual (botón «Generar grabación») reinicia el
   * contador de reintentos automáticos si antes falló.
   */
  enqueue(job: ReplayJob): { ok: boolean; code?: 'disabled' | 'invalid' | 'busy'; message?: string; view: ReplayView } {
    if (!SAFE_FIGHT_ID.test(job.id))
      return { ok: false, code: 'invalid', message: 'Identificador de combate no válido.', view: this.view(job.id) };
    if (!this.options.enabled) {
      return {
        ok: false,
        code: 'disabled',
        message: 'La grabación de vídeo está desactivada (FIGHT_VIDEO_ENABLED=false).',
        view: this.view(job.id),
      };
    }
    const existing = this.items.get(job.id);
    if (this.options.store.has(job.id)) {
      if (existing) {
        existing.status = 'ready';
        existing.error = null;
        this.persist();
      }
      return { ok: true, view: this.view(job.id) };
    }
    if (existing && (existing.status === 'pending' || existing.status === 'recording')) {
      return { ok: true, view: this.view(job.id) };
    }
    const nowIso = new Date(this.now()).toISOString();
    const item: ReplayItem = {
      id: job.id,
      brute: job.brute || existing?.brute || 'Bruto',
      opponent: job.opponent ?? existing?.opponent ?? null,
      outcome: job.outcome ?? existing?.outcome ?? 'unknown',
      date: job.date ?? existing?.date ?? null,
      status: 'pending',
      attempts: existing?.attempts ?? 0,
      autoRetries: 0,
      error: null,
      requestedAt: existing?.requestedAt ?? nowIso,
      startedAt: null,
      finishedAt: null,
      nextAttemptAt: 0,
    };
    this.items.set(job.id, item);
    this.trim();
    this.persist();
    this.emit(job.id);
    this.drain();
    return { ok: true, view: this.view(job.id) };
  }

  /** Detiene la cola (no espera a la grabación en curso: el worker es un proceso aparte). */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      this.cancelSchedule(this.timer);
      this.timer = null;
    }
  }

  private drain(): void {
    if (this.stopped || this.activeId) return;
    const now = this.now();
    let next: ReplayItem | null = null;
    let nextAt = Number.POSITIVE_INFINITY;
    for (const item of this.items.values()) {
      if (item.status !== 'pending') continue;
      if (item.nextAttemptAt <= now) {
        if (
          !next ||
          item.nextAttemptAt < next.nextAttemptAt ||
          (item.nextAttemptAt === next.nextAttemptAt && item.requestedAt < next.requestedAt)
        ) {
          next = item;
        }
      } else {
        nextAt = Math.min(nextAt, item.nextAttemptAt);
      }
    }
    if (!next) {
      if (Number.isFinite(nextAt)) this.armTimer(Math.max(1, nextAt - now));
      return;
    }
    this.activeId = next.id;
    next.status = 'recording';
    next.attempts += 1;
    next.startedAt = new Date(this.now()).toISOString();
    next.error = null;
    this.persist();
    this.emit(next.id);
    const job: ReplayJob = { id: next.id, brute: next.brute, opponent: next.opponent, outcome: next.outcome, date: next.date };
    void this.run(job);
  }

  private async run(job: ReplayJob): Promise<void> {
    let result: ReplayRunnerResult;
    try {
      result = await this.options.runner(job);
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300) };
    }
    this.activeId = null;
    const item = this.items.get(job.id);
    if (!item) {
      this.drain();
      return;
    }
    const meta = this.options.store.getMeta(job.id);
    if (result.ok && meta) {
      item.status = 'ready';
      item.error = null;
      item.finishedAt = new Date(this.now()).toISOString();
      this.options.logger?.info?.('replay_ready', { fightId: job.id, durationMs: meta.durationMs, bytes: meta.bytes });
      this.persist();
      this.emit(job.id);
    } else {
      const error = result.ok ? 'La grabación terminó sin archivo de vídeo.' : result.error || 'Fallo de grabación';
      if (item.autoRetries < this.options.maxRetries) {
        item.autoRetries += 1;
        item.status = 'pending';
        item.error = error;
        item.nextAttemptAt = this.now() + Math.max(0, this.options.retryDelayMs);
        this.options.logger?.warn('replay_retry_scheduled', { fightId: job.id, attempt: item.attempts, error });
        this.persist();
        this.emit(job.id);
        this.armTimer(Math.max(1, this.options.retryDelayMs));
      } else {
        item.status = 'failed';
        item.error = error;
        item.finishedAt = new Date(this.now()).toISOString();
        this.options.logger?.warn('replay_failed', { fightId: job.id, attempt: item.attempts, error });
        this.persist();
        this.emit(job.id);
      }
    }
    this.drain();
  }

  private armTimer(ms: number): void {
    if (this.stopped || this.timer) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      this.drain();
    }, ms);
    this.timer.unref?.();
  }

  private emit(id: string): void {
    try {
      this.options.onChange?.(id, this.view(id));
    } catch {
      // Un fallo del oyente no rompe la cola.
    }
  }

  private trim(): void {
    if (this.items.size <= MAX_ITEMS) return;
    const ordered = [...this.items.values()].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
    for (const item of ordered) {
      if (this.items.size <= MAX_ITEMS) break;
      if (item.id === this.activeId || item.status === 'pending' || item.status === 'recording') continue;
      this.items.delete(item.id);
    }
  }

  private persist(): void {
    try {
      const file = this.options.stateFile;
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const data: Persisted = { version: 1, items: [...this.items.values()] };
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, file);
    } catch (err) {
      this.options.logger?.warn('replay_queue_persist_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }
}
