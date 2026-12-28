// Tests de integración del worker de sincronización de cuentas:
// lanzan dist/web/account-worker.js contra el sitio simulado con Chromium headless
// y comprueban state.json, accounts.json, códigos de error y que no se filtre nada sensible.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAccount, loadAccounts, writeAccounts } from '../dist/accounts.js';
import { startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = path.join(ROOT, 'dist', 'web', 'account-worker.js');

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-sync-'));
  const file = path.join(dir, 'accounts.json');
  const ctx = { cwd: dir, defaultProfileDir: path.join(dir, 'profile') };
  const data = loadAccounts(file, ctx);
  createAccount(data, { label: 'Secundaria', id: 'secundaria' }, ctx);
  // Perfil aislado dentro del directorio temporal del test (no en el proyecto).
  data.accounts.secundaria.profileDir = path.resolve(dir, 'profiles', 'secundaria');
  writeAccounts(file, data);
  return { dir, accountsFile: file, ctx };
}

function workerEnv(mockUrl, env) {
  return {
    ...process.env,
    BASE_URL: mockUrl,
    USER_DATA_DIR: path.join(env.dir, 'profile'),
    STATE_FILE: path.join(env.dir, 'state.json'),
    ACCOUNTS_FILE: env.accountsFile,
    LOCK_FILE: path.join(env.dir, 'bot.lock'),
    LOG_DIR: path.join(env.dir, 'logs'),
    HEADLESS: 'true',
    DRY_RUN: 'false',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    NAV_TIMEOUT_MS: '15000',
    ACTION_TIMEOUT_MS: '4000',
    CONTENT_TIMEOUT_MS: '4000',
    AUTH_TIMEOUT_MS: '4000',
    RETRY_BASE_DELAY_MS: '50',
    RETRY_MAX_DELAY_MS: '150',
    WEBHOOK_URL: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    LEVEL_UP_STRATEGY: 'manual',
    LEVEL_UP_WEBHOOK_URL: '',
    LEVEL_UP_WEBHOOK_TOKEN: '',
    LOG_LEVEL: 'info',
  };
}

function runSync(mockUrl, env, accountId = 'default') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, 'sync', accountId], {
      cwd: ROOT,
      env: workerEnv(mockUrl, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timeout esperando al worker. stdout:\n${stdout.slice(-1500)}\nstderr:\n${stderr.slice(-1500)}`));
    }, 120000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      const lines = stdout
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      let result;
      try {
        result = JSON.parse(lines.at(-1) ?? 'null');
      } catch {
        result = null;
      }
      resolve({ code, stdout, stderr, result, lines });
    });
  });
}

function readAccountsFile(env) {
  return JSON.parse(readFileSync(env.accountsFile, 'utf8'));
}

test('sync detecta y sincroniza los brutos de la cuenta (sesión activa)', async () => {
  const env = setup();
  const mock = await startMockSite({
    brutes: {
      alpha: { level: 3, xp: 10, fightsLeft: 2, levelUpPending: false, tournament: 'registered' },
      beta: { level: 1, xp: 0, fightsLeft: 0, levelUpPending: true },
    },
  });
  try {
    const res = await runSync(mock.url, env);
    assert.equal(res.code, 0, `stdout=${res.stdout}\nstderr=${res.stderr}`);
    // El worker imprime SOLO una línea JSON por stdout.
    assert.equal(res.lines.length, 1, `stdout inesperado:\n${res.stdout}`);
    assert.equal(res.result.ok, true);
    assert.equal(res.result.accountId, 'default');
    assert.equal(res.result.session.state, 'active');
    assert.equal(res.result.brutes.length, 2, 'debe detectar los dos brutos de /hall');
    assert.doesNotMatch(res.stdout, /cookie|token|password|authorization/i);

    const alpha = res.result.brutes.find((b) => b.name === 'alpha');
    const beta = res.result.brutes.find((b) => b.name === 'beta');
    assert.equal(alpha.level, 3);
    assert.equal(alpha.fightsLeft, 2);
    assert.equal(alpha.levelUpPending, false);
    assert.equal(alpha.tournament, 'registered');
    assert.equal(beta.level, 1);
    assert.equal(beta.levelUpPending, true);
    assert.equal(beta.tournament, 'can_register');
    // Con LEVEL UP pendiente la celda no muestra el texto de combates: no se inventa el dato.
    assert.equal(beta.fightsLeft, null);

    // state.json actualizado con los datos reales de la celda.
    const state = JSON.parse(readFileSync(path.join(env.dir, 'state.json'), 'utf8'));
    assert.equal(state.brutes.alpha.lastKnown.level, 3);
    assert.equal(state.brutes.alpha.lastKnown.fightsLeft, 2);
    assert.equal(state.brutes.beta.lastKnown.level, 1);
    assert.equal(state.brutes.beta.lastKnown.fightsLeft, null);
    const dayAlpha = Object.values(state.brutes.alpha.days).at(-1);
    const dayBeta = Object.values(state.brutes.beta.days).at(-1);
    assert.equal(dayAlpha.tournamentRegistered, true);
    assert.equal(dayAlpha.levelUpPending, false);
    assert.equal(dayBeta.levelUpPending, true);
    assert.equal(dayBeta.tournamentRegistered, false);
    assert.equal(state.brutes.alpha.totals.tournamentRegistrations, 1);

    // accounts.json: sesión activa, fecha de sync y brutos vinculados a la cuenta.
    const accounts = readAccountsFile(env);
    assert.equal(accounts.accounts.default.session.state, 'active');
    assert.ok(accounts.accounts.default.lastSyncAt);
    assert.equal(accounts.brutes.alpha.accountId, 'default');
    assert.equal(accounts.brutes.beta.accountId, 'default');
    assert.equal(accounts.accounts.secundaria.session.state, 'pending_login');
  } finally {
    await mock.close();
  }
});

test('sync en una cuenta secundaria vincula los brutos a esa cuenta y usa su perfil aislado', async () => {
  const env = setup();
  const mock = await startMockSite({
    brutes: { gamma: { level: 2, xp: 3, fightsLeft: 1, levelUpPending: false, tournament: 'registered' } },
  });
  try {
    const res = new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [WORKER, 'sync', 'secundaria'], {
        cwd: ROOT,
        env: {
          ...workerEnv(mock.url, env),
          USER_DATA_DIR: path.resolve(env.dir, 'profiles', 'secundaria'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Timeout. stdout=${stdout.slice(-1000)} stderr=${stderr.slice(-1000)}`));
      }, 120000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
    const out = await res;
    assert.equal(out.code, 0, `stdout=${out.stdout}\nstderr=${out.stderr}`);
    const result = JSON.parse(out.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(result.ok, true);
    assert.equal(result.accountId, 'secundaria');
    const accounts = readAccountsFile(env);
    assert.equal(accounts.accounts.secundaria.session.state, 'active');
    assert.equal(accounts.accounts.default.session.state, 'unknown');
    assert.equal(accounts.brutes.gamma.accountId, 'secundaria');
    assert.equal(existsSync(path.resolve(env.dir, 'profiles', 'secundaria')), true, 'se crea el perfil aislado de la cuenta');
    assert.equal(existsSync(path.join(env.dir, 'profile')), false, 'la cuenta secundaria no toca el perfil de la principal');
  } finally {
    await mock.close();
  }
});

test('sync con sesión caducada: auth_required y sesión marcada como expired', async () => {
  const env = setup();
  const mock = await startMockSite({ auth: 'expired', brutes: {} });
  try {
    const res = await runSync(mock.url, env);
    assert.equal(res.code, 1, `stdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.equal(res.lines.length, 1);
    assert.equal(res.result.ok, false);
    assert.equal(res.result.error, 'auth_required');
    assert.match(res.result.message, /sesión/i);
    assert.doesNotMatch(res.stdout, /cookie|token|password|authorization/i);
    const accounts = readAccountsFile(env);
    assert.equal(accounts.accounts.default.session.state, 'expired');
    assert.ok(accounts.accounts.default.session.checkedAt);
    assert.equal(accounts.accounts.default.lastSyncAt, null);
    assert.equal(existsSync(path.join(env.dir, 'state.json')), false, 'sin sesión no se crea ni modifica state.json');
  } finally {
    await mock.close();
  }
});

test('sync con captcha/2FA: challenge_required y sesión marcada como challenge', async () => {
  const env = setup();
  const mock = await startMockSite({ auth: 'challenge', brutes: {} });
  try {
    const res = await runSync(mock.url, env);
    assert.equal(res.code, 1, `stdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.equal(res.lines.length, 1);
    assert.equal(res.result.ok, false);
    assert.equal(res.result.error, 'challenge_required');
    const accounts = readAccountsFile(env);
    assert.equal(accounts.accounts.default.session.state, 'challenge');
    assert.equal(accounts.accounts.default.lastSyncAt, null);
  } finally {
    await mock.close();
  }
});

test('sync bloqueado si el lockfile está activo (sin abrir navegador)', async () => {
  const env = setup();
  writeFileSync(path.join(env.dir, 'bot.lock'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  const res = await runSync('http://127.0.0.1:9', env);
  assert.equal(res.code, 1);
  assert.equal(res.lines.length, 1);
  assert.equal(res.result.ok, false);
  assert.equal(res.result.error, 'locked');
  const accounts = readAccountsFile(env);
  assert.equal(accounts.accounts.default.session.state, 'unknown', 'el lock no cambia el estado de sesión');
  assert.equal(existsSync(path.join(env.dir, 'state.json')), false);
});

test('sync con cuenta inexistente: unknown_account sin lanzar navegador', async () => {
  const env = setup();
  const res = await runSync('http://127.0.0.1:9', env, 'fantasma');
  assert.equal(res.code, 1);
  assert.equal(res.result.ok, false);
  assert.equal(res.result.error, 'unknown_account');
});

test('sync en cuenta sin brutos registra hall_empty (no hall_unrecognized)', async () => {
  const env = setup();
  const mock = await startMockSite({ brutes: {} });
  try {
    const res = await runSync(mock.url, env);
    assert.equal(res.code, 0, `stdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.equal(res.result.ok, true);
    assert.equal(res.result.brutes.length, 0);
    const logFile = path.join(env.dir, 'logs', 'mybrute-bot.log');
    const logs = existsSync(logFile)
      ? readFileSync(logFile, 'utf8')
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
    assert.ok(logs.some((entry) => entry.msg === 'hall_empty'), 'debe registrar hall_empty');
    assert.equal(logs.some((entry) => entry.msg === 'hall_unrecognized'), false, 'sin avisos raros no es UI desconocida');
    assert.equal(logs.some((entry) => entry.msg === 'hall_empty_or_unrecognized'), false, 'el evento ambiguo ya no se emite');
  } finally {
    await mock.close();
  }
});
