// Contrato del workspace API-first (bruto-api):
// - src/api-client.ts es el ÚNICO módulo que habla con My Brute mediante HTTP
//   directo (canary headers x-verif-x-*, x-fp, CSRF, FPE, authenticate).
// - Ningún otro módulo del bot hace fetch ni llamadas HTTP propias.
// - Ningún módulo del bot registra listeners de red (request/response/route).
// - Ningún módulo del bot usa page.evaluate con fetch ni XHR/beacon.
// Excepciones documentadas: src/api-client.ts es el módulo HTTP autorizado
// (reemplaza el rol de src/http.ts del bot). Cuando migren módulos de
// observación/notificación/panel, se añadirán como excepciones documentadas.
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

// Único módulo HTTP: src/api-client.ts (canary/x-fp/CSRF/FPE/registro).
const API_CLIENT = 'src/api-client.ts';
const isApiModule = (r) => r === API_CLIENT;
const isBot = (r) => !isApiModule(r);

test('src/api-client.ts existe (módulo HTTP único del workspace)', () => {
  const api = files.find((entry) => entry.rel === API_CLIENT);
  assert.ok(api, 'debe existir src/api-client.ts');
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
    if (/page\.evaluate[\s\S]{0,600}?\bfetch\s*\(/.test(text)) offenders.push(`${r}: page.evaluate con fetch`);
    if (/XMLHttpRequest|sendBeacon/.test(text)) offenders.push(`${r}: XHR/beacon`);
  }
  assert.deepEqual(offenders, [], offenders.join('; '));
});

test('los listeners de red del bot no viven fuera del módulo API', () => {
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
  assert.deepEqual(offenders, [], `listeners de red fuera de ${API_CLIENT}: ${offenders.join('; ')}`);
});