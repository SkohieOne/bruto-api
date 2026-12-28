#!/usr/bin/env node
// Runner para ejecución programada (systemd timer / cron / Programador de tareas).
// 1) Resuelve la cuenta si se pasa --account <id>: usa su perfil aislado, su estrategia
//    y sus límites (los null heredan del .env). Si la cuenta está excluida, no ejecuta.
// 2) Espera un retardo aleatorio (jitter, --jitter o SCHEDULE_JITTER_MAX_SECONDS).
// 3) Lanza dist/index.js con --account y el resto de argumentos.
// El lockfile interno del bot (LOCK_FILE) evita solapes; systemd añade flock como barrera extra.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(projectRoot, 'dist', 'index.js');
process.chdir(projectRoot);
// Mismo archivo de entorno que loadConfig (LABRUTA_ENV_FILE permite aislar tests).
const envFile = process.env.LABRUTA_ENV_FILE?.trim()
  ? path.resolve(projectRoot, process.env.LABRUTA_ENV_FILE.trim())
  : path.join(projectRoot, '.env');
dotenv.config({ path: envFile, quiet: true, override: false });

const argv = process.argv.slice(2);
let accountId = null;
let jitterArg = null;
const passthrough = [];
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--account') {
    accountId = argv[i + 1] ?? null;
    i += 1;
  } else if (arg.startsWith('--account=')) {
    accountId = arg.slice('--account='.length);
  } else if (arg === '--jitter') {
    jitterArg = argv[i + 1] ?? null;
    i += 1;
  } else if (arg.startsWith('--jitter=')) {
    jitterArg = arg.slice('--jitter='.length);
  } else if (arg !== undefined) {
    passthrough.push(arg);
  }
}

if (accountId !== null && !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(accountId)) {
  console.error('[scheduled] --account inválido.');
  process.exit(2);
}

function parseJitterMax(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 300;
  const value = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(value) || value < 0 || value > 7200 || String(value) !== String(raw).trim()) {
    console.error('[scheduled] jitter inválido: usa un entero entre 0 y 7200.');
    process.exit(2);
  }
  return value;
}

const jitterMax = parseJitterMax(jitterArg ?? process.env.SCHEDULE_JITTER_MAX_SECONDS);

if (!existsSync(entry)) {
  console.error(`[scheduled] No existe ${entry}. Ejecuta "npm run build" antes de programar la tarea.`);
  process.exit(2);
}

let childEnv = process.env;
let childArgs = [entry, ...passthrough];

if (accountId) {
  let config;
  let accounts;
  try {
    ({ loadConfig: config } = await import('../dist/config.js'));
    const { loadAccountsSafe, resolveProfileDir } = await import('../dist/accounts.js');
    const cfg = config({ account: accountId });
    const data = loadAccountsSafe(cfg.accountsFile, cfg.userDataDir, projectRoot);
    accounts = data?.accounts[accountId] ?? null;
    if (!accounts) {
      console.error(`[scheduled] La cuenta "${accountId}" no existe en accounts.json.`);
      process.exit(2);
    }
    if (accounts.excluded) {
      console.log(`[scheduled] La cuenta "${accountId}" está excluida; no se ejecuta.`);
      process.exit(0);
    }
    childEnv = {
      ...process.env,
      USER_DATA_DIR: resolveProfileDir(accounts.profileDir, projectRoot),
    };
    const limits = accounts.limits ?? {};
    if (limits.maxActionsPerRun !== null && limits.maxActionsPerRun !== undefined) {
      childEnv.MAX_ACTIONS_PER_RUN = String(limits.maxActionsPerRun);
    }
    if (limits.maxFightsPerBrutePerDay !== null && limits.maxFightsPerBrutePerDay !== undefined) {
      childEnv.MAX_FIGHTS_PER_BRUTE_PER_DAY = String(limits.maxFightsPerBrutePerDay);
    }
    if (limits.tournamentsEnabled !== null && limits.tournamentsEnabled !== undefined) {
      childEnv.TOURNAMENTS_ENABLED = limits.tournamentsEnabled ? 'true' : 'false';
    }
    if (accounts.levelUpStrategy && accounts.levelUpStrategy !== 'inherit') {
      childEnv.LEVEL_UP_STRATEGY = accounts.levelUpStrategy;
    }
    childArgs = [entry, '--account', accountId, ...passthrough];
    console.log(`[scheduled] cuenta "${accountId}": perfil ${childEnv.USER_DATA_DIR}`);
  } catch (err) {
    console.error(`[scheduled] No se pudo preparar la cuenta "${accountId}": ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

const jitterSeconds = jitterMax > 0 ? Math.floor(Math.random() * (jitterMax + 1)) : 0;
if (jitterSeconds > 0) {
  console.log(`[scheduled] esperando ${jitterSeconds}s (jitter 0-${jitterMax}s) antes de lanzar el bot`);
  await new Promise((resolve) => setTimeout(resolve, jitterSeconds * 1000));
}

const child = spawn(process.execPath, childArgs, {
  cwd: projectRoot,
  env: childEnv,
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}

child.on('error', (err) => {
  console.error(`[scheduled] no se pudo lanzar el bot: ${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[scheduled] el bot terminó por la señal ${signal}`);
    process.exitCode = signal === 'SIGINT' ? 130 : 1;
    return;
  }
  process.exitCode = code ?? 1;
});
