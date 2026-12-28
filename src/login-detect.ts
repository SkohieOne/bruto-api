// Lógica pura de detección de resultados del login de EternalTwin y del plan de
// mantenimiento de sesión (keepalive). Sin Playwright ni red: se prueba aparte.

export type LoginOutcome = 'authenticated' | 'invalid_credentials' | 'challenge' | 'blocked' | 'site_unavailable' | 'timeout' | 'unknown';

const BLOCKED_TEXT =
  /account\s+(is\s+)?(blocked|suspended|banned|locked|disabled)|cuenta\s+(est[aá]\s+)?(bloqueada|suspendida|baneada)|too many (failed )?(login )?attempts|demasiados intentos/i;
const INVALID_TEXT =
  /invalid\s+(credentials|username|password|login)|incorrect\s+(username|password|credentials)|wrong\s+(username|password)|credenciales\s+(inv[aá]lidas|incorrectas)|usuario o contrase[nñ]a incorrectos|contrase[nñ]a incorrecta/i;

/** Clasifica el texto visible de la página de login (sin mirar la red). */
export function classifyLoginText(
  text: string,
): Exclude<LoginOutcome, 'authenticated' | 'site_unavailable' | 'timeout' | 'unknown'> | null {
  if (BLOCKED_TEXT.test(text)) return 'blocked';
  if (
    /captcha|verify you are human|verifica que eres humano|two[- ]factor|verificaci[oó]n en dos pasos|verification code|authenticator|\b2fa\b|one-time-code/i.test(
      text,
    )
  ) {
    return 'challenge';
  }
  if (INVALID_TEXT.test(text)) return 'invalid_credentials';
  return null;
}

/** Clasifica un error de navegación de Playwright como sitio no disponible. */
export function isSiteUnavailableError(message: string): boolean {
  return /net::ERR_|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|NS_ERROR_CONNECTION_REFUSED|Timeout .*exceeded|Navigation failed|socket hang up/i.test(
    message,
  );
}

/** Horas hasta la próxima comprobación ligera: 2 al día (11–13 h) con jitter. */
export function planNextKeepalive(now: Date, random: () => number = Math.random): string {
  const baseHours = 12;
  const jitterHours = (random() * 2 - 1) * 1; // ±1 h
  return new Date(now.getTime() + (baseHours + jitterHours) * 3600_000).toISOString();
}

/** Estado de sesión derivado para la UI (activa, caduca pronto, caducada, reto…). */
export type SessionViewState = 'active' | 'expiring_soon' | 'expired' | 'challenge' | 'pending_login' | 'unknown' | 'error';

export function deriveSessionState(input: {
  state: 'unknown' | 'pending_login' | 'active' | 'expired' | 'challenge' | 'error';
  checkedAt: string | null;
  expiresAt: string | null;
  now?: Date;
  expiringSoonDays?: number;
}): SessionViewState {
  if (input.state !== 'active') return input.state;
  const now = input.now ?? new Date();
  const soonMs = (input.expiringSoonDays ?? 3) * 24 * 3600_000;
  const expires = input.expiresAt ? Date.parse(input.expiresAt) : NaN;
  if (Number.isFinite(expires)) {
    if (expires <= now.getTime()) return 'expired';
    if (expires - now.getTime() <= soonMs) return 'expiring_soon';
  }
  const checked = input.checkedAt ? Date.parse(input.checkedAt) : NaN;
  // Sin fecha de caducidad conocida: más de 30 días sin comprobar se marca caducada.
  if (Number.isFinite(checked) && now.getTime() - checked > 30 * 24 * 3600_000) return 'expired';
  if (Number.isFinite(checked) && now.getTime() - checked > 24 * 24 * 3600_000) return 'expiring_soon';
  return 'active';
}

/** Límite de intentos de login con credenciales por cuenta/IP (en memoria). */
export class LoginAttemptLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly windowMs = 10 * 60_000,
    private readonly maxFailures = 3,
  ) {}

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) return { allowed: true, retryAfterSeconds: 0, remaining: this.maxFailures };
    return {
      allowed: entry.count < this.maxFailures,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      remaining: Math.max(0, this.maxFailures - entry.count),
    };
  }

  fail(key: string, now = Date.now()): void {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    entry.count += 1;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}
