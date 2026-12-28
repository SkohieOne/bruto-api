// Diagnóstico de solo lectura de páginas auxiliares del bruto: inventario y
// destino/rango. No pulsa botones ni ejecuta acciones.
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
const out = {};
for (const sub of ['inventory', 'destiny', 'ranking/11']) {
  await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/${sub}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4000);
  const info = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    const clean = (el) => el.outerHTML.replace(/\s+/g, ' ').replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,…').slice(0, 1800);
    const items = [...main.querySelectorAll('img')].map((im) => {
      const par = im.parentElement;
      return {
        src: im.getAttribute('src')?.slice(0, 90),
        alt: im.getAttribute('alt'),
        title: im.getAttribute('title'),
        box: `${Math.round(im.getBoundingClientRect().width)}x${Math.round(im.getBoundingClientRect().height)}`,
        parentText: (par?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 120),
        parentHtml: par ? clean(par).slice(0, 500) : null,
      };
    });
    const svgs = [...main.querySelectorAll('svg')].map((s) => ({
      aria: s.getAttribute('aria-label'),
      title: s.querySelector('title')?.textContent,
      cls: (s.getAttribute('class') || '').slice(0, 50),
      box: `${Math.round(s.getBoundingClientRect().width)}x${Math.round(s.getBoundingClientRect().height)}`,
      html: clean(s).slice(0, 260),
    }));
    return { url: location.href, text: (main.innerText || '').trim().split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 70), items, svgs: svgs.slice(0, 20) };
  });
  out[sub] = info;
}
writeFileSync(path.join(outDir, `pages-${brute}.json`), JSON.stringify(out, null, 2));
console.log(Object.entries(out).map(([k, v]) => `${k}: text=${v.text.length} imgs=${v.items.length} svgs=${v.svgs.length}`).join(' | '));
await context.close();
