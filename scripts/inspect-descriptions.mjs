// Diagnóstico de SOLO LECTURA: cómo expone el sitio real nombres/descripciones
// (tooltips al pasar el ratón, tablero de armas, /destiny, idioma). No pulsa
// acciones de juego ni cambia preferencias de la cuenta.
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const brute = process.argv[2] || 'sdaadsdasf123';
const baseUrl = process.env.BASE_URL || 'https://mybrute.eternaltwin.org';
const profile = process.env.PROFILE_DIR || path.join(os.homedir(), 'mybrute-bot', 'data', 'browser-profile');
const outDir = process.env.OUT_DIR || '/tmp/inspect';
mkdirSync(outDir, { recursive: true });

const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  viewport: { width: 1366, height: 900 },
  locale: 'en-US',
});
const page = context.pages()[0] ?? (await context.newPage());
const out = {};

async function tips() {
  return page.evaluate(() =>
    [...document.querySelectorAll('[role="tooltip"], .MuiTooltip-tooltip')].map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean),
  );
}

await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/cell`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(5000);

out.env = await page.evaluate(() => ({
  lang: document.documentElement.lang,
  storage: Object.keys(localStorage),
  lng: localStorage.getItem('i18nextLng'),
  langKeys: Object.fromEntries(Object.keys(localStorage).filter((k) => /lang|i18n|lng/i.test(k)).map((k) => [k, localStorage.getItem(k)])),
  headerButtons: [...document.querySelectorAll('header button, header [role="button"], header a')].slice(0, 25).map((b) => ({
    text: (b.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40),
    aria: b.getAttribute('aria-label'),
    title: b.getAttribute('title'),
  })),
}));

// Tablero de armas / svg: estructura y atributos.
out.cell = await page.evaluate(() => {
  const main = document.querySelector('main') || document.body;
  const svgs = [...main.querySelectorAll('svg')].map((s) => ({
    box: `${Math.round(s.getBoundingClientRect().width)}x${Math.round(s.getBoundingClientRect().height)}`,
    uses: [...s.querySelectorAll('use')].map((u) => ({ href: u.getAttribute('href') || u.getAttribute('xlink:href'), title: u.getAttribute('title') })),
    html: s.outerHTML.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,…').slice(0, 700),
  }));
  const imgs = [...main.querySelectorAll('img')].map((im) => ({
    src: (im.getAttribute('src') || '').slice(0, 70),
    alt: im.getAttribute('alt'),
    title: im.getAttribute('title'),
    parentText: (im.parentElement?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
  }));
  return { svgs: svgs.slice(0, 10), imgs: imgs.slice(0, 30) };
});

// Hover en habilidades poseídas y en elementos del tablero de armas.
out.hoverSkills = [];
const skillImgs = page.locator('main img[src*="/images/skills/"]');
const skillCount = Math.min(await skillImgs.count(), 12);
for (let i = 0; i < skillCount; i += 1) {
  const im = skillImgs.nth(i);
  const alt = await im.getAttribute('alt').catch(() => null);
  try {
    await im.hover({ timeout: 2000 });
    await page.waitForTimeout(400);
    const t = await tips();
    out.hoverSkills.push({ alt, tips: t.slice(-2) });
  } catch (err) {
    out.hoverSkills.push({ alt, error: String(err).slice(0, 120) });
  }
  await page.mouse.move(0, 0).catch(() => undefined);
}

out.hoverBoard = [];
const uses = page.locator('main svg use');
const useCount = Math.min(await uses.count(), 16);
for (let i = 0; i < useCount; i += 1) {
  const u = uses.nth(i);
  const href = await u.getAttribute('href').catch(() => null);
  try {
    await u.hover({ timeout: 1500 });
    await page.waitForTimeout(350);
    const t = await tips();
    out.hoverBoard.push({ href, tips: t.slice(-2) });
  } catch (err) {
    out.hoverBoard.push({ href, error: String(err).slice(0, 100) });
  }
  await page.mouse.move(0, 0).catch(() => undefined);
}

// /destiny: entradas, iconos y tooltips.
await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/destiny`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(4500);
out.destiny = await page.evaluate(() => {
  const main = document.querySelector('main') || document.body;
  const entries = [...main.querySelectorAll('li > aside, li')].slice(0, 24).map((li) => ({
    text: (li.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    html: li.outerHTML.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,…').replace(/\s+/g, ' ').slice(0, 900),
  }));
  return { text: (main.innerText || '').split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 50), entries };
});
out.hoverDestiny = [];
const dEnts = page.locator('main li > aside, main li');
const dc = Math.min(await dEnts.count(), 12);
for (let i = 0; i < dc; i += 1) {
  const li = dEnts.nth(i);
  try {
    await li.hover({ timeout: 1500 });
    await page.waitForTimeout(350);
    const t = await tips();
    if (t.length) out.hoverDestiny.push({ i, text: (await li.innerText()).replace(/\s+/g, ' ').slice(0, 60), tips: t.slice(-2) });
  } catch {
    // sin tooltip
  }
  await page.mouse.move(0, 0).catch(() => undefined);
}

writeFileSync(path.join(outDir, `descriptions-${brute}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ env: out.env, svgCount: out.cell.svgs.length, imgs: out.cell.imgs.length, hoverSkills: out.hoverSkills.length, hoverBoard: out.hoverBoard.filter((x) => x.tips?.length).length, destinyEntries: out.destiny.entries.length, destinyTips: out.hoverDestiny.length }, null, 2));
await context.close();
