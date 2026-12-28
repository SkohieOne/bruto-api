// Rangos oficiales de My Brute (Zenoo/labrute).
// Fuente verificada: core/src/constants.ts (BruteRankings = [11..0]),
// core/src/brute/getWinsNeededToRankUp.ts y server/src/utils/brute/resetBrute.ts.
//
// - Hay 12 rangos con valor numérico oficial 11 (inicial) … 0 (máximo).
// - Para subir de rango hacen falta victorias en el torneo diario:
//   necesarias = 12 - ranking; en el rango 0 (ascender) = 12 + ascensiones.
// - Al subir de rango el bruto vuelve a nivel 1 (reinicio de nivel), conserva el
//   primer bonus y las recompensas de ascensión, y pierde nivel, destino, XP y
//   victorias de torneo acumuladas para el siguiente ascenso.
// - Un bruto con ascenso pendiente (canRankUpSince) no puede inscribirse en el
//   siguiente torneo diario.
// Lo que no se puede verificar en el DOM queda como unknown; no se inventa.

export const RANK_COUNT = 12;
export const BASE_RANKING = 11;
export const MAX_RANKING = 0;

export interface RankDefinition {
  /** Valor oficial de ranking (11 = inicial, 0 = máximo). */
  ranking: number;
  /** Posición legible en la escalera (1 = inicial, 12 = máximo). */
  position: number;
  label: string;
  /** Victorias necesarias para subir al siguiente rango (sin contar ascensiones). */
  winsNeeded: number;
  isMax: boolean;
}

export function clampRanking(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < MAX_RANKING || value > BASE_RANKING) return null;
  return value;
}

export function rankPosition(ranking: number): number {
  return RANK_COUNT - ranking;
}

export function rankLabel(ranking: number): string {
  const safe = clampRanking(ranking);
  if (safe === null) return 'Rango desconocido';
  return `Rango ${rankPosition(safe)}`;
}

/** Escalera de 12 rangos, del inicial (posición 1) al máximo (posición 12). */
export function rankLadder(): RankDefinition[] {
  const out: RankDefinition[] = [];
  for (let ranking = BASE_RANKING; ranking >= MAX_RANKING; ranking -= 1) {
    out.push({
      ranking,
      position: rankPosition(ranking),
      label: rankLabel(ranking),
      winsNeeded: RANK_COUNT - ranking,
      isMax: ranking === MAX_RANKING,
    });
  }
  return out;
}

/** Fórmula oficial: 12 - ranking; en el rango 0 se suma 1 por cada ascensión. */
export function winsNeededToRankUp(ranking: number, ascensions = 0): number {
  const safe = clampRanking(ranking);
  if (safe === null) return 0;
  const asc = Number.isInteger(ascensions) && ascensions > 0 ? ascensions : 0;
  const base = RANK_COUNT - safe;
  return safe === MAX_RANKING ? base + asc : base;
}

export interface RankProgress {
  ranking: number;
  position: number;
  label: string;
  nextRanking: number | null;
  nextLabel: string | null;
  nextStep: 'rank_up' | 'ascend' | 'none';
  winsNeeded: number;
  /** Victorias de torneo actuales si se conocen; null = unknown. */
  tournamentWins: number | null;
  remaining: number | null;
  ascensions: number | null;
}

export function rankProgress(ranking: number, ascensions: number | null = null, tournamentWins: number | null = null): RankProgress {
  const safe = clampRanking(ranking) ?? BASE_RANKING;
  const isMax = safe === MAX_RANKING;
  const needed = winsNeededToRankUp(safe, ascensions ?? 0);
  const currentWins = typeof tournamentWins === 'number' && tournamentWins >= 0 ? tournamentWins : null;
  return {
    ranking: safe,
    position: rankPosition(safe),
    label: rankLabel(safe),
    nextRanking: isMax ? null : safe - 1,
    nextLabel: isMax ? null : rankLabel(safe - 1),
    nextStep: isMax ? 'ascend' : 'rank_up',
    winsNeeded: needed,
    tournamentWins: currentWins,
    remaining: currentWins === null ? null : Math.max(0, needed - currentWins),
    ascensions,
  };
}

/** Lee el ranking oficial de un texto o atributo de la celda ("Rank 11", "Rango 11"). */
export function parseRankText(text: string): number | null {
  const match = /\b(?:rank(?:ing)?|rango)\s*[:#-]?\s*(\d{1,2})\b/i.exec(text);
  if (!match?.[1]) return null;
  return clampRanking(Number.parseInt(match[1], 10));
}

export interface RankChangeInput {
  previousLevel: number | null;
  nextLevel: number | null;
  previousRank: number | null;
  nextRank: number | null;
  previousAscensions: number | null;
  nextAscensions: number | null;
}

export type RankChangeType = 'rank_up' | 'ascend' | 'level_reset_unknown';

export interface RankChange {
  type: RankChangeType;
  /** true solo si el cambio se pudo verificar con el rango/ascensiones del DOM. */
  verified: boolean;
  previousLevel: number;
  nextLevel: 1;
  previousRank: number | null;
  nextRank: number | null;
  previousAscensions: number | null;
  nextAscensions: number | null;
  reason: string;
}

/**
 * Detecta un ascenso de rango o un reinicio de nivel a 1 tras una subida.
 * Un reinicio de nivel no es un error: si el rango no se puede verificar, se
 * registra como `level_reset_unknown` (unknown explícito, sin inventar rango).
 */
export function detectRankReset(input: RankChangeInput): RankChange | null {
  const { previousLevel, nextLevel, previousRank, nextRank, previousAscensions, nextAscensions } = input;
  if (previousLevel === null || nextLevel === null) return null;
  if (previousLevel < 2 || nextLevel !== 1) return null;
  const prevRank = clampRanking(previousRank);
  const newRank = clampRanking(nextRank);
  const prevAsc = typeof previousAscensions === 'number' ? previousAscensions : null;
  const newAsc = typeof nextAscensions === 'number' ? nextAscensions : null;

  if (prevRank !== null && newRank !== null) {
    if (newRank === prevRank - 1) {
      return {
        type: 'rank_up',
        verified: true,
        previousLevel,
        nextLevel: 1,
        previousRank: prevRank,
        nextRank: newRank,
        previousAscensions: prevAsc,
        nextAscensions: newAsc,
        reason: 'rank_increased_and_level_reset',
      };
    }
    if (prevRank === MAX_RANKING && newRank === MAX_RANKING && prevAsc !== null && newAsc !== null && newAsc === prevAsc + 1) {
      return {
        type: 'ascend',
        verified: true,
        previousLevel,
        nextLevel: 1,
        previousRank: prevRank,
        nextRank: newRank,
        previousAscensions: prevAsc,
        nextAscensions: newAsc,
        reason: 'ascension_increased_and_level_reset',
      };
    }
  }
  return {
    type: 'level_reset_unknown',
    verified: false,
    previousLevel,
    nextLevel: 1,
    previousRank: prevRank,
    nextRank: newRank,
    previousAscensions: prevAsc,
    nextAscensions: newAsc,
    reason: prevRank === null || newRank === null ? 'rank_unknown' : 'rank_unchanged',
  };
}
