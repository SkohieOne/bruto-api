// Integración de las mejoras nuevas contra el sitio simulado: torneo diario,
// backfill de historial, ascenso con reinicio, estrategia de prioridad y captura
// de personaje (éxito y fallo).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadFixtureJson, startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'dist', 'index.js');
const PORTRAIT_WORKER = path.join(ROOT, 'dist', 'web', 'portrait-worker.js');
const TOURNAMENT_WORKER = path.join(ROOT, 'dist', 'web', 'tournament-worker.js');
const PRIORITY_CHOICES = loadFixtureJson('level-up-priority-choices.json').choices;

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

function runCli(entry, mock, { env = {}, dir, args = [] } = {}) {
  const workDir = dir ?? mkdtempSync(path.join(os.tmpdir(), 'mb-feat-'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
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
      reject(new Error(`Timeout. stdout:\n${stdout.slice(-1500)}\nstderr:\n${stderr.slice(-1500)}`));
    }, 120000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      const stateFile = path.join(workDir, 'state.json');
      resolve({
        code,
        signal,
        stdout,
        stderr,
        dir: workDir,
        logs: readLogEvents(workDir),
        state: () => JSON.parse(readFileSync(stateFile, 'utf8')),
        hasState: () => existsSync(stateFile),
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

function tomorrowUtc(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)).toISOString().slice(0, 10);
}

test('torneo diario: inscripción idempotente con registro en state.tournaments[]', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 2, xp: 0, fightsLeft: 0, levelUpPending: false, tournament: 'can_register' } },
  });
  const first = await runCli(ENTRY, mock);
  try {
    assert.equal(first.code, 0, contextOf(first));
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 1);
    const state = first.state();
    const date = tomorrowUtc();
    const rec = state.tournaments.find((item) => item.brute === 'alpha' && item.date === date && item.type === 'daily');
    assert.ok(rec, `registro diario para ${date} en state.tournaments`);
    assert.equal(rec.status, 'registered');
    assert.equal(rec.source, 'state');
    assert.equal(rec.rounds, 6);
    assert.ok(logsByMsg(first.logs, 'tournament_registered').some((entry) => entry.brute === 'alpha'));

    const second = await runCli(ENTRY, mock, { dir: first.dir });
    assert.equal(second.code, 0, contextOf(second));
    assert.equal(patches(mock, '/api/tournament/alpha/register').length, 1, 'no re-registra');
    const after = second.state().tournaments.filter((item) => item.brute === 'alpha' && item.date === date && item.type === 'daily');
    assert.equal(after.length, 1, 'sin duplicados');
  } finally {
    await mock.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
});

test('historial de torneos: backfill por DOM de resultados anteriores y rango leído de la celda', async () => {
  const mock = await startMockSite({
    brutes: {
      alpha: {
        level: 4,
        xp: 0,
        fightsLeft: 0,
        levelUpPending: false,
        tournament: 'registered',
        rank: 9,
        ascensions: 0,
        profile: { hp: 90, strength: 4, agility: 6, speed: 3, weapons: ['sai'], skills: ['treat'], pets: ['dog'] },
        history: [
          '2026-12-21 daily — 6 wins, 0 losses, 100 gold, 1 XP — place #1',
          '2026-12-20 daily — 2 wins — place #16',
        ],
      },
    },
  });
  const res = await runCli(ENTRY, mock);
  try {
    assert.equal(res.code, 0, contextOf(res));
    const state = res.state();
    const daily = state.tournaments.filter((item) => item.brute === 'alpha' && item.type === 'daily');
    const results = daily.filter((item) => item.source === 'dom');
    assert.equal(results.length, 2, 'solo los dos resultados del historial vienen del DOM');
    const winner = daily.find((item) => item.date === '2026-12-21');
    assert.equal(winner.outcome, 'winner');
    assert.equal(winner.place, 1);
    assert.equal(winner.wins, 6);
    assert.equal(winner.rewardGold, 100);
    assert.equal(winner.source, 'dom');
    assert.equal(winner.verified, true);
    const lost = daily.find((item) => item.date === '2026-12-20');
    assert.equal(lost.outcome, 'eliminated');
    assert.equal(lost.place, 16);
    const read = logsByMsg(res.logs, 'tournament_history_read').find((entry) => entry.brute === 'alpha');
    assert.ok(read, 'log tournament_history_read');
    assert.equal(read.entries, 2);
    assert.equal(state.brutes.alpha.rank, 9);
    assert.equal(state.brutes.alpha.ascensions, 0);
    assert.equal(state.brutes.alpha.lastKnown.level, 4);
    const build = state.brutes.alpha.build;
    assert.ok(build, 'build guardado desde la celda');
    assert.deepEqual(build.weapons, ['sai']);
    assert.deepEqual(build.pets, ['dog']);
    assert.equal(build.hp, 90);
    assert.equal(build.source, 'cell_dom');
  } finally {
    await mock.close();
    rmSync(res.dir, { recursive: true, force: true });
  }
});

test('ascenso de rango: detecta Rank 11 -> Rank 10 y reinicio a nivel 1 sin tratarlo como error', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 7, xp: 40, fightsLeft: 0, levelUpPending: false, tournament: 'registered', rank: 11, ascensions: 0 } },
  });
  let dir;
  try {
    const first = await runCli(ENTRY, mock);
    dir = first.dir;
    assert.equal(first.code, 0, contextOf(first));
    assert.equal(first.state().brutes.alpha.lastKnown.level, 7);
    assert.equal(first.state().brutes.alpha.rank, 11);

    // El torneo diario se gana: rango 10 y el bruto vuelve a nivel 1.
    mock.state.brutes.alpha.level = 1;
    mock.state.brutes.alpha.xp = 0;
    mock.state.brutes.alpha.rank = 10;
    const second = await runCli(ENTRY, mock, { dir });
    assert.equal(second.code, 0, contextOf(second));
    const state = second.state();
    assert.equal(state.brutes.alpha.lastKnown.level, 1);
    assert.equal(state.brutes.alpha.rank, 10);
    const history = state.brutes.alpha.rankHistory;
    assert.equal(history.length, 1);
    assert.equal(history[0].type, 'rank_up');
    assert.equal(history[0].verified, true);
    assert.equal(history[0].previousLevel, 7);
    assert.equal(history[0].newLevel, 1);
    assert.equal(history[0].previousRank, 11);
    assert.equal(history[0].newRank, 10);
    assert.ok(logsByMsg(second.logs, 'rank_change_detected').some((entry) => entry.brute === 'alpha' && entry.type === 'rank_up'));
    const run = second.state().runs.at(-1);
    assert.ok(['completed', 'planned', 'dry_run'].includes(run.status), `estado de ejecución razonable: ${run.status}`);
    assert.equal(logsByMsg(second.logs, 'run_failed').length, 0);
  } finally {
    await mock.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function runPriorityScenario(choices, extraEnv = {}) {
  const mock = await startMockSite({
    brutes: { alpha: { level: 3, xp: 30, fightsLeft: 0, levelUpPending: true, tournament: 'registered' } },
    levelUpChoices: choices,
    unlockFights: 0,
  });
  try {
    const res = await runCli(ENTRY, mock, { env: { LEVEL_UP_STRATEGY: 'priority', ...extraEnv } });
    return { res, mock };
  } finally {
    await mock.close();
  }
}

test('estrategia priority: elige mascota sobre estadísticas y lo registra con categoría, alternativas y motor', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 3, xp: 30, fightsLeft: 0, levelUpPending: true, tournament: 'registered' } },
    levelUpChoices: PRIORITY_CHOICES,
    unlockFights: 0,
  });
  const res = await runCli(ENTRY, mock, { env: { LEVEL_UP_STRATEGY: 'priority' } });
  try {
    assert.equal(res.code, 0, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 1);
    const chosen = patches(mock, '/api/brute/alpha/level-up')[0].body;
    assert.equal(chosen.choiceId, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'PATCH de la mascota');
    const state = res.state();
    const record = state.brutes.alpha.levelUps[0];
    assert.equal(record.strategy, 'priority');
    assert.equal(record.choiceCategory, 'pet');
    assert.equal(record.choiceId, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    assert.equal(record.engineVersion, 'priority-1.0.0');
    assert.match(record.reason, /^priority:pet;tiebreak=/);
    assert.equal(record.alternatives.length, 2);
    assert.equal(state.brutes.alpha.lastKnown.level, 4);
    assert.ok(logsByMsg(res.logs, 'level_up_priority_selected').length === 1);
  } finally {
    rmSync(res.dir, { recursive: true, force: true });
  }
});

const skillChoice = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  bruteId: '22222222-2222-4222-8222-222222222222',
  path: ['LEFT'],
  type: 'skill',
  stat1: null,
  stat1Value: null,
  stat2: null,
  stat2Value: null,
  weapon: null,
  skill: 'armor',
  pet: null,
  originalSkill: null,
  originalWeapon: null,
  originalPet: null,
};
const weaponChoice = {
  ...skillChoice,
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  path: ['RIGHT'],
  type: 'weapon',
  skill: null,
  weapon: 'knife',
};
const statsChoice = {
  ...skillChoice,
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  path: ['LEFT'],
  type: 'stats',
  skill: null,
  stat1: 'strength',
  stat1Value: 2,
};

test('estrategia priority: habilidad > arma > estadística según la categoría disponible', async () => {
  const skill = await runPriorityScenario([statsChoice, weaponChoice, skillChoice]);
  try {
    assert.equal(skill.res.code, 0, contextOf(skill.res));
    assert.equal(patches(skill.mock, '/api/brute/alpha/level-up')[0].body.choiceId, skillChoice.id);
    assert.equal(skill.res.state().brutes.alpha.levelUps[0].choiceCategory, 'skill');
  } finally {
    rmSync(skill.res.dir, { recursive: true, force: true });
  }

  const weapon = await runPriorityScenario([statsChoice, weaponChoice]);
  try {
    assert.equal(weapon.res.code, 0, contextOf(weapon.res));
    assert.equal(patches(weapon.mock, '/api/brute/alpha/level-up')[0].body.choiceId, weaponChoice.id);
    assert.equal(weapon.res.state().brutes.alpha.levelUps[0].choiceCategory, 'weapon');
  } finally {
    rmSync(weapon.res.dir, { recursive: true, force: true });
  }

  const stats = await runPriorityScenario([statsChoice]);
  try {
    assert.equal(stats.res.code, 0, contextOf(stats.res));
    assert.equal(patches(stats.mock, '/api/brute/alpha/level-up')[0].body.choiceId, statsChoice.id);
    const record = stats.res.state().brutes.alpha.levelUps[0];
    assert.equal(record.choiceCategory, 'stats');
    assert.match(record.reason, /^priority:stats;tiebreak=/);
  } finally {
    rmSync(stats.res.dir, { recursive: true, force: true });
  }
});

test('estrategia priority: si ninguna opción es válida pausa con paused_level_up y no pulsa Validate', async () => {
  const unknown = { ...statsChoice, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', type: 'unknown', stat1: null, stat1Value: null, path: ['LEFT'] };
  const mock = await startMockSite({
    brutes: { alpha: { level: 3, xp: 30, fightsLeft: 0, levelUpPending: true, tournament: 'registered' } },
    levelUpChoices: [unknown],
    unlockFights: 0,
  });
  const res = await runCli(ENTRY, mock, { env: { LEVEL_UP_STRATEGY: 'priority', WEBHOOK_URL: `${mock.url}/hooks` } });
  try {
    assert.equal(res.code, 3, contextOf(res));
    assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0, 'no pulsa Validate');
    assert.ok(mock.recorded.webhooks.some((hook) => hook.event === 'paused_level_up'), 'notifica paused_level_up');
    const summary = logsByMsg(res.logs, 'run_summary').at(-1);
    assert.ok(summary, `run_summary presente\n${contextOf(res)}`);
    assert.equal(summary.status, 'paused_level_up');
    assert.ok(summary.notificationEvents.includes('paused_level_up'));
    const paused = logsByMsg(res.logs, 'level_up_paused').find((entry) => entry.brute === 'alpha');
    assert.equal(paused.reason, 'no_valid_option_or_unknown_data');
    assert.equal(paused.engineVersion, 'priority-1.0.0');
    assert.equal(summary.levelUpsPaused, 1);
    assert.equal(summary.levelUpsCompleted, 0);
    const state = res.state();
    assert.equal(state.brutes.alpha.lastKnown.level, 3);
    assert.equal((state.brutes.alpha.levelUps ?? []).length, 0, 'no registra una subida que no ocurrió');
    const date = summary.gameDate ?? state.runs.at(-1).gameDate;
    assert.equal(state.brutes.alpha.days[date].levelUpPending, true);
  } finally {
    await mock.close();
    rmSync(res.dir, { recursive: true, force: true });
  }
});

test('estrategia priority: DRY_RUN y LEVEL_UP_RECOMMEND_ONLY recomiendan sin pulsar nada', async () => {
  for (const extra of [{ DRY_RUN: 'true' }, { LEVEL_UP_RECOMMEND_ONLY: 'true' }]) {
    const mock = await startMockSite({
      brutes: { alpha: { level: 3, xp: 30, fightsLeft: 0, levelUpPending: true, tournament: 'registered' } },
      levelUpChoices: PRIORITY_CHOICES,
      unlockFights: 0,
    });
    const res = await runCli(ENTRY, mock, { env: { LEVEL_UP_STRATEGY: 'priority', ...extra }, dir: undefined });
    try {
      assert.equal(patches(mock, '/api/brute/alpha/level-up').length, 0, `sin PATCH con ${JSON.stringify(extra)}`);
      if (res.hasState()) {
        const state = res.state();
        assert.equal(state.brutes.alpha.lastKnown.level, 3, 'no sube de nivel');
        assert.equal((state.brutes.alpha.levelUps ?? []).length, 0, 'no registra subida completada');
      }
      const summary = logsByMsg(res.logs, 'run_summary').at(-1);
      assert.ok(summary, `run_summary presente\n${contextOf(res)}`);
      assert.equal(summary.levelUpsCompleted, 0);
      if (extra.DRY_RUN) {
        const planned = logsByMsg(res.logs, 'dry_run_would_level_up').find((entry) => entry.brute === 'alpha');
        assert.ok(planned, 'log dry_run_would_level_up');
        assert.equal(planned.choiceType, 'pet');
        assert.equal(planned.profile, 'priority');
        assert.equal(planned.engineVersion, 'priority-1.0.0');
      } else {
        const rec = logsByMsg(res.logs, 'level_up_recommendation').find((entry) => entry.brute === 'alpha');
        assert.ok(rec, 'log level_up_recommendation');
        assert.equal(rec.recommendationOnly, true);
        assert.equal(rec.category, 'pet');
        assert.match(rec.reason, /^priority:pet;tiebreak=/);
        assert.equal(rec.engineVersion, 'priority-1.0.0');
      }
    } finally {
      await mock.close();
      rmSync(res.dir, { recursive: true, force: true });
    }
  }
});

test('captura de personaje: guarda PNG del elemento oficial y lo registra en el estado', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 5, xp: 10, fightsLeft: 1, levelUpPending: false, tournament: 'registered', rank: 10 } },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-portrait-'));
  try {
    const res = await runCli(PORTRAIT_WORKER, mock, { dir, args: ['alpha'] });
    assert.equal(res.code, 0, contextOf(res));
    const payload = JSON.parse(res.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(payload.ok, true);
    assert.equal(payload.captured, true);
    assert.equal(payload.selector, '[data-mb-brute-visual]');
    assert.ok(payload.width >= 120 && payload.height >= 120, `PNG ${payload.width}x${payload.height} del elemento oficial`);
    const png = path.join(dir, 'portraits', 'alpha.png');
    assert.ok(existsSync(png), 'PNG guardado en data/portraits');
    assert.deepEqual([...readFileSync(png).subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const state = res.state().brutes.alpha;
    assert.equal(state.portrait.ok, true);
    assert.equal(state.portrait.file, 'alpha.png');
    assert.equal(state.portrait.width, payload.width);
    assert.equal(state.rank, 10);
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('captura de personaje fallida: sin elemento oficial devuelve fallback con motivo y no inventa imagen', async () => {
  const mock = await startMockSite({
    brutes: { alpha: { level: 5, xp: 10, fightsLeft: 1, levelUpPending: false, tournament: 'registered', hideVisual: true } },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-portrait-fail-'));
  try {
    const res = await runCli(PORTRAIT_WORKER, mock, { dir, args: ['alpha'] });
    assert.equal(res.code, 0, contextOf(res));
    const payload = JSON.parse(res.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(payload.ok, false);
    assert.equal(payload.captured, false);
    assert.equal(payload.error, 'capture_failed');
    assert.equal(payload.reason, 'brute_image_not_found');
    assert.equal(payload.fallback, 'avatar_generic');
    assert.equal(existsSync(path.join(dir, 'portraits', 'alpha.png')), false, 'no hay PNG');
    const portrait = res.state().brutes.alpha.portrait;
    assert.equal(portrait.ok, false);
    assert.equal(portrait.file, null);
    assert.equal(portrait.reason, 'brute_image_not_found');
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
