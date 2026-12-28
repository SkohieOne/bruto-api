// Reglas de frescura de datos (TTL, obsolescencia y backoff). Módulo puro para
// compartirlo entre el bot, el servidor y los tests.

export type FreshnessState = 'fresh' | 'stale' | 'unknown' | 'syncing';

/** Edad en milisegundos de una marca ISO; null si falta o no es válida. */
export function ageMs(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, now.getTime() - time);
}

/** Estado de frescura de un dato según su antigüedad y su TTL en segundos. */
export function freshnessState(
  iso: string | null | undefined,
  ttlSeconds: number,
  now: Date = new Date(),
  syncing = false,
): FreshnessState {
  if (syncing) return 'syncing';
  const age = ageMs(iso, now);
  if (age === null) return 'unknown';
  return age <= Math.max(0, ttlSeconds) * 1000 ? 'fresh' : 'stale';
}

/** true si el dato falta o supera su TTL. */
export function isDataStale(iso: string | null | undefined, ttlSeconds: number, now: Date = new Date()): boolean {
  return freshnessState(iso, ttlSeconds, now) !== 'fresh';
}

/** Backoff exponencial con tope (para reintentos de sincronización). */
export function backoffMs(attempt: number, baseMs = 30_000, maxMs = 30 * 60_000): number {
  const n = Math.max(0, Math.floor(attempt));
  return Math.min(maxMs, baseMs * 2 ** Math.min(n, 6));
}

/** ¿Toca refrescar el historial de torneos? TTL propio, independiente del perfil. */
export function tournamentDataIsStale(lastReadIso: string | null | undefined, ttlSeconds: number, now: Date = new Date()): boolean {
  return isDataStale(lastReadIso, ttlSeconds, now);
}
