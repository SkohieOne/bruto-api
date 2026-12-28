// Tests de integración de extremo a extremo: lanzan el CLI compilado contra un
// sitio local (tests/helpers/mock-site.mjs) con Chromium headless y comprueban
// código de salida, resumen, logs, state.json y webhooks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadFixtureJson, startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'dist', 'index.js');
const CHOICES = loadFixtureJson('level-up-choices.json').choices;
const CHOICE_STATS = CHOICES[0];
const CHOICE_WEAPON = CHOICES[1];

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

function readState(dir) {
  return JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'));
}

function runBot(mock, { env = {}, dir, args = [] } = {}) {
  const workDir = dir ?? mkdtempSync(path.join(os.tmpdir(), 'mb-it-'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY, ...args], {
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
      const logs = readLogEvents(workDir);
      resolve({
        code,
        signal,
        stdout,
        stderr,
        dir: workDir,
        logs,
        state: () => readState(workDir),
        hasState: () => existsSync(path.join(workDir, 'state.json')),
      });
    });
  });
}

function patches(mock, requestPath) {
  return mock.recorded.requests.filter((request) => request.method === 'PATCH' && request.path === requestPath);
}

function contextOf(result) {
  return `exit=${result.code}\nSTDOUT:\n${result.stdout.slice(-2500)}\nSTDERR:\n${result.stderr.slice(-1500)}`;
}

const PENDING_ALPHA = { level: 1, xp: 5, fightsLeft: 0, levelUpPending: true, tournament: 'registered' };

test('level-up automático (first) + combate con captura de PATCH /api/fight', async () => {
  const mock = await startMockSite({ brutes: { alpha: { ...PENDING_ALPHA } } });
  try {
    const res = await runBot(mock, { env: { LEVEL_UP_STRATEGY: 'first', WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(res.code, 0, contextOf(res));
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.levelUpsCompleted, 1);
    assert.equal(summary.levelUpsPaused, 0);
    assert.equal(summary.fightsCompleted, 1);
    assert.equal(summary.wins, 1);
    assert.equal(summary.xpGained, 4);

    const levelUpPATCH = patches(mock, '/api/brute/alpha/level-up');
    assert.equal(levelUpPATCH.length, 1);
    assert.deepEqual(levelUpPATCH[0].body, { choiceId: CHOICE_STATS.id });
    const fightPATCH = patches(mock, '/api/fight');
    assert.equal(fightPATCH.length, 1);
    assert.deepEqual(fightPATCH[0].body, { brute1: 'alpha', brute2: 'opponent1' });

    const levelUpLog = logsByMsg(res.logs, 'level_up_completed').at(-1);
    assert.equal(levelUpLog.choiceLabel, '+2 in Agility');
    assert.equal(levelUpLog.previousLevel, 1);
    assert.equal(levelUpLog.newLevel, 2);
    assert.equal(levelUpLog.unlockedFights, 1);
    assert.equal(levelUpLog.fightsUnlocked, true);
    assert.equal(levelUpLog.stillPending, false);
    assert.equal(levelUpLog.confirmedBy, 'api');

    const fightLog = logsByMsg(res.logs, 'fight_completed').at(-1);
    assert.equal(fightLog.outcome, 'win');
    assert.equal(fightLog.confirmedBy, 'api');
    assert.equal(fightLog.xpWon, 4);
    assert.equal(fightLog.fightsLeft, 0);

    const state = res.state();
    const brute = state.brutes.alpha;
    const date = state.runs[0].gameDate;
    assert.equal(brute.lastKnown.level, 2);
    assert.equal(brute.totals.levelUpsCompleted, 1);
    assert.equal(brute.totals.fightsCompleted, 1);
    assert.equal(brute.totals.wins, 1);
    assert.equal(brute.levelUps.length, 1);
    assert.equal(brute.levelUps[0].choiceLabel, '+2 in Agility');
    assert.equal(brute.levelUps[0].choiceType, 'stats');
    assert.equal(brute.levelUps[0].source, 'bot');
    assert.equal(brute.levelUps[0].unlockedFights, 1);
    assert.equal(brute.days[date].levelUpPending, false);
    assert.equal(brute.days[date].fightsCompleted, 1);
    assert.equal(brute.days[date].wins, 1);
    assert.equal(brute.days[date].xpGained, 4);

    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'run_completed');
    assert.equal(mock.recorded.webhooks[0].level, 'info');
    assert.ok(res.stdout.includes('level-up completado: +2 in Agility'));
  } finally {
    await mock.close();
  }
});

test('level-up con LEVEL_UP_STRATEGY=webhook usa choiceId y token Bearer', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    decisionResponder: () => ({ status: 200, body: { choiceId: CHOICE_WEAPON.id } }),
  });
  try {
    const res = await runBot(mock, {
      env: {
        LEVEL_UP_STRATEGY: 'webhook',
        LEVEL_UP_WEBHOOK_URL: `${mock.url}/decision`,
        LEVEL_UP_WEBHOOK_TOKEN: 'token-de-prueba',
      },
    });
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(mock.recorded.decisions.length, 1);
    const decision = mock.recorded.decisions[0];
    assert.equal(decision.headers.authorization, 'Bearer token-de-prueba');
    assert.equal(decision.body.event, 'level_up_choice_request');
    assert.equal(decision.body.brute, 'alpha');
    assert.equal(decision.body.currentLevel, 1);
    assert.equal(decision.body.nextLevel, 2);
    assert.equal(decision.body.choices.length, 2);
    assert.equal(decision.body.choices[0].choiceId, CHOICE_STATS.id);
    assert.equal(decision.body.choices[0].label, '+2 in Agility');
    assert.equal(decision.body.choices[0].type, 'stats');

    const levelUpPATCH = patches(mock, '/api/brute/alpha/level-up');
    assert.equal(levelUpPATCH.length, 1);
    assert.deepEqual(levelUpPATCH[0].body, { choiceId: CHOICE_WEAPON.id });
    const levelUpLog = logsByMsg(res.logs, 'level_up_completed').at(-1);
    assert.equal(levelUpLog.choiceLabel, 'New weapon : Knife');
    assert.equal(levelUpLog.strategy, 'webhook');

    const state = res.state();
    assert.equal(state.brutes.alpha.levelUps[0].source, 'webhook');
    assert.equal(state.brutes.alpha.levelUps[0].choiceLabel, 'New weapon : Knife');
    assert.equal(state.runs[0].fightsCompleted, 1);
  } finally {
    await mock.close();
  }
});

test('level-up con estrategia heuristic elige stats frente a arma nueva', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    levelUpChoices: [CHOICE_WEAPON, CHOICE_STATS],
    unlockFights: 0,
  });
  try {
    const res = await runBot(mock, { env: { LEVEL_UP_STRATEGY: 'heuristic' } });
    assert.equal(res.code, 0, contextOf(res));
    const levelUpPATCH = patches(mock, '/api/brute/alpha/level-up');
    assert.equal(levelUpPATCH.length, 1);
    assert.deepEqual(levelUpPATCH[0].body, { choiceId: CHOICE_STATS.id });
    const state = res.state();
    assert.equal(state.brutes.alpha.levelUps[0].choiceLabel, '+2 in Agility');
    assert.equal(state.brutes.alpha.levelUps[0].unlockedFights, 0);
    assert.equal(state.runs[0].fightsCompleted, 0);
    assert.ok(state.runs[0].details[0].skippedReasons.includes('no_fights_left'));
    const levelUpLog = logsByMsg(res.logs, 'level_up_completed').at(-1);
    assert.equal(levelUpLog.fightsUnlocked, false);
  } finally {
    await mock.close();
  }
});

test('manual (por defecto): paused_level_up (salida 3) sin romper el otro bruto', async () => {
  const mock = await startMockSite({
    brutes: {
      alpha: { ...PENDING_ALPHA },
      beta: { level: 1, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'registered' },
    },
  });
  try {
    const res = await runBot(mock, { env: { WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0);
    const fightPATCH = patches(mock, '/api/fight');
    assert.equal(fightPATCH.length, 1);
    assert.equal(fightPATCH[0].body.brute1, 'beta');

    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'paused_level_up');
    assert.equal(summary.levelUpsPaused, 1);
    assert.equal(summary.levelUpsCompleted, 0);
    assert.equal(summary.brutesProcessed, 2);
    assert.equal(summary.fightsCompleted, 1);
    assert.equal(summary.fightsSkipped, 1);
    assert.ok(summary.errors.some((entry) => entry === 'LEVEL_UP_REQUIRED: alpha: manual_strategy'));
    assert.ok(summary.notificationEvents.includes('paused_level_up'));

    const paused = logsByMsg(res.logs, 'level_up_paused').at(-1);
    assert.equal(paused.brute, 'alpha');
    assert.equal(paused.reason, 'manual_strategy');
    assert.equal(logsByMsg(res.logs, 'fight_completed').length, 1);

    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'paused_level_up');
    assert.equal(mock.recorded.webhooks[0].level, 'critical');

    const state = res.state();
    const date = state.runs[0].gameDate;
    assert.equal(state.runs[0].status, 'paused_level_up');
    assert.equal(state.brutes.alpha.days[date].levelUpPending, true);
    assert.equal(state.brutes.alpha.lastKnown.level, 1);
    assert.equal(state.brutes.alpha.totals.levelUpsCompleted, 0);
    assert.equal(state.brutes.beta.lastKnown.fightsLeft, 0);
    assert.equal(state.brutes.beta.totals.fightsCompleted, 1);
    assert.ok(res.stdout.includes('Estado: paused_level_up'));
  } finally {
    await mock.close();
  }
});

test('DRY_RUN detecta levelUpPending, planifica la mejora y no envía nada', async () => {
  const mock = await startMockSite({ brutes: { alpha: { ...PENDING_ALPHA } } });
  try {
    const res = await runBot(mock, {
      env: { DRY_RUN: 'true', LEVEL_UP_STRATEGY: 'first', WEBHOOK_URL: `${mock.url}/hooks` },
    });
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(res.hasState(), false);
    assert.equal(mock.recorded.requests.filter((request) => request.method !== 'GET').length, 0);
    assert.equal(mock.recorded.webhooks.length, 0);
    const planned = logsByMsg(res.logs, 'dry_run_would_level_up').at(-1);
    assert.equal(planned.brute, 'alpha');
    assert.equal(planned.choiceLabel, '+2 in Agility');
    assert.equal(planned.previousLevel, 1);
    assert.equal(planned.nextLevel, 2);
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.levelUpsPlanned, 1);
    assert.equal(summary.levelUpsCompleted, 0);
    assert.equal(logsByMsg(res.logs, 'notification_sent').length, 0);
    assert.equal(logsByMsg(res.logs, 'notification_failed').length, 0);
  } finally {
    await mock.close();
  }
});

test('level-up detectado tras un combate: elige mejora y gasta el combate desbloqueado', async () => {
  const mock = await startMockSite({
    brutes: {
      gamma: { level: 1, xp: 0, fightsLeft: 2, levelUpPending: false, tournament: 'registered', promoteAfterFights: 1 },
    },
    fightResult: { xpWon: 2, victories: 1, losses: 0 },
  });
  try {
    const res = await runBot(mock, { env: { LEVEL_UP_STRATEGY: 'heuristic' } });
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(mock.recorded.fightCount, 3);
    assert.equal(patches(mock, '/api/brute/gamma/level-up').length, 1);
    assert.equal(logsByMsg(res.logs, 'level_up_pending_after_fight').length >= 1, true);

    const levelUpLog = logsByMsg(res.logs, 'level_up_completed').at(-1);
    assert.equal(levelUpLog.previousLevel, 1);
    assert.equal(levelUpLog.newLevel, 2);
    assert.equal(levelUpLog.unlockedFights, 2);
    assert.equal(levelUpLog.fightsUnlocked, true);
    assert.equal(levelUpLog.confirmedBy, 'api');

    const fightLogs = logsByMsg(res.logs, 'fight_completed');
    assert.equal(fightLogs.length, 3);
    assert.ok(fightLogs.every((entry) => entry.confirmedBy === 'api' && entry.outcome === 'win'));

    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.fightsCompleted, 3);
    assert.equal(summary.wins, 3);
    assert.equal(summary.xpGained, 6);
    assert.equal(summary.levelUpsCompleted, 1);

    const state = res.state();
    const date = state.runs[0].gameDate;
    assert.equal(state.brutes.gamma.lastKnown.level, 2);
    assert.equal(state.brutes.gamma.levelUps[0].unlockedFights, 2);
    assert.equal(state.brutes.gamma.days[date].fightsCompleted, 3);
    assert.equal(state.brutes.gamma.days[date].wins, 3);
    assert.equal(state.brutes.gamma.days[date].xpGained, 6);
    assert.equal(state.brutes.gamma.days[date].levelUpPending, false);
  } finally {
    await mock.close();
  }
});

test('fights_left_unknown: respuesta incompleta y celda sin texto de combates', async () => {
  const mock = await startMockSite({
    brutes: {
      beta: { level: 2, xp: 10, fightsLeft: 1, levelUpPending: false, tournament: 'registered', hideFightsText: true },
    },
    fightResponseShape: 'unknown',
  });
  try {
    const res = await runBot(mock, {});
    assert.equal(res.code, 0, contextOf(res));
    assert.ok(logsByMsg(res.logs, 'fights_left_unknown').some((entry) => entry.brute === 'beta'));
    const fightLog = logsByMsg(res.logs, 'fight_completed').at(-1);
    assert.equal(fightLog.confirmedBy, 'url');
    assert.equal(fightLog.outcome, 'unknown');
    assert.equal(fightLog.fightsLeft, null);
    assert.equal(logsByMsg(res.logs, 'fight_response_unexpected_shape').length >= 1, true);

    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.fightsCompleted, 1);
    assert.equal(summary.fightsSkipped, 1);
    assert.equal(summary.wins, 0);
    assert.equal(summary.losses, 0);
    assert.equal(summary.xpGained, 0);

    const state = res.state();
    const detail = state.runs[0].details[0];
    assert.ok(detail.skippedReasons.includes('fights_left_unknown'));
    assert.equal(state.brutes.beta.days[state.runs[0].gameDate].fightsCompleted, 1);
    assert.equal(state.brutes.beta.days[state.runs[0].gameDate].wins, 0);
  } finally {
    await mock.close();
  }
});

test('sesión caducada: paused_auth (salida 3) y webhook paused_auth', async () => {
  const mock = await startMockSite({ auth: 'expired', brutes: {} });
  try {
    const res = await runBot(mock, { env: { WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(res.code, 3, contextOf(res));
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'paused_auth');
    assert.ok(summary.errors.some((entry) => entry.startsWith('AUTH_REQUIRED:')));
    const paused = logsByMsg(res.logs, 'run_paused').at(-1);
    assert.equal(paused.code, 'AUTH_REQUIRED');
    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'paused_auth');
    assert.equal(mock.recorded.webhooks[0].level, 'critical');
    assert.equal(res.state().runs[0].status, 'paused_auth');
  } finally {
    await mock.close();
  }
});

test('captcha/2FA: paused_challenge (salida 3) y webhook paused_challenge', async () => {
  const mock = await startMockSite({ auth: 'challenge', brutes: {} });
  try {
    const res = await runBot(mock, { env: { WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(res.code, 3, contextOf(res));
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'paused_challenge');
    const paused = logsByMsg(res.logs, 'run_paused').at(-1);
    assert.equal(paused.code, 'CHALLENGE_REQUIRED');
    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'paused_challenge');
    assert.equal(mock.recorded.webhooks[0].level, 'critical');
    assert.equal(res.state().runs[0].status, 'paused_challenge');
  } finally {
    await mock.close();
  }
});

test('torneo: registro, segunda pasada con tournament_already_registered_state sin error, y UI ya inscrita', async () => {
  const mock = await startMockSite({
    brutes: { beta: { level: 1, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'can_register' } },
  });
  try {
    const first = await runBot(mock, { env: { WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(first.code, 0, contextOf(first));
    assert.equal(patches(mock, '/api/tournament/beta/register').length, 1);
    let summary = logsByMsg(first.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.tournamentsAttempted, 1);
    assert.equal(summary.tournamentsRegistered, 1);
    assert.deepEqual(summary.errors, []);
    const date = first.state().runs[0].gameDate;
    assert.equal(first.state().brutes.beta.days[date].tournamentRegistered, true);
    assert.equal(first.state().brutes.beta.totals.tournamentRegistrations, 1);
    assert.ok(logsByMsg(first.logs, 'tournament_registered').some((entry) => entry.brute === 'beta'));

    // Segunda pasada el mismo día con el mismo estado: dedupe por estado, sin error.
    const second = await runBot(mock, { env: { WEBHOOK_URL: `${mock.url}/hooks` }, dir: first.dir });
    assert.equal(second.code, 0, contextOf(second));
    assert.equal(patches(mock, '/api/tournament/beta/register').length, 1);
    summary = logsByMsg(second.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.tournamentsAttempted, 0);
    assert.equal(summary.tournamentsSkipped, 1);
    assert.equal(summary.tournamentsFailed, 0);
    assert.deepEqual(summary.errors, []);
    assert.equal(summary.brutesFailed, 0);
    assert.ok(summary.details[0].skippedReasons.includes('tournament_already_registered_state'));
    assert.equal(logsByMsg(second.logs, 'tournament_failed').length, 0);
    const secondState = second.state();
    assert.equal(secondState.runs.length, 2);
    assert.equal(secondState.runs[1].status, 'completed');
    assert.equal(mock.recorded.webhooks.length, 2);
    assert.ok(mock.recorded.webhooks.every((hook) => hook.event === 'run_completed' && hook.level === 'info'));

    // Tercera pasada con estado nuevo: la celda ya muestra "Brute successfully registered."
    const third = await runBot(mock, { env: { WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(third.code, 0, contextOf(third));
    assert.equal(patches(mock, '/api/tournament/beta/register').length, 1);
    summary = logsByMsg(third.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.tournamentsSkipped, 1);
    assert.deepEqual(summary.errors, []);
    assert.ok(summary.details[0].skippedReasons.includes('tournament_already_registered_ui'));
    assert.equal(third.state().brutes.beta.days[date].tournamentRegistered, true);
  } finally {
    await mock.close();
  }
});

test('level-up rechazado en PATCH: failed + paused_level_up sin romper el otro bruto', async () => {
  const mock = await startMockSite({
    brutes: {
      alpha: { ...PENDING_ALPHA },
      beta: { level: 1, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'registered' },
    },
    levelUpFailStatus: 400,
  });
  try {
    const res = await runBot(mock, { env: { LEVEL_UP_STRATEGY: 'first', WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 1);
    assert.equal(patches(mock, '/api/fight').length, 1);
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'paused_level_up');
    assert.equal(summary.levelUpsFailed, 1);
    assert.equal(summary.fightsCompleted, 1);
    assert.ok(summary.errors.some((entry) => entry.startsWith('LEVEL_UP_REQUIRED: alpha: confirm_error: HTTP 400')));
    const alphaDetail = summary.details.find((detail) => detail.brute === 'alpha');
    assert.equal(alphaDetail.levelUps[0].status, 'failed');
    assert.equal(alphaDetail.levelUps[0].reason.startsWith('confirm_error: HTTP 400'), true);
    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'paused_level_up');
    const state = res.state();
    assert.equal(state.brutes.alpha.lastKnown.level, 1);
    assert.equal(state.brutes.alpha.levelUps.length, 0);
    assert.equal(state.brutes.beta.totals.fightsCompleted, 1);
  } finally {
    await mock.close();
  }
});

test('sin opciones válidas (todas maxeadas): paused_level_up y sin PATCH de level-up', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    levelUpChoices: CHOICES.map((choice) => ({ ...choice, valid: false })),
    unlockFights: 0,
  });
  try {
    const res = await runBot(mock, {
      env: { LEVEL_UP_STRATEGY: 'first', WEBHOOK_URL: `${mock.url}/hooks`, CONTENT_TIMEOUT_MS: '1500' },
    });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0);
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'paused_level_up');
    assert.equal(summary.levelUpsPaused, 1);
    assert.equal(summary.levelUpsCompleted, 0);
    const paused = logsByMsg(res.logs, 'level_up_failed').at(-1);
    assert.equal(paused.stage, 'open');
    assert.equal(paused.reason.startsWith('open_selector_not_found'), true);
    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'paused_level_up');
  } finally {
    await mock.close();
  }
});

test('webhook de level-up con respuesta inválida: paused_level_up (webhook_invalid_response)', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    unlockFights: 0,
    decisionResponder: () => ({ status: 200, body: { nope: true } }),
  });
  try {
    const res = await runBot(mock, {
      env: { LEVEL_UP_STRATEGY: 'webhook', LEVEL_UP_WEBHOOK_URL: `${mock.url}/decision` },
    });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(mock.recorded.decisions.length, 1);
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0);
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'paused_level_up');
    assert.ok(summary.errors.includes('LEVEL_UP_REQUIRED: alpha: webhook_invalid_response'));
    const paused = logsByMsg(res.logs, 'level_up_paused').at(-1);
    assert.equal(paused.reason, 'webhook_invalid_response');
  } finally {
    await mock.close();
  }
});

test('error de almacenamiento: estado failed (salida 1) y webhook error', async () => {
  const mock = await startMockSite({ brutes: {} });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-it-'));
  const stateDir = path.join(dir, 'state-as-directory');
  mkdirSync(stateDir, { recursive: true });
  try {
    const res = await runBot(mock, { dir, env: { STATE_FILE: stateDir, WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(res.code, 1, contextOf(res));
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'failed');
    assert.ok(summary.errors.some((entry) => entry.startsWith('STORAGE:')));
    const paused = logsByMsg(res.logs, 'run_paused').at(-1);
    assert.equal(paused.code, 'STORAGE');
    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'error');
    assert.equal(mock.recorded.webhooks[0].level, 'critical');
  } finally {
    await mock.close();
  }
});

test('webhook run_completed reintenta tras un 500 y entrega una sola vez', async () => {
  const mock = await startMockSite({
    brutes: { beta: { level: 1, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'registered' } },
    hookFailures: 1,
    hookStatus: 200,
  });
  try {
    const res = await runBot(mock, { env: { WEBHOOK_URL: `${mock.url}/hooks` } });
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(mock.recorded.hookAttempts, 2);
    assert.equal(mock.recorded.webhooks.length, 1);
    assert.equal(mock.recorded.webhooks[0].event, 'run_completed');
    assert.ok(logsByMsg(res.logs, 'webhook_attempt_failed').length >= 1);
    assert.ok(logsByMsg(res.logs, 'webhook_retry_scheduled').length >= 1);
    const sent = logsByMsg(res.logs, 'notification_sent').at(-1);
    assert.equal(sent.attempts, 2);
    assert.equal(sent.event, 'run_completed');
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// Motor smart (subida de nivel)
// ---------------------------------------------------------------------------

test('level-up smart elige la opción recomendada cuando hay confianza y audita la decisión', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    levelUpChoices: [CHOICE_STATS, CHOICE_WEAPON],
    unlockFights: 0,
  });
  try {
    const res = await runBot(mock, { env: { LEVEL_UP_STRATEGY: 'smart', LEVEL_UP_MIN_CONFIDENCE: '2' } });
    assert.equal(res.code, 0, contextOf(res));
    const levelUpPATCH = patches(mock, '/api/brute/alpha/level-up');
    assert.equal(levelUpPATCH.length, 1);
    // Con el build del fixture (sai + agility 5) el cuchillo supera a +2 Agilidad.
    assert.deepEqual(levelUpPATCH[0].body, { choiceId: CHOICE_WEAPON.id });

    const smartLog = logsByMsg(res.logs, 'level_up_smart_selected').at(-1);
    assert.equal(smartLog.engineVersion, 'smart-1.0.0');
    assert.equal(smartLog.profile, 'balanced');
    assert.ok(smartLog.confidence >= 2);
    assert.equal(smartLog.alternatives.length, 2);
    assert.deepEqual(Object.keys(smartLog.alternatives[0].breakdown).sort(), ['diminishing', 'effect', 'phase', 'risk', 'synergy']);

    const levelUpLog = logsByMsg(res.logs, 'level_up_completed').at(-1);
    assert.equal(levelUpLog.strategy, 'smart');
    assert.equal(levelUpLog.choiceLabel, 'New weapon : Knife');
    assert.equal(levelUpLog.engineVersion, 'smart-1.0.0');

    const state = res.state();
    const record = state.brutes.alpha.levelUps[0];
    assert.equal(record.strategy, 'smart');
    assert.equal(record.source, 'bot');
    assert.equal(record.choiceLabel, 'New weapon : Knife');
    assert.equal(record.engineVersion, 'smart-1.0.0');
    assert.equal(record.profile, 'balanced');
    assert.equal(record.confidence, smartLog.confidence);
    assert.equal(record.alternatives.length, 2);
    assert.equal(record.alternatives[0].choiceId, CHOICE_WEAPON.id);
    assert.equal(state.runs[0].details[0].levelUps[0].engineVersion, 'smart-1.0.0');
  } finally {
    await mock.close();
  }
});

test('level-up smart en modo recomendación guarda la sugerencia sin pulsar Validate', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    levelUpChoices: [CHOICE_STATS, CHOICE_WEAPON],
    unlockFights: 0,
  });
  try {
    const res = await runBot(mock, {
      env: { LEVEL_UP_STRATEGY: 'smart', LEVEL_UP_RECOMMEND_ONLY: 'true', LEVEL_UP_MIN_CONFIDENCE: '2' },
    });
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0);
    assert.equal(mock.state.brutes.alpha.levelUpPending, true);
    const rec = logsByMsg(res.logs, 'level_up_recommendation').at(-1);
    assert.equal(rec.recommendationOnly, true);
    assert.equal(rec.recommended.label, 'New weapon : Knife');
    assert.equal(rec.engineVersion, 'smart-1.0.0');
    assert.equal(rec.profile, 'balanced');
    assert.ok(rec.confidence >= 2);
    assert.equal(rec.alternatives.length, 2);

    const state = res.state();
    assert.equal(state.brutes.alpha.levelUps.length, 0);
    const entry = state.runs[0].details[0].levelUps[0];
    assert.equal(entry.strategy, 'smart');
    assert.equal(entry.status, 'planned');
    assert.equal(entry.recommendationOnly, true);
    assert.equal(entry.choiceLabel, 'New weapon : Knife');
    assert.equal(entry.engineVersion, 'smart-1.0.0');
    assert.equal(entry.reason, 'recommend_only');
    assert.equal(state.runs[0].levelUpsCompleted, 0);
    assert.equal(state.runs[0].levelUpsPlanned, 1);
  } finally {
    await mock.close();
  }
});

test('level-up smart con confianza baja pausa, avisa por webhook y no elige', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    levelUpChoices: [CHOICE_STATS, CHOICE_WEAPON],
    unlockFights: 0,
  });
  try {
    const res = await runBot(mock, {
      env: {
        LEVEL_UP_STRATEGY: 'smart',
        LEVEL_UP_MIN_CONFIDENCE: '100',
        WEBHOOK_URL: `${mock.url}/hooks`,
      },
    });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0);
    const paused = logsByMsg(res.logs, 'level_up_paused').at(-1);
    assert.equal(paused.reason, 'low_confidence');
    assert.equal(paused.engineVersion, 'smart-1.0.0');
    assert.equal(paused.minConfidence, 100);
    const event = mock.recorded.webhooks.find((hook) => hook.event === 'paused_level_up');
    assert.ok(event, 'debe notificar paused_level_up');
    assert.equal(event.context.phase, 'level_up');
    assert.equal(event.context.reason, 'low_confidence');
    assert.equal(event.context.engineVersion, 'smart-1.0.0');
    const state = res.state();
    const entry = state.runs[0].details[0].levelUps[0];
    assert.equal(entry.status, 'paused');
    assert.equal(entry.reason, 'low_confidence');
    assert.equal(entry.lowConfidence, true);
    assert.equal(entry.alternatives.length, 2);
    assert.equal(state.brutes.alpha.levelUps.length, 0);
  } finally {
    await mock.close();
  }
});

test('level-up smart con datos desconocidos (skill sin efecto numérico) pausa sin elegir', async () => {
  const treatChoice = {
    id: '44444444-4444-4444-8444-444444444444',
    bruteId: '22222222-2222-4222-8222-222222222222',
    path: ['LEFT'],
    type: 'skill',
    stat1: null,
    stat1Value: null,
    stat2: null,
    stat2Value: null,
    weapon: null,
    skill: 'treat',
    pet: null,
    originalSkill: null,
    originalWeapon: null,
    originalPet: null,
  };
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    levelUpChoices: [treatChoice],
    unlockFights: 0,
  });
  try {
    const res = await runBot(mock, { env: { LEVEL_UP_STRATEGY: 'smart', LEVEL_UP_MIN_CONFIDENCE: '0' } });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0);
    const paused = logsByMsg(res.logs, 'level_up_paused').at(-1);
    assert.equal(paused.reason, 'unknown_data');
    const entry = res.state().runs[0].details[0].levelUps[0];
    assert.equal(entry.status, 'paused');
    assert.equal(entry.reason, 'unknown_data');
    assert.equal(entry.alternatives[0].known, false);
    assert.ok(entry.alternatives[0].notes.includes('habilidad_sin_efecto_numerico_verificado'));
  } finally {
    await mock.close();
  }
});

test('level-up smart sin build del bruto pausa por datos incompletos', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { ...PENDING_ALPHA } },
    levelUpChoices: [CHOICE_STATS, CHOICE_WEAPON],
    defaultBuild: { weapons: ['sai'], skills: [], pets: [] },
    unlockFights: 0,
  });
  try {
    const res = await runBot(mock, { env: { LEVEL_UP_STRATEGY: 'smart', LEVEL_UP_MIN_CONFIDENCE: '0' } });
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0);
    const paused = logsByMsg(res.logs, 'level_up_paused').at(-1);
    assert.equal(paused.reason, 'missing_build_data');
    const entry = res.state().runs[0].details[0].levelUps[0];
    assert.equal(entry.reason, 'missing_build_data');
    assert.equal(entry.lowConfidence, true);
  } finally {
    await mock.close();
  }
});

test('torneo opcional: --tournaments-only inscribe sin combatir y --fights-only combate sin inscribir', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'can_register' } },
  });
  try {
    const onlyTournament = await runBot(mock, { args: ['--tournaments-only'] });
    assert.equal(onlyTournament.code, 0, contextOf(onlyTournament));
    assert.equal(patches(mock, '/api/fight').length, 0, 'no combate con --tournaments-only');
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 1, 'inscripción sin combatir');
    let summary = logsByMsg(onlyTournament.logs, 'run_summary').at(-1);
    assert.equal(summary.tournamentsRegistered, 1);
    assert.equal(summary.fightsCompleted, 0);
    assert.ok(summary.details[0].skippedReasons.includes('fights_loop_disabled'));
  } finally {
    await mock.close();
  }

  const mock2 = await startMockSite({
    brutes: { alpha: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'can_register' } },
  });
  try {
    const onlyFights = await runBot(mock2, { args: ['--fights-only'] });
    assert.equal(onlyFights.code, 0, contextOf(onlyFights));
    assert.ok(patches(mock2, '/api/fight').length >= 1, 'combate con --fights-only');
    assert.equal(patches(mock2, '/api/tournament/alpha/register').length, 0, 'sin inscripción con --fights-only');
    const summary = logsByMsg(onlyFights.logs, 'run_summary').at(-1);
    assert.equal(summary.tournamentsAttempted, 0);
    assert.ok(summary.details[0].skippedReasons.includes('tournaments_disabled'));
  } finally {
    await mock2.close();
  }
});

test('torneo opcional: AUTO_TOURNAMENT_REGISTER=off no inscribe aunque la celda lo permita', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 1, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'can_register' } },
  });
  try {
    const res = await runBot(mock, { env: { AUTO_TOURNAMENT_REGISTER: 'off' } });
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 0);
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.tournamentsRegistered, 0);
    assert.ok(summary.details[0].skippedReasons.includes('tournaments_disabled'));
  } finally {
    await mock.close();
  }
});

test('torneo opcional: bruto excluido no se inscribe, ventana preferida fuera de hora omite y DRY_RUN solo planifica', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 1, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'can_register' } },
  });
  try {
    // Exclusión por bruto en accounts.json del directorio de trabajo.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-it-excl-'));
    writeFileSync(
      path.join(dir, 'accounts.json'),
      JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), accounts: {}, brutes: { alpha: { excluded: true } } }),
    );
    const excluded = await runBot(mock, { dir });
    assert.equal(excluded.code, 0, contextOf(excluded));
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 0, 'excluido no se inscribe');
    assert.ok(excluded.logs.some((event) => event.msg === 'brutes_excluded_panel'));

    // Hora preferida fuera de la ventana actual (zona UTC del mock por defecto).
    const past = new Date(Date.now() - 4 * 3600_000);
    const preferred = `${String(past.getUTCHours()).padStart(2, '0')}:${String(past.getUTCMinutes()).padStart(2, '0')}`;
    const outside = await runBot(mock, { env: { TOURNAMENT_PREFERRED_TIME: preferred, TOURNAMENT_JITTER_MAX_SECONDS: '0' } });
    assert.equal(outside.code, 0, contextOf(outside));
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 0);
    let summary = logsByMsg(outside.logs, 'run_summary').at(-1);
    assert.ok(summary.details[0].skippedReasons.includes('outside_preferred_tournament_window'));

    // DRY_RUN: planifica la inscripción sin pulsar.
    const dry = await runBot(mock, { env: { DRY_RUN: 'true' } });
    assert.equal(dry.code, 0, contextOf(dry));
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 0, 'DRY_RUN no pulsa');
    summary = logsByMsg(dry.logs, 'run_summary').at(-1);
    assert.equal(summary.tournamentsRegistered, 0);
    assert.equal(summary.tournamentsPlanned, 1);
  } finally {
    await mock.close();
  }
});

test('torneo no disponible: se omite sin error y sin pulsar', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 1, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'unavailable' } },
  });
  try {
    const res = await runBot(mock);
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 0);
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.tournamentsFailed, 0);
    assert.ok(summary.details[0].skippedReasons.includes('tournament_unavailable'));
  } finally {
    await mock.close();
  }
});

test('interruptores de ejecución: combinaciones solo torneo, solo combates, todo y nada (DRY_RUN)', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'can_register' } },
  });
  try {
    const cases = [
      {
        name: 'solo torneo',
        env: { DRY_RUN: 'true', RUN_FIGHTS: 'false', AUTO_TOURNAMENT_REGISTER: 'on', RUN_TOURNAMENTS: 'true', RUN_LEVEL_UP: 'true', AUTO_SYNC: 'true' },
        fights: false,
        tournament: true,
      },
      {
        name: 'solo combates',
        env: { DRY_RUN: 'true', RUN_FIGHTS: 'true', AUTO_TOURNAMENT_REGISTER: 'off', RUN_TOURNAMENTS: 'false', RUN_LEVEL_UP: 'true', AUTO_SYNC: 'true' },
        fights: true,
        tournament: false,
      },
      {
        name: 'todo',
        env: { DRY_RUN: 'true', RUN_FIGHTS: 'true', AUTO_TOURNAMENT_REGISTER: 'on', RUN_TOURNAMENTS: 'true', RUN_LEVEL_UP: 'true', AUTO_SYNC: 'true' },
        fights: true,
        tournament: true,
      },
      {
        name: 'nada',
        env: { DRY_RUN: 'true', RUN_FIGHTS: 'false', AUTO_TOURNAMENT_REGISTER: 'off', RUN_TOURNAMENTS: 'false', RUN_LEVEL_UP: 'false', AUTO_SYNC: 'false' },
        fights: false,
        tournament: false,
      },
    ];
    for (const item of cases) {
      const res = await runBot(mock, { env: item.env });
      assert.equal(res.code, 0, `${item.name}: ${contextOf(res)}`);
      const summary = logsByMsg(res.logs, 'run_summary').at(-1);
      assert.ok(summary, `${item.name}: run_summary`);
      assert.equal((summary.fightsPlanned ?? 0) > 0, item.fights, `${item.name}: combates planeados=${summary.fightsPlanned}`);
      assert.equal((summary.tournamentsPlanned ?? 0) > 0, item.tournament, `${item.name}: torneos planeados=${summary.tournamentsPlanned}`);
      if (!item.fights) assert.equal(patches(mock, '/api/fight').length, 0, `${item.name}: DRY_RUN no combate`);
      if (!item.tournament) assert.equal(patches(mock, '/api/tournament/alpha/register').length, 0, `${item.name}: no inscribe`);
    }
  } finally {
    await mock.close();
  }
});
