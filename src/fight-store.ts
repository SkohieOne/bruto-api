// Almacén de repeticiones de combate en data/fights/<id>.json.
// Sin base de datos: un archivo pequeño por combate, con retención por días y
// por tamaño total (FIGHT_REPLAY_RETENTION_DAYS / FIGHT_REPLAY_MAX_MB).
// Todas las lecturas se validan con Zod y se sanean antes de devolverlas.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { storedFightSchema, toFightSummary, type FightSummary, type StoredFight } from './fights.js';

export interface FightStoreOptions {
  dir: string;
  retentionDays: number;
  maxMb: number;
  logger?: { warn(message: string, data?: Record<string, unknown>): void };
}

export interface FightListFilter {
  brute?: string | null;
  result?: 'win' | 'loss' | 'unknown' | null;
  from?: string | null;
  to?: string | null;
  page?: number;
  pageSize?: number;
}

export interface FightListResult {
  items: FightSummary[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const MAX_SCAN_FILES = 3000;

function fileFor(dir: string, id: string): string | null {
  if (!SAFE_ID.test(id) || id.includes('..')) return null;
  return path.join(dir, `${id}.json`);
}

/** Borra el JSON de un combate y su carpeta de grabación (data/fights/<id>/), si existe. */
function removeFightEntry(dir: string, file: string): void {
  unlinkSync(file);
  const id = path.basename(file).replace(/\.json$/, '');
  const mediaDir = path.join(dir, id);
  if (existsSync(mediaDir)) rmSync(mediaDir, { recursive: true, force: true });
}

function dayOf(value: string): string {
  // 'YYYY-MM-DD' a partir de ISO o fecha del sitio.
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  if (match && match[1]) return match[1];
  const time = Date.parse(value);
  if (Number.isNaN(time)) return '';
  return new Date(time).toISOString().slice(0, 10);
}

export class FightStore {
  constructor(private readonly options: FightStoreOptions) {}

  get dir(): string {
    return this.options.dir;
  }

  private ensureDir(): void {
    mkdirSync(this.options.dir, { recursive: true });
  }

  /** Guarda una repetición validada y aplica la retención. */
  save(input: unknown): StoredFight | null {
    const parsed = storedFightSchema.safeParse(input);
    if (!parsed.success) {
      this.warn('fight_replay_invalid', { error: parsed.error.issues[0]?.message ?? 'desconocido' });
      return null;
    }
    const file = fileFor(this.options.dir, parsed.data.id);
    if (!file) return null;
    try {
      this.ensureDir();
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(parsed.data), 'utf8');
      renameSync(tmp, file);
      this.prune();
      return parsed.data;
    } catch (err) {
      this.warn('fight_replay_save_failed', { error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  get(id: string): StoredFight | null {
    const file = fileFor(this.options.dir, id);
    if (!file || !existsSync(file)) return null;
    try {
      const parsed = storedFightSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Lista resúmenes con filtros y paginación (orden: más reciente primero). */
  list(filter: FightListFilter = {}): FightListResult {
    const pageSize = Math.min(50, Math.max(1, Math.trunc(filter.pageSize ?? 10)));
    const page = Math.max(1, Math.trunc(filter.page ?? 1));
    let names: string[] = [];
    try {
      names = readdirSync(this.options.dir)
        .filter((name) => name.endsWith('.json') && !name.includes('.tmp-'))
        .slice(0, MAX_SCAN_FILES);
    } catch {
      names = [];
    }
    const brute = filter.brute ? filter.brute.trim().toLowerCase() : null;
    const from = filter.from ? dayOf(filter.from) : null;
    const to = filter.to ? dayOf(filter.to) : null;
    const items: Array<{ summary: FightSummary; sortKey: string }> = [];
    for (const name of names) {
      const id = name.slice(0, -5);
      const fight = this.get(id);
      if (!fight) continue;
      if (brute) {
        const inBrute = fight.brute.toLowerCase().includes(brute);
        const inOpponent = (fight.opponent ?? '').toLowerCase().includes(brute);
        if (!inBrute && !inOpponent) continue;
      }
      if (filter.result && fight.outcome !== filter.result) continue;
      const day = dayOf(fight.date || fight.savedAt);
      if (from && day && day < from) continue;
      if (to && day && day > to) continue;
      items.push({ summary: toFightSummary(fight), sortKey: fight.date || fight.savedAt });
    }
    items.sort((a, b) => b.sortKey.localeCompare(a.sortKey) || b.summary.id.localeCompare(a.summary.id));
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const start = (page - 1) * pageSize;
    return {
      items: items.slice(start, start + pageSize).map((item) => item.summary),
      total,
      page,
      pageSize,
      pages,
    };
  }

  /**
   * Retención: borra por antigüedad (retenciónDays, 0 = sin límite de días) y,
   * si el total supera maxMb, borra primero los más antiguos. Devuelve cuántos quitó.
   */
  prune(nowMs = Date.now()): number {
    let removed = 0;
    let entries: Array<{ file: string; size: number; mtimeMs: number; savedAt: number }> = [];
    try {
      const names = readdirSync(this.options.dir).filter((name) => name.endsWith('.json') && !name.includes('.tmp-'));
      entries = names.map((name) => {
        const file = path.join(this.options.dir, name);
        try {
          const st = statSync(file);
          let savedAt = st.mtimeMs;
          try {
            const raw = JSON.parse(readFileSync(file, 'utf8')) as { savedAt?: unknown };
            const parsed = typeof raw.savedAt === 'string' ? Date.parse(raw.savedAt) : Number.NaN;
            if (Number.isFinite(parsed)) savedAt = parsed;
          } catch {
            // Archivo corrupto: se usa mtime.
          }
          return { file, size: st.size, mtimeMs: st.mtimeMs, savedAt };
        } catch {
          return { file, size: 0, mtimeMs: 0, savedAt: 0 };
        }
      });
    } catch {
      return 0;
    }
    // 1) antigüedad
    if (this.options.retentionDays > 0) {
      const cutoff = nowMs - this.options.retentionDays * 86_400_000;
      for (const entry of [...entries]) {
        if (entry.savedAt > 0 && entry.savedAt < cutoff) {
          try {
            removeFightEntry(this.options.dir, entry.file);
            removed += 1;
            entries = entries.filter((candidate) => candidate.file !== entry.file);
          } catch {
            // Si no se puede borrar, se deja para la próxima vez.
          }
        }
      }
    }
    // 2) tamaño total
    const maxBytes = Math.max(0, this.options.maxMb) * 1024 * 1024;
    if (maxBytes > 0) {
      let total = entries.reduce((acc, entry) => acc + entry.size, 0);
      const oldestFirst = [...entries].sort((a, b) => a.savedAt - b.savedAt);
      for (const entry of oldestFirst) {
        if (total <= maxBytes) break;
        try {
          removeFightEntry(this.options.dir, entry.file);
          total -= entry.size;
          removed += 1;
        } catch {
          // sin permiso: se corta
        }
      }
    }
    return removed;
  }

  private warn(message: string, data?: Record<string, unknown>): void {
    this.options.logger?.warn(message, data);
  }
}
