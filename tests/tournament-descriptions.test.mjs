// Unitarios de la tarea: precedencia de inscripción automática en torneos,
// ventana horaria/hora preferida con jitter, catálogo en español completo,
// parser de tooltips con fixtures anonimizadas y resolución de descripciones.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  effectiveTournamentAuto,
  effectiveTournamentSchedule,
} from '../dist/accounts.js';
import {
  hhmmToMinutes,
  isWithinPreferredTournamentWindow,
  isWithinTimeWindow,
} from '../dist/tournament-schedule.js';
import {
  CATALOG_ENTRIES,
  CATALOG_VERSION,
  catalogCounts,
  findCatalogEntry,
} from '../dist/data/catalog.es.js';
import {
  describeChoiceForDisplay,
  itemCacheFileFor,
  readItemTextCache,
  recordItemTexts,
  resolveItemDescription,
} from '../dist/item-descriptions.js';
import { parseTooltipText } from '../dist/tooltip-parser.js';

function accountsFixture() {
  const base = {
    id: 'main',
    label: 'Principal',
    profileDir: 'data/browser-profile',
    isDefault: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastSyncAt: null,
    session: { state: 'unknown', checkedAt: null, message: null },
    levelUpStrategy: 'inherit',
    excluded: false,
    schedule: { enabled: false, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300 },
    limits: { maxActionsPerRun: null, maxFightsPerBrutePerDay: null, tournamentsEnabled: null },
    createTargetBrutes: null,
    slotPurchase: 'inherit',
    slotSpendConfirmedAt: null,
    creation: { bruteCount: null, gold: null, nextSlotCost: null, slotsAvailable: null, freeSlotAvailable: null, canCreate: null, canBuySlot: null, updatedAt: null },
    tournamentPreferredTime: null,
    tournamentJitterMaxSeconds: null,
  };
  return {
    schemaVersion: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    accounts: { main: base },
    brutes: {},
  };
}

test('torneo automático: precedencia bruto → cuenta → global', () => {
  const data = accountsFixture();
  // Sin preferencias: manda el global.
  assert.equal(effectiveTournamentAuto(data, 'alpha', true), true);
  assert.equal(effectiveTournamentAuto(data, 'alpha', false), false);
  // Cuenta desactiva; el global activo no la reactiva.
  data.accounts.main.limits.tournamentsEnabled = false;
  assert.equal(effectiveTournamentAuto(data, 'alpha', true), false);
  // Bruto activa por encima de la cuenta.
  data.brutes.alpha = { tournamentAuto: 'on' };
  assert.equal(effectiveTournamentAuto(data, 'alpha', false), true);
  // Bruto desactiva por encima de cuenta activa y global activo.
  data.accounts.main.limits.tournamentsEnabled = true;
  data.brutes.alpha = { tournamentAuto: 'off' };
  assert.equal(effectiveTournamentAuto(data, 'alpha', true), false);
  // Heredar en el bruto usa la cuenta.
  data.brutes.alpha = { tournamentAuto: 'inherit' };
  assert.equal(effectiveTournamentAuto(data, 'alpha', true), true);
  data.accounts.main.limits.tournamentsEnabled = false;
  assert.equal(effectiveTournamentAuto(data, 'alpha', true), false);
});

test('torneo automático: hora preferida y jitter efectivos (bruto → cuenta → global)', () => {
  const data = accountsFixture();
  assert.deepEqual(effectiveTournamentSchedule(data, 'alpha', '00:30', 300), { preferredTime: '00:30', jitterMaxSeconds: 300 });
  data.accounts.main.tournamentPreferredTime = '08:00';
  data.accounts.main.tournamentJitterMaxSeconds = 600;
  assert.deepEqual(effectiveTournamentSchedule(data, 'alpha', '00:30', 300), { preferredTime: '08:00', jitterMaxSeconds: 600 });
  data.brutes.alpha = { tournamentPreferredTime: '12:15', tournamentJitterMaxSeconds: 0 };
  assert.deepEqual(effectiveTournamentSchedule(data, 'alpha', '00:30', 300), { preferredTime: '12:15', jitterMaxSeconds: 0 });
});

test('ventana horaria global y ventana preferida con jitter', () => {
  assert.equal(hhmmToMinutes('00:30'), 30);
  assert.equal(hhmmToMinutes('23:59'), 1439);
  assert.equal(hhmmToMinutes('25:00'), null);
  const utc = (h, m) => new Date(Date.UTC(2026, 5, 1, h, m));
  assert.equal(isWithinTimeWindow('00:00', '23:59', utc(12, 0), 'UTC'), true);
  assert.equal(isWithinTimeWindow('09:00', '17:00', utc(8, 59), 'UTC'), false);
  assert.equal(isWithinTimeWindow('09:00', '17:00', utc(17, 0), 'UTC'), true);
  // Cruce de medianoche.
  assert.equal(isWithinTimeWindow('22:00', '02:00', utc(23, 30), 'UTC'), true);
  assert.equal(isWithinTimeWindow('22:00', '02:00', utc(12, 0), 'UTC'), false);
  // Hora preferida 00:30 con jitter 300 s = ventana [00:30, 00:35].
  assert.equal(isWithinPreferredTournamentWindow('00:30', 300, utc(0, 30), 'UTC'), true);
  assert.equal(isWithinPreferredTournamentWindow('00:30', 300, utc(0, 35), 'UTC'), true);
  assert.equal(isWithinPreferredTournamentWindow('00:30', 300, utc(0, 36), 'UTC'), false);
  assert.equal(isWithinPreferredTournamentWindow('00:30', 300, utc(23, 0), 'UTC'), false);
  // Sin hora preferida no restringe.
  assert.equal(isWithinPreferredTournamentWindow(null, 0, utc(5, 0), 'UTC'), true);
  // Cruce de medianoche de la ventana preferida.
  assert.equal(isWithinPreferredTournamentWindow('23:58', 300, utc(0, 2), 'UTC'), true);
});

test('catálogo en español completo: sin entradas vacías y con fuente', () => {
  assert.equal(CATALOG_VERSION, 1);
  const counts = catalogCounts();
  assert.ok(counts.weapon >= 26, `armas: ${counts.weapon}`);
  assert.ok(counts.skill >= 55, `habilidades: ${counts.skill}`);
  assert.ok(counts.pet >= 5, `mascotas: ${counts.pet}`);
  assert.ok(counts.stat >= 4, `stats: ${counts.stat}`);
  const keys = new Set();
  for (const entry of CATALOG_ENTRIES) {
    assert.match(entry.key, /^[a-z0-9]+$/);
    assert.ok(!keys.has(entry.key), `clave duplicada: ${entry.key}`);
    keys.add(entry.key);
    assert.ok(entry.nameEs.trim().length > 0, `nombre vacío en ${entry.key}`);
    assert.ok(entry.descriptionEs.trim().length >= 20, `descripción vacía en ${entry.key}`);
    assert.ok(entry.source.trim().length > 0, `fuente vacía en ${entry.key}`);
    assert.ok(!/descripcion no disponible/i.test(entry.descriptionEs));
  }
  // Elementos conocidos de la tarea.
  assert.equal(findCatalogEntry('weapon', ['Scimitar'])?.nameEs, 'Cimitarra');
  assert.equal(findCatalogEntry('weapon', ['Knife'])?.nameEs, 'Cuchillo');
  assert.equal(findCatalogEntry('skill', ['lightningBolt'])?.nameEs, 'Rayo');
  assert.equal(findCatalogEntry('skill', ['Treat'])?.nameEs, 'Golosina');
  assert.equal(findCatalogEntry('stat', ['HP', 'Vida'])?.nameEs, 'Vida');
});

test('parser de tooltips con fixture anonimizada', () => {
  const raw = [
    'Lightning Bolt',
    'You strike faster than your shadow.',
    '+2 speed',
    '+20% chance to strike first',
    '',
  ].join('\n');
  const parsed = parseTooltipText(raw);
  assert.equal(parsed.title, 'Lightning Bolt');
  assert.equal(parsed.description, 'You strike faster than your shadow.');
  assert.deepEqual(parsed.effectLines, ['+2 speed', '+20% chance to strike first']);
  assert.ok(parsed.numbers.includes('+2'));
  assert.ok(parsed.numbers.includes('+20%'));

  // Tooltip de una sola frase larga: todo es descripción, sin título falso.
  const single = parseTooltipText('Fighting takes a toll. That is why I always bring a treat to put my pets back on their feet.');
  assert.equal(single.title, null);
  assert.match(single.description ?? '', /Fighting takes a toll/);
  assert.deepEqual(single.effectLines, []);

  // Texto vacío.
  assert.deepEqual(parseTooltipText('   '), { title: null, description: null, effectLines: [], numbers: [] });
});

test('descripciones: catálogo, «Descripción no disponible» con motivo y caché privada', () => {
  // Conocido: catálogo en español.
  const knife = resolveItemDescription({ kind: 'weapon', name: 'Knife', label: 'Knife' });
  assert.equal(knife.available, true);
  assert.equal(knife.nameEs, 'Cuchillo');
  assert.match(knife.descriptionEs, /Arma ligera/);
  assert.equal(knife.source, 'catalogo-propio v1');

  // Desconocido sin texto: no inventa, muestra el motivo.
  const unknown = resolveItemDescription({ kind: 'weapon', name: 'Laser', label: 'Laser' });
  assert.equal(unknown.available, false);
  assert.equal(unknown.descriptionEs, null);
  assert.match(unknown.unavailableReason, /Sin descripción verificada/);

  // Solo texto en inglés del sitio: no se traduce por suposición.
  const englishOnly = resolveItemDescription({ kind: 'skill', name: 'Mystery', label: 'Mystery', description: 'Does something odd.' });
  assert.equal(englishOnly.available, false);
  assert.match(englishOnly.unavailableReason, /otro idioma/);
  assert.equal(englishOnly.descriptionEs, null);

  // Caché privada en data/: escritura y lectura; texto en español sirve para elementos ausentes.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-desc-'));
  try {
    const cacheFile = itemCacheFileFor(path.join(dir, 'state.json'));
    assert.equal(path.basename(cacheFile), 'item-descriptions.json');
    const changed = recordItemTexts(cacheFile, [{ kind: 'skill', name: 'Nueva Habilidad', description: 'Texto verificado en español del sitio.', effect: '+3 de velocidad' }], {
      lang: 'es',
      now: new Date('2026-06-01T00:00:00Z'),
    });
    assert.equal(changed, 1);
    const cache = readItemTextCache(cacheFile);
    const resolved = resolveItemDescription({ kind: 'skill', name: 'Nueva Habilidad' }, cache);
    assert.equal(resolved.available, true);
    assert.equal(resolved.nameEs, 'Nueva Habilidad');
    assert.match(resolved.descriptionEs, /Texto verificado/);
    assert.match(resolved.effectEs, /\+3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('descripciones de mejoras: «+12 en Vida», armas y habilidades', () => {
  const vida = describeChoiceForDisplay({ label: '+12 in HP', type: 'stats' });
  assert.equal(vida.kind, 'stat');
  assert.equal(vida.nameEs, 'Vida');
  assert.ok(vida.available);
  assert.match(vida.descriptionEs, /puntos de vida/);
  assert.match(vida.effectEs, /12/);
  assert.match(vida.labelEs, /\+12 Vida/);

  const arma = describeChoiceForDisplay({ label: 'New weapon : Scimitar', type: 'weapon' });
  assert.equal(arma.kind, 'weapon');
  assert.equal(arma.nameEs, 'Cimitarra');
  assert.ok(arma.available);

  const hab = describeChoiceForDisplay({ label: 'New skill : Lightning Bolt', type: 'skill', skill: 'lightningBolt' });
  assert.equal(hab.nameEs, 'Rayo');

  const desconocida = describeChoiceForDisplay({ label: 'New weapon : Láser', type: 'weapon' });
  assert.equal(desconocida.available, false);
  assert.match(desconocida.unavailableReason, /Sin descripción verificada/);
});
