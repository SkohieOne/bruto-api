// E2E del panel con Playwright contra un entorno temporal y el sitio simulado local.
// Cubre: login/logout/Recordarme, sync, level-up, ejecución (DRY_RUN), lock, login
// guiado por capturas, onboarding, tema, vista móvil, auditoría y rotación de token.
// Nunca contacta el sitio real ni ejecuta combates reales (BASE_URL = mock local).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startMockSite } from '../helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOKEN = 'token-admin-e2e-0123456789abcdef0123456789';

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

async function waitFor(check, { timeoutMs = 15_000, intervalMs = 100, label = 'condición' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Tiempo agotado esperando: ${label}`);
    await sleep(intervalMs);
  }
}

async function openDensitySection(page, toggleId) {
  const button = page.locator(`#${toggleId}`);
  await button.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  await page.waitForFunction((id) => document.getElementById(id)?.getAttribute('aria-expanded') === 'true', toggleId, {
    timeout: 5000,
  });
  const panelId = await button.getAttribute('aria-controls');
  await page.locator(`#${panelId}`).waitFor({ state: 'visible', timeout: 5000 });
}

function seedState(file) {
  // Estado válido según botStateSchema (StateStore.load lo conserva al sincronizar; si no, lo reinicia).
  const yesterday = new Date(Date.now() - 86_400_000);
  const date = yesterday.toISOString().slice(0, 10);
  const iso = (offsetMinutes) => new Date(yesterday.getTime() + offsetMinutes * 60_000).toISOString();
  const lastKnown = { level: 7, xp: null, fightsLeft: 1, wins: 1, losses: 1, updatedAt: iso(0) };
  writeFileSync(
    file,
    JSON.stringify(
      {
        schemaVersion: 1,
        createdAt: iso(-180),
        updatedAt: iso(0),
        brutes: {
          BrutoUno: {
            id: 'brutouno',
            name: 'BrutoUno',
            firstSeenAt: iso(-180),
            lastSeenAt: iso(0),
            lastKnown,
            days: {
              [date]: {
                date,
                fightsAttempted: 2,
                fightsCompleted: 2,
                fightsFailed: 0,
                wins: 1,
                losses: 1,
                xpGained: 9,
                tournamentAttempted: 1,
                tournamentFailed: 0,
                tournamentRegistered: true,
                tournamentRegisteredAt: iso(-30),
                levelUpPending: false,
                updatedAt: iso(0),
              },
            },
            totals: { fightsCompleted: 2, wins: 1, losses: 1, tournamentRegistrations: 1, levelUpsCompleted: 2 },
            levelUps: [
              {
                at: iso(-60),
                date,
                strategy: 'manual',
                source: 'web',
                confirmedBy: 'ui',
                choiceId: null,
                choiceLabel: '+1 en Velocidad',
                choiceType: 'agility',
                previousLevel: 5,
                newLevel: 6,
                unlockedFights: 1,
              },
              {
                at: iso(-30),
                date,
                strategy: 'manual',
                source: 'web',
                confirmedBy: 'ui',
                choiceId: null,
                choiceLabel: '+1 en Fuerza',
                choiceType: 'strength',
                previousLevel: 6,
                newLevel: 7,
                unlockedFights: 1,
              },
            ],
            fights: [
              { at: iso(-20), date, fightId: 'fight-seed-1', opponent: 'RivalUno', outcome: 'win', xpWon: 5 },
              { at: iso(-10), date, fightId: 'fight-seed-2', opponent: 'RivalDos', outcome: 'loss', xpWon: 4 },
            ],
            lastRunId: 'seed-run',
          },
        },
        runs: [
          {
            runId: 'seed-run',
            startedAt: iso(-65),
            finishedAt: iso(-62),
            status: 'completed',
            gameDate: date,
            mode: { dryRun: false, headless: true },
            bruteFilter: null,
            brutesDiscovered: 1,
            brutesSelected: 1,
            brutesProcessed: 1,
            brutesSkipped: 0,
            brutesFailed: 0,
            fightsAttempted: 2,
            fightsCompleted: 2,
            fightsFailed: 0,
            fightsSkipped: 0,
            fightsPlanned: 0,
            wins: 1,
            losses: 1,
            xpGained: 9,
            levelUpsCompleted: 1,
            levelUpsPlanned: 0,
            levelUpsPaused: 0,
            levelUpsFailed: 0,
            tournamentsAttempted: 1,
            tournamentsRegistered: 1,
            tournamentsSkipped: 0,
            tournamentsFailed: 0,
            tournamentsPlanned: 0,
            actionsExecuted: 3,
            actionsSimulated: 0,
            actionsLimitReached: false,
            details: [],
            errors: [],
            notificationEvents: [],
          },
        ],
      },
      null,
      2,
    ),
  );
  return date;
}

async function startPanel({ mockUrl, autoSync = false, syncTtlSeconds = 600 }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-e2e-'));
  const port = await freePort();
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'state.json');
  const gameDate = seedState(stateFile);
  const envFile = path.join(dir, '.env');
  writeFileSync(
    envFile,
    [
      `WEB_ADMIN_TOKEN=${TOKEN}`,
      `BASE_URL=${mockUrl}`,
      'DRY_RUN=true',
      'LEVEL_UP_STRATEGY=manual',
      'HEADLESS=true',
      'SCHEDULE_JITTER_MAX_SECONDS=300',
      `AUTO_SYNC=${autoSync ? 'true' : 'false'}`,
      `SYNC_TTL_SECONDS=${syncTtlSeconds}`,
      'SYNC_MIN_INTERVAL_SECONDS=1',
      '',
    ].join('\n'),
  );
  const lockFile = path.join(dataDir, 'bot.lock');
  const env = {
    ...process.env,
    LABRUTA_ENV_FILE: envFile,
    WEB_ADMIN_TOKEN: TOKEN,
    WEB_HOST: '127.0.0.1',
    WEB_PORT: String(port),
    WEB_TLS_ENABLED: 'false',
    BASE_URL: mockUrl,
    STATE_FILE: stateFile,
    ACCOUNTS_FILE: path.join(dataDir, 'accounts.json'),
    USER_DATA_DIR: path.join(dir, 'profile'),
    LOCK_FILE: lockFile,
    LOG_DIR: path.join(dir, 'logs'),
    JOBS_FILE: path.join(dataDir, 'jobs.json'),
    AUDIT_FILE: path.join(dataDir, 'audit.jsonl'),
    SCHEDULER_FILE: path.join(dataDir, 'schedule.json'),
    BACKUP_DIR: path.join(dir, 'backups'),
    BACKUP_KEEP: '3',
    SCHEDULER_CTL: 'off',
    SCHEDULER_UNIT_DIR: path.join(dir, 'units'),
    AUTO_SYNC: autoSync ? 'true' : 'false',
    SYNC_TTL_SECONDS: String(syncTtlSeconds),
    SYNC_MIN_INTERVAL_SECONDS: '1',
    DRY_RUN: 'true',
    HEADLESS: 'true',
    LEVEL_UP_STRATEGY: 'manual',
    GAME_TIMEZONE: 'UTC',
    CREDENTIAL_KEY: 'c'.repeat(64),
    TIME_WINDOW_START: '00:00',
    TIME_WINDOW_END: '23:59',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    MAX_ACTIONS_PER_RUN: '10',
    MAX_FIGHTS_PER_BRUTE_PER_DAY: '2',
    LOG_LEVEL: 'info',
    FIGHT_REPLAY_DIR: path.join(dataDir, 'fights'),
    REPLAY_QUEUE_FILE: path.join(dataDir, 'replays.json'),
    FIGHT_VIDEO_ENABLED: 'true',
    REPLAY_AUTO: 'true',
    REPLAY_WIDTH: '640',
    REPLAY_HEIGHT: '384',
    REPLAY_FPS: '15',
    REPLAY_BITRATE_KBPS: '600',
    REPLAY_TIMEOUT_MS: '5000',
    REPLAY_MAX_DURATION_MS: '15000',
    REPLAY_SETTLE_MS: '500',
    REPLAY_MAX_RETRIES: '0',
    REPLAY_RETRY_DELAY_MS: '100',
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
      // Arrancando.
    }
    if (Date.now() > deadline) throw new Error(`El panel no arrancó a tiempo:\n${output}`);
    await sleep(80);
  }
  return {
    dir,
    base,
    envFile,
    stateFile,
    lockFile,
    gameDate,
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

test('E2E del panel La Bruta (Playwright + mock local)', { timeout: 360_000 }, async (t) => {
  const mock = await startMockSite({
    auth: 'ok',
    brutes: { Brutus: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: true, tournament: 'none' } },
    unlockFights: 1,
    gold: 1200,
    bruteLimit: 1,
    fightAnimationMs: 1200,
  });
  const panel = await startPanel({ mockUrl: mock.url });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-ES' });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  t.after(async () => {
    await browser.close().catch(() => undefined);
    await panel.close();
    await mock.close();
  });

  const expectNoPageErrors = () => {
    assert.deepEqual(pageErrors, [], `errores JavaScript en la página: ${pageErrors.join(' | ')}`);
  };

  // Capturas opcionales para documentación: E2E_SCREENSHOTS=<directorio> npm run test:e2e
  const shotsDir = process.env.E2E_SCREENSHOTS;
  const shot = async (name) => {
    if (!shotsDir) return;
    mkdirSync(shotsDir, { recursive: true });
    // Vuelve arriba para que cabecera y barra lateral (fijas) salgan en su sitio en la captura completa.
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await page.screenshot({ path: path.join(shotsDir, name), fullPage: true });
  };
  const clearToasts = () =>
    page.evaluate(() => {
      document.querySelectorAll('#toast-container .toast').forEach((el) => el.remove());
    });

  async function confirmModal(buttonName) {
    const modal = page.locator('#modal:not([hidden])');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    await modal.getByRole('button', { name: buttonName, exact: true }).click();
  }

  async function loginUi(token, { remember = false } = {}) {
    await page.locator('#login-view').waitFor({ state: 'visible' });
    await page.locator('#login-token').fill(token);
    const box = page.locator('#login-remember');
    if (remember) await box.check();
    else await box.uncheck();
    await page.locator('#login-submit').click();
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 8000 });
    // Los tests heredados recorren todas las pestañas y opciones: trabajar en modo Avanzado.
    await page.waitForFunction(() => Boolean(document.body.dataset.uiMode), null, { timeout: 8000 });
    if ((await page.evaluate(() => document.body.dataset.uiMode)) !== 'advanced') {
      await page.locator('#mode-toggle [data-mode="advanced"]').click();
      await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced', null, { timeout: 5000 });
    }
  }

  await t.test('login: validación, token incorrecto, Recordarme (cookie 30 días) y logout', async () => {
    await page.goto(panel.base, { waitUntil: 'domcontentloaded' });
    await page.locator('#login-view').waitFor({ state: 'visible' });
    await sleep(300);
    await shot('00-login.png');
    assert.equal(await page.locator('#app-view').isVisible(), false);
    await page.locator('#login-token').fill('   ');
    await page.locator('#login-submit').click();
    await page.locator('#login-error').waitFor({ state: 'visible' });
    assert.match(await page.locator('#login-error').innerText(), /Introduce el token/);

    await page.locator('#login-token').fill('token-incorrecto');
    await page.locator('#login-submit').click();
    await page.waitForFunction(() => /Token inválido/.test(document.getElementById('login-error')?.textContent || ''), null, {
      timeout: 5000,
    });
    assert.match(await page.locator('#login-error').innerText(), /intento/);

    await loginUi(TOKEN, { remember: true });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForFunction(() => document.getElementById('page-title')?.textContent === 'Inicio');
    await page.locator('#dash-stats .stat').first().waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await page.locator('#dash-stats .stat').count(), 5, 'KPIs de hoy: 5');
    const kpiText = (await page.locator('#dash-stats').innerText()).toLowerCase();
    for (const label of ['combates hoy', 'victorias hoy', 'derrotas hoy', 'xp hoy', 'combates restantes']) {
      assert.ok(kpiText.includes(label), `KPI ${label}`);
    }
    await sleep(600);
    await shot('01-resumen.png');

    // Cookie HttpOnly + SameSite=Strict con Max-Age de 30 días por «Recordarme».
    const cookies = await context.cookies(panel.base);
    const session = cookies.find((c) => c.name === 'labruta_session');
    assert.ok(session, 'debe existir la cookie de sesión');
    assert.equal(session.httpOnly, true);
    assert.equal(session.sameSite, 'Strict');
    assert.ok(session.expires > Date.now() / 1000 + 29 * 24 * 3600, 'la cookie debe durar ~30 días');
    // El token nunca se guarda en el navegador: solo preferencias no secretas.
    const stored = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
    assert.equal(JSON.stringify(stored).includes(TOKEN), false, 'el token no debe estar en el almacenamiento web');
    const storedPrefs = JSON.parse(stored.local.labruta_prefs_v1 || '{}');
    assert.equal(storedPrefs.remember, true);
    assert.equal(storedPrefs.uiMode, 'advanced');
    assert.deepEqual(Object.keys(storedPrefs).sort(), ['remember', 'uiMode']);

    // Recargar mantiene la sesión (cookie persistente).
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#dash-stats .stat').first().waitFor({ state: 'visible', timeout: 8000 });

    // Datos sembrados visibles: gráficos, tabla de brutos y ejecuciones.
    await page.locator('#dash-brutes .brute-row').first().waitFor({ state: 'visible', timeout: 8000 });
    assert.ok((await page.locator('#dash-brutes').innerText()).includes('BrutoUno'));
    assert.ok((await page.locator('#dash-runs tbody tr').count()) >= 1);
    assert.ok((await page.locator('#dash-chart-wl svg').count()) >= 1, 'gráfico de victorias/derrotas presente');
    assert.ok((await page.locator('#dash-chart-xp svg').count()) >= 1, 'gráfico de XP presente');

    // Logout: vuelve al login y la cookie desaparece.
    await page.locator('#logout-btn').click();
    await page.locator('#login-view').waitFor({ state: 'visible', timeout: 6000 });
    await waitFor(async () => !(await context.cookies(panel.base)).some((c) => c.name === 'labruta_session'), {
      label: 'cookie eliminada tras logout',
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#login-view').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#app-view').isVisible(), false);
    expectNoPageErrors();
  });

  await t.test('login sin Recordarme (cookie de sesión) y navegación por todas las pestañas + tema', async () => {
    await loginUi(TOKEN, { remember: false });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#dash-stats .stat').first().waitFor({ state: 'visible', timeout: 8000 });
    const cookies = await context.cookies(panel.base);
    const session = cookies.find((c) => c.name === 'labruta_session');
    assert.ok(session);
    assert.equal(session.httpOnly, true);
    assert.equal(session.sameSite, 'Strict');
    assert.equal(session.expires, -1, 'sin Recordarme la cookie es de sesión de navegador');

    // SSE conectado.
    await page.waitForFunction(() => document.getElementById('live-pill')?.classList.contains('online'), null, { timeout: 8000 });

    // Tema claro/oscuro (alterna respecto al inicial y lo persiste en prefs).
    const initialTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.ok(['light', 'dark'].includes(initialTheme), `tema inicial válido (${initialTheme})`);
    const otherTheme = initialTheme === 'dark' ? 'light' : 'dark';
    await page.locator('#theme-btn').click();
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, otherTheme, { timeout: 3000 });
    await page.locator('#theme-btn').click();
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, initialTheme, { timeout: 3000 });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('labruta_prefs_v1') || '{}').theme), initialTheme);

    const tabs = [
      ['accounts', 'Cuentas'],
      ['brutes', 'Brutos'],
      ['creation', 'Crear bruto'],
      ['fights', 'Combates'],
      ['tournaments', 'Torneos'],
      ['ranks', 'Rangos'],
      ['clan', 'Clan'],
      ['automation', 'Automatización'],
      ['runs', 'Ejecuciones'],
      ['live', 'En vivo'],
      ['logs', 'Registros'],
      ['settings', 'Ajustes'],
      ['system', 'Sistema'],
      ['dashboard', 'Inicio'],
    ];
    for (const [tab, title] of tabs) {
      await page.locator(`.nav-item[data-tab="${tab}"]`).click();
      await page.locator(`#tab-${tab}`).waitFor({ state: 'visible' });
      assert.equal(await page.locator('#page-title').innerText(), title);
      await page.waitForFunction((t) => !document.querySelectorAll(`.nav-item[data-tab="${t}"]`)[0]?.classList.contains('inactive'), tab);
      await sleep(250);
      if (shotsDir) await shot(`sec-${tab}.png`);
    }

    // Barra lateral colapsable (persistida en localStorage, sin secretos).
    await page.locator('#sidebar-toggle').click();
    await page.waitForFunction(() => document.getElementById('app-view')?.classList.contains('sidebar-collapsed'), null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('labruta_sidebar_collapsed')), '1');
    await page.locator('#sidebar-toggle').click();
    await page.waitForFunction(() => !document.getElementById('app-view')?.classList.contains('sidebar-collapsed'), null, {
      timeout: 3000,
    });

    // Búsqueda rápida: «torneos» + Enter navega a la sección.
    await page.locator('#quick-search').focus();
    await page.locator('#quick-search').fill('torneos');
    await page.locator('#quick-results').waitFor({ state: 'visible', timeout: 3000 });
    await page.locator('#quick-search').press('Enter');
    await page.locator('#tab-tournaments').waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await page.locator('#page-title').innerText(), 'Torneos');
    await page.locator('#tour-summary .stat').first().waitFor({ state: 'visible', timeout: 5000 });
    const tournamentsText = await page.locator('#tab-tournaments').innerText();
    assert.ok(tournamentsText.includes('Torneo de hoy') && tournamentsText.includes('Historial de torneos'));

    // Selector de cuenta en la barra superior: solo aparece si hay más de una cuenta.
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    const accountValues = await page.locator('#account-select option').evaluateAll((opts) => opts.map((o) => o.value));
    if (accountValues.length > 2) {
      await page.locator('#account-picker-wrap').waitFor({ state: 'visible', timeout: 5000 });
    } else {
      assert.equal(await page.locator('#account-picker-wrap').isVisible(), false, 'con una sola cuenta el selector no se muestra');
    }

    // Ajustes: cambio de tema desde la vista y atajos listados.
    await page.locator('.nav-item[data-tab="settings"]').click();
    await page.locator('#set-theme-light').check();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
    await page.locator('#set-theme-dark').check();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
    assert.ok((await page.locator('#tab-settings').innerText()).includes('Atajos de teclado'));
    // El botón del tema de la barra superior sigue funcionando (alterna respecto al actual).
    const themeBeforeBtn = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    const themeAfterBtn = themeBeforeBtn === 'dark' ? 'light' : 'dark';
    await page.locator('#theme-btn').click();
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, themeAfterBtn, { timeout: 3000 });
    // Restaura el tema inicial para el resto de capturas.
    for (let i = 0; i < 2; i += 1) {
      const now = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      if (now === initialTheme) break;
      await page.locator('#theme-btn').click();
      await sleep(120);
    }
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), initialTheme);
    // Dashboard con tabla y gráficos tras volver.
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    await page.locator('#tab-dashboard').waitFor({ state: 'visible' });
    await page.locator('#dash-stats .stat').first().waitFor({ state: 'visible' });
    // Brutos: tabla poblada y detalle con historial de combates/evolución.
    await page.locator('.nav-item[data-tab="brutes"]').click();
    await page.locator('#brutes-table tbody tr').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#brutes-table [data-open-brute="BrutoUno"]').click();
    await page.locator('#brute-detail-root').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#detail-fights tbody tr').first().waitFor({ state: 'visible', timeout: 8000 });
    await sleep(500);
    await shot('02-brute-detalle.png');
    assert.ok((await page.locator('#detail-fights').innerText()).includes('RivalUno'));
    assert.ok((await page.locator('#detail-levelups').innerText()).includes('+1 en Fuerza'));
    assert.equal(await page.locator('#brute-detail-root select[data-detail-profile] option').count(), 5, 'perfiles de build smart');
    assert.equal(await page.locator('#brute-detail-root [data-smart-weight="effect"]').count(), 1, 'pesos smart editables');
    assert.equal(await page.locator('#brute-detail-root [data-smart-stat="strength"]').count(), 1);
    assert.equal(await page.locator('#brute-detail-root [data-save-smart]').count(), 1);
    assert.ok((await page.locator('#detail-tournaments').innerText()).includes('Inscrito'));
    assert.ok((await page.locator('#detail-days tbody tr').count()) >= 1);
    assert.ok((await page.locator('#brute-detail-root svg.chart').count()) >= 1, 'gráfico de evolución de nivel');
    await page.locator('[data-detail-back]').first().click();
    await page.locator('#brutes-main').waitFor({ state: 'visible' });
    expectNoPageErrors();
  });

  await t.test('sincronizar cuenta (worker real contra mock) y elegir mejora LEVEL UP desde el panel', async () => {
    await page.locator('.nav-item[data-tab="accounts"]').click();
    const card = page.locator('#accounts-list .account-card').first();
    await card.waitFor({ state: 'visible', timeout: 8000 });
    await card.locator('button[data-account-action="sync"]').click();
    await page.waitForFunction(
      () => {
        const c = document.querySelector('#accounts-list .account-card');
        return c && /Sesión activa/.test(c.textContent || '') && /Brutus/.test(c.textContent || '');
      },
      null,
      { timeout: 60_000 },
    );
    await page.waitForFunction(
      () => {
        const b = document.querySelector('#accounts-list .account-card button[data-account-action="sync"]');
        return Boolean(b && !b.disabled);
      },
      null,
      { timeout: 15_000 },
    );
    assert.equal(await card.locator('button[data-account-action="sync"]').isEnabled(), true);
    await sleep(400);
    await shot('03-cuentas.png');

    // Nivel pendiente visible en Brutos y en la barra lateral.
    await page.waitForFunction(
      () => document.getElementById('nav-badge-brutes') && !document.getElementById('nav-badge-brutes').hidden,
      null,
      { timeout: 8000 },
    );
    await page.locator('.nav-item[data-tab="brutes"]').click();
    const backBtn = page.locator('[data-detail-back]').first();
    if (await backBtn.isVisible().catch(() => false)) {
      await backBtn.click();
      await page.locator('#brutes-main').waitFor({ state: 'visible' });
    }
    await page.locator('#pending-panel [data-pending-load="Brutus"]').click();
    await page.locator('#pending-panel input[data-pending-option="Brutus"]').first().waitFor({ state: 'attached', timeout: 60_000 });
    const options = page.locator('#pending-panel label.option');
    assert.ok((await options.count()) >= 2, 'debe haber varias opciones de mejora');
    // Recomendación del motor smart: tabla con desglose y badge «Recomendada».
    const recBox = page.locator('#pending-panel .smart-recommendation');
    await recBox.waitFor({ state: 'visible', timeout: 60_000 });
    assert.ok((await recBox.innerText()).includes('Motor smart'));
    const recommendedRow = recBox.locator('tr.row-recommended');
    assert.ok((await recommendedRow.innerText()).includes('Recomendada'), 'badge Recomendada');
    const chosenLabel = (await recommendedRow.locator('.td-strong').first().innerText()).trim();
    assert.ok((await recBox.locator('table.smart-table tbody tr').count()) >= 2, 'desglose por opción');
    assert.ok((await recBox.locator('[data-pending-pick]').count()) >= 2, 'botones para elegir otra a mano');
    // Aceptar la recomendación y confirmar el diálogo.
    await recBox.locator('[data-pending-accept="Brutus"]').click();
    await confirmModal('Elegir esta mejora');
    await page.waitForFunction(() => !/Brutus/.test(document.getElementById('pending-panel')?.textContent || ''), null, {
      timeout: 60_000,
    });

    // El mock local confirma la subida de nivel y el estado se actualiza.
    assert.equal(mock.state.brutes.Brutus.level, 3);
    assert.equal(mock.state.brutes.Brutus.levelUpPending, false);
    const state = JSON.parse(readFileSync(panel.stateFile, 'utf8'));
    assert.equal(state.brutes.Brutus.lastKnown.level, 3);
    assert.ok(state.brutes.BrutoUno, 'la sincronización conserva los brutos ya conocidos en state.json');
    assert.equal(state.brutes.BrutoUno.lastKnown.level, 7);
    assert.ok(Array.isArray(state.brutes.Brutus.levelUps) && state.brutes.Brutus.levelUps.length === 1);
    assert.ok(chosenLabel.length > 0);
    assert.equal(state.brutes.Brutus.levelUps[0].source, 'web');
    assert.equal(state.brutes.Brutus.levelUps[0].confirmedBy === 'api' || state.brutes.Brutus.levelUps[0].confirmedBy === 'ui', true);
    assert.equal(state.brutes.Brutus.levelUps[0].engineVersion, 'smart-1.0.0');
    assert.equal(state.brutes.Brutus.levelUps[0].profile, 'balanced');
    assert.equal(state.brutes.Brutus.levelUps[0].reason, 'web_accepted_recommendation');
    assert.ok(Array.isArray(state.brutes.Brutus.levelUps[0].alternatives) && state.brutes.Brutus.levelUps[0].alternatives.length >= 2);
    const levelUpPatch = mock.recorded.requests.filter((r) => r.method === 'PATCH' && r.path === '/api/brute/Brutus/level-up').at(-1);
    assert.deepEqual(levelUpPatch.body, { choiceId: '33333333-3333-4333-8333-333333333333' });
    // El historial del bruto muestra el razonamiento de la decisión.
    await page
      .locator('#pending-panel [data-pending-load="Brutus"]')
      .waitFor({ state: 'detached', timeout: 5000 })
      .catch(() => undefined);
    if (shotsDir) await shot('04-levelup-smart.png');
    await page.locator('#brutes-table [data-open-brute="Brutus"]').click();
    await page.locator('#brute-detail-root').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#detail-levelups tbody tr').first().waitFor({ state: 'visible', timeout: 8000 });
    const reasoning = await page.locator('#detail-levelups').innerText();
    assert.ok(reasoning.includes('smart-1.0.0'), 'historial con versión del motor');
    assert.ok(reasoning.includes('balanced'), 'historial con perfil usado');
    expectNoPageErrors();
  });

  await t.test('creación de brutos y compra de slot desde el panel (worker real contra mock)', async () => {
    const accountsFile = path.join(panel.dir, 'data', 'accounts.json');
    await page.locator('.nav-item[data-tab="creation"]').click();
    await page.locator('#creation-status-gold').waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(() => document.getElementById('creation-status-gold')?.textContent?.trim() === '1200', null, {
      timeout: 15_000,
    });
    assert.equal((await page.locator('#creation-status-cost').innerText()).trim(), '500 de oro');
    assert.equal((await page.locator('#creation-status-brutes').innerText()).trim(), '1');
    assert.equal((await page.locator('#creation-status-slots').innerText()).trim(), '0');
    assert.ok((await page.locator('#creation-rules-preview, .rules-list').first().textContent()).includes('labrute-create-2026-12-21'));
    if (shotsDir) await shot('05-crear-brutos.png');

    // Comprar slot: diálogo de confirmación y creación del bruto con nombre generado.
    await page.locator('#creation-buy-slot').click();
    await confirmModal('Comprar slot');
    await page.waitForFunction(() => /Brute-1/.test(document.getElementById('creation-history')?.textContent || ''), null, {
      timeout: 60_000,
    });
    assert.equal(mock.state.user.gold, 700, '1200 - 500 del slot');
    assert.equal(mock.state.user.bruteLimit, 2);
    assert.ok(mock.state.brutes['Brute-1'], 'el sitio creó el bruto con nombre generado');
    await page.waitForFunction(() => document.getElementById('creation-status-gold')?.textContent?.trim() === '700', null, {
      timeout: 15_000,
    });
    assert.ok((await page.locator('#creation-history').innerText()).includes('Compra de slot'));
    const accountsAfterBuy = JSON.parse(readFileSync(accountsFile, 'utf8')).accounts.default;
    assert.ok(accountsAfterBuy.slotSpendConfirmedAt, 'la compra confirmada autoriza gastos futuros');
    assert.equal(accountsAfterBuy.creation.gold, 700);
    assert.equal(accountsAfterBuy.creation.nextSlotCost, 500);

    // Crear bruto con nombre propio: pide confirmación porque el slot cuesta oro.
    await page.locator('#creation-auto-name').uncheck();
    await page.locator('#creation-name').fill('NuevoBruto');
    await page.locator('#creation-submit').click();
    await confirmModal('Crear y gastar');
    await page.waitForFunction(() => /NuevoBruto/.test(document.getElementById('creation-history')?.textContent || ''), null, {
      timeout: 60_000,
    });
    assert.ok(mock.state.brutes.NuevoBruto, 'el bruto con nombre propio existe en el sitio');
    assert.equal(mock.state.user.gold, 200, '700 - 500 del segundo slot comprado');
    assert.equal(mock.state.user.bruteLimit, 3);
    await page.waitForFunction(() => document.getElementById('creation-status-gold')?.textContent?.trim() === '200', null, {
      timeout: 15_000,
    });
    // Barra de progreso hacia el próximo slot: 200 de 500 => 40 %.
    await page.waitForFunction(() => document.querySelector('#creation-progress .progress')?.getAttribute('aria-valuenow') === '40', null, {
      timeout: 15_000,
    });
    assert.ok((await page.locator('#creation-history').innerText()).includes('Creación'));
    const state = JSON.parse(readFileSync(panel.stateFile, 'utf8'));
    assert.equal(state.creations.length, 2);
    assert.equal(state.creations[0].name, 'Brute-1');
    assert.equal(state.creations[0].cost, 500);
    assert.equal(state.creations[0].confirmedBy, 'api');
    assert.equal(state.creations[1].name, 'NuevoBruto');
    assert.equal(state.creations[1].cost, 500);
    assert.equal(state.slotPurchases.length, 2);
    assert.equal(state.slotPurchases[0].status, 'completed');
    // El historial no debe contener datos sensibles.
    const creationHtml = await page.locator('#tab-creation').innerHTML();
    assert.equal(/token-admin|cookie|mock_session/i.test(creationHtml), false);

    // Sesión caducada: aviso visible en la pestaña de creación.
    mock.state.auth = 'expired';
    await page.locator('.nav-item[data-tab="accounts"]').click();
    const card = page.locator('#accounts-list .account-card').first();
    await card.waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForFunction(
      () => {
        const b = document.querySelector('#accounts-list .account-card button[data-account-action="sync"]');
        return b && !b.disabled;
      },
      null,
      { timeout: 10_000 },
    );
    await card.locator('button[data-account-action="sync"]').click();
    await page.waitForFunction(
      () => /Sesión caducada/.test(document.querySelector('#accounts-list .account-card')?.textContent || ''),
      null,
      { timeout: 60_000 },
    );
    await page.locator('.nav-item[data-tab="creation"]').click();
    await page.locator('#creation-session-alert').waitFor({ state: 'visible', timeout: 15_000 });
    assert.ok((await page.locator('#creation-session-alert').innerText()).includes('Sesión caducada'));
    expectNoPageErrors();
  });

  await t.test('login guiado: navegador remoto por capturas, sin guardar la contraseña', async () => {
    mock.state.auth = 'login';
    const accountsFile = path.join(panel.dir, 'data', 'accounts.json');
    const lastSyncBefore = existsSync(accountsFile) ? JSON.parse(readFileSync(accountsFile, 'utf8')).accounts.default?.lastSyncAt : null;
    await page.locator('.nav-item[data-tab="accounts"]').click();
    const card = page.locator('#accounts-list .account-card').first();
    await card.waitFor({ state: 'visible', timeout: 8000 });
    const loginBtn = card.locator('button[data-account-action="login"]');
    await page.waitForFunction(
      () => {
        const c = document.querySelector('#accounts-list .account-card');
        const b = c?.querySelector('button[data-account-action="login"]');
        return b && !b.disabled;
      },
      null,
      { timeout: 10_000 },
    );
    await loginBtn.click();
    const modal = page.locator('#remote-modal');
    await modal.waitFor({ state: 'visible', timeout: 10_000 });
    const img = modal.locator('#remote-img');
    await img.waitFor({ state: 'visible', timeout: 30_000 });
    // Espera a que el worker automáticamente pulse «Log in» y cargue el formulario.
    await waitFor(() => mock.recorded.requests.some((r) => r.method === 'GET' && r.path === '/login'), {
      timeoutMs: 30_000,
      label: 'formulario de login cargado',
    });
    await sleep(1800); // deja llegar un par de capturas del formulario
    await shot('04-login-guiado.png');

    const clickAt = async (x, y) => {
      const box = await img.boundingBox();
      assert.ok(box && box.width > 100 && box.height > 100, 'la captura remota debe tener tamaño');
      const px = box.x + (x / 1366) * box.width;
      const py = box.y + (y / 900) * box.height;
      await page.mouse.click(px, py);
      await sleep(220);
    };
    await clickAt(220, 172); // campo usuario
    await modal.locator('#remote-text').fill('tester');
    await modal.locator('[data-remote-send="type"]').click();
    await sleep(220);
    await clickAt(220, 242); // campo contraseña
    await modal.locator('#remote-text').fill('S3cret-e2e-pass');
    await modal.locator('[data-remote-send="type"]').click();
    await sleep(220);
    await clickAt(120, 310); // botón Sign in

    await page.waitForFunction(() => /Sesión iniciada/.test(document.getElementById('remote-state')?.textContent || ''), null, {
      timeout: 45_000,
    });
    assert.equal(mock.recorded.logins, 1, 'el sitio simulado recibió el login');
    // La sincronización automática tras el login (con reintento si el lock aún está ocupado)
    // deja la cuenta activa y vuelve a leer Brutus con el perfil ya autenticado.
    await waitFor(
      () => {
        try {
          const acc = JSON.parse(readFileSync(accountsFile, 'utf8')).accounts.default;
          return acc && acc.session.state === 'active' && acc.lastSyncAt && acc.lastSyncAt !== lastSyncBefore;
        } catch {
          return false;
        }
      },
      { timeoutMs: 45_000, label: 'sincronización automática tras el login guiado' },
    );
    await page.waitForFunction(
      () => {
        const c = document.querySelector('#accounts-list .account-card');
        return c && /Sesión activa/.test(c.textContent || '') && /Brutus/.test(c.textContent || '');
      },
      null,
      { timeout: 30_000 },
    );
    // La contraseña tecleada nunca se guarda en disco (ni logs, ni auditoría, ni .env).
    for (const file of [path.join(panel.dir, 'data', 'audit.jsonl'), panel.envFile, path.join(panel.dir, 'data', 'accounts.json')]) {
      if (existsSync(file))
        assert.equal(
          readFileSync(file, 'utf8').includes('S3cret-e2e-pass'),
          false,
          `${path.basename(file)} no debe contener la contraseña`,
        );
    }
    const logDir = path.join(panel.dir, 'logs');
    for (const name of existsSync(logDir) ? readdirSync(logDir) : []) {
      const full = path.join(logDir, name);
      assert.equal(readFileSync(full, 'utf8').includes('S3cret-e2e-pass'), false, `${name} no debe contener la contraseña`);
    }
    // Cerrar el modal (ya terminal: no envía stop).
    await modal.locator('[data-remote-action="close"]').click();
    await modal.waitFor({ state: 'detached', timeout: 5000 });
    expectNoPageErrors();
  });

  await t.test('ejecución en modo simulación desde la UI (cola, historial y resumen)', async () => {
    await page.locator('.nav-item[data-tab="runs"]').click();
    await page.locator('#action-dry').waitFor({ state: 'visible' });
    await page.locator('#action-dry').click();
    await confirmModal('Simular');
    try {
      await page.waitForFunction(
        () => {
          const rows = [...document.querySelectorAll('#jobs-table tbody tr')];
          return rows.some(
            (row) =>
              /Simulación/.test(row.textContent || '') &&
              /(Completado|Con avisos|Fuera de ventana|Fallido|Nivel pendiente)/.test(row.textContent || ''),
          );
        },
        null,
        { timeout: 90_000 },
      );
    } catch (err) {
      const diag = await page.evaluate(() => ({
        jobsTable: document.getElementById('jobs-table')?.innerText?.slice(0, 800),
        activeJob: document.getElementById('active-job')?.innerText,
        hint: document.getElementById('action-hint')?.innerText,
        toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
      }));
      let jobsRaw;
      try {
        jobsRaw = readFileSync(path.join(panel.dir, 'data', 'jobs.json'), 'utf8').slice(0, 1500);
      } catch {
        jobsRaw = 'sin jobs.json';
      }
      throw new Error(
        `La simulación no terminó como se esperaba: ${JSON.stringify(diag)} JOBS=${jobsRaw} PANEL=${panel.output().slice(-1500)}`,
        {
          cause: err,
        },
      );
    }
    // Logs en vivo poblados por SSE.
    await page.locator('#logs-table tbody tr').first().waitFor({ state: 'visible', timeout: 15_000 });
    await sleep(400);
    await shot('05-ejecuciones.png');
    const jobsDisk = JSON.parse(readFileSync(path.join(panel.dir, 'data', 'jobs.json'), 'utf8'));
    assert.equal(jobsDisk.jobs.length, 1);
    assert.equal(jobsDisk.jobs[0].kind, 'dry-run');
    let logTail = '';
    try {
      for (const name of readdirSync(path.join(panel.dir, 'logs'))) {
        if (name.endsWith('.log')) logTail += readFileSync(path.join(panel.dir, 'logs', name), 'utf8').slice(-1200);
      }
    } catch {
      logTail = 'sin logs';
    }
    assert.equal(jobsDisk.jobs[0].status, 'succeeded', `job=${JSON.stringify(jobsDisk.jobs[0])} LOGS=${logTail}`);
    assert.equal(jobsDisk.jobs[0].summary.status, 'completed');
    assert.equal(jobsDisk.jobs[0].summary.mode.dryRun, true);
    assert.ok(jobsDisk.jobs[0].summary.fightsPlanned >= 2, 'la simulación planifica combates de los brutos existentes');
    // El estado real no cambió por una simulación (no hay combates nuevos de Brutus).
    const state = JSON.parse(readFileSync(panel.stateFile, 'utf8'));
    assert.equal(state.brutes.Brutus.lastKnown.level, 3);
    // Últimas ejecuciones del resumen incluyen el historial sembrado.
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    await page.locator('#dash-stats .stat').first().waitFor({ state: 'visible' });
    expectNoPageErrors();
  });

  await t.test('lock activo: la UI lo refleja en vivo y bloquea los botones de ejecución', async () => {
    writeFileSync(panel.lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    await page.waitForFunction(() => /Bloqueo de ejecución[\s\S]*ocupado/.test(document.getElementById('dash-tech-body')?.textContent || ''), null, {
      timeout: 10_000,
    });
    await page.locator('.nav-item[data-tab="runs"]').click();
    await page.waitForFunction(() => document.getElementById('action-run')?.disabled === true, null, { timeout: 10_000 });
    assert.equal(await page.locator('#action-dry').isDisabled(), true);
    assert.match(await page.locator('#action-hint').innerText(), /lockfile está activo/);
    // Un lock huérfano (pid inexistente) se marca como tal.
    unlinkSync(panel.lockFile);
    writeFileSync(panel.lockFile, JSON.stringify({ pid: 999_999, startedAt: new Date().toISOString() }));
    await page.waitForFunction(() => !document.getElementById('action-run')?.disabled, null, { timeout: 10_000 });
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    await page.waitForFunction(() => /Bloqueo de ejecución[\s\S]*bloqueo huérfano/.test(document.getElementById('dash-tech-body')?.textContent || ''), null, {
      timeout: 10_000,
    });
    unlinkSync(panel.lockFile);
    await page.waitForFunction(() => /Bloqueo de ejecución[\s\S]*libre/.test(document.getElementById('dash-tech-body')?.textContent || ''), null, {
      timeout: 10_000,
    });
    await page.locator('.nav-item[data-tab="runs"]').click();
    await page.waitForFunction(() => document.getElementById('action-run')?.disabled === false, null, { timeout: 10_000 });
    expectNoPageErrors();
  });

  await t.test('actividad en vivo, grabación del render real, visor de vídeo y fallo de conexión SSE', async () => {
    // --- Vista «En vivo»: conexión SSE con snapshot y eventos de un DRY_RUN real contra el mock ---
    await page.locator('.nav-item[data-tab="live"]').click();
    await page.locator('#tab-live').waitFor({ state: 'visible' });
    await waitFor(() => page.locator('#live-conn-pill.online').count(), { timeoutMs: 10_000, label: 'SSE en vivo conectado' });
    await page.locator('#live-brutes .live-brute').first().waitFor({ state: 'visible', timeout: 10_000 });
    const runTrigger = await page.evaluate(async () => {
      const session = await (await fetch('/api/auth/session')).json();
      const res = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
        body: JSON.stringify({ mode: 'dry-run' }),
      });
      return res.status;
    });
    assert.ok(runTrigger === 200 || runTrigger === 202, `POST /api/run dry-run => ${runTrigger}`);
    // Los eventos llegan por SSE sin recargar la página.
    await waitFor(
      () =>
        page
          .locator('#live-feed .live-tl-item')
          .count()
          .then((n) => n >= 3),
      { timeoutMs: 30_000, intervalMs: 150, label: 'acciones en vivo del DRY_RUN' },
    );
    await waitFor(
      () =>
        page
          .locator('#live-feed')
          .innerText()
          .then((text) => /Ejecución terminada/.test(text)),
      { timeoutMs: 40_000, intervalMs: 200, label: 'run_completed en vivo' },
    );
    const liveText = await page.locator('#tab-live').innerText();
    assert.match(liveText, /Simulación|Ejecución/);
    assert.match(liveText, /Brutus/);
    assert.equal(await page.locator('#live-conn-text').innerText(), 'En directo');
    const liveShot = async (name) => {
      if (!shotsDir) return;
      await clearToasts();
      await page.screenshot({ path: path.join(shotsDir, name), fullPage: true });
    };
    await page.evaluate(() => window.scrollTo(0, 0));
    await liveShot('11-en-vivo.png');

    // Espera a que el job DRY_RUN termine del todo y libere el lock antes de lanzar el bot.
    await waitFor(
      () => {
        if (existsSync(panel.lockFile)) return false;
        try {
          const jobs = JSON.parse(readFileSync(path.join(panel.dir, 'data', 'jobs.json'), 'utf8')).jobs;
          return jobs.length >= 2 && jobs.at(-1).status === 'succeeded';
        } catch {
          return false;
        }
      },
      { timeoutMs: 25_000, intervalMs: 150, label: 'job DRY_RUN terminado y lock libre' },
    );

    // --- Combate real contra el sitio simulado (sin red externa) para generar repetición ---
    mock.state.brutes.Brutus = { level: 3, xp: 0, fightsLeft: 2, levelUpPending: false, tournament: 'none' };
    const botEnv = {
      ...process.env,
      BASE_URL: mock.url,
      USER_DATA_DIR: path.join(panel.dir, 'profile'),
      STATE_FILE: panel.stateFile,
      ACCOUNTS_FILE: path.join(panel.dir, 'data', 'accounts.json'),
      LOCK_FILE: panel.lockFile,
      LOG_DIR: path.join(panel.dir, 'logs'),
      EVENTS_FILE: path.join(panel.dir, 'data', 'events.jsonl'),
      FIGHT_REPLAY_DIR: path.join(panel.dir, 'data', 'fights'),
      DRY_RUN: 'false',
      HEADLESS: 'true',
      MIN_DELAY_MS: '0',
      MAX_DELAY_MS: '0',
      MAX_ACTIONS_PER_RUN: '1',
      TOURNAMENTS_ENABLED: 'false',
      LEVEL_UP_STRATEGY: 'manual',
      LOG_LEVEL: 'info',
      NAV_TIMEOUT_MS: '15000',
      ACTION_TIMEOUT_MS: '5000',
      CONTENT_TIMEOUT_MS: '5000',
      AUTH_TIMEOUT_MS: '5000',
      FIGHT_TIMEOUT_MS: '6000',
      LOGIN_TIMEOUT_MS: '15000',
    };
    const botResult = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'index.js'), '--brute=Brutus'], {
        cwd: ROOT,
        env: botEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        out += chunk.toString('utf8');
      });
      child.on('exit', (code) => resolve({ code, out }));
    });
    assert.equal(botResult.code, 0, `el bot real contra el mock falló: ${botResult.out.slice(-1200)}`);
    await waitFor(
      () => {
        const dir = path.join(panel.dir, 'data', 'fights');
        try {
          return readdirSync(dir).filter((name) => name.endsWith('.json') && !name.includes('.tmp')).length > 0;
        } catch {
          return false;
        }
      },
      { timeoutMs: 8000, label: 'repetición guardada en data/fights' },
    );
    // Aviso «Seguir en directo»: al terminar el combate nuevo aparece sin interrumpir la vista actual.
    await page.locator('#fight-notice').waitFor({ state: 'visible', timeout: 8000 });
    assert.match(await page.locator('#fight-notice').innerText(), /Nuevo combate de Brutus/);
    assert.equal(await page.locator('#tab-live').isVisible(), true, 'el aviso no cambia de pestaña');

    // --- Página «Peleas»: la grabación automática del combate ya está lista ---
    const replayDir = path.join(panel.dir, 'data', 'fights', 'fight-1');
    await waitFor(() => existsSync(path.join(replayDir, 'replay.webm')) && existsSync(path.join(replayDir, 'meta.json')), {
      timeoutMs: 40_000,
      intervalMs: 250,
      label: 'grabación automática lista (replay.webm)',
    });
    const replayMeta = JSON.parse(readFileSync(path.join(replayDir, 'meta.json'), 'utf8'));
    assert.equal(replayMeta.id, 'fight-1');
    assert.equal(replayMeta.width, 640);
    assert.equal(replayMeta.height, 384);
    assert.equal(replayMeta.fps, 15);
    assert.equal(replayMeta.brute, 'Brutus');
    assert.ok(replayMeta.bytes > 2000);
    assert.ok(existsSync(path.join(replayDir, 'poster.jpg')), 'miniatura guardada');

    await page.locator('.nav-item[data-tab="fights"]').click();
    await page.locator('#tab-fights').waitFor({ state: 'visible' });
    await page.locator('#fights-table tbody tr').first().waitFor({ state: 'visible', timeout: 8000 });
    assert.match(await page.locator('#fights-table').innerText(), /Brutus/);
    // Filtro por resultado sin coincidencias → estado vacío.
    await page.locator('#fights-result').selectOption('loss');
    await waitFor(() => page.locator('#fights-table .empty').count(), { timeoutMs: 8000, label: 'estado vacío con filtro' });
    await page.locator('#fights-clear').click();
    await page.locator('#fights-table tbody tr').first().waitFor({ state: 'visible', timeout: 8000 });
    await shot('12-peleas.png');

    // Streaming protegido por sesión con Range (sin sesión 401; con sesión 206 + vídeo/webm).
    const noSessionVideo = await fetch(`${panel.base}/api/fights/fight-1/video`);
    assert.equal(noSessionVideo.status, 401, 'el vídeo exige sesión');
    const cookieHeader = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
    const ranged = await fetch(`${panel.base}/api/fights/fight-1/video`, { headers: { Cookie: cookieHeader, Range: 'bytes=0-99' } });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-type'), 'video/webm');
    assert.equal(ranged.headers.get('accept-ranges'), 'bytes');
    assert.match(String(ranged.headers.get('content-range')), /^bytes 0-99\/\d+$/);
    assert.equal((await ranged.arrayBuffer()).byteLength, 100);
    assert.match(String(ranged.headers.get('content-disposition')), /^inline; filename="pelea-fight-1\.webm"$/);
    const badRange = await fetch(`${panel.base}/api/fights/fight-1/video`, { headers: { Cookie: cookieHeader, Range: 'bytes=99999999-' } });
    assert.equal(badRange.status, 416);

    await page.locator('#fights-table tbody tr button[data-action="open"]').first().click();
    const viewer = page.locator('#fights-viewer .rv');
    await viewer.waitFor({ state: 'visible', timeout: 8000 });
    const video = page.locator('#fights-viewer [data-rp-video]');
    await video.waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForFunction(
      () => {
        const v = document.querySelector('#fights-viewer [data-rp-video]');
        return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
      },
      null,
      { timeout: 8000 },
    );
    const videoInfo = await page.evaluate(() => {
      const v = document.querySelector('#fights-viewer [data-rp-video]');
      return { w: v.videoWidth, h: v.videoHeight };
    });
    assert.deepEqual(videoInfo, { w: 640, h: 384 });
    const siteLink = page.locator('#fights-viewer [data-rp-site]');
    assert.match(await siteLink.getAttribute('href'), /^https:\/\/mybrute\.eternaltwin\.org\/Brutus\/fight\//);
    assert.equal(await siteLink.getAttribute('target'), '_blank');
    assert.match(await siteLink.getAttribute('rel'), /noopener/);
    assert.match(await page.locator('#fights-viewer [data-rp-meta]').innerText(), /vídeo 640×384/);
    // Resumen de turnos plegable (alternativa textual) presente si hay datos.
    assert.match(await page.locator('#fights-viewer [data-rp-turns] summary').innerText(), /Resumen de turnos \(\d+ pasos\)/);
    // Reproducir, comprobar avance y pausar.
    const playBtn = page.locator('#fights-viewer [data-rp-play]');
    await playBtn.click();
    await page.waitForFunction(() => document.querySelector('#fights-viewer [data-rp-play]')?.dataset.state === 'playing', null, {
      timeout: 5000,
    });
    await waitFor(() => page.evaluate(() => (document.querySelector('#fights-viewer [data-rp-video]')?.currentTime || 0) > 0.15), {
      timeoutMs: 5000,
      label: 'el vídeo avanza al reproducir',
    });
    await playBtn.click();
    await waitFor(() => page.evaluate(() => document.querySelector('#fights-viewer [data-rp-play]')?.dataset.state === 'paused'), {
      label: 'pausa',
    });
    const pausedAt = await page.evaluate(() => document.querySelector('#fights-viewer [data-rp-video]').currentTime);
    await sleep(400);
    const stillAt = await page.evaluate(() => document.querySelector('#fights-viewer [data-rp-video]').currentTime);
    assert.ok(Math.abs(stillAt - pausedAt) < 0.05, 'en pausa el vídeo no avanza');
    // Velocidad 2× seleccionable y aplicada al elemento <video>.
    const speedSelect = page.locator('#fights-viewer [data-rp-speed]');
    assert.deepEqual(await speedSelect.locator('option').allInnerTexts(), ['0,5×', '1×', '1,5×', '2×', '3×', '4×']);
    await speedSelect.selectOption('2');
    assert.equal(await speedSelect.inputValue(), '2');
    assert.equal(await page.evaluate(() => document.querySelector('#fights-viewer [data-rp-video]').playbackRate), 2);
    // Avance por fotogramas (1/15 s) hacia delante y hacia atrás.
    await page.locator('#fights-viewer [data-rp-forward]').click();
    await sleep(150);
    const forwardAt = await page.evaluate(() => document.querySelector('#fights-viewer [data-rp-video]').currentTime);
    assert.ok(forwardAt > stillAt + 0.02, `fotograma siguiente avanza (${stillAt} → ${forwardAt})`);
    await page.locator('#fights-viewer [data-rp-back]').click();
    await sleep(150);
    const backAt = await page.evaluate(() => document.querySelector('#fights-viewer [data-rp-video]').currentTime);
    assert.ok(backAt < forwardAt - 0.02, `fotograma anterior retrocede (${forwardAt} → ${backAt})`);
    // Barra de progreso: saltar a la mitad.
    await page.locator('#fights-viewer [data-rp-timeline]').evaluate((el) => {
      el.value = '600';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(250);
    const seekedAt = await page.evaluate(() => document.querySelector('#fights-viewer [data-rp-video]').currentTime);
    assert.ok(seekedAt > 0.5, `la barra de progreso busca en el vídeo (t=${seekedAt})`);
    // Descarga y pantalla completa disponibles.
    const download = page.locator('#fights-viewer [data-rp-download]');
    assert.match(await download.getAttribute('href'), /\/api\/fights\/fight-1\/video\?download=1$/);
    assert.equal(await download.getAttribute('download'), '');
    assert.equal(await page.locator('#fights-viewer [data-rp-fullscreen]').count(), 1);
    await sleep(300);
    await shot('13-peleas-visor.png');

    // --- Fallo de grabación: pelea guardada sin vídeo, visor roto → estado de error y reintento ---
    const savedFight = JSON.parse(readFileSync(path.join(panel.dir, 'data', 'fights', 'fight-1.json'), 'utf8'));
    writeFileSync(
      path.join(panel.dir, 'data', 'fights', 'fight-error-1.json'),
      JSON.stringify({ ...savedFight, id: 'fight-error-1', date: '2026-12-20T00:00:00.000Z', opponent: 'RivalError' }),
    );
    mock.state.fightRenderBroken = true;
    await page.locator('#fights-refresh').click();
    const errorRow = page.locator('#fights-table tbody tr[data-fight-id="fight-error-1"]');
    await errorRow.waitFor({ state: 'visible', timeout: 8000 });
    await errorRow.locator('button[data-action="open"]').click();
    const emptyBox = page.locator('#fights-viewer [data-rp-empty]');
    await emptyBox.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await page.locator('#fights-viewer [data-rp-video]').count(), 0);
    await emptyBox.locator('[data-rp-generate]').click();
    const errorBox = page.locator('#fights-viewer [data-rp-error]');
    await errorBox.waitFor({ state: 'visible', timeout: 25_000 });
    assert.match(await errorBox.innerText(), /No se pudo generar la grabación/);
    assert.equal(await page.locator('#fights-viewer [data-rp-generate]').innerText(), 'Reintentar grabación');
    // El visor sigue ofreciendo el enlace oficial tras el fallo.
    assert.equal(await page.locator('#fights-viewer [data-rp-site]').isVisible(), true);
    // Reintento manual con el visor ya sano: la grabación se completa.
    mock.state.fightRenderBroken = false;
    await page.locator('#fights-viewer [data-rp-generate]').click();
    await page.locator('#fights-viewer [data-rp-video]').waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForFunction(
      () => {
        const v = document.querySelector('#fights-viewer [data-rp-video]');
        return Boolean(v && v.readyState >= 1 && v.videoWidth === 640);
      },
      null,
      { timeout: 8000 },
    );
    assert.ok(existsSync(path.join(panel.dir, 'data', 'fights', 'fight-error-1', 'replay.webm')));
    await page.locator('#fights-viewer [data-rp-close]').click();
    assert.equal(await page.locator('#fights-viewer').isHidden(), true);

    // --- Fallo de conexión SSE: indicador, banner de error y reconexión ---
    await page.locator('.nav-item[data-tab="live"]').click();
    await page.locator('#tab-live').waitFor({ state: 'visible' });
    await context.route('**/api/stream*', (route) => route.abort());
    await page.locator('#live-reconnect').click();
    await page.locator('#live-banner').waitFor({ state: 'visible', timeout: 8000 });
    await waitFor(
      () =>
        page
          .locator('#live-banner')
          .innerText()
          .then((text) => /Sin conexión en vivo|Reintentando|Reconectando/.test(text)),
      { timeoutMs: 8000, label: 'banner de error de conexión SSE' },
    );
    assert.equal(await page.locator('#live-conn-pill.online').count(), 0, 'el indicador deja de estar en directo');
    await page.locator('#live-feed .live-tl-item').first().waitFor({ state: 'visible' });
    assert.match(await page.locator('#live-feed').innerText(), /Ejecución|Combate|Bruto/, 'la vista no queda congelada ni vacía');
    // Al desaparecer el fallo, el cliente reconecta solo (backoff) y vuelve a «En directo».
    await context.unroute('**/api/stream*');
    await waitFor(() => page.locator('#live-conn-pill.online').count(), {
      timeoutMs: 12_000,
      intervalMs: 200,
      label: 'reconexión automática SSE',
    });
    assert.equal(await page.locator('#live-banner').count(), 0);
    expectNoPageErrors();

    // --- Capturas móviles de las vistas nuevas ---
    await page
      .locator('#fight-notice button[aria-label="Descartar aviso"]')
      .click()
      .catch(() => undefined);
    await page.setViewportSize({ width: 390, height: 844 });
    await clearToasts();
    await page.waitForFunction(() => document.documentElement.scrollWidth - window.innerWidth <= 2, null, { timeout: 5000 });
    await liveShot('14-movil-en-vivo.png');
    await page.evaluate(() => document.querySelector('.nav-item[data-tab="fights"]').click());
    await page.locator('#tab-fights').waitFor({ state: 'visible' });
    await page.locator('#fights-table tbody tr button[data-action="open"]').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#fights-table tbody tr button[data-action="open"]').first().click();
    await page.locator('#fights-viewer [data-rp-video]').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#fights-viewer').scrollIntoViewIfNeeded();
    await liveShot('15-movil-visor.png');
    // Capturas móviles de cada sección (se navega con el menú lateral).
    for (const tab of [
      'dashboard',
      'accounts',
      'brutes',
      'creation',
      'fights',
      'tournaments',
      'clan',
      'automation',
      'runs',
      'live',
      'logs',
      'settings',
      'system',
    ]) {
      await page.evaluate((t) => document.querySelector(`.nav-item[data-tab="${t}"]`)?.click(), tab);
      await page.locator(`#tab-${tab}`).waitFor({ state: 'visible', timeout: 4000 });
      await sleep(180);
      await liveShot(`sec-mobile-${tab}.png`);
    }
    await page.evaluate(() => document.querySelector('.nav-item[data-tab="fights"]')?.click());
    await page.locator('#tab-fights').waitFor({ state: 'visible', timeout: 4000 });
    await page.locator('#fights-table tbody tr button[data-action="open"]').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#fights-table tbody tr button[data-action="open"]').first().click();
    await page.locator('#fights-viewer').scrollIntoViewIfNeeded();
    const mobileCheck = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const offenders = [];
      if (overflow > 2) {
        for (const node of document.querySelectorAll('body *')) {
          const rect = node.getBoundingClientRect();
          if (rect.width > 0 && rect.right > window.innerWidth + 2) {
            offenders.push(
              `${node.tagName.toLowerCase()}.${String(node.className).split(' ').slice(0, 2).join('.')}#${node.id || ''}:${Math.round(rect.right)}`,
            );
            if (offenders.length >= 8) break;
          }
        }
      }
      const table = document.querySelector('#tab-fights table');
      const wrap = table ? table.parentElement : null;
      const wrapInfo = wrap
        ? {
            cls: wrap.className,
            right: Math.round(wrap.getBoundingClientRect().right),
            width: Math.round(wrap.getBoundingClientRect().width),
            overflowX: getComputedStyle(wrap).overflowX,
            parentRight: Math.round(wrap.parentElement.getBoundingClientRect().right),
            parentWidth: Math.round(wrap.parentElement.getBoundingClientRect().width),
          }
        : null;
      return { overflow, offenders, wrapInfo };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    assert.ok(
      mobileCheck.overflow <= 2,
      `sin scroll horizontal en móvil con el visor (overflow=${mobileCheck.overflow}; ${mobileCheck.offenders.join(', ')}; wrap=${JSON.stringify(mobileCheck.wrapInfo)})`,
    );
  });

  await t.test('onboarding, sistema: salud, auditoría y rotación de token; vista móvil', async () => {
    // Onboarding: con cuenta activa empieza en la estrategia (paso 2 de 3) y marca onboardingDone.
    await page.locator('#onboarding-btn').click();
    const onboarding = page.locator('#onboarding-modal');
    await onboarding.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await onboarding.innerText(), /Paso 2 de 3/);
    assert.equal(await onboarding.locator('#onb-close').count(), 1, 'una sola salida (X) sin Omitir duplicado');
    assert.equal(await onboarding.locator('#onb-skip').count(), 0);
    await sleep(250);
    await shot('07-onboarding.png');
    await onboarding.locator('#onb-strategy').selectOption('ask');
    await onboarding.locator('#onb-save-strategy').click();
    await page.waitForFunction(() => /guardada/i.test(document.getElementById('onb-strategy-note')?.textContent || ''), null, {
      timeout: 8000,
    });
    await onboarding.locator('#onb-next').click();
    assert.match(await onboarding.innerText(), /Paso 3 de 3/);
    await onboarding.locator('#onb-finish').click();
    await onboarding.waitFor({ state: 'detached', timeout: 5000 });
    const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('labruta_prefs_v1') || '{}'));
    assert.equal(prefs.onboardingDone, true);

    // Sistema: salud y auditoría.
    await page.locator('.nav-item[data-tab="system"]').click();
    await page.locator('#system-summary').waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('#health-root.health-grid').waitFor({ state: 'visible', timeout: 10_000 });
    const healthText = await page.locator('#health-root').innerText();
    assert.match(healthText, /Servicio/);
    assert.match(healthText, /Memoria RAM/);
    assert.match(healthText, /Disco/);
    assert.match(healthText, /Lock del bot/);
    assert.match(healthText, /Scheduler/);
    await openDensitySection(page, 'system-sec-audit-toggle');
    await page.locator('#audit-table tbody tr').first().waitFor({ state: 'visible', timeout: 10_000 });
    let auditText = await page.locator('#audit-table').innerText();
    let auditRaw = '';
    const auditDiag = () => {
      try {
        auditRaw = readFileSync(path.join(panel.dir, 'data', 'audit.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .slice(-12)
          .join('\n');
      } catch {
        auditRaw = 'sin audit.jsonl';
      }
      return `TABLA=${auditText.slice(0, 700)} ARCHIVO=${auditRaw.slice(-1400)}`;
    };
    if (!/Sincronización/.test(auditText)) {
      await sleep(1500);
      auditText = await page.locator('#audit-table').innerText();
    }
    assert.match(auditText, /Sincronización/, auditDiag());
    assert.match(auditText, /Login guiado/, auditDiag());
    // Nuevas acciones (p. ej. grabaciones) pueden desplazar la de level-up: se filtra por acción.
    if (!/Mejora elegida/.test(auditText)) {
      const options = await page
        .locator('#audit-action option')
        .evaluateAll((els) => els.map((el) => ({ value: el.value, label: `${el.textContent || ''} ${el.value}` })));
      const match = options.find((option) => /levelup|mejora/i.test(option.label));
      if (match) {
        await page.locator('#audit-action').selectOption(match.value);
        await waitFor(
          () =>
            page
              .locator('#audit-table')
              .innerText()
              .then((text) => /Mejora elegida/.test(text)),
          { timeoutMs: 6000, label: 'auditoría filtrada por level-up' },
        );
        auditText = await page.locator('#audit-table').innerText();
        await page.locator('#audit-action').selectOption('');
        await waitFor(
          () =>
            page
              .locator('#audit-table')
              .innerText()
              .then((text) => /Sincronización/.test(text)),
          { timeoutMs: 6000, label: 'auditoría sin filtro' },
        );
      }
    }
    assert.match(auditText, /Mejora elegida/, auditDiag());
    assert.equal(auditText.includes(TOKEN), false);
    // La auditoría completa (archivo) incluye también el login y las acciones de creación.
    const auditFileText = existsSync(path.join(panel.dir, 'data', 'audit.jsonl'))
      ? readFileSync(path.join(panel.dir, 'data', 'audit.jsonl'), 'utf8')
      : '';
    assert.match(auditFileText, /"action":"auth\.login"/);
    assert.match(auditFileText, /"action":"account\.creation\.create"/);
    assert.match(auditFileText, /"action":"account\.creation\.buy_slot"/);
    await clearToasts();
    await sleep(300);
    await shot('08-sistema.png');

    // Rotación de token desde el panel: muestra el nuevo token una vez y la sesión sigue viva.
    await openDensitySection(page, 'system-sec-risk-toggle');
    await page.locator('#rotate-token-btn').click();
    await confirmModal('Rotar token');
    const tokenModal = page.locator('#modal:not([hidden])');
    await tokenModal.locator('#rotated-token').waitFor({ state: 'visible', timeout: 10_000 });
    const newToken = (await tokenModal.locator('#rotated-token').innerText()).trim();
    assert.ok(newToken.length >= 32);
    assert.notEqual(newToken, TOKEN);
    await tokenModal.getByRole('button', { name: 'He guardado el token' }).click();
    await page.waitForFunction(() => document.getElementById('modal')?.hidden === true, null, { timeout: 5000 });
    assert.match(readFileSync(panel.envFile, 'utf8'), new RegExp(`WEB_ADMIN_TOKEN=${newToken}`));
    // La sesión rotada sigue operando (cookie y CSRF nuevos).
    await page.locator('#onboarding-btn').waitFor({ state: 'attached' });
    await page.locator('.nav-item[data-tab="automation"]').click();
    await openDensitySection(page, 'automation-sec-risk-toggle');
    await page.locator('#setting-strategy').waitFor({ state: 'visible' });
    await page.locator('#settings-form button[type="submit"]').click();
    await page.waitForFunction(
      () => [...document.querySelectorAll('.toast')].some((el) => /Parámetros guardados/.test(el.textContent || '')),
      null,
      { timeout: 8000 },
    );
    await clearToasts();
    await sleep(400);
    await shot('06-automatizacion.png');

    // Vista móvil: drawer, navegación y sin desbordes horizontales.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#menu-btn').click();
    await page.waitForFunction(() => document.getElementById('sidebar')?.classList.contains('open'), null, { timeout: 5000 });
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    await page.waitForFunction(() => !document.getElementById('sidebar')?.classList.contains('open'), null, { timeout: 5000 });
    await page.locator('#dash-stats .stat').first().waitFor({ state: 'visible', timeout: 8000 });
    await clearToasts();
    await sleep(350);
    await shot('09-movil-resumen.png');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, `sin scroll horizontal en móvil (overflow=${overflow})`);
    await page.locator('#menu-btn').click();
    await page.waitForFunction(() => document.getElementById('sidebar')?.classList.contains('open'), null, { timeout: 5000 });
    assert.equal(await page.locator('#drawer-backdrop').isVisible(), true);
    await page.locator('.nav-item[data-tab="brutes"]').click();
    await page.waitForFunction(() => !document.getElementById('sidebar')?.classList.contains('open'), null, { timeout: 5000 });
    await page.locator('#tab-brutes').waitFor({ state: 'visible' });
    await clearToasts();
    await sleep(300);
    await shot('10-movil-brutos.png');
    await page.locator('#menu-btn').click();
    await page.waitForFunction(() => document.getElementById('sidebar')?.classList.contains('open'), null, { timeout: 5000 });
    await page.locator('#sidebar-close').click();
    await page.waitForFunction(() => !document.getElementById('sidebar')?.classList.contains('open'));
    expectNoPageErrors();
  });

  await t.test('asistente de login con credenciales, renovación automática y eliminación (worker real contra mock)', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const E2E_SECRET = 'E2e-Passw0rd-UNICA-445566';
    mock.state.auth = 'login';
    mock.state.loginBehavior = 'ok';
    mock.state.loginUser = 'e2e-user';
    mock.state.loginPass = E2E_SECRET;
    try {
      await page.locator('.nav-item[data-tab="accounts"]').click();
      // Con una cuenta activa, «Añadir cuenta» está plegado tras su botón.
      const addDetails = page.locator('#add-account-details');
      await addDetails.waitFor({ state: 'attached', timeout: 8000 });
      if (!(await addDetails.evaluate((node) => node.open))) await addDetails.locator('summary').click();
      await page.locator('#account-username').waitFor({ state: 'visible', timeout: 8000 });
      await page.locator('#account-username').fill('e2e-user');
      await page.locator('#account-password').fill(E2E_SECRET);
      // Mostrar/ocultar contraseña.
      assert.equal(await page.locator('#account-password').getAttribute('type'), 'password');
      await page.locator('[data-toggle-password="account-password"]').click();
      assert.equal(await page.locator('#account-password').getAttribute('type'), 'text');
      await page.locator('[data-toggle-password="account-password"]').click();
      assert.equal(await page.locator('#account-password').getAttribute('type'), 'password');
      await page.locator('#account-label').fill('E2E Cuenta');
      await page.locator('#account-id').fill('e2e-cuenta');
      await page.locator('#account-save-credentials').check();
      await page.locator('#account-add-btn').click();
      await page.locator('.auth-assistant').waitFor({ state: 'visible', timeout: 8000 });
      await page.waitForFunction(
        () => {
          const msg = document.getElementById('auth-assistant-msg');
          return msg && /añadida con sesión activa|sesión iniciada|sincronizados/i.test(msg.textContent || '');
        },
        null,
        { timeout: 90_000 },
      );
      assert.ok(!(await page.locator('.auth-assistant').innerText()).includes(E2E_SECRET), 'la contraseña no aparece en el asistente');
      await page.locator('#auth-assistant-close').click();
      const card = page.locator('#accounts-list .account-card', { hasText: 'E2E Cuenta' });
      await card.waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForFunction(
        () => {
          const c = [...document.querySelectorAll('#accounts-list .account-card')].find((el) => /E2E Cuenta/.test(el.textContent || ''));
          return (
            c &&
            /Sesión activa/.test(c.textContent || '') &&
            /Credenciales cifradas/.test(c.textContent || '') &&
            /e2e-user/.test(c.textContent || '')
          );
        },
        null,
        { timeout: 15_000 },
      );
      assert.ok(!(await card.innerText()).includes(E2E_SECRET));
      await clearToasts();
      await sleep(300);
      await shot('11-cuentas-login.png');
      await page.setViewportSize({ width: 390, height: 844 });
      await sleep(300);
      await shot('12-movil-cuentas-login.png');
      await page.setViewportSize({ width: 1440, height: 900 });
      const accountsFile = path.join(panel.dir, 'data', 'accounts.json');
      const account = JSON.parse(readFileSync(accountsFile, 'utf8')).accounts['e2e-cuenta'];
      assert.ok(account, 'cuenta creada');
      assert.equal(account.session.state, 'active');
      assert.ok(account.session.lastLoginAt);
      assert.ok(account.session.nextKeepaliveAt);
      const credFile = path.join(panel.dir, 'data', 'credentials.json');
      const credRaw = readFileSync(credFile, 'utf8');
      assert.ok(!credRaw.includes(E2E_SECRET), 'credenciales cifradas en disco');
      assert.ok(/"iv"/.test(credRaw) && /"tag"/.test(credRaw) && /"data"/.test(credRaw));
      assert.ok(!readFileSync(accountsFile, 'utf8').includes(E2E_SECRET));

      // Renovar sin caducidad: recupera con el perfil existente.
      const loginsBefore = mock.recorded.logins;
      await card.locator('button[data-account-action="renew"]').click();
      await page.waitForFunction(
        () => {
          const msg = document.getElementById('auth-assistant-msg');
          return msg && /renovada|sigue activa/i.test(msg.textContent || '');
        },
        null,
        { timeout: 60_000 },
      );
      await page.locator('#auth-assistant-close').click();
      assert.equal(mock.recorded.logins, loginsBefore, 'renovar con perfil válido no vuelve a enviar credenciales');

      // Forzar caducidad y renovar: usa las credenciales cifradas descifradas en memoria.
      mock.state.auth = 'expired';
      await page.locator('#accounts-list .account-card', { hasText: 'E2E Cuenta' }).locator('button[data-account-action="renew"]').click();
      await page.waitForFunction(
        () => {
          const msg = document.getElementById('auth-assistant-msg');
          return msg && /renovada automáticamente|credenciales cifradas/i.test(msg.textContent || '');
        },
        null,
        { timeout: 90_000 },
      );
      await page.locator('#auth-assistant-close').click();
      assert.equal(mock.recorded.logins, loginsBefore + 1, 'la renovación automática usó las credenciales guardadas');
      const afterRenew = JSON.parse(readFileSync(accountsFile, 'utf8')).accounts['e2e-cuenta'];
      assert.equal(afterRenew.session.state, 'active');
      assert.ok(!readFileSync(credFile, 'utf8').includes(E2E_SECRET));

      // Eliminar cuenta: borra perfil y credenciales cifradas.
      const profilePath = path.resolve(ROOT, account.profileDir);
      await page.locator('#accounts-list .account-card', { hasText: 'E2E Cuenta' }).locator('button[data-account-action="remove"]').click();
      await confirmModal('Eliminar cuenta');
      await page.waitForFunction(
        () => ![...document.querySelectorAll('#accounts-list .account-card')].some((el) => /E2E Cuenta/.test(el.textContent || '')),
        null,
        { timeout: 15_000 },
      );
      assert.equal(existsSync(profilePath), false, 'el perfil de navegador se borró');
      const afterDelete = JSON.parse(readFileSync(accountsFile, 'utf8'));
      assert.equal(afterDelete.accounts['e2e-cuenta'], undefined);
      const credAfter = existsSync(credFile) ? readFileSync(credFile, 'utf8') : '';
      assert.ok(!/"e2e-cuenta"/.test(credAfter));
      expectNoPageErrors();
    } finally {
      mock.state.auth = 'ok';
      mock.state.loginBehavior = 'any';
      mock.state.loginUser = null;
      mock.state.loginPass = null;
    }
  });

  await t.test('etiqueta de cuenta con HTML se escapa en el selector de cuenta', async () => {
    const LABEL = '</select><img src="x">';
    const created = await page.evaluate(async (label) => {
      const session = await (await fetch('/api/auth/session')).json();
      const res = await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
        body: JSON.stringify({ label, id: 'xss-probe' }),
      });
      return { status: res.status, body: await res.json() };
    }, LABEL);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await page.reload();
    await page.waitForFunction(
      (label) => [...document.querySelectorAll('#account-select option')].some((o) => o.textContent === label),
      LABEL,
      { timeout: 10_000 },
    );
    assert.equal(await page.locator('img[src="x"]').count(), 0, 'la etiqueta no inyecta HTML en el selector');
    assert.equal(await page.locator('#account-select option[value="xss-probe"]').innerText(), LABEL);
    expectNoPageErrors();
  });

  await t.test('torneo automático: interruptor Normal, botón por cuenta con confirmación y descripciones en la ficha', async () => {
    // Interruptor global en modo Normal, en Automatización (guarda AUTO_TOURNAMENT_REGISTER=on|off al instante).
    await page.locator('#mode-toggle [data-mode="normal"]').click();
    await page.locator('.nav-item[data-tab="automation"]').click();
    const tournamentSwitch = page.locator('#auto-step-tournament');
    await tournamentSwitch.waitFor({ state: 'visible', timeout: 10_000 });
    // En Normal la automatización se explica sin siglas técnicas.
    const normalAutomationText = await page.locator('#tab-automation').innerText();
    assert.doesNotMatch(normalAutomationText, /\bTTL\b|DRY_RUN|systemd|webhook/i, 'Automatización Normal sin jerga técnica');
    assert.match(await page.locator('#auto-step-sync-desc').innerText(), /anticuado/i);
    assert.equal(await tournamentSwitch.isChecked(), true, 'AUTO_TOURNAMENT_REGISTER=on por defecto');
    await tournamentSwitch.uncheck();
    await waitFor(() => /AUTO_TOURNAMENT_REGISTER=off/.test(readFileSync(panel.envFile, 'utf8')), { label: 'AUTO_TOURNAMENT_REGISTER=off en .env' });
    await tournamentSwitch.check();
    await waitFor(() => /AUTO_TOURNAMENT_REGISTER=on/.test(readFileSync(panel.envFile, 'utf8')), { label: 'AUTO_TOURNAMENT_REGISTER=on en .env' });

    // Botón «Inscribir a torneo» por cuenta en modo Avanzado, con confirmación.
    await page.locator('#mode-toggle [data-mode="advanced"]').click();
    await page.locator('.nav-item[data-tab="accounts"]').click();
    const accountRegisterBtn = page.locator('button[data-account-action="tournament"]').first();
    await accountRegisterBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await accountRegisterBtn.click();
    const confirmRegister = page.locator('.modal button', { hasText: 'Inscribir' }).last();
    await confirmRegister.waitFor({ state: 'visible', timeout: 5000 });
    await page.evaluate(() => document.querySelectorAll('#toast-container .toast').forEach((node) => node.remove()));
    await confirmRegister.click();
    await waitFor(
      () => page.evaluate(() => [...document.querySelectorAll('.toast')].some((el) => /Torneo:|No se pudo inscribir/.test(el.textContent || ''))),
      { timeoutMs: 30_000, label: 'toast de inscripción por cuenta' },
    );

    // Ficha: nombres y descripciones en español desde el catálogo, motivo si no hay texto y levelUps[].
    const stateFile = panel.stateFile;
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    state.brutes.BrutoUno.build = {
      level: 7,
      hp: 60,
      strength: 5,
      agility: 4,
      speed: 5,
      weapons: ['Knife', 'Scimitar'],
      skills: [],
      pets: [],
      destiny: null,
      xpCurrent: null,
      xpNeeded: null,
      rankingPosition: null,
      items: [
        { kind: 'weapon', name: 'Knife', label: 'Knife', description: null, effect: null, icon: null },
        { kind: 'weapon', name: 'Scimitar', label: 'Scimitar', description: null, effect: null, icon: null },
        { kind: 'stat', name: 'HP', label: '+12 en Vida', description: null, effect: null, icon: null },
        { kind: 'weapon', name: 'Laser', label: 'Laser', description: null, effect: null, icon: null },
      ],
      fate: [
        { level: 2, kind: 'stat', name: 'HP', label: '+12 en Vida' },
        { level: 3, kind: 'weapon', name: 'Scimitar', label: 'Scimitar' },
        { level: 4, kind: 'weapon', name: 'Knife', label: 'Knife' },
      ],
      source: 'cell_dom',
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(stateFile, JSON.stringify(state));
    await page.reload();
    await page.locator('.nav-item[data-tab="brutes"]').click();
    await page.locator('#tab-brutes').waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('#account-select').selectOption('').catch(() => undefined);
    await page.locator('#tab-brutes [data-open-brute="BrutoUno"]:visible').first().click({ timeout: 15_000 });
    const ficha = page.locator('#brute-detail-root');
    await ficha.locator('.item-card-name', { hasText: 'Cuchillo' }).first().waitFor({ state: 'visible', timeout: 10_000 });
    await ficha.locator('.item-card-name', { hasText: 'Cimitarra' }).first().waitFor({ state: 'visible' });
    const fichaText = await ficha.innerText();
    assert.match(fichaText, /Arma ligera y afilada/);
    assert.match(fichaText, /Sable curvo ligero/);
    assert.match(fichaText, /Vida/);
    assert.match(fichaText, /Descripción no disponible: Sin descripción verificada/);
    assert.match(fichaText, /Subida de Velocidad/);
    expectNoPageErrors();
  });

  await t.test('frescura: interruptores inmediatos y cambio del sitio visible en la ficha sin pulsar nada (Normal)', async () => {
    await page.locator('#mode-toggle [data-mode="normal"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
    await page.locator('.nav-item[data-tab="automation"]').click();
    for (const id of ['sync', 'fights', 'levelUp', 'tournament']) {
      await page.locator(`#auto-step-${id}`).waitFor({ state: 'visible', timeout: 10_000 });
    }
    assert.equal(await page.locator('#automation-flow .flow-step').count(), 5, 'orden real del flujo visible');
    // Cada interruptor guarda al instante (sin botón guardar).
    const fights = page.locator('#auto-step-fights');
    await fights.uncheck();
    await waitFor(() => /RUN_FIGHTS=false/.test(readFileSync(panel.envFile, 'utf8')), { label: 'RUN_FIGHTS=false en .env' });
    await fights.check();
    await waitFor(() => /RUN_FIGHTS=true/.test(readFileSync(panel.envFile, 'utf8')), { label: 'RUN_FIGHTS=true en .env' });
    // En Normal no hay botones de refresco.
    assert.equal(await page.locator('#refresh-btn').isVisible(), false, 'botón Actualizar oculto en Normal');

    // El sitio simulado cambia el perfil de BrutoUno (arma nueva) y el panel tiene un dato viejo.
    mock.state.brutes.BrutoUno = {
      level: 9,
      xp: 0,
      fightsLeft: 0,
      levelUpPending: false,
      tournament: 'registered',
      rank: 11,
      ascensions: 0,
      fate: [],
      profile: { hp: 77, strength: 3, agility: 4, speed: 5, weapons: ['Knife'], skills: ['Treat'], pets: [] },
    };
    const stale = JSON.parse(readFileSync(panel.stateFile, 'utf8'));
    stale.brutes.BrutoUno.build = {
      level: 2,
      weapons: ['sai'],
      skills: ['treat'],
      pets: [],
      items: [{ kind: 'weapon', name: 'Sai', label: 'Sai', description: null, effect: null, icon: null }],
      source: 'cell_dom',
      updatedAt: '2020-01-01T00:00:00.000Z',
    };
    if (stale.brutes.BrutoUno.lastKnown) stale.brutes.BrutoUno.lastKnown.updatedAt = '2020-01-01T00:00:00.000Z';
    writeFileSync(panel.stateFile, JSON.stringify(stale));
    // Activar la sincronización automática con TTL de 1 s (el panel relee .env en cada petición).
    const envNow = readFileSync(panel.envFile, 'utf8')
      .replace(/AUTO_SYNC=.*/, 'AUTO_SYNC=true')
      .replace(/SYNC_TTL_SECONDS=.*/, 'SYNC_TTL_SECONDS=30');
    writeFileSync(panel.envFile, envNow);

    await page.locator('.nav-item[data-tab="brutes"]').click();
    await page.locator('#tab-brutes [data-open-brute="BrutoUno"]:visible').first().click({ timeout: 15_000 });
    const ficha = page.locator('#brute-detail-root');
    await ficha.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await ficha.locator('[data-brute-sync]:visible').count(), 0, 'sin botón Sincronizar visible en Normal');
    assert.equal(await ficha.locator('[data-tournament-sync]:visible').count(), 0, 'sin botón Sincronizar torneos visible en Normal');
    // El refresco perezoso/automático actualiza la ficha por SSE sin pulsar nada.
    await ficha.locator('.item-card-name', { hasText: 'Cuchillo' }).first().waitFor({ state: 'visible', timeout: 30_000 });
    await waitFor(
      () => ficha.locator('#brute-fresh').innerText().then((text) => /Leído/.test(text)),
      { timeoutMs: 15_000, label: 'insignia «Leído hace…» tras completar la sincronización' },
    );
    expectNoPageErrors();
  });

  await t.test('densidad Avanzado: resumen, secciones plegables y cada opción original accesible', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#mode-toggle [data-mode="advanced"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');

    // Automatización Avanzado.
    await page.locator('.nav-item[data-tab="automation"]').click();
    const autoSummary = page.locator('#automation-summary');
    await autoSummary.waitFor({ state: 'visible', timeout: 10_000 });
    assert.match(await autoSummary.innerText(), /Automatización (completa|parcial|desactivada)/);
    assert.equal(await page.locator('#automation-summary-meta .badge').count(), 3, 'resumen con 3 datos clave');
    assert.equal(await page.locator('#automation-sec-steps-toggle').getAttribute('aria-expanded'), 'true');
    for (const id of ['sync', 'fights', 'levelUp', 'tournament']) {
      await page.locator(`#auto-step-${id}`).waitFor({ state: 'visible', timeout: 8000 });
    }
    assert.equal(await page.locator('#automation-sec-flow-panel').isVisible(), false, 'secciones cerradas por defecto');
    await openDensitySection(page, 'automation-sec-flow-toggle');
    assert.equal(await page.locator('#automation-flow .flow-step').count(), 5);
    await page.locator('#automation-last [data-last-step]').first().waitFor({ state: 'visible' });
    await openDensitySection(page, 'automation-sec-schedule-toggle');
    for (const id of ['sched-enabled', 'sched-time', 'sched-jitter', 'sched-save', 'sched-reload']) {
      await page.locator(`#${id}`).waitFor({ state: 'visible', timeout: 5000 });
    }
    assert.equal(await page.locator('#sched-note').count(), 1, 'nota de cambios sin aplicar presente');
    assert.equal(await page.locator('input[name="sched-day"]').count(), 7);
    await openDensitySection(page, 'automation-sec-status-toggle');
    await page.locator('#scheduler-info .sched-item').first().waitFor({ state: 'visible', timeout: 8000 });
    assert.ok((await page.locator('#scheduler-info .sched-item').count()) >= 6);
    await page.locator('#settings-readonly .kv').first().waitFor({ state: 'visible' });
    await openDensitySection(page, 'automation-sec-notify-toggle');
    await page.locator('#webhooks-list .kv').first().waitFor({ state: 'visible' });
    await page.locator('#webhook-test-btn').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#webhook-test-result').count(), 1);
    assert.ok((await page.locator('input[name="notify-event"]').count()) >= 8);
    assert.ok((await page.locator('#notify-events .notify-group').count()) >= 3, 'eventos divididos en subgrupos');
    await openDensitySection(page, 'automation-sec-risk-toggle');
    for (const id of ['setting-dryrun', 'setting-strategy', 'settings-save']) {
      await page.locator(`#${id}`).waitFor({ state: 'visible', timeout: 5000 });
    }
    // Teclado: Enter abre una sección cerrada y Espacio la vuelve a cerrar.
    const flowToggle = page.locator('#automation-sec-flow-toggle');
    await flowToggle.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('automation-sec-flow-toggle')?.getAttribute('aria-expanded') === 'false');
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.getElementById('automation-sec-flow-toggle')?.getAttribute('aria-expanded') === 'true');
    expectNoPageErrors();

    // Salud del sistema Avanzado.
    await page.locator('.nav-item[data-tab="system"]').click();
    const sysSummary = page.locator('#system-summary');
    await sysSummary.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => /Sistema estable|Revisa el sistema|Atención requerida/.test(document.getElementById('system-summary')?.textContent || ''), null, { timeout: 10_000 });
    assert.equal(await page.locator('#system-summary-meta .badge').count(), 3, 'resumen con 3 datos clave');
    assert.equal(await page.locator('#system-sec-health-toggle').getAttribute('aria-expanded'), 'true');
    await page.locator('#health-root .health-item').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('#system-sec-audit-panel').isVisible(), false, 'auditoría cerrada por defecto');
    await openDensitySection(page, 'system-sec-data-toggle');
    await page.locator('#health-extra').getByText('Archivos de datos').waitFor({ state: 'visible' });
    await openDensitySection(page, 'system-sec-security-toggle');
    await page.locator('#security-info .kv').first().waitFor({ state: 'visible' });
    await page.locator('#open-onboarding').waitFor({ state: 'visible' });
    await openDensitySection(page, 'system-sec-backups-toggle');
    await page.locator('#backup-now').waitFor({ state: 'visible' });
    await page.locator('#backups-root').waitFor({ state: 'visible' });
    await openDensitySection(page, 'system-sec-audit-toggle');
    await page.locator('#audit-action').waitFor({ state: 'visible' });
    await page.locator('#audit-table tbody tr').first().waitFor({ state: 'visible', timeout: 10_000 });
    await openDensitySection(page, 'system-sec-risk-toggle');
    await page.locator('#rotate-token-btn').waitFor({ state: 'visible' });
    for (const toggle of ['system-sec-health-toggle', 'system-sec-data-toggle', 'system-sec-security-toggle', 'system-sec-backups-toggle', 'system-sec-audit-toggle', 'system-sec-risk-toggle']) {
      const button = page.locator(`#${toggle}`);
      const controls = await button.getAttribute('aria-controls');
      assert.ok(controls && (await page.locator(`#${controls}`).count()) === 1, `${toggle} debe apuntar a su panel`);
    }
    expectNoPageErrors();
  });
});
