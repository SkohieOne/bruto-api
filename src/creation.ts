// Lógica pura de creación de brutos y compra de slots (sin navegador ni disco).
// Genera nombres deterministas (lista propia, plantilla y sufijos), decide si
// conviene comprar un slot con oro y calcula el estado derivado de la cuenta.

import { NAME_RULES, validateBruteName } from './data/creation-rules.js';

export type SlotPurchaseStrategy = 'off' | 'auto' | 'recommend';
export type SlotPurchaseStrategyOrInherit = 'inherit' | SlotPurchaseStrategy;
export type CreationAppearance = 'random' | 'fixed';

export interface NamePlanOptions {
  /** Lista propia de nombres, en orden de preferencia. */
  names: readonly string[];
  /** Plantilla con {n} (p. ej. "Brute-{n}"); sin {n} se usa una sola vez. */
  template: string;
  /** Sufijos para variantes cuando el nombre base ya está ocupado. */
  suffixes: readonly string[];
  /** Máximo de nombres a intentar en una creación. */
  maxAttempts: number;
  /** Nombres ya conocidos (brutos existentes); se evitan sin distinguir mayúsculas. */
  taken?: readonly string[];
}

export interface NamePlan {
  attempts: string[];
  /** Entradas de la lista propia descartadas por no cumplir las reglas. */
  rejectedListEntries: string[];
}

function trimToMaxLength(name: string, maxLength: number): string {
  return name.length > maxLength ? name.slice(0, maxLength) : name;
}

function expandTemplate(template: string, n: number): string {
  return template.includes('{n}') ? template.replaceAll('{n}', String(n)) : template;
}

function looksLikeTemplate(template: string): boolean {
  return template.trim().length > 0;
}

/**
 * Construye la secuencia determinista de nombres a probar:
 * 1) lista propia válida; 2) plantilla con {n} creciente; 3) variantes con sufijos.
 * Omite nombres inválidos o ya ocupados. Misma entrada => mismos intentos.
 */
export function planNameAttempts(options: NamePlanOptions): NamePlan {
  const maxAttempts = Math.max(1, Math.trunc(options.maxAttempts));
  const taken = new Set((options.taken ?? []).map((name) => name.toLowerCase()));
  const attempts: string[] = [];
  const rejectedListEntries: string[] = [];
  const push = (name: string): boolean => {
    if (attempts.length >= maxAttempts) return false;
    if (!validateBruteName(name).valid) return false;
    const key = name.toLowerCase();
    if (taken.has(key)) return false;
    taken.add(key);
    attempts.push(name);
    return true;
  };

  for (const raw of options.names) {
    if (attempts.length >= maxAttempts) break;
    const name = raw.trim();
    if (!name) continue;
    if (!validateBruteName(name).valid) {
      rejectedListEntries.push(name);
      continue;
    }
    push(name);
  }

  const template = options.template.trim();
  if (looksLikeTemplate(template) && attempts.length < maxAttempts) {
    const maxN = template.includes('{n}') ? 1_000_000 : 1;
    for (let n = 1; n <= maxN && attempts.length < maxAttempts; n += 1) {
      const formatted = expandTemplate(template, n);
      if (!validateBruteName(formatted).valid) {
        if (!template.includes('{n}')) break;
        continue;
      }
      const before = attempts.length;
      push(formatted);
      // Sin {n}, si está ocupado no hay más números que probar.
      if (!template.includes('{n}') && attempts.length === before) break;
    }
  }

  // Sufijos: variantes del nombre de la plantilla (o "Brute") para evitar ocupados.
  if (attempts.length < maxAttempts && options.suffixes.length > 0) {
    const baseSource = looksLikeTemplate(template) ? expandTemplate(template, 1) : 'Brute';
    let base = trimToMaxLength(validateBruteName(baseSource).valid ? baseSource : 'Brute', NAME_RULES.maxLength);
    if (validateBruteName(base).valid && !taken.has(base.toLowerCase()) && attempts.length < maxAttempts) {
      push(base);
    }
    for (const rawSuffix of options.suffixes) {
      if (attempts.length >= maxAttempts) break;
      const suffix = rawSuffix.trim();
      if (!suffix) continue;
      const suffixClean = suffix.replace(/[^A-Za-z0-9_-]/g, '');
      if (!suffixClean) continue;
      const withSuffix = `${trimToMaxLength(base, NAME_RULES.maxLength - suffixClean.length)}${suffixClean}`;
      if (validateBruteName(withSuffix).valid) push(withSuffix);
    }
    // Último recurso determinista: base + número creciente.
    let counter = 2;
    while (attempts.length < maxAttempts && counter < 10_000) {
      const suffix = String(counter);
      const candidate = `${trimToMaxLength(base, NAME_RULES.maxLength - suffix.length)}${suffix}`;
      if (validateBruteName(candidate).valid) push(candidate);
      counter += 1;
    }
  }

  return { attempts, rejectedListEntries };
}

export function parseNameList(csv: string | undefined | null): string[] {
  if (!csv) return [];
  return csv
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export type CreationRejection = 'name_taken' | 'insufficient_funds' | 'no_slots' | 'invalid_name' | 'rejected';

/**
 * Clasifica un rechazo 4xx de PUT /api/brute por el mensaje del servidor.
 * Los mensajes del servidor están traducidos; se reconocen inglés y español.
 */
export function classifyCreationRejection(status: number, message: string): CreationRejection {
  const lower = message.toLowerCase();
  if (/taken|unavailable|already|exists|en uso|ocupado|no disponible|ya existe/.test(lower)) return 'name_taken';
  if (/invalid name|invalidname|nombre no v|nombre inv|invalid creation|invalid parameters|invalid parameters/.test(lower)) {
    return 'invalid_name';
  }
  if (/gold|oro|fund|insufficient|not enough/.test(lower)) return 'insufficient_funds';
  if (/limit|slot|brute limit|too many brutes|l[ií]mite|demasiados brutos/.test(lower)) return 'no_slots';
  if (status === 409) return 'rejected';
  return 'rejected';
}

export interface SlotPurchaseInput {
  strategy: SlotPurchaseStrategy;
  gold: number | null;
  nextSlotCost: number | null;
  reserve: number;
  bruteCount: number | null;
  /** 0 = sin tope propio. */
  maxBrutes: number;
  spentThisRun: number;
  maxSpendPerRun: number;
  /** Confirmación explícita del usuario (panel o SLOT_AUTO_CONFIRM=true). */
  confirmed: boolean;
  dryRun: boolean;
}

export type SlotPurchaseAction = 'none' | 'buy' | 'recommend' | 'pause';

export interface SlotPurchaseDecision {
  action: SlotPurchaseAction;
  /** ok | purchase_disabled | free_slot_available | recommend_only | dry_run | cost_unknown | balance_unknown | insufficient_funds | no_slots | max_spend_per_run | confirmation_required */
  reason: string;
  cost: number | null;
  gold: number | null;
  reserve: number;
  /** Oro disponible tras reservar (gold - reserve). */
  spendable: number | null;
  /** Déficit de oro para cubrir coste + reserva (0 si se cubre). */
  shortfall: number | null;
  canBuy: boolean;
  maxBrutesReached: boolean;
  confirmRequired: boolean;
}

/**
 * Decide si se compra el siguiente slot. Reglas:
 * - `off`: nunca.
 * - Sin coste o saldo verificados: pausa (no adivinar).
 * - Coste 0: hay slot gratis, no hay nada que comprar.
 * - Tope propio de brutos: pausa con no_slots.
 * - Gasto acumulado supera SLOT_MAX_SPEND_PER_RUN: pausa.
 * - Saldo < coste + reserva: pausa con insufficient_funds.
 * - `recommend` o DRY_RUN: recomendación sin gastar.
 * - `auto` sin confirmación: pausa (confirmación obligatoria la primera vez).
 */
export function decideSlotPurchase(input: SlotPurchaseInput): SlotPurchaseDecision {
  const { strategy, gold, nextSlotCost, reserve, bruteCount, maxBrutes, spentThisRun, maxSpendPerRun, confirmed, dryRun } = input;
  const base: SlotPurchaseDecision = {
    action: 'none',
    reason: 'purchase_disabled',
    cost: nextSlotCost,
    gold,
    reserve,
    spendable: gold !== null ? Math.max(0, gold - reserve) : null,
    shortfall: gold !== null && nextSlotCost !== null ? Math.max(0, nextSlotCost + reserve - gold) : null,
    canBuy: false,
    maxBrutesReached: false,
    confirmRequired: false,
  };
  const costKnown = nextSlotCost !== null && Number.isFinite(nextSlotCost) && nextSlotCost >= 0;
  if (!costKnown) {
    // Sin coste visible: con la compra desactivada no importa; si está activa, no se adivina.
    return strategy === 'off' ? base : { ...base, action: 'pause', reason: 'cost_unknown' };
  }
  if (nextSlotCost === 0) {
    return { ...base, canBuy: false, reason: 'free_slot_available' };
  }
  if (strategy === 'off') return base;
  if (gold === null || !Number.isFinite(gold) || gold < 0) {
    return { ...base, action: 'pause', reason: 'balance_unknown' };
  }
  const maxBrutesReached = maxBrutes > 0 && bruteCount !== null && bruteCount >= maxBrutes;
  const canAfford = gold >= nextSlotCost + reserve;
  const withinSpend = spentThisRun + nextSlotCost <= maxSpendPerRun;
  const canBuy = !maxBrutesReached && canAfford && withinSpend;
  const enriched: SlotPurchaseDecision = {
    ...base,
    canBuy,
    maxBrutesReached,
    confirmRequired: strategy === 'auto' && !confirmed,
    shortfall: Math.max(0, nextSlotCost + reserve - gold),
  };
  if (maxBrutesReached) return { ...enriched, action: 'pause', reason: 'no_slots' };
  if (!withinSpend) return { ...enriched, action: 'pause', reason: 'max_spend_per_run' };
  if (!canAfford) return { ...enriched, action: 'pause', reason: 'insufficient_funds' };
  if (strategy === 'recommend' || dryRun) {
    return { ...enriched, action: 'recommend', reason: dryRun ? 'dry_run' : 'recommend_only', canBuy: true };
  }
  if (!confirmed) return { ...enriched, action: 'pause', reason: 'confirmation_required' };
  return { ...enriched, action: 'buy', reason: 'ok', canBuy: true };
}

export interface CreationPlanInput {
  enabled: boolean;
  bruteCount: number;
  /** Objetivo de brutos de la cuenta; 0 = sin objetivo. */
  targetBrutes: number;
  maxPerRun: number;
  createdThisRun: number;
}

export interface CreationPlanDecision {
  shouldCreate: boolean;
  remaining: number;
  /** created_disabled | target_reached | no_target | max_per_run | ok */
  reason: string;
  target: number;
}

/** Idempotencia: solo se crea mientras el número de brutos sea menor que el objetivo. */
export function decideCreationPlan(input: CreationPlanInput): CreationPlanDecision {
  const target = Math.max(0, Math.trunc(input.targetBrutes));
  const remaining = Math.max(0, target - input.bruteCount);
  const base = { remaining, target };
  if (!input.enabled) return { ...base, shouldCreate: false, reason: 'created_disabled' };
  if (target === 0) return { ...base, shouldCreate: false, reason: 'no_target' };
  if (remaining <= 0) return { ...base, shouldCreate: false, reason: 'target_reached' };
  if (input.createdThisRun >= input.maxPerRun) return { ...base, shouldCreate: false, reason: 'max_per_run' };
  return { ...base, shouldCreate: true, reason: 'ok' };
}

export interface CreationStateInput {
  bruteCount: number | null;
  gold: number | null;
  nextSlotCost: number | null;
  reserve?: number;
}

export interface CreationStateDerived {
  bruteCount: number | null;
  gold: number | null;
  nextSlotCost: number | null;
  /** Slots disponibles exactos: 0 si el siguiente es de pago; null = hay al menos uno gratis (el total no se expone). */
  slotsAvailable: number | null;
  freeSlotAvailable: boolean | null;
  canCreate: boolean | null;
  canBuySlot: boolean | null;
}

/**
 * Deriva slots disponibles / canCreate / canBuySlot de los datos leídos de la UI.
 * El límite total de brutos no es visible en el sitio: cuando el siguiente slot es
 * gratis se marca freeSlotAvailable=true y slotsAvailable=null (desconocido).
 */
export function deriveCreationState(input: CreationStateInput): CreationStateDerived {
  const { bruteCount, gold, nextSlotCost } = input;
  const reserve = Math.max(0, input.reserve ?? 0);
  const known = nextSlotCost !== null && Number.isFinite(nextSlotCost) && nextSlotCost >= 0;
  const freeSlotAvailable = known ? nextSlotCost === 0 : null;
  const slotsAvailable = known ? (nextSlotCost === 0 ? null : 0) : null;
  const canCreate = known && gold !== null ? nextSlotCost === 0 || gold >= nextSlotCost + reserve : null;
  const canBuySlot = known && gold !== null ? nextSlotCost > 0 && gold >= nextSlotCost + reserve : null;
  return { bruteCount, gold, nextSlotCost, slotsAvailable, freeSlotAvailable, canCreate, canBuySlot };
}
