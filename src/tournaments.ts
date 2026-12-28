// Torneos de My Brute: constantes verificadas y parser del historial leído por DOM.
// Fuente verificada (Zenoo/labrute):
// - server/src/dailyJob.ts: torneo diario de 64 brutos, 6 rondas (63 combates),
//   se genera en el job diario de las 00:00 UTC; el global empieza a las 06:00 UTC.
// - core/src/constants.ts: DailyTournamentGoldReward=100, DailyTournamentXpReward=1,
//   GlobalTournamentGoldReward=150, GlobalTournamentXpReward=1,
//   GLOBAL_TOURNAMENT_START_HOUR=6.
// - server/src/controllers/Tournaments.ts: la inscripción diaria fija
//   nextTournamentDate = mañana; el historial devuelve hasta 100 torneos con
//   fecha, tipo y rondas; el puesto = 2^(rondas - victorias) (con bye en global).
// El formato exacto del DOM de historial no está verificado en el sitio real:
// el parser solo acepta datos explícitos y lo demás queda como unknown.

export const DAILY_TOURNAMENT_ROUNDS = 6;
export const DAILY_TOURNAMENT_MAX_PARTICIPANTS = 64;
export const DAILY_TOURNAMENT_REWARD_GOLD = 100;
export const DAILY_TOURNAMENT_REWARD_XP = 1;
export const GLOBAL_TOURNAMENT_REWARD_GOLD = 150;
export const GLOBAL_TOURNAMENT_REWARD_XP = 1;
export const GLOBAL_TOURNAMENT_START_HOUR_UTC = 6;
export const BACKFILL_MAX_ENTRIES = 10;
export const TOURNAMENT_TYPES = ['daily', 'global', 'unlimited_global', 'battle_royale', 'unknown'] as const;
export type TournamentTypeName = (typeof TOURNAMENT_TYPES)[number];

export interface TournamentResultRecord {
  brute: string;
  date: string;
  type: TournamentTypeName;
  status: 'registered' | 'completed' | 'unknown';
  outcome: 'winner' | 'eliminated' | 'unknown';
  roundReached: number | null;
  wins: number | null;
  losses: number | null;
  place: number | null;
  rewardGold: number | null;
  rewardXp: number | null;
  rounds: number | null;
  verified: boolean;
  source: 'dom' | 'state' | 'backfill';
  registeredAt: string | null;
  readAt: string;
  /** Ruta relativa del torneo en el sitio (link "Ver en el sitio oficial"); null si el DOM no la dio. */
  url: string | null;
}

function emptyRecord(brute: string, date: string, type: TournamentTypeName = 'daily'): TournamentResultRecord {
  return {
    brute,
    date,
    type,
    status: 'unknown',
    outcome: 'unknown',
    roundReached: null,
    wins: null,
    losses: null,
    place: null,
    rewardGold: null,
    rewardXp: null,
    rounds: type === 'daily' ? DAILY_TOURNAMENT_ROUNDS : null,
    verified: false,
    source: 'dom',
    registeredAt: null,
    readAt: new Date().toISOString(),
    url: null,
  };
}

/** Acepta fechas ISO (YYYY-MM-DD) o del sitio (DD/MM/YYYY) y devuelve YYYY-MM-DD. */
export function parseTournamentDate(value: string): string | null {
  const text = String(value ?? '').trim();
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(text);
  if (dmy) return `${dmy[3]}-${String(dmy[2]).padStart(2, '0')}-${String(dmy[1]).padStart(2, '0')}`;
  return null;
}

/** Lee un puesto ordinal del sitio ("1st", "64th", "8192nd") como número. */
export function parseOrdinalPlace(value: string): number | null {
  const match = /\b(\d{1,6})(?:st|nd|rd|th)\b/i.exec(String(value ?? ''));
  if (!match?.[1]) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/**
 * Victorias del torneo diario a partir del puesto oficial: puesto = 2^(6 − victorias).
 * Devuelve null si el puesto no es una potencia de dos válida (1..64).
 */
export function dailyWinsFromPlace(place: number | null): number | null {
  if (place === null || !Number.isInteger(place) || place < 1 || place > 2 ** DAILY_TOURNAMENT_ROUNDS) return null;
  if ((place & (place - 1)) !== 0) return null;
  return DAILY_TOURNAMENT_ROUNDS - Math.log2(place);
}

function typeFromHref(href: string | null | undefined): TournamentTypeName | null {
  const value = String(href ?? '');
  if (/\/tournament\/unlimited_global\//i.test(value)) return 'unlimited_global';
  if (/\/tournament\/battle_royale\//i.test(value)) return 'battle_royale';
  if (/\/tournament\/global\//i.test(value)) return 'global';
  if (/\/tournament\/\d{4}-\d{2}-\d{2}\/?$/i.test(value)) return 'daily';
  return null;
}

/** Fila cruda de la tabla de historial de /:bruto/tournaments. */
export interface RawTournamentRow {
  date: string;
  label: string;
  href: string | null;
  result: string;
}

/**
 * Interpreta una fila real de la tabla de historial del sitio:
 * columnas Date (DD/MM/YYYY), Tournament (enlace + etiqueta) y Result (puesto ordinal).
 * Solo acepta datos explícitos; el puesto se convierte en victorias/ronda con la
 * fórmula oficial cuando el tipo es diario. Global: puesto y resultado, sin inventar rondas.
 */
export function parseTournamentRow(brute: string, row: RawTournamentRow): TournamentResultRecord | null {
  const date = parseTournamentDate(row.date);
  if (!date) return null;
  const label = String(row.label ?? '').trim();
  const href = row.href ? String(row.href).trim() : null;
  const type = typeFromHref(href) ?? detectType(label);
  const place = parseOrdinalPlace(row.result) ?? parseOrdinalPlace(label);
  if (place === null && type === 'unknown') return null;
  const rec = emptyRecord(brute, date, type);
  rec.url = href;
  rec.place = place;
  rec.rounds = type === 'daily' ? DAILY_TOURNAMENT_ROUNDS : null;
  if (type === 'daily' && place !== null) {
    rec.wins = dailyWinsFromPlace(place);
    rec.roundReached = rec.wins;
  }
  if (place === 1) {
    rec.outcome = 'winner';
    rec.losses = 0;
    if (type === 'daily') {
      rec.rewardGold = DAILY_TOURNAMENT_REWARD_GOLD;
      rec.rewardXp = DAILY_TOURNAMENT_REWARD_XP;
    } else if (type === 'global' || type === 'unlimited_global') {
      rec.rewardGold = GLOBAL_TOURNAMENT_REWARD_GOLD;
      rec.rewardXp = GLOBAL_TOURNAMENT_REWARD_XP;
    }
  } else if (place !== null) {
    rec.outcome = 'eliminated';
    rec.losses = 1;
  }
  const hasData = place !== null || rec.outcome !== 'unknown';
  if (!hasData) return null;
  rec.verified = true;
  rec.status = 'completed';
  rec.source = 'dom';
  return rec;
}

/** Parsea las filas de la tabla de historial, deduplica por fecha+tipo y acota el backfill. */
export function parseTournamentRows(
  brute: string,
  rows: readonly RawTournamentRow[],
  maxEntries = BACKFILL_MAX_ENTRIES,
): ParsedHistory {
  const entries: TournamentResultRecord[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const rec = parseTournamentRow(brute, row);
    if (!rec) {
      skipped += 1;
      continue;
    }
    const key = `${rec.date}:${rec.type}`;
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    entries.push(rec);
    if (entries.length >= maxEntries) break;
  }
  return { entries, skipped };
}

function firstInt(text: string, patterns: readonly RegExp[]): number | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function detectType(text: string): TournamentTypeName {
  const lower = text.toLowerCase();
  if (/unlimited\s+global|global\s+ilimitad/.test(lower)) return 'unlimited_global';
  if (/battle\s*royale/.test(lower)) return 'battle_royale';
  if (/\bglobal\b/.test(lower)) return 'global';
  if (/\bdaily\b|diario/.test(lower)) return 'daily';
  return 'unknown';
}

/** Puesto oficial = 2^(rondas - victorias). Solo se aplica con rondas y victorias conocidas. */
export function computePlace(rounds: number, wins: number): number | null {
  if (!Number.isInteger(rounds) || !Number.isInteger(wins) || rounds < 0 || wins < 0 || wins > rounds) return null;
  return 2 ** (rounds - wins);
}

/**
 * Interpreta una entrada de historial (una línea/bloque de texto de la página
 * de torneos del bruto). Devuelve null si no hay fecha y algún dato verificable.
 */
export function parseTournamentEntry(brute: string, rawLine: string): TournamentResultRecord | null {
  const line = rawLine.replace(/\s+/g, ' ').trim();
  if (!line) return null;
  const date = parseTournamentDate(line);
  if (!date) return null;
  const type = detectType(line);
  const rec = emptyRecord(brute, date, type);

  rec.wins = firstInt(line, [/\b(\d+)\s*(?:wins?|victorias?)\b/i]);
  rec.losses = firstInt(line, [/\b(\d+)\s*(?:losses?|derrotas?)\b/i]);
  rec.roundReached = firstInt(line, [/\b(?:round|ronda)\s*#?\s*(\d+)\b/i]);
  rec.rewardGold = firstInt(line, [/\b(\d+)\s*(?:gold|oro)\b/i]);
  rec.rewardXp = firstInt(line, [/\b(\d+)\s*xp\b/i]);
  rec.place =
    firstInt(line, [/\b(?:place|puesto)\s*#?\s*(\d+)\b/i, /#(\d+)\b/, /\b(\d+)(?:st|nd|rd|th)\s+place\b/i]) ??
    parseOrdinalPlace(line);
  if (/winner|ganador|campe[oó]n/i.test(line)) rec.outcome = 'winner';
  else if (/eliminat|derrotad|\blost\b/i.test(line)) rec.outcome = 'eliminated';

  const roundsKnown = type === 'daily' ? DAILY_TOURNAMENT_ROUNDS : null;
  rec.rounds = roundsKnown;
  if (rec.place === null && roundsKnown !== null && rec.wins !== null) {
    rec.place = computePlace(roundsKnown, rec.wins);
  }
  if (rec.outcome === 'unknown' && rec.place === 1) rec.outcome = 'winner';
  else if (rec.outcome === 'unknown' && rec.wins !== null && roundsKnown !== null && rec.wins < roundsKnown) rec.outcome = 'eliminated';
  if (rec.roundReached === null && rec.wins !== null) rec.roundReached = rec.wins;

  // Recompensa oficial verificada del ganador diario/global (solo si ganó).
  if (rec.outcome === 'winner' && rec.rewardGold === null) {
    if (type === 'daily') rec.rewardGold = DAILY_TOURNAMENT_REWARD_GOLD;
    else if (type === 'global' || type === 'unlimited_global') rec.rewardGold = GLOBAL_TOURNAMENT_REWARD_GOLD;
  }
  if (rec.outcome === 'winner' && rec.rewardXp === null) {
    rec.rewardXp = type === 'global' || type === 'unlimited_global' ? GLOBAL_TOURNAMENT_REWARD_XP : DAILY_TOURNAMENT_REWARD_XP;
  }

  const hasVerifiedData =
    rec.wins !== null || rec.place !== null || rec.roundReached !== null || rec.rewardGold !== null || rec.rewardXp !== null || rec.outcome !== 'unknown';
  if (!hasVerifiedData) return null;
  rec.verified = true;
  rec.status = 'completed';
  rec.source = 'backfill';
  return rec;
}

export interface ParsedHistory {
  entries: TournamentResultRecord[];
  skipped: number;
}

/**
 * Parsea un bloque de texto con entradas separadas por saltos de línea o por
 * separadores «—»/«|». Acota el backfill a `maxEntries`.
 */
export function parseTournamentHistoryText(brute: string, text: string, maxEntries = BACKFILL_MAX_ENTRIES): ParsedHistory {
  const chunks = text
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const entries: TournamentResultRecord[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const chunk of chunks) {
    const rec = parseTournamentEntry(brute, chunk);
    if (!rec) {
      if (/\d/.test(chunk)) skipped += 1;
      continue;
    }
    const key = `${rec.date}:${rec.type}`;
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    entries.push(rec);
    if (entries.length >= maxEntries) break;
  }
  return { entries, skipped };
}

export interface RoundStat {
  /** Ronda 1..6 del cuadro diario. */
  round: number;
  /** Torneos diarios verificados que llegaron a disputar esta ronda. */
  played: number;
  /** Torneos diarios verificados que ganaron esta ronda. */
  won: number;
  /** Torneos diarios verificados eliminados en esta ronda. */
  lost: number;
}

/** Desglose por ronda del cuadro diario (solo registros con victorias verificadas). */
export function roundBreakdown(records: readonly TournamentResultRecord[]): RoundStat[] {
  const out: RoundStat[] = [];
  for (let round = 1; round <= DAILY_TOURNAMENT_ROUNDS; round += 1) {
    out.push({ round, played: 0, won: 0, lost: 0 });
  }
  for (const rec of records) {
    if (rec.type !== 'daily' || !rec.verified || rec.wins === null) continue;
    const wins = Math.max(0, Math.min(DAILY_TOURNAMENT_ROUNDS, rec.wins));
    for (const stat of out) {
      if (stat.round <= wins) {
        stat.played += 1;
        stat.won += 1;
      } else if (rec.outcome === 'eliminated' && stat.round === wins + 1) {
        stat.played += 1;
        stat.lost += 1;
      }
    }
  }
  return out;
}

/** Racha actual: torneos verificados consecutivos con el mismo resultado, del más reciente al más antiguo. */
export function tournamentStreak(records: readonly TournamentResultRecord[]): { outcome: 'winner' | 'eliminated' | null; count: number } {
  const results = [...records]
    .filter((r) => r.verified && (r.outcome === 'winner' || r.outcome === 'eliminated'))
    .sort((a, b) => b.date.localeCompare(a.date) || b.type.localeCompare(a.type));
  if (results.length === 0) return { outcome: null, count: 0 };
  const first = results[0]!.outcome as 'winner' | 'eliminated';
  let count = 0;
  for (const rec of results) {
    if (rec.outcome !== first) break;
    count += 1;
  }
  return { outcome: first, count };
}

export interface BruteTournamentStats {
  brute: string;
  played: number;
  verified: number;
  tournamentsWon: number;
  successRate: number | null;
  totalRewardGold: number;
  totalRewardXp: number;
  bestPlace: number | null;
  latestDate: string | null;
  latestOutcome: string | null;
}

export function summarizeByBrute(records: readonly TournamentResultRecord[]): BruteTournamentStats[] {
  const map = new Map<string, TournamentResultRecord[]>();
  for (const rec of records) {
    if (!map.has(rec.brute)) map.set(rec.brute, []);
    map.get(rec.brute)!.push(rec);
  }
  const out: BruteTournamentStats[] = [];
  for (const [brute, list] of map.entries()) {
    // Una inscripción sin resultado (outcome unknown) no cuenta como torneo jugado.
    const results = list.filter((r) => r.outcome === 'winner' || r.outcome === 'eliminated');
    const verified = results.filter((r) => r.verified);
    const won = verified.filter((r) => r.outcome === 'winner').length;
    const places = verified.map((r) => r.place).filter((p): p is number => typeof p === 'number');
    const latest = [...results].sort((a, b) => b.date.localeCompare(a.date))[0];
    out.push({
      brute,
      played: results.length,
      verified: verified.length,
      tournamentsWon: won,
      // Tasa de éxito = torneos ganados / torneos jugados con resultado verificado.
      successRate: verified.length > 0 ? won / verified.length : null,
      totalRewardGold: verified.reduce((acc, r) => acc + (r.rewardGold ?? 0), 0),
      totalRewardXp: verified.reduce((acc, r) => acc + (r.rewardXp ?? 0), 0),
      bestPlace: places.length > 0 ? Math.min(...places) : null,
      latestDate: latest?.date ?? null,
      latestOutcome: latest?.outcome ?? null,
    });
  }
  return out.sort((a, b) => a.brute.localeCompare(b.brute));
}

export interface TournamentDayPoint {
  date: string;
  tournaments: number;
  won: number;
  rounds: number;
}

/** Serie ligera para el gráfico: últimos `days` días con actividad. */
export function tournamentSeries(records: readonly TournamentResultRecord[], days = 14): TournamentDayPoint[] {
  const map = new Map<string, TournamentDayPoint>();
  for (const rec of records) {
    if (rec.outcome !== 'winner' && rec.outcome !== 'eliminated') continue;
    const entry = map.get(rec.date) ?? { date: rec.date, tournaments: 0, won: 0, rounds: 0 };
    entry.tournaments += 1;
    if (rec.outcome === 'winner') entry.won += 1;
    entry.rounds += rec.wins ?? rec.roundReached ?? 0;
    map.set(rec.date, entry);
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-days);
}
