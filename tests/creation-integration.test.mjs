// Tests de integración de creación de brutos y compra de slots: lanzan el CLI
// compilado contra el sitio simulado local con Chromium headless.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'dist', 'index.js');
const QUIET_ALPHA = { level: 2, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'registered' };

function cliEnv(mockUrl, dir, extra = {}) {
  return {
    ...process.env,
    BASE_URL: mockUrl,
    USER_DATA_DIR: path.join(dir, 'profile'),
    STATE_FILE: path.join(dir, 'state.json'),
    LOCK_FILE: path.join(dir, 'bot.lock'),
    LOG_DIR: path.join(dir, 'logs'),
    HEADLESS: 'true',
    DRY_RUN: 'false',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    NAV_TIMEOUT_MS: '15000',
    ACTION_TIMEOUT_MS: '4000',
    CONTENT_TIMEOUT_MS: '4000',
    AUTH_TIMEOUT_MS: '5000',
    FIGHT_TIMEOUT_MS: '4000',
    LOGIN_TIMEOUT_MS: '15000',
    RETRY_BASE_DELAY_MS: '50',
    RETRY_MAX_DELAY_MS: '150',
    WEBHOOK_RETRY_BASE_DELAY_MS: '50',
    WEBHOOK_RETRY_MAX_DELAY_MS: '120',
    WEBHOOK_TIMEOUT_MS: '2000',
    WEBHOOK_URL: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    LEVEL_UP_STRATEGY: 'manual',
    LEVEL_UP_WEBHOOK_URL: '',
    LEVEL_UP_WEBHOOK_TOKEN: '',
    LOG_LEVEL: 'info',
    ...extra,
  };
}

function readLogEvents(dir) {
  const logsDir = path.join(dir, 'logs');
  if (!existsSync(logsDir)) return [];
  const events = [];
  for (const file of readdirSync(logsDir).filter((name) => name.endsWith('.log'))) {
    for (const line of readFileSync(path.join(logsDir, file), 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        // línea incompleta o no JSON
      }
    }
  }
  return events;
}

function logsByMsg(events, msg) {
  return events.filter((event) => event.msg === msg).map((event) => event.data ?? {});
}

function runBot(mock, { env = {}, dir } = {}) {
  const workDir = dir ?? mkdtempSync(path.join(os.tmpdir(), 'mb-create-it-'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY], {
      cwd: ROOT,
      env: cliEnv(mock.url, workDir, env),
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
      reject(new Error(`Timeout esperando al bot. stdout:\n${stdout.slice(-1500)}\nstderr:\n${stderr.slice(-1500)}`));
    }, 120000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout,
        stderr,
        dir: workDir,
        logs: readLogEvents(workDir),
        state: () => JSON.parse(readFileSync(path.join(workDir, 'state.json'), 'utf8')),
      });
    });
  });
}

function contextOf(result) {
  return `exit=${result.code}\nSTDOUT:\n${result.stdout.slice(-2500)}\nSTDERR:\n${result.stderr.slice(-1500)}`;
}

function creationPuts(mock) {
  return mock.recorded.requests.filter((r) => r.method === 'PUT' && r.path === '/api/brute');
}

test('creación: nombre ocupado se reintenta, crea el bruto, cobra el slot y audita', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...QUIET_ALPHA }, beta: { ...QUIET_ALPHA }, gamma: { ...QUIET_ALPHA } },
    gold: 1200,
    bruteLimit: 3,
    takenNames: ['Bruto-1'],
  });
  try {
    const res = await runBot(mock, {
      env: {
        CREATE_ENABLED: 'true',
        CREATE_TARGET_BRUTES: '4',
        CREATE_NAME_TEMPLATE: 'Bruto-{n}',
        CREATE_NAME_MAX_ATTEMPTS: '3',
        CREATE_MAX_PER_RUN: '1',
        SLOT_PURCHASE: 'auto',
        SLOT_AUTO_CONFIRM: 'true',
        SLOT_MIN_RESERVE: '100',
        MAX_ACTIONS_PER_RUN: '1',
      },
    });
    assert.equal(res.code, 0, contextOf(res));
    const puts = creationPuts(mock);
    assert.equal(puts.length, 1, 'solo se envía un PUT /api/brute');
    assert.equal(puts[0].body.name, 'Bruto-2', 'Bruto-1 está ocupado: se usa el siguiente candidato');
    assert.ok(mock.state.brutes['Bruto-2'], 'el bruto existe en el sitio');
    assert.equal(mock.state.user.gold, 700, '1200 - 500 del 4º bruto');
    assert.equal(mock.state.user.bruteLimit, 4);
    // Nombre ocupado detectado por el cliente al pulsar Validate (sin PUT para Bruto-1).
    const taken = logsByMsg(res.logs, 'creation_name_taken');
    assert.ok(taken.some((entry) => entry.name === 'Bruto-1' && entry.source === 'client'));
    assert.equal(
      creationPuts(mock).some((r) => r.body.name === 'Bruto-1'),
      false,
      'el nombre ocupado no llega a PUT /api/brute',
    );
    const completed = logsByMsg(res.logs, 'creation_completed').at(-1);
    assert.equal(completed.name, 'Bruto-2');
    assert.equal(completed.cost, 500);
    assert.equal(completed.confirmedBy, 'api');
    const state = res.state();
    assert.equal(state.creations.length, 1);
    assert.equal(state.creations[0].name, 'Bruto-2');
    assert.equal(state.creations[0].cost, 500);
    assert.equal(state.creations[0].confirmedBy, 'api');
    assert.equal(state.creations[0].status, 'completed');
    assert.equal(state.slotPurchases.length, 1);
    assert.equal(state.slotPurchases[0].cost, 500);
    assert.equal(state.runs[0].creationsCompleted, 1);
    assert.equal(state.runs[0].slotPurchasesCompleted, 1);
    const accounts = JSON.parse(readFileSync(path.join(res.dir, 'accounts.json'), 'utf8'));
    const creation = accounts.accounts.default.creation;
    assert.equal(creation.bruteCount, 4);
    assert.equal(creation.gold, 700);
    assert.equal(creation.nextSlotCost, 667, '5º bruto según la fórmula 500 + 1/3');
    assert.equal(creation.canBuySlot, false, '700 < 667 + 100 de reserva');
    // El bruto recién creado entra en los objetivos de la misma ejecución.
    assert.ok(state.brutes['Bruto-2'], 'el bruto creado pasa al ciclo diario');
  } finally {
    await mock.close();
  }
});

test('creación: fondos insuficientes pausa con paused_creation, no crea y avisa por webhook', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...QUIET_ALPHA } },
    gold: 300,
    bruteLimit: 1,
  });
  try {
    const res = await runBot(mock, {
      env: {
        CREATE_ENABLED: 'true',
        CREATE_TARGET_BRUTES: '2',
        SLOT_PURCHASE: 'auto',
        SLOT_AUTO_CONFIRM: 'true',
        SLOT_MIN_RESERVE: '50',
        WEBHOOK_URL: `${mock.url}/hooks`,
      },
    });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(creationPuts(mock).length, 0);
    assert.ok(!mock.state.brutes['Brute-1'], 'no se crea nada');
    const evaluated = logsByMsg(res.logs, 'slot_purchase_evaluated').at(-1);
    assert.equal(evaluated.reason, 'insufficient_funds');
    assert.equal(evaluated.action, 'pause');
    assert.equal(evaluated.gold, 300);
    assert.equal(evaluated.nextSlotCost, 500);
    const event = mock.recorded.webhooks.find((hook) => hook.event === 'paused_creation');
    assert.ok(event, 'debe notificar paused_creation');
    assert.equal(event.context.reason, 'insufficient_funds');
    const state = res.state();
    assert.equal(state.runs[0].status, 'paused_creation');
    assert.ok(state.runs[0].errors.some((entry) => entry.startsWith('CREATION_PAUSED: insufficient_funds')));
    assert.ok(state.runs[0].creationReasons.includes('insufficient_funds'));
    assert.equal(state.creations.length, 0);
  } finally {
    await mock.close();
  }
});

test('creación: sin slots con compra desactivada pausa con no_slots y no crea', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...QUIET_ALPHA } },
    gold: 5000,
    bruteLimit: 1,
  });
  try {
    const res = await runBot(mock, {
      env: {
        CREATE_ENABLED: 'true',
        CREATE_TARGET_BRUTES: '2',
        SLOT_PURCHASE: 'off',
        WEBHOOK_URL: `${mock.url}/hooks`,
      },
    });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(creationPuts(mock).length, 0);
    const event = mock.recorded.webhooks.find((hook) => hook.event === 'paused_creation');
    assert.ok(event, 'debe notificar paused_creation');
    assert.equal(event.context.reason, 'no_slots');
    const state = res.state();
    assert.equal(state.runs[0].status, 'paused_creation');
    assert.ok(state.runs[0].creationReasons.includes('no_slots'));
  } finally {
    await mock.close();
  }
});

test('creación: sin nombres libres pausa con name_taken sin pulsar Validate', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...QUIET_ALPHA } },
    gold: 0,
    bruteLimit: 3,
    takenNames: ['Brute-1', 'Brute-2'],
  });
  try {
    const res = await runBot(mock, {
      env: {
        CREATE_ENABLED: 'true',
        CREATE_TARGET_BRUTES: '2',
        SLOT_PURCHASE: 'off',
        CREATE_NAME_MAX_ATTEMPTS: '2',
        WEBHOOK_URL: `${mock.url}/hooks`,
      },
    });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(creationPuts(mock).length, 0);
    const event = mock.recorded.webhooks.find((hook) => hook.event === 'paused_creation');
    assert.ok(event, 'debe notificar paused_creation');
    assert.equal(event.context.reason, 'name_taken');
    assert.equal(res.state().runs[0].status, 'paused_creation');
  } finally {
    await mock.close();
  }
});

test('creación: sesión caducada al crear pausa el run con paused_auth', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...QUIET_ALPHA } },
    gold: 0,
    bruteLimit: 3,
    creationUnauthorized: true,
  });
  try {
    const res = await runBot(mock, {
      env: {
        CREATE_ENABLED: 'true',
        CREATE_TARGET_BRUTES: '2',
        SLOT_PURCHASE: 'off',
      },
    });
    assert.equal(res.code, 3, contextOf(res));
    const paused = logsByMsg(res.logs, 'run_paused').at(-1);
    assert.equal(paused.code, 'AUTH_REQUIRED');
    assert.equal(res.state().runs[0].status, 'paused_auth');
    assert.equal(res.state().creations.length, 0);
  } finally {
    await mock.close();
  }
});

test('creación: modo recomendación registra el plan sin pulsar Validate ni gastar oro', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...QUIET_ALPHA } },
    gold: 1200,
    bruteLimit: 1,
  });
  try {
    const res = await runBot(mock, {
      env: {
        CREATE_ENABLED: 'true',
        CREATE_TARGET_BRUTES: '2',
        SLOT_PURCHASE: 'recommend',
        SLOT_MIN_RESERVE: '100',
      },
    });
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(creationPuts(mock).length, 0);
    assert.equal(mock.state.user.gold, 1200, 'no se gasta oro en modo recomendación');
    const planned = logsByMsg(res.logs, 'creation_planned').at(-1);
    assert.equal(planned.name, 'Brute-1');
    assert.equal(planned.cost, 500);
    assert.equal(planned.reason, 'recommend_only');
    assert.equal(planned.gold, 1200);
    const purchase = logsByMsg(res.logs, 'slot_purchase_planned').at(-1);
    assert.equal(purchase.cost, 500);
    assert.equal(purchase.goldBefore, 1200);
    assert.equal(purchase.goldAfter, 700);
    const state = res.state();
    const creation = state.creations.find((entry) => entry.name === 'Brute-1');
    assert.ok(creation, 'la creación planificada queda en state.json');
    assert.equal(creation.status, 'planned');
    assert.equal(creation.recommendationOnly, true);
    assert.equal(creation.cost, 500);
    assert.equal(creation.confirmedBy, null);
    assert.equal(state.slotPurchases[0].status, 'planned');
    assert.equal(state.slotPurchases[0].cost, 500);
    assert.equal(state.runs[0].creationsPlanned, 1);
    assert.equal(state.runs[0].slotPurchasesPlanned, 1);
    assert.equal(state.runs[0].creationsCompleted, 0);
  } finally {
    await mock.close();
  }
});
