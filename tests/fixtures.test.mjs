// Tests de fixtures reales anonimizadas: parseo de PATCH/POST /api/fight,
// celda con level-up pendiente, celda sin texto de combates y pantalla level-up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFightConfirmation } from '../dist/pages/arena.js';
import { firstMatchInt, isResting, isTournamentRegistered, parseFightsLeft, parseLevel } from '../dist/parsing.js';
import { SELECTORS } from '../dist/selectors.js';
import { loadFixture, loadFixtureJson } from './helpers/mock-site.mjs';

const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };

test('fixture PATCH /api/fight (derrota): rellena resultado, marcador y XP', () => {
  const json = loadFixtureJson('fight-patch-loss.json');
  const confirmation = parseFightConfirmation({ status: 200, ok: true, json, text: JSON.stringify(json) }, noopLogger);
  assert.equal(confirmation.known, true);
  assert.equal(confirmation.fightId, json.id);
  assert.equal(confirmation.xpWon, 1);
  assert.equal(confirmation.fightsLeft, 0);
  assert.equal(confirmation.victories, 0);
  assert.equal(confirmation.losses, 5);
  const outcome = confirmation.known ? (confirmation.victories > 0 ? 'win' : 'loss') : 'unknown';
  assert.equal(outcome, 'loss');
});

test('fixture PATCH /api/fight (victoria): victories > 0 => win', () => {
  const json = loadFixtureJson('fight-patch-win.json');
  const confirmation = parseFightConfirmation({ status: 200, ok: true, json, text: JSON.stringify(json) }, noopLogger);
  assert.equal(confirmation.known, true);
  assert.equal(confirmation.xpWon, 4);
  assert.equal(confirmation.fightsLeft, 2);
  assert.equal(confirmation.victories, 3);
  assert.equal(confirmation.losses, 2);
  assert.equal(confirmation.victories > 0 ? 'win' : 'loss', 'win');
});

test('respuesta 2xx con forma incompleta: known=false y sin marcador inventado', () => {
  const logs = [];
  const logger = { info() {}, warn: (m, d) => logs.push({ m, d }), error() {}, debug() {} };
  const json = { id: 'fight-x', xpWon: 4, victories: 1 };
  const confirmation = parseFightConfirmation({ status: 200, ok: true, json, text: JSON.stringify(json) }, logger);
  assert.equal(confirmation.known, false);
  assert.equal(confirmation.fightId, 'fight-x');
  assert.equal(confirmation.xpWon, null);
  assert.equal(confirmation.fightsLeft, null);
  assert.equal(confirmation.victories, null);
  assert.equal(confirmation.losses, null);
  assert.ok(logs.some((entry) => entry.m === 'fight_response_unexpected_shape'));
});

test('fixture celda con level-up pendiente: botón Level up!, sin texto de combates', () => {
  const text = loadFixture('cell-level-up-pending.txt');
  assert.equal(parseFightsLeft(text), null);
  assert.equal(parseLevel(text), 1);
  assert.equal(isResting(text), false);
  assert.match(text, /Level up!/);
  assert.match(text, /You can register your Brute for the next tournament/);
});

test('fixture celda fights_left_unknown: sin texto de combates ni resting', () => {
  const text = loadFixture('cell-fights-left-unknown.txt');
  assert.equal(parseFightsLeft(text), null);
  assert.equal(parseLevel(text), 2);
  assert.equal(isResting(text), false);
  assert.equal(isTournamentRegistered(text), true);
});

test('fixture pantalla level-up: detecta nivel nuevo y opciones con Validate', () => {
  const text = loadFixture('level-up-page.txt');
  assert.equal(firstMatchInt(text, SELECTORS.levelUp.reachedLevelBody), 2);
  assert.match(text, /\+2 in\nAgility\nValidate/);
  assert.match(text, /New weapon :\nKnife\nValidate/);
});

test('fixture level-up-choices: dos opciones válidas con id y tipo', () => {
  const { choices } = loadFixtureJson('level-up-choices.json');
  assert.equal(choices.length, 2);
  assert.deepEqual(
    choices.map((choice) => choice.type),
    ['stats', 'weapon'],
  );
  assert.equal(choices[0].stat1, 'agility');
  assert.equal(choices[0].stat1Value, 2);
  assert.equal(choices[1].weapon, 'knife');
  for (const choice of choices) assert.match(choice.id, /^[0-9a-f-]{36}$/);
});
