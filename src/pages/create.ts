// Portada (/) con sesión iniciada: lectura pasiva del oro y del coste del
// siguiente slot (botón de oro + aria-label), comprobación de disponibilidad
// de nombre (GET /api/brute/:name/available) y creación de un bruto pulsando
// Validate y capturando PUT /api/brute. No llama a la API por su cuenta salvo
// la lectura de disponibilidad que hace el propio cliente antes de crear.

import type { Locator } from 'playwright';
import type { BrowserSession } from '../browser.js';
import type { ApiClient } from '../api-client.js';
import { classifyCreationRejection, type CreationAppearance, type CreationRejection } from '../creation.js';
import { ActionOutcomeUnknownError, AuthRequiredError, BotPauseError, UiTimeoutError, errorMessage } from '../errors.js';
import { isRecord, mapApiError, waitForApiResponse, type ApiResult } from '../http.js';
import { classifyAlertText } from '../parsing.js';
import { SELECTORS, SELECTOR_TIMEOUTS } from '../selectors.js';
import { abortableSleep, anyVisible, findFirstVisible, getVisibleAlerts, isLoginConfirmed, throwIfAborted } from '../ui.js';

export interface CreationUiState {
  /** Oro visible en la cabecera. */
  gold: number | null;
  /** Coste del siguiente bruto/slot (0 = slot gratis); null si no se pudo leer. */
  nextSlotCost: number | null;
}

interface AvailabilityResult {
  status: number;
  available: boolean | null;
}

export type CreateOutcome =
  | {
      outcome: 'created';
      name: string;
      goldLost: number | null;
      newLimit: number | null;
      confirmedBy: 'api' | 'ui';
    }
  | { outcome: CreationRejection; status: number | null; message: string }
  | { outcome: 'login_required'; message: string };

function parseNonNegativeInt(text: string): number | null {
  const match = /-?\d[\d\s.,]*/.exec(text);
  if (!match) return null;
  const digits = match[0].replace(/[^\d-]/g, '');
  if (!digits) return null;
  const value = Number.parseInt(digits, 10);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function parseCostText(text: string): number | null {
  for (const pattern of SELECTORS.create.goldNeededLabel) {
    const match = pattern.exec(text);
    if (match) {
      const value = Number.parseInt(match[1] ?? '', 10);
      if (Number.isFinite(value) && value >= 0) return value;
    }
  }
  return null;
}

export class CreationPage {
  constructor(private readonly session: BrowserSession, readonly client: ApiClient) {}

  private async goldButton(): Promise<Locator | null> {
    const button = this.session.page.locator(SELECTORS.create.goldButton.selector).first();
    try {
      return (await button.count()) > 0 ? button : null;
    } catch {
      return null;
    }
  }

  /** Abre la portada y espera al formulario de creación (o detecta sesión cerrada). */
  async openHome(): Promise<void> {
    const { page, config, signal } = this.session;
    await this.session.goto('/');
    const deadline = Date.now() + config.timeouts.content;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      if (await anyVisible(page, SELECTORS.create.nameInput)) return;
      if (await isLoginConfirmed(page, undefined, signal)) {
        throw new AuthRequiredError('La sesión no está activa en la portada para crear brutos.');
      }
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    const alerts = await getVisibleAlerts(page);
    if (await anyVisible(page, SELECTORS.create.nameInput)) return;
    if (await anyVisible(page, SELECTORS.auth.loginButton)) {
      throw new AuthRequiredError('La sesión no está activa en la portada para crear brutos.', { alerts });
    }
    // Sin formulario de creación puede ser una cuenta sin slots libres en otra UI; no se inventa.
    throw new BotPauseError('SELECTOR_NOT_FOUND', 'No se encontró el formulario de creación de brutos en la portada.', {
      url: page.url(),
      alerts,
    });
  }

  /** Lee oro y coste del siguiente slot del botón de oro (texto + aria-label; tooltip como respaldo). */
  async readState(): Promise<CreationUiState> {
    const { page, logger } = this.session;
    const button = await this.goldButton();
    if (!button) {
      logger.debug('creation_gold_button_missing', { url: page.url() });
      return { gold: null, nextSlotCost: null };
    }
    let goldText = '';
    let ariaLabel = '';
    try {
      goldText = (await button.innerText()).trim();
      ariaLabel = (await button.getAttribute('aria-label')) ?? '';
    } catch (err) {
      logger.debug('creation_gold_read_failed', { error: errorMessage(err) });
    }
    const gold = parseNonNegativeInt(goldText);
    let nextSlotCost = parseCostText(ariaLabel);
    if (nextSlotCost === null) {
      // Respaldo: pasar el ratón y leer el tooltip («You need N Gold to create a new Brute.»).
      try {
        await button.hover({ timeout: 2000 });
        const deadline = Date.now() + 1200;
        while (Date.now() < deadline && nextSlotCost === null) {
          const tooltip = await findFirstVisible(page, [SELECTORS.create.tooltip], { timeoutMs: 0 });
          if (tooltip) nextSlotCost = parseCostText(await tooltip.innerText().catch(() => ''));
          if (nextSlotCost === null) await abortableSleep(150);
        }
      } catch {
        // Sin tooltip disponible: el coste queda desconocido.
      }
    }
    return { gold, nextSlotCost };
  }

  private async alertOutcome(alerts: readonly string[]): Promise<'name_taken' | 'invalid_name' | 'login' | null> {
    const joined = alerts.join(' | ');
    const lower = joined.toLowerCase();
    if (SELECTORS.create.nameUnavailableAlert.some((re) => re.test(joined))) return 'name_taken';
    if (SELECTORS.create.invalidNameAlert.some((re) => re.test(lower))) return 'invalid_name';
    if (/please log ?in|log ?in|inicia sesi[oó]n|session|conecta/i.test(joined)) return 'login';
    return null;
  }

  private mapRejection(result: ApiResult, name: string): CreateOutcome {
    const message =
      isRecord(result.json) && typeof result.json.message === 'string'
        ? result.json.message
        : result.text
            .replace(/<[^>]+>/g, ' ')
            .trim()
            .slice(0, 300);
    if (result.status === 401 || result.status === 403) {
      return { outcome: 'login_required', message: message || `HTTP ${result.status}` };
    }
    if (result.status === 429 || result.status === 999 || result.status >= 500) {
      throw mapApiError(result, `crear el bruto "${name}"`);
    }
    const mapped = mapApiError(result, `crear el bruto "${name}"`);
    if (mapped instanceof BotPauseError) throw mapped;
    // 409/400/501 con mensaje traducido del servidor.
    return {
      outcome: classifyCreationRejection(result.status, message),
      status: result.status,
      message: message || `HTTP ${result.status}`,
    };
  }

  /**
   * Crea un bruto: (opcional) fija apariencia, rellena el nombre, pulsa Validate
   * y observa lo que hace el propio cliente: primero consulta
   * GET /api/brute/:nombre/available (con su CSRF y cabeceras propias; el bot no
   * las replica) y solo si está libre envía PUT /api/brute. No reintenta el envío:
   * si el resultado es incierto lanza ActionOutcomeUnknownError.
   */
  async createBrute(options: { name: string; appearance: CreationAppearance }): Promise<CreateOutcome> {
    const { page, config, signal, logger } = this.session;
    const name = options.name;
    const input = await findFirstVisible(page, SELECTORS.create.nameInput, { timeoutMs: config.timeouts.content, signal });
    if (!input) {
      if (await isLoginConfirmed(page, undefined, signal)) {
        throw new AuthRequiredError('La sesión no está activa en la portada al crear un bruto.');
      }
      throw new BotPauseError('SELECTOR_NOT_FOUND', 'No se encontró el campo de nombre para crear un bruto.', {
        url: page.url(),
      });
    }

    if (options.appearance === 'fixed') {
      // El cliente re-rolla la apariencia al escribir salvo que «Lock appearance» esté activo.
      const lockButton = await findFirstVisible(page, SELECTORS.create.lockAppearanceButton, { timeoutMs: 600, signal });
      if (lockButton) {
        await lockButton.click().catch(() => undefined);
      } else {
        logger.warn('creation_lock_appearance_missing', {
          message: 'No se encontró el botón «Lock appearance»; se usará la apariencia aleatoria del cliente.',
        });
      }
    }

    try {
      await input.fill(name);
    } catch (err) {
      throw new BotPauseError('SELECTOR_NOT_FOUND', `No se pudo escribir el nombre "${name}": ${errorMessage(err)}`, {
        url: page.url(),
      });
    }

    const validate = await findFirstVisible(page, SELECTORS.create.validateButton, { timeoutMs: config.timeouts.content, signal });
    if (!validate) {
      throw new BotPauseError('SELECTOR_NOT_FOUND', `No se encontró el botón Validate para crear "${name}".`, {
        url: page.url(),
      });
    }

    // Observación pasiva (módulo único src/http.ts): el cliente consulta la
    // disponibilidad del nombre; el bot solo lee esa respuesta, no la pide.
    const wantedPath = `/api/brute/${encodeURIComponent(name.toLowerCase())}/available`;
    const availablePromise: Promise<AvailabilityResult | null> = waitForApiResponse(page, {
      method: 'GET',
      pathPredicate: (pathname) => pathname.toLowerCase() === wantedPath,
      timeoutMs: config.timeouts.action,
    }).then((result) => {
      if (!result) return null;
      let available: boolean | null = null;
      if (typeof result.json === 'boolean') available = result.json;
      else if (isRecord(result.json) && typeof result.json.available === 'boolean') available = result.json.available;
      return { status: result.status, available };
    });
    const responsePromise = waitForApiResponse(page, {
      method: 'PUT',
      pathPredicate: (pathname) => /^\/api\/brute\/?$/.test(pathname),
      timeoutMs: config.timeouts.action,
    });

    await this.session.pace('brute_create_validate_click');
    try {
      await validate.click();
    } catch (err) {
      throw new ActionOutcomeUnknownError(`No se pudo pulsar Validate para crear "${name}": ${errorMessage(err)}`);
    }

    // Carrera: el cliente consulta disponibilidad; si está ocupado no habrá PUT.
    const first = await Promise.race([
      availablePromise.then((value) => ({ kind: 'available' as const, value })),
      responsePromise.then((value) => ({ kind: 'put' as const, value })),
    ]);
    let result: ApiResult | null;
    if (first.kind === 'available' && first.value) {
      const availability = first.value;
      if (availability.status === 401 || availability.status === 403) {
        return { outcome: 'login_required', message: `HTTP ${availability.status} al comprobar el nombre "${name}".` };
      }
      if (availability.status === 429 || availability.status >= 500) {
        throw mapApiError({ ok: false, status: availability.status, text: '', json: null }, `comprobar el nombre "${name}"`);
      }
      if (availability.available === false) {
        logger.info('brute_create_name_taken', { name, source: 'client' });
        return { outcome: 'name_taken', status: availability.status, message: 'El nombre ya está ocupado.' };
      }
      if (availability.available === true) {
        result = await responsePromise;
      } else {
        // Respuesta no reconocida: el cliente decide; se espera al PUT o a las alertas.
        result = await responsePromise;
      }
    } else {
      result = first.kind === 'put' ? first.value : await responsePromise;
    }
    if (result) {
      if (!result.ok) {
        logger.warn('brute_create_rejected', { name, status: result.status });
        return this.mapRejection(result, name);
      }
      const record = isRecord(result.json) ? result.json : {};
      const brute = isRecord(record.brute) ? record.brute : {};
      const createdName = typeof brute.name === 'string' && brute.name.length > 0 ? brute.name : name;
      const goldLost = typeof record.goldLost === 'number' ? record.goldLost : null;
      const newLimit = typeof record.newLimit === 'number' ? record.newLimit : null;
      // La SPA navega a /:bruto/cell tras crear; se espera sin bloquear la confirmación por API.
      await this.session
        .waitForPath(
          (pathname) => pathname.toLowerCase() === `/${encodeURIComponent(createdName).toLowerCase()}/cell`,
          Math.min(config.timeouts.action, 5000),
        )
        .catch(() => undefined);
      logger.info('brute_create_api_confirmed', { name: createdName, goldLost, newLimit });
      return { outcome: 'created', name: createdName, goldLost, newLimit, confirmedBy: 'api' };
    }

    // Sin respuesta capturada: el cliente pudo rechazar antes de llamar a la API (alertas).
    await abortableSleep(250);
    const alerts = await getVisibleAlerts(page);
    const classifiedAlert = await this.alertOutcome(alerts);
    if (classifiedAlert === 'name_taken') return { outcome: 'name_taken', status: null, message: alerts.join(' | ') };
    if (classifiedAlert === 'invalid_name') return { outcome: 'invalid_name', status: null, message: alerts.join(' | ') };
    if (classifiedAlert === 'login') return { outcome: 'login_required', message: alerts.join(' | ') };

    const pathname = this.session.currentUrl().pathname.toLowerCase();
    if (pathname === `/${encodeURIComponent(name).toLowerCase()}/cell`) {
      logger.warn('brute_create_confirmed_by_url', {
        name,
        message: 'La creación se confirmó por navegación a la celda, sin respuesta de red capturada.',
      });
      return { outcome: 'created', name, goldLost: null, newLimit: null, confirmedBy: 'ui' };
    }

    const classified = classifyAlertText(alerts, `crear el bruto "${name}"`);
    if (classified) throw classified;
    if (await anyVisible(page, SELECTORS.auth.loginButton)) {
      throw new AuthRequiredError(`La sesión caducó al crear el bruto "${name}".`, { alerts });
    }
    throw new ActionOutcomeUnknownError(
      `No se confirmó la creación de "${name}" (sin respuesta de PUT /api/brute). Alertas: ${alerts.join(' | ') || 'ninguna'}`,
    );
  }
}

export { UiTimeoutError };
