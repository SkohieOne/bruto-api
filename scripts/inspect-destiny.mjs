// Diagnóstico de solo lectura: página /destiny (historial de mejoras por nivel)
// y página /ranking/N (escala de rangos).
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
await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/destiny`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(4000);
const destiny = await page.evaluate(() => {
  const main = document.querySelector('main') || document.body;
  const clean = (s) => s.replace(/\s+/g, ' ').replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,…');
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter((c) => c && !c.startsWith('css-') && !c.startsWith('MuiTypography')).join('.') : '';
    const attrs = ['alt', 'title', 'aria-label', 'href', 'src', 'data-testid'].map((n) => (el.getAttribute(n) ? `${n}=${JSON.stringify(String(el.getAttribute(n)).slice(0, 80))}` : '')).filter(Boolean).join(' ');
    const b = el.getBoundingClientRect();
    const text = (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 70);
    return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${attrs ? ' ' + attrs : ''} (${Math.round(b.width)}x${Math.round(b.height)})${text ? ' «' + text + '»' : ''}`;
  };
  // Buscar contenedor de la lista de mejoras (primer nodo con texto "New weapon").
  const all = [...main.querySelectorAll('*')];
  const anchor = all.find((el) => el.children.length === 0 && /New weapon/i.test(el.textContent || ''));
  let listRoot = anchor;
  for (let i = 0; i < 6 && listRoot && listRoot.parentElement; i++) listRoot = listRoot.parentElement;
  const outline = (root, depth, out = []) => {
    if (depth > 5) return out;
    for (const el of root.children) {
      out.push(`${'  '.repeat(depth)}${label(el)}`);
      outline(el, depth + 1, out);
    }
    return out;
  };
  return {
    mainText: (main.innerText || '').trim().split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 60),
    outline: listRoot ? outline(listRoot, 0).slice(0, 120) : [],
    anchorHtml: anchor ? clean(anchor.parentElement?.parentElement?.outerHTML || '').slice(0, 1500) : null,
    allSvgs: [...main.querySelectorAll('svg')].map((s) => ({
      cls: (s.getAttribute('class') || '').slice(0, 40),
      box: `${Math.round(s.getBoundingClientRect().width)}x${Math.round(s.getBoundingClientRect().height)}`,
      parentText: (s.parentElement?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 90),
      parentHtml: clean(s.parentElement?.outerHTML || '').slice(0, 400),
    })).slice(0, 12),
    outImgs: [...main.querySelectorAll('img')].map((im) => ({ src: (im.getAttribute('src') || '').slice(0, 80), alt: im.getAttribute('alt'), box: `${Math.round(im.getBoundingClientRect().width)}x${Math.round(im.getBoundingClientRect().height)}`, parentText: (im.parentElement?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 90) })).slice(0, 30),
  };
});

await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/ranking/11`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(3500);
const ranking = await page.evaluate(() => {
  const main = document.querySelector('main') || document.body;
  return {
    text: (main.innerText || '').trim().split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 90),
    imgs: [...main.querySelectorAll('img')].map((im) => ({ src: im.getAttribute('src'), alt: im.getAttribute('alt'), title: im.getAttribute('title') })).slice(0, 30),
  };
});
writeFileSync(path.join(outDir, `destiny-${brute}.json`), JSON.stringify({ destiny, ranking }, null, 2));
console.log('ok destiny outline', destiny.outline.length);
await context.close();
