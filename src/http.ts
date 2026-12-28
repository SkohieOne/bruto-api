// Observación pasiva de respuestas de la API que usa la propia web.
// El bot no llama a la API directamente: pulsa en la UI y lee la respuesta
// que el frontend recibe, para confirmar el resultado sin depender del DOM.

import type { Page } from 'playwright';
import { ActionRejectedError, BotPauseError } from './errors.js';

export interface ApiResult {
  status: number;
  ok: boolean;
  json: unknown;
  text: string;
}

export interface ApiWaitOptions {
  /** Uno o varios métodos HTTP aceptados (el sitio usó POST y ahora PATCH). */
  method: string | readonly string[];
  pathPredicate: (pathname: string) => boolean;
  timeoutMs: number;
}

export async function waitForApiResponse(page: Page, options: ApiWaitOptions): Promise<ApiResult | null> {
  const wantedMethods = (Array.isArray(options.method) ? options.method : [options.method]).map((method) => method.toUpperCase());
  const response = await page
    .waitForResponse(
      (res) => {
        try {
          if (!wantedMethods.includes(res.request().method().toUpperCase())) return false;
          return options.pathPredicate(new URL(res.url()).pathname);
        } catch {
          return false;
        }
      },
      { timeout: options.timeoutMs },
    )
    .catch(() => null);
  if (!response) return null;
  let text = '';
  try {
    text = await response.text();
  } catch {
    // El cuerpo puede no estar disponible si la página navega muy rápido.
  }
  let json: unknown;
  try {
    json = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    json = undefined;
  }
  return { status: response.status(), ok: response.ok(), json, text };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractApiMessage(result: ApiResult): string {
  if (isRecord(result.json)) {
    for (const key of ['message', 'error']) {
      const value = result.json[key];
      if (typeof value === 'string' && value.trim().length > 0) return value.trim().slice(0, 500);
    }
  }
  return result.text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

/**
 * Traduce un estado HTTP de una acción a un error tipado.
 * - 429 / rate limit -> pausa global
 * - 401 / 403 de sesión/CSRF -> pausa global por autenticación
 * - 5xx / 999 -> pausa global (no se reintenta una acción con efectos)
 * - resto de 4xx -> rechazo de negocio para ese bruto
 */
export function mapApiError(result: ApiResult, context: string): BotPauseError | ActionRejectedError {
  const message = extractApiMessage(result);
  const lower = message.toLowerCase();
  const status = result.status;
  const detail = message.length > 0 ? message : 'sin mensaje';

  if (status === 429 || /too many requests|demasiadas solicitudes|rate limit/.test(lower)) {
    return new BotPauseError('RATE_LIMITED', `HTTP ${status} en ${context}: ${detail}`);
  }
  // En estas acciones (crear combate, inscribir torneo) un 401/403 es sesión/CSRF: se pausa.
  if (status === 401 || status === 403 || /invalid csrf token|unauthorized|no autorizado|session expired|sesi[oó]n expirada/.test(lower)) {
    return new BotPauseError('AUTH_REQUIRED', `HTTP ${status} en ${context}: ${detail}`);
  }
  if (status === 999 || status >= 500) {
    return new BotPauseError('HTTP_ERROR', `HTTP ${status} en ${context}: ${detail}`);
  }
  return new ActionRejectedError(`HTTP ${status} en ${context}: ${detail}`);
}
