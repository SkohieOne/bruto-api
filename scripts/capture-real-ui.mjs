// Capturas del panel real (solo lectura) para la entrega: Automatización Normal
// y ficha de sdaadsdasf123 en escritorio y móvil. No pulsa acciones del bot.
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.PANEL_URL || 'http://127.0.0.1:3000';
const BRUTE = process.argv[2] || 'sdaadsdasf123';
const OUT = path.resolve(process.cwd(), process.argv[3] || 'docs/screenshots');
const envFile = path.resolve(process.cwd(), process.env.LABRUTA_ENV_FILE || '.env');
const line = readFileSync(envFile, 'utf8').split(/\r?\n/).find((l) => /^\s*WEB_ADMIN_TOKEN\s*=/.test(l));
const token = line ? line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '') : '';
if (!token) throw new Error('WEB_ADMIN_TOKEN no encontrado');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-ES' });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-token').fill(token);
  await page.locator('#login-submit').click();
  await page.locator('#app-view').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(() => Boolean(document.body.dataset.uiMode));
  if ((await page.evaluate(() => document.body.dataset.uiMode)) !== 'normal') {
    await page.locator('#mode-toggle [data-mode="normal"]').click();
    await page.waitForFunction(() => document.body.dataset.uiMode === 'normal');
  }
  // Automatización (Normal) escritorio
  await page.locator('.nav-item[data-tab="automation"]').click();
  await page.locator('#auto-step-tournament').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll('#automation-flow .flow-step').length === 5);
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, 'after-automatizacion-normal-escritorio.png'), fullPage: true });

  // Ficha del bruto en Normal (sin botones de sincronizar; insignia de frescura)
  await page.locator('.nav-item[data-tab="brutes"]').click();
  await page.locator('#tab-brutes').waitFor({ state: 'visible' });
  await page.locator(`#tab-brutes [data-open-brute="${BRUTE}"]:visible`).first().click({ timeout: 15000 });
  await page.locator('#brute-detail-root #brute-fresh').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, 'after-ficha-normal-escritorio.png'), fullPage: true });

  // Móvil: Automatización y ficha
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, 'after-ficha-normal-movil.png'), fullPage: true });
  await page.evaluate(() => document.querySelector('.nav-item[data-tab="automation"]').click());
  await page.locator('#auto-step-tournament').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, 'after-automatizacion-normal-movil.png'), fullPage: true });

  // Avanzado: última acción por paso (solo lectura)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#mode-toggle [data-mode="advanced"]').click();
  await page.waitForFunction(() => document.body.dataset.uiMode === 'advanced');
  await page.locator('.nav-item[data-tab="automation"]').click();
  await page.locator('#automation-last').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, 'after-automatizacion-avanzado-escritorio.png'), fullPage: true });
  console.log(JSON.stringify({ ok: true, out: OUT, files: 5 }));
} finally {
  await browser.close();
}
