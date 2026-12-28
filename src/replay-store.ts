// Almacén de grabaciones del render real de la pelea: data/fights/<id>/replay.webm,
// poster.jpg y meta.json. Valida metadatos con Zod, evita rutas peligrosas y aplica
// retención por días y por tamaño total (FIGHT_REPLAY_RETENTION_DAYS / FIGHT_REPLAY_MAX_MB).

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const SAFE_FIGHT_ID = /^[A-Za-z0-9_-]{1,120}$/;

export const replayMetaSchema = z.object({
  id: z.string().regex(SAFE_FIGHT_ID, 'id no válido'),
  brute: z.string().trim().min(1).max(80),
  opponent: z.string().trim().max(80).nullable(),
  outcome: z.enum(['win', 'loss', 'unknown']),
  date: z.string().trim().max(40).nullable(),
  recordedAt: z.string().trim().min(1).max(40),
  durationMs: z.number().int().min(1).max(3_600_000),
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
  fps: z.number().int().min(1).max(120),
  bitrateKbps: z.number().int().min(1).max(20000),
  bytes: z.number().int().min(1),
  hasAudio: z.boolean(),
  source: z.enum(['site', 'mock']),
});
export type ReplayMeta = z.infer<typeof replayMetaSchema>;

export interface ReplaySaveInput {
  id: string;
  video: Buffer;
  poster?: Buffer | null;
  meta: Omit<ReplayMeta, 'id' | 'bytes'> & { bytes?: number };
}

export interface ReplayStoreOptions {
  dir: string;
  retentionDays: number;
  maxMb: number;
  logger?: { warn(message: string, data?: Record<string, unknown>): void };
}

const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

export class ReplayStore {
  constructor(private readonly options: ReplayStoreOptions) {}

  get dir(): string {
    return this.options.dir;
  }

  dirFor(id: string): string | null {
    if (!SAFE_FIGHT_ID.test(id) || id.includes('..')) return null;
    const base = path.resolve(this.options.dir);
    const full = path.resolve(base, id);
    if (!full.startsWith(`${base}${path.sep}`)) return null;
    return full;
  }

  metaPath(id: string): string | null {
    const dir = this.dirFor(id);
    return dir ? path.join(dir, 'meta.json') : null;
  }

  videoPath(id: string): string | null {
    const dir = this.dirFor(id);
    return dir ? path.join(dir, 'replay.webm') : null;
  }

  posterPath(id: string): string | null {
    const dir = this.dirFor(id);
    return dir ? path.join(dir, 'poster.jpg') : null;
  }

  /** Devuelve los metadatos validados si existen la grabación y su meta. */
  getMeta(id: string): ReplayMeta | null {
    const metaFile = this.metaPath(id);
    const videoFile = this.videoPath(id);
    if (!metaFile || !videoFile || !existsSync(metaFile) || !existsSync(videoFile)) return null;
    try {
      const parsed = replayMetaSchema.safeParse(JSON.parse(readFileSync(metaFile, 'utf8')));
      if (!parsed.success || parsed.data.id !== id) return null;
      return parsed.data;
    } catch {
      return null;
    }
  }

  has(id: string): boolean {
    return this.getMeta(id) !== null;
  }

  hasPoster(id: string): boolean {
    const file = this.posterPath(id);
    return Boolean(file && existsSync(file));
  }

  /** Guarda vídeo, miniatura y metadatos de forma atómica (tmp + rename). */
  save(input: ReplaySaveInput): ReplayMeta | null {
    const dir = this.dirFor(input.id);
    if (!dir) return null;
    if (!Buffer.isBuffer(input.video) || input.video.length < 32 || !input.video.subarray(0, 4).equals(WEBM_MAGIC)) {
      this.warn('replay_save_invalid_video', { id: input.id });
      return null;
    }
    const parsed = replayMetaSchema.safeParse({
      ...input.meta,
      id: input.id,
      bytes: input.video.length,
    });
    if (!parsed.success) {
      this.warn('replay_save_invalid_meta', { id: input.id, error: parsed.error.issues[0]?.message ?? 'desconocido' });
      return null;
    }
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const videoFile = path.join(dir, 'replay.webm');
      const videoTmp = `${videoFile}.tmp-${process.pid}`;
      writeFileSync(videoTmp, input.video, { mode: 0o600 });
      renameSync(videoTmp, videoFile);
      const posterFile = path.join(dir, 'poster.jpg');
      if (input.poster && Buffer.isBuffer(input.poster) && input.poster.length > 32 && input.poster.subarray(0, 3).equals(JPEG_MAGIC)) {
        const posterTmp = `${posterFile}.tmp-${process.pid}`;
        writeFileSync(posterTmp, input.poster, { mode: 0o600 });
        renameSync(posterTmp, posterFile);
      } else if (existsSync(posterFile)) {
        rmSync(posterFile, { force: true });
      }
      const metaFile = path.join(dir, 'meta.json');
      const metaTmp = `${metaFile}.tmp-${process.pid}`;
      writeFileSync(metaTmp, JSON.stringify(parsed.data), { encoding: 'utf8', mode: 0o600 });
      renameSync(metaTmp, metaFile);
      return parsed.data;
    } catch (err) {
      this.warn('replay_save_failed', { id: input.id, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  /** Borra la grabación de un combate (vídeo, miniatura y metadatos). */
  remove(id: string): boolean {
    const dir = this.dirFor(id);
    if (!dir || !existsSync(dir)) return false;
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  /** Retención: borra por antigüedad y, si el total supera maxMb, primero las más antiguas. */
  prune(nowMs = Date.now()): number {
    let removed = 0;
    let entries: Array<{ id: string; dir: string; size: number; recordedAt: number }> = [];
    try {
      const names = readdirSync(this.options.dir);
      for (const name of names) {
        if (name.includes('.tmp-')) {
          try {
            rmSync(path.join(this.options.dir, name), { recursive: true, force: true });
          } catch {
            // se deja para la próxima
          }
          continue;
        }
        const dir = this.dirFor(name);
        if (!dir) continue;
        try {
          const st = statSync(dir);
          if (!st.isDirectory()) continue;
          let size = 0;
          let recordedAt = st.mtimeMs;
          for (const file of readdirSync(dir)) {
            try {
              size += statSync(path.join(dir, file)).size;
            } catch {
              // archivo desaparecido
            }
          }
          try {
            const raw = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8')) as { recordedAt?: unknown };
            const parsed = typeof raw.recordedAt === 'string' ? Date.parse(raw.recordedAt) : Number.NaN;
            if (Number.isFinite(parsed)) recordedAt = parsed;
          } catch {
            // sin meta legible: se usa mtime
          }
          entries.push({ id: name, dir, size, recordedAt });
        } catch {
          // entrada no accesible
        }
      }
    } catch {
      return 0;
    }
    if (this.options.retentionDays > 0) {
      const cutoff = nowMs - this.options.retentionDays * 86_400_000;
      for (const entry of [...entries]) {
        if (entry.recordedAt > 0 && entry.recordedAt < cutoff) {
          try {
            rmSync(entry.dir, { recursive: true, force: true });
            removed += 1;
            entries = entries.filter((candidate) => candidate.dir !== entry.dir);
          } catch {
            // sin permiso: se deja
          }
        }
      }
    }
    const maxBytes = Math.max(0, this.options.maxMb) * 1024 * 1024;
    if (maxBytes > 0) {
      let total = entries.reduce((acc, entry) => acc + entry.size, 0);
      const oldestFirst = [...entries].sort((a, b) => a.recordedAt - b.recordedAt);
      for (const entry of oldestFirst) {
        if (total <= maxBytes) break;
        try {
          rmSync(entry.dir, { recursive: true, force: true });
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
