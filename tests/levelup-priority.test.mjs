// Estrategia de prioridad fija: mascotas > habilidades > armas > estadísticas.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choosePriorityLevelUp, isPriorityChoiceValid, PRIORITY_ENGINE_VERSION } from '../dist/levelup-priority.js';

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

const BUILD = { level: 10, hp: 80, strength: 5, agility: 5, speed: 5, weapons: ['knife'], skills: ['treat'], pets: [] };

test('prioridad: mascota gana a habilidad, arma y estadística', () => {
  const choices = [
    choice({ index: 0, type: 'stats', stat1: 'strength', stat1Value: 3, label: '+3 in Strength' }),
    choice({ index: 1, type: 'weapon', weapon: 'sai', label: 'New weapon : Sai' }),
    choice({ index: 2, type: 'skill', skill: 'armor', label: 'New skill : Armor' }),
    choice({ index: 3, type: 'pet', pet: 'bear', label: 'New pet : Bear', hpMalusPct: 10 }),
  ];
  const decision = choosePriorityLevelUp(choices, BUILD);
  assert.equal(decision.status, 'ok');
  assert.equal(decision.category, 'pet');
  assert.equal(decision.choice.index, 3);
  assert.equal(decision.engineVersion, PRIORITY_ENGINE_VERSION);
  assert.match(decision.reason, /^priority:pet;tiebreak=/);
  assert.ok(decision.alternatives.length === 4);
});

test('prioridad: habilidad gana a arma y estadística; arma gana a estadística', () => {
  const noPet = [
    choice({ index: 0, type: 'stats', stat1: 'agility', stat1Value: 2, label: '+2 in Agility' }),
    choice({ index: 1, type: 'weapon', weapon: 'sai', label: 'New weapon : Sai' }),
    choice({ index: 2, type: 'skill', skill: 'armor', label: 'New skill : Armor' }),
  ];
  const skill = choosePriorityLevelUp(noPet, BUILD);
  assert.equal(skill.category, 'skill');
  assert.equal(skill.choice.index, 2);

  const noSkill = [
    choice({ index: 0, type: 'stats', stat1: 'agility', stat1Value: 2, label: '+2 in Agility' }),
    choice({ index: 1, type: 'weapon', weapon: 'sai', label: 'New weapon : Sai' }),
  ];
  const weapon = choosePriorityLevelUp(noSkill, BUILD);
  assert.equal(weapon.category, 'weapon');
  assert.equal(weapon.choice.index, 1);
});

test('prioridad: solo estadísticas elige la de más puntos y desempata por preferencia', () => {
  const choices = [
    choice({ index: 0, type: 'stats', stat1: 'speed', stat1Value: 3, label: '+3 in Speed' }),
    choice({ index: 1, type: 'stats', stat1: 'strength', stat1Value: 2, stat2: 'agility', stat2Value: 1, label: '+2 / +1' }),
    choice({ index: 2, type: 'stats', stat1: 'agility', stat1Value: 3, label: '+3 in Agility' }),
  ];
  const decision = choosePriorityLevelUp(choices, BUILD);
  assert.equal(decision.category, 'stats');
  // +3 en speed, +2 fuerza +1 agilidad y +3 en agilidad empatan en total; la preferencia fuerza decide.
  assert.equal(decision.choice.index, 1);
  // Determinista: la misma entrada produce la misma decisión.
  const again = choosePriorityLevelUp(choices, BUILD);
  assert.deepEqual(again.choice, decision.choice);
});

test('desempate mascota: sinergia con lo poseído y menor penalización de HP', () => {
  const build = { ...BUILD, pets: ['dog'] };
  const choices = [
    choice({ index: 0, type: 'pet', pet: 'bear', label: 'New pet : Bear', hpMalusPct: 20 }),
    choice({ index: 1, type: 'pet', pet: 'dog', label: 'Upgrade pet : Dog', hpMalusPct: 10, upgrade: true }),
    choice({ index: 2, type: 'pet', pet: 'cat', label: 'New pet : Cat', hpMalusPct: 5 }),
  ];
  const decision = choosePriorityLevelUp(choices, build);
  assert.equal(decision.choice.index, 1, 'la mascota ya poseída (sinergia) gana');
  assert.match(decision.reason, /owned_synergy/);

  const noOwned = [
    choice({ index: 0, type: 'pet', pet: 'bear', label: 'New pet : Bear', hpMalusPct: 20 }),
    choice({ index: 1, type: 'pet', pet: 'cat', label: 'New pet : Cat', hpMalusPct: 5 }),
  ];
  const lower = choosePriorityLevelUp(noOwned, build);
  assert.equal(lower.choice.index, 1, 'menor penalización de HP gana');
});

test('no repetir: habilidad en nivel máximo (3 copias) se descarta y pasa a otra categoría', () => {
  const build = { ...BUILD, skills: ['treat', 'treat', 'treat'] };
  const choices = [
    choice({ index: 0, type: 'skill', skill: 'treat', label: 'Upgrade skill : Treat', upgrade: true }),
    choice({ index: 1, type: 'weapon', weapon: 'knife', label: 'New weapon : Knife' }),
  ];
  const decision = choosePriorityLevelUp(choices, build);
  assert.equal(decision.category, 'weapon');
  assert.equal(decision.choice.index, 1);
});

test('datos desconocidos: sin opciones válidas se pausa y no adivina', () => {
  const unknown = [choice({ index: 0, type: 'unknown', label: 'Algo raro' })];
  const paused = choosePriorityLevelUp(unknown, BUILD);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.choice, null);
  assert.equal(paused.reason, 'no_valid_option_or_unknown_data');

  const missingPet = [choice({ index: 0, type: 'pet', pet: null, label: 'New pet : ???' })];
  assert.equal(isPriorityChoiceValid(missingPet[0]), false);
  assert.equal(choosePriorityLevelUp(missingPet, BUILD).status, 'paused');

  const missingStats = [choice({ index: 0, type: 'stats', stat1: 'strength', stat1Value: null, label: '+? in Strength' })];
  assert.equal(choosePriorityLevelUp(missingStats, BUILD).status, 'paused');

  assert.equal(choosePriorityLevelUp([], BUILD).reason, 'no_valid_choice');
});

test('opción desconocida junto a una válida: se elige la válida de menor prioridad disponible', () => {
  const choices = [
    choice({ index: 0, type: 'unknown', label: '???' }),
    choice({ index: 1, type: 'stats', stat1: 'strength', stat1Value: 2, label: '+2 in Strength' }),
  ];
  const decision = choosePriorityLevelUp(choices, BUILD);
  assert.equal(decision.status, 'ok');
  assert.equal(decision.choice.index, 1);
  assert.equal(decision.alternatives.find((alt) => alt.index === 0).known, false);
});

test('todas las opciones en nivel máximo: se pausa con motivo all_options_max_tier', () => {
  const build = { ...BUILD, weapons: ['knife', 'knife', 'knife'] };
  const choices = [choice({ index: 0, type: 'weapon', weapon: 'knife', label: 'Upgrade weapon : Knife', upgrade: true })];
  const decision = choosePriorityLevelUp(choices, build);
  assert.equal(decision.status, 'paused');
  assert.equal(decision.reason, 'all_options_max_tier');
});
