// Registro de auditoría del panel: quién hizo qué y cuándo.
// Archivo JSONL en data/audit.jsonl (modo 0600), con rotación simple por tamaño.
// Nunca guarda tokens, contraseñas, cookies ni URLs completas.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './security.js';

export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.logout',
  'auth.rotate_token',
  'account.create',
  'account.delete',
  'account.update',
  'account.sync',
  'account.login.start',
  'account.login.stop',
  'account.login.result',
  'brute.update',
  'brute.levelup.list',
  'brute.levelup.choose',
  'job.start',
  'job.retry',
  'job.cancel',
  'config.update',
  'scheduler.apply',
  'webhook.test',
  'backup.create',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type AuditResult = 'ok' | 'denied' | 'error';

export interface AuditEntry {
  ts: string;
  actor: string;
  ip: string;
  action: string;
  target: string | null;
  result: AuditResult;
  detail: string | null;
}

export interface AuditInput {
  action: AuditAction | string;
  actor: string;
  ip: string;
  target?: string | null;
  result: AuditResult;
  detail?: string | null;
}

const MAX_FILE_BYTES = 512 * 1024;

function clean(value: string | null | undefined, max = 200): string | null {
  if (value === undefined || value === null) return null;
  const text = redactSecrets(String(value))
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  return text.length > 0 ? text.slice(0, max) : null;
}

export class AuditLog {
  constructor(private readonly filePath: string) {}

  append(input: AuditInput, now: Date = new Date()): AuditEntry {
    const entry: AuditEntry = {
      ts: now.toISOString(),
      actor: clean(input.actor, 60) ?? 'anonymous',
      ip: clean(input.ip, 64) ?? 'unknown',
      action: clean(input.action, 60) ?? 'unknown',
      target: clean(input.target, 120),
      result: input.result,
      detail: clean(input.detail, 300),
    };
    try {
      const dir = path.dirname(this.filePath);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      this.rotateIfNeeded();
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
      try {
        chmodSync(this.filePath, 0o600);
      } catch {
        // Windows no aplica permisos POSIX.
      }
    } catch {
      // La auditoría nunca debe tumbar la operación principal.
    }
    return entry;
  }

  private rotateIfNeeded(): void {
    if (!existsSync(this.filePath)) return;
    let size = 0;
    try {
      size = statSync(this.filePath).size;
    } catch {
      return;
    }
    if (size < MAX_FILE_BYTES) return;
    try {
      const backup = `${this.filePath}.1`;
      rmSync(backup, { force: true });
      renameSync(this.filePath, backup);
    } catch {
      // Si falla la rotación se sigue escribiendo en el archivo actual.
    }
  }

  read(filters: { limit?: number; offset?: number; action?: string | null; q?: string | null } = {}): {
    entries: AuditEntry[];
    total: number;
    actions: string[];
    limit: number;
    offset: number;
  } {
    const limit = Math.min(500, Math.max(1, filters.limit ?? 100));
    const offset = Math.max(0, filters.offset ?? 0);
    const all: AuditEntry[] = [];
    const actionSet = new Set<string>();
    for (const file of [this.filePath, `${this.filePath}.1`]) {
      if (!existsSync(file)) continue;
      let raw = '';
      try {
        raw = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as Partial<AuditEntry>;
          if (parsed && typeof parsed.ts === 'string' && typeof parsed.action === 'string') {
            all.push({
              ts: parsed.ts,
              actor: typeof parsed.actor === 'string' ? parsed.actor : 'unknown',
              ip: typeof parsed.ip === 'string' ? parsed.ip : 'unknown',
              action: parsed.action,
              target: typeof parsed.target === 'string' ? parsed.target : null,
              result: parsed.result === 'ok' || parsed.result === 'denied' || parsed.result === 'error' ? parsed.result : 'error',
              detail: typeof parsed.detail === 'string' ? parsed.detail : null,
            });
            actionSet.add(parsed.action);
          }
        } catch {
          // Línea corrupta o parcial: se ignora.
        }
      }
    }
    // Más recientes primero.
    all.sort((a, b) => b.ts.localeCompare(a.ts));
    const action = filters.action?.trim() || null;
    const q = filters.q?.trim().toLowerCase() || '';
    const filtered = all.filter((entry) => {
      if (action && entry.action !== action) return false;
      if (q) {
        const haystack = `${entry.action} ${entry.actor} ${entry.target ?? ''} ${entry.detail ?? ''} ${entry.result}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    return {
      entries: filtered.slice(offset, offset + limit),
      total: filtered.length,
      actions: [...actionSet].sort(),
      limit,
      offset,
    };
  }
}
