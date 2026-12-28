// Tests de integración del worker de creación del panel:
// dist/web/creation-worker.js contra el sitio simulado con Chromium headless.
// Regresión: tras crear un bruto, su celda se lee al momento y queda en
// state.json/accounts.json (el panel lo muestra sin esperar al TTL de sync).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAccount, loadAccounts, writeAccounts } from '../dist/accounts.js';
import { startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = path.join(ROOT, 'dist', 'web', 'creation-worker.js');

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-creation-'));
  const file = path.join(dir, 'accounts.json');
  const ctx = { cwd: dir, defaultProfileDir: path.join(dir, 'profile') };
  const data = loadAccounts(file, ctx);
  createAccount(data, { label: 'Principal', id: 'principal' }, ctx);
  data.accounts.principal.profileDir = path.resolve(dir, 'profiles', 'principal');
  writeAccounts(file, data);
  return { dir, accountsFile: file, ctx };
}

function workerEnv(mockUrl, env) {
  return {
    ...process.env,
    BASE_URL: mockUrl,
    USER_DATA_DIR: path.join(env.dir, 'profiles', 'principal'),
    STATE_FILE: path.join(env.dir, 'state.json'),
    ACCOUNTS_FILE: env.accountsFile,
    LOCK_FILE: path.join(env.dir, 'bot.lock'),
    LOG_DIR: path.join(env.dir, 'logs'),
    HEADLESS: 'true',
    DRY_RUN: 'false',
    SLOT_MIN_RESERVE: '0',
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

function runWorker(mockUrl, env, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, ...args], {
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

function readLogs(env) {
  const file = path.join(env.dir, 'logs', 'mybrute-bot.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('creación: el bruto recién creado se refresca al momento en state.json y accounts.json', async () => {
  const env = setup();
  const mock = await startMockSite({ brutes: {}, gold: 0, bruteLimit: 3 });
  try {
    const res = await runWorker(mock.url, env, ['create', 'principal', 'Nuevo-1', 'random', '0']);
    assert.equal(res.code, 0, `stdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.equal(res.lines.length, 1, `stdout inesperado:\n${res.stdout}`);
    assert.equal(res.result.ok, true);
    assert.equal(res.result.created.name, 'Nuevo-1');
    assert.equal(res.result.created.cost, 0);
    assert.doesNotMatch(res.stdout, /cookie|token|password|authorization/i);

    // El payload incluye la lectura inmediata de la celda del bruto creado.
    assert.ok(res.result.brute, 'debe devolver el bruto refrescado');
    assert.equal(res.result.brute.name, 'Nuevo-1');
    assert.equal(res.result.brute.level, 1);
    assert.equal(res.result.brute.fightsLeft, 3);
    assert.equal(typeof res.result.brute.portrait.ok, 'boolean');

    // state.json ya contiene el bruto (lo que pinta el panel de Brutos).
    const state = JSON.parse(readFileSync(path.join(env.dir, 'state.json'), 'utf8'));
    assert.ok(state.brutes['Nuevo-1'], 'el bruto creado entra en state.brutes al momento');
    assert.equal(state.brutes['Nuevo-1'].lastKnown.level, 1);
    assert.equal(state.brutes['Nuevo-1'].lastKnown.fightsLeft, 3);
    assert.equal(state.brutes['Nuevo-1'].lastRunId.startsWith('creation-'), true);
    const day = Object.values(state.brutes['Nuevo-1'].days).at(-1);
    assert.equal(day.levelUpPending, false);

    // accounts.json: vínculo del bruto a la cuenta y estado de creación actualizado.
    const accounts = readAccountsFile(env);
    assert.equal(accounts.brutes['Nuevo-1'].accountId, 'principal');
    assert.equal(accounts.accounts.principal.creation.bruteCount, 1);
    assert.equal(accounts.accounts.principal.creation.gold, 0);
    assert.ok(accounts.accounts.principal.lastSyncAt, 'la sincronización parcial queda registrada');

    const logs = readLogs(env);
    assert.ok(logs.some((entry) => entry.msg === 'creation_brute_refreshed' && entry.data?.brute === 'Nuevo-1'));
    assert.equal(logs.some((entry) => entry.msg === 'creation_refresh_failed'), false);
  } finally {
    await mock.close();
  }
});

test('creación: slot pagado con oro refresca el bruto y respeta el coste confirmado', async () => {
  const env = setup();
  const quiet = { level: 1, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'none' };
  const mock = await startMockSite({
    brutes: { alpha: { ...quiet }, beta: { ...quiet }, gamma: { ...quiet } },
    gold: 1200,
    bruteLimit: 3,
  });
  try {
    const res = await runWorker(mock.url, env, ['create', 'principal', 'Nuevo-2', 'random', '1']);
    assert.equal(res.code, 0, `stdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.equal(res.result.ok, true);
    assert.equal(res.result.created.name, 'Nuevo-2');
    assert.equal(res.result.created.cost, 500);
    assert.equal(res.result.created.goldAfter, 700);
    assert.equal(res.result.brute.name, 'Nuevo-2');
    assert.equal(res.result.brute.level, 1);

    const state = JSON.parse(readFileSync(path.join(env.dir, 'state.json'), 'utf8'));
    assert.ok(state.brutes['Nuevo-2'], 'el bruto pagado también aparece en state.brutes');
    const accounts = readAccountsFile(env);
    assert.equal(accounts.brutes['Nuevo-2'].accountId, 'principal');
    assert.equal(accounts.accounts.principal.creation.bruteCount, 4);
    assert.equal(accounts.accounts.principal.creation.gold, 700);
  } finally {
    await mock.close();
  }
});
