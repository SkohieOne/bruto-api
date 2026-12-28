// Formato de combate y motor de reproducción determinista.
// - compactFightFromRaw: convierte la respuesta de GET /api/fight/:id (o una
//   repetición ya guardada) en un registro compacto saneado.
// - buildReplay: reconstruye la secuencia de fotogramas (vida de ambos brutos,
//   acciones, daño) sin estado global; misma entrada => misma salida.
// - Lo no verificado (códigos de acción nuevos, nombres de armas/habilidades,
//   semilla) queda como unknown y el visor degrada a resumen si faltan pasos.

import { z } from 'zod';
import { sanitizeName, sanitizeText } from './events.js';

/**
 * StepType numérico de Zenoo/labrute (core/src/types.ts). Los pasos guardados
 * usan la clave compacta `a` con este número. Ver docs/fight-format.md.
 */
export const STEP_TYPE_NAMES: Readonly<Record<number, string>> = {
  0: 'Saboteur',
  1: 'Leave',
  2: 'Arrive',
  3: 'Trash',
  4: 'Steal',
  5: 'Trap',
  6: 'Heal',
  7: 'Resist',
  8: 'Survive',
  9: 'Hit',
  10: 'FlashFlood',
  11: 'Hammer',
  12: 'Poison',
  13: 'Bomb',
  14: 'Hypnotise',
  15: 'Move',
  16: 'Eat',
  17: 'MoveBack',
  18: 'Equip',
  19: 'AttemptHit',
  20: 'Block',
  21: 'Evade',
  22: 'Sabotage',
  23: 'Disarm',
  24: 'Death',
  25: 'Throw',
  26: 'End',
  27: 'Counter',
  28: 'SkillActivate',
  29: 'SkillExpire',
  30: 'Spy',
  31: 'Vampirism',
  32: 'Haste',
  33: 'Treat',
  34: 'DropShield',
  35: 'Regeneration',
  36: 'Mimic',
  37: 'Reload',
  38: 'Rewind',
};

const FIGHT_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

// ---------------------------------------------------------------------------
// Esquemas compactos (guardados en data/fights/<id>.json)
// ---------------------------------------------------------------------------

export const participantSchema = z.object({
  index: z.number().int().min(0).max(20),
  /** Identificador original del participante (string) o null si no venía. */
  id: z.string().max(80).nullable(),
  name: z.string().min(1).max(60),
  side: z.enum(['L', 'R']),
  type: z.string().max(20),
  isPet: z.boolean(),
  isMain: z.boolean(),
  level: z.number().int().nullable(),
  maxHp: z.number().int().min(0).max(1_000_000).nullable(),
  hp: z.number().int().min(0).max(1_000_000).nullable(),
  /** IDs numéricos de armas/habilidades vistos en el combate (sin catálogo de nombres). */
  weaponIds: z.array(z.string().max(20)).max(30),
  skillIds: z.array(z.string().max(20)).max(50),
});
export type Participant = z.infer<typeof participantSchema>;

export const replayStepSchema = z.object({
  /** Índice original del paso en `steps`. */
  t: z.number().int().min(0),
  /** Código de acción original (`a`) o null si no se reconoció. */
  a: z.number().int().nullable(),
  kind: z.enum(['hit', 'heal', 'move', 'miss', 'block', 'evade', 'death', 'end', 'skill', 'item', 'other', 'unknown']),
  actor: z.string().max(60).nullable(),
  target: z.string().max(60).nullable(),
  amount: z.number().int().nullable(),
  critical: z.boolean(),
  weapon: z.string().max(30).nullable(),
  text: z.string().max(160),
  known: z.boolean(),
});
export type ReplayStep = z.infer<typeof replayStepSchema>;

export const storedFightSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(FIGHT_ID_RE),
  /** Bruto propio (lado L en el sitio: brute1). */
  brute: z.string().min(1).max(60),
  opponent: z.string().max(60).nullable(),
  date: z.string().max(40),
  savedAt: z.string().max(40),
  outcome: z.enum(['win', 'loss', 'unknown']),
  xpWon: z.number().int().nullable(),
  source: z.enum(['site', 'mock', 'fixture']),
  /** Semilla si la respuesta la trae; no verificada en la API actual => null. */
  seed: z.string().max(120).nullable(),
  /** Campos extra de la API que no se usan para renderizar (solo diagnóstico acotado). */
  meta: z.object({ background: z.string().max(60).nullable(), modifiers: z.array(z.string().max(40)).max(20) }).optional(),
  participants: z.array(participantSchema).max(16),
  steps: z.array(replayStepSchema).max(5000),
  summary: z.string().max(500),
  degraded: z.boolean(),
  degradeReason: z.string().max(200).nullable(),
});
export type StoredFight = z.infer<typeof storedFightSchema>;

export type FightSummary = Pick<
  StoredFight,
  'id' | 'brute' | 'opponent' | 'date' | 'outcome' | 'xpWon' | 'source' | 'summary' | 'degraded' | 'degradeReason'
> & { steps: number; hasReplay: boolean };

// ---------------------------------------------------------------------------
// Esquema de entrada (respuesta real de GET /api/fight/:id, flexible)
// ---------------------------------------------------------------------------

const rawFighterSchema = z
  .object({
    id: z.union([z.string().max(120), z.number()]).optional(),
    index: z.number().optional(),
    team: z.string().max(4).optional(),
    master: z.union([z.string().max(120), z.number()]).optional(),
    name: z.string().max(200),
    type: z.string().max(20).optional(),
    level: z.number().optional(),
    maxHp: z.number().optional(),
    hp: z.number().optional(),
    weapons: z.unknown().optional(),
    skills: z.unknown().optional(),
  })
  .passthrough();

export const rawFightSchema = z
  .object({
    id: z.string().min(1).max(120),
    date: z.string().max(60).optional().nullable(),
    steps: z.unknown().optional(),
    fighters: z.unknown().optional(),
    brute1Id: z.string().max(120).optional().nullable(),
    brute2Id: z.string().max(120).optional().nullable(),
    winnerId: z.string().max(120).optional().nullable(),
    loserId: z.string().max(120).optional().nullable(),
    winner: z.string().max(120).optional().nullable(),
    loser: z.string().max(120).optional().nullable(),
    seed: z.union([z.string().max(120), z.number()]).optional(),
    background: z.unknown().optional(),
    modifiers: z.unknown().optional(),
  })
  .passthrough();
export type RawFight = z.infer<typeof rawFightSchema>;

function parseJsonArrayField(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function idKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item)).slice(0, 30);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .filter((key) => key.length > 0 && key.length <= 20 && /^[A-Za-z0-9_-]+$/.test(key))
      .slice(0, 30);
  }
  return [];
}

function toInt(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function fighterKey(fighter: { id?: unknown; index?: unknown }, position: number): string {
  if (fighter.id !== undefined && fighter.id !== null && String(fighter.id).length > 0) return String(fighter.id);
  if (typeof fighter.index === 'number') return String(fighter.index);
  return String(position);
}

export interface CompactMeta {
  brute: string;
  opponent?: string | null;
  outcome?: 'win' | 'loss' | 'unknown';
  xpWon?: number | null;
  source?: 'site' | 'mock' | 'fixture';
  savedAt?: string;
}

interface ParsedFighter extends Participant {
  rawKey: string;
  masterKey: string | null;
  /** Valor de `fighters[].index` si el sitio lo trae: los pasos reales referencian
   *  a los luchadores por ese índice (p. ej. f:1, f:2), no por su UUID. */
  refIndex: number | null;
}

function parseFighters(value: unknown): ParsedFighter[] | null {
  const array = parseJsonArrayField(value);
  if (!array) return null;
  const parsed: ParsedFighter[] = [];
  array.slice(0, 16).forEach((item, position) => {
    const result = rawFighterSchema.safeParse(item);
    if (!result.success) return;
    const f = result.data;
    const type = sanitizeText(f.type ?? 'brute', 20) || 'brute';
    parsed.push({
      index: position,
      id: f.id !== undefined ? String(f.id).slice(0, 80) : null,
      rawKey: fighterKey(f, position),
      masterKey: f.master !== undefined && f.master !== null ? String(f.master) : null,
      refIndex: toInt(f.index),
      name: sanitizeName(f.name) ?? `Bruto ${position + 1}`,
      side: 'L',
      type,
      isPet: type === 'pet',
      isMain: false,
      level: toInt(f.level),
      maxHp: toInt(f.maxHp),
      hp: toInt(f.hp),
      weaponIds: idKeys(f.weapons),
      skillIds: idKeys(f.skills),
    });
  });
  if (parsed.length === 0) return null;

  // Lado: `team` explícito ('L'/'R') o, si falta, maestro → lado del maestro,
  // y si no, primer no-mascota = L, segundo no-mascota = R.
  const teamOf: Record<string, 'L' | 'R'> = {};
  array.slice(0, 16).forEach((item, position) => {
    const team = item && typeof item === 'object' ? (item as { team?: unknown }).team : undefined;
    if (team === 'L' || team === 'R') teamOf[fighterKey(item as { id?: unknown; index?: unknown }, position)] = team;
  });
  const mains = parsed.filter((f) => !f.isPet);
  const fallbackMainSide = new Map<string, 'L' | 'R'>();
  mains.slice(0, 2).forEach((main, i) => fallbackMainSide.set(main.rawKey, i === 0 ? 'L' : 'R'));
  const sideByKey = (fighter: ParsedFighter, depth = 0): 'L' | 'R' => {
    if (teamOf[fighter.rawKey]) return teamOf[fighter.rawKey] as 'L' | 'R';
    if (fighter.masterKey && depth < 3) {
      const master = parsed.find((candidate) => candidate.rawKey === fighter.masterKey);
      if (master) {
        const side = fallbackMainSide.get(master.rawKey) ?? sideByKey(master, depth + 1);
        fallbackMainSide.set(fighter.rawKey, side);
        return side;
      }
    }
    const side = fallbackMainSide.get(fighter.rawKey) ?? 'L';
    fallbackMainSide.set(fighter.rawKey, side);
    return side;
  };
  for (const fighter of parsed) fighter.side = teamOf[fighter.rawKey] ?? sideByKey(fighter);
  // Principales: primera no-mascota de cada lado.
  for (const side of ['L', 'R'] as const) {
    const main = parsed.find((f) => f.side === side && !f.isPet);
    if (main) main.isMain = true;
  }
  return parsed;
}

function actorName(parsed: ParsedFighter[], ref: unknown): string | null {
  if (ref === null || ref === undefined) return null;
  const key = String(ref);
  const found =
    parsed.find((f) => f.rawKey === key) ??
    parsed.find((f) => f.id === key) ??
    // El sitio real referencia por `index` numérico (1, 2…), aunque el `id` sea un UUID.
    parsed.find((f) => f.refIndex !== null && String(f.refIndex) === key);
  if (found) return found.name;
  return null;
}

/** Comprueba si un valor es un objeto de paso válido (clave `a` numérica). */
function compactStep(step: unknown, t: number, parsed: ParsedFighter[]): ReplayStep {
  const baseUnknown: ReplayStep = {
    t,
    a: null,
    kind: 'unknown',
    actor: null,
    target: null,
    amount: null,
    critical: false,
    weapon: null,
    text: `Acción desconocida (#${t + 1})`,
    known: false,
  };
  if (!step || typeof step !== 'object' || Array.isArray(step)) return baseUnknown;
  const s = step as Record<string, unknown>;
  const a = toInt(s.a);
  if (a === null || !(a in STEP_TYPE_NAMES)) {
    return { ...baseUnknown, a };
  }
  const rawActor = s.f ?? s.b;
  const actor = actorName(parsed, rawActor);
  const targetList = Array.isArray(s.t) ? s.t : s.t !== undefined ? [s.t] : [];
  const target = targetList.length > 0 ? actorName(parsed, targetList[0]) : null;
  const weapon = s.w !== undefined && s.w !== null ? `#${String(s.w).slice(0, 12)}` : null;
  const critical = s.c === 1 || s.c === true;
  const name = STEP_TYPE_NAMES[a] ?? 'unknown';

  switch (a) {
    case 9:
    case 10:
    case 11:
    case 12:
    case 32:
    case 31: {
      const labels: Record<number, string> = {
        9: 'Golpea',
        10: 'Golpe de marea',
        11: 'Martillo',
        12: 'Veneno',
        32: 'Golpe veloz',
        31: 'Vampirismo',
      };
      const amountValue = a === 31 ? (toInt(s.d) ?? toInt(s.h)) : toInt(s.d);
      const extra: string[] = [];
      if (amountValue !== null) extra.push(`${amountValue} de daño`);
      if (critical) extra.push('¡crítico!');
      if (a === 31 && toInt(s.h) !== null) extra.push(`cura ${toInt(s.h)}`);
      return {
        t,
        a,
        kind: a === 31 || a === 11 ? 'hit' : 'hit',
        actor,
        target,
        amount: amountValue,
        critical,
        weapon,
        text: sanitizeText(
          `${labels[a] ?? name}${actor ? ` de ${actor}` : ''}${target ? ` a ${target}` : ''}${extra.length > 0 ? ` (${extra.join(', ')})` : ''}`,
          160,
        ),
        known: true,
      };
    }
    case 13: {
      const amounts = s.d && typeof s.d === 'object' ? Object.values(s.d as Record<string, unknown>) : [];
      const total = amounts.reduce<number>((acc, value) => acc + (toInt(value) ?? 0), 0);
      const count = targetList.length;
      return {
        t,
        a,
        kind: 'hit',
        actor,
        target: count > 1 ? `${count} objetivos` : target,
        amount: total > 0 ? total : null,
        critical: false,
        weapon: null,
        text: sanitizeText(
          `Bomba${actor ? ` de ${actor}` : ''}${count > 0 ? ` a ${count} objetivo(s)` : ''}${total > 0 ? ` (${total} de daño)` : ''}`,
          160,
        ),
        known: true,
      };
    }
    case 6:
    case 33:
    case 35:
    case 16: {
      const healed = toInt(s.h);
      const labels: Record<number, string> = { 6: 'Curación', 33: 'Cura a un aliado', 35: 'Regeneración', 16: 'Come' };
      return {
        t,
        a,
        kind: 'heal',
        actor,
        target: a === 6 || a === 35 ? actor : target,
        amount: healed,
        critical: false,
        weapon: null,
        text: sanitizeText(`${labels[a] ?? name}${actor ? ` de ${actor}` : ''}${healed !== null ? ` (+${healed} vida)` : ''}`, 160),
        known: true,
      };
    }
    case 15:
    case 17:
      return {
        t,
        a,
        kind: 'move',
        actor,
        target,
        amount: null,
        critical: false,
        weapon: null,
        text: sanitizeText(`${a === 15 ? 'Se mueve' : 'Retrocede'}${actor ? `: ${actor}` : ''}`, 160),
        known: true,
      };
    case 18:
    case 34:
      return {
        t,
        a,
        kind: 'item',
        actor,
        target: null,
        amount: null,
        critical: false,
        weapon,
        text: sanitizeText(
          a === 18 ? `Equipa arma ${weapon ?? ''}${actor ? ` (${actor})` : ''}` : `Suelta el escudo${actor ? ` (${actor})` : ''}`,
          160,
        ),
        known: true,
      };
    case 19:
    case 25:
      return {
        t,
        a,
        kind: 'miss',
        actor,
        target,
        amount: null,
        critical: false,
        weapon,
        text: sanitizeText(
          `${a === 19 ? 'Intenta golpear' : 'Lanza un arma'}${actor ? `: ${actor}` : ''}${target ? ` → ${target}` : ''}`,
          160,
        ),
        known: true,
      };
    case 20:
      return {
        t,
        a,
        kind: 'block',
        actor,
        target: null,
        amount: null,
        critical: false,
        weapon: null,
        text: sanitizeText(`Bloquea${actor ? `: ${actor}` : ''}`, 160),
        known: true,
      };
    case 21:
      return {
        t,
        a,
        kind: 'evade',
        actor,
        target: null,
        amount: null,
        critical: false,
        weapon: null,
        text: sanitizeText(`Esquiva${actor ? `: ${actor}` : ''}`, 160),
        known: true,
      };
    case 24:
      return {
        t,
        a,
        kind: 'death',
        actor,
        target: actor,
        amount: null,
        critical: false,
        weapon: null,
        text: sanitizeText(`${actor ?? 'Un luchador'} cae`, 160),
        known: true,
      };
    case 26:
      return {
        t,
        a,
        kind: 'end',
        actor: null,
        target: null,
        amount: null,
        critical: false,
        weapon: null,
        text: 'Fin del combate',
        known: true,
      };
    case 28:
    case 29:
    case 14:
      return {
        t,
        a,
        kind: 'skill',
        actor,
        target: targetList.length > 1 ? `${targetList.length} objetivos` : target,
        amount: null,
        critical: false,
        weapon: null,
        text: sanitizeText(
          `${a === 28 ? 'Activa habilidad' : a === 29 ? 'Termina habilidad' : 'Hipnotiza'}${s.s !== undefined ? ` #${String(s.s).slice(0, 10)}` : ''}${actor ? ` (${actor})` : ''}`,
          160,
        ),
        known: true,
      };
    case 0:
    case 1:
    case 2:
    case 3:
    case 4:
    case 5:
    case 7:
    case 8:
    case 22:
    case 23:
    case 27:
    case 30:
    case 36:
    case 37:
    case 38: {
      const labels: Record<number, string> = {
        0: 'Sabotea un arma',
        1: 'Abandona el combate',
        2: 'Llega al combate',
        3: 'Recoge un arma',
        4: 'Roba un arma',
        5: 'Coloca una trampa',
        7: 'Resiste',
        8: 'Sobrevive',
        22: 'Sabotea',
        23: 'Desarma',
        27: 'Contraataca',
        30: 'Espía',
        36: 'Imita una habilidad',
        37: 'Recarga',
        38: 'Rebobina el tiempo',
      };
      const extra = a === 38 && toInt(s.n) !== null ? ` (${toInt(s.n)} pasos)` : '';
      return {
        t,
        a,
        kind: 'other',
        actor,
        target,
        amount: null,
        critical: false,
        weapon,
        text: sanitizeText(`${labels[a] ?? name}${actor ? `: ${actor}` : ''}${extra}`, 160),
        known: true,
      };
    }
    default:
      return { ...baseUnknown, a, actor, target };
  }
}

/** Resumen textual del combate (fallback accesible y modo degradado). */
export function summarizeFight(
  participants: readonly Participant[],
  steps: readonly ReplayStep[],
  outcome: 'win' | 'loss' | 'unknown',
): string {
  const mainL = participants.find((p) => p.side === 'L' && p.isMain) ?? participants.find((p) => p.side === 'L') ?? participants[0];
  const mainR = participants.find((p) => p.side === 'R' && p.isMain) ?? participants.find((p) => p.side === 'R');
  const left = mainL?.name ?? 'Bruto L';
  const right = mainR?.name ?? 'Rival';
  const result = outcome === 'win' ? `Victoria de ${left}` : outcome === 'loss' ? `Victoria de ${right}` : 'Resultado desconocido';
  const knownSteps = steps.filter((s) => s.known).length;
  const hits = steps.filter((s) => s.kind === 'hit').length;
  const damage = steps.reduce((acc, s) => acc + (s.kind === 'hit' && s.amount !== null ? s.amount : 0), 0);
  const unknown = steps.length - knownSteps;
  const parts = [result, `${steps.length} pasos`, `${hits} golpes`, `${damage} de daño`];
  if (unknown > 0) parts.push(`${unknown} acción(es) sin verificar`);
  return sanitizeText(`${left} vs ${right} · ${parts.join(' · ')}`, 480);
}

/** Convierte la respuesta de la API (o un fixture) en el registro compacto guardado. */
export function compactFightFromRaw(input: unknown, meta: CompactMeta): StoredFight {
  const brutos = sanitizeName(meta.brute) ?? 'Bruto';
  const now = new Date().toISOString();
  const parsed = rawFightSchema.safeParse(input);
  if (!parsed.success) {
    return {
      version: 1,
      id: FIGHT_ID_RE.test(String((input as { id?: unknown } | null)?.id ?? '')) ? String((input as { id: string }).id) : 'unknown',
      brute: brutos,
      opponent: sanitizeName(meta.opponent),
      date: now,
      savedAt: meta.savedAt ?? now,
      outcome: meta.outcome ?? 'unknown',
      xpWon: meta.xpWon ?? null,
      source: meta.source ?? 'site',
      seed: null,
      participants: [],
      steps: [],
      summary: sanitizeText(
        `${brutos} vs ${sanitizeName(meta.opponent) ?? 'Rival'} · sin datos de repetición (respuesta no reconocida)`,
        480,
      ),
      degraded: true,
      degradeReason: 'Respuesta del sitio no reconocida',
    };
  }
  const raw = parsed.data;
  const fighters = parseFighters(raw.fighters);
  const rawSteps = parseJsonArrayField(raw.steps);
  const participants: Participant[] = (fighters ?? []).map(
    ({ rawKey: _rawKey, masterKey: _masterKey, refIndex: _refIndex, ...rest }) => rest,
  );
  const steps: ReplayStep[] = rawSteps ? rawSteps.slice(0, 5000).map((step, i) => compactStep(step, i, fighters ?? [])) : [];

  const mainL = participants.find((p) => p.side === 'L' && p.isMain);
  const mainR = participants.find((p) => p.side === 'R' && p.isMain);
  let outcome: 'win' | 'loss' | 'unknown' = meta.outcome ?? 'unknown';
  if (!meta.outcome) {
    const endStep = steps.find((s) => s.kind === 'end');
    if (endStep && rawSteps) {
      const endRaw = rawSteps[endStep.t] as { w?: unknown } | undefined;
      const winnerName = actorName(fighters ?? [], endRaw?.w);
      if (winnerName && mainL && winnerName === mainL.name) outcome = 'win';
      else if (winnerName && mainR && winnerName === mainR.name) outcome = 'loss';
    }
    if (outcome === 'unknown') {
      const winnerRef = raw.winnerId ?? raw.winner ?? null;
      if (winnerRef !== null && mainL) {
        const key = String(winnerRef);
        if (key === mainL.id || key.toLowerCase() === mainL.name.toLowerCase()) outcome = 'win';
        else if (mainR && (key === mainR.id || key.toLowerCase() === mainR.name.toLowerCase())) outcome = 'loss';
      }
    }
    if (outcome === 'unknown' && raw.brute1Id && raw.winnerId) outcome = raw.winnerId === raw.brute1Id ? 'win' : 'loss';
  }

  let degraded = false;
  let degradeReason: string | null = null;
  if (!rawSteps || rawSteps.length === 0) {
    degraded = true;
    degradeReason = 'La respuesta no trae pasos (steps) utilizables';
  } else if (participants.length === 0) {
    degraded = true;
    degradeReason = 'La respuesta no trae luchadores (fighters) utilizables';
  }

  const seed = raw.seed !== undefined && raw.seed !== null ? String(raw.seed).slice(0, 120) : null;
  const background = typeof raw.background === 'string' ? sanitizeText(raw.background, 60) || null : null;
  const modifiers = Array.isArray(raw.modifiers)
    ? raw.modifiers
        .map((value) => (typeof value === 'string' ? sanitizeText(value, 40) : ''))
        .filter((value) => value.length > 0)
        .slice(0, 20)
    : [];

  const opponent =
    sanitizeName(meta.opponent) ?? mainR?.name ?? sanitizeName(typeof raw.winner === 'string' && outcome === 'loss' ? raw.winner : null);
  const date = typeof raw.date === 'string' && raw.date.length > 0 ? sanitizeText(raw.date, 40) : now;

  return {
    version: 1,
    id: raw.id,
    brute: brutos,
    opponent,
    date,
    savedAt: meta.savedAt ?? now,
    outcome,
    xpWon: meta.xpWon ?? null,
    source: meta.source ?? 'site',
    seed,
    ...(background || modifiers.length > 0 ? { meta: { background, modifiers } } : {}),
    participants,
    steps,
    summary: summarizeFight(participants, steps, outcome),
    degraded,
    degradeReason,
  };
}

// ---------------------------------------------------------------------------
// Motor de reproducción determinista
// ---------------------------------------------------------------------------

export interface ReplayFighter {
  side: 'L' | 'R';
  name: string;
  level: number | null;
  maxHp: number;
  hp: number;
  weaponIds: string[];
  skillIds: string[];
}

export interface ReplayFrame {
  /** Índice original del paso. */
  t: number;
  kind: ReplayStep['kind'];
  text: string;
  actorSide: 'L' | 'R' | null;
  actor: string | null;
  targetSide: 'L' | 'R' | null;
  target: string | null;
  amount: number | null;
  critical: boolean;
  weapon: string | null;
  /** Vida de los brutos principales tras el paso [L, R]. */
  hpL: number;
  hpR: number;
  /** Posición lógica de cada lado en el campo [0..1], solo para animación. */
  posL: number;
  posR: number;
  /** Solo en kind='end': ganador. */
  winner: 'L' | 'R' | null;
  known: boolean;
}

export interface ReplayView {
  id: string;
  brute: string;
  opponent: string | null;
  outcome: 'win' | 'loss' | 'unknown';
  xpWon: number | null;
  summary: string;
  degraded: boolean;
  degradeReason: string | null;
  fighters: [ReplayFighter, ReplayFighter];
  frames: ReplayFrame[];
  winner: 'L' | 'R' | null;
  durationMs: number;
}

const BASE_FRAME_MS = 900;

/** Reconstruye la repetición completa. Determinista: misma entrada, misma salida. */
export function buildReplay(fight: StoredFight): ReplayView {
  const main = (side: 'L' | 'R'): Participant | undefined =>
    fight.participants.find((p) => p.side === side && p.isMain) ??
    fight.participants.find((p) => p.side === side && !p.isPet) ??
    fight.participants.find((p) => p.side === side);
  const mainL = main('L');
  const mainR = main('R');
  const initial = (p: Participant | undefined, fallbackName: string): ReplayFighter => {
    const maxHp = Math.max(1, p?.maxHp ?? p?.hp ?? 100);
    return {
      side: p?.side ?? 'L',
      name: p?.name ?? fallbackName,
      level: p?.level ?? null,
      maxHp,
      hp: Math.min(maxHp, Math.max(0, p?.hp ?? maxHp)),
      weaponIds: p?.weaponIds ?? [],
      skillIds: p?.skillIds ?? [],
    };
  };
  const left = { ...initial(mainL, fight.brute), side: 'L' as const, name: mainL?.name ?? fight.brute };
  const right = { ...initial(mainR, fight.opponent ?? 'Rival'), side: 'R' as const, name: mainR?.name ?? fight.opponent ?? 'Rival' };
  const initialL = left.hp;
  const initialR = right.hp;

  const sideByName = new Map<string, 'L' | 'R'>();
  const sideByIndex = new Map<number, 'L' | 'R'>();
  for (const p of fight.participants) {
    sideByName.set(p.name.toLowerCase(), p.side);
    sideByIndex.set(p.index, p.side);
  }
  const actorSide = (step: ReplayStep): 'L' | 'R' | null => {
    if (step.actor) {
      const byIndex = step.actor.startsWith('#') ? step.actor.slice(1) : null;
      if (byIndex !== null) {
        const side = sideByIndex.get(toInt(byIndex) ?? -1);
        if (side) return side;
      }
      const exact = step.actor;
      for (const p of fight.participants) {
        if (p.name === exact) return p.side;
      }
      return sideByName.get(exact.toLowerCase()) ?? null;
    }
    return null;
  };
  let posL = 0.28;
  let posR = 0.72;
  const frames: ReplayFrame[] = [];

  for (const step of [...fight.steps].sort((a, b) => a.t - b.t)) {
    const aSide = actorSide(step);
    // El golpe va al lado contrario al actor; la curación, al propio lado.
    // (El objetivo concreto de mascotas queda en el texto del paso.)
    let targetSide: 'L' | 'R' | null = null;
    if (step.kind === 'hit' || step.kind === 'miss') {
      targetSide = aSide === 'L' ? 'R' : aSide === 'R' ? 'L' : null;
    } else if (step.kind === 'heal') {
      targetSide = aSide;
    }
    let amount = step.amount;
    if (step.kind === 'hit' && aSide !== null) {
      if (targetSide === 'R') right.hp = Math.max(0, right.hp - (amount ?? 0));
      else if (targetSide === 'L') left.hp = Math.max(0, left.hp - (amount ?? 0));
    } else if (step.kind === 'heal' && aSide !== null && amount !== null) {
      const fighter = aSide === 'L' ? left : right;
      const before = fighter.hp;
      fighter.hp = Math.min(fighter.maxHp, fighter.hp + amount);
      amount = fighter.hp - before;
    } else if (step.kind === 'death' && aSide !== null) {
      if (aSide === 'L') left.hp = 0;
      else right.hp = 0;
    } else if (step.kind === 'move' && aSide !== null) {
      // Avance/retroceso visual suave del actor hacia el rival.
      const forward = /^Se mueve/.test(step.text);
      if (aSide === 'L') posL = forward ? 0.4 : 0.28;
      else posR = forward ? 0.6 : 0.72;
    }
    let winner: 'L' | 'R' | null = null;
    if (step.kind === 'end') {
      // El ganador se decide por vida restante; si empatan, por el resultado.
      if (left.hp > right.hp) winner = 'L';
      else if (right.hp > left.hp) winner = 'R';
      else if (fight.outcome === 'win') winner = 'L';
      else if (fight.outcome === 'loss') winner = 'R';
    }
    frames.push({
      t: step.t,
      kind: step.kind,
      text: step.text,
      actorSide: aSide,
      actor: step.actor,
      targetSide,
      target: step.target,
      amount,
      critical: step.critical,
      weapon: step.weapon,
      hpL: left.hp,
      hpR: right.hp,
      posL,
      posR,
      winner,
      known: step.known,
    });
  }

  // Si no hubo paso End, se infiere el ganador: por vida solo si hubo pasos que la
  // modifiquen (golpes/curaciones/K.O.); si no, manda el resultado del combate.
  let winner: 'L' | 'R' | null = frames.find((f) => f.kind === 'end' && f.winner)?.winner ?? null;
  if (!winner) {
    const hasHpSteps = frames.some((f) => f.kind === 'hit' || f.kind === 'heal' || f.kind === 'death');
    if (hasHpSteps && left.hp > right.hp) winner = 'L';
    else if (hasHpSteps && right.hp > left.hp) winner = 'R';
    else if (fight.outcome === 'win') winner = 'L';
    else if (fight.outcome === 'loss') winner = 'R';
  }
  if (frames.length === 0) {
    frames.push({
      t: 0,
      kind: 'other',
      text: fight.degradeReason ?? 'Sin pasos para reproducir',
      actorSide: null,
      actor: null,
      targetSide: null,
      target: null,
      amount: null,
      critical: false,
      weapon: null,
      hpL: initialL,
      hpR: initialR,
      posL,
      posR,
      winner: null,
      known: false,
    });
  }

  return {
    id: fight.id,
    brute: fight.brute,
    opponent: fight.opponent,
    outcome: fight.outcome,
    xpWon: fight.xpWon,
    summary: fight.summary,
    degraded: fight.degraded,
    degradeReason: fight.degradeReason,
    fighters: [left, right],
    frames,
    winner,
    durationMs: frames.length * BASE_FRAME_MS,
  };
}

/** Valida un registro guardado y devuelve la vista de reproducción (o null). */
export function replayFromStored(input: unknown): ReplayView | null {
  const parsed = storedFightSchema.safeParse(input);
  if (!parsed.success) return null;
  return buildReplay(parsed.data);
}

export function toFightSummary(fight: StoredFight): FightSummary {
  return {
    id: fight.id,
    brute: fight.brute,
    opponent: fight.opponent,
    date: fight.date,
    outcome: fight.outcome,
    xpWon: fight.xpWon,
    source: fight.source,
    summary: fight.summary,
    degraded: fight.degraded,
    degradeReason: fight.degradeReason,
    steps: fight.steps.length,
    hasReplay: fight.steps.length > 0 || fight.participants.length > 0,
  };
}
