// E2E de CSP estricta: recorre todas las pestañas del panel con la política
// style-src 'self', comprueba que no hay errores de "inline style" en consola y
// que los anchos dinámicos (data-width) se aplican por CSSOM.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOKEN = 'token-admin-csp-0123456789abcdef0123456789';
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

function seedState(file) {
  const iso = new Date().toISOString();
  const today = iso.slice(0, 10);
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      createdAt: iso,
      updatedAt: iso,
      brutes: {
        BrutoCsp: {
          id: 'brutocsp',
          name: 'BrutoCsp',
          firstSeenAt: iso,
          lastSeenAt: iso,
          lastKnown: { level: 2, xp: null, fightsLeft: 2, wins: 1, losses: 0, updatedAt: iso },
          days: {
            [today]: {
              date: today,
              fightsAttempted: 1,
              fightsCompleted: 1,
              wins: 1,
              losses: 0,
              xpGained: 4,
              tournamentAttempted: 0,
              tournamentRegistered: false,
              levelUpPending: false,
              updatedAt: iso,
            },
          },
          totals: { fightsCompleted: 1, wins: 1, losses: 0, tournamentRegistrations: 0, levelUpsCompleted: 0 },
          levelUps: [],
          fights: [],
          lastRunId: 'seed',
        },
      },
      runs: [],
    }),
  );
}

async function startPanel() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-csp-'));
  const port = await freePort();
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const stateFile = path.join(dataDir, 'state.json');
  seedState(stateFile);
  const envFile = path.join(dir, '.env');
  writeFileSync(envFile, `WEB_ADMIN_TOKEN=${TOKEN}\nDRY_RUN=true\nHEADLESS=true\nAUTO_SYNC=false\nLEVEL_UP_STRATEGY=manual\n`);
  const env = {
    ...process.env,
    LABRUTA_ENV_FILE: envFile,
    WEB_ADMIN_TOKEN: TOKEN,
    WEB_HOST: '127.0.0.1',
    WEB_PORT: String(port),
    WEB_TLS_ENABLED: 'false',
    BASE_URL: 'http://127.0.0.1:9',
    STATE_FILE: stateFile,
    ACCOUNTS_FILE: path.join(dataDir, 'accounts.json'),
    USER_DATA_DIR: path.join(dir, 'profile'),
    LOCK_FILE: path.join(dataDir, 'bot.lock'),
    LOG_DIR: path.join(dir, 'logs'),
    JOBS_FILE: path.join(dataDir, 'jobs.json'),
    AUDIT_FILE: path.join(dataDir, 'audit.jsonl'),
    SCHEDULER_FILE: path.join(dataDir, 'schedule.json'),
    BACKUP_DIR: path.join(dir, 'backups'),
    SCHEDULER_CTL: 'off',
    SCHEDULER_UNIT_DIR: path.join(dir, 'units'),
    AUTO_SYNC: 'false',
    DRY_RUN: 'true',
    HEADLESS: 'true',
    LEVEL_UP_STRATEGY: 'manual',
    GAME_TIMEZONE: 'UTC',
    TIME_WINDOW_START: '00:00',
    TIME_WINDOW_END: '23:59',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    LOG_LEVEL: 'error',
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
    base,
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

test('CSP estricta: todas las vistas cargan sin errores de estilos inline y los anchos dinámicos funcionan', { timeout: 120_000 }, async (t) => {
  const panel = await startPanel();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-ES' });
  const page = await context.newPage();
  const cspErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (/Content Security Policy|Applying inline style|style-src/i.test(text)) cspErrors.push(text);
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  t.after(async () => {
    await browser.close().catch(() => undefined);
    await panel.close();
  });

  const response = await page.goto(panel.base, { waitUntil: 'domcontentloaded' });
  assert.ok(response && response.headers()['content-security-policy']?.includes("style-src 'self'"), 'CSP estricta activa');
  await page.locator('#login-view').waitFor({ state: 'visible' });
  await page.locator('#login-token').fill(TOKEN);
  await page.locator('#login-submit').click();
  await page.locator('#app-view').waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForFunction(() => Boolean(document.body.dataset.uiMode));

  const tabs = ['dashboard', 'accounts', 'brutes', 'creation', 'fights', 'tournaments', 'runs', 'automation', 'ranks', 'clan', 'live', 'logs', 'system', 'settings'];
  for (const mode of ['normal', 'advanced']) {
    const current = await page.evaluate(() => document.body.dataset.uiMode);
    if (current !== mode) {
      await page.locator(`#mode-toggle [data-mode="${mode}"]`).click();
      await page.waitForFunction((m) => document.body.dataset.uiMode === m, mode, { timeout: 5000 });
    }
    for (const tab of tabs) {
      const item = page.locator(`.nav-item[data-tab="${tab}"]`);
      if ((await item.count()) === 0 || !(await item.first().isVisible())) continue;
      await item.first().click();
      await page.waitForFunction((t) => !document.querySelector(`.nav-item[data-tab="${t}"]`)?.classList.contains('inactive'), tab, {
        timeout: 5000,
      });
      await sleep(300);
    }
  }

  // En Sistema los medidores usan data-width → style.width vía CSSOM.
  await page.locator('.nav-item[data-tab="system"]').first().click();
  await page.waitForSelector('.progress > span', { timeout: 8000 });
  await page.waitForFunction(
    () => {
      const spans = [...document.querySelectorAll('.progress > span')];
      return spans.length > 0 && spans.every((span) => span.getAttribute('style') || span.getAttribute('data-width'));
    },
    null,
    { timeout: 8000 },
  );
  const widths = await page.evaluate(() =>
    [...document.querySelectorAll('.progress > span')].map((span) => ({
      dataWidth: span.getAttribute('data-width'),
      inlineWidth: span.style.width,
    })),
  );
  assert.ok(widths.some((w) => w.dataWidth === null && /%$/.test(w.inlineWidth)), `anchos dinámicos aplicados: ${JSON.stringify(widths)}`);

  assert.deepEqual(cspErrors, [], `errores CSP en consola: ${cspErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `errores JS: ${pageErrors.join(' | ')}`);
});
