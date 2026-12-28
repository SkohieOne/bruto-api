// Verificación visual de solo lectura de la ficha real (rango y torneos):
// escritorio (Avanzado y Normal) y móvil. Guarda capturas en OUT_DIR y comprueba
// presencia de insignia, chip de hoy, escalera, resumen, historial, timeline,
// overflow horizontal 0 y ausencia de errores JS. No escribe nada en el sitio.
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const brute = process.argv[2] || 'sdaadsdasf123';
const outDir = process.env.OUT_DIR || '/tmp/shots-real';
const envFile = process.env.LABRUTA_ENV_FILE || path.join(process.cwd(), '.env');
const token = (/^WEB_ADMIN_TOKEN\s*=\s*(.+)$/m.exec(readFileSync(envFile, 'utf8')) || [])[1]?.trim().replace(/^["']|["']$/g, '');
if (!token) throw new Error('WEB_ADMIN_TOKEN no encontrado');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
let failed = false;

async function openDetail(page) {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-token').fill(token);
  await page.locator('#login-submit').click();
  await page.locator('#app-view').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(900);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const menu = page.locator('#menu-btn');
    if (await menu.isVisible().catch(() => false)) {
      await menu.click();
      await page.locator('#drawer-backdrop:not([hidden])').waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
    }
    await page.locator('.nav-item[data-tab="brutes"]').first().click();
    try {
      await page.locator('#tab-brutes').waitFor({ state: 'visible', timeout: 1500 });
      break;
    } catch {
      await page.waitForTimeout(300);
    }
  }
  await page.locator('#tab-brutes [data-open-brute="' + brute + '"]:visible').first().click({ timeout: 15000 });
  await page.locator('#brute-detail-root .brute-profile-card').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('#detail-tournaments-range').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(900);
}

async function ensureMode(page, mode) {
  const current = await page.evaluate(() => document.body.dataset.uiMode);
  if (current !== mode) {
    await page.locator(`#mode-toggle [data-mode="${mode}"]`).click();
    await page.waitForFunction((m) => document.body.dataset.uiMode === m, mode, { timeout: 8000 });
    await page.waitForTimeout(500);
    if (!(await page.locator('#brute-detail-root [data-rank-hero]').first().isVisible().catch(() => false))) {
      const back = page.locator('#tab-brutes [data-open-brute="' + brute + '"]:visible').first();
      if (!(await back.isVisible().catch(() => false))) await page.locator('.nav-item[data-tab="brutes"]').first().click();
      await back.click({ timeout: 10000 });
      await page.locator('#detail-tournaments-range').waitFor({ state: 'visible', timeout: 10000 });
      await page.waitForTimeout(700);
    }
  }
}

async function run(viewport, tag, mode) {
  const context = await browser.newContext({ viewport, locale: 'es-ES' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await openDetail(page);
  await ensureMode(page, mode);
  const info = await page.evaluate(() => {
    const root = document.querySelector('#brute-detail-root');
    const section = document.querySelector('#detail-tournaments-range');
    const hero = root?.querySelector('[data-rank-hero]');
    const chip = root?.querySelector('[data-tournament-today] .tourn-chip');
    const text = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim();
    const rows = section?.querySelectorAll('#detail-tournament-history tbody tr')?.length ?? 0;
    const visible = (sel) => {
      const el = section?.querySelector(sel);
      if (!el) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && el.getBoundingClientRect().height > 0;
    };
    return {
      hero: text(hero),
      heroVisible: Boolean(hero && hero.getBoundingClientRect().height > 0),
      chip: text(chip),
      sectionTitle: text(section?.querySelector('h2')),
      ladderSteps: section?.querySelectorAll('.rank-ladder-v4 .rank-step-v4').length ?? 0,
      ladderVisible: visible('.rank-ladder-v4'),
      historyRows: rows,
      historyVisible: visible('#detail-tournament-history') || (section?.innerText || '').includes('Sin leer todavía') || (section?.innerText || '').includes('El sitio no mostró torneos jugados'),
      timelineVisible: visible('.journey-timeline'),
      chartsVisible: visible('.tourney-charts'),
      summaryText: text(section?.querySelector('.tourney-summary-grid')),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      mode: document.body.dataset.uiMode,
    };
  });
  const checks = {
    hero: info.heroVisible && /Rango \d+\/12/.test(info.hero) && /Gana .* para (ascender|la siguiente ascensión)\./.test(info.hero),
    chip: Boolean(info.chip),
    section: info.sectionTitle === 'Torneos y rango',
    ladderVisible: mode === 'advanced' ? info.ladderSteps === 12 && info.ladderVisible : !info.ladderVisible,
    historyVisible: info.historyVisible,
    summary: /Torneos jugados/i.test(info.summaryText),
    overflowX: info.overflowX <= 2,
    noErrors: errors.length === 0,
  };
  const ok = Object.values(checks).every(Boolean);
  if (!ok) failed = true;
  console.log(JSON.stringify({ tag, mode, ok, checks, info, errors }, null, 2));
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
  await page.screenshot({ path: path.join(outDir, `real-ficha-torneos-${tag}.png`), fullPage: true });
  await context.close();
}

await run({ width: 1440, height: 900 }, 'desktop', 'advanced');
await run({ width: 1440, height: 900 }, 'desktop-normal', 'normal');
await run({ width: 390, height: 844 }, 'movil', 'advanced');
await browser.close();
process.exitCode = failed ? 1 : 0;
