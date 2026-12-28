// E2E de los modos Normal y Avanzado con Playwright contra panel temporal y mock local.
// Cubre: primer arranque, asistente de 3 pasos, cambio de modo y persistencia en
// servidor + localStorage, tareas habituales en Normal (añadir cuenta, renovar,
// ejecutar ahora con confirmación, elegir mejora, ver pelea), opciones avanzadas,
// restaurar valores por defecto, acciones de riesgo con confirmación, enlaces
// profundos y accesibilidad básica. Nunca contacta el sitio real.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startMockSite } from '../helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOKEN = 'token-admin-modes-0123456789abcdef0123456789';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function waitFor(check, { timeoutMs = 15_000, intervalMs = 120, label = 'condición' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Tiempo agotado esperando: ${label}`);
    await sleep(intervalMs);
  }
}

function seedState(file) {
  const iso = new Date().toISOString();
  writeFileSync(
    file,
    JSON.stringify(
      {
        schemaVersion: 1,
        createdAt: iso,
        updatedAt: iso,
        brutes: {
          BrutoUno: {
            id: 'BrutoUno',
            name: 'BrutoUno',
            firstSeenAt: iso,
            lastSeenAt: iso,
            lastKnown: { level: 7, xp: null, fightsLeft: 1, wins: 1, losses: 1, updatedAt: iso },
            days: {},
            totals: { fightsCompleted: 2, wins: 1, losses: 1, tournamentRegistrations: 0, levelUpsCompleted: 0 },
            levelUps: [],
            fights: [],
          },
        },
        runs: [],
      },
      null,
      2,
    ),
  );
}

async function startPanel({ mockUrl }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-modes-'));
  const port = await freePort();
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'state.json');
  seedState(stateFile);
  const envFile = path.join(dir, '.env');
  writeFileSync(
    envFile,
    [
      `WEB_ADMIN_TOKEN=${TOKEN}`,
      `BASE_URL=${mockUrl}`,
      'DRY_RUN=false',
      'LEVEL_UP_STRATEGY=manual',
      'HEADLESS=true',
      'SCHEDULE_JITTER_MAX_SECONDS=300',
      'AUTO_SYNC=false',
      '',
    ].join('\n'),
  );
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
    LOCK_FILE: path.join(dataDir, 'bot.lock'),
    LOG_DIR: path.join(dir, 'logs'),
    JOBS_FILE: path.join(dataDir, 'jobs.json'),
    AUDIT_FILE: path.join(dataDir, 'audit.jsonl'),
    SCHEDULER_FILE: path.join(dataDir, 'schedule.json'),
    BACKUP_DIR: path.join(dir, 'backups'),
    BACKUP_KEEP: '3',
    SCHEDULER_CTL: 'off',
    AUTO_SYNC: 'false',
    SCHEDULER_UNIT_DIR: path.join(dir, 'units'),
    DRY_RUN: 'false',
    HEADLESS: 'true',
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

test('E2E modos Normal y Avanzado', { timeout: 300_000 }, async (t) => {
  const mock = await startMockSite({
    auth: 'ok',
    brutes: { Brutus: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: true, tournament: 'none' } },
    unlockFights: 1,
    gold: 1200,
    bruteLimit: 1,
    fightAnimationMs: 600,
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
  const shotsDir = process.env.E2E_SCREENSHOTS;
  const shot = async (name) => {
    if (!shotsDir) return;
    mkdirSync(shotsDir, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await page.screenshot({ path: path.join(shotsDir, name), fullPage: true });
  };
  const confirmModal = async (name) => {
    const modal = page.locator('#modal:not([hidden])');
    await modal.waitFor({ state: 'visible', timeout: 6000 });
    await modal.getByRole('button', { name, exact: true }).click();
  };
  const prefsFile = () => path.join(panel.dir, 'data', 'ui-prefs.json');
  const toastText = () => page.locator('#toast-container').innerText();

  // ---------------------------------------------------------------------
  await t.test('primer arranque en Normal, asistente de 3 pasos y navegación de 6 entradas', async () => {
    await page.goto(panel.base, { waitUntil: 'domcontentloaded' });
    await page.locator('#login-view').waitFor({ state: 'visible' });
    await page.locator('#login-token').fill(TOKEN);
    await page.locator('#login-submit').click();
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });

    // Modo Normal por defecto: 6 entradas primarias y todas las secciones visibles.
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
    const visiblePrimary = await page.locator('.nav-primary:visible').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab')));
    assert.deepEqual(visiblePrimary, ['dashboard', 'brutes', 'fights', 'tournaments', 'automation', 'system']);
    const visibleNav = await page.locator('.nav-item[data-tab]:visible').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab')));
    assert.equal(visibleNav.length, 14, 'Normal muestra la experiencia completa');
    for (const tab of ['creation', 'ranks', 'clan', 'runs', 'live', 'logs', 'settings', 'accounts']) {
      assert.ok(visibleNav.includes(tab), `${tab} visible en Normal`);
    }
    await page.locator('#dash-headline').waitFor({ state: 'visible', timeout: 10_000 });
    assert.match(await page.locator('#dash-headline').innerText(), /Todo en orden|Necesita algo de ti|Trabajando ahora|Sin ejecuciones/);
    assert.equal(await page.locator('#dash-stats .stat').count(), 5, '5 KPIs de hoy');
    // Estado global del bot visible en la barra superior; selector de cuenta oculto con una sola cuenta.
    await page.locator('#global-status').waitFor({ state: 'visible', timeout: 8000 });
    const statusText = await page.locator('#global-status').innerText();
    assert.ok(statusText.trim().length > 0 && !/Cargando/.test(statusText), `estado global resuelto (${statusText})`);
    assert.equal(await page.locator('#account-picker-wrap').isVisible(), false, 'selector de cuenta oculto con 0 o 1 cuenta');

    // Asistente de primera configuración (3 pasos): añadir cuenta -> estrategia -> automático.
    const onboarding = page.locator('#onboarding-modal');
    if (!(await onboarding.isVisible().catch(() => false))) await page.locator('#onboarding-btn').click();
    await onboarding.waitFor({ state: 'visible', timeout: 6000 });
    assert.match(await onboarding.innerText(), /Paso 1 de 3/);
    await onboarding.locator('#onb-username').fill('modes-user');
    await onboarding.locator('#onb-password').fill('modes-pass');
    await onboarding.locator('#onb-label').fill('Cuenta Modos');
    await onboarding.locator('#onb-add-account').click();
    await waitFor(async () => /Cuenta Modos/.test(await onboarding.innerText()), {
      timeoutMs: 90_000,
      label: 'alta de cuenta desde asistente',
    });
    await onboarding.locator('#onb-next').click();
    assert.match(await onboarding.innerText(), /Paso 2 de 3/);
    await onboarding.locator('#onb-strategy').selectOption('ask');
    await onboarding.locator('#onb-save-strategy').click();
    await page.waitForFunction(() => /guardada/i.test(document.getElementById('onb-strategy-note')?.textContent || ''), null, {
      timeout: 8000,
    });
    await onboarding.locator('#onb-next').click();
    assert.match(await onboarding.innerText(), /Paso 3 de 3/);
    await onboarding.locator('#onb-auto').check();
    await onboarding.locator('#onb-auto-time').fill('01:30');
    await onboarding.locator('#onb-save-auto').click();
    await sleep(300);
    if (
      await page
        .locator('#modal:not([hidden])')
        .isVisible()
        .catch(() => false)
    ) {
      await confirmModal('Activar automático');
    }
    await page.waitForFunction(() => /Preferencia guardada/.test(document.getElementById('onb-auto-note')?.textContent || ''), null, {
      timeout: 8000,
    });
    await onboarding.locator('#onb-finish').click();
    await onboarding.waitFor({ state: 'detached', timeout: 5000 });
    const localPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('labruta_prefs_v1') || '{}'));
    assert.equal(localPrefs.onboardingDone, true);
    const schedule = JSON.parse(readFileSync(path.join(panel.dir, 'data', 'schedule.json'), 'utf8'));
    assert.equal(schedule.enabled, true);
    assert.equal(schedule.time, '01:30');
    assert.match(readFileSync(panel.envFile, 'utf8'), /LEVEL_UP_STRATEGY=manual/);
    assert.equal(existsSync(prefsFile()), false, 'la preferencia de modo se guarda al cambiarla');
  });

  await t.test('tareas habituales en Normal: renovar, elegir mejora, ajustes, ejecutar ahora y ver pelea', async () => {
    await page.locator('.nav-item[data-tab="accounts"]').click();
    const card = page.locator('#accounts-list .account-card', { hasText: 'Cuenta Modos' });
    await card.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await card.locator('button[data-account-action="reauth"]').isVisible(), true, 'acciones de sesión visibles en Normal');
    assert.equal(await card.locator('details.account-details').isVisible(), false, 'detalles técnicos ocultos en Normal');
    await card.locator('button[data-account-action="renew"]').click();
    await page.locator('.auth-assistant').waitFor({ state: 'visible', timeout: 10_000 });
    await waitFor(async () => /sesión|renovada|activa/i.test(await page.locator('#auth-assistant-msg').innerText()), {
      timeoutMs: 90_000,
      label: 'renovar sesión desde Normal',
    });
    await page
      .locator('#auth-assistant-close')
      .click()
      .catch(() => undefined);
    await sleep(300);

    // Brutos: tarjetas simples y «Elegir mejora».
    await page.locator('.nav-item[data-tab="brutes"]').click();
    const bruteCard = page.locator('.brute-card', { hasText: 'Brutus' });
    await bruteCard.waitFor({ state: 'visible', timeout: 15_000 });
    assert.ok(/Nivel|Subida pendiente/.test(await bruteCard.innerText()));
    assert.match(await bruteCard.innerText(), /combates restantes/i);
    await bruteCard.locator('button[data-open-brute="Brutus"]').click();
    await page.locator('#brute-detail-root').waitFor({ state: 'visible', timeout: 8000 });
    const back = page.locator('[data-detail-back]').first();
    await back.waitFor({ state: 'visible', timeout: 15_000 });
    await back.click();
    await page.locator('#brutes-normal').waitFor({ state: 'visible', timeout: 8000 });

    // Ajustes Normal: estrategia «Primera opción» y horario visible; guarda en servidor.
    await page.locator('.nav-item[data-tab="settings"]').click();
    await page.locator('#normal-strategy').waitFor({ state: 'visible', timeout: 6000 });
    assert.equal(await page.locator('#normal-strategy').inputValue(), 'ask');
    await page.locator('#normal-strategy').selectOption('first');
    await page.locator('#normal-schedule-enabled').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#normal-schedule-enabled').isChecked(), true);
    assert.equal(await page.locator('#normal-schedule-time').inputValue(), '01:30');
    await page.locator('#normal-settings-save').click();
    await page.waitForFunction(() => /Ajustes guardados/.test(document.getElementById('normal-settings-note')?.textContent || ''), null, {
      timeout: 8000,
    });
    assert.match(readFileSync(panel.envFile, 'utf8'), /LEVEL_UP_STRATEGY=first/);

    // Inicio: «Ejecutar ahora» pide confirmación explícita (riesgo) y ejecuta contra el mock local.
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    const dashRun = page.locator('#tab-dashboard [data-run="run"]').first();
    await dashRun.waitFor({ state: 'visible', timeout: 8000 });
    await dashRun.click();
    await page.locator('#modal:not([hidden])').waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await page.locator('#modal').innerText(), /combates reales/i);
    await page.locator('#modal').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await sleep(200);
    await dashRun.click();
    await confirmModal('Ejecutar real');
    await waitFor(async () => /Trabajo iniciado|encolado/.test(await toastText()), { timeoutMs: 8000, label: 'toast de ejecución' });
    // Espera a que termine la ejecución y se guarde una repetición con vídeo.
    await waitFor(
      () =>
        page.evaluate(async () => {
          const r = await fetch('/api/fights?page=1&pageSize=5', { credentials: 'same-origin' });
          if (!r.ok) return false;
          const d = await r.json();
          return Array.isArray(d.items) && d.items.length > 0 && d.items.some((f) => f.id);
        }),
      { timeoutMs: 90_000, intervalMs: 800, label: 'pelea guardada tras ejecutar ahora' },
    );

    // Combates: últimos combates con resultado, filtros en Normal y botón «Ver repetición».
    await page.locator('.nav-item[data-tab="fights"]').click();
    await page.locator('#fights-table').waitFor({ state: 'visible', timeout: 8000 });
    const openFight = page.locator('#fights-table button[data-action="open"]').first();
    await openFight.waitFor({ state: 'visible', timeout: 15_000 });
    assert.match(await page.locator('#fights-table').innerText(), /Victoria|Derrota|Pendiente/);
    assert.equal(await page.locator('#fights-filters').isVisible(), true, 'filtros visibles en Normal');
    assert.equal((await page.locator('#fights-table tbody tr').count()) <= 5, true);
    await openFight.click();
    await page.locator('#fights-viewer').waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForFunction(
      () => /Reproduciendo|Pausa|Pelea|turno|vs|Brutus/i.test(document.getElementById('fights-viewer')?.textContent || ''),
      null,
      { timeout: 20_000 },
    );
    await shot('ui-normal-pelea.png');
    await page
      .locator('#fights-viewer [data-action="close-viewer"], #fights-viewer .fv-close')
      .first()
      .click()
      .catch(() => undefined);
    await page.locator('.nav-item[data-tab="dashboard"]').click();
    await page.locator('#dash-headline').waitFor({ state: 'visible', timeout: 6000 });
    await shot('ui-normal-inicio.png');

    // Móvil primero en Normal.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(350);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, `sin scroll horizontal en Normal móvil (overflow=${overflow})`);
    const titleHeight = await page.locator('#page-title').evaluate((node) => node.getBoundingClientRect().height);
    assert.ok(titleHeight <= 32, `título móvil en una línea (alto=${titleHeight})`);
    const topbarOverflow = await page.locator('.topbar').evaluate((node) => node.scrollWidth - node.clientWidth);
    assert.ok(topbarOverflow <= 2, `barra superior móvil sin desborde (overflow=${topbarOverflow})`);
    const themeBox = await page.locator('#theme-btn').boundingBox();
    assert.ok(themeBox && themeBox.width >= 32 && themeBox.height >= 32, `tema táctil en móvil (${JSON.stringify(themeBox)})`);
    await shot('ui-normal-movil.png');
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await t.test('cambio a Avanzado, persistencia por usuario, opciones plegables y valores por defecto', async () => {
    await page.locator('#mode-toggle [data-mode="advanced"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
    const visibleNav = await page.locator('.nav-item[data-tab]:visible').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab')));
    assert.ok(visibleNav.includes('automation') && visibleNav.includes('creation') && visibleNav.includes('system'));
    assert.ok(visibleNav.includes('tournaments') && visibleNav.includes('ranks'));
    assert.equal(visibleNav.length, 14);
    await waitFor(() => existsSync(prefsFile()), { timeoutMs: 5000, label: 'ui-prefs.json creado' });
    assert.equal(JSON.parse(readFileSync(prefsFile(), 'utf8')).mode, 'advanced');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('labruta_prefs_v1') || '{}').uiMode), 'advanced');

    // Persistencia tras recargar (la sirve el servidor).
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced', null, { timeout: 8000 });
    assert.equal(await page.locator('.nav-item[data-tab]:visible').count(), 14);

    // Ajustes avanzados: «Detalles técnicos» plegado con secciones y valor por defecto.
    await page.locator('.nav-item[data-tab="settings"]').click();
    await page.locator('#advanced-options-card').waitFor({ state: 'visible', timeout: 8000 });
    const tech = page.locator('#set-tech-details');
    assert.equal(await tech.getAttribute('open'), null, 'Detalles técnicos plegados por defecto');
    await page.locator('#set-tech-details > summary').click();
    assert.notEqual(await tech.getAttribute('open'), null);
    const sections = page.locator('#advanced-options-card details.adv-section');
    assert.ok((await sections.count()) >= 10, 'secciones avanzadas plegables');
    const firstSection = sections.first();
    assert.equal(await firstSection.getAttribute('open'), null);
    await firstSection.locator('summary').click();
    assert.notEqual(await firstSection.getAttribute('open'), null);
    assert.match(await firstSection.innerText(), /Ir a /);
    assert.ok((await page.locator('#advanced-options-card').innerText()).includes('Restaurar valores seguros'));
    await shot('ui-advanced-ajustes.png');

    // Búsqueda rápida en Avanzado: encuentra ajustes además de secciones.
    await page.locator('#quick-search').fill('webhooks');
    await page.locator('#quick-results').waitFor({ state: 'visible', timeout: 4000 });
    assert.match(await page.locator('#quick-results').innerText(), /Webhooks y eventos/);
    await page.locator('#quick-search').fill('');
    await page.keyboard.press('Escape');

    // Restaurar valores por defecto (acción de riesgo con confirmación).
    await page.locator('#advanced-restore-defaults').click();
    await confirmModal('Restaurar valores');
    await waitFor(async () => /Valores seguros restaurados/.test(await toastText()), {
      timeoutMs: 10_000,
      label: 'toast de restauración',
    });
    assert.match(readFileSync(panel.envFile, 'utf8'), /DRY_RUN=true/);
    assert.match(readFileSync(panel.envFile, 'utf8'), /LEVEL_UP_STRATEGY=manual/);
    await sleep(400);
    const resetSchedule = JSON.parse(readFileSync(path.join(panel.dir, 'data', 'schedule.json'), 'utf8'));
    assert.equal(resetSchedule.enabled, false);
    assert.equal(resetSchedule.jitterMaxSeconds, 300);

    // Cuentas en Avanzado: controles completos y borrado con confirmación explícita.
    await page.locator('.nav-item[data-tab="accounts"]').click();
    const card = page.locator('#accounts-list .account-card', { hasText: 'Cuenta Modos' });
    await card.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await card.locator('button[data-account-action="reauth"]').isVisible(), true);
    const removeBtn = card.locator('button[data-account-action="remove"]');
    if (await removeBtn.isVisible().catch(() => false)) {
      await removeBtn.click();
      const modal = page.locator('#modal:not([hidden])');
      await modal.waitFor({ state: 'visible', timeout: 5000 });
      assert.match(await modal.innerText(), /no se puede deshacer/i);
      await modal.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await card.waitFor({ state: 'visible', timeout: 4000 });
    }

    // Móvil en Avanzado (captura comparativa).
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .locator('.nav-item[data-tab="settings"]')
      .click()
      .catch(() => undefined);
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
    await sleep(300);
    await shot('ui-advanced-movil.png');
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await t.test('enlaces profundos, botón atrás y persistencia del modo', async () => {
    await page.locator('#mode-toggle [data-mode="normal"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
    assert.equal(await page.locator('.nav-primary:visible').count(), 6, '6 entradas primarias en Normal');
    await waitFor(() => JSON.parse(readFileSync(prefsFile(), 'utf8')).mode === 'normal', {
      timeoutMs: 5000,
      label: 'preferencia normal en servidor',
    });

    // Enlace profundo en Normal: todas las secciones existen, abre directo sin modal.
    await page.goto(`${panel.base}/#tournaments`, { waitUntil: 'domcontentloaded' });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    const modal = page.locator('#modal:not([hidden])');
    await page.locator('#tab-tournaments').waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await page.locator('#page-title').innerText(), 'Torneos');
    assert.equal(await modal.isVisible().catch(() => false), false, 'sin modal para secciones de Normal');

    // Navegar a otra sección y volver atrás restaura la pestaña anterior.
    await page.locator('.nav-item[data-tab="brutes"]').click();
    await page.locator('#tab-brutes').waitFor({ state: 'visible', timeout: 5000 });
    await page.goBack();
    await page.locator('#tab-tournaments').waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await page.locator('#page-title').innerText(), 'Torneos');

    // Otro enlace profundo (#logs) abre directo.
    await page.goto(`${panel.base}/#logs`, { waitUntil: 'domcontentloaded' });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('#tab-logs').waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await page.locator('#page-title').innerText(), 'Registros');

    // Persistencia del modo tras recargar.
    await page.locator('#mode-toggle [data-mode="advanced"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
    await waitFor(() => JSON.parse(readFileSync(prefsFile(), 'utf8')).mode === 'advanced', {
      timeoutMs: 5000,
      label: 'preferencia avanzada en servidor',
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
    assert.equal(await page.locator('.nav-item[data-tab]:visible').count(), 14);
  });

  await t.test('accesibilidad básica y prefers-reduced-motion', async () => {
    await page.goto(`${panel.base}/#dashboard`, { waitUntil: 'domcontentloaded' });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => Boolean(document.body.dataset.uiMode));
    // Cambiar a Normal desde el conmutador con teclado (Enter).
    const normalBtn = page.locator('#mode-toggle [data-mode="normal"]');
    await normalBtn.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
    assert.equal(await normalBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#mode-toggle [data-mode="advanced"]').getAttribute('aria-pressed'), 'false');

    // Skip link, landmaks y estados ARIA.
    assert.equal(await page.locator('html').getAttribute('lang'), 'es');
    assert.ok(await page.locator('a.skip-link[href="#main-content"]').count());
    assert.ok(await page.locator('nav.nav[aria-label]').count());
    assert.ok(await page.locator('main#main-content').count());
    assert.equal(await page.locator('.nav-item[data-tab="dashboard"]').getAttribute('aria-current'), 'page');
    const runBtn = page.locator('#tab-dashboard [data-run="run"]').first();
    await runBtn.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await runBtn.getAttribute('type'), 'button');

    // Skip link enfocable y foco visible en controles.
    await page.locator('a.skip-link').focus();
    const focusedTag = await page.evaluate(() => document.activeElement?.className || '');
    assert.ok(/skip-link/.test(focusedTag), `skip link enfocable (${focusedTag})`);
    await normalBtn.focus();
    const focus = await normalBtn.evaluate((node) => {
      const s = getComputedStyle(node);
      return { boxShadow: s.boxShadow, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth };
    });
    assert.ok(
      focus.boxShadow !== 'none' || (focus.outlineStyle !== 'none' && Number.parseFloat(focus.outlineWidth) > 0),
      `foco visible en el conmutador de modo (${JSON.stringify(focus)})`,
    );

    // Modal accesible (diálogo de confirmación de riesgo).
    await runBtn.click();
    const modal = page.locator('#modal:not([hidden])');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await modal.getAttribute('role'), 'dialog');
    assert.equal(await modal.getAttribute('aria-modal'), 'true');
    assert.ok(await modal.getAttribute('aria-labelledby'));
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden', timeout: 5000 });

    // Reduce motion: sin transiciones en el interruptor.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const duration = await page.evaluate(() => {
      const node = document.querySelector('.mode-switch-track');
      return node ? getComputedStyle(node).transitionDuration : 'none';
    });
    const durations = duration.split(',').map((value) => Number.parseFloat(value));
    assert.ok(
      durations.every((value) => Number.isFinite(value) && value <= 0.01),
      `transición reducida (${duration})`,
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    assert.deepEqual(pageErrors, [], `errores JavaScript en la página: ${pageErrors.join(' | ')}`);
  });
});
