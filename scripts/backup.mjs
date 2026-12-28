#!/usr/bin/env node
// Copia de seguridad local de los datos del bot y del panel.
// Uso: node scripts/backup.mjs [--data <dir>] [--dir <backups>] [--keep <n>] [--json]
// Copia state.json, accounts.json, schedule.json, jobs.json y audit.jsonl si existen,
// crea manifest.json y rota las copias antiguas (conserva las N más recientes).

import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const opts = { dataDir: path.join(projectRoot, 'data'), backupsDir: path.join(projectRoot, 'backups'), keep: 14, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--data') opts.dataDir = path.resolve(argv[++i] ?? opts.dataDir);
    else if (arg === '--dir') opts.backupsDir = path.resolve(argv[++i] ?? opts.backupsDir);
    else if (arg === '--keep') {
      const value = Number.parseInt(argv[++i] ?? '', 10);
      if (Number.isFinite(value) && value >= 1 && value <= 365) opts.keep = value;
    }
  }
  return opts;
}

function timestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

const opts = parseArgs(process.argv.slice(2));
const fileName = path.basename(opts.dataDir) || 'data';
const stamp = timestamp(new Date());
const backupName = `backup-${stamp}`;
const backupDir = path.join(opts.backupsDir, backupName);
mkdirSync(backupDir, { recursive: true, mode: 0o700 });
try {
  chmodSync(backupDir, 0o700);
} catch {
  // Windows no aplica permisos POSIX.
}

const FILES = ['state.json', 'accounts.json', 'schedule.json', 'jobs.json', 'audit.jsonl'];
const files = [];
const missing = [];
for (const name of FILES) {
  const source = path.join(opts.dataDir, name);
  if (!existsSync(source)) {
    missing.push(name);
    continue;
  }
  const target = path.join(backupDir, name);
  copyFileSync(source, target);
  try {
    chmodSync(target, 0o600);
  } catch {
    // Windows no aplica permisos POSIX.
  }
  files.push({ name, bytes: statSync(target).size });
}

const manifest = { createdAt: new Date().toISOString(), source: fileName, files, missing };
writeFileSync(path.join(backupDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });

// Retención: conserva las copias más recientes.
const removed = [];
try {
  const existing = readdirSync(opts.backupsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('backup-'))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const name of existing.slice(opts.keep)) {
    rmSync(path.join(opts.backupsDir, name), { recursive: true, force: true });
    removed.push(name);
  }
} catch {
  // Sin permisos para rotar: se conserva lo copiado.
}

// Resumen legible desde el manifest por si el stdout se pierde.
try {
  writeFileSync(
    path.join(opts.backupsDir, 'latest.json'),
    `${JSON.stringify({ backup: backupName, createdAt: manifest.createdAt, files: files.length }, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
} catch {
  // Opcional.
}

const summary = { ok: true, backup: backupName, createdAt: manifest.createdAt, files, removed };
if (opts.json) {
  process.stdout.write(`${JSON.stringify(summary)}\n`);
} else {
  process.stdout.write(`Backup ${backupName}: ${files.length} archivo(s), ${removed.length} copia(s) antigua(s) eliminada(s).\n`);
}

// Verificación de legibilidad del manifest recién escrito.
try {
  JSON.parse(readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
} catch {
  process.exitCode = 1;
}
