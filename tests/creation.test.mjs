// Tests unitarios del módulo de creación de brutos y compra de slots:
// reglas verificadas, validación y generación de nombres, coste de slots,
// decisión de compra (reservas, topes, confirmación, recommend/DRY_RUN) y
// estado derivado de la cuenta.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  APPEARANCE_RULES,
  CREATION_RULES_VERSION,
  NAME_RULES,
  SLOT_RULES,
  creationRulesInfo,
  nextPaidCostAfterPurchase,
  paidSlotCost,
  slotCostForCount,
  validateBruteName,
} from '../dist/data/creation-rules.js';
import {
  classifyCreationRejection,
  decideCreationPlan,
  decideSlotPurchase,
  deriveCreationState,
  parseNameList,
  planNameAttempts,
} from '../dist/creation.js';

test('reglas verificadas: nombre, slot y apariencia con fuente y fecha', () => {
  assert.equal(CREATION_RULES_VERSION, 'labrute-create-2026-12-21');
  assert.equal(NAME_RULES.minLength, 3);
  assert.equal(NAME_RULES.maxLength, 16);
  assert.equal(NAME_RULES.caseInsensitiveUnique, true);
  assert.equal(NAME_RULES.bannedWordsKnown, false);
  assert.equal(SLOT_RULES.baseCost, 500);
  assert.equal(SLOT_RULES.defaultBruteLimit, 3);
  assert.equal(SLOT_RULES.maxSlots, null);
  assert.equal(SLOT_RULES.maxSlotsKnown, false);
  assert.equal(SLOT_RULES.purchaseIsImplicitInCreation, true);
  assert.equal(SLOT_RULES.separatePurchaseEndpoint, null);
  assert.equal(APPEARANCE_RULES.generatedBy, 'client');
  assert.equal(APPEARANCE_RULES.paletteTablesKnown, false);
  const info = creationRulesInfo();
  assert.ok(info.sources.length >= 4);
  assert.equal(info.name.pattern, '^[a-zA-Z0-9_-]*$');
  assert.equal(info.slot.baseCost, 500);
});

test('validateBruteName: longitud 3-16 y caracteres [A-Za-z0-9_-]', () => {
  assert.equal(validateBruteName('abc').valid, true);
  assert.equal(validateBruteName('Gladiator_01-x').valid, true);
  assert.equal(validateBruteName('a'.repeat(16)).valid, true);
  assert.equal(validateBruteName('a'.repeat(17)).valid, false);
  assert.equal(validateBruteName('ab').valid, false);
  assert.equal(validateBruteName('con espacio').valid, false);
  assert.equal(validateBruteName('ñandu').valid, false);
  assert.equal(validateBruteName('brute!').valid, false);
  assert.equal(validateBruteName('').valid, false);
  assert.equal(validateBruteName(null).valid, false);
  assert.equal(validateBruteName(123).valid, false);
  const result = validateBruteName('a');
  assert.equal(result.valid, false);
  assert.ok(result.issues.length >= 1);
});

test('coste verificado de slots: 4º=500, 5º=667, 6º=833 (fórmula oficial y wiki)', () => {
  assert.equal(paidSlotCost(0), 500);
  assert.equal(paidSlotCost(3), 500);
  assert.equal(paidSlotCost(4), 667);
  assert.equal(paidSlotCost(5), 833);
  assert.equal(paidSlotCost(6), 1000);
  assert.equal(nextPaidCostAfterPurchase(4), 667);
  // Con límite conocido: gratis por debajo del límite; con límite desconocido no se supone.
  assert.equal(slotCostForCount(2, 3), 0);
  assert.equal(slotCostForCount(3, 3), 500);
  assert.equal(slotCostForCount(4, 4), 500 + Math.round(500 / 3));
  assert.equal(slotCostForCount(3, null), null);
});

test('planNameAttempts: lista propia, plantilla y sufijos deterministas', () => {
  const plan = planNameAttempts({
    names: ['MiBruto', 'x', 'Ocupado'],
    template: 'Gladiador-{n}',
    suffixes: ['x', 'q'],
    maxAttempts: 5,
    taken: ['ocupado', 'Gladiador-1'],
  });
  assert.deepEqual(plan.attempts, ['MiBruto', 'Gladiador-2', 'Gladiador-3', 'Gladiador-4', 'Gladiador-5']);
  assert.deepEqual(plan.rejectedListEntries, ['x']);
  // Misma entrada => mismos intentos.
  const again = planNameAttempts({
    names: ['MiBruto', 'x', 'Ocupado'],
    template: 'Gladiador-{n}',
    suffixes: ['x', 'q'],
    maxAttempts: 5,
    taken: ['ocupado', 'Gladiador-1'],
  });
  assert.deepEqual(again.attempts, plan.attempts);
});

test('planNameAttempts: sufijos y último recurso cuando la plantilla está ocupada', () => {
  // Sin {n}: la plantilla se prueba una vez; si está ocupada, variantes con sufijo/número.
  const plan = planNameAttempts({
    names: [],
    template: 'Bruto',
    suffixes: ['x', 'q'],
    maxAttempts: 4,
    taken: ['Bruto'],
  });
  assert.deepEqual(plan.attempts, ['Brutox', 'Brutoq', 'Bruto2', 'Bruto3']);
  for (const name of plan.attempts) {
    assert.equal(validateBruteName(name).valid, true, `${name} debe ser válido`);
    assert.ok(name.length <= 16);
  }
  // Plantilla larga: recorta para no superar 16 con el sufijo.
  const long = planNameAttempts({ names: [], template: 'ABCDEFGHIJKLMNOP', suffixes: ['x'], maxAttempts: 2, taken: [] });
  assert.deepEqual(long.attempts, ['ABCDEFGHIJKLMNOP', 'ABCDEFGHIJKLMNOx']);
  // Límite de intentos respetado.
  const capped = planNameAttempts({ names: [], template: 'Brute-{n}', suffixes: [], maxAttempts: 3, taken: [] });
  assert.equal(capped.attempts.length, 3);
  // Lista vacía / plantilla inválida sin sufijos => sin candidatos.
  assert.deepEqual(planNameAttempts({ names: [], template: 'a', suffixes: [], maxAttempts: 3, taken: [] }).attempts, []);
});

test('parseNameList separa por comas y limpia espacios', () => {
  assert.deepEqual(parseNameList('uno, dos ,, tres'), ['uno', 'dos', 'tres']);
  assert.deepEqual(parseNameList(''), []);
  assert.deepEqual(parseNameList(undefined), []);
});

test('classifyCreationRejection reconoce nombre ocupado, oro y límite', () => {
  assert.equal(classifyCreationRejection(409, 'This name is already taken'), 'name_taken');
  assert.equal(classifyCreationRejection(409, 'Ce nom est déjà utilisé'), 'rejected');
  assert.equal(classifyCreationRejection(409, 'You need 500 gold to create a new brute'), 'insufficient_funds');
  assert.equal(classifyCreationRejection(409, 'Brute limit reached'), 'no_slots');
  assert.equal(classifyCreationRejection(501, 'Invalid name'), 'invalid_name');
  assert.equal(classifyCreationRejection(400, 'Invalid parameters'), 'invalid_name');
  assert.equal(classifyCreationRejection(409, 'El nombre ya existe'), 'name_taken');
  assert.equal(classifyCreationRejection(409, 'Oro insuficiente'), 'insufficient_funds');
});

const BASE_PURCHASE = {
  strategy: 'auto',
  gold: 1200,
  nextSlotCost: 500,
  reserve: 200,
  bruteCount: 3,
  maxBrutes: 0,
  spentThisRun: 0,
  maxSpendPerRun: 1000,
  confirmed: true,
  dryRun: false,
};

test('decideSlotPurchase: compra cuando el saldo cubre coste + reserva y está confirmado', () => {
  const decision = decideSlotPurchase(BASE_PURCHASE);
  assert.equal(decision.action, 'buy');
  assert.equal(decision.reason, 'ok');
  assert.equal(decision.canBuy, true);
  assert.equal(decision.spendable, 1000);
  assert.equal(decision.shortfall, 0);
});

test('decideSlotPurchase: off no compra; slot gratis no requiere compra', () => {
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, strategy: 'off' }).action, 'none');
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, strategy: 'off' }).reason, 'purchase_disabled');
  // Con coste 0 el slot es gratis incluso con strategy off.
  const free = decideSlotPurchase({ ...BASE_PURCHASE, strategy: 'off', nextSlotCost: 0, gold: 0 });
  assert.equal(free.action, 'none');
  assert.equal(free.reason, 'free_slot_available');
  assert.equal(free.canBuy, false);
  // Con strategy off y coste desconocido no se pausa (no hay compra que hacer).
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, strategy: 'off', nextSlotCost: null }).reason, 'purchase_disabled');
});

test('decideSlotPurchase: datos dudosos pausan (coste u oro desconocidos)', () => {
  const noCost = decideSlotPurchase({ ...BASE_PURCHASE, nextSlotCost: null });
  assert.equal(noCost.action, 'pause');
  assert.equal(noCost.reason, 'cost_unknown');
  const noGold = decideSlotPurchase({ ...BASE_PURCHASE, gold: null });
  assert.equal(noGold.action, 'pause');
  assert.equal(noGold.reason, 'balance_unknown');
});

test('decideSlotPurchase: reserva mínima y fondos insuficientes', () => {
  // 650 de oro, coste 500: cubre el coste pero no coste + reserva (700).
  const decision = decideSlotPurchase({ ...BASE_PURCHASE, gold: 650, reserve: 200 });
  assert.equal(decision.action, 'pause');
  assert.equal(decision.reason, 'insufficient_funds');
  assert.equal(decision.canBuy, false);
  assert.equal(decision.shortfall, 50);
  // Justo en el límite (500 + 200) sí compra.
  const exact = decideSlotPurchase({ ...BASE_PURCHASE, gold: 700, reserve: 200 });
  assert.equal(exact.action, 'buy');
  assert.equal(exact.canBuy, true);
  assert.equal(exact.shortfall, 0);
  // Reserva 0: basta con el coste.
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, gold: 500, reserve: 0 }).action, 'buy');
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, gold: 499, reserve: 0 }).reason, 'insufficient_funds');
});

test('decideSlotPurchase: tope propio de brutos (no_slots) y gasto máximo por ejecución', () => {
  const maxBrutes = decideSlotPurchase({ ...BASE_PURCHASE, bruteCount: 5, maxBrutes: 5 });
  assert.equal(maxBrutes.action, 'pause');
  assert.equal(maxBrutes.reason, 'no_slots');
  assert.equal(maxBrutes.maxBrutesReached, true);
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, bruteCount: 4, maxBrutes: 5 }).action, 'buy');
  // Tope 0 = sin tope.
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, bruteCount: 50, maxBrutes: 0 }).action, 'buy');

  const tooMuch = decideSlotPurchase({ ...BASE_PURCHASE, spentThisRun: 500, nextSlotCost: 500, maxSpendPerRun: 800 });
  assert.equal(tooMuch.action, 'pause');
  assert.equal(tooMuch.reason, 'max_spend_per_run');
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, spentThisRun: 300, nextSlotCost: 500, maxSpendPerRun: 800 }).action, 'buy');
});

test('decideSlotPurchase: recommend y DRY_RUN calculan sin gastar; auto exige confirmación', () => {
  const rec = decideSlotPurchase({ ...BASE_PURCHASE, strategy: 'recommend' });
  assert.equal(rec.action, 'recommend');
  assert.equal(rec.reason, 'recommend_only');
  assert.equal(rec.canBuy, true);
  const dry = decideSlotPurchase({ ...BASE_PURCHASE, dryRun: true });
  assert.equal(dry.action, 'recommend');
  assert.equal(dry.reason, 'dry_run');
  // En recommend/DRY_RUN los datos dudosos o la falta de fondos se registran igual (sin comprar).
  assert.equal(decideSlotPurchase({ ...BASE_PURCHASE, strategy: 'recommend', gold: 0 }).reason, 'insufficient_funds');

  const unconfirmed = decideSlotPurchase({ ...BASE_PURCHASE, confirmed: false });
  assert.equal(unconfirmed.action, 'pause');
  assert.equal(unconfirmed.reason, 'confirmation_required');
  assert.equal(unconfirmed.confirmRequired, true);
  // recommend no exige confirmación.
  const recUnconfirmed = decideSlotPurchase({ ...BASE_PURCHASE, strategy: 'recommend', confirmed: false });
  assert.equal(recUnconfirmed.action, 'recommend');
});

test('decideCreationPlan: idempotencia respecto al objetivo y máximo por ejecución', () => {
  assert.equal(
    decideCreationPlan({ enabled: false, bruteCount: 0, targetBrutes: 3, maxPerRun: 1, createdThisRun: 0 }).reason,
    'created_disabled',
  );
  assert.equal(decideCreationPlan({ enabled: true, bruteCount: 0, targetBrutes: 0, maxPerRun: 1, createdThisRun: 0 }).reason, 'no_target');
  const reached = decideCreationPlan({ enabled: true, bruteCount: 3, targetBrutes: 3, maxPerRun: 1, createdThisRun: 0 });
  assert.equal(reached.shouldCreate, false);
  assert.equal(reached.reason, 'target_reached');
  assert.equal(reached.remaining, 0);
  const ok = decideCreationPlan({ enabled: true, bruteCount: 1, targetBrutes: 4, maxPerRun: 2, createdThisRun: 0 });
  assert.equal(ok.shouldCreate, true);
  assert.equal(ok.remaining, 3);
  const capped = decideCreationPlan({ enabled: true, bruteCount: 1, targetBrutes: 4, maxPerRun: 2, createdThisRun: 2 });
  assert.equal(capped.shouldCreate, false);
  assert.equal(capped.reason, 'max_per_run');
});

test('deriveCreationState: slots, canCreate y canBuySlot con datos conocidos o dudosos', () => {
  // Hay slot gratis: límite total desconocido, slotsAvailable null.
  const free = deriveCreationState({ bruteCount: 1, gold: 0, nextSlotCost: 0 });
  assert.equal(free.freeSlotAvailable, true);
  assert.equal(free.slotsAvailable, null);
  assert.equal(free.canCreate, true);
  assert.equal(free.canBuySlot, false);
  // Siguiente slot de pago y saldo suficiente con reserva.
  const paid = deriveCreationState({ bruteCount: 3, gold: 700, nextSlotCost: 500, reserve: 200 });
  assert.equal(paid.slotsAvailable, 0);
  assert.equal(paid.freeSlotAvailable, false);
  assert.equal(paid.canCreate, true);
  assert.equal(paid.canBuySlot, true);
  // Saldo insuficiente para coste + reserva.
  const short = deriveCreationState({ bruteCount: 3, gold: 650, nextSlotCost: 500, reserve: 200 });
  assert.equal(short.canCreate, false);
  assert.equal(short.canBuySlot, false);
  // Datos dudosos: todo null salvo lo leído.
  const unknown = deriveCreationState({ bruteCount: 2, gold: null, nextSlotCost: null });
  assert.equal(unknown.canCreate, null);
  assert.equal(unknown.canBuySlot, null);
  assert.equal(unknown.freeSlotAvailable, null);
});
