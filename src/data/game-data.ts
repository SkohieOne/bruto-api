// Tablas de datos del juego, versionadas y con fuente verificable.
// Fuente principal: repositorio público Zenoo/labrute (core/src/brute/*.ts).
// Solo se incluyen valores numéricos copiados de esas fuentes. Lo que no se
// pudo verificar se deja como "desconocido" y el motor lo trata con seguridad.

export const GAME_DATA_VERSION = 'labrute-2026-12-21';

export const GAME_DATA_SOURCES = [
  'https://github.com/Zenoo/labrute/blob/main/core/src/brute/weapons.ts',
  'https://github.com/Zenoo/labrute/blob/main/core/src/brute/skills.ts',
  'https://github.com/Zenoo/labrute/blob/main/core/src/brute/pets.ts',
  'https://github.com/Zenoo/labrute/blob/main/core/src/brute/getHP.ts',
  'https://github.com/Zenoo/labrute/blob/main/core/src/brute/calculatedBrute.ts',
  'https://github.com/Zenoo/labrute/blob/main/server/src/utils/fight/getDamage.ts',
] as const;

export type WeaponType = 'fast' | 'sharp' | 'heavy' | 'long' | 'thrown' | 'blunt';
export type TierTriple = [number, number, number];

export interface WeaponInfo {
  /** Nombre interno de la API/BD (p. ej. "broadsword"). */
  name: string;
  types: readonly WeaponType[];
  damage: TierTriple;
  tempo: number;
  reach: number;
  /** Valores del tier 1 (se indexan por tier con las triples completas). */
  block: TierTriple;
  evasion: TierTriple;
  disarm: TierTriple;
  combo: TierTriple;
  criticalChance: TierTriple;
  dexterity: TierTriple;
  accuracy: TierTriple;
  reversal: TierTriple;
}

const w = (
  name: string,
  types: string,
  damage: TierTriple,
  tempo: number,
  reach: number,
  block: TierTriple,
  evasion: TierTriple,
  disarm: TierTriple,
  combo: TierTriple,
  criticalChance: TierTriple,
  dexterity: TierTriple,
  accuracy: TierTriple,
  reversal: TierTriple,
): WeaponInfo => ({
  name,
  types: types.split(' ') as WeaponType[],
  damage,
  tempo,
  reach,
  block,
  evasion,
  disarm,
  combo,
  criticalChance,
  dexterity,
  accuracy,
  reversal,
});

const t = (a: number, b: number, c: number): TierTriple => [a, b, c];
const c = (v: number): TierTriple => [v, v, v];

/** Catálogo completo de armas de core/src/brute/weapons.ts (26 armas). */
export const WEAPONS: Readonly<Record<string, WeaponInfo>> = {
  axe: w('axe', 'heavy blunt', t(55, 75, 95), 2.3, 1, c(-0.5), c(-0.4), t(0.1, 0.15, 0.2), c(-0.4), c(0), c(-0.8), t(0.5, 0.6, 0.7), c(-0.2)),
  baton: w('baton', 'long', t(6, 8, 10), 1, 3, t(0.25, 0.3, 0.35), t(0.05, 0.1, 0.15), t(0.25, 0.3, 0.35), t(0.1, 0.15, 0.2), t(0.2, 0.25, 0.3), c(0), c(0), t(0.3, 0.35, 0.4)),
  broadsword: w('broadsword', 'sharp', t(10, 13, 16), 1.2, 1, t(0.15, 0.25, 0.35), c(0), t(0.15, 0.2, 0.25), c(0), t(0.3, 0.35, 0.4), c(0), c(0), t(0.1, 0.15, 0.2)),
  bumps: w('bumps', 'heavy blunt', t(30, 40, 50), 2, 1, c(-0.3), c(-0.3), t(0.1, 0.15, 0.2), t(-0.6, -0.55, -0.5), t(0.2, 0.3, 0.4), t(-0.65, -0.6, -0.55), t(0.3, 0.4, 0.5), c(-0.3)),
  fan: w('fan', 'fast', t(4, 6, 8), 0.28, 0, c(-0.5), t(0.6, 0.65, 0.7), c(-0.5), t(0.45, 0.5, 0.55), c(0), t(0.5, 0.55, 0.6), c(0), t(0.5, 0.55, 0.6)),
  flail: w('flail', 'heavy blunt', t(36, 42, 48), 2.2, 1, c(-0.5), c(-0.3), c(-0.2), t(0.3, 0.35, 0.4), c(-0.2), c(-1.6), t(1.5, 2, 2.5), c(0)),
  fryingPan: w('fryingPan', 'heavy blunt', t(17, 22, 27), 1.2, 1, t(0.4, 0.45, 0.5), c(0), c(0), c(-0.4), c(0), c(0), c(0), c(0)),
  halbard: w('halbard', 'long heavy sharp', t(24, 30, 36), 1.8, 4, c(0), c(0), t(0.1, 0.15, 0.2), t(0.1, 0.15, 0.2), c(0), c(-0.4), c(0), c(0)),
  hatchet: w('hatchet', 'heavy sharp', t(17, 22, 27), 1.5, 1, c(-0.1), c(0), c(0), c(0), t(0.15, 0.25, 0.35), c(0), c(0), c(0)),
  keyboard: w('keyboard', 'fast blunt', t(7, 10, 13), 1, 1, c(0), t(0.1, 0.15, 0.2), c(0), t(0.5, 0.55, 0.6), c(0), t(0.2, 0.3, 0.4), c(0), c(0)),
  knife: w('knife', 'fast sharp', t(7, 10, 13), 0.6, 0, c(0), t(0.1, 0.15, 0.2), c(0), t(0.3, 0.4, 0.5), c(0.25), t(0.5, 0.55, 0.6), c(0), c(0)),
  lance: w('lance', 'long', t(12, 16, 20), 1.2, 3, c(0), c(0), t(0.1, 0.15, 0.2), c(0), t(0.15, 0.25, 0.35), c(0), c(0), c(-0.1)),
  leek: w('leek', 'fast blunt', t(5, 8, 11), 1.1, 1, c(-0.5), c(0), c(0), t(2, 3, 4), c(0), c(-1), t(2, 3, 4), c(1)),
  mammothBone: w('mammothBone', 'heavy blunt', t(14, 18, 22), 1.6, 1, c(0), c(0), t(0.1, 0.15, 0.2), c(-0.1), t(0.15, 0.25, 0.35), c(-0.5), t(0.5, 0.55, 0.6), c(0)),
  morningStar: w('morningStar', 'heavy blunt', t(20, 30, 40), 1.5, 1, c(0), c(-0.1), t(0.1, 0.15, 0.2), c(0), t(0.05, 0.1, 0.15), c(-0.35), t(0.3, 0.4, 0.5), c(0)),
  mug: w('mug', 'fast', t(8, 12, 16), 0.9, 0, c(-0.1), t(0.15, 0.2, 0.25), c(0), t(0.4, 0.5, 0.6), c(0), t(0.3, 0.4, 0.5), c(0), c(0)),
  noodleBowl: w('noodleBowl', 'thrown', t(10, 15, 20), 0.45, 0, c(-0.1), t(0.1, 0.15, 0.2), c(0), t(0.3, 0.4, 0.5), c(0), c(0), c(0), c(0)),
  piopio: w('piopio', 'thrown', t(5, 8, 11), 0.32, 0, c(-0.1), t(0.5, 0.55, 0.6), t(0.5, 0.55, 0.6), c(0), c(0), c(0), c(0), c(0)),
  racquet: w('racquet', 'fast blunt', t(6, 9, 12), 0.8, 1, t(0.2, 0.25, 0.3), t(0.1, 0.15, 0.2), c(0), c(0), c(0), c(0), c(0), t(1, 1.5, 2)),
  sai: w('sai', 'fast', t(8, 12, 16), 0.6, 0, t(0.3, 0.35, 0.4), t(0.1, 0.15, 0.2), t(0.75, 0.8, 0.85), t(0.3, 0.35, 0.4), c(0), t(0.25, 0.35, 0.45), c(0), c(0)),
  scimitar: w('scimitar', 'sharp', t(10, 15, 20), 0.8, 1, t(0.1, 0.15, 0.2), c(0), c(0), t(0.15, 0.25, 0.35), t(0.05, 0.1, 0.15), t(0.2, 0.3, 0.4), c(0), c(0)),
  shuriken: w('shuriken', 'thrown', t(3, 5, 7), 0.12, 0, c(-0.1), t(0.15, 0.2, 0.25), c(-0.5), t(0.3, 0.4, 0.5), c(0), c(0), c(0), c(0)),
  sword: w('sword', 'sharp', t(28, 36, 44), 1.8, 2, c(0), c(-0.2), t(0.1, 0.15, 0.2), c(0), t(0.05, 0.1, 0.15), t(0.1, 0.15, 0.2), c(-0.2), c(0)),
  trident: w('trident', 'long', t(14, 18, 22), 1.4, 3, c(0), c(0), t(0.2, 0.3, 0.4), c(0), t(0.05, 0.1, 0.15), c(0), c(0), t(0.05, 0.1, 0.15)),
  trombone: w('trombone', 'heavy blunt', t(20, 25, 30), 2.5, 2, t(0.2, 0.25, 0.3), c(0), t(0.5, 0.55, 0.6), t(0.3, 0.35, 0.4), c(-0.1), c(-0.3), t(0.2, 0.25, 0.3), c(0)),
  whip: w('whip', 'long', t(10, 15, 20), 1.5, 5, c(-0.2), t(0.3, 0.35, 0.4), t(0.3, 0.35, 0.4), t(0.35, 0.4, 0.45), c(0), t(0.5, 0.55, 0.6), c(-0.2), c(-0.1)),
};

/** Armas con tope de copias distintas (limitedWeapons de weapons.ts). */
export const LIMITED_WEAPONS: readonly string[] = [
  'knife', 'broadsword', 'lance', 'baton', 'trident', 'hatchet',
  'scimitar', 'axe', 'sword', 'fan', 'shuriken', 'bumps',
  'morningStar', 'mammothBone', 'flail', 'whip',
];
/** MAX_LIMITED_WEAPONS = limitedWeapons.length - 3. */
export const MAX_LIMITED_WEAPONS = LIMITED_WEAPONS.length - 3;

export type SkillKind = 'passive' | 'booster' | 'super' | 'talent';

export interface EffectInfo {
  stat: string;
  flat?: TierTriple;
  percent?: TierTriple;
  weaponType?: WeaponType | null;
  opponent?: boolean;
  details?: string;
}

export interface SkillInfo {
  name: string;
  kind: SkillKind;
  /** false cuando el código no asigna un efecto numérico verificable (skills especiales). */
  effectKnown: boolean;
  effects: readonly EffectInfo[];
}

const s = (name: string, kind: SkillKind, effects: EffectInfo[] = []): SkillInfo => ({
  name,
  kind,
  effectKnown: effects.length > 0,
  effects,
});

const pct = (stat: string, percent: TierTriple, extra: Partial<EffectInfo> = {}): EffectInfo => ({ stat, percent, ...extra });
const flatPct = (stat: string, flat: TierTriple, percent: TierTriple): EffectInfo => ({ stat, flat, percent });

/** Catálogo de skills de core/src/brute/skills.ts (SkillModifiers). */
export const SKILLS: Readonly<Record<string, SkillInfo>> = {
  herculeanStrength: s('herculeanStrength', 'booster', [flatPct('strength', t(3, 5, 7), t(0.5, 0.6, 0.7))]),
  felineAgility: s('felineAgility', 'booster', [flatPct('agility', t(3, 5, 7), t(0.5, 0.6, 0.7))]),
  lightningBolt: s('lightningBolt', 'booster', [flatPct('speed', t(3, 5, 7), t(0.5, 0.6, 0.7))]),
  vitality: s('vitality', 'booster', [flatPct('hp', t(18, 30, 42), t(0.5, 0.6, 0.7))]),
  immortality: s('immortality', 'booster', [pct('hp', t(2.5, 3, 3.5)), pct('strength', c(-0.25)), pct('agility', c(-0.25)), pct('speed', c(-0.25))]),
  reconnaissance: s('reconnaissance', 'booster', [pct('speed', t(1.5, 2, 2.5)), pct('criticalDamage', t(0.5, 0.6, 0.7))]),
  deity: s('deity', 'booster', [pct('hp', t(1, 1.25, 1.5)), pct('strength', t(1, 1.25, 1.5)), pct('reversal', t(0.4, 0.5, 0.6)), pct('agility', c(-1)), pct('speed', c(-1)), pct('dexterity', c(-1)), pct('evasion', c(-1))]),
  weaponsMaster: s('weaponsMaster', 'passive', [pct('damage', t(0.5, 0.75, 1), { weaponType: 'sharp' })]),
  martialArts: s('martialArts', 'passive', [pct('damage', t(1, 1.5, 2), { weaponType: null })]),
  sixthSense: s('sixthSense', 'passive', [pct('counter', t(0.1, 0.15, 0.2))]),
  hostility: s('hostility', 'passive', [pct('reversal', t(0.3, 0.35, 0.4))]),
  fistsOfFury: s('fistsOfFury', 'passive', [pct('combo', t(0.2, 0.3, 0.4))]),
  shield: s('shield', 'passive', [pct('block', t(0.45, 0.5, 0.55)), pct('damage', c(-0.25))]),
  armor: s('armor', 'passive', [pct('armor', t(0.25, 0.3, 0.35)), pct('speed', c(-0.15))]),
  toughenedSkin: s('toughenedSkin', 'passive', [pct('armor', t(0.1, 0.15, 0.2))]),
  untouchable: s('untouchable', 'passive', [pct('evasion', t(0.3, 0.4, 0.5))]),
  sabotage: s('sabotage', 'passive', [pct('sabotage', t(0.5, 0.75, 0.9))]),
  shock: s('shock', 'passive', [pct('disarm', t(0.5, 0.6, 0.7))]),
  bodybuilder: s('bodybuilder', 'passive', [pct('hitSpeed', t(0.4, 0.5, 0.6), { weaponType: 'heavy' }), pct('dexterity', t(0.1, 0.15, 0.2), { weaponType: 'heavy' })]),
  relentless: s('relentless', 'passive', [pct('accuracy', t(0.3, 0.4, 0.5))]),
  survival: s('survival', 'passive', [pct('block', t(0.2, 0.3, 0.4), { details: 'atOneHp' }), pct('evasion', t(0.2, 0.3, 0.4), { details: 'atOneHp' })]),
  leadSkeleton: s('leadSkeleton', 'passive', [pct('armor', t(0.15, 0.25, 0.35)), pct('damage', t(-0.15, -0.2, -0.25), { weaponType: 'blunt', opponent: true }), pct('evasion', c(-0.15))]),
  balletShoes: s('balletShoes', 'passive', [pct('evasion', t(0.1, 0.15, 0.2))]),
  determination: s('determination', 'passive'),
  firstStrike: s('firstStrike', 'passive', [{ stat: 'initiative', flat: t(200, 300, 400) }]),
  resistant: s('resistant', 'passive'),
  counterAttack: s('counterAttack', 'passive', [pct('block', t(0.1, 0.15, 0.2)), pct('reversal', t(0.9, 0.95, 0.99), { details: 'afterBlock' })]),
  ironHead: s('ironHead', 'passive'),
  thief: s('thief', 'super'),
  fierceBrute: s('fierceBrute', 'super', [pct('criticalChance', t(0.1, 0.2, 0.3))]),
  tragicPotion: s('tragicPotion', 'super'),
  net: s('net', 'super'),
  bomb: s('bomb', 'super'),
  hammer: s('hammer', 'super'),
  cryOfTheDamned: s('cryOfTheDamned', 'super'),
  hypnosis: s('hypnosis', 'super'),
  flashFlood: s('flashFlood', 'super'),
  tamer: s('tamer', 'super'),
  regeneration: s('regeneration', 'talent', [pct('armor', t(0, 0.02, 0.05))]),
  chef: s('chef', 'talent'),
  spy: s('spy', 'talent'),
  saboteur: s('saboteur', 'talent'),
  backup: s('backup', 'talent'),
  hideaway: s('hideaway', 'talent', [pct('block', t(0.25, 0.3, 0.35), { details: 'againstThrows' })]),
  monk: s('monk', 'talent', [pct('counter', t(0.4, 0.45, 0.5)), { stat: 'initiative', flat: c(-200) }, pct('hitSpeed', c(-1))]),
  vampirism: s('vampirism', 'super'),
  chaining: s('chaining', 'passive', [pct('combo', t(0, 0.1, 0.2))]),
  haste: s('haste', 'super', [pct('criticalChance', t(0.05, 0.1, 0.15))]),
  treat: s('treat', 'super'),
  repulse: s('repulse', 'passive', [pct('deflect', t(0.3, 0.35, 0.4)), pct('criticalChance', t(0.05, 0.1, 0.15))]),
  fastMetabolism: s('fastMetabolism', 'passive', [pct('regeneration', t(0.01, 0.02, 0.03)), pct('hitSpeed', t(-0.5, -0.65, -0.8)), pct('criticalChance', t(-0.05, -0.1, -0.15))]),
  mimic: s('mimic', 'super'),
  stickyHands: s('stickyHands', 'passive', [pct('weaponGrip', t(0.5, 0.6, 0.7))]),
  rewind: s('rewind', 'super'),
  reload: s('reload', 'super'),
};

export interface PetInfo {
  name: string;
  /** Fracción de HP del bruto que se resta (0.1 = −10 %). */
  hpMalus: TierTriple;
  strength: TierTriple;
  agility: TierTriple;
  speed: TierTriple;
  hp: TierTriple;
  damage: TierTriple;
  combo: TierTriple;
  block: TierTriple;
  evasion: TierTriple;
  disarm: TierTriple;
  accuracy: TierTriple;
  initiative: TierTriple;
  counter: TierTriple;
}

const pet = (
  name: string,
  hpMalus: number,
  strength: number,
  agility: number,
  speed: number,
  hp: number,
  damage: number,
  combo: number,
  evasion: number,
  accuracy: number,
  disarm: number,
  initiative: number,
): PetInfo => ({
  name,
  hpMalus: c(hpMalus),
  strength: c(strength),
  agility: c(agility),
  speed: c(speed),
  hp: c(hp),
  damage: c(damage),
  combo: c(combo),
  block: c(0),
  evasion: c(evasion),
  disarm: c(disarm),
  accuracy: c(accuracy),
  initiative: c(initiative),
  counter: c(0),
});

/** Mascotas de core/src/brute/pets.ts (5 mascotas; valores del tier 1, las constantes no varían por tier). */
export const PETS: Readonly<Record<string, PetInfo>> = {
  bear: pet('bear', 0.4, 40, 2, 1, 110, 5, -0.2, 0.1, 0.2, 0.05, 3.6),
  panther: pet('panther', 0.25, 23, 16, 24, 26, 3, 0.7, 0.2, 0, 0, 0.6),
  dog3: pet('dog3', 0.1, 8, 7, 5, 16, 5, 0.3, 0, 0, 0, 0.1),
  dog2: pet('dog2', 0.1, 7, 6, 4, 15, 4, 0.25, 0, 0, 0, 0.1),
  dog1: pet('dog1', 0.1, 6, 5, 3, 14, 3, 0.2, 0, 0, 0, 0.1),
};

/** Estadísticas: efectos verificados en getDamage.ts / calculatedBrute.ts / getHP.ts. */
export const STAT_INFO: Readonly<Record<string, { label: string; effect: string; verified: boolean }>> = {
  strength: {
    label: 'Fuerza',
    effect: 'Daño: base + fuerza × (0,2 + base × 0,05) (getDamage.ts). También suma 10 % de la fuerza al daño de armas arrojadas.',
    verified: true,
  },
  agility: {
    label: 'Agilidad',
    effect: 'Suma un 15 % de la agilidad al daño de armas arrojadas (getDamage.ts). El resto de su efecto en combate no se pudo verificar.',
    verified: true,
  },
  speed: {
    label: 'Velocidad',
    effect: 'La velocidad alimenta la iniciativa y el tempo; la fórmula completa de turnos no se pudo verificar (DESCONOCIDO).',
    verified: false,
  },
  hp: {
    label: 'Vida',
    effect: 'HP máx. = max(1, floor(50 + hpStat × hpModifier + nivel × 2)) (getHP.ts).',
    verified: true,
  },
};

/** Tope de tier de armas/habilidades/mascotas: los arrays de modificadores tienen 3 niveles. */
export const MAX_PERK_TIER = 3;

/** Normaliza nombres de la API ("fryingPan", "Frying Pan", "frying_pan") para buscar en las tablas. */
export function normalizeKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const WEAPON_INDEX = new Map(Object.values(WEAPONS).map((entry) => [normalizeKey(entry.name), entry]));
const SKILL_INDEX = new Map(Object.values(SKILLS).map((entry) => [normalizeKey(entry.name), entry]));
const PET_INDEX = new Map(Object.values(PETS).map((entry) => [normalizeKey(entry.name), entry]));

export function findWeapon(name: string | null | undefined): WeaponInfo | null {
  if (!name) return null;
  const found = WEAPON_INDEX.get(normalizeKey(name));
  if (found) return found;
  // La API puede usar el ID numérico del enum WeaponId; se resuelve por catálogo.
  return null;
}

export function findSkill(name: string | null | undefined): SkillInfo | null {
  if (!name) return null;
  return SKILL_INDEX.get(normalizeKey(name)) ?? null;
}

export function findPet(name: string | null | undefined): PetInfo | null {
  if (!name) return null;
  return PET_INDEX.get(normalizeKey(name)) ?? null;
}

/** Etiqueta legible: "herculeanStrength" → "Herculean Strength". */
export function labelize(name: string): string {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Copia inmutable de las tablas para auditoría/pruebas. */
export const GAME_DATA_SNAPSHOT = {
  version: GAME_DATA_VERSION,
  sources: GAME_DATA_SOURCES,
  statInfo: STAT_INFO,
  maxPerkTier: MAX_PERK_TIER,
  maxLimitedWeapons: MAX_LIMITED_WEAPONS,
  weapons: Object.keys(WEAPONS).length,
  skills: Object.keys(SKILLS).length,
  pets: Object.keys(PETS).length,
} as const;
