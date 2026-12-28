// Descubrimiento de brutos en /hall. Las tarjetas son StyledButton (divs con
// background-image "brute-bg.webp"); se pulsan una a una para leer el nombre
// real desde la URL /:bruteName/cell, sin adivinar por el texto.

import type { BrowserSession } from '../browser.js';
import { AuthRequiredError, BotPauseError, UiTimeoutError } from '../errors.js';
import { classifyAlertText } from '../parsing.js';
import { SELECTORS, SELECTOR_TIMEOUTS } from '../selectors.js';
import {
  abortableSleep,
  anyVisible,
  getVisibleAlerts,
  isLoginConfirmed,
  markClickableByBackground,
  throwIfAborted,
  type MarkedElement,
} from '../ui.js';

export class HallPage {
  constructor(private readonly session: BrowserSession) {}

  private async waitForCards(minCount: number): Promise<MarkedElement[]> {
    const { page, config, signal } = this.session;
    const deadline = Date.now() + config.timeouts.content;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      const cards = await markClickableByBackground(page, SELECTORS.hall.cardBackgroundImageFragment, SELECTORS.hall.cardAttribute, {
        minWidth: 80,
        minHeight: 60,
      });
      if (cards.length >= minCount) return cards;
      // Solo es sesión cerrada si el botón de login persiste tras la hidratación.
      if (await isLoginConfirmed(page, undefined, signal)) {
        throw new AuthRequiredError('La sesión no está activa al abrir /hall.');
      }
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    return [];
  }

  async discoverBrutes(): Promise<string[]> {
    const { page, config, logger, signal } = this.session;
    await this.session.goto('/hall');
    const first = await this.waitForCards(1);
    if (first.length === 0) {
      const alerts = await getVisibleAlerts(page);
      // Clasifica sesión caducada, rate limit o captcha antes de asumir que no hay brutos.
      const classified = classifyAlertText(alerts, 'listar los brutos en /hall');
      if (classified) throw classified;
      // Los avisos benignos (p. ej. el banner de beta) son compatibles con una cuenta
      // sin brutos; cualquier otro contenido visible sin tarjetas apunta a cambio de UI.
      const benignNotices = alerts.every((text) => /beta version|things are prone to change|reset at the end of the beta/i.test(text));
      if (benignNotices) {
        logger.info('hall_empty', {
          alerts,
          message: 'La cuenta no tiene brutos visibles en /hall.',
        });
      } else {
        logger.warn('hall_unrecognized', {
          alerts,
          message: 'No se encontraron tarjetas de brutos en /hall y hay avisos no reconocidos (cambio de UI?).',
        });
      }
      return [];
    }

    const total = first.length;
    const names: string[] = [];
    for (let index = 0; index < total; index += 1) {
      throwIfAborted(signal);
      if (index > 0) {
        await this.session.goto('/hall');
        const again = await this.waitForCards(total);
        if (again.length <= index) {
          logger.warn('hall_card_disappeared', { index, expected: total, found: again.length });
          break;
        }
      }
      await this.session.pace('hall_card_click');
      const cardLocator = page.locator(`[${SELECTORS.hall.cardAttribute}="${index}"]`).first();
      try {
        await cardLocator.click();
        const url = await this.session.waitForPath((pathname) => /^\/[^/]+\/cell\/?$/.test(pathname), config.timeouts.action);
        const segment = url.pathname.split('/').filter(Boolean)[0];
        if (segment) {
          const name = decodeURIComponent(segment);
          if (!names.includes(name)) names.push(name);
        }
      } catch (err) {
        if (err instanceof UiTimeoutError) {
          const alerts = await getVisibleAlerts(page);
          if (await anyVisible(page, SELECTORS.auth.loginButton)) {
            throw new AuthRequiredError('La sesión caducó durante el descubrimiento de brutos.', { alerts });
          }
          throw new BotPauseError('SELECTOR_NOT_FOUND', `Al pulsar la tarjeta de bruto ${index} no se abrió su celda.`, {
            url: page.url(),
            alerts,
          });
        }
        throw err;
      }
    }
    logger.info('hall_discovery_complete', { total, names });
    return names;
  }
}
