// Tests de estrategias puras de level-up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chooseLevelUpChoice,
  detectUpgrade,
  estimateLevelUpCost,
  heuristicLevelUpScore,
  inferChoiceType,
  parseHpMalusPct,
  pickChoiceFromWebhookResponse,
} from '../dist/levelup.js';

function choice(overrides) {
  return {
    index: 0,
    choiceId: null,
    type: 'stats',
    label: '',
    weapon: null,
    skill: null,
    pet: null,
    stat1: null,
    stat1Value: null,
    stat2: null,
    stat2Value: null,
    upgrade: false,
    hpMalusPct: 0,
    ...overrides,
  };
}

const statsAgi = choice({ index: 0, choiceId: 'c-agi', type: 'stats', label: '+2 in Agility', stat1: 'agility', stat1Value: 2 });
const weaponKnife = choice({ index: 1, choiceId: 'c-knife', type: 'weapon', label: 'New weapon : Knife', weapon: 'knife' });

test('inferChoiceType y parseHpMalusPct interpretan etiquetas EN/ES', () => {
  assert.equal(inferChoiceType('+2 in Agility'), 'stats');
  assert.equal(inferChoiceType('New weapon : Knife'), 'weapon');
  assert.equal(inferChoiceType('New skill : Martial Arts'), 'skill');
  assert.equal(inferChoiceType('New pet : Dog (-10% HP)'), 'pet');
  assert.equal(inferChoiceType('Algo raro'), 'unknown');
  assert.equal(parseHpMalusPct('New pet : Dog (-10% HP)'), 10);
  assert.equal(parseHpMalusPct('New pet : Wolf (- 15 % PV)'), 15);
  assert.equal(parseHpMalusPct('New weapon : Knife'), 0);
  assert.equal(detectUpgrade('Upgrade your weapon : Knife'), true);
  assert.equal(detectUpgrade('New weapon : Knife'), false);
});

test('first elige la primera opción y una lista vacía devuelve null', () => {
  assert.equal(chooseLevelUpChoice([statsAgi, weaponKnife], 'first')?.choiceId, 'c-agi');
  assert.equal(chooseLevelUpChoice([], 'first'), null);
});

test('cheapest prefiere stats, luego skill/arma, luego mascota y penaliza % HP', () => {
  assert.equal(estimateLevelUpCost(statsAgi), 0);
  assert.equal(estimateLevelUpCost(weaponKnife), 1);
  assert.equal(estimateLevelUpCost(choice({ type: 'pet', hpMalusPct: 20 })), 2.2);
  assert.equal(estimateLevelUpCost(choice({ type: 'unknown' })), 9);
  assert.equal(chooseLevelUpChoice([weaponKnife, statsAgi], 'cheapest')?.choiceId, 'c-agi');

  const split = choice({ index: 0, choiceId: 'split', type: 'stats', stat1: 'strength', stat1Value: 2, stat2: 'agility', stat2Value: 1 });
  const single = choice({ index: 1, choiceId: 'single', type: 'stats', stat1: 'agility', stat1Value: 3 });
  // Empate a coste 0: gana la de más puntos totales.
  assert.equal(chooseLevelUpChoice([split, single], 'cheapest')?.choiceId, 'single');

  const pet10 = choice({ index: 0, choiceId: 'pet10', type: 'pet', hpMalusPct: 10 });
  const pet0 = choice({ index: 1, choiceId: 'pet0', type: 'pet', hpMalusPct: 0 });
  assert.equal(chooseLevelUpChoice([pet10, pet0], 'cheapest')?.choiceId, 'pet0');
});

test('heuristic: mejora propia > stats > nueva habilidad/arma/mascota', () => {
  const skillUpgrade = choice({ index: 0, choiceId: 'sk-up', type: 'skill', upgrade: true });
  const weaponUpgrade = choice({ index: 1, choiceId: 'wp-up', type: 'weapon', upgrade: true });
  const petUpgrade = choice({ index: 2, choiceId: 'pet-up', type: 'pet', upgrade: true });
  assert.ok(heuristicLevelUpScore(skillUpgrade) > heuristicLevelUpScore(weaponUpgrade));
  assert.ok(heuristicLevelUpScore(weaponUpgrade) > heuristicLevelUpScore(petUpgrade));
  assert.ok(heuristicLevelUpScore(petUpgrade) > heuristicLevelUpScore(statsAgi));
  assert.ok(heuristicLevelUpScore(statsAgi) > heuristicLevelUpScore(choice({ type: 'skill' })));
  assert.ok(heuristicLevelUpScore(choice({ type: 'skill' })) > heuristicLevelUpScore(choice({ type: 'weapon' })));
  assert.ok(heuristicLevelUpScore(choice({ type: 'weapon' })) > heuristicLevelUpScore(choice({ type: 'pet' })));

  // +3 en una stat gana a un reparto +2/+1, y fuerza pesa más que agilidad.
  const strSplit = choice({
    index: 0,
    choiceId: 'str-split',
    type: 'stats',
    stat1: 'strength',
    stat1Value: 2,
    stat2: 'agility',
    stat2Value: 1,
  });
  const strSingle = choice({ index: 1, choiceId: 'str-single', type: 'stats', stat1: 'strength', stat1Value: 3 });
  const agiSingle = choice({ index: 2, choiceId: 'agi-single', type: 'stats', stat1: 'agility', stat1Value: 3 });
  assert.ok(heuristicLevelUpScore(strSingle) > heuristicLevelUpScore(strSplit));
  assert.ok(heuristicLevelUpScore(strSplit) > heuristicLevelUpScore(agiSingle));

  assert.equal(chooseLevelUpChoice([weaponKnife, statsAgi], 'heuristic')?.choiceId, 'c-agi');
  assert.equal(chooseLevelUpChoice([statsAgi, weaponKnife], 'heuristic')?.choiceId, 'c-agi');
});

test('pickChoiceFromWebhookResponse acepta choiceId, index o choice', () => {
  const choices = [statsAgi, weaponKnife];
  assert.equal(pickChoiceFromWebhookResponse(choices, { choiceId: 'c-knife' })?.index, 1);
  assert.equal(pickChoiceFromWebhookResponse(choices, { index: 0 })?.choiceId, 'c-agi');
  assert.equal(pickChoiceFromWebhookResponse(choices, { choice: 'New weapon : Knife' })?.choiceId, 'c-knife');
  assert.equal(pickChoiceFromWebhookResponse(choices, { choiceId: 'nope' }), null);
  assert.equal(pickChoiceFromWebhookResponse(choices, { index: 9 }), null);
  assert.equal(pickChoiceFromWebhookResponse(choices, null), null);
  assert.equal(pickChoiceFromWebhookResponse(choices, 'c-agi'), null);
});
