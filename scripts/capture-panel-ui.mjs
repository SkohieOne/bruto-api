// Capturas comparativas del panel real (solo lectura, no pulsa acciones del bot).
// Uso: node scripts/capture-panel-ui.mjs <prefijo> [carpeta]
// Genera escritorio y móvil en Normal y Avanzado.
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.PANEL_URL || 'http://127.0.0.1:3000';
const PREFIX = process.argv[2] || 'before';
const OUT = path.resolve(process.cwd(), process.argv[3] || 'docs/screenshots');
const COLOR_SCHEME = process.env.CAPTURE_THEME === 'dark' ? 'dark' : 'light';
const envFile = path.resolve(process.cwd(), process.env.LABRUTA_ENV_FILE || '.env');
const line = readFileSync(envFile, 'utf8')
  .split(/\r?\n/)
  .find((l) => /^\s*WEB_ADMIN_TOKEN\s*=/.test(l));
const token = line ? line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '') : '';
if (!token) throw new Error('WEB_ADMIN_TOKEN no encontrado');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const files = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-ES', colorScheme: COLOR_SCHEME });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-token').fill(token);
  await page.locator('#login-submit').click();
  await page.locator('#app-view').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(() => Boolean(document.body.dataset.uiMode));
  const setMode = async (mode) => {
    if ((await page.evaluate(() => document.body.dataset.uiMode)) !== mode) {
      await page.locator(`#mode-toggle [data-mode="${mode}"]`).click();
      await page.waitForFunction((m) => document.body.dataset.uiMode === m, mode);
    }
  };
  const capture = async (id, tab, extra) => {
    await page.evaluate((id) => document.querySelector(`.nav-item[data-tab="${id}"]`)?.click(), tab);
    await page.locator(`#tab-${tab}`).waitFor({ state: 'visible', timeout: 12000 });
    if (extra) await extra();
    const mode = await page.evaluate(() => document.body.dataset.uiMode);
    const ready =
      tab === 'automation'
        ? '#auto-step-tournament'
        : tab === 'settings'
          ? mode === 'normal'
            ? '#normal-strategy'
            : '#advanced-options-card'
          : tab === 'dashboard'
            ? mode === 'normal'
              ? '#normal-headline'
              : '#dash-stats .stat'
            : tab === 'system'
              ? '#tab-system .card'
              : null;
    if (ready) await page.locator(ready).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    if (tab === 'automation') {
      await page.waitForFunction(() => document.querySelectorAll('#automation-flow .flow-step').length === 5, null, { timeout: 15000 }).catch(() => undefined);
    }
    await page.waitForTimeout(1100);
    const name = `${PREFIX}-${id}.png`;
    await page.screenshot({ path: path.join(OUT, name), fullPage: true });
    files.push(name);
  };

  // Normal, escritorio.
  await setMode('normal');
  await capture('normal-inicio-escritorio', 'dashboard');
  await capture('normal-brutos-escritorio', 'brutes', async () => {
    await page.locator('#tab-brutes [data-open-brute]:visible').first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => undefined);
  });
  await capture('normal-automatizacion-escritorio', 'automation');
  await capture('normal-ajustes-escritorio', 'settings');

  // Normal, móvil.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await capture('normal-inicio-movil', 'dashboard');
  await capture('normal-brutos-movil', 'brutes', async () => {
    await page.locator('#tab-brutes [data-open-brute]:visible').first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => undefined);
  });

  // Avanzado, escritorio.
  await page.setViewportSize({ width: 1440, height: 900 });
  await setMode('advanced');
  await capture('avanzado-inicio-escritorio', 'dashboard');
  await capture('avanzado-sistema-escritorio', 'system');
  await capture('avanzado-automatizacion-escritorio', 'automation');

  // Avanzado, móvil.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await capture('avanzado-inicio-movil', 'dashboard');
  await capture('avanzado-ajustes-movil', 'settings');

  console.log(JSON.stringify({ ok: true, prefix: PREFIX, out: OUT, files }));
} finally {
  await browser.close();
}
