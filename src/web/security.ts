// Utilidades de seguridad HTTP compartidas por el panel: cabeceras, rate limiting,
// cookies, IP del cliente y comparación en tiempo constante.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "manifest-src 'self'",
  "worker-src 'none'",
].join('; ');

const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=()',
  'camera=()',
  'display-capture=()',
  'encrypted-media=()',
  'fullscreen=(self)',
  'geolocation=()',
  'gyroscope=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'picture-in-picture=()',
  'publickey-credentials-get=()',
  'screen-wake-lock=()',
  'usb=()',
  'xr-spatial-tracking=()',
].join(', ');

export interface SecurityHeaderOptions {
  /** true si la petición llegó por TLS (directo o tras proxy de confianza). */
  isHttps: boolean;
  hstsMaxAgeSeconds?: number;
}

/** Cabeceras de seguridad completas para todas las respuestas del panel. */
export function securityHeaders(options: SecurityHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': PERMISSIONS_POLICY,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'X-DNS-Prefetch-Control': 'off',
  };
  if (options.isHttps) {
    headers['Strict-Transport-Security'] = `max-age=${options.hstsMaxAgeSeconds ?? 15552000}; includeSubDomains`;
  }
  return headers;
}

/** Aplica las cabeceras de seguridad a una respuesta antes de enviar el cuerpo. */
export function applySecurityHeaders(res: ServerResponse, options: SecurityHeaderOptions): void {
  for (const [key, value] of Object.entries(securityHeaders(options))) res.setHeader(key, value);
}

/** Comparación en tiempo constante de dos textos (longitudes distintas → false). */
export function safeEqualText(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

export function parseCookies(header: string | string[] | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  const raw = Array.isArray(header) ? header.join('; ') : (header ?? '');
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name || Object.prototype.hasOwnProperty.call(result, name)) continue;
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

/** Normaliza la IP del cliente. Solo se confía en X-Forwarded-For si trustProxy está activo. */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const remote = (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
  if (!trustProxy) return remote;
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return first && first.length <= 64 ? first.replace(/^::ffff:/, '') : remote;
}

/** true si la petición viaja por TLS directo o por un proxy de confianza que lo anuncia. */
export function isSecureRequest(req: IncomingMessage, trustProxy: boolean): boolean {
  const socket = req.socket as { encrypted?: boolean };
  if (socket.encrypted === true) return true;
  if (!trustProxy) return false;
  const proto = req.headers['x-forwarded-proto'];
  const first = (Array.isArray(proto) ? proto[0] : proto)?.split(',')[0]?.trim().toLowerCase();
  return first === 'https';
}

/** true si el encabezado Origin (si existe) pertenece al mismo host que la petición. */
export function sameOriginRequest(req: IncomingMessage, extraOrigin: string | null): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = req.headers.host ?? '';
    if (host && parsed.host === host) return true;
    if (extraOrigin) {
      try {
        if (new URL(extraOrigin).origin === parsed.origin) return true;
      } catch {
        // extraOrigin inválido: se ignora.
      }
    }
    return false;
  } catch {
    return false;
  }
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAtMs: number;
}

/** Límite por ventana fija en memoria, por clave (IP o sesión). Cada llamada cuenta como intento. */
export class FixedWindowLimiter {
  private readonly buckets = new Map<string, { start: number; count: number }>();
  private readonly now: () => number;

  constructor(private readonly options: { windowMs: number; max: number; maxKeys?: number; now?: () => number }) {
    this.now = options.now ?? (() => Date.now());
  }

  check(key: string): RateLimitResult {
    const now = this.now();
    const windowMs = this.options.windowMs;
    const max = this.options.max;
    let bucket = this.buckets.get(key);
    if (!bucket || now - bucket.start >= windowMs) {
      bucket = { start: now, count: 0 };
      this.buckets.set(key, bucket);
      this.prune(now);
    }
    bucket.count += 1;
    const resetAtMs = bucket.start + windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
    return {
      allowed: bucket.count <= max,
      limit: max,
      remaining: Math.max(0, max - bucket.count),
      retryAfterSeconds: bucket.count <= max ? 0 : retryAfterSeconds,
      resetAtMs,
    };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  private prune(now: number): void {
    const maxKeys = this.options.maxKeys ?? 5000;
    if (this.buckets.size <= maxKeys) return;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.start >= this.options.windowMs) this.buckets.delete(key);
    }
    while (this.buckets.size > maxKeys) {
      const oldest = this.buckets.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }
}

/** Cabeceras estándar de rate limit (RFC 9331 / draft) para respuestas 429. */
export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    'RateLimit-Limit': String(result.limit),
    'RateLimit-Remaining': String(result.remaining),
    'RateLimit-Reset': String(Math.max(1, Math.ceil((result.resetAtMs - Date.now()) / 1000))),
  };
  if (!result.allowed) headers['Retry-After'] = String(result.retryAfterSeconds);
  return headers;
}

/** Elimina posibles secretos o URLs de un texto antes de guardarlo en auditoría o devolverlo. */
export function redactSecrets(value: string): string {
  return value
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/\b(bearer|token|password|secret|cookie|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 500);
}
