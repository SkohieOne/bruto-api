// Estrategia de subida de nivel «priority»: prioridad fija
// mascotas > habilidades > armas > estadísticas.
//
// Reglas (documentadas en README y docs/):
// 1. Solo se consideran opciones validadas: tipo conocido y datos suficientes
//    (nombre de la mejora o valores de estadística). Una opción desconocida no se elige.
// 2. Se elige la categoría de mayor prioridad que tenga al menos una opción válida.
// 3. Desempate determinista dentro de la categoría:
//    a) sinergia con lo ya obtenido: la mejora apunta a algo que el bruto ya posee;
//    b) mayor efecto verificado: mascota con menor penalización de HP, estadística con
//       más puntos totales (y preferencia fuerza > agilidad > velocidad > vida),
//       habilidad/arma con `upgrade` (mejora de lo poseído);
//    c) no repetir: una habilidad/arma ya poseída 3 veces (nivel máximo verificado) se
//       descarta como «maxed» salvo que sea la única opción válida de la categoría;
//    d) orden de pantalla (índice menor).
// 4. Si no hay ninguna opción válida se devuelve status 'paused' con motivo; nunca adivina.

import type { BruteBuild } from './levelup-smart.js';
import type { LevelUpChoice, LevelUpChoiceType } from './levelup.js';

export const PRIORITY_ENGINE_VERSION = 'priority-1.0.0';
export const PRIORITY_ORDER: readonly LevelUpChoiceType[] = ['pet', 'skill', 'weapon', 'stats'];
export const MAX_TIER_SKILL_WEAPON = 3; // core/src/controllers/Brutes.ts: tier máximo 3

export interface PriorityBreakdown {
  effect: number;
  synergy: number;
  diminishing: number;
  phase: number;
  risk: number;
}

export interface PriorityAlternative {
  index: number;
  choiceId: string | null;
  label: string | null;
  type: string;
  total: number;
  known: boolean;
  breakdown: PriorityBreakdown;
  notes: string[];
}

export interface PriorityDecision {
  engineVersion: string;
  status: 'ok' | 'paused';
  category: LevelUpChoiceType | null;
  choice: LevelUpChoice | null;
  reason: string;
  confidence: number;
  alternatives: PriorityAlternative[];
}

function normalizeName(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replaceAll('_', ' ');
}

function countOwned(list: readonly string[] | undefined, name: string | null): number {
  if (!name || !Array.isArray(list)) return 0;
  const wanted = normalizeName(name);
  if (!wanted) return 0;
  return list.filter((item) => normalizeName(item) === wanted).length;
}

function ownedListFor(build: BruteBuild | null, category: LevelUpChoiceType): readonly string[] | undefined {
  if (!build) return undefined;
  if (category === 'pet') return build.pets;
  if (category === 'skill') return build.skills;
  if (category === 'weapon') return build.weapons;
  return undefined;
}

function choiceName(choice: LevelUpChoice): string | null {
  if (choice.type === 'pet') return choice.pet;
  if (choice.type === 'skill') return choice.skill;
  if (choice.type === 'weapon') return choice.weapon;
  return null;
}

/** Una opción es válida si su tipo está en la prioridad y sus datos son verificables. */
export function isPriorityChoiceValid(choice: LevelUpChoice): boolean {
  if (!PRIORITY_ORDER.includes(choice.type)) return false;
  if (choice.type === 'stats') {
    return typeof choice.stat1Value === 'number' && Number.isFinite(choice.stat1Value) && choice.stat1Value > 0;
  }
  const name = choiceName(choice);
  // El tipo inferido del texto sin nombre verificado (API pasiva) no basta para elegir.
  return typeof name === 'string' && name.trim().length > 0;
}

const STAT_PREFERENCE: Record<string, number> = { strength: 3, agility: 2, speed: 1, hp: 0 };

function scoreChoice(choice: LevelUpChoice, build: BruteBuild | null): { total: number; breakdown: PriorityBreakdown; notes: string[] } {
  const notes: string[] = [];
  const breakdown: PriorityBreakdown = { effect: 0, synergy: 0, diminishing: 0, phase: 0, risk: 0 };
  if (!isPriorityChoiceValid(choice)) {
    return { total: -1000, breakdown, notes: ['invalid_or_unknown'] };
  }
  if (choice.type === 'pet') {
    const owned = countOwned(build?.pets, choice.pet);
    // Menor penalización de HP = mayor efecto verificado.
    breakdown.effect = -choice.hpMalusPct;
    breakdown.synergy = owned > 0 ? 10 : 0;
    if (owned > 0) notes.push('owned_synergy');
    if (choice.upgrade) {
      breakdown.effect += 1;
      notes.push('upgrade');
    }
    if (choice.hpMalusPct > 0) notes.push(`hp_malus_${choice.hpMalusPct}`);
  } else if (choice.type === 'skill' || choice.type === 'weapon') {
    const list = ownedListFor(build, choice.type);
    const name = choiceName(choice);
    const owned = countOwned(list, name);
    breakdown.synergy = owned > 0 ? 10 : 0;
    if (owned > 0) notes.push('owned_synergy');
    breakdown.effect = choice.upgrade ? 5 : 1;
    if (choice.upgrade) notes.push('upgrade');
    // Nivel máximo verificado (3 copias) para habilidades/armas: se evita repetir.
    if (owned >= MAX_TIER_SKILL_WEAPON) {
      breakdown.diminishing = -50;
      notes.push('max_tier_repeat');
    }
  } else if (choice.type === 'stats') {
    const total = (choice.stat1Value ?? 0) + (choice.stat2Value ?? 0);
    const pref = Math.max(STAT_PREFERENCE[(choice.stat1 ?? '').toLowerCase()] ?? 0, STAT_PREFERENCE[(choice.stat2 ?? '').toLowerCase()] ?? 0);
    const singleBonus = !choice.stat2 && (choice.stat1Value ?? 0) >= 3 ? 1 : 0;
    breakdown.effect = total;
    breakdown.phase = pref * 0.1 + singleBonus * 0.05;
    notes.push(`stats_total_${total}`);
    if (pref > 0) notes.push(`stat_pref_${pref}`);
  }
  const total = breakdown.effect + breakdown.synergy + breakdown.diminishing + breakdown.phase + breakdown.risk;
  return { total: Math.round(total * 100) / 100, breakdown, notes };
}

function compareWithinCategory(a: { choice: LevelUpChoice; total: number }, b: { choice: LevelUpChoice; total: number }): number {
  if (a.total !== b.total) return b.total - a.total;
  // Orden de pantalla como último desempate determinista.
  return a.choice.index - b.choice.index;
}

/**
 * Decide la mejora con prioridad fija. Determinista: misma entrada → misma salida.
 * `build` es el build leído de la celda; si falta, no hay sinergia verificable pero
 * la categoría y el efecto de la tarjeta siguen siendo válidos.
 */
export function choosePriorityLevelUp(choices: readonly LevelUpChoice[], build: BruteBuild | null = null): PriorityDecision {
  const scored = choices.map((choice) => {
    const { total, breakdown, notes } = scoreChoice(choice, build);
    return { choice, total, breakdown, notes, known: isPriorityChoiceValid(choice) };
  });

  const alternatives: PriorityAlternative[] = [...scored]
    .sort((a, b) => {
      const pa = PRIORITY_ORDER.indexOf(a.choice.type);
      const pb = PRIORITY_ORDER.indexOf(b.choice.type);
      const ra = pa === -1 ? 99 : pa;
      const rb = pb === -1 ? 99 : pb;
      if (ra !== rb) return ra - rb;
      return compareWithinCategory(a, b);
    })
    .map((item) => ({
      index: item.choice.index,
      choiceId: item.choice.choiceId,
      label: item.choice.label,
      type: item.choice.type,
      total: item.known ? PRIORITY_ORDER.length - PRIORITY_ORDER.indexOf(item.choice.type) + item.total / 1000 : -1,
      known: item.known,
      breakdown: item.breakdown,
      notes: item.notes,
    }));

  const valid = scored.filter((item) => item.known);
  if (valid.length === 0) {
    const hadUnknown = choices.length > 0;
    return {
      engineVersion: PRIORITY_ENGINE_VERSION,
      status: 'paused',
      category: null,
      choice: null,
      reason: hadUnknown ? 'no_valid_option_or_unknown_data' : 'no_valid_choice',
      confidence: 0,
      alternatives,
    };
  }

  for (const category of PRIORITY_ORDER) {
    const inCategory = valid.filter((item) => item.choice.type === category);
    if (inCategory.length === 0) continue;
    // Si todas las opciones de la categoría están en el nivel máximo, se pausa
    // (no se gasta la subida repitiendo algo maxeado) salvo que no haya otra cosa.
    const usable = inCategory.filter((item) => !(item.breakdown.diminishing < 0));
    if (usable.length === 0) continue;
    const ranked = [...usable].sort(compareWithinCategory);
    const best = ranked[0];
    if (!best) continue;
    const tieBreak = best.notes.join(',') || 'screen_order';
    const confidence = ranked.length > 1 ? Math.max(0, Math.round((best.total - ranked[1]!.total) * 10) / 10) : 100;
    return {
      engineVersion: PRIORITY_ENGINE_VERSION,
      status: 'ok',
      category,
      choice: best.choice,
      reason: `priority:${category};tiebreak=${tieBreak}`,
      confidence,
      alternatives,
    };
  }

  return {
    engineVersion: PRIORITY_ENGINE_VERSION,
    status: 'paused',
    category: null,
    choice: null,
    reason: 'all_options_max_tier',
    confidence: 0,
    alternatives,
  };
}
