// Helpers de UI: resolución de selectores con fallbacks, marcado temporal de
// tarjetas por estilo calculado, lectura de alertas y esperas cooperativas.

import type { Locator, Page } from 'playwright';
import { BotPauseError, RunAbortedError, errorMessage, isTransientError } from './errors.js';
import type { Logger } from './logger.js';
import { SELECTORS, SELECTOR_TIMEOUTS, type SelectorCandidate } from './selectors.js';

export interface WaitOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface MarkedElement {
  index: number;
  text: string;
}

export interface MarkOptions {
  minWidth?: number;
  minHeight?: number;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new RunAbortedError();
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal);
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RunAbortedError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new RunAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function toLocator(page: Page, candidate: SelectorCandidate): Locator {
  switch (candidate.kind) {
    case 'role':
      return page.getByRole(candidate.role, { name: candidate.name, exact: candidate.exact });
    case 'text':
      return page.getByText(candidate.text, { exact: candidate.exact });
    case 'testId':
      return page.getByTestId(candidate.testId);
    case 'css':
      return page.locator(candidate.selector);
  }
}

/** Devuelve el primer candidato visible; si timeoutMs > 0 sondea hasta agotarlo. */
export async function findFirstVisible(
  page: Page,
  candidates: readonly SelectorCandidate[],
  options: WaitOptions = {},
): Promise<Locator | null> {
  const timeoutMs = options.timeoutMs ?? 0;
  const pollMs = SELECTOR_TIMEOUTS.pollIntervalMs;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    throwIfAborted(options.signal);
    for (const candidate of candidates) {
      try {
        const matches = toLocator(page, candidate);
        // Un mismo texto puede aparecer en elementos ocultos (menús, modales):
        // se recorren las primeras coincidencias hasta encontrar una visible.
        const count = Math.min(await matches.count(), 10);
        for (let i = 0; i < count; i += 1) {
          const locator = matches.nth(i);
          if (await locator.isVisible()) return locator;
        }
      } catch {
        // Candidato inválido o DOM cambiando: se prueba el siguiente.
      }
    }
    if (Date.now() >= deadline) return null;
    await abortableSleep(Math.min(pollMs, Math.max(1, deadline - Date.now())), options.signal);
  }
}

export async function anyVisible(page: Page, candidates: readonly SelectorCandidate[]): Promise<boolean> {
  return (await findFirstVisible(page, candidates, { timeoutMs: 0 })) !== null;
}

/** Tiempo que el botón de login debe permanecer visible para dar la sesión por cerrada. */
export const LOGIN_CONFIRM_MS = 3000;

/**
 * La web pinta "LOG IN"/"CONNECT" mientras comprueba la sesión tras cargar la
 * página, aunque haya sesión activa. Devuelve true solo si el botón de login
 * sigue visible, sin indicador de sesión activa, durante `confirmMs`.
 */
export async function isLoginConfirmed(page: Page, confirmMs = LOGIN_CONFIRM_MS, signal?: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + confirmMs;
  for (;;) {
    throwIfAborted(signal);
    if (await anyVisible(page, SELECTORS.auth.loggedIn)) return false;
    if (!(await anyVisible(page, SELECTORS.auth.loginButton))) return false;
    if (Date.now() >= deadline) return true;
    await abortableSleep(Math.min(SELECTOR_TIMEOUTS.pollIntervalMs, Math.max(1, deadline - Date.now())), signal);
  }
}

export async function firstVisibleOrThrow(
  page: Page,
  candidates: readonly SelectorCandidate[],
  label: string,
  options: WaitOptions = {},
): Promise<Locator> {
  const locator = await findFirstVisible(page, candidates, options);
  if (!locator) {
    throw new BotPauseError('SELECTOR_NOT_FOUND', `No se encontró el elemento esperado: ${label}.`, { url: page.url() });
  }
  return locator;
}

export async function readBodyText(page: Page): Promise<string> {
  try {
    return await page.evaluate(() => document.body?.innerText ?? '');
  } catch {
    return '';
  }
}

/** Textos visibles de alertas MUI (toasts de éxito/error), sin duplicados. */
export async function getVisibleAlerts(page: Page): Promise<string[]> {
  try {
    const selector = SELECTORS.global.alertContainers;
    return await page.evaluate((alertSelector) => {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(alertSelector));
      const texts: string[] = [];
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const text = (el.innerText || '').trim();
        if (text.length > 0 && !texts.includes(text)) texts.push(text);
      }
      return texts;
    }, selector);
  } catch {
    return [];
  }
}

/**
 * Busca elementos clicables visibles cuyo background-image calculado contenga
 * `fragment` y les asigna un atributo temporal data-mb-* con su índice.
 * Así se evitan clases hash de MUI y se localizan StyledButton (divs) reales.
 */
export async function markClickableByBackground(
  page: Page,
  fragment: string,
  attribute: string,
  options: MarkOptions = {},
): Promise<MarkedElement[]> {
  const minWidth = options.minWidth ?? 40;
  const minHeight = options.minHeight ?? 30;
  return page.evaluate(
    ({ fragment: bgFragment, attribute: attr, minW, minH }) => {
      document.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => el.removeAttribute(attr));
      const elements = Array.from(document.querySelectorAll<HTMLElement>('div, button, a'));
      const matched: HTMLElement[] = [];
      for (const el of elements) {
        const style = window.getComputedStyle(el);
        if (!style.backgroundImage.includes(bgFragment)) continue;
        const clickable =
          style.cursor === 'pointer' || el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button';
        if (!clickable) continue;
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < minW || rect.height < minH) continue;
        if (rect.bottom <= 0 || rect.right <= 0) continue;
        matched.push(el);
      }
      return matched.map((el, index) => {
        el.setAttribute(attr, String(index));
        return { index, text: (el.innerText || el.textContent || '').trim() };
      });
    },
    { fragment, attribute, minW: minWidth, minH: minHeight },
  );
}

export interface RetryOptions {
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  signal?: AbortSignal;
  label: string;
  logger: Logger;
}

/** Backoff exponencial con jitter. Solo para lecturas/navegación idempotentes. */
export async function withRetry<T>(operation: (attempt: number) => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    throwIfAborted(options.signal);
    try {
      return await operation(attempt);
    } catch (err) {
      if (err instanceof RunAbortedError) throw err;
      lastError = err;
      if (!isTransientError(err) || attempt === options.retries) break;
      const exponential = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** attempt);
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(options.baseDelayMs * 0.25)));
      const delayMs = exponential + jitter;
      options.logger.warn('retry_scheduled', {
        label: options.label,
        attempt: attempt + 1,
        maxRetries: options.retries,
        delayMs,
        error: errorMessage(err),
      });
      await abortableSleep(delayMs, options.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(errorMessage(lastError));
}
