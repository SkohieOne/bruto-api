// Tests de API y seguridad del panel web: cabeceras, sesión por cookie HttpOnly,
// CSRF, bloqueo por intentos fallidos, rate limiting, rotación de token, auditoría,
// scheduler, backups, métricas y salud. Sin tocar el sitio real ni datos de producción.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'token-admin-panel-test-0123456789abcdef';
const WEBHOOK_SECRET = 'secret-path-xyz-987654321';
const WEBHOOK_URL = `https://hooks.example/${WEBHOOK_SECRET}?access_token=SUPERSECRET123`;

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

function seedState(file) {
  writeFileSync(
    file,
    JSON.stringify(
      {
        brutes: {
          Brutus: {
            name: 'Brutus',
            lastSeenAt: '2026-12-19T10:00:00.000Z',
            lastKnown: { level: 5, fightsLeft: 2, updatedAt: '2026-12-19T10:00:00.000Z' },
            days: {
              '2026-12-18': {
                date: '2026-12-18',
                fightsAttempted: 3,
                fightsCompleted: 3,
                wins: 2,
                losses: 1,
                xpGained: 12,
                tournamentAttempted: 1,
                tournamentRegistered: true,
                levelUpPending: false,
              },
            },
            totals: { fightsCompleted: 3, wins: 2, losses: 1, tournamentRegistrations: 1, levelUpsCompleted: 0 },
            levelUps: [],
          },
        },
        runs: [
          {
            runId: 'r1',
            startedAt: '2026-12-19T10:00:00.000Z',
            finishedAt: '2026-12-19T10:01:00.000Z',
            status: 'completed',
            gameDate: '2026-12-19',
            mode: { dryRun: true, headless: true },
            fightsAttempted: 2,
            fightsCompleted: 2,
            wins: 1,
            losses: 1,
            xpGained: 8,
            levelUpsCompleted: 0,
            levelUpsPaused: 0,
            tournamentsRegistered: 0,
            errors: [],
          },
        ],
        updatedAt: '2026-12-19T10:01:00.000Z',
      },
      null,
      2,
    ),
  );
}

async function startPanel(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-panel-'));
  const port = await freePort();
  const envFile = path.join(dir, '.env');
  const stateFile = path.join(dir, 'data', 'state.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  seedState(stateFile);
  writeFileSync(
    envFile,
    [
      `WEB_ADMIN_TOKEN=${TOKEN}`,
      'DRY_RUN=true',
      'LEVEL_UP_STRATEGY=manual',
      'SCHEDULE_JITTER_MAX_SECONDS=300',
      `WEBHOOK_URL=${WEBHOOK_URL}`,
      '',
    ].join('\n'),
  );
  const lockFile = path.join(dir, 'data', 'bot.lock');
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
    LOCK_FILE: lockFile,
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
    dir,
    port,
    base,
    envFile,
    stateFile,
    lockFile,
    env,
    child,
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

function cookiePair(setCookie) {
  return String(setCookie || '').split(';')[0];
}

async function call(panel, method, route, { cookie, csrf, body, headers = {} } = {}) {
  const h = { Accept: 'application/json', ...headers };
  if (cookie) h.Cookie = cookie;
  if (csrf) h['X-CSRF-Token'] = csrf;
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${panel.base}${route}`, { method, headers: h, body: payload });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function login(panel, { token = TOKEN, remember = false, headers = {} } = {}) {
  const res = await call(panel, 'POST', '/api/auth/login', { body: { token, remember }, headers });
  return res;
}

async function openSse(panel, cookie) {
  const ctrl = new AbortController();
  const res = await fetch(`${panel.base}/api/events`, {
    headers: { Cookie: cookie, Accept: 'text/event-stream' },
    signal: ctrl.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const first = await Promise.race([reader.read(), sleep(3000).then(() => null)]);
  assert.ok(first && first.done === false, 'SSE debe enviar datos iniciales');
  return {
    async waitClosed(timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return false;
        const next = await Promise.race([reader.read(), sleep(remaining).then(() => null)]);
        if (next === null) return false;
        if (next.done) return true;
      }
    },
    close() {
      ctrl.abort();
    },
  };
}

async function waitFor(check, { timeoutMs = 10_000, label = 'condición' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Tiempo agotado esperando ${label}`);
    await sleep(80);
  }
}

test('API y seguridad del panel (servidor real en entorno temporal)', async (t) => {
  const panel = await startPanel();
  t.after(() => panel.close());
  let sessionA = { cookie: '', csrf: '' };
  let sessionB = { cookie: '', csrf: '' };

  await t.test('salud pública y cabeceras de seguridad en estáticos', async () => {
    const health = await call(panel, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.service, 'labruta-web');
    assert.ok(health.json.version);

    const page = await call(panel, 'GET', '/');
    assert.equal(page.status, 200);
    const csp = page.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(csp.includes("script-src 'self' 'unsafe-inline'"), false, 'sin scripts inline');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.ok(page.headers.get('referrer-policy'));
    assert.ok(page.headers.get('permissions-policy'));
    assert.ok(page.headers.get('cross-origin-opener-policy'));
    assert.equal(page.headers.get('x-powered-by'), null);
    assert.match(page.text, /theme-init\.js/);
    assert.equal(/localStorage\.getItem\('labruta_prefs_v1'\)/.test(page.text), false, 'sin script inline de tema');

    const appJs = await call(panel, 'GET', '/app.js');
    assert.equal(appJs.status, 200);
    assert.match(appJs.headers.get('content-type') || '', /javascript/);
    for (const mod of [
      '/theme-init.js',
      '/auth-store.js',
      '/js/api.js',
      '/js/ui.js',
      '/js/charts.js',
      '/js/views/dashboard.js',
      '/js/views/accounts.js',
      '/js/views/brutes.js',
      '/js/views/runs.js',
      '/js/views/automation.js',
      '/js/views/system.js',
      '/js/views/onboarding.js',
    ]) {
      const res = await call(panel, 'GET', mod);
      assert.equal(res.status, 200, `${mod} debe servirse`);
      assert.match(res.headers.get('content-type') || '', /javascript/);
    }
    // Sin traversal ni archivos arbitrarios.
    const traversal = await call(panel, 'GET', '/js/%2e%2e/%2e%2e/package.json');
    assert.equal(traversal.status, 404);
    assert.equal((await call(panel, 'GET', '/.env')).status, 404);
    assert.equal((await call(panel, 'GET', '/package.json')).status, 404);
    const post = await call(panel, 'POST', '/');
    assert.equal(post.status, 405);
  });

  await t.test('autenticación: sin sesión 401, Origin ajeno 403, token incorrecto 401', async () => {
    assert.equal((await call(panel, 'GET', '/api/overview')).status, 401);
    assert.equal((await call(panel, 'POST', '/api/config', { body: { dryRun: true } })).status, 401);

    const badOrigin = await login(panel, { headers: { Origin: 'http://evil.example' } });
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.json.error, 'bad_origin');

    const wrong = await login(panel, { token: 'token-incorrecto' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error, 'invalid_token');
    assert.equal(wrong.json.remainingAttempts, 4);
    assert.equal(wrong.headers.get('x-csrf-token'), null);

    assert.equal((await call(panel, 'GET', '/api/events')).status, 401, '/api/events exige sesión');
    const bigBody = await fetch(`${panel.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'x'.repeat(9000) }),
    });
    assert.equal(bigBody.status, 413);
    assert.equal((await bigBody.json()).error, 'body_too_large');
    const badJson = await fetch(`${panel.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).error, 'invalid_json');
  });

  await t.test('login: cookie HttpOnly + SameSite=Strict; Recordarme añade Max-Age de 30 días', async () => {
    const resA = await login(panel, { remember: false });
    assert.equal(resA.status, 200);
    assert.equal(resA.json.ok, true);
    assert.ok(resA.json.csrfToken);
    const setA = resA.headers.get('set-cookie') || '';
    assert.match(setA, /^labruta_session=/);
    assert.match(setA, /HttpOnly/);
    assert.match(setA, /SameSite=Strict/);
    assert.match(setA, /Path=\//);
    assert.equal(setA.includes('Max-Age'), false);
    assert.equal(setA.includes('Secure'), false, 'por HTTP local sin proxy no lleva Secure');
    assert.equal(resA.text.includes(TOKEN), false, 'la respuesta no repite el token admin');
    sessionA = { cookie: cookiePair(setA), csrf: resA.json.csrfToken };

    const resB = await login(panel, { remember: true });
    assert.equal(resB.status, 200);
    const setB = resB.headers.get('set-cookie') || '';
    assert.match(setB, /Max-Age=2592000/);
    assert.match(setB, /HttpOnly/);
    assert.match(setB, /SameSite=Strict/);
    sessionB = { cookie: cookiePair(setB), csrf: resB.json.csrfToken };
    assert.notEqual(sessionA.cookie, sessionB.cookie);

    const session = await call(panel, 'GET', '/api/auth/session', { cookie: sessionA.cookie });
    assert.equal(session.status, 200);
    assert.equal(session.json.authenticated, true);
    assert.equal(session.json.remember, false);
    assert.equal(session.json.csrfToken, sessionA.csrf);
    assert.equal(session.text.includes(TOKEN), false);
    assert.equal((await call(panel, 'GET', '/api/auth/session')).json.authenticated, false);
    assert.equal((await call(panel, 'GET', '/api/auth/session', { cookie: 'labruta_session=falsa' })).json.authenticated, false);
  });

  await t.test('overview autenticado con datos, sin secretos ni tokens', async () => {
    const res = await call(panel, 'GET', '/api/overview', { cookie: sessionA.cookie });
    assert.equal(res.status, 200);
    const o = res.json;
    assert.equal(o.totals.brutes, 1);
    assert.equal(o.totals.wins, 2);
    assert.equal(o.totals.losses, 1);
    assert.equal(o.totals.fightsLeft, 2);
    assert.equal(o.totals.xpGained, 12);
    assert.equal(o.series.length, 1);
    assert.equal(o.lastRun.status, 'completed');
    assert.equal(o.settings.webhooks.webhookConfigured, true);
    assert.equal(o.settings.webhooks.webhookKind, 'generic');
    assert.equal(o.settings.levelUpStrategy, 'manual');
    assert.ok(Array.isArray(o.alerts));
    assert.ok(Array.isArray(o.recentRuns));
    assert.equal(res.text.includes(TOKEN), false, 'nunca se expone el token admin');
    assert.equal(res.text.includes(WEBHOOK_SECRET), false, 'nunca se expone la URL del webhook');
    assert.equal(res.text.includes('SUPERSECRET123'), false);
    for (const route of [
      '/api/accounts',
      '/api/brutes',
      '/api/system/health',
      '/api/audit',
      '/api/jobs',
      '/api/backups',
      '/api/logs',
      '/api/scheduler',
    ]) {
      const r = await call(panel, 'GET', route, { cookie: sessionA.cookie });
      assert.equal(r.status, 200, `${route} responde 200`);
      assert.equal(r.text.includes(WEBHOOK_SECRET), false, `${route} no filtra el webhook`);
      assert.equal(r.text.includes(TOKEN), false, `${route} no filtra el token`);
    }
  });

  await t.test('estrategia priority: única fuente de verdad (/strategies.js, /api/meta) y persistencia vía API', async () => {
    const { LEVEL_UP_STRATEGIES, STRATEGY_OR_INHERIT, LEVEL_UP_STRATEGY_META } = await import('../dist/levelup-strategies.js');
    const client = await call(panel, 'GET', '/strategies.js');
    assert.equal(client.status, 200);
    assert.match(client.headers.get('content-type') ?? '', /javascript/);
    for (const id of STRATEGY_OR_INHERIT) assert.ok(client.text.includes(`"${id}"`), `el módulo del cliente incluye ${id}`);
    assert.equal(LEVEL_UP_STRATEGIES.includes('priority'), true);
    assert.deepEqual(LEVEL_UP_STRATEGY_META.map((m) => m.id), [...STRATEGY_OR_INHERIT]);

    const meta = await call(panel, 'GET', '/api/meta', { cookie: sessionA.cookie });
    assert.equal(meta.status, 200);
    assert.deepEqual(meta.json.strategies, [...STRATEGY_OR_INHERIT]);
    assert.deepEqual(meta.json.strategyMeta.map((m) => m.id), [...STRATEGY_OR_INHERIT]);

    // Global: guardar priority, recargar y verlo reflejado (y rechazar una inventada).
    const saved = await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { levelUpStrategy: 'priority' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.settings.levelUpStrategy, 'priority');
    const overview = await call(panel, 'GET', '/api/overview', { cookie: sessionA.cookie });
    assert.equal(overview.json.settings.levelUpStrategy, 'priority');
    assert.equal(
      (await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { levelUpStrategy: 'priority-2' } })).status,
      400,
    );
    const back = await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { levelUpStrategy: 'manual' } });
    assert.equal(back.status, 200);

    // Por bruto: guardar priority, recargar el detalle y verla reflejada.
    const bruteSaved = await call(panel, 'POST', '/api/brutes/Brutus/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { levelUpStrategy: 'priority' },
    });
    assert.equal(bruteSaved.status, 200);
    assert.equal(bruteSaved.json.settings.levelUpStrategy, 'priority');
    assert.equal(bruteSaved.json.settings.effectiveStrategy, 'priority');
    const detail = await call(panel, 'GET', '/api/brutes/Brutus', { cookie: sessionA.cookie });
    assert.equal(detail.json.settings.levelUpStrategy, 'priority');
    assert.equal(detail.json.settings.effectiveStrategy, 'priority');
    const accounts = await call(panel, 'GET', '/api/accounts', { cookie: sessionA.cookie });
    const listed = accounts.json.accounts.flatMap((a) => a.brutes).find((b) => b.name === 'Brutus');
    assert.equal(listed.settings.levelUpStrategy, 'priority');
    assert.equal(listed.settings.effectiveStrategy, 'priority');
    assert.deepEqual(accounts.json.strategies, [...STRATEGY_OR_INHERIT]);
    // Restaurar para el resto de pruebas del panel.
    await call(panel, 'POST', '/api/brutes/Brutus/settings', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { levelUpStrategy: 'heuristic' } });
  });

  await t.test('CSRF: mutaciones sin token o con token ajeno → 403; con token válido → 200', async () => {
    const noToken = await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, body: { dryRun: false } });
    assert.equal(noToken.status, 403);
    assert.equal(noToken.json.error, 'csrf_failed');
    const wrong = await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionB.csrf, body: { dryRun: false } });
    assert.equal(wrong.status, 403);
    const headerOnly = await call(panel, 'POST', '/api/config', { csrf: sessionA.csrf, body: { dryRun: false } });
    assert.equal(headerOnly.status, 401);

    const ok = await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { dryRun: false } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.changed, ['DRY_RUN']);
    assert.equal(ok.json.settings.dryRun, false);
    assert.match(readFileSync(panel.envFile, 'utf8'), /DRY_RUN=false/);
    // Restaura DRY_RUN=true para no dejar el panel de test en modo real.
    const back = await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { dryRun: true } });
    assert.equal(back.status, 200);

    assert.equal(
      (await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { dryRun: 'sí' } })).status,
      400,
    );
    assert.equal(
      (await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { levelUpStrategy: 'inventada' } }))
        .status,
      400,
    );
    assert.equal(
      (await call(panel, 'POST', '/api/config', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { notifyEvents: ['no_existe'] } }))
        .status,
      400,
    );
    const jitter = await call(panel, 'POST', '/api/config', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { scheduleJitterMaxSeconds: 99999 },
    });
    assert.equal(jitter.status, 400);
    const notifies = await call(panel, 'POST', '/api/config', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { notifyEvents: ['paused_auth', 'run_completed'] },
    });
    assert.equal(notifies.status, 200);
    assert.deepEqual(notifies.json.settings.notifyEvents, ['paused_auth', 'run_completed']);
    // webhook de level-up no configurado → la estrategia webhook se rechaza.
    const webhookStrategy = await call(panel, 'POST', '/api/config', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { levelUpStrategy: 'webhook' },
    });
    assert.equal(webhookStrategy.status, 400);
    assert.equal(webhookStrategy.json.error, 'webhook_url_required');
  });

  await t.test('cuentas: crear, preferencias, límites y horario por cuenta con validación', async () => {
    const list = await call(panel, 'GET', '/api/accounts', { cookie: sessionA.cookie });
    assert.equal(list.status, 200);
    assert.equal(list.json.accounts.length, 1);
    assert.equal(list.json.accounts[0].id, 'default');
    assert.equal(list.json.accounts[0].isDefault, true);

    const created = await call(panel, 'POST', '/api/accounts', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { label: 'Cuenta Casa', id: 'casa' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.account.id, 'casa');
    assert.equal(created.json.account.excluded, false);

    const dup = await call(panel, 'POST', '/api/accounts', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { label: 'Otra', id: 'casa' },
    });
    assert.equal(dup.status, 400);
    const badId = await call(panel, 'POST', '/api/accounts', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { label: 'Mala', id: 'ID INVALIDO' },
    });
    assert.equal(badId.status, 400);
    const badLabel = await call(panel, 'POST', '/api/accounts', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { label: 'Casa\nExecStartPre=/bin/true', id: 'inyectada' },
    });
    assert.equal(badLabel.status, 400);
    assert.equal(badLabel.json.error, 'invalid_label');

    const settings = await call(panel, 'POST', '/api/accounts/casa/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: {
        levelUpStrategy: 'cheapest',
        limits: { maxActionsPerRun: 12, maxFightsPerBrutePerDay: 4, tournamentsEnabled: false },
        schedule: { enabled: true, time: '05:30', days: [1, 2, 3, 4, 5], jitterMaxSeconds: 90 },
      },
    });
    assert.equal(settings.status, 200);
    assert.equal(settings.json.account.levelUpStrategy, 'cheapest');
    assert.deepEqual(settings.json.account.limits, { maxActionsPerRun: 12, maxFightsPerBrutePerDay: 4, tournamentsEnabled: false });
    assert.deepEqual(settings.json.account.schedule, { enabled: true, time: '05:30', days: [1, 2, 3, 4, 5], jitterMaxSeconds: 90 });
    assert.equal(settings.json.scheduler.systemctl.skipped, true);
    assert.deepEqual(
      settings.json.scheduler.units.map((u) => u.unit),
      ['mybrute-bot-casa'],
    );
    assert.equal(existsSync(path.join(panel.dir, 'units', 'mybrute-bot-casa.timer')), true);
    const unitText = readFileSync(path.join(panel.dir, 'units', 'mybrute-bot-casa.service'), 'utf8');
    assert.match(unitText, /--account casa --jitter 90/);

    const badSchedule = await call(panel, 'POST', '/api/accounts/casa/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { schedule: { enabled: true, time: '25:99', days: [], jitterMaxSeconds: -5 } },
    });
    assert.equal(badSchedule.status, 400);
    assert.equal(badSchedule.json.error, 'invalid_schedule');
    const badLimits = await call(panel, 'POST', '/api/accounts/casa/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { limits: { maxActionsPerRun: 0 } },
    });
    assert.equal(badLimits.status, 400);
    assert.equal(badLimits.json.error, 'invalid_limits');

    // Creación y slots: objetivo de brutos, estrategia de compra y validaciones.
    const creationSettings = await call(panel, 'POST', '/api/accounts/casa/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { createTargetBrutes: 4, slotPurchase: 'recommend' },
    });
    assert.equal(creationSettings.status, 200);
    assert.equal(creationSettings.json.account.createTargetBrutes, 4);
    assert.equal(creationSettings.json.account.slotPurchase, 'recommend');
    const badTarget = await call(panel, 'POST', '/api/accounts/casa/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { createTargetBrutes: 0 },
    });
    assert.equal(badTarget.status, 400);
    assert.equal(badTarget.json.error, 'invalid_creation_target');
    const badSlotStrategy = await call(panel, 'POST', '/api/accounts/casa/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { slotPurchase: 'siempre' },
    });
    assert.equal(badSlotStrategy.status, 400);
    assert.equal(badSlotStrategy.json.error, 'invalid_slot_strategy');

    // Estado de creación por cuenta: reglas verificadas e historial vacío.
    const creationState = await call(panel, 'GET', '/api/accounts/casa/creation', { cookie: sessionA.cookie });
    assert.equal(creationState.status, 200);
    assert.equal(creationState.json.rules.version, 'labrute-create-2026-12-21');
    assert.equal(creationState.json.rules.name.maxLength, 16);
    assert.equal(creationState.json.rules.slot.baseCost, 500);
    assert.equal(creationState.json.rules.slot.maxSlotsKnown, false);
    assert.deepEqual(creationState.json.history, { creations: [], purchases: [] });
    assert.equal((await call(panel, 'GET', '/api/accounts/casa/creation')).status, 401, 'requiere sesión');
    assert.equal((await call(panel, 'GET', '/api/accounts/nope/creation', { cookie: sessionA.cookie })).status, 404);

    // Nombre inválido y confirmación obligatoria antes de gastar.
    const badName = await call(panel, 'POST', '/api/accounts/casa/creation/create', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { name: 'ab' },
    });
    assert.equal(badName.status, 400);
    assert.equal(badName.json.error, 'invalid_name');
    const noCsrf = await call(panel, 'POST', '/api/accounts/casa/creation/buy-slot', { cookie: sessionA.cookie, body: { confirm: true } });
    assert.equal(noCsrf.status, 403);
    const accountsPath = path.join(panel.dir, 'data', 'accounts.json');
    const accountsData = JSON.parse(readFileSync(accountsPath, 'utf8'));
    accountsData.accounts.casa.creation = {
      bruteCount: 3,
      gold: 1200,
      nextSlotCost: 500,
      slotsAvailable: 0,
      freeSlotAvailable: false,
      canCreate: true,
      canBuySlot: true,
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(accountsPath, JSON.stringify(accountsData, null, 2));
    const needConfirmCreate = await call(panel, 'POST', '/api/accounts/casa/creation/create', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { name: 'BrutoValido' },
    });
    assert.equal(needConfirmCreate.status, 409);
    assert.equal(needConfirmCreate.json.error, 'confirm_required');
    assert.equal(needConfirmCreate.json.cost, 500);
    const needConfirmBuy = await call(panel, 'POST', '/api/accounts/casa/creation/buy-slot', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: {},
    });
    assert.equal(needConfirmBuy.status, 409);
    assert.equal(needConfirmBuy.json.error, 'confirm_required');
    const badConfig = await call(panel, 'POST', '/api/config', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { slotPurchase: 'always' },
    });
    assert.equal(badConfig.status, 400);
    const okConfig = await call(panel, 'POST', '/api/config', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { slotPurchase: 'recommend', createNameTemplate: 'Gladiador-{n}', createTargetBrutes: 2 },
    });
    assert.equal(okConfig.status, 200);
    assert.equal(okConfig.json.settings.slotPurchase, 'recommend');
    assert.equal(okConfig.json.settings.createNameTemplate, 'Gladiador-{n}');
    assert.equal(okConfig.json.settings.createTargetBrutes, 2);
    const envBefore = readFileSync(panel.envFile, 'utf8');
    const badTemplate = await call(panel, 'POST', '/api/config', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { createNameTemplate: 'Bruto\nDRY_RUN=false' },
    });
    assert.equal(badTemplate.status, 400);
    assert.equal(badTemplate.json.error, 'invalid_name_template');
    const badNames = await call(panel, 'POST', '/api/config', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { createNames: ['Bruto', 'Otro\nDRY_RUN=false'] },
    });
    assert.equal(badNames.status, 400);
    assert.equal(badNames.json.error, 'invalid_names');
    assert.equal(readFileSync(panel.envFile, 'utf8'), envBefore, '.env no cambia con valores rechazados');
    assert.equal(
      (await call(panel, 'POST', '/api/accounts/casa/settings', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: {} })).status,
      400,
    );
    assert.equal(
      (
        await call(panel, 'POST', '/api/accounts/inexistente/settings', {
          cookie: sessionA.cookie,
          csrf: sessionA.csrf,
          body: { excluded: true },
        })
      ).status,
      404,
    );

    // Excluir la cuenta retira su timer.
    const excluded = await call(panel, 'POST', '/api/accounts/casa/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { excluded: true },
    });
    assert.equal(excluded.status, 200);
    assert.equal(excluded.json.account.excluded, true);
    assert.deepEqual(excluded.json.scheduler.units, []);
    assert.equal(existsSync(path.join(panel.dir, 'units', 'mybrute-bot-casa.timer')), false);

    // Preferencias de bruto.
    const brute = await call(panel, 'POST', '/api/brutes/Brutus/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { primary: true, levelUpStrategy: 'heuristic', excluded: false, accountId: 'default' },
    });
    assert.equal(brute.status, 200);
    assert.equal(brute.json.settings.primary, true);
    assert.equal(brute.json.settings.effectiveStrategy, 'heuristic');
    assert.equal(
      (await call(panel, 'POST', '/api/brutes/Brutus/settings', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { primary: 'sí' } }))
        .status,
      400,
    );
    const unknownBrute = await call(panel, 'POST', '/api/brutes/NoExiste/settings', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { primary: true },
    });
    assert.equal(unknownBrute.status, 404);
    assert.equal(unknownBrute.json.error, 'brute_not_found');
    assert.equal(
      (
        await call(panel, 'POST', '/api/brutes/Brutus/settings', {
          cookie: sessionA.cookie,
          csrf: sessionA.csrf,
          body: { levelUpStrategy: 'rara' },
        })
      ).status,
      400,
    );

    const bruteDetail = await call(panel, 'GET', '/api/brutes/Brutus', { cookie: sessionA.cookie });
    assert.equal(bruteDetail.status, 200);
    assert.equal(bruteDetail.json.brute.name, 'Brutus');
    assert.equal(bruteDetail.json.brute.fights.length, 0);
    assert.equal(bruteDetail.json.settings.primary, true);
    assert.equal((await call(panel, 'GET', '/api/brutes/NoExiste', { cookie: sessionA.cookie })).status, 404);

    // El default no se puede borrar.
    const delDefault = await call(panel, 'DELETE', '/api/accounts/default', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(delDefault.status, 400);
    assert.equal(delDefault.json.error, 'protected_account');
    // Borrar una cuenta creada sí se puede.
    const created2 = await call(panel, 'POST', '/api/accounts', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { label: 'Temporal', id: 'temp' },
    });
    assert.equal(created2.status, 201);
    const delTemp = await call(panel, 'DELETE', '/api/accounts/temp', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(delTemp.status, 200);
    assert.equal((await call(panel, 'DELETE', '/api/accounts/temp', { cookie: sessionA.cookie, csrf: sessionA.csrf })).status, 404);
  });

  await t.test('scheduler global: activar escribe units, desactivar las retira', async () => {
    const bad = await call(panel, 'POST', '/api/scheduler', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { enabled: true, time: '99:99', days: [1], jitterMaxSeconds: 10 },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'invalid_schedule');
    const noDays = await call(panel, 'POST', '/api/scheduler', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { enabled: true, time: '03:00', days: [], jitterMaxSeconds: 10 },
    });
    assert.equal(noDays.status, 400);

    const on = await call(panel, 'POST', '/api/scheduler', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { enabled: true, time: '03:15', days: [1, 3, 5], jitterMaxSeconds: 60 },
    });
    assert.equal(on.status, 200);
    assert.equal(on.json.ok, true);
    assert.deepEqual(on.json.schedule, { enabled: true, time: '03:15', days: [1, 3, 5], jitterMaxSeconds: 60 });
    assert.deepEqual(
      on.json.result.units.map((u) => u.unit),
      ['mybrute-bot'],
    );
    assert.equal(on.json.result.units[0].nextRun, 'Mon,Wed,Fri *-*-* 03:15:00 UTC');
    assert.match(readFileSync(path.join(panel.dir, 'units', 'mybrute-bot.timer'), 'utf8'), /OnCalendar=Mon,Wed,Fri \*-\*-\* 03:15:00 UTC/);
    assert.match(readFileSync(panel.envFile, 'utf8'), /SCHEDULE_JITTER_MAX_SECONDS=60/);

    const status = await call(panel, 'GET', '/api/scheduler', { cookie: sessionA.cookie });
    assert.equal(status.status, 200);
    assert.equal(status.json.schedule.enabled, true);
    assert.equal(status.json.userTimer.installed, false);
    assert.equal(status.json.unitDir, path.join(panel.dir, 'units'));
    assert.equal(
      status.json.accounts.some((a) => a.id === 'casa'),
      true,
    );

    const off = await call(panel, 'POST', '/api/scheduler', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { enabled: false, time: '03:15', days: [1, 3, 5], jitterMaxSeconds: 60 },
    });
    assert.equal(off.status, 200);
    assert.deepEqual(off.json.result.units, []);
    assert.equal(existsSync(path.join(panel.dir, 'units', 'mybrute-bot.timer')), false);
  });

  await t.test('backups: se encolan, se ejecutan y aparecen en /api/backups; trabajos e historial', async () => {
    const queued = await call(panel, 'POST', '/api/backup', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(queued.status, 202);
    const jobId = queued.json.job.id;
    const done = await waitFor(
      async () => {
        const jobs = await call(panel, 'GET', '/api/jobs', { cookie: sessionA.cookie });
        const job = jobs.json.jobs.find((j) => j.id === jobId);
        return job && job.finishedAt ? { job, view: jobs.json } : null;
      },
      { label: 'backup completado' },
    );
    assert.equal(done.job.status, 'succeeded', `el backup debe completarse: ${JSON.stringify(done.job)}`);
    assert.equal(done.job.kind, 'backup');
    assert.ok(done.job.summary && Array.isArray(done.job.summary.files));
    assert.equal(done.view.active, null);
    assert.equal(done.view.pending, 0);
    assert.equal(done.view.maxRetries, 2);
    const backups = await call(panel, 'GET', '/api/backups', { cookie: sessionA.cookie });
    assert.equal(backups.status, 200);
    assert.equal(backups.json.backups.length >= 1, true);
    assert.equal(backups.json.retention, 3);
    assert.equal(backups.json.backups[0].files.length >= 1, true);

    const retryMissing = await call(panel, 'POST', '/api/jobs/no-existe/retry', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(retryMissing.status, 404);
    const retrySucceeded = await call(panel, 'POST', `/api/jobs/${encodeURIComponent(jobId)}/retry`, {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
    });
    assert.equal(retrySucceeded.status, 409);
    assert.equal(retrySucceeded.json.error, 'job_not_retryable');
    const badRun = await call(panel, 'POST', '/api/run', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { mode: 'inventado' } });
    assert.equal(badRun.status, 400);
    const unconfirmedRun = await call(panel, 'POST', '/api/run', {
      cookie: sessionA.cookie,
      csrf: sessionA.csrf,
      body: { mode: 'run' },
    });
    assert.equal(unconfirmedRun.status, 409);
    assert.equal(unconfirmedRun.json.error, 'confirm_required');
  });

  await t.test('lock activo: overview lo refleja y bloquea ejecuciones/sync/backup sin lanzar el bot', async () => {
    writeFileSync(panel.lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    const o = await call(panel, 'GET', '/api/overview', { cookie: sessionA.cookie });
    assert.equal(o.json.lock.active, true);
    assert.equal(o.json.lock.stale, false);
    assert.equal(o.json.lock.pid, process.pid);
    assert.equal(o.json.job.active, null);

    const run = await call(panel, 'POST', '/api/run', { cookie: sessionA.cookie, csrf: sessionA.csrf, body: { mode: 'dry-run' } });
    assert.equal(run.status, 409);
    assert.equal(run.json.error, 'bot_busy');
    const backup = await call(panel, 'POST', '/api/backup', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(backup.status, 409);
    const sync = await call(panel, 'POST', '/api/accounts/default/sync', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(sync.status, 409);
    assert.equal(sync.json.error, 'bot_busy');
    const loginStart = await call(panel, 'POST', '/api/accounts/default/login/start', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(loginStart.status, 409);
    assert.equal(loginStart.json.error, 'bot_busy');

    unlinkSync(panel.lockFile);
    const free = await call(panel, 'GET', '/api/overview', { cookie: sessionA.cookie });
    assert.equal(free.json.lock.active, false);
    assert.equal(free.json.lock.stale, false);
  });

  await t.test('métricas Prometheus: 401 sin auth, 200 con cookie y con Bearer', async () => {
    assert.equal((await call(panel, 'GET', '/metrics')).status, 401);
    assert.equal((await call(panel, 'GET', '/metrics', { headers: { Authorization: 'Bearer incorrecto' } })).status, 401);
    const withCookie = await call(panel, 'GET', '/metrics', { cookie: sessionA.cookie });
    assert.equal(withCookie.status, 200);
    assert.match(withCookie.headers.get('content-type') || '', /text\/plain/);
    assert.match(withCookie.text, /^labruta_up 1$/m);
    assert.match(withCookie.text, /^labruta_brutes 1$/m);
    assert.match(withCookie.text, /^labruta_fights_total 3$/m);
    assert.match(withCookie.text, /^labruta_wins_total 2$/m);
    assert.match(withCookie.text, /^labruta_sessions_active 2$/m);
    assert.match(withCookie.text, /labruta_accounts\{state="unknown"\} 1/);
    assert.equal(withCookie.text.includes(TOKEN), false);
    const withBearer = await call(panel, 'GET', '/metrics', { headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(withBearer.status, 200);
    assert.match(withBearer.text, /^labruta_up 1$/m);
  });

  await t.test('auditoría: quién/cuándo/qué, con acciones registradas y sin secretos', async () => {
    const res = await call(panel, 'GET', '/api/audit?limit=200', { cookie: sessionA.cookie });
    assert.equal(res.status, 200);
    assert.ok(res.json.total >= 8);
    const actions = new Set(res.json.entries.map((e) => e.action));
    for (const action of [
      'auth.login',
      'auth.csrf',
      'config.update',
      'account.create',
      'account.update',
      'account.delete',
      'brute.update',
      'scheduler.apply',
      'backup.create',
      'job.retry',
    ]) {
      assert.equal(actions.has(action), true, `falta la acción ${action} en auditoría`);
    }
    const entry = res.json.entries.find((e) => e.action === 'auth.login');
    assert.ok(entry.ts && entry.actor && entry.ip);
    assert.equal(entry.actor.startsWith('session:'), true);
    assert.equal(entry.ip, '127.0.0.1');
    const filtered = await call(panel, 'GET', '/api/audit?action=auth.csrf', { cookie: sessionA.cookie });
    assert.equal(
      filtered.json.entries.every((e) => e.action === 'auth.csrf'),
      true,
    );
    assert.equal(
      filtered.json.entries.some((e) => e.result === 'denied'),
      true,
    );
    assert.equal(res.text.includes(TOKEN), false);
    assert.equal(res.text.includes(WEBHOOK_SECRET), false);
    assert.equal(/labruta_session=/.test(res.text), false);
  });

  await t.test('salud del sistema: versión, memoria, disco, lock, sesiones, scheduler y archivos', async () => {
    const res = await call(panel, 'GET', '/api/system/health', { cookie: sessionA.cookie });
    assert.equal(res.status, 200);
    const h = res.json;
    assert.ok(h.version);
    assert.equal(h.node, process.version);
    assert.ok(h.memory.totalBytes > 0);
    assert.ok(typeof h.memory.usedPct === 'number');
    assert.ok(h.disk.totalBytes >= 0);
    assert.ok(Array.isArray(h.dataFiles));
    assert.deepEqual(
      h.dataFiles.map((f) => f.name).sort(),
      ['.env', 'accounts.json', 'audit.jsonl', 'jobs.json', 'schedule.json', 'state.json'].sort(),
    );
    assert.equal(h.dataFiles.find((f) => f.name === '.env').exists, true);
    assert.equal(h.lock.active, false);
    assert.equal(h.job.active, null);
    assert.equal(h.sessions.active, 2);
    assert.equal(h.login, null);
    assert.ok(h.scheduler && h.scheduler.schedule);
    assert.ok(h.backupsCount >= 1);
    assert.ok(h.lastBackup);
    assert.ok(h.accounts.some((a) => a.id === 'default'));
    assert.equal(res.text.includes(WEBHOOK_SECRET), false);
    assert.equal(res.text.includes(TOKEN), false);
  });

  await t.test('logout exige CSRF, limpia la cookie y la sesión deja de valer', async () => {
    const sse = await openSse(panel, sessionB.cookie);
    const noCsrf = await call(panel, 'POST', '/api/auth/logout', { cookie: sessionB.cookie });
    assert.equal(noCsrf.status, 403);
    assert.equal(await sse.waitClosed(300), false, 'el SSE sigue abierto si falta CSRF');
    const out = await call(panel, 'POST', '/api/auth/logout', { cookie: sessionB.cookie, csrf: sessionB.csrf });
    assert.equal(out.status, 200);
    assert.equal(await sse.waitClosed(), true, 'el SSE se cierra al cerrar sesión');
    assert.match(out.headers.get('set-cookie') || '', /Max-Age=0/);
    assert.equal((await call(panel, 'GET', '/api/overview', { cookie: sessionB.cookie })).status, 401);
    assert.equal((await call(panel, 'GET', '/api/auth/session', { cookie: sessionB.cookie })).json.authenticated, false);
  });

  await t.test('rotación del token admin: invalida las demás sesiones, regenera cookie/CSRF y actualiza .env', async () => {
    const second = await login(panel, { remember: false });
    assert.equal(second.status, 200);
    const other = { cookie: cookiePair(second.headers.get('set-cookie')), csrf: second.json.csrfToken };
    const sse = await openSse(panel, other.cookie);

    const rotated = await call(panel, 'POST', '/api/auth/rotate-token', { cookie: sessionA.cookie, csrf: sessionA.csrf });
    assert.equal(rotated.status, 200);
    assert.equal(await sse.waitClosed(), true, 'el SSE de una sesión antigua se cierra al rotar el token');
    assert.equal(rotated.json.ok, true);
    const newToken = rotated.json.token;
    assert.equal(typeof newToken, 'string');
    assert.ok(newToken.length >= 32);
    assert.notEqual(newToken, TOKEN);
    assert.notEqual(rotated.json.csrfToken, sessionA.csrf);
    const setCookie = rotated.headers.get('set-cookie') || '';
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const newCookie = cookiePair(setCookie);
    assert.notEqual(newCookie, sessionA.cookie);

    // .env actualizado con el token nuevo; el archivo no se sirve por HTTP.
    const envText = readFileSync(panel.envFile, 'utf8');
    assert.match(envText, new RegExp(`WEB_ADMIN_TOKEN=${newToken}`));
    assert.equal(envText.includes(TOKEN), false);

    // La sesión antigua (cookie vieja) deja de valer; la de la otra persona también.
    assert.equal((await call(panel, 'GET', '/api/overview', { cookie: sessionA.cookie })).status, 401);
    assert.equal((await call(panel, 'GET', '/api/overview', { cookie: other.cookie })).status, 401);
    // La sesión rotada funciona con cookie y CSRF nuevos...
    const fresh = await call(panel, 'POST', '/api/config', {
      cookie: newCookie,
      csrf: rotated.json.csrfToken,
      body: { scheduleJitterMaxSeconds: 300 },
    });
    assert.equal(fresh.status, 200);
    // ...pero no con el CSRF viejo.
    assert.equal(
      (await call(panel, 'POST', '/api/config', { cookie: newCookie, csrf: sessionA.csrf, body: { scheduleJitterMaxSeconds: 300 } }))
        .status,
      403,
    );

    // Token viejo → 401; token nuevo → 200.
    const oldLogin = await login(panel, { token: TOKEN });
    assert.equal(oldLogin.status, 401);
    const newLogin = await login(panel, { token: newToken, remember: false });
    assert.equal(newLogin.status, 200);

    const audit = await call(panel, 'GET', '/api/audit?action=auth.rotate_token', { cookie: newCookie });
    assert.equal(audit.status, 200);
    assert.equal(audit.json.entries.length >= 1, true);
    assert.equal(audit.text.includes(newToken), false, 'la auditoría no guarda el token nuevo');
    assert.equal(audit.text.includes(TOKEN), false);
  });
});

test('rate limiting de operaciones pesadas y bloqueo temporal por intentos fallidos', async (t) => {
  const panel = await startPanel();
  t.after(() => panel.close());

  await t.test('las mutaciones pesadas se limitan por sesión (40/min) con 429 y Retry-After', async () => {
    const res = await login(panel, { remember: false });
    assert.equal(res.status, 200);
    const cookie = cookiePair(res.headers.get('set-cookie'));
    const csrf = res.json.csrfToken;
    for (let i = 0; i < 40; i += 1) {
      const r = await call(panel, 'POST', '/api/scheduler', {
        cookie,
        csrf,
        body: { enabled: false, time: '03:15', days: [1], jitterMaxSeconds: 60 },
      });
      assert.equal(r.status, 200, `petición ${i + 1} debe permitirse`);
    }
    const blocked = await call(panel, 'POST', '/api/scheduler', {
      cookie,
      csrf,
      body: { enabled: false, time: '03:15', days: [1], jitterMaxSeconds: 60 },
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.error, 'rate_limited');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    // Una lectura normal sigue funcionando.
    assert.equal((await call(panel, 'GET', '/api/overview', { cookie })).status, 200);
  });

  await t.test('5 intentos fallidos bloquean la IP 15 minutos (también con el token correcto)', async () => {
    for (let i = 1; i <= 4; i += 1) {
      const r = await login(panel, { token: `malo-${i}` });
      assert.equal(r.status, 401, `intento ${i}`);
      assert.equal(r.json.remainingAttempts, 5 - i);
    }
    const fifth = await login(panel, { token: 'malo-5' });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.json.error, 'locked');
    assert.equal(fifth.json.retryAfterSeconds, 900);
    assert.equal(fifth.headers.get('retry-after'), '900');

    const correctWhileLocked = await login(panel, { token: TOKEN });
    assert.equal(correctWhileLocked.status, 429);
    assert.equal(correctWhileLocked.json.error, 'locked');
    // El login bloqueado tampoco crea sesión.
    assert.equal(correctWhileLocked.headers.get('set-cookie'), null);
  });
});
