// Verificación de solo lectura del panel nuevo contra la cuenta real ya sincronizada.
// Inicia sesión con WEB_ADMIN_TOKEN (se lee de .env, nunca se imprime), abre la ficha
// de sdaadsdasf123 y guarda capturas + comprobaciones. No guarda nada en el sitio.
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const brute = process.argv[2] || 'sdaadsdasf123';
const outDir = process.env.OUT_DIR || '/tmp/shots';
const envFile = process.env.LABRUTA_ENV_FILE || path.join(process.cwd(), '.env');
const envText = readFileSync(envFile, 'utf8');
const token = (/^WEB_ADMIN_TOKEN\s*=\s*(.+)$/m.exec(envText) || [])[1]?.trim().replace(/^["']|["']$/g, '');
if (!token) throw new Error('WEB_ADMIN_TOKEN no encontrado');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
async function run(viewport, tag) {
  const context = await browser.newContext({ viewport, locale: 'es-ES' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-token').fill(token);
  await page.locator('#login-submit').click();
  await page.locator('#app-view').waitFor({ state: 'visible', timeout: 12000 });
  // Abrir Mis brutos (con reintento: la primera pulsación puede coincidir con la hidratación).
  await page.waitForTimeout(800);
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
  await page.locator('#tab-brutes').waitFor({ state: 'visible', timeout: 5000 });
  const open = page.locator(`#tab-brutes [data-open-brute="${brute}"]:visible`).first();
  try {
    await open.waitFor({ state: 'visible', timeout: 12000 });
  } catch (err) {
    console.error('DEBUG', JSON.stringify({ errors, bodyText: (await page.locator('body').innerText()).slice(0, 600), html: (await page.evaluate(() => document.querySelector('#tab-brutes')?.outerHTML || '')).slice(0, 400), buttons: await page.locator('#tab-brutes [data-open-brute]').count(), mode: await page.evaluate(() => document.body.dataset.uiMode), overlay: await page.locator('#onboarding-modal').count() }));
    throw err;
  }
  await open.click();
  const card = page.locator('#brute-detail-root .brute-profile-card');
  await card.waitFor({ state: 'visible', timeout: 12000 });
  await page.waitForTimeout(1200);
  const data = await page.evaluate(() => {
    const card = document.querySelector('#brute-detail-root .brute-profile-card');
    const txt = (sel) => card?.querySelector(sel)?.innerText?.replace(/\s+/g, ' ').trim() || '';
    return {
      portraitImg: Boolean(card?.querySelector('[data-portrait] img.brute-portrait-img')),
      portraitNatural: (() => { const im = card?.querySelector('[data-portrait] img.brute-portrait-img'); return im ? `${im.naturalWidth}x${im.naturalHeight}` : null; })(),
      chips: txt('.chip-row'),
      xp: txt('.xp-block'),
      stats: [...(card?.querySelectorAll('.stat-bar-row') || [])].map((row) => row.innerText.replace(/\s+/g, ' ').trim()),
      items: [...(card?.querySelectorAll('.item-card') || [])].map((item) => ({ name: item.querySelector('.item-card-name')?.textContent?.trim(), desc: item.querySelector('.item-card-desc')?.textContent?.trim(), icon: Boolean(item.querySelector('img.item-card-img')) })),
      timeline: [...document.querySelectorAll('#brute-detail-root .level-timeline-item')].map((li) => li.innerText.replace(/\s+/g, ' ').trim()),
      siteFights: [...document.querySelectorAll('#brute-detail-root .site-fight')].map((li) => li.innerText.replace(/\s+/g, ' ').trim().slice(0, 90)),
      source: txt('.brute-profile-source'),
      strategyOptions: [...document.querySelectorAll('#brute-detail-root [data-detail-strategy] option')].map((o) => o.value),
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  await page.screenshot({ path: path.join(outDir, `real-ficha-${tag}.png`), fullPage: true });
  await context.close();
  return { data, errors };
}

const desktop = await run({ width: 1440, height: 1000 }, 'desktop');
const mobile = await run({ width: 390, height: 844 }, 'movil');
console.log(JSON.stringify({ desktop: desktop.data, mobileOverflow: mobile.data.horizontalOverflow, errors: [...desktop.errors, ...mobile.errors] }, null, 1));
await browser.close();
