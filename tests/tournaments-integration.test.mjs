// Integración del worker de torneos del panel contra el sitio simulado:
// historial DOM real (tabla MUI → filas), ascenso con reinicio a nivel 1 y
// torneo en curso vs sin datos. Solo Playwright; sin fetch propio.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = path.join(ROOT, 'dist', 'web', 'tournament-worker.js');

function workerEnv(mockUrl, dir, extra = {}) {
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
    RETRY_BASE_DELAY_MS: '50',
    RETRY_MAX_DELAY_MS: '150',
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

function runWorker(mock, args, { dir, env = {} } = {}) {
  const workDir = dir ?? mkdtempSync(path.join(os.tmpdir(), 'mb-tour-'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, ...args], {
      cwd: ROOT,
      env: workerEnv(mock.url, workDir, env),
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
      reject(new Error(`Timeout. stdout:\n${stdout.slice(-1500)}\nstderr:\n${stderr.slice(-1500)}`));
    }, 120000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      const lines = stdout.split(/\r?\n/).filter((line) => line.trim().startsWith('{'));
      let payload = null;
      try {
        payload = lines.length > 0 ? JSON.parse(lines[lines.length - 1]) : null;
      } catch {
        payload = null;
      }
      resolve({
        code,
        signal,
        stdout,
        stderr,
        payload,
        dir: workDir,
        state: () => JSON.parse(readFileSync(path.join(workDir, 'state.json'), 'utf8')),
      });
    });
  });
}

function ctx(res) {
  return `exit=${res.code}\nSTDOUT:\n${res.stdout.slice(-2000)}\nSTDERR:\n${res.stderr.slice(-1200)}`;
}

const REAL_ROWS = [
  { dateLabel: '22/12/2026', label: 'Global tournament', href: '/alpha/tournament/global/2026-12-22', result: '8192nd' },
  { dateLabel: '21/12/2026', label: 'Daily tournament', href: '/alpha/tournament/2026-12-21', result: '64th' },
  { dateLabel: '21/12/2026', label: 'Global tournament', href: '/alpha/tournament/global/2026-12-21', result: '16384th' },
];

test('worker sync: historial DOM real (tabla MUI) con rondas, URL y marca de lectura', async () => {
  const mock = await startMockSite({
    brutes: {
      alpha: { level: 5, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'can_register', rank: 11, ascensions: 0, historyRows: REAL_ROWS },
    },
  });
  const first = await runWorker(mock, ['sync', 'alpha']);
  try {
    assert.equal(first.code, 0, ctx(first));
    assert.equal(first.payload?.ok, true, ctx(first));
    assert.equal(first.payload.mode, 'sync');
    assert.equal(first.payload.rows, 3);
    assert.equal(first.payload.entries, 3);
    assert.equal(first.payload.added, 3);
    const state = first.state();
    const results = state.tournaments.filter((item) => item.brute === 'alpha');
    assert.equal(results.length, 3);
    const daily = results.find((item) => item.date === '2026-12-21' && item.type === 'daily');
    assert.equal(daily.place, 64);
    assert.equal(daily.wins, 0);
    assert.equal(daily.roundReached, 0);
    assert.equal(daily.outcome, 'eliminated');
    assert.equal(daily.verified, true);
    assert.equal(daily.source, 'dom');
    assert.equal(daily.url, '/alpha/tournament/2026-12-21');
    const global = results.find((item) => item.date === '2026-12-22' && item.type === 'global');
    assert.equal(global.place, 8192);
    assert.equal(global.wins, null, 'sin rondas verificadas en global');
    assert.equal(global.roundReached, null);
    assert.equal(global.rewardGold, null);
    assert.equal(global.url, '/alpha/tournament/global/2026-12-22');
    assert.equal(state.brutes.alpha.tournamentPrompt, true);
    assert.ok(state.brutes.alpha.tournamentsReadAt, 'marca de lectura del historial');
    assert.equal(first.payload.rankChange, null);

    const second = await runWorker(mock, ['sync', 'alpha'], { dir: first.dir });
    assert.equal(second.code, 0, ctx(second));
    assert.equal(second.payload.added, 0, 'segunda sincronización idempotente');
    assert.equal(second.payload.updated, 0);
    assert.equal(second.payload.entries, 3);
    assert.equal(second.state().tournaments.filter((item) => item.brute === 'alpha').length, 3);
  } finally {
    await mock.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
});

test('worker sync: ascenso Rank 11 → Rank 10 con reinicio a nivel 1 registrado como rank_up verificado', async () => {
  const mockBefore = await startMockSite({
    brutes: { alpha: { level: 7, xp: 10, fightsLeft: 0, levelUpPending: false, tournament: 'unavailable', rank: 11, ascensions: 0, historyRows: [] } },
  });
  const mockAfter = await startMockSite({
    brutes: { alpha: { level: 1, xp: 0, fightsLeft: 3, levelUpPending: false, tournament: 'can_register', rank: 10, ascensions: 0, historyRows: [] } },
  });
  let dir;
  try {
    const first = await runWorker(mockBefore, ['sync', 'alpha']);
    dir = first.dir;
    assert.equal(first.code, 0, ctx(first));
    assert.equal(first.state().brutes.alpha.rank, 11);
    assert.equal(first.state().brutes.alpha.lastKnown.level, 7);
    assert.equal(first.state().tournaments.filter((item) => item.brute === 'alpha').length, 0, 'sin historial: no inventa torneos');
    assert.ok(first.state().brutes.alpha.tournamentsReadAt, 'sin resultados pero leído');

    const second = await runWorker(mockAfter, ['sync', 'alpha'], { dir });
    assert.equal(second.code, 0, ctx(second));
    const state = second.state();
    assert.equal(state.brutes.alpha.rank, 10);
    assert.equal(state.brutes.alpha.lastKnown.level, 1);
    const change = state.brutes.alpha.rankHistory.at(-1);
    assert.ok(change, 'cambio de rango guardado');
    assert.equal(change.type, 'rank_up');
    assert.equal(change.verified, true);
    assert.equal(change.previousLevel, 7);
    assert.equal(change.newLevel, 1);
    assert.equal(change.previousRank, 11);
    assert.equal(change.newRank, 10);
    assert.equal(second.payload.rankChange?.type, 'rank_up');
    assert.equal(second.payload.rankChange?.newLevel, 1);
  } finally {
    await mockBefore.close();
    await mockAfter.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test('worker: inscripción real (register) y estado «en curso» vs «sin datos» en sync', async () => {
  const mockRegister = await startMockSite({
    brutes: { alpha: { level: 3, xp: 5, fightsLeft: 0, levelUpPending: false, tournament: 'can_register', rank: 11, historyRows: [] } },
  });
  const mockEmpty = await startMockSite({
    brutes: { alpha: { level: 3, xp: 5, fightsLeft: 0, levelUpPending: false, tournament: 'unavailable', rank: 11, historyRows: [] } },
  });
  let dir;
  try {
    const reg = await runWorker(mockRegister, ['register', 'alpha']);
    dir = reg.dir;
    assert.equal(reg.code, 0, ctx(reg));
    assert.equal(reg.payload?.ok, true, ctx(reg));
    assert.equal(reg.payload.outcome, 'registered');
    const state = reg.state();
    const pending = state.tournaments.find((item) => item.brute === 'alpha' && item.status === 'registered');
    assert.ok(pending, 'inscripción registrada en state');
    assert.equal(pending.source, 'state');

    // Simula torneo del día ya en curso: la inscripción pasa a ser de hoy sin resultado.
    const today = new Date().toISOString().slice(0, 10);
    pending.date = today;
    writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2));

    const sync = await runWorker(mockEmpty, ['sync', 'alpha'], { dir });
    assert.equal(sync.code, 0, ctx(sync));
    assert.equal(sync.payload.entries, 0);
    const after = sync.state();
    assert.equal(after.brutes.alpha.tournamentPrompt, false, 'celda sin aviso de inscripción');
    assert.ok(after.brutes.alpha.tournamentsReadAt);
    const still = after.tournaments.find((item) => item.brute === 'alpha' && item.status === 'registered' && item.date === today);
    assert.ok(still, 'la inscripción en curso se conserva tal cual (sin inventar resultado)');
    assert.equal(still.outcome, 'unknown');
    assert.equal(after.tournaments.filter((item) => item.brute === 'alpha' && item.source === 'dom').length, 0);
  } finally {
    await mockRegister.close();
    await mockEmpty.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test('worker register: espera a que la SPA pinte el aviso tras volver de /destiny', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 3, xp: 5, fightsLeft: 0, levelUpPending: false, tournament: 'can_register', rank: 11, historyRows: [] } },
    tournamentPromptDelayMs: 900,
  });
  const res = await runWorker(mock, ['register', 'alpha']);
  try {
    assert.equal(res.code, 0, ctx(res));
    assert.equal(res.payload?.ok, true, ctx(res));
    assert.equal(res.payload.outcome, 'registered', ctx(res));
    const patches = mock.recorded.requests.filter((r) => r.method === 'PATCH' && r.path === '/api/tournament/alpha/register');
    assert.equal(patches.length, 1, 'pulsa el botón y llama al endpoint correcto una vez');
    const rec = res.state().tournaments.find((item) => item.brute === 'alpha' && item.status === 'registered');
    assert.ok(rec, 'inscripción guardada en state');
  } finally {
    await mock.close();
    rmSync(res.dir, { recursive: true, force: true });
  }
});

test('worker register: sin aviso en la celda no inscribe y devuelve tournament_unavailable', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 3, xp: 5, fightsLeft: 0, levelUpPending: false, tournament: 'unavailable', rank: 11 } },
  });
  const res = await runWorker(mock, ['register', 'alpha']);
  try {
    assert.equal(res.code, 1, ctx(res));
    assert.equal(res.payload?.ok, false);
    assert.equal(res.payload.outcome, 'unavailable');
    assert.equal(res.payload.error, 'tournament_unavailable');
    assert.equal(
      mock.recorded.requests.filter((r) => r.method === 'PATCH' && r.path.includes('/tournament/')).length,
      0,
      'no intenta inscribir sin aviso',
    );
    const state = res.state();
    assert.equal(state.brutes.alpha.tournamentPrompt, false);
    assert.equal(state.tournaments.filter((item) => item.brute === 'alpha').length, 0);
  } finally {
    await mock.close();
    rmSync(res.dir, { recursive: true, force: true });
  }
});
