// Diagnóstico de SOLO LECTURA (segunda pasada): tooltips de habilidades en inglés
// y en español (contexto aislado con localStorage.language=es), tablero de armas
// e inventario. No pulsa acciones de juego.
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
  if (lang !== 'en') {
    await ctx.addInitScript((l) => {
      try {
        localStorage.setItem('language', l);
      } catch {
        // sin almacenamiento
      }
    }, lang);
  }
  const page = await ctx.newPage();
  await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/cell`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  const out = {};
  out.env = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    language: localStorage.getItem('language'),
    storage: Object.keys(localStorage),
    bodySample: (document.querySelector('main')?.innerText || '').split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 25),
  }));

  // Estructura alrededor de imágenes de habilidades / inventario / tablero de armas.
  out.dom = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    const clean = (el) => (el ? el.outerHTML.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,…').replace(/\s+/g, ' ').slice(0, 1400) : null);
    const skillImgs = [...main.querySelectorAll('img[src*="/images/skills/"]')];
    const inv = main.querySelector('img[src*="/images/inventory"]');
    const board = [...main.querySelectorAll('svg')].find((s) => s.querySelector('use'));
    return {
      skillCount: skillImgs.length,
      ownedAttr: skillImgs.slice(0, 6).map((im) => ({
        alt: im.getAttribute('alt'),
        cls: im.getAttribute('class'),
        opacity: getComputedStyle(im).opacity,
        parentCls: im.parentElement?.className,
        html: clean(im.parentElement)?.slice(0, 500),
      })),
      inventory: clean(inv?.closest('div, button, [role="button"]') || inv?.parentElement)?.slice(0, 900),
      board: clean(board)?.slice(0, 500),
      boardParent: clean(board?.parentElement)?.slice(0, 900),
      siblings: [...(board?.parentElement?.children || [])].slice(0, 8).map((c) => `${c.tagName.toLowerCase()} ${(c.className || '').toString().slice(0, 50)} text=${(c.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40)}`),
    };
  });

  // Hover en habilidades poseídas (opacidad 1) y en todas.
  out.skills = [];
  const skillLoc = page.locator('main img[src*="/images/skills/"]');
  const sc = await skillLoc.count();
  for (let i = 0; i < Math.min(sc, 14); i += 1) {
    const im = skillLoc.nth(i);
    const alt = await im.getAttribute('alt').catch(() => null);
    const opacity = await im.evaluate((el) => getComputedStyle(el).opacity).catch(() => '?');
    if (opacity !== '1') continue;
    try {
      await im.scrollIntoViewIfNeeded({ timeout: 1500 });
      await im.hover({ timeout: 2000, force: true });
      await page.waitForTimeout(500);
      out.skills.push({ alt, opacity, tips: await readTips(page) });
    } catch (err) {
      out.skills.push({ alt, opacity, error: String(err).slice(0, 100) });
    }
    await page.mouse.move(0, 0).catch(() => undefined);
  }

  // Hover sobre el tablero de armas y sus <use>.
  out.boardHover = [];
  const useLoc = page.locator('main svg use');
  const uc = await useLoc.count();
  for (let i = 0; i < Math.min(uc, 10); i += 1) {
    const u = useLoc.nth(i);
    const href = await u.getAttribute('href').catch(() => null);
    try {
      await u.hover({ timeout: 1200, force: true });
      await page.waitForTimeout(300);
      const t = await readTips(page);
      if (t.length) out.boardHover.push({ href, tips: t });
    } catch {
      // sin tooltip
    }
    await page.mouse.move(0, 0).catch(() => undefined);
  }

  await ctx.close();
  return out;
}

const result = {
  en: await run('en', 'en'),
  es: await run('es', 'es'),
};
writeFileSync(path.join(outDir, `descriptions2-${brute}.json`), JSON.stringify(result, null, 2));
console.log(
  JSON.stringify(
    {
      en: { lang: result.en.env.lang, language: result.en.env.language, skills: result.en.skills.length, boardHover: result.en.boardHover.length, skillCount: result.en.dom.skillCount },
      es: { lang: result.es.env.lang, language: result.es.env.language, skills: result.es.skills.length, boardHover: result.es.boardHover.length, skillCount: result.es.dom.skillCount, sample: result.es.env.bodySample.slice(0, 8) },
    },
    null,
    2,
  ),
);
await persistent.close();
