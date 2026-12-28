// API del panel para rango y torneos: detalle enriquecido de la ficha, vista
// global /api/tournaments, exclusión de brutos, CSRF y hoja de estilos nueva.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'token-admin-panel-test-0123456789abcdef';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function rec(overrides) {
  return {
    brute: 'BrutoUno',
    date: '2026-12-21',
    type: 'daily',
    status: 'completed',
    outcome: 'eliminated',
    roundReached: null,
    wins: null,
    losses: null,
    place: null,
    rewardGold: null,
    rewardXp: null,
    rounds: 6,
    verified: true,
    source: 'dom',
    registeredAt: null,
    readAt: '2026-12-23T10:00:00.000Z',
    url: null,
    ...overrides,
  };
}

function seedState(file) {
  const bruteBase = {
    lastSeenAt: '2026-12-23T10:00:00.000Z',
    lastKnown: { level: 3, fightsLeft: 2, updatedAt: '2026-12-23T10:00:00.000Z' },
    days: {},
    totals: {},
    levelUps: [],
    rank: 11,
    ascensions: 0,
    rankHistory: [],
    tournamentPrompt: null,
    tournamentsReadAt: null,
    build: null,
    portrait: null,
    siteFights: [],
  };
  const state = {
    brutes: {
      BrutoUno: {
        ...bruteBase,
        name: 'BrutoUno',
        rank: 10,
        tournamentPrompt: true,
        tournamentsReadAt: '2026-12-23T10:00:00.000Z',
        rankHistory: [
          {
            at: '2026-12-21T18:00:00.000Z',
            date: '2026-12-21',
            type: 'rank_up',
            verified: true,
            previousLevel: 5,
            newLevel: 1,
            previousRank: 11,
            newRank: 10,
            previousAscensions: 0,
            newAscensions: 0,
            reason: 'rank_text',
          },
        ],
        levelUps: [
          {
            at: '2026-12-22T10:00:00.000Z',
            previousLevel: 1,
            newLevel: 2,
            status: 'completed',
            choiceLabel: 'Knife',
            choiceType: 'weapon',
            strategy: 'priority',
            engineVersion: 'priority-1.0.0',
          },
          {
            at: '2026-12-22T12:00:00.000Z',
            previousLevel: 2,
            newLevel: 3,
            status: 'completed',
            choiceLabel: 'Sai',
            choiceType: 'weapon',
            strategy: 'priority',
            engineVersion: 'priority-1.0.0',
          },
        ],
      },
      BrutoDos: {
        ...bruteBase,
        name: 'BrutoDos',
        tournamentPrompt: true,
        tournamentsReadAt: '2026-12-23T10:00:00.000Z',
      },
    },
    tournaments: [
      rec({
        date: '2026-12-21',
        type: 'daily',
        outcome: 'winner',
        roundReached: 6,
        wins: 6,
        losses: 0,
        place: 1,
        rewardGold: 100,
        rewardXp: 1,
        url: '/BrutoUno/tournament/2026-12-21',
      }),
      rec({
        date: '2026-12-22',
        type: 'global',
        outcome: 'eliminated',
        roundReached: null,
        wins: null,
        losses: 1,
        place: 8192,
        rounds: null,
        url: '/BrutoUno/tournament/global/2026-12-22',
      }),
    ],
    runs: [],
    updatedAt: '2026-12-23T10:00:00.000Z',
  };
  writeFileSync(file, JSON.stringify(state, null, 2));
}

async function startPanel() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-tour-'));
  const port = await freePort();
  const envFile = path.join(dir, '.env');
  const stateFile = path.join(dir, 'data', 'state.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  seedState(stateFile);
  writeFileSync(envFile, [`WEB_ADMIN_TOKEN=${TOKEN}`, 'DRY_RUN=true', 'LEVEL_UP_STRATEGY=manual', ''].join('\n'));
  const env = {
    ...process.env,
    LABRUTA_ENV_FILE: envFile,
    WEB_ADMIN_TOKEN: TOKEN,
    WEB_HOST: '127.0.0.1',
    WEB_PORT: String(port),
    WEB_TLS_ENABLED: 'false',
    STATE_FILE: stateFile,
    ACCOUNTS_FILE: path.join(dir, 'data', 'accounts.json'),
    USER_DATA_DIR: path.join(dir, 'profile'),
    LOCK_FILE: path.join(dir, 'data', 'bot.lock'),
    LOG_DIR: path.join(dir, 'logs'),
    JOBS_FILE: path.join(dir, 'data', 'jobs.json'),
    AUDIT_FILE: path.join(dir, 'data', 'audit.jsonl'),
    SCHEDULER_FILE: path.join(dir, 'data', 'schedule.json'),
    BACKUP_DIR: path.join(dir, 'backups'),
    BACKUP_KEEP: '3',
    SCHEDULER_CTL: 'off',
    SCHEDULER_UNIT_DIR: path.join(dir, 'units'),
    BASE_URL: 'http://127.0.0.1:9',
    DRY_RUN: 'true',
    HEADLESS: 'true',
    LEVEL_UP_STRATEGY: 'manual',
    GAME_TIMEZONE: 'UTC',
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'web', 'server.js')], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`El servidor del panel terminó antes de arrancar:\n${output}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) break;
    } catch {
      // Aún arrancando.
    }
    if (Date.now() > deadline) throw new Error(`El panel no arrancó a tiempo:\n${output}`);
    await sleep(60);
  }
  return {
    base,
    stateFile,
    async close() {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000).then(() => child.kill('SIGKILL'))]);
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function call(panel, method, route, { cookie, csrf, body } = {}) {
  const h = { Accept: 'application/json' };
  if (cookie) h.Cookie = cookie;
  if (csrf) h['X-CSRF-Token'] = csrf;
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${panel.base}${route}`, { method, headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // respuesta no JSON (estáticos)
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function login(panel) {
  const res = await call(panel, 'POST', '/api/auth/login', { body: { token: TOKEN, remember: false } });
  assert.equal(res.status, 200, res.text);
  const setCookie = res.headers.get('set-cookie') || '';
  return { cookie: setCookie.split(';')[0], csrf: res.json.csrfToken };
}

test('API de rango y torneos: detalle de ficha, vista global, exclusión, CSRF y estáticos', async (t) => {
  const panel = await startPanel();
  t.after(() => panel.close());
  const session = await login(panel);

  const css = await call(panel, 'GET', '/styles-rank-tourney.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') || '', /text\/css/);
  assert.ok(css.text.includes('.rank-ladder-v4'));
  assert.ok(css.text.includes("[data-ui-mode='normal'] .advanced-only"));
  const index = await call(panel, 'GET', '/');
  assert.ok(index.text.includes('/styles-rank-tourney.css'));

  const detail = await call(panel, 'GET', '/api/brutes/BrutoUno', { cookie: session.cookie });
  assert.equal(detail.status, 200, detail.text);
  const brute = detail.json.brute;
  assert.equal(brute.rankInfo.label, 'Rango 2');
  assert.equal(brute.rankInfo.tier.key, 'bronze');
  assert.equal(brute.rankInfo.winsNeeded, 2);
  assert.equal(brute.rankInfo.winsVerified, 1, 'solo la victoria del mismo día del ascenso cuenta desde esa fecha');
  assert.equal(brute.rankInfo.barValue, 1);
  assert.equal(brute.rankInfo.barMax, 2);
  assert.equal(brute.rankInfo.requirement, 'Gana 2 torneos para ascender.');
  assert.equal(brute.todayTournament.state, 'not_registered');
  assert.equal(brute.todayTournament.canRegister, true);
  assert.equal(brute.todayTournament.label, 'No inscrito');
  assert.equal(brute.tournamentInsights.played, 2);
  assert.equal(brute.tournamentInsights.titles, 1);
  assert.equal(brute.tournamentInsights.bestRound, 6);
  assert.equal(brute.tournamentInsights.rewardGold, 100);
  assert.equal(brute.tournamentInsights.rewardXp, 1);
  assert.equal(brute.tournamentInsights.historyRead, true);
  const winRow = brute.tournamentResults.find((row) => row.date === '2026-12-21');
  assert.equal(winRow.rankBeforeLabel, 'Rango 1');
  assert.equal(winRow.rankAfterLabel, 'Rango 2');
  assert.equal(winRow.url, 'http://127.0.0.1:9/BrutoUno/tournament/2026-12-21');
  const globalRow = brute.tournamentResults.find((row) => row.date === '2026-12-22');
  assert.equal(globalRow.roundReached, null, 'global sin rondas inventadas');
  assert.equal(globalRow.place, 8192);
  assert.equal(brute.rankSteps.length, 12);
  assert.equal(brute.rankSteps.find((step) => step.position === 2).state, 'current');
  assert.equal(brute.rankSteps.find((step) => step.position === 1).state, 'passed');
  assert.equal(brute.rankSteps.find((step) => step.position === 3).state, 'future');
  assert.ok(brute.journey.some((entry) => entry.kind === 'rank_up'));
  assert.ok(brute.journey.some((entry) => entry.kind === 'level_up'));
  assert.ok(brute.journey.some((entry) => entry.kind === 'tournament'));
  assert.equal(brute.siteBaseUrl, 'http://127.0.0.1:9');

  const view = await call(panel, 'GET', '/api/tournaments', { cookie: session.cookie });
  assert.equal(view.status, 200, view.text);
  assert.deepEqual(view.json.summary.bulkEligible.sort(), ['BrutoDos', 'BrutoUno']);
  const todayUno = view.json.summary.today.find((row) => row.brute === 'BrutoUno');
  assert.equal(todayUno.todayState, 'not_registered');
  assert.equal(todayUno.canRegister, true);
  assert.equal(todayUno.lastRound.date, '2026-12-22');
  assert.equal(todayUno.lastRound.place, 8192);
  assert.equal(view.json.records.find((row) => row.date === '2026-12-21').url, 'http://127.0.0.1:9/BrutoUno/tournament/2026-12-21');

  // Excluir BrutoDos: deja de ser elegible y no se puede inscribir.
  const excluded = await call(panel, 'POST', '/api/brutes/BrutoDos/settings', {
    cookie: session.cookie,
    csrf: session.csrf,
    body: { excluded: true },
  });
  assert.equal(excluded.status, 200, excluded.text);
  const view2 = await call(panel, 'GET', '/api/tournaments', { cookie: session.cookie });
  assert.deepEqual(view2.json.summary.bulkEligible, ['BrutoUno']);
  const todayDos = view2.json.summary.today.find((row) => row.brute === 'BrutoDos');
  assert.equal(todayDos.excluded, true);
  assert.equal(todayDos.canRegister, false);
  assert.match(todayDos.todayDetail, /excluido/);

  const noCsrfRegister = await call(panel, 'POST', '/api/brutes/BrutoDos/tournament/register', { cookie: session.cookie, body: {} });
  assert.equal(noCsrfRegister.status, 403);
  const excludedRegister = await call(panel, 'POST', '/api/brutes/BrutoDos/tournament/register', {
    cookie: session.cookie,
    csrf: session.csrf,
    body: {},
  });
  assert.equal(excludedRegister.status, 409);
  assert.equal(excludedRegister.json.error, 'brute_excluded');

  const noCsrfBulk = await call(panel, 'POST', '/api/tournaments/register-bulk', { cookie: session.cookie, body: { brutes: ['BrutoUno'] } });
  assert.equal(noCsrfBulk.status, 403);
  const bulk = await call(panel, 'POST', '/api/tournaments/register-bulk', {
    cookie: session.cookie,
    csrf: session.csrf,
    body: { brutes: ['BrutoDos'] },
  });
  assert.equal(bulk.status, 200, bulk.text);
  assert.equal(bulk.json.ok, true);
  assert.deepEqual(bulk.json.registered, []);
  assert.deepEqual(bulk.json.failed, []);
  assert.deepEqual(bulk.json.skipped, [{ brute: 'BrutoDos', reason: 'excluded' }]);

  const badBrute = await call(panel, 'POST', '/api/brutes/bad%20name/tournaments/sync', { cookie: session.cookie, csrf: session.csrf, body: {} });
  assert.equal(badBrute.status, 400);

  // La auditoría no expone el token del panel.
  const audit = readFileSync(path.join(path.dirname(panel.stateFile), 'audit.jsonl'), 'utf8');
  assert.ok(!audit.includes(TOKEN));
});
