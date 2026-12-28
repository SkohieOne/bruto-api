// Diagnóstico de solo lectura: abre la celda real de un bruto en el perfil ya
// autenticado (nunca inicia sesión, nunca pulsa nada) y vuelca la estructura DOM
// relevante para documentar selectores. Uso: node scripts/inspect-cell.mjs Brute-2
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const brute = process.argv[2] || 'Brute-2';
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
await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/cell`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(6000);

const info = await page.evaluate(() => {
  const desc = (el) => {
    const attrs = [...el.attributes]
      .filter((a) => a.name !== 'style' && a.name !== 'd')
      .map((a) => `${a.name}="${String(a.value).slice(0, 80)}"`)
      .join(' ');
    const cls = el.className && typeof el.className === 'string' ? el.className : '';
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 90);
    const box = el.getBoundingClientRect();
    return `${el.tagName.toLowerCase()}${cls ? `.${cls.split(/\s+/).join('.')}` : ''} [${attrs}] (${Math.round(box.width)}x${Math.round(box.height)}) «${text}»`;
  };
  const root = document.querySelector('#root') || document.body;
  const all = [...root.querySelectorAll('*')];
  const interesting = all.filter((el) => {
    const cls = typeof el.className === 'string' ? el.className : '';
    const attrs = [...el.attributes].map((a) => a.name).join(' ');
    return /cell|brute|rank|stat|weapon|skill|pet|canvas|svg|img|avatar|body|visual|level|xp|destiny/i.test(`${cls} ${attrs} ${el.id}`);
  });
  const imgs = [...root.querySelectorAll('img')].map((el) => ({
    src: el.getAttribute('src'),
    alt: el.getAttribute('alt'),
    cls: typeof el.className === 'string' ? el.className : '',
    box: `${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`,
  }));
  const canvases = [...root.querySelectorAll('canvas')].map((el) => ({
    cls: typeof el.className === 'string' ? el.className : '',
    w: el.width,
    h: el.height,
    box: `${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`,
    parent: el.parentElement ? desc(el.parentElement) : null,
  }));
  const svgs = [...root.querySelectorAll('svg')].slice(0, 20).map((el) => ({ box: `${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`, cls: el.getAttribute('class'), parent: el.parentElement ? desc(el.parentElement) : null }));
  const dataAttrs = [...new Set(all.flatMap((el) => [...el.attributes].map((a) => a.name)).filter((n) => n.startsWith('data-')))];
  const links = [...root.querySelectorAll('a')].map((a) => `${a.getAttribute('href')} «${(a.innerText || '').trim().slice(0, 40)}»`);
  return {
    url: location.href,
    title: document.title,
    rootChildren: root.children.length ? [...root.children].map(desc) : [],
    mainText: (root.innerText || '').trim().split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 80),
    interesting: interesting.slice(0, 220).map(desc),
    imgs,
    canvases,
    svgs,
    dataAttrs,
    links: links.slice(0, 40),
  };
});

writeFileSync(path.join(outDir, `cell-${brute}.html`), await page.content());
writeFileSync(path.join(outDir, `cell-${brute}.json`), JSON.stringify(info, null, 2));
await page.screenshot({ path: path.join(outDir, `cell-${brute}.png`), fullPage: true });
console.log(JSON.stringify({ url: info.url, title: info.title, imgs: info.imgs.length, canvases: info.canvases.length, svgs: info.svgs.length, interesting: info.interesting.length, dataAttrs: info.dataAttrs }, null, 2));
await context.close();
