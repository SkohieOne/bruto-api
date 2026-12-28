// E2E de las mejoras nuevas con Playwright contra panel temporal y mock local:
// Torneos (hoy, historial, filtros, tasa de éxito, gráfico), Rangos (escalera,
// progreso, timeline), ficha de bruto (retrato/fallback, stats, rejillas,
// captura del personaje), cambio de estrategia a prioridad y Normal/Avanzado.
// Capturas opcionales en E2E_SCREENSHOTS (escritorio y móvil).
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
const TOKEN = 'token-admin-features-0123456789abcdef01234567';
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
  const tomorrow = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1))
    .toISOString()
    .slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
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
            lastKnown: { level: 1, xp: 0, fightsLeft: 2, wins: 3, losses: 1, updatedAt: iso },
            rank: 10,
            ascensions: 0,
            rankHistory: [
              {
                at: '2026-12-21T06:10:00.000Z',
                date: '2026-12-21',
                type: 'rank_up',
                verified: true,
                previousLevel: 7,
                newLevel: 1,
                previousRank: 11,
                newRank: 10,
                previousAscensions: 0,
                newAscensions: 0,
                reason: 'rank_increased_and_level_reset',
              },
            ],
            build: {
              level: 1,
              hp: 82,
              strength: 4,
              agility: 6,
              speed: 3,
              weapons: ['sai', 'knife'],
              skills: ['treat', 'armor'],
              pets: ['dog'],
              source: 'cell_dom',
              updatedAt: iso,
            },
            portrait: { ok: false, file: null, capturedAt: null, width: null, height: null, reason: 'element_not_found' },
            days: {},
            totals: { fightsCompleted: 4, wins: 3, losses: 1, tournamentRegistrations: 2, levelUpsCompleted: 4 },
            levelUps: [],
            fights: [],
          },
        },
        runs: [],
        tournaments: [
          {
            brute: 'BrutoUno',
            date: '2026-12-21',
            type: 'daily',
            status: 'completed',
            outcome: 'winner',
            roundReached: 6,
            wins: 6,
            losses: 0,
            place: 1,
            rewardGold: 100,
            rewardXp: 1,
            rounds: 6,
            verified: true,
            source: 'dom',
            registeredAt: '2026-12-20T10:00:00.000Z',
            readAt: '2026-12-21T06:10:00.000Z',
            url: '/BrutoUno/tournament/2026-12-21',
          },
          {
            brute: 'BrutoUno',
            date: '2026-12-20',
            type: 'daily',
            status: 'completed',
            outcome: 'eliminated',
            roundReached: 3,
            wins: 2,
            losses: 1,
            place: 16,
            rewardGold: null,
            rewardXp: null,
            rounds: 6,
            verified: true,
            source: 'dom',
            registeredAt: '2026-12-19T10:00:00.000Z',
            readAt: '2026-12-20T06:10:00.000Z',
            url: '/BrutoUno/tournament/2026-12-20',
          },
          {
            brute: 'BrutoUno',
            date: today,
            type: 'daily',
            status: 'registered',
            outcome: 'unknown',
            roundReached: null,
            wins: null,
            losses: null,
            place: null,
            rewardGold: null,
            rewardXp: null,
            rounds: 6,
            verified: true,
            source: 'state',
            registeredAt: '2026-12-21T10:00:00.000Z',
            readAt: '2026-12-21T10:00:00.000Z',
          },
        ],
      },
      null,
      2,
    ),
  );
  return { tomorrow, today };
}

async function startPanel({ mockUrl }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-features-'));
  const port = await freePort();
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'state.json');
  const { tomorrow, today } = seedState(stateFile);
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
    FIGHT_VIDEO_ENABLED: 'false',
    REPLAY_AUTO: 'false',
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
    tomorrow,
    today,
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

test('E2E torneos, rangos, ficha de bruto, estrategia de prioridad y Normal/Avanzado', { timeout: 300_000 }, async (t) => {
  const mock = await startMockSite({
    auth: 'ok',
    brutes: { BrutoUno: { level: 1, xp: 0, fightsLeft: 2, levelUpPending: false, tournament: 'registered', rank: 10 } },
    gold: 500,
    bruteLimit: 2,
  });
  const panel = await startPanel({ mockUrl: mock.url });
  const browser = await chromium.launch({ headless: true });
  const shotsDir = process.env.E2E_SCREENSHOTS;
  const pageErrors = [];
  t.after(async () => {
    await browser.close().catch(() => undefined);
    await panel.close();
    await mock.close();
  });

  async function newSession(viewport, tag) {
    const context = await browser.newContext({ viewport, locale: 'es-ES' });
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(`${tag}: ${err}`));
    await page.goto(panel.base, { waitUntil: 'domcontentloaded' });
    await page.locator('#login-view').waitFor({ state: 'visible' });
    await page.locator('#login-token').fill(TOKEN);
    await page.locator('#login-submit').click();
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    return { context, page };
  }

  const desktop = await newSession({ width: 1440, height: 900 }, 'desktop');
  const page = desktop.page;
  const shot = async (p, name) => {
    if (!shotsDir) return;
    mkdirSync(shotsDir, { recursive: true });
    await p.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
    await p.screenshot({ path: path.join(shotsDir, name), fullPage: true });
  };
  // Pulsa la entrada de navegación y confirma que la sección queda visible.
  const openDesktopTab = async (tab) => {
    const item = page.locator(`.nav-item[data-tab="${tab}"]`);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await item.click();
      try {
        await page.locator(`#tab-${tab}`).waitFor({ state: 'visible', timeout: 2500 });
        return;
      } catch {
        await sleep(300);
      }
    }
    throw new Error(`No se pudo abrir la pestaña ${tab} (uiMode=${await page.evaluate(() => document.body.dataset.uiMode)}, hash=${await page.evaluate(() => location.hash)})`);
  };

  await t.test('Normal muestra 6 entradas primarias, experiencia completa y permite elegir la estrategia de prioridad', async () => {
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
    const visiblePrimary = await page.locator('.nav-primary:visible').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab')));
    assert.deepEqual(visiblePrimary, ['dashboard', 'brutes', 'fights', 'tournaments', 'automation', 'system']);
    const visibleNav = await page.locator('.nav-item[data-tab]:visible').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab')));
    assert.equal(visibleNav.length, 14, 'Normal muestra todas las secciones');
    for (const tab of ['tournaments', 'ranks', 'live', 'accounts', 'creation']) assert.ok(visibleNav.includes(tab), `${tab} visible en Normal`);
    await page.locator('.nav-item[data-tab="brutes"]').click();
    await page.locator('#tab-brutes').waitFor({ state: 'visible' });
    // Insignia de rango en la tarjeta del bruto en modo Normal.
    await waitFor(async () => /Rango 2\/12/.test(await page.locator('#tab-brutes').innerText()), { timeoutMs: 8000, label: 'insignia de rango en Normal' });

    await page.locator('.nav-item[data-tab="settings"]').click();
    await page.locator('#normal-strategy').waitFor({ state: 'visible', timeout: 6000 });
    const options = await page.locator('#normal-strategy option').evaluateAll((els) => els.map((el) => el.value));
    assert.ok(options.includes('priority'), 'opción priority en Normal');
    await page.locator('#normal-strategy').selectOption('priority');
    assert.match(await page.locator('#normal-strategy-hint').innerText(), /mascotas/i);
    await page.locator('#normal-settings-save').click();
    await waitFor(() => /LEVEL_UP_STRATEGY=priority/.test(readFileSync(panel.envFile, 'utf8')), { timeoutMs: 8000, label: 'env con priority' });
    await waitFor(async () => /Ajustes guardados/.test(await page.locator('#toast-container').innerText()), { timeoutMs: 8000, label: 'toast de ajustes' });
  });

  await t.test('Torneos en Avanzado: torneo de hoy, historial con filtros, tasa de éxito y gráfico', async () => {
    await page.locator('#mode-toggle [data-mode="advanced"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
    const visibleNav = await page.locator('.nav-item[data-tab]:visible').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab')));
    assert.ok(visibleNav.includes('tournaments') && visibleNav.includes('ranks'));
    assert.equal(visibleNav.length, 14);
    await openDesktopTab('tournaments');

    await waitFor(async () => /BrutoUno/.test(await page.locator('#tour-today').innerText()), { timeoutMs: 8000, label: 'torneo de hoy' });
    const todayText = await page.locator('#tour-today').innerText();
    assert.match(todayText, /BrutoUno/);
    assert.match(todayText, /Rango 2\/12/);
    assert.match(todayText, /Inscrito/i);
    assert.match(await page.locator('#tour-summary').innerText(), /resultados verificados/i);
    assert.match(await page.locator('#tour-summary').innerText(), /éxito 50 %/i);
    assert.match(await page.locator('#tour-brutes').innerText(), /BrutoUno/);
    assert.match(await page.locator('#tour-brutes').innerText(), /50 %/);

    // Gráfico ligero: barras por fecha y línea de ganados.
    await page.locator('#tour-chart svg.chart-svg').waitFor({ state: 'visible', timeout: 6000 });
    assert.equal(await page.locator('#tour-chart rect.chart-bar').count(), 2);
    assert.equal(await page.locator('#tour-chart path.chart-line').count(), 1);

    const tableText = await page.locator('#tour-table').innerText();
    assert.match(tableText, /2026-12-21/);
    assert.match(tableText, /Ganador/i);
    assert.match(tableText, /100 oro/);
    assert.match(tableText, /#1/);
    assert.match(tableText, /Eliminado/i);
    assert.match(tableText, /#16/);
    assert.match(tableText, /DOM/);
    await shot(page, 'escritorio-torneos.png');

    // Filtro del historial: busca por fecha y por resultado.
    const search = page.locator('#tour-table input[type="search"], #tour-table input[placeholder*="Filtrar"]').first();
    await search.fill('2026-12-20');
    await waitFor(async () => !/2026-12-21/.test(await page.locator('#tour-table').innerText()), { timeoutMs: 5000, label: 'filtro por fecha' });
    assert.match(await page.locator('#tour-table').innerText(), /Eliminado/i);
    await search.fill('Ganador');
    await waitFor(async () => /2026-12-21/.test(await page.locator('#tour-table').innerText()), { timeoutMs: 5000, label: 'filtro por resultado' });
    assert.ok(!/2026-12-20/.test(await page.locator('#tour-table').innerText()));
    await search.fill('');

    // Exportación CSV disponible y sin errores al pulsar (descarga).
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 6000 }),
      page.locator('#tour-export-csv').click(),
    ]);
    assert.match(download.suggestedFilename(), /^torneos-.*\.csv$/);
  });

  await t.test('Rangos: escalera de 12, progreso por bruto y línea de tiempo de ascensos', async () => {
    await openDesktopTab('ranks');
    await waitFor(async () => (await page.locator('#ranks-ladder .rank-step').count()) === 12, { timeoutMs: 8000, label: 'escalera de 12 rangos' });
    const ladderText = await page.locator('#ranks-ladder').innerText();
    assert.match(ladderText, /Rango 12 · máximo/);
    assert.match(ladderText, /Rango 1/);
    assert.match(ladderText, /Ascenso: 12 \+ ascensiones/);
    assert.match(ladderText, /BrutoUno/);

    const brutesText = await page.locator('#ranks-brutes').innerText();
    assert.match(brutesText, /BrutoUno/);
    assert.match(brutesText, /Rango 2\/12/);
    assert.match(brutesText, /Rango 2 → Rango 3/);
    assert.match(brutesText, /Victorias de torneo: pendiente/);
    assert.equal(await page.locator('#ranks-brutes .rank-progress[role="progressbar"]').count(), 1);

    const timelineText = await page.locator('#ranks-timeline').innerText();
    assert.match(timelineText, /Subida de rango/i);
    assert.match(timelineText, /Verificado/i);
    assert.match(timelineText, /11 → 10/);
    assert.match(timelineText, /7 → 1/);
    assert.match(await page.locator('#ranks-summary').innerText(), /1\/1/);
    await shot(page, 'escritorio-rangos.png');
  });

  await t.test('Ficha de bruto: retrato/fallback con motivo, stats, rejillas, historial y captura del personaje', async () => {
    await openDesktopTab('brutes');
    await page.locator('#brutes-table [data-open-brute="BrutoUno"]').first().click();
    const card = page.locator('#brute-detail-root .brute-profile-card');
    await card.waitFor({ state: 'visible', timeout: 8000 });
    await waitFor(async () => /Rango 2\/12/.test(await card.innerText()), { timeoutMs: 6000, label: 'rango en la ficha' });
    const profileText = await card.innerText();
    assert.match(profileText, /Nivel 1/);
    assert.match(profileText, /XP/);
    // Stats con barras.
    assert.equal(await card.locator('.stat-bar-row').count(), 4);
    assert.match(await card.locator('.stat-bars').innerText(), /Fuerza/);
    // Rejillas de armas, habilidades y mascotas.
    const groupsText = await card.locator('.item-groups').innerText();
    assert.match(groupsText, /Armas/);
    assert.match(groupsText, /sai/);
    assert.match(groupsText, /knife/);
    assert.match(groupsText, /Habilidades/);
    assert.match(groupsText, /treat/);
    assert.match(groupsText, /Mascotas/);
    assert.match(groupsText, /dog/);
    // Retrato no capturado: avatar genérico con motivo explícito.
    const fallback = card.locator('[data-portrait] .portrait-fallback');
    await fallback.waitFor({ state: 'visible', timeout: 6000 });
    assert.match(await card.locator('[data-portrait]').innerText(), /Avatar genérico/i);
    // El motivo se muestra en lenguaje claro (antes el código en bruto).
    assert.match(await card.locator('[data-portrait]').innerText(), /no mostró la imagen oficial|Sin captura/i);
    // Estados diferenciados y botones de lectura/captura en la ficha.
    assert.equal(await card.locator('[data-brute-sync="BrutoUno"]').count() > 0, true);
    assert.match(profileText, /Experiencia de nivel/);
    assert.match(profileText, /Sincronizar bruto/);
    assert.ok((await card.locator('.item-card').count()) >= 4);
    assert.match(await page.locator('#brute-detail-root .level-timeline, #brute-detail-root .empty-inline').first().innerText(), /Nivel|leer|mejoras|Sin leer|Evolución/i);
    await shot(page, 'escritorio-ficha-bruto.png');

    // Capturar personaje: el worker guarda el PNG oficial y la ficha muestra la imagen.
    await card.locator('[data-portrait-capture="BrutoUno"]').click();
    await waitFor(async () => /capturado/i.test(await page.locator('#toast-container').innerText()), { timeoutMs: 40_000, label: 'toast de captura' });
    await waitFor(async () => (await card.locator('[data-portrait] img.brute-portrait-img').count()) === 1, { timeoutMs: 10_000, label: 'imagen del personaje' });
    assert.ok(existsSync(path.join(panel.dir, 'data', 'portraits', 'BrutoUno.png')), 'PNG en data/portraits');
    assert.match(readFileSync(panel.stateFile, 'utf8'), /"ok":\s*true/);
    // Historial de mejoras y de combates presente en la ficha.
    const detailText = await page.locator('#brute-detail-root').innerText();
    assert.match(detailText, /Historial de mejoras|Mejoras/i);
    assert.match(detailText, /Combates|Peleas/i);
    await shot(page, 'escritorio-ficha-bruto-capturada.png');
  });

  await t.test('Ficha: rango y torneo de hoy en la cabecera, sección Torneos y rango en Normal y Avanzado, e Inscribir con confirmación', async () => {
    // Prepara un bruto pendiente de inscripción (aviso leído) y sin inscripción futura.
    const state = JSON.parse(readFileSync(panel.stateFile, 'utf8'));
    state.brutes.BrutoUno.tournamentPrompt = true;
    state.brutes.BrutoUno.tournamentsReadAt = new Date().toISOString();
    state.tournaments = state.tournaments.filter((rec) => !(rec.brute === 'BrutoUno' && rec.status === 'registered'));
    writeFileSync(panel.stateFile, JSON.stringify(state, null, 2));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');

    // Vista global Torneos: columna de estado de hoy, última ronda y botón de inscripción masiva.
    await openDesktopTab('tournaments');
    const bulk = page.locator('#tour-bulk-register');
    await bulk.waitFor({ state: 'visible', timeout: 8000 });
    assert.match(await bulk.innerText(), /Inscribir pendientes \(1\)/);
    const todayText = await page.locator('#tour-today').innerText();
    assert.match(todayText, /Torneo de hoy/i);
    assert.match(todayText, /No inscrito/);
    assert.match(todayText, /Última ronda/i);
    assert.equal(await page.locator('#tour-today [data-tour-register="BrutoUno"]').count(), 1);

    await openDesktopTab('brutes');
    await page.locator('#brutes-table [data-open-brute="BrutoUno"]').first().click();
    const root = page.locator('#brute-detail-root');
    const hero = root.locator('[data-rank-hero]').first();
    await hero.waitFor({ state: 'visible', timeout: 8000 });
    await waitFor(async () => /Rango 2\/12/.test(await hero.innerText()), { timeoutMs: 6000, label: 'insignia de rango en cabecera' });
    const heroText = await hero.innerText();
    assert.match(heroText, /Bronce/i);
    assert.match(heroText, /Gana 2 torneos para ascender\./);
    assert.match(heroText, /1\/2|—\/2/);
    assert.equal(await hero.locator('.rank-bar[role="meter"] svg').count(), 1);

    const chip = root.locator('[data-tournament-today]').first();
    await chip.waitFor({ state: 'visible', timeout: 6000 });
    assert.match(await chip.innerText(), /No inscrito/);
    assert.equal(await root.locator('[data-tournament-register="BrutoUno"]').count() >= 1, true);

    const section = root.locator('#detail-tournaments-range');
    await section.waitFor({ state: 'visible', timeout: 6000 });
    const sectionText = await section.innerText();
    assert.match(sectionText, /Torneos y rango/);
    assert.match(sectionText, /Escalera de rangos/);
    assert.match(sectionText, /Resumen/);
    assert.match(sectionText, /Historial de torneos/);
    assert.match(sectionText, /Línea de tiempo del bruto/);
    assert.match(sectionText, /no es un error/i);
    assert.equal(await section.locator('.rank-ladder-v4 .rank-step-v4').count(), 12);
    assert.equal(await section.locator('.rank-step-v4[aria-current="step"] .rank-step-v4-name').innerText(), 'Rango 2');
    assert.equal(await section.locator('.rank-step-v4.state-passed').count(), 1);
    assert.equal(await section.locator('.rank-step-v4.state-future').count(), 10);
    assert.equal(await section.locator('.journey-timeline .journey-item').count() >= 2, true);
    assert.equal(await section.locator('.tourney-charts svg.chart-svg').count() >= 1, true);
    const historyText = await section.locator('#detail-tournament-history').innerText();
    assert.match(historyText, /2026-12-21/);
    assert.match(historyText, /Rango 1 → Rango 2/);
    assert.match(historyText, /Ver en el sitio/);
    // Filtros del historial por resultado.
    await section.locator('#tourney-filter-outcome').selectOption('eliminated');
    await waitFor(async () => !/2026-12-21/.test(await section.locator('#detail-tournament-history').innerText()), { timeoutMs: 5000, label: 'filtro por resultado en ficha' });
    assert.match(await section.locator('#detail-tournament-history').innerText(), /2026-12-20/);
    await section.locator('#tourney-filter-outcome').selectOption('');
    await shot(page, 'escritorio-ficha-torneos-avanzado.png');

    // Modo Normal: lo esencial visible (insignia, hoy, resumen, historial) y lo avanzado oculto.
    await page.locator('#mode-toggle [data-mode="normal"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
    await page.waitForTimeout(400);
    if (!(await root.locator('[data-rank-hero]').first().isVisible().catch(() => false))) {
      // Al cambiar de modo la vista puede volver a la lista: reabre la ficha.
      await page.locator('#tab-brutes [data-open-brute="BrutoUno"]:visible').first().click();
    }
    await root.locator('[data-rank-hero]').first().waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await root.locator('[data-rank-hero]').first().isVisible(), true, 'insignia de rango visible en Normal');
    assert.equal(await root.locator('[data-tournament-today]').first().isVisible(), true, 'chip del torneo de hoy visible en Normal');
    assert.equal(await section.locator('.rank-ladder-v4').isVisible(), false, 'escalera oculta en Normal');
    assert.equal(await section.locator('.journey-timeline').isVisible(), false, 'línea de tiempo oculta en Normal');
    assert.equal(await section.locator('.tourney-charts').first().isVisible(), false, 'gráficos ocultos en Normal');
    assert.equal(await section.locator('#detail-tournament-history').isVisible(), true, 'historial visible en Normal');
    await shot(page, 'escritorio-ficha-torneos-normal.png');
    await page.locator('#mode-toggle [data-mode="advanced"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
    await page.waitForTimeout(400);
    if (!(await root.locator('[data-tournament-register="BrutoUno"]').first().isVisible().catch(() => false))) {
      const reopen = page.locator('#tab-brutes [data-open-brute="BrutoUno"]:visible').first();
      if (!(await reopen.isVisible().catch(() => false))) await openDesktopTab('brutes');
      await page.locator('#tab-brutes [data-open-brute="BrutoUno"]:visible').first().click();
    }
    await root.locator('[data-tournament-register="BrutoUno"]').first().waitFor({ state: 'visible', timeout: 8000 });

    // Inscribir: pide confirmación y luego ejecuta el worker (el mock ya está inscrito → «already»).
    await root.locator('[data-tournament-register="BrutoUno"]').first().click();
    const modal = page.locator('#modal:not([hidden])');
    await modal.waitFor({ state: 'visible', timeout: 6000 });
    assert.match(await modal.innerText(), /Inscribir a BrutoUno/);
    await modal.getByRole('button', { name: 'Inscribir en el torneo', exact: true }).click();
    await waitFor(async () => /inscrito/i.test(await page.locator('#toast-container').innerText()), { timeoutMs: 45_000, label: 'toast de inscripción' });
    const after = JSON.parse(readFileSync(panel.stateFile, 'utf8'));
    assert.ok(
      after.tournaments.some((rec) => rec.brute === 'BrutoUno' && rec.status === 'registered' && rec.source === 'state'),
      'inscripción registrada tras confirmar',
    );
  });

  await t.test('Móvil: secciones nuevas legibles y sin desbordamiento horizontal', async () => {
    const mobile = await newSession({ width: 390, height: 844 }, 'mobile');
    const mp = mobile.page;
    // El modo puede venir heredado del servidor (avanzado tras la sesión de escritorio).
    await waitFor(async () => ['normal', 'advanced'].includes(await mp.evaluate(() => document.body.dataset.uiMode)), { timeoutMs: 8000, label: 'modo inicial móvil' });
    if ((await mp.evaluate(() => document.body.dataset.uiMode)) !== 'advanced') {
      await mp.locator('#mode-toggle [data-mode="advanced"]').click();
    }
    await mp.waitForFunction(() => document.body.dataset.uiMode === 'advanced', null, { timeout: 8000 });
    const openTab = async (tab) => {
      // En móvil la navegación vive en un drawer que se abre con #menu-btn.
      const menu = mp.locator('#menu-btn');
      if (await menu.isVisible().catch(() => false)) {
        await menu.click();
        await mp.locator('#drawer-backdrop:not([hidden])').waitFor({ state: 'visible', timeout: 4000 });
      }
      await mp.locator(`.nav-item[data-tab="${tab}"]`).click();
      await mp.locator(`#tab-${tab}`).waitFor({ state: 'visible', timeout: 8000 });
    };
    const overflow = () => mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

    await openTab('tournaments');
    await waitFor(async () => /BrutoUno/.test(await mp.locator('#tour-today').innerText()), { timeoutMs: 8000, label: 'torneos móvil' });
    assert.ok((await overflow()) <= 2, `sin scroll horizontal en Torneos móvil (${await overflow()}px)`);
    await shot(mp, 'movil-torneos.png');

    await openTab('ranks');
    await waitFor(async () => (await mp.locator('#ranks-ladder .rank-step').count()) === 12, { timeoutMs: 8000, label: 'rangos móvil' });
    assert.ok((await overflow()) <= 2, `sin scroll horizontal en Rangos móvil (${await overflow()}px)`);
    await shot(mp, 'movil-rangos.png');

    await openTab('brutes');
    await mp.locator('#tab-brutes [data-open-brute="BrutoUno"]:visible').first().click();
    const card = mp.locator('#brute-detail-root .brute-profile-card');
    await card.waitFor({ state: 'visible', timeout: 8000 });
    await waitFor(async () => /Rango 2\/12/.test(await card.innerText()), { timeoutMs: 6000, label: 'ficha móvil' });
    assert.equal(await card.locator('.stat-bar-row').count(), 4);
    assert.ok((await overflow()) <= 2, `sin scroll horizontal en ficha móvil (${await overflow()}px)`);
    await shot(mp, 'movil-ficha-bruto.png');
    await mobile.context.close();
  });

  await t.test('Sin errores de página y respeto a prefers-reduced-motion', async () => {
    assert.deepEqual(pageErrors, []);
    const reduced = await browser.newContext({ viewport: { width: 1024, height: 768 }, reducedMotion: 'reduce' });
    const rp = await reduced.newPage();
    await rp.goto(panel.base, { waitUntil: 'domcontentloaded' });
    await rp.locator('#login-token').fill(TOKEN);
    await rp.locator('#login-submit').click();
    await rp.locator('#app-view').waitFor({ state: 'visible', timeout: 10_000 });
    const duration = await rp.evaluate(() => {
      const el = document.querySelector('.card, .btn');
      return el ? getComputedStyle(el).transitionDuration : '0s';
    });
    const durations = String(duration).split(',').map((v) => Number.parseFloat(v) || 0);
    assert.ok(durations.every((d) => d <= 0.05), `transiciones desactivadas con reduced motion (${duration})`);
    await reduced.close();
    await desktop.context.close();
  });
});
