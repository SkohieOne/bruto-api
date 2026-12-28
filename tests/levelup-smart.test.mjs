// Tests unitarios del motor de decisión "smart" (subida de nivel).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ENGINE_VERSION, SIMULATION_SUPPORTED, decisionAudit, scoreLevelUpChoices, smartEngineInfo } from '../dist/levelup-smart.js';
import { BUILD_PROFILES, buildProfileNameSchema, resolveSmartWeights, smartWeightsSchema } from '../dist/data/build-profiles.js';
import { GAME_DATA_VERSION, MAX_LIMITED_WEAPONS, findPet, findSkill, findWeapon, LIMITED_WEAPONS } from '../dist/data/game-data.js';
import { AccountsError, effectiveLevelUpStrategy, freshAccounts, setBruteSettings, bruteSettingsFor } from '../dist/accounts.js';

const BUILD = {
  level: 2,
  hp: 80,
  strength: 2,
  agility: 5,
  speed: 2,
  weapons: ['sai'],
  skills: ['treat'],
  pets: [],
};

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

const agility2 = choice({ index: 0, choiceId: 'c-agi', type: 'stats', label: '+2 in Agility', stat1: 'agility', stat1Value: 2 });
const strength2 = choice({ index: 1, choiceId: 'c-str', type: 'stats', label: '+2 in Strength', stat1: 'strength', stat1Value: 2 });
const knife = choice({ index: 2, choiceId: 'c-knife', type: 'weapon', label: 'New weapon : Knife', weapon: 'knife' });
const dog = choice({ index: 3, choiceId: 'c-dog', type: 'pet', label: 'New pet : Dog (-10% HP)', pet: 'dog1', hpMalusPct: 10 });
const treat = choice({ index: 4, choiceId: 'c-treat', type: 'skill', label: 'New skill : Treat', skill: 'treat' });
const weaponsMaster = choice({ index: 5, choiceId: 'c-wm', type: 'skill', label: 'New skill : Weapons Master', skill: 'weaponsMaster' });
const vitality = choice({ index: 6, choiceId: 'c-vit', type: 'skill', label: 'New skill : Vitality', skill: 'vitality' });

function decide(choices, overrides = {}) {
  return scoreLevelUpChoices({
    brute: 'tester',
    currentLevel: 2,
    nextLevel: 3,
    build: BUILD,
    choices,
    profile: 'balanced',
    minConfidence: 5,
    ...overrides,
  });
}

test('tablas de datos: versión, fuentes y catálogos básicos', () => {
  assert.match(GAME_DATA_VERSION, /^labrute-/);
  assert.ok(findWeapon('knife')?.damage[0] === 7);
  assert.equal(findWeapon('Frying Pan')?.name, 'fryingPan');
  assert.equal(findWeapon('no-existe'), null);
  assert.equal(findSkill('herculeanStrength')?.effectKnown, true);
  assert.equal(findSkill('treat')?.effectKnown, false);
  assert.equal(findPet('dog1')?.hpMalus[0], 0.1);
  assert.equal(findPet('tortuga'), null);
  assert.equal(MAX_LIMITED_WEAPONS, 13);
  assert.equal(LIMITED_WEAPONS.length, 16);
  const info = smartEngineInfo();
  assert.equal(info.engineVersion, ENGINE_VERSION);
  assert.equal(info.simulationSupported, false);
  assert.ok(info.simulationDisabledReason.length > 20);
  assert.deepEqual(
    info.profiles.map((p) => p.name),
    ['balanced', 'glass_cannon', 'tank', 'speed', 'custom'],
  );
});

test('normaliza opciones y marca datos desconocidos', () => {
  const unknownWeapon = choice({ index: 0, choiceId: 'x', type: 'weapon', label: 'New weapon : Láser', weapon: 'laser' });
  const decision = decide([unknownWeapon]);
  assert.equal(decision.scores[0].type, 'unknown');
  assert.equal(decision.scores[0].known, false);
  assert.equal(decision.lowConfidence, true);
  assert.equal(decision.reason, 'unknown_data');

  const treatOnly = decide([treat]);
  assert.equal(treatOnly.scores[0].type, 'skill');
  assert.equal(treatOnly.scores[0].known, false);
  assert.equal(treatOnly.reason, 'unknown_data');

  const known = decide([knife, agility2]);
  assert.equal(
    known.scores.every((score) => score.known),
    true,
  );
  assert.equal(known.dataComplete, true);
  assert.equal(known.engineVersion, ENGINE_VERSION);
});

test('misma entrada → misma decisión y desglose completo', () => {
  const a = decide([agility2, knife, dog]);
  const b = decide([agility2, knife, dog]);
  assert.deepEqual(a, b);
  assert.ok(a.recommended);
  for (const key of ['effect', 'synergy', 'diminishing', 'phase', 'risk']) {
    assert.equal(typeof a.scores[0].breakdown[key], 'number');
  }
  // El desglose suma el total con los pesos del perfil.
  const w = a.weights;
  for (const score of a.scores) {
    const expected =
      score.breakdown.effect * w.effect +
      score.breakdown.synergy * w.synergy +
      score.breakdown.diminishing * w.diminishing +
      score.breakdown.phase * w.phase +
      score.breakdown.risk * w.risk;
    assert.ok(Math.abs(expected - score.total) < 0.02, `total ${score.total} vs ${expected}`);
  }
  // Empate: gana el índice menor (determinista).
  const tie = decide([agility2, { ...agility2, index: 1, choiceId: 'c-agi-2' }]);
  assert.equal(tie.recommended.index, 0);
  assert.equal(tie.confidence, 0);
  assert.equal(tie.reason, 'low_confidence');
});

test('sinergia: Weapons Master vale más con un arma afilada en el build', () => {
  const withSword = decide([weaponsMaster, agility2], { build: { ...BUILD, weapons: ['sword'] } });
  const withoutWeapons = decide([weaponsMaster, agility2], { build: { ...BUILD, weapons: [] } });
  const synergyWith = withSword.scores.find((s) => s.index === weaponsMaster.index).breakdown.synergy;
  const synergyWithout = withoutWeapons.scores.find((s) => s.index === weaponsMaster.index).breakdown.synergy;
  assert.ok(synergyWith > synergyWithout + 15, `${synergyWith} vs ${synergyWithout}`);

  // Martial Arts rinde más sin armas.
  const martial = choice({ index: 0, type: 'skill', label: 'New skill : Martial Arts', skill: 'martialArts' });
  const noWeapon = decide([martial, agility2], { build: { ...BUILD, weapons: [] } });
  const armed = decide([martial, agility2], { build: { ...BUILD, weapons: ['sword'] } });
  assert.ok(noWeapon.scores[0].total > armed.scores[0].total);
});

test('rendimientos decrecientes: subir la estadística ya dominante penaliza', () => {
  const highAgi = decide([agility2, strength2], { build: { ...BUILD, strength: 2, agility: 8, speed: 2 } });
  const lowAgi = decide([agility2, strength2], { build: { ...BUILD, strength: 2, agility: 2, speed: 2 } });
  const dimHigh = highAgi.scores.find((s) => s.index === agility2.index).breakdown.diminishing;
  const dimLow = lowAgi.scores.find((s) => s.index === agility2.index).breakdown.diminishing;
  assert.ok(dimHigh < dimLow, `decreciente con agilidad alta (${dimHigh}) debe ser menor que con baja (${dimLow})`);
  assert.equal(dimHigh, -8);
  assert.equal(dimLow, 0);
  // Una segunda copia de habilidad también se penaliza.
  const upgrade = choice({ index: 0, type: 'skill', label: 'Upgrade your skill : Treat', skill: 'treat', upgrade: true });
  const vitAgain = choice({ index: 0, type: 'skill', label: 'Upgrade your skill : Vitality', skill: 'vitality', upgrade: true });
  const withVit = decide([vitAgain], { build: { ...BUILD, skills: ['vitality'] } });
  assert.equal(withVit.scores[0].copiesOwned, 1);
  assert.equal(withVit.scores[0].targetTier, 2);
  assert.ok(withVit.scores[0].breakdown.diminishing < 0);
  assert.ok(decide([upgrade], { build: { ...BUILD, skills: ['treat', 'treat'] } }).scores[0].breakdown.diminishing <= -10);
});

test('fase del bruto: pronto prima stats, tarde priman habilidades/mascotas', () => {
  const early = decide([agility2, vitality], { currentLevel: 2, build: { ...BUILD, level: 2 } });
  const late = decide([agility2, vitality], { currentLevel: 20, build: { ...BUILD, level: 20 } });
  const phase = (d, index) => d.scores.find((s) => s.index === index).breakdown.phase;
  assert.ok(phase(early, agility2.index) > phase(early, vitality.index));
  assert.ok(phase(late, vitality.index) > phase(late, agility2.index));
  assert.equal(phase(early, agility2.index), 6);
  assert.equal(phase(late, vitality.index), 7);
});

test('riesgo: la penalización de HP de la mascota entra en el componente de riesgo', () => {
  const withDog = decide([dog]);
  assert.equal(withDog.scores[0].breakdown.risk, -8);
  const bear = choice({ index: 0, type: 'pet', label: 'New pet : Bear (-40% HP)', pet: 'bear', hpMalusPct: 40 });
  assert.equal(decide([bear]).scores[0].breakdown.risk, -32);
  // Las estadísticas no tienen riesgo por defecto, pero sí reducen el total si el build falta.
  const statsRisk = decide([agility2], { build: null });
  assert.ok(statsRisk.scores[0].breakdown.risk <= -40);
  assert.equal(statsRisk.lowConfidence, true);
  assert.equal(statsRisk.reason, 'missing_build_data');
  // Tope de armas limitadas: con 13 armas limitadas distintas, una nueva limitada acumula riesgo.
  const manyLimited = LIMITED_WEAPONS.slice(0, 13);
  assert.equal(manyLimited.includes('whip'), false);
  const whip = choice({ index: 0, type: 'weapon', label: 'New weapon : Whip', weapon: 'whip' });
  const capped = decide([whip], { build: { ...BUILD, weapons: manyLimited } });
  assert.equal(capped.scores[0].breakdown.risk, -25);
  assert.ok(capped.scores[0].notes.includes('tope_de_armas_limitadas'));
});

test('perfiles de build y pesos personalizados validados con Zod', () => {
  assert.equal(buildProfileNameSchema.safeParse('tank').success, true);
  assert.equal(buildProfileNameSchema.safeParse('inventado').success, false);
  assert.equal(smartWeightsSchema.safeParse(BUILD_PROFILES.balanced.weights).success, true);
  const bad = smartWeightsSchema.safeParse({ ...BUILD_PROFILES.balanced.weights, effect: 99 });
  assert.equal(bad.success, false);

  // Tank valora más la vida; glass_cannon valora más la fuerza.
  const tank = decide([vitality, strength2], { profile: 'tank' });
  const cannon = decide([vitality, strength2], { profile: 'glass_cannon' });
  const total = (d, index) => d.scores.find((s) => s.index === index).total;
  assert.ok(total(tank, vitality.index) > total(cannon, vitality.index));
  assert.ok(total(cannon, strength2.index) > total(tank, strength2.index));

  // Pesos personalizados: poner a cero el efecto deja solo el resto de componentes.
  const custom = decide([agility2], { profile: 'custom', weights: { effect: 0 } });
  assert.equal(custom.scores[0].breakdown.effect > 0, true);
  assert.equal(custom.weights.effect, 0);
  assert.equal(resolveSmartWeights('custom', { synergy: 2 }).synergy, 2);
  assert.equal(resolveSmartWeights('custom', { synergy: 2 }).statWeights.strength, 1.1);
  assert.equal(resolveSmartWeights('custom', null).effect, BUILD_PROFILES.custom.weights.effect);
});

test('umbral de confianza: con minConfidence alto se marca baja confianza', () => {
  const base = decide([agility2, knife]);
  assert.ok(base.confidence > 0);
  const strict = decide([agility2, knife], { minConfidence: base.confidence + 1 });
  assert.equal(strict.lowConfidence, true);
  assert.equal(strict.reason, 'low_confidence');
  const lenient = decide([agility2, knife], { minConfidence: 0 });
  assert.equal(lenient.lowConfidence, false);
  assert.equal(lenient.reason, null);
  // Sin opciones.
  const empty = decide([]);
  assert.equal(empty.recommended, null);
  assert.equal(empty.reason, 'no_valid_choice');
  assert.equal(SIMULATION_SUPPORTED, false);
});

test('decisionAudit serializa alternativas, perfil, confianza y versión', () => {
  const decision = decide([agility2, knife, dog], { profile: 'speed', minConfidence: 0 });
  const audit = decisionAudit(decision);
  assert.equal(audit.engineVersion, ENGINE_VERSION);
  assert.equal(audit.profile, 'speed');
  assert.equal(audit.confidence, decision.confidence);
  assert.equal(audit.alternatives.length, 3);
  assert.deepEqual(Object.keys(audit.alternatives[0].breakdown).sort(), ['diminishing', 'effect', 'phase', 'risk', 'synergy']);
  assert.equal(audit.alternatives[0].index, decision.recommended.index);
});

test('cuentas: estrategia smart, perfil y pesos por bruto con validación', () => {
  const data = freshAccounts();
  data.accounts.default = {
    id: 'default',
    label: 'Cuenta principal',
    profileDir: './data/browser-profile',
    isDefault: true,
    createdAt: new Date().toISOString(),
    lastSyncAt: null,
    session: { state: 'unknown', checkedAt: null, message: null },
    levelUpStrategy: 'inherit',
    excluded: false,
    schedule: { enabled: false, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300 },
    limits: { maxActionsPerRun: null, maxFightsPerBrutePerDay: null, tournamentsEnabled: null },
  };
  const defaults = bruteSettingsFor(data, 'tester');
  assert.equal(defaults.buildProfile, 'balanced');
  assert.equal(defaults.buildWeights, null);
  setBruteSettings(data, 'tester', { levelUpStrategy: 'smart', buildProfile: 'tank' });
  assert.equal(effectiveLevelUpStrategy(data, 'tester', 'manual'), 'smart');
  assert.equal(bruteSettingsFor(data, 'tester').buildProfile, 'tank');
  const weights = { ...BUILD_PROFILES.tank.weights, effect: 1.5 };
  setBruteSettings(data, 'tester', { buildWeights: weights });
  assert.deepEqual(bruteSettingsFor(data, 'tester').buildWeights, weights);
  setBruteSettings(data, 'tester', { buildWeights: null });
  assert.equal(bruteSettingsFor(data, 'tester').buildWeights, null);
  assert.throws(
    () => setBruteSettings(data, 'tester', { buildProfile: 'nope' }),
    (err) => err instanceof AccountsError && err.code === 'invalid_profile',
  );
  assert.throws(
    () => setBruteSettings(data, 'tester', { buildWeights: { ...weights, effect: 9 } }),
    (err) => err instanceof AccountsError && err.code === 'invalid_weights',
  );
});
