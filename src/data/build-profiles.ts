// Perfiles de build y pesos del motor "smart". Validados con Zod.
// Los pesos son multiplicadores de cada componente de la puntuación (0 = ignorar).
// statWeights pondera cuánto vale un punto de cada estadística para ese perfil.

import { z } from 'zod';

export const BUILD_PROFILE_NAMES = ['balanced', 'glass_cannon', 'tank', 'speed', 'custom'] as const;
export type BuildProfileName = (typeof BUILD_PROFILE_NAMES)[number];

export const smartWeightsSchema = z.object({
  effect: z.number().min(0).max(5),
  synergy: z.number().min(0).max(5),
  diminishing: z.number().min(0).max(5),
  phase: z.number().min(0).max(5),
  risk: z.number().min(0).max(5),
  statWeights: z.object({
    strength: z.number().min(0).max(5),
    agility: z.number().min(0).max(5),
    speed: z.number().min(0).max(5),
    hp: z.number().min(0).max(5),
  }),
  targetLevel: z.number().int().min(1).max(1000).nullable(),
});
export type SmartWeights = z.infer<typeof smartWeightsSchema>;

/** Pesos editables por el usuario (cualquier subconjunto de SmartWeights). */
export const smartWeightsPatchSchema = smartWeightsSchema.partial().extend({
  statWeights: smartWeightsSchema.shape.statWeights.partial().optional(),
});
export type SmartWeightsPatch = z.infer<typeof smartWeightsPatchSchema>;

export const buildProfileNameSchema = z.enum(BUILD_PROFILE_NAMES);

export interface BuildProfileDefinition {
  name: BuildProfileName;
  label: string;
  description: string;
  weights: SmartWeights;
}

const profile = (
  name: BuildProfileName,
  label: string,
  description: string,
  effect: number,
  synergy: number,
  diminishing: number,
  phase: number,
  risk: number,
  stats: [number, number, number, number],
  targetLevel: number | null = null,
): BuildProfileDefinition => ({
  name,
  label,
  description,
  weights: {
    effect,
    synergy,
    diminishing,
    phase,
    risk,
    statWeights: { strength: stats[0], agility: stats[1], speed: stats[2], hp: stats[3] },
    targetLevel,
  },
});

export const BUILD_PROFILES: Readonly<Record<BuildProfileName, BuildProfileDefinition>> = {
  balanced: profile('balanced', 'Equilibrado', 'Reparte valor entre daño, supervivencia y sinergias.', 1, 1.05, 1, 1, 1, [1.1, 1, 0.95, 0.9]),
  glass_cannon: profile('glass_cannon', 'Cañón de cristal', 'Prioriza fuerza y velocidad; castiga poco el riesgo de vida.', 1.1, 1, 0.95, 1, 0.6, [1.5, 1.1, 1.1, 0.45]),
  tank: profile('tank', 'Tanque', 'Prioriza vida y defensas; valora sinergias defensivas.', 1, 1.1, 1, 1, 0.8, [0.85, 0.8, 0.8, 1.5]),
  speed: profile('speed', 'Velocidad', 'Prioriza agilidad, velocidad e iniciativa.', 1.05, 1.1, 1, 1, 1, [0.95, 1.25, 1.5, 0.8]),
  custom: profile('custom', 'Personalizado', 'Usa los pesos guardados para este bruto (si no hay, los de equilibrado).', 1, 1.05, 1, 1, 1, [1.1, 1, 0.95, 0.9]),
};

export const BUILD_PROFILE_LIST: readonly BuildProfileDefinition[] = BUILD_PROFILE_NAMES.map((name) => BUILD_PROFILES[name]);

/** Valida y completa un objeto de pesos editables con los valores por defecto del perfil. */
export function resolveSmartWeights(profileName: BuildProfileName, stored: unknown): SmartWeights {
  const defaults = BUILD_PROFILES[profileName].weights;
  if (stored === null || stored === undefined) return structuredClone(defaults);
  const parsed = smartWeightsSchema.safeParse(stored);
  if (parsed.success) return parsed.data;
  // Dato guardado incompleto o inválido: se completan los huecos con los del perfil.
  const patch = smartWeightsPatchSchema.safeParse(stored);
  if (!patch.success) return structuredClone(defaults);
  const p = patch.data;
  return {
    effect: p.effect ?? defaults.effect,
    synergy: p.synergy ?? defaults.synergy,
    diminishing: p.diminishing ?? defaults.diminishing,
    phase: p.phase ?? defaults.phase,
    risk: p.risk ?? defaults.risk,
    statWeights: {
      strength: p.statWeights?.strength ?? defaults.statWeights.strength,
      agility: p.statWeights?.agility ?? defaults.statWeights.agility,
      speed: p.statWeights?.speed ?? defaults.statWeights.speed,
      hp: p.statWeights?.hp ?? defaults.statWeights.hp,
    },
    targetLevel: p.targetLevel === undefined ? defaults.targetLevel : p.targetLevel,
  };
}
