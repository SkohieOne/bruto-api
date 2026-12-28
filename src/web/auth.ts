// Sesiones del panel en memoria del servidor:
// - Login con comparación en tiempo constante del token administrador.
// - Bloqueo temporal por IP tras varios intentos fallidos.
// - Cookie de sesión HttpOnly + SameSite=Strict (+ Secure cuando hay TLS).
// - Token CSRF por sesión (synchronizer token) para peticiones que modifican estado.
// - Rotación del token administrador invalidando el resto de sesiones.

import { randomBytes } from 'node:crypto';
import { safeEqualText, parseCookies } from './security.js';

export const SESSION_COOKIE = 'labruta_session';

export interface Session {
  id: string;
  csrfToken: string;
  createdAtMs: number;
  expiresAtMs: number;
  lastSeenAtMs: number;
  remember: boolean;
  ip: string;
}

export type LoginResult =
  | { ok: true; session: Session }
  | { ok: false; code: 'locked'; retryAfterSeconds: number }
  | { ok: false; code: 'invalid_token'; remainingAttempts: number; locked: boolean };

interface ThrottleEntry {
  failures: number[];
  lockedUntilMs: number;
}

export class LoginThrottle {
  private readonly entries = new Map<string, ThrottleEntry>();
  private readonly now: () => number;

  constructor(
    private readonly options: {
      maxFailures?: number;
      failureWindowMs?: number;
      lockMs?: number;
      maxKeys?: number;
      now?: () => number;
    } = {},
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  get maxFailures(): number {
    return this.options.maxFailures ?? 5;
  }

  /** Devuelve segundos de bloqueo restantes, o 0 si la IP puede intentarlo. */
  lockedFor(ip: string): number {
    const entry = this.entries.get(ip);
    if (!entry) return 0;
    const now = this.now();
    if (entry.lockedUntilMs > now) return Math.max(1, Math.ceil((entry.lockedUntilMs - now) / 1000));
    if (entry.lockedUntilMs > 0 && entry.lockedUntilMs <= now) {
      entry.lockedUntilMs = 0;
      entry.failures = [];
    }
    return 0;
  }

  recordFailure(ip: string): { locked: boolean; remainingAttempts: number; retryAfterSeconds: number } {
    const now = this.now();
    const windowMs = this.options.failureWindowMs ?? 15 * 60 * 1000;
    const lockMs = this.options.lockMs ?? 15 * 60 * 1000;
    let entry = this.entries.get(ip);
    if (!entry) {
      entry = { failures: [], lockedUntilMs: 0 };
      this.entries.set(ip, entry);
      this.prune();
    }
    entry.failures = entry.failures.filter((at) => now - at < windowMs);
    entry.failures.push(now);
    if (entry.failures.length >= this.maxFailures) {
      entry.lockedUntilMs = now + lockMs;
      entry.failures = [];
      return { locked: true, remainingAttempts: 0, retryAfterSeconds: Math.ceil(lockMs / 1000) };
    }
    return { locked: false, remainingAttempts: this.maxFailures - entry.failures.length, retryAfterSeconds: 0 };
  }

  clear(ip: string): void {
    this.entries.delete(ip);
  }

  private prune(): void {
    const maxKeys = this.options.maxKeys ?? 2000;
    if (this.entries.size <= maxKeys) return;
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.lockedUntilMs <= now && entry.failures.every((at) => now - at > 15 * 60 * 1000)) this.entries.delete(key);
    }
    while (this.entries.size > maxKeys) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

export interface AuthOptions {
  /** Token administrador actual (se puede rotar en caliente con rotateToken). */
  token: string;
  /** true si la cookie debe llevar Secure (TLS directo o proxy de confianza). */
  cookieSecure: boolean;
  rememberTtlMs?: number;
  sessionTtlMs?: number;
  maxSessions?: number;
  now?: () => number;
  random?: (bytes: number) => string;
  throttle?: LoginThrottle;
}

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

export class AuthManager {
  private currentToken: string;
  private readonly sessions = new Map<string, Session>();
  private readonly rememberTtlMs: number;
  private readonly sessionTtlMs: number;
  private readonly maxSessions: number;
  private readonly now: () => number;
  private readonly random: (bytes: number) => string;
  private cookieSecure: boolean;
  readonly throttle: LoginThrottle;

  constructor(options: AuthOptions) {
    this.currentToken = options.token;
    this.cookieSecure = options.cookieSecure;
    this.rememberTtlMs = options.rememberTtlMs ?? DEFAULT_REMEMBER_TTL_MS;
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.maxSessions = options.maxSessions ?? 64;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? randomToken;
    this.throttle = options.throttle ?? new LoginThrottle({ now: this.now });
  }

  setCookieSecure(value: boolean): void {
    this.cookieSecure = value;
  }

  /** Intenta iniciar sesión; aplica bloqueo por IP y crea la sesión si el token es válido. */
  login(provided: string, remember: boolean, ip: string): LoginResult {
    const locked = this.throttle.lockedFor(ip);
    if (locked > 0) return { ok: false, code: 'locked', retryAfterSeconds: locked };
    if (typeof provided !== 'string' || !safeEqualText(provided, this.currentToken)) {
      const failure = this.throttle.recordFailure(ip);
      if (failure.locked) return { ok: false, code: 'locked', retryAfterSeconds: failure.retryAfterSeconds };
      return { ok: false, code: 'invalid_token', remainingAttempts: failure.remainingAttempts, locked: false };
    }
    this.throttle.clear(ip);
    const session = this.createSession(remember, ip);
    return { ok: true, session };
  }

  private createSession(remember: boolean, ip: string): Session {
    this.cleanup();
    if (this.sessions.size >= this.maxSessions) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastSeenAtMs - b.lastSeenAtMs)[0];
      if (oldest) this.sessions.delete(oldest.id);
    }
    const now = this.now();
    const session: Session = {
      id: this.random(32),
      csrfToken: this.random(32),
      createdAtMs: now,
      lastSeenAtMs: now,
      expiresAtMs: now + (remember ? this.rememberTtlMs : this.sessionTtlMs),
      remember,
      ip,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  /** Devuelve la sesión asociada a la cookie de la petición, o null. */
  authenticate(cookieHeader: string | string[] | undefined): Session | null {
    const cookies = parseCookies(cookieHeader);
    const id = cookies[SESSION_COOKIE];
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    const now = this.now();
    if (session.expiresAtMs <= now) {
      this.sessions.delete(id);
      return null;
    }
    session.lastSeenAtMs = now;
    return session;
  }

  csrfMatches(session: Session, header: string | string[] | undefined): boolean {
    const provided = Array.isArray(header) ? header[0] : header;
    if (typeof provided !== 'string' || provided.length === 0) return false;
    return safeEqualText(provided, session.csrfToken);
  }

  destroy(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** Indica si una sesión sigue viva (no caducada ni destruida). */
  hasSession(sessionId: string): boolean {
    this.cleanup();
    return this.sessions.has(sessionId);
  }

  /**
   * Cambia el token administrador, invalida todas las sesiones salvo la actual y
   * regenera el identificador y el token CSRF de la sesión que permanece.
   */
  rotateToken(newToken: string, keep: Session | null): Session | null {
    this.currentToken = newToken;
    for (const id of [...this.sessions.keys()]) {
      if (!keep || id !== keep.id) this.sessions.delete(id);
    }
    if (!keep) return null;
    this.sessions.delete(keep.id);
    const rotated: Session = {
      ...keep,
      id: this.random(32),
      csrfToken: this.random(32),
      lastSeenAtMs: this.now(),
    };
    this.sessions.set(rotated.id, rotated);
    return rotated;
  }

  activeCount(): number {
    this.cleanup();
    return this.sessions.size;
  }

  /** Segundos hasta que caduque la sesión. */
  expiresInSeconds(session: Session): number {
    return Math.max(0, Math.ceil((session.expiresAtMs - this.now()) / 1000));
  }

  /** Cabecera Set-Cookie para la sesión. Sin «Recordarme» la cookie dura lo que la ventana del navegador. */
  sessionCookie(session: Session, secure: boolean = this.cookieSecure): string {
    const parts = [`${SESSION_COOKIE}=${session.id}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
    if (session.remember) {
      // Techo para que una sesión «Recordarme» de 30 días no pierda 1 s por el tiempo
      // transcurrido entre crear la sesión y escribir la cabecera (Max-Age=2592000).
      const maxAge = Math.max(1, Math.ceil((session.expiresAtMs - this.now()) / 1000));
      parts.push(`Max-Age=${maxAge}`);
    }
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  clearCookie(secure: boolean = this.cookieSecure): string {
    const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  private cleanup(): void {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAtMs <= now) this.sessions.delete(id);
    }
  }
}
