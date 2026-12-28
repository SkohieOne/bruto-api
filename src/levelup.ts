// Estrategias puras para elegir la mejora de nivel.
// La web ofrece dos ramas: stats (+3 o +2/+1) y un arma/habilidad/mascota.
// No hay precio en el juego: "cheapest" usa un coste estimado documentado en el README.

import type { LevelUpStrategy } from './config.js';

export type LevelUpChoiceType = 'stats' | 'weapon' | 'skill' | 'pet' | 'unknown';

export interface LevelUpChoice {
  /** Índice del botón Validate en la pantalla (orden de las tarjetas válidas). */
  index: number;
  /** id de la opción (DestinyChoice.id) capturado de la respuesta pasiva; puede ser null. */
  choiceId: string | null;
  type: LevelUpChoiceType;
  /** Texto visible de la tarjeta, p. ej. "+2 in Agility" o "New weapon : Knife". */
  label: string;
  weapon: string | null;
  skill: string | null;
  pet: string | null;
  stat1: string | null;
  stat1Value: number | null;
  stat2: string | null;
  stat2Value: number | null;
  /** true si la tarjeta indica mejora de una habilidad/arma/mascota ya poseída. */
  upgrade: boolean;
  /** Penalización de HP visible en la tarjeta (10 para "-10% HP"); 0 si no hay. */
  hpMalusPct: number;
}

const STAT_PREFERENCE: Record<string, number> = { strength: 3, agility: 2, speed: 1, hp: 0 };

export function inferChoiceType(label: string): LevelUpChoiceType {
  const lower = label.toLowerCase();
  if (/^\s*\+/.test(label)) return 'stats';
  if (/\b(weapon|arma)\b/.test(lower)) return 'weapon';
  if (/\b(skill|competencia|habilidad|t[eé]cnica)\b/.test(lower)) return 'skill';
  if (/\b(pet|mascota)\b/.test(lower)) return 'pet';
  return 'unknown';
}

export function normalizeChoiceType(raw: string | null | undefined): LevelUpChoiceType {
  switch ((raw ?? '').toLowerCase()) {
    case 'stats':
      return 'stats';
    case 'weapon':
      return 'weapon';
    case 'skill':
      return 'skill';
    case 'pet':
      return 'pet';
    default:
      return 'unknown';
  }
}

export function detectUpgrade(label: string): boolean {
  return /\b(upgrade|mejora|mejorar)\b/i.test(label);
}

export function parseHpMalusPct(label: string): number {
  const match = /\(-\s*(\d+)\s*%\s*(?:hp|pv|vida|health)/i.exec(label);
  if (!match?.[1]) return 0;
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) ? value : 0;
}

function statTotal(choice: LevelUpChoice): number {
  return (choice.stat1Value ?? 0) + (choice.stat2Value ?? 0);
}

/**
 * Coste estimado para "cheapest" (el juego no tiene precio):
 * stats = 0; skill/weapon = 1; pet = 2 + penalización de HP; desconocido = 9.
 * Empate: primero stats con más puntos totales y mayor incremento único; si no, orden de pantalla.
 */
export function estimateLevelUpCost(choice: LevelUpChoice): number {
  switch (choice.type) {
    case 'stats':
      return 0;
    case 'skill':
    case 'weapon':
      return 1;
    case 'pet':
      return 2 + choice.hpMalusPct / 100;
    default:
      return 9;
  }
}

function compareCheapest(a: LevelUpChoice, b: LevelUpChoice): number {
  const costDiff = estimateLevelUpCost(a) - estimateLevelUpCost(b);
  if (costDiff !== 0) return costDiff;
  if (a.type === 'stats' && b.type === 'stats') {
    const totalDiff = statTotal(b) - statTotal(a);
    if (totalDiff !== 0) return totalDiff;
    const singleDiff = (b.stat1Value ?? 0) - (a.stat1Value ?? 0);
    if (singleDiff !== 0) return singleDiff;
  }
  return a.index - b.index;
}

function statHeuristicScore(choice: LevelUpChoice): number {
  let preference = 0;
  if (choice.stat1) preference = Math.max(preference, STAT_PREFERENCE[choice.stat1.toLowerCase()] ?? 0);
  if (choice.stat2) preference = Math.max(preference, STAT_PREFERENCE[choice.stat2.toLowerCase()] ?? 0);
  // +3 en una sola stat gana a cualquier reparto +2/+1 (aunque la preferencia sea menor).
  const singleBonus = !choice.stat2 && (choice.stat1Value ?? 0) >= 3 ? 5 : 0;
  return 600 + preference * 10 + singleBonus;
}

/**
 * Heurística sencilla y conservadora (no es asesoramiento óptimo):
 * 1) mejora de algo ya poseído: skill (700) > arma (690) > mascota (680 - % HP);
 * 2) stats (600 + preferencia fuerza > agilidad > velocidad; +3 de una stat gana a +2/+1);
 * 3) habilidad nueva (500) > arma nueva (490) > mascota nueva (480 - % HP);
 * 4) desconocido (0). Empate: orden de pantalla.
 */
export function heuristicLevelUpScore(choice: LevelUpChoice): number {
  switch (choice.type) {
    case 'skill':
      return choice.upgrade ? 700 : 500;
    case 'weapon':
      return choice.upgrade ? 690 : 490;
    case 'pet':
      return (choice.upgrade ? 680 : 480) - choice.hpMalusPct;
    case 'stats':
      return statHeuristicScore(choice);
    default:
      return 0;
  }
}

export function chooseLevelUpChoice(
  choices: readonly LevelUpChoice[],
  strategy: Exclude<LevelUpStrategy, 'manual' | 'webhook'>,
): LevelUpChoice | null {
  const first = choices[0];
  if (!first) return null;
  if (strategy === 'first') return first;
  if (strategy === 'cheapest') return [...choices].sort(compareCheapest)[0] ?? null;
  let best = first;
  let bestScore = heuristicLevelUpScore(first);
  for (const choice of choices.slice(1)) {
    const score = heuristicLevelUpScore(choice);
    if (score > bestScore) {
      best = choice;
      bestScore = score;
    }
  }
  return best;
}

/** Interpreta la respuesta del webhook de decisión: { choiceId } | { index } | { choice }. */
export function pickChoiceFromWebhookResponse(choices: readonly LevelUpChoice[], response: unknown): LevelUpChoice | null {
  if (typeof response !== 'object' || response === null || Array.isArray(response)) return null;
  const record = response as Record<string, unknown>;
  if (typeof record.choiceId === 'string' && record.choiceId.length > 0) {
    return choices.find((choice) => choice.choiceId === record.choiceId) ?? null;
  }
  if (typeof record.index === 'number' && Number.isInteger(record.index)) {
    return choices.find((choice) => choice.index === record.index) ?? null;
  }
  if (typeof record.choice === 'string' && record.choice.trim().length > 0) {
    const wanted = record.choice.trim().toLowerCase();
    return choices.find((choice) => choice.label.trim().toLowerCase() === wanted) ?? null;
  }
  return null;
}
