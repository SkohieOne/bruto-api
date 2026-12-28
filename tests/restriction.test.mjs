// Contrato del workspace API-first (bruto-api):
// - src/api-client.ts es el ÚNICO módulo que habla con My Brute mediante HTTP
//   directo (canary headers x-verif-x-*, x-fp, CSRF, FPE, authenticate).
// - src/http.ts es el único módulo de observación pasiva (Playwright waitForResponse;
//   documentado en docs/audit.md).
// - src/webhook.ts y src/notifier.ts: envío de notificaciones al webhook configurado.
// - src/web/**: panel/servidor/workers Playwright; el servidor no llama al juego.
// - El frontend del panel solo habla con el panel (/api/...), nunca con el juego.
// Si aparece una infracción nueva, este test falla.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (name.endsWith('.ts') || name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).replaceAll('\\', '/');
}

const files = walk(SRC).map((file) => ({ file, rel: rel(file), text: readFileSync(file, 'utf8') }));

// Archivos fuera del alcance del bot contra el juego:
// - src/api-client.ts: único módulo HTTP directo (reemplaza el rol de src/http.ts
//   del bot Playwright).
// - src/http.ts: único módulo de observación pasiva (waitForResponse).
// - src/webhook.ts y src/notifier.ts: envío de notificaciones al webhook configurado.
// - src/web/**: panel/servidor/workers Playwright; el servidor no llama al juego.
const API_CLIENT = 'src/api-client.ts';
const OBSERVER = 'src/http.ts';
const EXTERNAL_HTTP = new Set(['src/webhook.ts', 'src/notifier.ts']);
const isPanel = (r) => r.startsWith('src/web/');
const isBot = (r) => !isPanel(r) && !EXTERNAL_HTTP.has(r) && r !== API_CLIENT && r !== OBSERVER;

test('src/api-client.ts y src/http.ts existen (módulos HTTP/observación del workspace)', () => {
  const api = files.find((entry) => entry.rel === API_CLIENT);
  assert.ok(api, 'debe existir src/api-client.ts');
  const http = files.find((entry) => entry.rel === OBSERVER);
  assert.ok(http, 'debe existir src/http.ts');
  assert.match(http.text, /waitForResponse/, 'http.ts es el único módulo que escucha respuestas');
});

test('ningún módulo del bot hace fetch ni peticiones HTTP propias', () => {
  const offenders = [];
  const pattern = /\bfetch\s*\(|https?\.request\s*\(|https?\.get\s*\(|node-fetch|undici|axios|got\s*\(/;
  for (const { rel: r, text } of files) {
    if (!isBot(r)) continue;
    if (pattern.test(text)) offenders.push(r);
  }
  assert.deepEqual(offenders, [], `módulos del bot con HTTP propio: ${offenders.join(', ')}`);
});

test('ningún archivo del juego usa page.evaluate con fetch ni peticiones del navegador', () => {
  const offenders = [];
  for (const { rel: r, text } of files) {
    if (!isBot(r)) continue;
    // fetch dentro del texto de un evaluate(() => ...) o XMLHttpRequest/beacon.
    if (/page\.evaluate[\s\S]{0,600}?\bfetch\s*\(/.test(text)) offenders.push(`${r}: page.evaluate con fetch`);
    if (/XMLHttpRequest|sendBeacon/.test(text)) offenders.push(`${r}: XHR/beacon`);
  }
  assert.deepEqual(offenders, [], offenders.join('; '));
});

test('los listeners de red del bot solo viven en src/http.ts (observación pasiva)', () => {
  const offenders = [];
  const listenerPatterns = [
    /\.waitForResponse\s*\(/,
    /\.waitForRequest\s*\(/,
    /page\.on\s*\(\s*['"](request|response|requestfinished|requestfailed)/,
    /context\.on\s*\(\s*['"](request|response|requestfinished|requestfailed)/,
    /page\.route\s*\(/,
    /context\.route\s*\(/,
    /page\.routeFromHAR\s*\(/,
  ];
  for (const { rel: r, text } of files) {
    if (!isBot(r)) continue;
    for (const pattern of listenerPatterns) {
      if (pattern.test(text)) offenders.push(`${r}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, [], `listeners de red fuera de ${OBSERVER}: ${offenders.join('; ')}`);
});

test('quien observa respuestas lo hace mediante el módulo único src/http.ts', () => {
  const offenders = [];
  for (const { rel: r, text } of files) {
    if (r === OBSERVER || isPanel(r)) continue;
    if (/\bwaitForApiResponse\s*\(/.test(text) && !/from\s+['"]\.\.?\/http\.js['"]/.test(text)) {
      offenders.push(`${r}: usa waitForApiResponse sin importarlo de http.js`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('; '));
});

test('el frontend no llama al sitio del juego (solo URLs oficiales como enlaces)', () => {
  const webDir = path.join(ROOT, 'web');
  const offenders = [];
  for (const name of readdirSync(webDir)) {
    if (!name.endsWith('.js')) continue;
    const text = readFileSync(path.join(webDir, name), 'utf8');
    const manual = /fetch\s*\(\s*['"`]https?:\/\/(?!\/)/.exec(text);
    if (manual) offenders.push(`web/${name}: fetch a URL absoluta`);
  }
  function walkWeb(dir) {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walkWeb(full);
      else if (name.endsWith('.js')) {
        const text = readFileSync(full, 'utf8');
        if (/fetch\s*\(\s*['"`]https?:\/\//.test(text)) offenders.push(`${rel(full)}: fetch a URL absoluta`);
        if (/XMLHttpRequest/.test(text)) offenders.push(`${rel(full)}: XMLHttpRequest`);
      }
    }
  }
  walkWeb(webDir);
  assert.deepEqual([...new Set(offenders)], [], offenders.join('; '));
});