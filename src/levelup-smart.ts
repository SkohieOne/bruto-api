// Motor de decisión de subida de nivel ("smart").
// Puntúa cada opción con: efecto cuantificado, sinergia con el build, rendimientos
// decrecientes, fase del bruto y coste/riesgo. Determinista: misma entrada → misma decisión.
// Si faltan datos verificables o la confianza es baja, recomienda pero NO autoriza elegir.

import {
  GAME_DATA_SOURCES,
  GAME_DATA_VERSION,
  LIMITED_WEAPONS,
  MAX_LIMITED_WEAPONS,
  MAX_PERK_TIER,
  STAT_INFO,
  findPet,
  findSkill,
  findWeapon,
  labelize,
  normalizeKey,
  type EffectInfo,
  type PetInfo,
  type SkillInfo,
  type WeaponInfo,
} from './data/game-data.js';
import {
  BUILD_PROFILES,
  buildProfileNameSchema,
  resolveSmartWeights,
  type BuildProfileName,
  type SmartWeights,
} from './data/build-profiles.js';
import type { LevelUpChoice } from './levelup.js';

export const ENGINE_VERSION = 'smart-1.0.0';

/**
 * Evaluación por simulación: DESACTIVADA a propósito.
 * El motor de combate oficial no es reproducible de forma fiable con los datos
 * verificados: faltan BASE_FIGHTER_STATS, las fórmulas de impacto/iniciativa/orden
 * de turnos y varias skills de efecto especial (p. ej. "treat"). Sin eso, una
 * simulación Monte Carlo daría números inventados. Ver README ("Evaluación por simulación").
 */
export const SIMULATION_SUPPORTED = false;
export const SIMULATION_DISABLED_REASON =
  'Motor de combate oficial incompleto: faltan BASE_FIGHTER_STATS, fórmulas de impacto/iniciativa y skills de efecto especial; no se puede validar contra combates reales.';

// Constantes de puntuación (documentadas en README, sección "Fórmula de puntuación").
const STAT_POINT = 6;
const PERCENT_POINT = 45;
const RISK_UNKNOWN = -40;
const RISK_MISSING_BUILD = -40;

export interface BruteBuild {
  level: number | null;
  hp: number | null;
  strength: number | null;
  agility: number | null;
  speed: number | null;
  weapons: string[];
  skills: string[];
  pets: string[];
}

export type ScoreComponent = 'effect' | 'synergy' | 'diminishing' | 'phase' | 'risk';

export interface ScoreBreakdown {
  effect: number;
  synergy: number;
  diminishing: number;
  phase: number;
  risk: number;
}

export interface SmartChoiceScore {
  index: number;
  choiceId: string | null;
  label: string;
  type: string;
  /** false si el tipo/efecto/nombre no está en las tablas verificadas. */
  known: boolean;
  total: number;
  breakdown: ScoreBreakdown;
  copiesOwned: number;
  targetTier: number;
  notes: string[];
}

export type LowConfidenceReason = 'no_valid_choice' | 'unknown_data' | 'missing_build_data' | 'low_confidence';

export interface SmartDecisionInput {
  brute: string;
  currentLevel: number | null;
  nextLevel: number | null;
  build: BruteBuild | null;
  choices: readonly LevelUpChoice[];
  profile?: BuildProfileName | string | null;
  /** Pesos guardados para el bruto (parciales o completos); null = usar los del perfil. */
  weights?: unknown;
  /** Diferencia mínima (puntos) entre la mejor y la segunda opción. */
  minConfidence?: number;
}

export interface SmartDecision {
  engineVersion: string;
  profile: BuildProfileName;
  weights: SmartWeights;
  recommended: SmartChoiceScore | null;
  confidence: number;
  minConfidence: number;
  lowConfidence: boolean;
  reason: LowConfidenceReason | null;
  dataComplete: boolean;
  scores: SmartChoiceScore[];
  explanation: string;
}

interface OwnedCounts {
  weapons: Map<string, number>;
  skills: Map<string, number>;
  pets: Map<string, number>;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function countItems(items: readonly string[] | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items ?? []) {
    const key = normalizeKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function ownedCounts(build: BruteBuild | null): OwnedCounts {
  return {
    weapons: countItems(build?.weapons),
    skills: countItems(build?.skills),
    pets: countItems(build?.pets),
  };
}

interface NormalizedChoice {
  kind: 'stats' | 'weapon' | 'skill' | 'pet' | 'unknown';
  known: boolean;
  notes: string[];
  stats: { name: string; value: number }[];
  weapon: WeaponInfo | null;
  skill: SkillInfo | null;
  pet: PetInfo | null;
  copiesOwned: number;
  targetTier: number;
  upgrade: boolean;
  hpMalusPct: number;
}

function normalizeChoice(choice: LevelUpChoice, owned: OwnedCounts): NormalizedChoice {
  const notes: string[] = [];
  const base = {
    notes,
    stats: [] as { name: string; value: number }[],
    weapon: null as WeaponInfo | null,
    skill: null as SkillInfo | null,
    pet: null as PetInfo | null,
    copiesOwned: 0,
    targetTier: 1,
    upgrade: Boolean(choice.upgrade),
    hpMalusPct: choice.hpMalusPct,
  };

  if (choice.type === 'stats') {
    const entries: { name: string; value: number }[] = [];
    const add = (rawName: string | null, rawValue: number | null) => {
      if (!rawName || typeof rawValue !== 'number' || rawValue <= 0) return;
      const name = rawName.toLowerCase();
      if (!(name in STAT_INFO)) {
        notes.push(`stat_desconocida:${rawName}`);
        return;
      }
      entries.push({ name, value: rawValue });
    };
    add(choice.stat1, choice.stat1Value);
    add(choice.stat2, choice.stat2Value);
    if (entries.length === 0) {
      notes.push('stats_sin_valor');
      return { ...base, kind: 'unknown', known: false, stats: [] };
    }
    const known = notes.length === 0;
    return { ...base, kind: 'stats', known, stats: entries };
  }

  if (choice.type === 'weapon') {
    const rawName = choice.weapon ?? choice.label.replace(/^.*?:\s*/, '').trim();
    const info = findWeapon(rawName);
    if (!info) {
      notes.push(`arma_desconocida:${rawName || '?'}`);
      return { ...base, kind: 'unknown', known: false };
    }
    const copies = owned.weapons.get(normalizeKey(info.name)) ?? 0;
    return { ...base, kind: 'weapon', known: true, weapon: info, copiesOwned: copies, targetTier: Math.min(MAX_PERK_TIER, copies + 1) };
  }

  if (choice.type === 'skill') {
    const rawName = choice.skill ?? choice.label.replace(/^.*?:\s*/, '').trim();
    const info = findSkill(rawName);
    if (!info) {
      notes.push(`habilidad_desconocida:${rawName || '?'}`);
      return { ...base, kind: 'unknown', known: false };
    }
    const copies = owned.skills.get(normalizeKey(info.name)) ?? 0;
    if (!info.effectKnown) notes.push('habilidad_sin_efecto_numerico_verificado');
    return {
      ...base,
      kind: 'skill',
      known: info.effectKnown,
      skill: info,
      copiesOwned: copies,
      targetTier: Math.min(MAX_PERK_TIER, copies + 1),
    };
  }

  if (choice.type === 'pet') {
    const rawName = choice.pet ?? choice.label.replace(/^.*?:\s*/, '').trim();
    const info = findPet(rawName);
    if (!info) {
      notes.push(`mascota_desconocida:${rawName || '?'}`);
      return { ...base, kind: 'unknown', known: false };
    }
    const copies = owned.pets.get(normalizeKey(info.name)) ?? 0;
    const tableMalus = Math.round(info.hpMalus[0] * 100);
    if (choice.hpMalusPct !== 0 && choice.hpMalusPct !== tableMalus) {
      notes.push(`penalizacion_hp_distinta:${choice.hpMalusPct}%_vs_${tableMalus}%`);
    }
    return {
      ...base,
      kind: 'pet',
      known: true,
      pet: info,
      hpMalusPct: choice.hpMalusPct || tableMalus,
      copiesOwned: copies,
      targetTier: Math.min(MAX_PERK_TIER, copies + 1),
    };
  }

  notes.push('tipo_desconocido');
  return { ...base, kind: 'unknown', known: false };
}

// ---------------------------------------------------------------------------
// Componentes de puntuación
// ---------------------------------------------------------------------------

function weaponValue(info: WeaponInfo, tier: number): number {
  const idx = Math.min(MAX_PERK_TIER, Math.max(1, tier)) - 1;
  const damage = info.damage[idx] ?? 0;
  const speed = (1.2 - Math.min(info.tempo, 2.5)) * 4;
  const reach = info.reach * 1.5;
  const traits =
    ((info.block[idx] ?? 0) +
      (info.evasion[idx] ?? 0) +
      (info.disarm[idx] ?? 0) * 0.5 +
      (info.combo[idx] ?? 0) * 0.8 +
      (info.criticalChance[idx] ?? 0) * 1.5 +
      (info.accuracy[idx] ?? 0) * 0.5 +
      (info.dexterity[idx] ?? 0) * 0.3 +
      (info.reversal[idx] ?? 0) * 0.4) *
    10;
  return damage + speed + reach + traits + (tier - 1) * 2;
}

function petValue(info: PetInfo, hpMalusPct: number, bruteHp: number): number {
  const combat =
    info.strength[0] * 0.6 +
    info.agility[0] * 0.6 +
    info.speed[0] * 0.5 +
    info.hp[0] * 0.18 +
    info.damage[0] * 1.2 +
    info.combo[0] * 10 +
    info.evasion[0] * 10 +
    info.accuracy[0] * 5;
  return combat - (hpMalusPct / 100) * bruteHp * 0.35;
}

interface SkillContext {
  hasSharp: boolean;
  hasHeavy: boolean;
  noWeaponOrMug: boolean;
  hasPets: boolean;
}

function skillEffectAtTier(info: SkillInfo, tier: number, statWeights: SmartWeights['statWeights'], ctx: SkillContext): number {
  const idx = Math.min(MAX_PERK_TIER, Math.max(1, tier)) - 1;
  let value = 0;
  for (const effect of info.effects) {
    const enh = effect as EffectInfo;
    if (enh.flat) {
      const flat = enh.flat[idx] ?? 0;
      if (enh.stat === 'strength' || enh.stat === 'agility' || enh.stat === 'speed') {
        value += STAT_POINT * flat * (statWeights[enh.stat] ?? 1) * 0.8;
      } else if (enh.stat === 'hp') {
        value += STAT_POINT * flat * (statWeights.hp ?? 1) * 0.45;
      } else if (enh.stat === 'initiative') {
        value += flat * 0.01;
      }
    }
    if (enh.percent) {
      let percent = enh.percent[idx] ?? 0;
      if (enh.weaponType !== undefined) {
        if (enh.weaponType === 'sharp') percent *= ctx.hasSharp ? 1 : 0.15;
        else if (enh.weaponType === null) percent *= ctx.noWeaponOrMug ? 1 : 0.15;
        else if (enh.weaponType === 'heavy') percent *= ctx.hasHeavy ? 1 : 0.2;
        else percent *= 0.5;
      }
      if (enh.opponent) percent *= 0.5;
      if (enh.details === 'atOneHp') percent *= 0.35;
      if (enh.details === 'againstThrows') percent *= 0.4;
      if (enh.stat === 'damage' || enh.stat === 'strength') value += percent * PERCENT_POINT * 1.4;
      else if (enh.stat === 'hp' || enh.stat === 'agility' || enh.stat === 'speed')
        value += percent * PERCENT_POINT * (statWeights[enh.stat] ?? 1);
      else value += percent * PERCENT_POINT * 0.8;
    }
  }
  return value;
}

function bruteHpEstimate(build: BruteBuild | null, level: number | null): number {
  if (build?.hp !== null && build?.hp !== undefined) return build.hp;
  return 50 + (level ?? 1) * 2;
}

function effectScore(n: NormalizedChoice, weights: SmartWeights, ctx: SkillContext, bruteHp: number): number {
  if (n.kind === 'stats') {
    return n.stats.reduce(
      (acc, stat) => acc + STAT_POINT * stat.value * (weights.statWeights[stat.name as keyof SmartWeights['statWeights']] ?? 1),
      0,
    );
  }
  if (n.kind === 'weapon' && n.weapon) {
    if (n.targetTier > 1) return weaponValue(n.weapon, n.targetTier) - weaponValue(n.weapon, n.targetTier - 1);
    return weaponValue(n.weapon, 1);
  }
  if (n.kind === 'skill' && n.skill) {
    if (n.targetTier > 1) {
      return (
        skillEffectAtTier(n.skill, n.targetTier, weights.statWeights, ctx) -
        skillEffectAtTier(n.skill, n.targetTier - 1, weights.statWeights, ctx)
      );
    }
    return skillEffectAtTier(n.skill, 1, weights.statWeights, ctx);
  }
  if (n.kind === 'pet' && n.pet) {
    return petValue(n.pet, n.hpMalusPct, bruteHp);
  }
  return 0;
}

function synergyScore(
  n: NormalizedChoice,
  build: BruteBuild | null,
  owned: OwnedCounts,
  profile: BuildProfileName,
  weights: SmartWeights,
): number {
  if (!build) return 0;
  const hasSkill = (name: string): boolean => (owned.skills.get(normalizeKey(name)) ?? 0) > 0;
  const stats = { strength: build.strength, agility: build.agility, speed: build.speed, hp: build.hp };
  const topStat = (['strength', 'agility', 'speed'] as const).reduce(
    (best, key) => ((stats[key] ?? 0) > (stats[best] ?? 0) ? key : best),
    'strength' as 'strength' | 'agility' | 'speed',
  );
  let score = 0;

  if (n.upgrade) score += 6;

  if (n.kind === 'stats') {
    for (const stat of n.stats) {
      if (stat.name === topStat) score += 3 * (weights.statWeights[stat.name as keyof SmartWeights['statWeights']] ?? 1);
      if (profile === 'tank' && stat.name === 'hp') score += 3;
    }
    return score;
  }

  if (n.kind === 'weapon' && n.weapon) {
    const types = n.weapon.types;
    if (hasSkill('weaponsMaster') && types.includes('sharp')) score += 10;
    if (hasSkill('bodybuilder') && types.includes('heavy')) score += 8;
    if (hasSkill('shield') && (n.weapon.block[0] ?? 0) > 0.2) score += 4;
    if (n.targetTier === 1 && owned.weapons.size >= 5) score -= 2 * (owned.weapons.size - 4);
    return score;
  }

  if (n.kind === 'skill' && n.skill) {
    const name = n.skill.name;
    if (name === 'weaponsMaster') score += ctxSharp(owned) ? 14 : -10;
    else if (name === 'martialArts') score += ctxNoWeapon(owned) ? 12 : -4;
    else if (name === 'bodybuilder') score += ctxHeavy(owned) ? 10 : -2;
    else if (name === 'tamer') score += owned.pets.size > 0 ? 12 : -2;
    else if (name === 'herculeanStrength') score += topStat === 'strength' ? 6 : 1;
    else if (name === 'felineAgility') score += topStat === 'agility' ? 5 : 1;
    else if (name === 'lightningBolt') score += topStat === 'speed' ? 5 : 1;
    else if (name === 'firstStrike') score += topStat === 'speed' ? 5 : 0;
    else if (['shield', 'armor', 'toughenedSkin', 'survival'].includes(name))
      score += profile === 'tank' || weights.statWeights.hp >= 1.2 ? 6 : 2;
    return score;
  }

  if (n.kind === 'pet') {
    if (hasSkill('tamer')) score += 10;
    if (profile === 'tank') score += 6;
    return score;
  }

  return score;
}

function ctxSharp(owned: OwnedCounts): boolean {
  for (const key of owned.weapons.keys()) {
    const info = findWeapon(key);
    if (info?.types.includes('sharp')) return true;
  }
  return false;
}

function ctxHeavy(owned: OwnedCounts): boolean {
  for (const key of owned.weapons.keys()) {
    const info = findWeapon(key);
    if (info?.types.includes('heavy')) return true;
  }
  return false;
}

function ctxNoWeapon(owned: OwnedCounts): boolean {
  if (owned.weapons.size === 0) return true;
  const keys = [...owned.weapons.keys()];
  return keys.length === 1 && keys[0] === normalizeKey('mug');
}

function diminishingScore(n: NormalizedChoice, build: BruteBuild | null, weights: SmartWeights): number {
  if (n.kind === 'stats' && build) {
    const stats = { strength: build.strength, agility: build.agility, speed: build.speed, hp: build.hp };
    const core = [stats.strength ?? 0, stats.agility ?? 0, stats.speed ?? 0];
    const average = core.reduce((a, b) => a + b, 0) / core.length;
    let penalty = 0;
    for (const stat of n.stats) {
      const sw = weights.statWeights[stat.name as keyof SmartWeights['statWeights']] ?? 1;
      if (stat.name === 'hp') {
        if ((stats.hp ?? 0) > 100) penalty += Math.min(10, ((stats.hp ?? 0) - 100) * 0.15 * sw);
      } else {
        const current = stats[stat.name as 'strength' | 'agility' | 'speed'] ?? 0;
        const excess = Math.max(0, current - average);
        penalty += Math.min(25, excess * 2 * sw);
      }
    }
    return penalty === 0 ? 0 : -round2(penalty);
  }
  if (n.kind === 'weapon' || n.kind === 'skill' || n.kind === 'pet') {
    return -5 * (n.targetTier - 1);
  }
  return 0;
}

function phaseScore(n: NormalizedChoice, currentLevel: number | null, nextLevel: number | null, weights: SmartWeights): number {
  if (currentLevel === null) return 0;
  let base = 0;
  if (currentLevel <= 5) base = n.kind === 'stats' ? 6 : n.kind === 'weapon' ? 4 : n.kind === 'skill' ? 1 : 0;
  else if (currentLevel <= 15) base = n.kind === 'stats' ? 3 : n.kind === 'weapon' ? 2 : n.kind === 'skill' ? 4 : 2;
  else base = n.kind === 'stats' ? 1 : n.kind === 'weapon' ? 3 : n.kind === 'skill' ? 7 : 5;
  if (weights.targetLevel !== null && nextLevel !== null && nextLevel > weights.targetLevel && n.kind === 'stats') base += 2;
  return base;
}

function riskScore(n: NormalizedChoice, build: BruteBuild | null, owned: OwnedCounts): number {
  let risk = 0;
  if (!build) risk += RISK_MISSING_BUILD;
  if (!n.known) risk += RISK_UNKNOWN;
  if (n.hpMalusPct > 0) risk -= 0.8 * n.hpMalusPct;
  if (n.targetTier > MAX_PERK_TIER) risk -= 30;
  if (
    n.kind === 'weapon' &&
    n.weapon &&
    n.targetTier === 1 &&
    LIMITED_WEAPONS.some((name) => normalizeKey(name) === normalizeKey(n.weapon?.name ?? ''))
  ) {
    const distinctLimited = [...owned.weapons.keys()].filter((key) => LIMITED_WEAPONS.some((name) => normalizeKey(name) === key)).length;
    if (distinctLimited >= MAX_LIMITED_WEAPONS) {
      risk -= 25;
      n.notes.push('tope_de_armas_limitadas');
    }
  }
  return risk;
}

// ---------------------------------------------------------------------------
// API principal
// ---------------------------------------------------------------------------

export function scoreLevelUpChoices(input: SmartDecisionInput): SmartDecision {
  const profileParsed = buildProfileNameSchema.safeParse(input.profile ?? 'balanced');
  const profile: BuildProfileName = profileParsed.success ? profileParsed.data : 'balanced';
  const weights = resolveSmartWeights(profile, input.weights);
  const minConfidence =
    typeof input.minConfidence === 'number' && Number.isFinite(input.minConfidence) ? Math.max(0, input.minConfidence) : 5;
  const build = input.build;
  const owned = ownedCounts(build);
  const ctx: SkillContext = {
    hasSharp: ctxSharp(owned),
    hasHeavy: ctxHeavy(owned),
    noWeaponOrMug: ctxNoWeapon(owned),
    hasPets: owned.pets.size > 0,
  };
  const bruteHp = bruteHpEstimate(build, input.currentLevel);
  const currentLevel = build?.level ?? input.currentLevel;

  const evaluated = input.choices.map((choice) => {
    const n = normalizeChoice(choice, owned);
    const effect = effectScore(n, weights, ctx, bruteHp);
    const synergy = synergyScore(n, build, owned, profile, weights);
    const diminishing = diminishingScore(n, build, weights);
    const phase = phaseScore(n, currentLevel, input.nextLevel, weights);
    const risk = riskScore(n, build, owned);
    const total = round2(
      effect * weights.effect + synergy * weights.synergy + diminishing * weights.diminishing + phase * weights.phase + risk * weights.risk,
    );
    const score: SmartChoiceScore = {
      index: choice.index,
      choiceId: choice.choiceId,
      label: choice.label,
      type: n.kind,
      known: n.known,
      total,
      breakdown: {
        effect: round2(effect),
        synergy: round2(synergy),
        diminishing: round2(diminishing),
        phase: round2(phase),
        risk: round2(risk),
      },
      copiesOwned: n.copiesOwned,
      targetTier: n.targetTier,
      notes: n.notes,
    };
    return score;
  });

  const sorted = [...evaluated].sort(
    (a, b) =>
      b.total - a.total || b.breakdown.effect - a.breakdown.effect || b.breakdown.synergy - a.breakdown.synergy || a.index - b.index,
  );
  const best = sorted[0] ?? null;
  const second = sorted[1] ?? null;
  const dataComplete = build !== null && build.hp !== null;
  let confidence = 0;
  if (best) confidence = second ? round2(Math.max(0, best.total - second.total)) : round2(Math.max(0, best.total));

  let reason: LowConfidenceReason | null = null;
  if (!best) reason = 'no_valid_choice';
  else if (!best.known) reason = 'unknown_data';
  else if (!dataComplete) reason = 'missing_build_data';
  else if (confidence < minConfidence) reason = 'low_confidence';
  const lowConfidence = reason !== null;

  let explanation = 'Sin opciones válidas.';
  if (best) {
    explanation =
      `Recomendada: «${best.label}» (${best.total.toFixed(2)} pts; efecto ${best.breakdown.effect}, sinergia ${best.breakdown.synergy}, ` +
      `decrecientes ${best.breakdown.diminishing}, fase ${best.breakdown.phase}, riesgo ${best.breakdown.risk}). ` +
      `Confianza ${confidence.toFixed(2)} (mínimo ${minConfidence}). Perfil ${profile}.`;
    if (second) explanation += ` Alternativa: «${second.label}» (${second.total.toFixed(2)} pts).`;
    if (reason) explanation += ` Sin elección automática: ${reason}.`;
  }

  return {
    engineVersion: ENGINE_VERSION,
    profile,
    weights,
    recommended: best,
    confidence,
    minConfidence,
    lowConfidence,
    reason,
    dataComplete,
    scores: sorted,
    explanation,
  };
}

/** Versión compacta para guardar en state.json / auditoría (levelUps[]). */
export interface SmartAuditAlternative {
  index: number;
  choiceId: string | null;
  label: string | null;
  type: string;
  total: number;
  known: boolean;
  breakdown: ScoreBreakdown;
  notes: string[];
}

export interface SmartAuditFields {
  engineVersion: string;
  profile: BuildProfileName | 'priority';
  confidence: number;
  lowConfidence: boolean;
  reason: LowConfidenceReason | string | null;
  alternatives: SmartAuditAlternative[];
}

export function decisionAudit(decision: SmartDecision): SmartAuditFields {
  return {
    engineVersion: decision.engineVersion,
    profile: decision.profile,
    confidence: decision.confidence,
    lowConfidence: decision.lowConfidence,
    reason: decision.reason,
    alternatives: decision.scores.map((score) => ({
      index: score.index,
      choiceId: score.choiceId,
      label: score.label,
      type: score.type,
      total: score.total,
      known: score.known,
      breakdown: score.breakdown,
      notes: score.notes,
    })),
  };
}

export interface SmartEngineInfo {
  engineVersion: string;
  dataVersion: string;
  dataSources: readonly string[];
  simulationSupported: boolean;
  simulationDisabledReason: string;
  statInfo: typeof STAT_INFO;
  maxPerkTier: number;
  maxLimitedWeapons: number;
  profiles: { name: BuildProfileName; label: string; description: string; weights: SmartWeights }[];
}

/** Información que consume el panel (perfiles, pesos por defecto, versión). */
export function smartEngineInfo(): SmartEngineInfo {
  return {
    engineVersion: ENGINE_VERSION,
    dataVersion: GAME_DATA_VERSION,
    dataSources: GAME_DATA_SOURCES,
    simulationSupported: SIMULATION_SUPPORTED,
    simulationDisabledReason: SIMULATION_DISABLED_REASON,
    statInfo: STAT_INFO,
    maxPerkTier: MAX_PERK_TIER,
    maxLimitedWeapons: MAX_LIMITED_WEAPONS,
    profiles: Object.values(BUILD_PROFILES).map((p) => ({
      name: p.name,
      label: p.label,
      description: p.description,
      weights: p.weights,
    })),
  };
}

/** Etiqueta corta de una opción para logs/auditoría. */
export function describeChoice(choice: {
  type: string;
  label: string;
  weapon?: string | null;
  skill?: string | null;
  pet?: string | null;
}): string {
  const name = choice.weapon ?? choice.skill ?? choice.pet;
  return name ? `${choice.type}:${labelize(name)}` : `${choice.type}:${choice.label}`;
}
