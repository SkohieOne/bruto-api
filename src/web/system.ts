// Salud del sistema y métricas Prometheus del panel.
// Todo se calcula en el servidor a partir de datos locales; nunca incluye secretos.

import { existsSync, readdirSync, readFileSync, statfsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function readVersion(root: string): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (parsed && typeof parsed === 'object') {
      const version = (parsed as Record<string, unknown>).version;
      if (typeof version === 'string') return version;
    }
  } catch {
    // Sin package.json legible.
  }
  return '0.0.0';
}

export interface BackupInfo {
  name: string;
  createdAt: string | null;
  files: Array<{ name: string; bytes: number }>;
  totalBytes: number;
}

/** Lista los backups creados por scripts/backup.mjs (uno por carpeta con manifest.json). */
export function listBackups(backupsDir: string): BackupInfo[] {
  if (!existsSync(backupsDir)) return [];
  const result: BackupInfo[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(backupsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('backup-'))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
  for (const name of names) {
    const manifestPath = path.join(backupsDir, name, 'manifest.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      const filesRaw = Array.isArray(record.files) ? record.files : [];
      const files = filesRaw
        .map((file) => {
          const item = file && typeof file === 'object' ? (file as Record<string, unknown>) : {};
          return {
            name: typeof item.name === 'string' ? item.name : 'archivo',
            bytes: typeof item.bytes === 'number' ? item.bytes : 0,
          };
        })
        .filter((file) => file.name !== 'archivo' || file.bytes > 0);
      result.push({
        name,
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : null,
        files,
        totalBytes: files.reduce((acc, file) => acc + file.bytes, 0),
      });
    } catch {
      // Manifest corrupto: se omite.
    }
  }
  return result;
}

export interface FileHealth {
  name: string;
  exists: boolean;
  bytes: number;
  updatedAt: string | null;
}

export interface SystemHealthInputs {
  root: string;
  version: string;
  startedAtMs: number;
  dataFiles: Array<{ name: string; path: string }>;
  lock: { exists: boolean; active: boolean; stale: boolean; pid: number | null; startedAt: string | null };
  job: { active: { id: string; kind: string; startedAt: string | null } | null; queued: number };
  sessions: { active: number };
  login: { accountId: string; state: string } | null;
  scheduler: unknown;
  backupsDir: string;
  diskPath: string;
  nowMs?: number;
}

export interface SystemHealth {
  version: string;
  node: string;
  platform: string;
  pid: number;
  uptimeSeconds: number;
  time: string;
  memory: { totalBytes: number; freeBytes: number; usedPct: number; processRssBytes: number };
  disk: { path: string; totalBytes: number; freeBytes: number; usedPct: number };
  loadAverage: number[];
  dataFiles: FileHealth[];
  lock: SystemHealthInputs['lock'];
  job: SystemHealthInputs['job'];
  sessions: { active: number };
  login: { accountId: string; state: string } | null;
  scheduler: unknown;
  lastBackup: BackupInfo | null;
  backupsCount: number;
}

function roundPct(used: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.round((used / total) * 1000) / 10;
}

export function collectSystemHealth(input: SystemHealthInputs): SystemHealth {
  const nowMs = input.nowMs ?? Date.now();
  let diskTotal = 0;
  let diskFree = 0;
  try {
    const stats = statfsSync(input.diskPath);
    diskTotal = stats.blocks * stats.bsize;
    diskFree = stats.bavail * stats.bsize;
  } catch {
    // statfs no disponible: se informa 0.
  }
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const files: FileHealth[] = input.dataFiles.map((file) => {
    if (!existsSync(file.path)) return { name: file.name, exists: false, bytes: 0, updatedAt: null };
    try {
      const stats = statSync(file.path);
      return { name: file.name, exists: true, bytes: stats.size, updatedAt: stats.mtime.toISOString() };
    } catch {
      return { name: file.name, exists: false, bytes: 0, updatedAt: null };
    }
  });
  const backups = listBackups(input.backupsDir);
  return {
    version: input.version,
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    pid: process.pid,
    uptimeSeconds: Math.max(0, Math.round((nowMs - input.startedAtMs) / 1000)),
    time: new Date(nowMs).toISOString(),
    memory: {
      totalBytes: totalMem,
      freeBytes: freeMem,
      usedPct: roundPct(totalMem - freeMem, totalMem),
      processRssBytes: process.memoryUsage().rss,
    },
    disk: {
      path: input.diskPath,
      totalBytes: diskTotal,
      freeBytes: diskFree,
      usedPct: roundPct(diskTotal - diskFree, diskTotal),
    },
    loadAverage: os.loadavg().map((value) => Math.round(value * 100) / 100),
    dataFiles: files,
    lock: input.lock,
    job: input.job,
    sessions: input.sessions,
    login: input.login,
    scheduler: input.scheduler,
    lastBackup: backups[0] ?? null,
    backupsCount: backups.length,
  };
}

export interface MetricsInput {
  version: string;
  startedAtMs: number;
  nowMs?: number;
  lockActive: boolean;
  jobActive: boolean;
  jobsQueued: number;
  jobs: Array<{ status: string }>;
  brutes: number;
  fights: number;
  wins: number;
  losses: number;
  xp: number;
  levelUps: number;
  tournaments: number;
  accounts: Record<string, number>;
  sessionsActive: number;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

/** Métricas en formato de texto Prometheus 0.0.4 (sin dependencias). */
export function renderMetrics(input: MetricsInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const lines: string[] = [];
  const metric = (name: string, help: string, type: 'gauge' | 'counter', value: number, labels?: Record<string, string>): void => {
    lines.push(`# HELP ${name} ${help}`);
    lines.push(`# TYPE ${name} ${type}`);
    const labelText = labels
      ? `{${Object.entries(labels)
          .map(([key, val]) => `${key}="${escapeLabel(val)}"`)
          .join(',')}}`
      : '';
    lines.push(`${name}${labelText} ${Number.isFinite(value) ? value : 0}`);
  };
  metric('labruta_up', '1 si el panel web responde.', 'gauge', 1);
  lines.push(
    '# HELP labruta_info Version del panel.',
    '# TYPE labruta_info gauge',
    `labruta_info{version="${escapeLabel(input.version)}"} 1`,
  );
  metric('labruta_uptime_seconds', 'Segundos desde el arranque del panel.', 'gauge', Math.round((nowMs - input.startedAtMs) / 1000));
  metric('labruta_lock_active', '1 si el lockfile del bot esta activo.', 'gauge', input.lockActive ? 1 : 0);
  metric('labruta_job_active', '1 si hay una ejecucion en curso.', 'gauge', input.jobActive ? 1 : 0);
  metric('labruta_jobs_queued', 'Trabajos en cola.', 'gauge', input.jobsQueued);
  metric('labruta_brutes', 'Brutos registrados en state.json.', 'gauge', input.brutes);
  metric('labruta_fights_total', 'Combates completados.', 'counter', input.fights);
  metric('labruta_wins_total', 'Victorias.', 'counter', input.wins);
  metric('labruta_losses_total', 'Derrotas.', 'counter', input.losses);
  metric('labruta_xp_total', 'XP acumulada.', 'counter', input.xp);
  metric('labruta_level_ups_total', 'Subidas de nivel completadas.', 'counter', input.levelUps);
  metric('labruta_tournaments_total', 'Inscripciones en torneos.', 'counter', input.tournaments);
  metric('labruta_sessions_active', 'Sesiones activas del panel.', 'gauge', input.sessionsActive);
  for (const [state, count] of Object.entries(input.accounts).sort(([a], [b]) => a.localeCompare(b))) {
    metric('labruta_accounts', 'Cuentas del juego por estado de sesion.', 'gauge', count, { state });
  }
  const jobStatuses = ['succeeded', 'failed', 'queued', 'running'];
  for (const status of jobStatuses) {
    metric('labruta_jobs_total', 'Trabajos por estado.', 'gauge', input.jobs.filter((job) => job.status === status).length, { status });
  }
  return `${lines.join('\n')}\n`;
}
