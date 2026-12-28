// Tests de integración del panel: SSE /api/stream (auth de sesión, snapshot,
// Last-Event-ID, reconexión, heartbeat y límite de clientes), /api/live y
// /api/fights* (Zod, filtros, paginación, 404 y sin secretos). Servidor real en
// entorno temporal; nunca contacta el sitio real.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compactFightFromRaw } from '../dist/fights.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'token-admin-live-test-0123456789abcdef';
const RUN = 'run-live-1';
const rawFixture = JSON.parse(readFileSync(path.join(ROOT, 'tests', 'fixtures', 'fight-raw-sample.json'), 'utf8'));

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

async function waitFor(check, { timeoutMs = 10_000, label = 'condición', intervalMs = 60 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Tiempo agotado esperando ${label}`);
    await sleep(intervalMs);
  }
}

function eventLine(event) {
  return `${JSON.stringify({ runId: RUN, ts: new Date().toISOString(), account: 'default', ...event })}\n`;
}

async function startPanel(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-live-'));
  const port = await freePort();
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'state.json');
  const eventsFile = path.join(dataDir, 'events.jsonl');
  const fightsDir = path.join(dataDir, 'fights');
  writeFileSync(
    stateFile,
    JSON.stringify({
      schemaVersion: 1,
      createdAt: '2026-12-19T09:00:00.000Z',
      updatedAt: '2026-12-19T10:00:00.000Z',
      brutes: {
        Brutus: {
          id: 'brutus',
          name: 'Brutus',
          firstSeenAt: '2026-12-18T09:00:00.000Z',
          lastSeenAt: '2026-12-19T10:00:00.000Z',
          lastKnown: { level: 3, xp: null, fightsLeft: 1, wins: 1, losses: 0, updatedAt: '2026-12-19T10:00:00.000Z' },
          days: {},
          totals: { fightsCompleted: 1, wins: 1, losses: 0, tournamentRegistrations: 0, levelUpsCompleted: 0 },
          levelUps: [],
          fights: [],
        },
      },
      runs: [],
    }),
  );
  writeFileSync(path.join(dataDir, 'accounts.json'), JSON.stringify({ version: 1, accounts: [] }));
  const env = {
    ...process.env,
    LABRUTA_ENV_FILE: path.join(dir, 'missing.env'),
    WEB_ADMIN_TOKEN: TOKEN,
    WEB_HOST: '127.0.0.1',
    WEB_PORT: String(port),
    WEB_TLS_ENABLED: 'false',
    STATE_FILE: stateFile,
    EVENTS_FILE: eventsFile,
    FIGHT_REPLAY_DIR: fightsDir,
    ACCOUNTS_FILE: path.join(dataDir, 'accounts.json'),
    USER_DATA_DIR: path.join(dir, 'profile'),
    LOCK_FILE: path.join(dataDir, 'bot.lock'),
    LOG_DIR: path.join(dir, 'logs'),
    JOBS_FILE: path.join(dataDir, 'jobs.json'),
    AUDIT_FILE: path.join(dataDir, 'audit.jsonl'),
    BACKUP_DIR: path.join(dir, 'backups'),
    BACKUP_KEEP: '2',
    SCHEDULER_CTL: 'off',
    SCHEDULER_UNIT_DIR: path.join(dir, 'units'),
    BASE_URL: 'http://127.0.0.1:9',
    DRY_RUN: 'true',
    HEADLESS: 'true',
    LEVEL_UP_STRATEGY: 'manual',
    GAME_TIMEZONE: 'UTC',
    STREAM_HEARTBEAT_MS: '1000',
    ...overrides.env,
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
  const deadline = Date.now() + 12_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`El panel terminó antes de arrancar:\n${output}`);
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      // arrancando
    }
    if (Date.now() > deadline) throw new Error(`El panel no arrancó a tiempo:\n${output}`);
    await sleep(60);
  }
  return {
    dir,
    base,
    stateFile,
    eventsFile,
    fightsDir,
    output: () => output,
    async close() {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000).then(() => child.kill('SIGKILL'))]);
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function login(panel) {
  const res = await fetch(`${panel.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: panel.base },
    body: JSON.stringify({ token: TOKEN, remember: false }),
  });
  assert.equal(res.status, 200);
  const cookie = String(res.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /^labruta_session=/);
  return cookie;
}

async function apiCall(panel, route, { cookie } = {}) {
  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${panel.base}${route}`, { headers });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

/** Abre una conexión SSE real y acumula los eventos parseados. */
async function openStream(panel, { cookie, lastEventId, query } = {}) {
  const controller = new AbortController();
  const headers = { Accept: 'text/event-stream' };
  if (cookie) headers.Cookie = cookie;
  if (lastEventId !== undefined) headers['Last-Event-ID'] = String(lastEventId);
  const url = `${panel.base}/api/stream${query ? `?${query}` : ''}`;
  const res = await fetch(url, { headers, signal: controller.signal });
  const stream = {
    res,
    status: res.status,
    events: [],
    comments: 0,
    closed: false,
    close() {
      stream.closed = true;
      controller.abort();
    },
    async waitFor(predicate, { timeoutMs = 8000, label = 'evento SSE' } = {}) {
      await waitFor(() => predicate(stream), { timeoutMs, label });
      return stream.events;
    },
  };
  if (!res.ok || !res.body) return stream;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf('\n\n');
        while (index !== -1) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          index = buffer.indexOf('\n\n');
          let event = 'message';
          let id = null;
          const dataLines = [];
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) {
              stream.comments += 1;
              continue;
            }
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('id:')) id = line.slice(3).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            else if (line.startsWith('retry:')) stream.retry = Number(line.slice(6).trim());
          }
          if (dataLines.length === 0) continue;
          let data = null;
          try {
            data = JSON.parse(dataLines.join('\n'));
          } catch {
            data = null;
          }
          stream.events.push({ event, id, data });
        }
      }
      stream.closed = true;
    } catch {
      // abortado o cerrado por el servidor
      stream.closed = true;
    }
  })();
  return stream;
}

const liveOf = (stream, type) => stream.events.filter((entry) => entry.event === 'live' && entry.data?.event?.type === type);

test('SSE y API de actividad en vivo / peleas (servidor real, entorno temporal)', { timeout: 120_000 }, async (t) => {
  const panel = await startPanel({ env: { STREAM_MAX_CLIENTS: '2' } });
  t.after(() => panel.close());
  let cookie = '';

  await t.test('sin sesión: /api/stream, /api/live y /api/fights exigen autenticación', async () => {
    for (const route of ['/api/stream', '/api/live', '/api/fights', '/api/fights/anon-fight-0001']) {
      const res = await apiCall(panel, route);
      assert.equal(res.status, 401, `${route} sin sesión`);
      assert.equal(res.json.ok, undefined);
    }
    cookie = await login(panel);
  });

  await t.test('snapshot inicial con nombres de state.json, heartbeat y eventos en vivo', async () => {
    const stream = await openStream(panel, { cookie });
    t.after(() => stream.close());
    assert.equal(stream.status, 200);
    assert.match(stream.res.headers.get('content-type') || '', /text\/event-stream/);
    assert.match(stream.res.headers.get('cache-control') || '', /no-cache/);
    await stream.waitFor((s) => s.events.some((e) => e.event === 'hello') && s.events.some((e) => e.event === 'snapshot'), {
      label: 'hello+snapshot',
    });
    assert.equal(stream.retry, 2000);
    const snapshot = stream.events.find((e) => e.event === 'snapshot').data;
    assert.equal(snapshot.counts.brutes >= 1, true, 'nombres sembrados desde state.json');
    assert.equal(
      snapshot.brutes.some((b) => b.name === 'Brutus'),
      true,
    );
    assert.equal(JSON.stringify(snapshot).includes(TOKEN), false, 'sin token en el snapshot');
    assert.equal(JSON.stringify(snapshot).includes(panel.dir), false, 'sin rutas internas');

    // El heartbeat llega como comentario SSE.
    await stream.waitFor((s) => s.comments >= 1, { timeoutMs: 3000, label: 'heartbeat' });

    // El bot (proceso aparte) añade eventos al JSONL: el panel los ingiere y los reenvía.
    appendFileSync(panel.eventsFile, eventLine({ type: 'run_started', brute: null, data: { mode: 'real', headless: true, brutes: 1 } }));
    appendFileSync(
      panel.eventsFile,
      eventLine({
        type: 'fight_started',
        brute: 'Brutus',
        data: { fightId: null, opponent: 'RivalUno', opponentLevel: 2, planned: false },
      }),
    );
    await stream.waitFor((s) => liveOf(s, 'run_started').length === 1 && liveOf(s, 'fight_started').length === 1, {
      label: 'live run_started/fight_started',
    });
    const started = liveOf(stream, 'fight_started')[0];
    assert.equal(started.data.event.brute, 'Brutus');
    assert.equal(started.data.brute.status, 'fighting');
    assert.equal(started.data.brute.fight.opponent, 'RivalUno');
    assert.equal(started.data.counts.fighting, 1);
    assert.equal(started.data.activeRun.mode, 'real');
    assert.ok(Number.isInteger(Number(started.id)), 'id SSE numérico');
    assert.equal(Number(started.id) > 0, true);

    appendFileSync(
      panel.eventsFile,
      eventLine({
        type: 'fight_finished',
        brute: 'Brutus',
        data: {
          fightId: 'fight-9',
          opponent: 'RivalUno',
          outcome: 'win',
          xpWon: 5,
          fightsLeft: 1,
          replaySaved: true,
          replayId: 'fight-9',
          planned: false,
        },
      }),
    );
    await stream.waitFor((s) => liveOf(s, 'fight_finished').length === 1, { label: 'live fight_finished' });
    const finished = liveOf(stream, 'fight_finished')[0];
    assert.equal(finished.data.brute.status, 'idle');
    assert.equal(finished.data.brute.lastResult.replayId, 'fight-9');
    assert.equal(finished.data.brute.lastResult.replaySaved, true);
    stream.close();

    // /api/live devuelve el estado derivado de los mismos eventos.
    const live = await apiCall(panel, '/api/live', { cookie });
    assert.equal(live.status, 200);
    assert.equal(live.json.ok, true);
    const brute = live.json.brutes.find((b) => b.name === 'Brutus');
    assert.equal(brute.lastResult.outcome, 'win');
    assert.equal(brute.lastResult.xpWon, 5);
    assert.ok(brute.timeline.some((entry) => entry.type === 'fight_finished'));
    assert.equal(live.json.activeRun.runId, RUN);
    assert.equal(live.text.includes(TOKEN), false);
  });

  await t.test('reconexión con Last-Event-ID: solo eventos perdidos; si no cubre, snapshot', async () => {
    // 1ª conexión: obtiene el snapshot (incluye los eventos ya ingeridos), se corta.
    const first = await openStream(panel, { cookie });
    await first.waitFor((s) => s.events.some((e) => e.event === 'snapshot'), { label: 'snapshot inicial' });
    const lastId = Number(first.events.find((e) => e.event === 'snapshot').id);
    assert.ok(Number.isInteger(lastId) && lastId >= 1);
    first.close();
    await sleep(250);

    // Mientras está desconectado llegan dos eventos más.
    appendFileSync(
      panel.eventsFile,
      eventLine({ type: 'brute_started', brute: 'Brutus', data: { phase: 'daily', level: 3, fightsLeft: 1 } }),
    );
    appendFileSync(panel.eventsFile, eventLine({ type: 'tournament_started', brute: 'Brutus', data: { planned: false } }));
    await waitFor(
      async () => {
        const live = await apiCall(panel, '/api/live', { cookie });
        return live.json?.brutes?.find((b) => b.name === 'Brutus')?.status === 'tournament';
      },
      { label: 'eventos en disco ingeridos' },
    );

    // Reconexión con cabecera Last-Event-ID: sin snapshot, solo lo perdido.
    const resumed = await openStream(panel, { cookie, lastEventId: lastId });
    t.after(() => resumed.close());
    await resumed.waitFor((s) => s.events.some((e) => e.event === 'hello') && liveOf(s, 'tournament_started').length === 1, {
      label: 'replay tras Last-Event-ID',
    });
    assert.equal(
      resumed.events.some((e) => e.event === 'snapshot'),
      false,
      'no reenvía snapshot si puede reanudar',
    );
    assert.equal(liveOf(resumed, 'hello').length, 0);
    assert.equal(liveOf(resumed, 'run_started').length, 0, 'no reenvía eventos anteriores a Last-Event-ID');
    assert.equal(liveOf(resumed, 'brute_started').length, 1);
    assert.equal(liveOf(resumed, 'tournament_started').length, 1);
    const ids = resumed.events.filter((e) => e.event === 'live').map((e) => Number(e.id));
    assert.deepEqual(ids, [lastId + 1, lastId + 2]);
    assert.equal(Number(resumed.events.find((e) => e.event === 'live').data.event.seq), lastId + 1);

    // Un nuevo evento en vivo sigue llegando a la conexión reanudada.
    appendFileSync(panel.eventsFile, eventLine({ type: 'tournament_registered', brute: 'Brutus', data: { outcome: 'registered' } }));
    await resumed.waitFor((s) => liveOf(s, 'tournament_registered').length === 1, { label: 'live tras reanudar' });
    resumed.close();

    // Last-Event-ID por query.
    await sleep(250);
    const byQuery = await openStream(panel, { cookie, query: `lastEventId=${lastId + 2}` });
    t.after(() => byQuery.close());
    await byQuery.waitFor((s) => liveOf(s, 'tournament_registered').length === 1, { label: 'replay por query' });
    assert.equal(
      byQuery.events.some((e) => e.event === 'snapshot'),
      false,
    );
    assert.equal(liveOf(byQuery, 'brute_started').length, 0, 'la query reanuda desde el id indicado');
    byQuery.close();
    await sleep(250);

    // Un Last-Event-ID imposible (futuro, el buffer no lo cubre) → snapshot completo.
    const future = await openStream(panel, { cookie, lastEventId: 999_999 });
    t.after(() => future.close());
    await future.waitFor((s) => s.events.some((e) => e.event === 'snapshot'), { label: 'snapshot con Last-Event-ID futuro' });
    assert.equal(
      future.events.some((e) => e.event === 'live'),
      false,
    );
    future.close();
    await sleep(250);
  });

  await t.test('límite de clientes SSE: 429 too_many_connections', async () => {
    const a = await openStream(panel, { cookie });
    const b = await openStream(panel, { cookie });
    t.after(() => a.close());
    t.after(() => b.close());
    await a.waitFor((s) => s.events.some((e) => e.event === 'snapshot'), { label: 'cliente A' });
    await b.waitFor((s) => s.events.some((e) => e.event === 'snapshot'), { label: 'cliente B' });
    const third = await fetch(`${panel.base}/api/stream`, { headers: { Accept: 'text/event-stream', Cookie: cookie } });
    assert.equal(third.status, 429);
    const body = await third.json();
    assert.equal(body.error, 'too_many_connections');
    assert.equal(JSON.stringify(body).includes(panel.dir), false);
    a.close();
    b.close();
    // Al cerrar los clientes, el cupo se libera.
    await sleep(300);
    const again = await openStream(panel, { cookie });
    t.after(() => again.close());
    assert.equal(again.status, 200);
    await again.waitFor((s) => s.events.some((e) => e.event === 'snapshot'), { label: 'cupo liberado' });
    again.close();
  });

  await t.test('API de peleas: filtros, paginación, detalle con replay, siteUrl y validación Zod', async () => {
    const meta = { brute: 'BrutoAnon', opponent: 'RivalAnon', outcome: 'win', xpWon: 4, source: 'fixture' };
    const base = compactFightFromRaw(rawFixture, meta);
    const fights = [
      { ...base, id: 'f-101', brute: 'BrutoAnon', date: '2026-12-18T10:00:00.000Z', savedAt: '2026-12-18T10:00:00.000Z', outcome: 'win' },
      { ...base, id: 'f-102', brute: 'BrutoAnon', date: '2026-12-19T10:00:00.000Z', savedAt: '2026-12-19T10:00:00.000Z', outcome: 'loss' },
      { ...base, id: 'f-103', brute: 'OtroBruto', date: '2026-12-20T10:00:00.000Z', savedAt: '2026-12-20T10:00:00.000Z', outcome: 'win' },
    ];
    mkdirSync(panel.fightsDir, { recursive: true });
    for (const fight of fights) writeFileSync(path.join(panel.fightsDir, `${fight.id}.json`), JSON.stringify(fight));
    writeFileSync(path.join(panel.fightsDir, 'roto.json'), '{no-json');

    const list = await apiCall(panel, '/api/fights', { cookie });
    assert.equal(list.status, 200);
    assert.equal(list.json.ok, true);
    assert.equal(list.json.total, 3, 'el archivo corrupto se ignora');
    assert.deepEqual(
      list.json.items.map((item) => item.id),
      ['f-103', 'f-102', 'f-101'],
    );
    assert.equal(list.json.retention.days, 30);
    assert.equal(list.json.retention.maxMb, 50);
    assert.equal('participants' in list.json.items[0], false, 'el listado no expone participantes crudos');
    assert.equal(typeof list.json.items[0].steps, 'number', 'solo el número de pasos');
    assert.equal(list.text.includes(panel.dir), false);

    const filtered = await apiCall(panel, '/api/fights?brute=brutoanon&result=loss&from=2026-12-19&to=2026-12-19', { cookie });
    assert.deepEqual(
      filtered.json.items.map((item) => item.id),
      ['f-102'],
    );
    const paged = await apiCall(panel, '/api/fights?page=2&pageSize=2', { cookie });
    assert.equal(paged.json.pages, 2);
    assert.equal(paged.json.page, 2);
    assert.deepEqual(
      paged.json.items.map((item) => item.id),
      ['f-101'],
    );

    for (const query of ['page=0', 'pageSize=51', 'pageSize=abc', 'result=ganado', 'from=20-12-2026', 'brute=' + 'x'.repeat(61)]) {
      const bad = await apiCall(panel, `/api/fights?${query}`, { cookie });
      assert.equal(bad.status, 400, `query inválida: ${query}`);
      assert.equal(bad.json.error, 'invalid_query');
    }

    const detail = await apiCall(panel, '/api/fights/f-101', { cookie });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.ok, true);
    assert.equal(detail.json.fight.id, 'f-101');
    assert.equal(detail.json.fight.steps.length, 11);
    assert.equal(detail.json.replay.frames.length, 11);
    assert.deepEqual(
      detail.json.replay.fighters.map((f) => f.side),
      ['L', 'R'],
    );
    assert.equal(detail.json.replay.winner, 'L');
    assert.equal(detail.json.siteUrl, 'https://mybrute.eternaltwin.org/BrutoAnon/fight/f-101');

    assert.equal((await apiCall(panel, '/api/fights/no-existe', { cookie })).status, 404);
    assert.equal((await apiCall(panel, '/api/fights/roto', { cookie })).status, 404);
    assert.equal((await apiCall(panel, '/api/fights/bad..id', { cookie })).status, 400);
    assert.equal((await apiCall(panel, '/api/fights/' + 'a'.repeat(121), { cookie })).status, 400);
  });

  await t.test('logout cierra las conexiones SSE de esa sesión', async () => {
    await sleep(300);
    const stream = await openStream(panel, { cookie });
    t.after(() => stream.close());
    await stream.waitFor((s) => s.events.some((e) => e.event === 'snapshot'), { label: 'conexión antes de logout' });
    const res = await fetch(`${panel.base}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: panel.base,
        'X-CSRF-Token': (await apiCall(panel, '/api/auth/session', { cookie })).json.csrfToken,
      },
    });
    assert.equal(res.status, 200);
    await waitFor(() => stream.closed, { timeoutMs: 3000, label: 'cierre del stream tras logout' });
    const after = await apiCall(panel, '/api/live', { cookie });
    assert.equal(after.status, 401);
  });

  await t.test('reinicio del panel: reconstruye estado desde el final de events.jsonl', async () => {
    await panel.close();
    // Reabrir con los mismos archivos (nuevo proceso, mismo dir temporal se recrea en startPanel).
    // Para no perder los archivos, se valida el comportamiento de arranque en un panel nuevo con eventos previos.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-live-restart-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const eventsFile = path.join(dir, 'events.jsonl');
    writeFileSync(
      eventsFile,
      [
        eventLine({ type: 'run_started', brute: null, data: { mode: 'dry_run', headless: true, brutes: 0 } }),
        eventLine({ type: 'brute_started', brute: 'Brutus', data: { phase: 'daily', level: 3, fightsLeft: 2 } }),
        eventLine({
          type: 'paused',
          brute: 'Brutus',
          data: { code: 'paused_auth', message: 'Sesión caducada', reason: 'auth', scope: 'run' },
        }),
      ].join(''),
    );
    const second = await startPanel({ env: { EVENTS_FILE: eventsFile, FIGHT_REPLAY_DIR: path.join(dir, 'fights') } });
    t.after(() => second.close());
    const cookie2 = await login(second);
    const live = await apiCall(second, '/api/live', { cookie: cookie2 });
    assert.equal(live.status, 200);
    const brute = live.json.brutes.find((b) => b.name === 'Brutus');
    assert.ok(brute);
    assert.equal(brute.status, 'paused');
    assert.equal(live.json.lastEventAt !== null, true);
    assert.ok(brute.timeline.some((entry) => entry.type === 'paused'));
  });
});
