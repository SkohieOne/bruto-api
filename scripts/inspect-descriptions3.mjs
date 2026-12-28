// Diagnóstico de SOLO LECTURA (tercera pasada): página /inventory (armas y
// bonificaciones) con tooltips, hover en el contenedor de habilidades y prueba
// de idioma español fijando localStorage.language=es y recargando.
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const brute = process.argv[2] || 'sdaadsdasf123';
const baseUrl = process.env.BASE_URL || 'https://mybrute.eternaltwin.org';
const profile = process.env.PROFILE_DIR || path.join(os.homedir(), 'mybrute-bot', 'data', 'browser-profile');
const outDir = process.env.OUT_DIR || '/tmp/inspect';
mkdirSync(outDir, { recursive: true });

const persistent = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1366, height: 900 }, locale: 'en-US' });
const storageState = await persistent.storageState();
const browser = persistent.browser() || (await chromium.launch({ headless: true }));

async function readTips(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[role="tooltip"], .MuiTooltip-tooltip')].map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean),
  );
}

async function run(tag, lang) {
  const ctx = await browser.newContext({ storageState, viewport: { width: 1366, height: 900 }, locale: lang === 'es' ? 'es-ES' : 'en-US' });
  const page = await ctx.newPage();
  await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/cell`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3500);
  if (lang !== 'en') {
    await page.evaluate((l) => localStorage.setItem('language', l), lang);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4500);
  }
  const out = { env: await page.evaluate(() => ({ lang: document.documentElement.lang, language: localStorage.getItem('language') })) };

  // Hover en el contenedor (MuiGrid item) de cada habilidad poseída.
  out.skills = [];
  const cells = page.locator('main img[src*="/images/skills/"]');
  const count = await cells.count();
  for (let i = 0; i < count; i += 1) {
    const im = cells.nth(i);
    const info = await im.evaluate((el) => ({
      alt: el.getAttribute('alt'),
      owned: !/css-19r1c23/.test(el.parentElement?.className || ''),
      parentCls: (el.parentElement?.className || '').slice(0, 80),
    }));
    if (!info.owned) continue;
    const parent = im.locator('..');
    try {
      await parent.scrollIntoViewIfNeeded({ timeout: 1500 });
      await parent.hover({ timeout: 2000, force: true });
      await page.waitForTimeout(600);
      const tips = await readTips(page);
      out.skills.push({ ...info, tips });
    } catch (err) {
      out.skills.push({ ...info, error: String(err).slice(0, 120) });
    }
    await page.mouse.move(0, 0).catch(() => undefined);
  }

  // Página /inventory.
  await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/inventory`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4500);
  out.inventory = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    const clean = (el) => (el ? el.outerHTML.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,…').replace(/\s+/g, ' ').slice(0, 1200) : null);
    return {
      text: (main.innerText || '').split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 80),
      imgs: [...main.querySelectorAll('img')].slice(0, 40).map((im) => ({
        src: (im.getAttribute('src') || '').slice(0, 80),
        alt: im.getAttribute('alt'),
        parentText: (im.parentElement?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 90),
        parentHtml: clean(im.parentElement)?.slice(0, 500),
      })),
      svgs: [...main.querySelectorAll('svg')].slice(0, 8).map((s) => ({
        box: `${Math.round(s.getBoundingClientRect().width)}x${Math.round(s.getBoundingClientRect().height)}`,
        uses: [...s.querySelectorAll('use')].map((u) => u.getAttribute('href') || u.getAttribute('xlink:href')).slice(0, 12),
        html: clean(s)?.slice(0, 500),
      })),
    };
  });
  out.inventoryHover = [];
  const invTargets = page.locator('main [title], main img, main svg use, main [aria-label]');
  const ic = Math.min(await invTargets.count(), 30);
  for (let i = 0; i < ic; i += 1) {
    const el = invTargets.nth(i);
    const label = await el.evaluate((e) => `${e.tagName.toLowerCase()} alt=${e.getAttribute('alt')} title=${e.getAttribute('title')} aria=${e.getAttribute('aria-label')} href=${e.getAttribute('href')}`).catch(() => '');
    try {
      await el.hover({ timeout: 900, force: true });
      await page.waitForTimeout(350);
      const tips = await readTips(page);
      if (tips.length) out.inventoryHover.push({ label: label.slice(0, 90), tips });
    } catch {
      // sin tooltip
    }
    await page.mouse.move(0, 0).catch(() => undefined);
  }
  await ctx.close();
  return out;
}

const result = { en: await run('en', 'en'), es: await run('es', 'es') };
writeFileSync(path.join(outDir, `descriptions3-${brute}.json`), JSON.stringify(result, null, 2));
console.log(
  JSON.stringify(
    {
      en: { env: result.en.env, skills: result.en.skills.length, invText: result.en.inventory.text.slice(0, 12), invImgs: result.en.inventory.imgs.length, invSvgs: result.en.inventory.svgs.length, invHover: result.en.inventoryHover.length },
      es: { env: result.es.env, skills: result.es.skills.length, invText: result.es.inventory.text.slice(0, 12), invHover: result.es.inventoryHover.length, skillTips: result.es.skills.map((s) => s.tips?.[0]).filter(Boolean).slice(0, 3) },
    },
    null,
    2,
  ),
);
await persistent.close();
