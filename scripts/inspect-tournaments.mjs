// Diagnóstico de solo lectura: DOM de la página de torneos y de la celda
// (rango, aviso de torneo). No pulsa botones ni ejecuta acciones.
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
for (const sub of ['tournaments', 'cell']) {
  await page.goto(`${baseUrl}/${encodeURIComponent(brute)}/${sub}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  out[sub] = await page.evaluate(() => {
    const main = document.querySelector('main') || document.querySelector('#root') || document.body;
    const clean = (el) => el.outerHTML.replace(/\s+/g, ' ').replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,…').slice(0, 2400);
    return {
      url: location.href,
      text: (main.innerText || '').trim().split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 90),
      links: [...main.querySelectorAll('a[href]')].slice(0, 40).map((a) => ({ href: a.getAttribute('href'), text: (a.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80) })),
      buttons: [...main.querySelectorAll('button, [role="button"]')].slice(0, 25).map((b) => ({ text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80), cls: (b.getAttribute('class') || '').slice(0, 60), disabled: b.disabled ?? null })),
      lists: [...main.querySelectorAll('li')].slice(0, 30).map((li) => clean(li).slice(0, 700)),
      tables: [...main.querySelectorAll('table')].slice(0, 3).map((t) => clean(t).slice(0, 1500)),
      h: [...main.querySelectorAll('h1,h2,h3,h4,h5,h6')].slice(0, 20).map((h) => `${h.tagName}:${(h.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80)}`),
    };
  });
}
writeFileSync(path.join(outDir, `tournaments-${brute}.json`), JSON.stringify(out, null, 2));
console.log(Object.entries(out).map(([k, v]) => `${k}: lines=${v.text.length} links=${v.links.length} buttons=${v.buttons.length} li=${v.lists.length} tables=${v.tables.length}`).join(' | '));
await context.close();
