// Sesión de navegador: perfil persistente de Chromium (userDataDir), navegación
// con reintentos solo para lecturas y cierre limpio. Sin stealth ni evasión.

import { randomInt } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { AppConfig } from './config.js';
import { BotPauseError, RunAbortedError, TransientError, UiTimeoutError, errorMessage, isTransientError } from './errors.js';
import type { Logger } from './logger.js';
import { SELECTOR_TIMEOUTS } from './selectors.js';
import { abortableSleep, throwIfAborted, withRetry } from './ui.js';

function looksLikeChallenge(text: string): boolean {
  return /captcha|just a moment|cf-chl|verify you are human|challenges\.cloudflare\.com/i.test(text);
}

function safePathname(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

export class BrowserSession {
  private constructor(
    private readonly context: BrowserContext,
    public readonly page: Page,
    public readonly config: AppConfig,
    public readonly logger: Logger,
    public readonly signal: AbortSignal,
  ) {}

  static async launch(config: AppConfig, logger: Logger, signal: AbortSignal): Promise<BrowserSession> {
    throwIfAborted(signal);
    try {
      mkdirSync(config.userDataDir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(config.userDataDir, 0o700);
      } catch {
        // En Windows los permisos POSIX no aplican.
      }
    } catch (err) {
      throw new Error(`No se pudo preparar el perfil de navegador (${config.userDataDir}): ${errorMessage(err)}`);
    }

    let context: BrowserContext;
    try {
      // Perfil persistente: conserva cookies y localStorage de EternalTwin.
      // No se usan argumentos stealth ni se falsifica la huella del navegador.
      // Playwright no debe capturar SIGINT/SIGTERM: el bot controla el cierre limpio
      // (resumen, cierre del navegador y liberación del lock) en index.ts.
      context = await chromium.launchPersistentContext(config.userDataDir, {
        headless: config.headless,
        viewport: { width: 1366, height: 900 },
        locale: 'en-US',
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      });
    } catch (err) {
      const raw = errorMessage(err);
      const hint = /error while loading shared libraries/i.test(raw)
        ? ' Ejecuta "npx playwright install --with-deps chromium".'
        : /Executable doesn't exist|browserType\.launch/i.test(raw)
          ? ' Ejecuta "npx playwright install chromium".'
          : '';
      // El log crudo de Playwright puede ser muy largo: se recorta para el mensaje de error.
      const detail = raw.length > 1500 ? `${raw.slice(0, 1500)}…` : raw;
      throw new Error(`No se pudo iniciar Chromium con el perfil ${config.userDataDir}: ${detail}.${hint}`);
    }

    context.setDefaultTimeout(config.timeouts.action);
    context.setDefaultNavigationTimeout(config.timeouts.nav);
    const page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(config.timeouts.action);
    page.setDefaultNavigationTimeout(config.timeouts.nav);

    if (signal.aborted) {
      await context.close().catch(() => undefined);
      throw new RunAbortedError();
    }
    logger.info('browser_started', { headless: config.headless, userDataDir: config.userDataDir, viewport: '1366x900' });
    return new BrowserSession(context, page, config, logger, signal);
  }

  private resolveUrl(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    const suffix = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    return `${this.config.baseUrl}${suffix}`;
  }

  /**
   * Navegación de lectura con backoff exponencial ante fallos transitorios
   * (red, timeout de render, HTTP 5xx). 429/401/403/otros 4xx pausan sin reintentar.
   */
  async goto(pathOrUrl: string): Promise<void> {
    const url = this.resolveUrl(pathOrUrl);
    try {
      await withRetry(
        async () => {
          throwIfAborted(this.signal);
          let response: Awaited<ReturnType<Page['goto']>> = null;
          try {
            response = await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.config.timeouts.nav });
          } catch (err) {
            if (err instanceof RunAbortedError) throw err;
            if (isTransientError(err)) {
              throw new TransientError(`Error de red al abrir ${url}: ${errorMessage(err)}`);
            }
            throw err;
          }
          if (response) {
            const status = response.status();
            if (status === 429) {
              throw new BotPauseError('RATE_LIMITED', `HTTP 429 al abrir ${url}.`);
            }
            if (status >= 500) {
              throw new TransientError(`HTTP ${status} al abrir ${url}.`, status);
            }
            // 401/403 en una página: sesión caducada/sin permiso, salvo que sea un desafío anti-bot.
            if (status === 401 || status === 403) {
              const body = await response.text().catch(() => '');
              if (looksLikeChallenge(body)) {
                throw new BotPauseError('CHALLENGE_REQUIRED', `Captcha o desafío anti-bot detectado (HTTP ${status}) en ${url}.`);
              }
              throw new BotPauseError('AUTH_REQUIRED', `Sesión no válida (HTTP ${status}) al abrir ${url}.`, { status });
            }
            if (status >= 400) {
              const body = await response.text().catch(() => '');
              if (looksLikeChallenge(body)) {
                throw new BotPauseError('CHALLENGE_REQUIRED', `Captcha o desafío anti-bot detectado (HTTP ${status}) en ${url}.`);
              }
              throw new BotPauseError('HTTP_ERROR', `HTTP ${status} inesperado al abrir ${url}.`, { status });
            }
            if (safePathname(response.url()) === '/generating-tournaments') {
              throw new BotPauseError('HTTP_ERROR', 'El servidor está generando torneos (/generating-tournaments). Ejecución pausada.');
            }
          }
        },
        {
          retries: this.config.retry.maxRetries,
          baseDelayMs: this.config.retry.baseDelayMs,
          maxDelayMs: this.config.retry.maxDelayMs,
          signal: this.signal,
          label: `goto ${pathOrUrl}`,
          logger: this.logger,
        },
      );
    } catch (err) {
      if (err instanceof BotPauseError || err instanceof RunAbortedError) throw err;
      if (err instanceof TransientError || isTransientError(err)) {
        throw new BotPauseError(
          'TRANSIENT_EXHAUSTED',
          `No se pudo abrir ${url} tras ${this.config.retry.maxRetries + 1} intentos: ${errorMessage(err)}`,
        );
      }
      throw err;
    }
    throwIfAborted(this.signal);
  }

  currentUrl(): URL {
    try {
      return new URL(this.page.url());
    } catch {
      return new URL(this.config.baseUrl);
    }
  }

  /** Espera a que la URL cumpla un predicado (navegación SPA). */
  async waitForPath(predicate: (pathname: string, url: URL) => boolean, timeoutMs: number): Promise<URL> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      throwIfAborted(this.signal);
      const url = this.currentUrl();
      if (predicate(url.pathname, url)) return url;
      if (Date.now() >= deadline) {
        throw new UiTimeoutError(`Tiempo agotado esperando la URL esperada (actual: ${url.pathname}).`);
      }
      await abortableSleep(Math.min(SELECTOR_TIMEOUTS.navigationPollMs, Math.max(1, deadline - Date.now())), this.signal);
    }
  }

  /**
   * Cookies del contexto Chromium para el origen dado (ban-evasion fase 1:
   * el ApiClient necesita el header Cookie para llamar a la API del sitio sin
   * un navegador que re-signe las peticiones). Devuelve una copia, no una vista.
   */
  async cookies(origin: string): Promise<{ name: string; value: string; domain: string; path: string }[]> {
    return this.context.cookies(origin);
  }

  /** Retardo aleatorio configurable antes de acciones reales. En DRY_RUN no aplica. */
  async pace(reason: string): Promise<void> {
    throwIfAborted(this.signal);
    if (this.config.dryRun) return;
    const ms = randomInt(this.config.minDelayMs, this.config.maxDelayMs + 1);
    this.logger.debug('delay', { reason, ms });
    await abortableSleep(ms, this.signal);
  }

  async close(): Promise<void> {
    try {
      this.logger.debug('browser_close_started');
      await this.context.close();
      this.logger.info('browser_closed');
    } catch (err) {
      this.logger.warn('browser_close_failed', { error: errorMessage(err) });
    }
  }
}
