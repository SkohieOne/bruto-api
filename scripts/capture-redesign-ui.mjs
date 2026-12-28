// Capturas del rediseño «La Bruta»: Inicio, Brutos y Peleas en claro/oscuro,
// escritorio 1440px y móvil 360px. Solo lectura: no pulsa acciones del bot.
// Uso: node scripts/capture-redesign-ui.mjs <prefijo>
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.PANEL_URL || 'http://127.0.0.1:3000';
const PREFIX = process.argv[2] || 'before-redesign';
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
  // Normal: experiencia completa y limpia.
  if ((await page.evaluate(() => document.body.dataset.uiMode)) !== 'normal') {
    await page.locator('#mode-toggle [data-mode="normal"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
  }

  async function setTheme(theme) {
    const current = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    if (current !== theme) {
      await page.locator('#theme-btn').click();
      await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, theme);
    }
  }

  async function capture(tab, theme, size) {
    await page.evaluate((name) => document.querySelector(`.nav-item[data-tab="${name}"]`)?.click(), tab);
    await page.locator(`#tab-${tab}`).waitFor({ state: 'visible', timeout: 12000 });
    await page.waitForTimeout(1300);
    const name = `${PREFIX}-${tab}-${theme}-${size}.png`;
    await page.screenshot({ path: path.join(OUT, name), fullPage: size === 'escritorio' });
    files.push(name);
  }

  for (const theme of ['claro', 'oscuro']) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(theme === 'claro' ? 'light' : 'dark');
    for (const tab of ['dashboard', 'brutes', 'fights']) {
      await capture(tab, theme, 'escritorio');
    }
    await page.setViewportSize({ width: 360, height: 800 });
    await page.waitForTimeout(350);
    for (const tab of ['dashboard', 'brutes', 'fights']) {
      await capture(tab, theme, 'movil360');
    }
  }
  console.log(JSON.stringify({ ok: true, prefix: PREFIX, out: OUT, files }));
} finally {
  await browser.close();
}
