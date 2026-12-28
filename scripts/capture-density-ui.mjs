// Capturas de Auditoría de densidad: Automatización y Salud del sistema en Avanzado.
// Solo lectura: no pulsa acciones del bot. Uso: node scripts/capture-density-ui.mjs <prefijo>
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.PANEL_URL || 'http://127.0.0.1:3000';
const PREFIX = process.argv[2] || 'before';
const OUT = path.resolve(process.cwd(), process.argv[3] || 'docs/screenshots');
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-ES', colorScheme: 'light' });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-token').fill(token);
  await page.locator('#login-submit').click();
  await page.locator('#app-view').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(() => Boolean(document.body.dataset.uiMode));
  if ((await page.evaluate(() => document.body.dataset.uiMode)) !== 'advanced') {
    await page.locator('#mode-toggle [data-mode="advanced"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
  }

  const capture = async (id, tab, ready) => {
    await page.evaluate((name) => document.querySelector(`.nav-item[data-tab="${name}"]`)?.click(), tab);
    await page.locator(`#tab-${tab}`).waitFor({ state: 'visible', timeout: 12000 });
    await page.locator(ready).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(1000);
    const name = `${PREFIX}-${id}.png`;
    await page.screenshot({ path: path.join(OUT, name), fullPage: true });
    files.push(name);
  };

  await capture('avanzado-automatizacion-escritorio', 'automation', '#auto-step-tournament');
  await capture('avanzado-sistema-escritorio', 'system', '#health-root.health-grid');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(350);
  await capture('avanzado-automatizacion-movil', 'automation', '#auto-step-tournament');
  await capture('avanzado-sistema-movil', 'system', '#health-root.health-grid');

  console.log(JSON.stringify({ ok: true, prefix: PREFIX, out: OUT, files }));
} finally {
  await browser.close();
}
