// POST JSON con reintentos y backoff exponencial + jitter para webhooks.
// Solo reintenta fallos transitorios (red/timeout, HTTP 429 y 5xx).
// Nunca registra URLs completas ni tokens: el llamador pasa una etiqueta corta.

import type { Logger } from './logger.js';

export interface PostJsonOptions {
  headers?: Record<string, string>;
  timeoutMs: number;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  logger?: Logger;
  label: string;
}

export interface PostJsonResult {
  ok: boolean;
  status: number | null;
  json: unknown;
  attempts: number;
  /** Duración total de todos los intentos en milisegundos. */
  durationMs: number;
  /** Motivo corto y sin URLs del último fallo (p. ej. http_500, timeout, network). */
  error: string | null;
}

function safeError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const withoutUrls = raw.replace(/https?:\/\/\S+/gi, '[url]');
  if (/abort|timeout/i.test(withoutUrls)) return 'timeout';
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN/i.test(withoutUrls)) return 'network';
  return withoutUrls.slice(0, 120) || 'network';
}

function retryAfterMs(response: Response): number | null {
  const raw = response.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30000);
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 30000));
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffDelay(attempt: number, options: PostJsonOptions): number {
  const exponential = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** (attempt - 1));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(options.baseDelayMs * 0.25)));
  return Math.min(options.maxDelayMs, exponential + jitter);
}

export async function postJson(url: string, body: unknown, options: PostJsonOptions): Promise<PostJsonResult> {
  const payload = JSON.stringify(body);
  const maxAttempts = Math.max(1, options.maxRetries + 1);
  const startedAtMs = Date.now();
  let lastStatus: number | null = null;
  let lastError: string | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response: Response | null = null;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
        body: payload,
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (err) {
      lastStatus = null;
      lastError = safeError(err);
      options.logger?.warn('webhook_attempt_failed', {
        label: options.label,
        attempt,
        maxAttempts,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    let retryAfter: number | null = null;
    if (response) {
      let text = '';
      try {
        text = await response.text();
      } catch {
        // El cuerpo puede no estar disponible.
      }
      if (response.ok) {
        let json: unknown;
        try {
          json = text.length > 0 ? JSON.parse(text) : null;
        } catch {
          json = undefined;
        }
        return { ok: true, status: response.status, json, attempts: attempt, durationMs: Date.now() - startedAtMs, error: null };
      }
      lastStatus = response.status;
      lastError = `http_${response.status}`;
      const retryable = response.status === 429 || response.status >= 500;
      options.logger?.warn('webhook_attempt_failed', {
        label: options.label,
        attempt,
        status: response.status,
        retryable,
        maxAttempts,
      });
      if (!retryable) {
        return {
          ok: false,
          status: response.status,
          json: undefined,
          attempts: attempt,
          durationMs: Date.now() - startedAtMs,
          error: lastError,
        };
      }
      retryAfter = retryAfterMs(response);
    }

    if (attempt === maxAttempts) break;
    const delayMs = Math.max(0, Math.min(options.maxDelayMs, retryAfter ?? backoffDelay(attempt, options)));
    options.logger?.info('webhook_retry_scheduled', { label: options.label, attempt, delayMs });
    await sleep(delayMs);
  }

  return {
    ok: false,
    status: lastStatus,
    json: undefined,
    attempts: maxAttempts,
    durationMs: Date.now() - startedAtMs,
    error: lastError ?? 'network',
  };
}
