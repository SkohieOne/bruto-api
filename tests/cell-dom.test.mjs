// Parser del DOM real de la celda y del destino, con fixtures HTML anonimizadas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildCellProfile, decodePngDataUrl, extractCellRaw, extractDestinyRaw, parseFate, pngSize } from '../dist/cell-dom.js';
import { SELECTORS } from '../dist/selectors.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cellHtml = readFileSync(path.join(here, 'fixtures', 'cell-anonymized.html'), 'utf8');
const destinyHtml = readFileSync(path.join(here, 'fixtures', 'destiny-anonymized.html'), 'utf8');
const SEL = SELECTORS.cell.dom;

let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true });
});
test.after(async () => {
  await browser?.close();
});

async function readFixture(html, fn, arg) {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(fn, arg);
  await page.close();
  return result;
}

test('celda real: stats, XP, clase, rango, iconos poseídos, visual y combates', async () => {
  const raw = await readFixture(cellHtml, extractCellRaw, { sel: SEL, brute: 'Sample-Brute' });
  assert.equal(raw.levelText, 'Level 3');
  assert.equal(raw.xpLabel, '5 / 9');
  assert.equal(raw.destiny, 'Padawan');
  assert.equal(raw.rankHref, '/sample-brute/ranking/11');
  assert.match(raw.rankText ?? '', /123456/);
  // 4 iconos de habilidad: 2 poseídos (opacidad 1) y 2 atenuados (0.4).
  const owned = raw.skillIcons.filter((icon) => icon.owned).map((icon) => icon.alt).sort();
  assert.deepEqual(owned, ['lightningBolt', 'treat']);
  // El visual de la celda es el <img alt="Sample-Brute"> más grande (71x170), no el de la barra (22x53).
  assert.ok(raw.visual);
  assert.equal(raw.visual.isPngDataUrl, true);
  assert.equal(raw.visual.width, 71);
  assert.equal(raw.fights.length, 3);
  assert.equal(raw.fights[0].fightId, '11111111-2222-3333-4444-555555555555');

  const destinyRaw = await readFixture(destinyHtml, extractDestinyRaw, { main: 'main' });
  const profile = buildCellProfile({
    raw,
    destiny: destinyRaw,
    skillDetails: { lightningbolt: { title: 'Lightning Bolt', description: 'You strike faster than your shadow.' }, treat: { title: 'Treat', description: 'Bring a treat to put pets back on their feet.' } },
    skillIcons: { lightningbolt: 'data:image/png;base64,AAAA', treat: 'data:image/png;base64,BBBB' },
  });
  assert.equal(profile.hp, 120);
  assert.equal(profile.strength, 4);
  assert.equal(profile.agility, 2);
  assert.equal(profile.speed, 3);
  assert.equal(profile.xpCurrent, 5);
  assert.equal(profile.xpNeeded, 9);
  assert.equal(profile.destiny, 'Padawan');
  assert.equal(profile.rank, 11);
  assert.equal(profile.rankingPosition, 123456);
  assert.deepEqual(profile.weapons, ['Scimitar', 'Knife']);
  assert.deepEqual(profile.pets, ['Dog']);
  assert.deepEqual(profile.skills.sort(), ['Lightning Bolt', 'Treat']);
  const skill = profile.items.find((item) => item.name === 'Lightning Bolt');
  assert.equal(skill.description, 'You strike faster than your shadow.');
  assert.equal(skill.icon, 'data:image/png;base64,AAAA');
  // Armas: sin icono ni descripción propios en el DOM; no se inventa nada.
  const knife = profile.items.find((item) => item.kind === 'weapon' && item.name === 'Knife');
  assert.equal(knife.description, null);
  assert.equal(knife.icon, null);
  const statGain = profile.items.find((item) => item.kind === 'stat');
  assert.equal(statGain.label, '+12 en Vida');
  // Combates: victoria, derrota y subida de nivel con su XP.
  assert.deepEqual(profile.fights.map((f) => f.outcome), ['win', 'loss', 'levelup']);
  assert.equal(profile.fights[0].xp, 2);
  assert.equal(profile.fights[1].xp, 1);
});

test('destino real: hitos de nivel (arma, habilidad, mascota y estadística)', async () => {
  const destinyRaw = await readFixture(destinyHtml, extractDestinyRaw, { main: 'main' });
  const fate = parseFate(destinyRaw.entries);
  assert.deepEqual(
    fate.map((entry) => [entry.level, entry.kind, entry.name]),
    [
      [1, 'weapon', 'Scimitar'],
      [2, 'stat', 'HP'],
      [2, 'weapon', 'Knife'],
      [3, 'skill', 'Lightning Bolt'],
      [4, 'pet', 'Dog'],
      [4, 'stat', 'Speed'],
    ],
  );
  assert.equal(fate[1].label, '+12 en Vida');
  assert.equal(fate[5].label, '+2 en Velocidad');
});

test('celda sin datos reales: todo queda null/vacío (nunca se inventa)', async () => {
  const raw = await readFixture('<html><body><main><p>Vacío</p></main></body></html>', extractCellRaw, { sel: SEL, brute: 'Nadie' });
  assert.equal(raw.levelText, null);
  assert.equal(raw.xpLabel, null);
  assert.equal(raw.visual, null);
  assert.equal(raw.rankHref, null);
  const profile = buildCellProfile({ raw, destiny: null });
  assert.equal(profile.level, null);
  assert.equal(profile.hp, null);
  assert.equal(profile.rank, null);
  assert.deepEqual(profile.items, []);
  assert.deepEqual(profile.fights, []);
});

test('PNG data URL: se decodifica el render oficial y se leen sus dimensiones', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const buf = decodePngDataUrl(`data:image/png;base64,${png}`);
  assert.ok(buf);
  assert.deepEqual(pngSize(buf), { width: 1, height: 1 });
  assert.equal(decodePngDataUrl('data:image/png;base64,no-es-png'), null);
  assert.equal(decodePngDataUrl('https://ejemplo.invalid/bruto.png'), null);
});
