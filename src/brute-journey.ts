// Presentación de rango y torneos en la ficha del bruto (datos derivados, sin inventar).
// Todo lo que no se puede verificar queda en null / estado «unknown» y la UI lo indica.
// Reglas verificadas en docs/ranks.md y docs/tournaments.md.
import { RANK_COUNT, rankLabel, rankPosition, rankProgress, type RankProgress } from './ranks.js';
import {
  roundBreakdown,
  tournamentStreak,
  type RoundStat,
  type TournamentResultRecord,
  type TournamentTypeName,
} from './tournaments.js';

export interface RankChangeLite {
  at: string;
  date?: string;
  type: 'rank_up' | 'ascend' | 'level_reset_unknown';
  verified: boolean;
  previousLevel: number | null;
  newLevel: number | null;
  previousRank: number | null;
  newRank: number | null;
  previousAscensions: number | null;
  newAscensions: number | null;
  reason?: string | null;
}

export interface LevelUpLite {
  at: string;
  previousLevel: number | null;
  newLevel: number | null;
  status?: string;
  choiceLabel?: string | null;
  choiceType?: string | null;
  choiceCategory?: string | null;
  strategy?: string | null;
  recommendationOnly?: boolean | null;
  engineVersion?: string | null;
  reason?: string | null;
}

export type RankTierKey = 'bronze' | 'silver' | 'gold' | 'legend';

export interface RankTier {
  key: RankTierKey;
  label: string;
  icon: string;
  /** Color propio de la categoría (tokens CSS: --rank-bronze, etc.). */
  tone: string;
}

/** Categoría visual del rango (posición 1..12): no inventa nombres oficiales. */
export function rankTier(position: number): RankTier {
  const pos = Math.max(1, Math.min(RANK_COUNT, Math.round(position)));
  if (pos <= 3) return { key: 'bronze', label: 'Bronce', icon: 'shield', tone: 'rank-bronze' };
  if (pos <= 6) return { key: 'silver', label: 'Plata', icon: 'medal', tone: 'rank-silver' };
  if (pos <= 9) return { key: 'gold', label: 'Oro', icon: 'medal', tone: 'rank-gold' };
  return { key: 'legend', label: 'Leyenda', icon: 'crown', tone: 'rank-legend' };
}

/** Frase del requisito para subir de rango. */
export function rankRequirementText(ranking: number, ascensions: number | null, isMax = ranking === 0): string {
  const needed = Math.max(1, RANK_COUNT - ranking + (isMax ? (ascensions ?? 0) : 0));
  if (isMax) {
    return needed === 1
      ? 'Gana 1 torneo diario para la siguiente ascensión.'
      : `Gana ${needed} torneos diarios para la siguiente ascensión.`;
  }
  return needed === 1 ? 'Gana un torneo para ascender.' : `Gana ${needed} torneos para ascender.`;
}

export interface VerifiedWinsInfo {
  /** Victorias de torneo diario verificadas desde el último ascenso; null = unknown. */
  wins: number | null;
  source: 'history' | 'unknown';
  /** Fecha ISO (YYYY-MM-DD) desde la que se cuentan, o null si se cuenta todo el historial. */
  since: string | null;
  /** Si se leyó el historial de torneos alguna vez. */
  historyRead: boolean;
}

/**
 * Victorias de torneo diario verificadas que cuentan para el rango actual.
 * Solo cuenta torneos diarios ganados (outcome winner, verified) desde la fecha del
 * último ascenso verificado. Si el historial no se ha leído, queda unknown.
 */
export function verifiedTournamentWins(
  records: readonly TournamentResultRecord[],
  rankChanges: readonly RankChangeLite[],
  historyRead: boolean,
): VerifiedWinsInfo {
  if (!historyRead) return { wins: null, source: 'unknown', since: null, historyRead: false };
  const lastChange = [...rankChanges]
    .filter((c) => c.verified && (c.type === 'rank_up' || c.type === 'ascend'))
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(-1);
  const since = lastChange ? (lastChange.date || lastChange.at).slice(0, 10) : null;
  const winners = records.filter(
    (r) =>
      r.type === 'daily' &&
      r.verified &&
      r.outcome === 'winner' &&
      (!since || r.date.slice(0, 10) >= since),
  );
  return { wins: winners.length, source: 'history', since, historyRead: true };
}

export interface RankProgressView extends RankProgress {
  tier: RankTier;
  requirement: string;
  winsVerified: number | null;
  winsSource: 'history' | 'unknown';
  winsSince: string | null;
  historyRead: boolean;
  /** Valores para la barra de progreso (0..needed); null = unknown. */
  barValue: number | null;
  barMax: number;
}

export function buildRankProgress(
  ranking: number,
  ascensions: number | null,
  records: readonly TournamentResultRecord[],
  rankChanges: readonly RankChangeLite[],
  historyRead: boolean,
): RankProgressView {
  const info = verifiedTournamentWins(records, rankChanges, historyRead);
  const base = rankProgress(ranking, ascensions, info.wins);
  const tier = rankTier(base.position);
  return {
    ...base,
    tier,
    requirement: rankRequirementText(ranking, ascensions, ranking === 0),
    winsVerified: info.wins,
    winsSource: info.source,
    winsSince: info.since,
    historyRead: info.historyRead,
    barValue: info.wins === null ? null : Math.min(base.winsNeeded, info.wins),
    barMax: Math.max(1, base.winsNeeded),
  };
}

export type TodayTournamentState = 'not_registered' | 'registered' | 'in_progress' | 'finished' | 'unavailable' | 'unread';

export interface TodayTournamentView {
  state: TodayTournamentState;
  label: string;
  detail: string;
  tone: 'neutral' | 'info' | 'success' | 'warning';
  /** Solo true si la celda mostró el aviso de inscripción, no hay inscripción futura y el bruto no está excluido. */
  canRegister: boolean;
  type: TournamentTypeName | null;
  date: string | null;
  registeredAt: string | null;
  nextDate: string | null;
  roundReached: number | null;
  place: number | null;
  outcome: 'winner' | 'eliminated' | 'unknown' | null;
}

const TYPE_LABEL_ES: Record<string, string> = {
  daily: 'Diario',
  global: 'Global',
  unlimited_global: 'Global ilimitado',
  battle_royale: 'Battle Royale',
  unknown: 'Tipo desconocido',
};

export function tournamentTypeLabel(type: string | null | undefined): string {
  return TYPE_LABEL_ES[String(type ?? 'unknown')] ?? String(type ?? 'Desconocido');
}

function hhmm(iso: string | null): string | null {
  if (!iso) return null;
  const match = /T(\d{2}:\d{2})/.exec(iso);
  return match?.[1] ?? null;
}

function finishedLabel(rec: TournamentResultRecord): string {
  if (rec.outcome === 'winner') return 'Finalizado · campeón';
  const parts: string[] = [];
  if (rec.roundReached !== null) parts.push(`ronda ${rec.roundReached}`);
  if (rec.place !== null) parts.push(`puesto #${rec.place}`);
  return parts.length ? `Finalizado · ${parts.join(' · ')}` : 'Finalizado';
}

/**
 * Estado del torneo de hoy del bruto a partir de lo registrado y del último aviso
 * leído en la celda (`prompt`: true = puede inscribirse, false = sin aviso, null = sin leer).
 */
export function tournamentToday(input: {
  records: readonly TournamentResultRecord[];
  prompt: boolean | null;
  todayUtc: string;
  excluded?: boolean;
  historyRead?: boolean;
}): TodayTournamentView {
  const { records, prompt, todayUtc, excluded = false } = input;
  const base: TodayTournamentView = {
    state: 'unread',
    label: 'Sin leer todavía',
    detail: 'Sincroniza el bruto para leer el estado del torneo.',
    tone: 'neutral',
    canRegister: false,
    type: null,
    date: null,
    registeredAt: null,
    nextDate: null,
    roundReached: null,
    place: null,
    outcome: null,
  };
  const completedToday = records
    .filter((r) => r.date === todayUtc && r.status === 'completed' && (r.outcome === 'winner' || r.outcome === 'eliminated'))
    .sort((a, b) => Number(b.verified) - Number(a.verified))[0];
  if (completedToday) {
    return {
      ...base,
      state: 'finished',
      label: finishedLabel(completedToday),
      detail: `Torneo ${tournamentTypeLabel(completedToday.type).toLowerCase()} del ${completedToday.date}${completedToday.verified ? '' : ' · datos sin verificar'}.`,
      tone: completedToday.outcome === 'winner' ? 'success' : 'neutral',
      type: completedToday.type,
      date: completedToday.date,
      roundReached: completedToday.roundReached,
      place: completedToday.place,
      outcome: completedToday.outcome,
    };
  }
  const registrations = records
    .filter((r) => r.status === 'registered')
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.registeredAt ?? '').localeCompare(String(a.registeredAt ?? '')));
  const inProgress = registrations.find((r) => r.date <= todayUtc);
  if (inProgress) {
    return {
      ...base,
      state: 'in_progress',
      label: 'En curso',
      detail: `Inscrito para el torneo del ${inProgress.date}${hhmm(inProgress.registeredAt) ? ` a las ${hhmm(inProgress.registeredAt)}` : ''} · pendiente de resultado.`,
      tone: 'info',
      type: inProgress.type,
      date: inProgress.date,
      registeredAt: inProgress.registeredAt,
      nextDate: inProgress.date,
    };
  }
  const upcoming = registrations.find((r) => r.date > todayUtc);
  if (upcoming) {
    const time = hhmm(upcoming.registeredAt);
    return {
      ...base,
      state: 'registered',
      label: time ? `Inscrito · ${time}` : 'Inscrito',
      detail: `Inscripción para el torneo del ${upcoming.date}${upcoming.registeredAt ? ` (registrada el ${upcoming.registeredAt.slice(0, 10)})` : ''}.`,
      tone: 'success',
      type: upcoming.type,
      date: upcoming.date,
      registeredAt: upcoming.registeredAt,
      nextDate: upcoming.date,
    };
  }
  if (prompt === true) {
    return {
      ...base,
      state: 'not_registered',
      label: 'No inscrito',
      detail: excluded
        ? 'El bruto está excluido: el bot no se inscribirá.'
        : 'La celda muestra el aviso de inscripción para el próximo torneo diario.',
      tone: 'warning',
      canRegister: !excluded,
      type: 'daily',
      date: todayUtc,
    };
  }
  if (prompt === false) {
    return {
      ...base,
      state: 'unavailable',
      label: 'No disponible',
      detail: 'La celda no mostró el aviso de inscripción (puede haber un ascenso pendiente o el torneo no estar disponible).',
      tone: 'neutral',
    };
  }
  return base;
}

export interface TournamentSummaryView {
  played: number;
  verified: number;
  dailyPlayed: number;
  dailyWon: number;
  titles: number;
  losses: number;
  successRate: number | null;
  bestPlace: number | null;
  bestRound: number | null;
  rewardGold: number;
  rewardXp: number;
  rewardGoldKnown: boolean;
  rewardXpKnown: boolean;
  streak: { outcome: 'winner' | 'eliminated' | null; count: number };
  rounds: RoundStat[];
  lastReadAt: string | null;
  historyRead: boolean;
}

export function buildTournamentSummary(
  records: readonly TournamentResultRecord[],
  historyRead: boolean,
  lastReadAt: string | null,
): TournamentSummaryView {
  const results = records.filter((r) => r.outcome === 'winner' || r.outcome === 'eliminated');
  const verified = results.filter((r) => r.verified);
  const won = verified.filter((r) => r.outcome === 'winner');
  const places = verified.map((r) => r.place).filter((p): p is number => typeof p === 'number');
  const roundsKnown = verified.map((r) => r.roundReached).filter((n): n is number => typeof n === 'number');
  const rewardGold = verified.reduce((acc, r) => acc + (r.rewardGold ?? 0), 0);
  const rewardXp = verified.reduce((acc, r) => acc + (r.rewardXp ?? 0), 0);
  const dailyVerified = verified.filter((r) => r.type === 'daily');
  return {
    played: results.length,
    verified: verified.length,
    dailyPlayed: dailyVerified.length,
    dailyWon: dailyVerified.filter((r) => r.outcome === 'winner').length,
    titles: won.length,
    losses: verified.filter((r) => r.outcome === 'eliminated').length,
    successRate: verified.length > 0 ? won.length / verified.length : null,
    bestPlace: places.length > 0 ? Math.min(...places) : null,
    // 0 victorias = eliminado en la primera ronda: no es una «mejor ronda» útil.
    bestRound: roundsKnown.some((n) => n > 0) ? Math.max(...roundsKnown.filter((n) => n > 0)) : null,
    rewardGold,
    rewardXp,
    rewardGoldKnown: verified.some((r) => r.rewardGold !== null),
    rewardXpKnown: verified.some((r) => r.rewardXp !== null),
    streak: tournamentStreak(records),
    rounds: roundBreakdown(records),
    lastReadAt: lastReadAt ?? null,
    historyRead,
  };
}

export interface RankAtInstant {
  before: number | null;
  after: number | null;
}

/**
 * Rango antes/después de una fecha (YYYY-MM-DD) según `rankHistory` verificado.
 * Mismo día de un ascenso: antes = previousRank, después = newRank.
 * Sin historial de ascensos: el rango actual si se conoce; si no, unknown (null).
 */
export function rankAtDate(
  rankChanges: readonly RankChangeLite[],
  currentRank: number | null,
  date: string,
): RankAtInstant {
  const day = date.slice(0, 10);
  const changes = [...rankChanges]
    .filter((c) => c.verified && (c.type === 'rank_up' || c.type === 'ascend'))
    .sort((a, b) => a.at.localeCompare(b.at));
  if (changes.length === 0) return { before: currentRank, after: currentRank };
  const sameDay = changes.filter((c) => (c.date || c.at).slice(0, 10) === day);
  if (sameDay.length > 0) {
    const first = sameDay[0]!;
    const last = sameDay[sameDay.length - 1]!;
    return { before: first.previousRank, after: last.newRank };
  }
  const prior = changes.filter((c) => (c.date || c.at).slice(0, 10) < day);
  if (prior.length > 0) {
    const rank = prior[prior.length - 1]!.newRank;
    return { before: rank, after: rank };
  }
  const next = changes[0]!;
  return { before: next.previousRank, after: next.previousRank };
}

export interface TournamentHistoryRow extends TournamentResultRecord {
  rankBefore: number | null;
  rankAfter: number | null;
  rankBeforeLabel: string | null;
  rankAfterLabel: string | null;
}

function rankLabelOrNull(ranking: number | null): string | null {
  return ranking === null ? null : rankLabel(ranking);
}

/** Historial de torneos completados con rango antes/después derivado de rankHistory. */
export function decorateTournamentHistory(
  records: readonly TournamentResultRecord[],
  currentRank: number | null,
  rankChanges: readonly RankChangeLite[],
): TournamentHistoryRow[] {
  return records
    .filter((r) => r.outcome === 'winner' || r.outcome === 'eliminated')
    .sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type))
    .map((r) => {
      const { before, after } = rankAtDate(rankChanges, currentRank, r.date);
      return {
        ...r,
        rankBefore: before,
        rankAfter: after,
        rankBeforeLabel: rankLabelOrNull(before),
        rankAfterLabel: rankLabelOrNull(after),
      };
    });
}

export type JourneyKind = 'rank_up' | 'ascend' | 'level_reset' | 'level_up' | 'tournament';

export interface JourneyEntry {
  id: string;
  at: string;
  date: string;
  kind: JourneyKind;
  title: string;
  detail: string;
  tone: 'success' | 'info' | 'warning' | 'neutral';
  verified: boolean | null;
}

/**
 * Línea de tiempo unificada del bruto: ascensos de rango, reinicios de nivel,
 * subidas de nivel y torneos. Ordenada de más reciente a más antigua.
 */
export function buildBruteJourney(input: {
  rankChanges: readonly RankChangeLite[];
  levelUps: readonly LevelUpLite[];
  tournaments: readonly TournamentResultRecord[];
  limit?: number;
}): JourneyEntry[] {
  const out: JourneyEntry[] = [];
  for (const c of input.rankChanges) {
    const at = c.at;
    const date = (c.date || c.at).slice(0, 10);
    if (c.type === 'rank_up') {
      const to = c.newRank === null ? 'rango desconocido' : rankLabel(c.newRank);
      const from = c.previousRank === null ? '—' : rankLabel(c.previousRank);
      out.push({
        id: `rank-${c.at}-${c.type}`,
        at,
        date,
        kind: 'rank_up',
        title: `Ascenso de rango: ${from} → ${to}`,
        detail: `Sube de rango y vuelve al nivel 1 (reinicio esperado). Nivel ${c.previousLevel ?? '?'} → 1.`,
        tone: 'success',
        verified: c.verified,
      });
    } else if (c.type === 'ascend') {
      const asc = c.newAscensions !== null ? ` · ${c.newAscensions} ascensión(es)` : '';
      out.push({
        id: `rank-${c.at}-${c.type}`,
        at,
        date,
        kind: 'ascend',
        title: `Ascensión en el rango máximo${asc}`,
        detail: `Vuelve al nivel 1 y conserva las recompensas de ascensión. Nivel ${c.previousLevel ?? '?'} → 1.`,
        tone: 'success',
        verified: c.verified,
      });
    } else {
      out.push({
        id: `rank-${c.at}-${c.type}`,
        at,
        date,
        kind: 'level_reset',
        title: 'Reinicio de nivel a 1',
        detail: 'El rango no se pudo verificar en el DOM. No es un error: se registra como unknown.',
        tone: 'warning',
        verified: false,
      });
    }
  }
  for (const l of input.levelUps) {
    if (l.status && l.status !== 'completed' && l.status !== 'planned') continue;
    const at = l.at;
    const date = at.slice(0, 10);
    const kindLabel = l.choiceType ? ` (${l.choiceType})` : '';
    out.push({
      id: `level-${at}-${l.newLevel ?? '?'}`,
      at,
      date,
      kind: 'level_up',
      title: `Nivel ${l.newLevel ?? '?'}: ${l.choiceLabel || 'mejora'}`,
      detail: `${l.strategy || 'estrategia'}${kindLabel}${l.recommendationOnly ? ' · solo recomendación' : ''}${l.engineVersion ? ` · ${l.engineVersion}` : ''}`,
      tone: l.recommendationOnly ? 'info' : 'neutral',
      verified: null,
    });
  }
  for (const t of input.tournaments) {
    if (t.outcome !== 'winner' && t.outcome !== 'eliminated') continue;
    const outcomeLabel = t.outcome === 'winner' ? 'campeón' : 'eliminado';
    const parts = [`Torneo ${tournamentTypeLabel(t.type).toLowerCase()}`, outcomeLabel];
    if (t.roundReached !== null) parts.push(`ronda ${t.roundReached}`);
    if (t.place !== null) parts.push(`puesto #${t.place}`);
    if (t.rewardGold !== null) parts.push(`${t.rewardGold} oro`);
    if (t.rewardXp !== null) parts.push(`${t.rewardXp} XP`);
    out.push({
      id: `tour-${t.date}-${t.type}`,
      at: `${t.date}T12:00:00.000Z`,
      date: t.date,
      kind: 'tournament',
      title: `${t.outcome === 'winner' ? 'Torneo ganado' : 'Torneo disputado'} · ${tournamentTypeLabel(t.type)}`,
      detail: parts.slice(1).join(' · ') + (t.verified ? '' : ' · sin verificar'),
      tone: t.outcome === 'winner' ? 'success' : 'neutral',
      verified: t.verified,
    });
  }
  return out
    .sort((a, b) => b.date.localeCompare(a.date) || b.at.localeCompare(a.at))
    .slice(0, input.limit ?? 40);
}

export interface RankLevelPoint {
  position: number;
  label: string;
  level: number | null;
  current: boolean;
}

/**
 * Nivel máximo alcanzado en cada rango, a partir de las subidas de nivel y del
 * historial de ascensos. Solo devuelve rangos con datos verificables.
 */
export function levelAcrossRanks(input: {
  levelUps: readonly LevelUpLite[];
  rankChanges: readonly RankChangeLite[];
  currentRank: number | null;
  currentLevel: number | null;
}): RankLevelPoint[] {
  const map = new Map<number, number>();
  for (const l of input.levelUps) {
    if (l.status && l.status !== 'completed' && l.status !== 'planned') continue;
    const newLevel = l.newLevel;
    if (newLevel === null || newLevel === undefined) continue;
    const at = l.at;
    const { after } = rankAtDate(input.rankChanges, input.currentRank, at.slice(0, 10));
    const ranking = after;
    if (ranking === null) continue;
    const position = rankPosition(ranking);
    map.set(position, Math.max(map.get(position) ?? 0, newLevel));
  }
  if (input.currentRank !== null && input.currentLevel !== null) {
    const position = rankPosition(input.currentRank);
    map.set(position, Math.max(map.get(position) ?? 0, input.currentLevel));
  }
  for (const c of input.rankChanges) {
    if (!c.verified || c.newRank === null) continue;
    const position = rankPosition(c.newRank);
    if (!map.has(position)) map.set(position, 1);
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([position, level]) => ({
      position,
      label: `Rango ${position}`,
      level,
      current: input.currentRank !== null && position === rankPosition(input.currentRank),
    }));
}

export interface LadderStep {
  ranking: number;
  position: number;
  label: string;
  winsNeeded: number;
  isMax: boolean;
  tier: RankTier;
  state: 'passed' | 'current' | 'future';
}

/** Escalera de 12 rangos con estado relativo al rango actual. */
export function rankLadderView(currentRank: number | null): LadderStep[] {
  const out: LadderStep[] = [];
  for (let ranking = 11; ranking >= 0; ranking -= 1) {
    const position = rankPosition(ranking);
    const currentPos = currentRank === null ? null : rankPosition(currentRank);
    out.push({
      ranking,
      position,
      label: rankLabel(ranking),
      winsNeeded: RANK_COUNT - ranking,
      isMax: ranking === 0,
      tier: rankTier(position),
      state: currentPos === null ? 'future' : position < currentPos ? 'passed' : position === currentPos ? 'current' : 'future',
    });
  }
  return out;
}

export { roundBreakdown };
