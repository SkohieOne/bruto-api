// Errores tipados del bot. Separan condiciones de pausa (requieren intervención)
// de rechazos de negocio y de fallos transitorios reintentables.

export type BotPauseCode =
  | 'LOCKED'
  | 'AUTH_REQUIRED'
  | 'CHALLENGE_REQUIRED'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'SELECTOR_NOT_FOUND'
  | 'TRANSIENT_EXHAUSTED'
  | 'STORAGE';

/** Condición que debe pausar la ejecución completa y notificarse. */
export class BotPauseError extends Error {
  constructor(
    public readonly code: BotPauseCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'BotPauseError';
  }
}

/** Sesión ausente/caducada o login manual requerido. */
export class AuthRequiredError extends BotPauseError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super('AUTH_REQUIRED', message, details);
    this.name = 'AuthRequiredError';
  }
}

/** La API rechazó una acción con un 4xx de negocio (no es fallo de sesión). */
export class ActionRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionRejectedError';
  }
}

/** La acción pudo enviarse pero no hubo confirmación fiable; no se reintenta a ciegas. */
export class ActionOutcomeUnknownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionOutcomeUnknownError';
  }
}

/** Fallo transitorio de red/render. Solo se usa en operaciones de lectura. */
export class TransientError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'TransientError';
  }
}

/** Cancelación cooperativa por SIGINT/SIGTERM. */
export class RunAbortedError extends Error {
  constructor(message = 'Ejecución cancelada por señal.') {
    super(message);
    this.name = 'RunAbortedError';
  }
}

/** Error de configuración (CLI o variables de entorno). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Se agotó el tiempo esperando una URL o un cambio de UI. */
export class UiTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UiTimeoutError';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    const json = JSON.stringify(err);
    return json ?? String(err);
  } catch {
    return String(err);
  }
}

/** Detecta fallos transitorios de Playwright/red que sí admiten backoff en lecturas. */
export function isTransientError(err: unknown): boolean {
  if (err instanceof TransientError) return true;
  const message = errorMessage(err);
  if (
    /net::ERR_|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|Target closed|browser has been closed|Timeout \d+ms exceeded|timeout .* exceeded/i.test(
      message,
    )
  ) {
    return true;
  }
  return typeof err === 'object' && err !== null && 'name' in err && (err as { name?: unknown }).name === 'TimeoutError';
}
