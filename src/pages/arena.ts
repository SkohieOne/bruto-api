// Arena: lectura de oponentes ofrecidos, elección configurable y combate.
// El combate se crea al pulsar la tarjeta del oponente; según la preferencia
// displayVersusPage del usuario, puede pasar por /:brute/versus/:opponent antes
// de enviar PATCH /api/fight (el sitio usó POST antes; se aceptan ambos).
// La respuesta se captura de forma pasiva.

import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { BrowserSession } from '../browser.js';
import type { ApiClient } from '../api-client.js';
import type { OpponentStrategy } from '../config.js';
import { ActionOutcomeUnknownError, ActionRejectedError, AuthRequiredError, BotPauseError } from '../errors.js';
import { isRecord, mapApiError, waitForApiResponse, type ApiResult } from '../http.js';
import type { Logger } from '../logger.js';
import { classifyAlertText, guessNameFromCard, parseCardLevel, parseFightsLeft } from '../parsing.js';
import { SELECTORS, SELECTOR_TIMEOUTS } from '../selectors.js';
import {
  abortableSleep,
  findFirstVisible,
  getVisibleAlerts,
  isLoginConfirmed,
  markClickableByBackground,
  readBodyText,
  throwIfAborted,
} from '../ui.js';

const fightResponseSchema = z.object({
  id: z.string().min(1),
  xpWon: z.number(),
  fightsLeft: z.number().int().min(0),
  victories: z.number().int(),
  losses: z.number().int(),
});

export interface OpponentCard {
  index: number;
  text: string;
  level: number | null;
  nameGuess: string | null;
}

export interface FightConfirmation {
  fightId: string | null;
  /** true si la respuesta de la API tuvo la forma esperada. */
  known: boolean;
  xpWon: number | null;
  fightsLeft: number | null;
  victories: number | null;
  losses: number | null;
}

export interface ArenaReadyInfo {
  redirectedToCell: boolean;
  fightsLeft: number | null;
}

export function parseFightConfirmation(result: ApiResult, logger: Logger): FightConfirmation {
  const parsed = fightResponseSchema.safeParse(result.json);
  if (parsed.success) {
    const data = parsed.data;
    return {
      fightId: data.id,
      known: true,
      xpWon: data.xpWon,
      fightsLeft: data.fightsLeft,
      victories: data.victories,
      losses: data.losses,
    };
  }
  const record = isRecord(result.json) ? result.json : {};
  const fightId = typeof record.id === 'string' ? record.id : null;
  logger.warn('fight_response_unexpected_shape', {
    fightId,
    bodyPreview: result.text.slice(0, 200),
    message: 'La API del combate respondió 2xx con una forma distinta; se continúa sin marcador.',
  });
  return { fightId, known: false, xpWon: null, fightsLeft: null, victories: null, losses: null };
}

function rankWithUnknowns(level: number | null, unknownRank: number): number {
  return level ?? unknownRank;
}

/** Elige oponente solo entre los que la Arena ofreció (no se recarga para rerollear). */
export function chooseOpponent(cards: readonly OpponentCard[], strategy: OpponentStrategy): OpponentCard {
  const first = cards[0];
  if (!first) throw new ActionRejectedError('La Arena no ofreció oponentes.');
  switch (strategy) {
    case 'first':
      return first;
    case 'random':
      return cards[randomInt(cards.length)] ?? first;
    case 'lowest-level':
      return cards.reduce(
        (best, card) =>
          rankWithUnknowns(card.level, Number.MAX_SAFE_INTEGER) < rankWithUnknowns(best.level, Number.MAX_SAFE_INTEGER) ? card : best,
        first,
      );
    case 'highest-level':
      return cards.reduce((best, card) => (rankWithUnknowns(card.level, -1) > rankWithUnknowns(best.level, -1) ? card : best), first);
  }
}

export class ArenaPage {
  constructor(private readonly session: BrowserSession, readonly client: ApiClient) {}

  /** Espera a que la Arena muestre oponentes o redirija a la celda si no quedan combates. */
  async waitReady(brute: string): Promise<ArenaReadyInfo> {
    const { page, config, signal } = this.session;
    const deadline = Date.now() + config.timeouts.content;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      // Solo es sesión cerrada si el botón de login persiste tras la hidratación.
      if (await isLoginConfirmed(page, undefined, signal)) {
        throw new AuthRequiredError(`La sesión no está activa en la Arena de "${brute}".`);
      }
      const pathname = this.session.currentUrl().pathname;
      if (/\/cell\/?$/.test(pathname)) {
        return { redirectedToCell: true, fightsLeft: null };
      }
      if (/\/arena\/?$/.test(pathname)) {
        const cards = await markClickableByBackground(
          page,
          SELECTORS.arena.opponentBackgroundImageFragment,
          SELECTORS.arena.opponentAttribute,
          { minWidth: 80, minHeight: 60 },
        );
        if (cards.length > 0) {
          const body = await readBodyText(page);
          return { redirectedToCell: false, fightsLeft: parseFightsLeft(body) };
        }
        // Alertas de sesión/rate-limit/captcha durante la carga: pausar de inmediato.
        const alerts = await getVisibleAlerts(page);
        const classified = classifyAlertText(alerts, `cargar la Arena de "${brute}"`);
        if (classified) throw classified;
      }
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    const alerts = await getVisibleAlerts(page);
    const classified = classifyAlertText(alerts, `cargar la Arena de "${brute}"`);
    if (classified) throw classified;
    throw new BotPauseError('SELECTOR_NOT_FOUND', `No aparecieron oponentes en la Arena de "${brute}".`, {
      url: page.url(),
      alerts,
    });
  }

  async listOpponents(): Promise<OpponentCard[]> {
    const marked = await markClickableByBackground(
      this.session.page,
      SELECTORS.arena.opponentBackgroundImageFragment,
      SELECTORS.arena.opponentAttribute,
      { minWidth: 80, minHeight: 60 },
    );
    return marked.map((card) => ({
      index: card.index,
      text: card.text,
      level: parseCardLevel(card.text),
      nameGuess: guessNameFromCard(card.text),
    }));
  }

  /**
   * Pulsa el oponente elegido, pasa por versus si aplica y captura la respuesta
   * de PATCH/POST /api/fight. No reintenta el envío: si el resultado es ambiguo lanza
   * ActionOutcomeUnknownError para no gastar un combate a ciegas.
   */
  async startFight(brute: string, opponent: OpponentCard): Promise<FightConfirmation> {
    const { page, config, signal, logger } = this.session;
    const state: { apiResult: ApiResult | null | undefined } = { apiResult: undefined };
    void waitForApiResponse(page, {
      method: ['PATCH', 'POST'],
      pathPredicate: (pathname) => pathname === '/api/fight' || pathname.endsWith('/api/fight'),
      timeoutMs: config.timeouts.fightCreate,
    }).then((result) => {
      state.apiResult = result;
    });

    await this.session.pace('opponent_click');
    await page.locator(`[${SELECTORS.arena.opponentAttribute}="${opponent.index}"]`).first().click();

    let phase: 'arena' | 'versus' | 'fight' = 'arena';
    const navigationDeadline = Date.now() + config.timeouts.action;
    while (Date.now() < navigationDeadline) {
      throwIfAborted(signal);
      const pathname = this.session.currentUrl().pathname;
      if (/\/versus\//.test(pathname)) {
        phase = 'versus';
        break;
      }
      if (/\/fight\//.test(pathname)) {
        phase = 'fight';
        break;
      }
      if (state.apiResult !== undefined) break; // respuesta ok o error antes de navegar
      if (await isLoginConfirmed(page, undefined, signal)) {
        throw new AuthRequiredError('La sesión caducó al iniciar el combate.');
      }
      await abortableSleep(SELECTOR_TIMEOUTS.navigationPollMs, signal);
    }

    if (phase === 'arena' && state.apiResult === undefined) {
      const alerts = await getVisibleAlerts(page);
      const classified = classifyAlertText(alerts, 'iniciar combate');
      if (classified) throw classified;
      throw new ActionOutcomeUnknownError(
        `No hubo respuesta de red al pulsar al oponente "${opponent.nameGuess ?? 'desconocido'}". Alertas: ${alerts.join(' | ') || 'ninguna'}`,
      );
    }

    if (phase === 'versus') {
      const startButton = await findFirstVisible(page, SELECTORS.arena.startFightButton, {
        timeoutMs: config.timeouts.action,
        signal,
      });
      if (!startButton) {
        const alerts = await getVisibleAlerts(page);
        const classified = classifyAlertText(alerts, 'página versus');
        if (classified) throw classified;
        throw new BotPauseError('SELECTOR_NOT_FOUND', 'No se encontró el botón "Start fight" en la página versus.', {
          url: page.url(),
          alerts,
        });
      }
      await this.session.pace('versus_start_click');
      await startButton.click();

      const waitDeadline = Date.now() + config.timeouts.fightCreate;
      while (state.apiResult === undefined && Date.now() < waitDeadline) {
        throwIfAborted(signal);
        if (/\/fight\//.test(this.session.currentUrl().pathname)) break;
        if (await isLoginConfirmed(page, undefined, signal)) {
          throw new AuthRequiredError('La sesión caducó al iniciar el combate.');
        }
        await abortableSleep(SELECTOR_TIMEOUTS.navigationPollMs, signal);
      }
    } else if (phase === 'fight') {
      // La navegación puede adelantarse a la resolución de waitForResponse.
      const settleDeadline = Date.now() + SELECTOR_TIMEOUTS.uiConfirmMs;
      while (state.apiResult === undefined && Date.now() < settleDeadline) {
        throwIfAborted(signal);
        await abortableSleep(100, signal);
      }
    }

    // La SPA puede cambiar la URL antes de que terminemos de leer el cuerpo de la respuesta.
    if (state.apiResult === undefined && /\/fight\//.test(this.session.currentUrl().pathname)) {
      const settleDeadline = Date.now() + SELECTOR_TIMEOUTS.uiConfirmMs;
      while (state.apiResult === undefined && Date.now() < settleDeadline) {
        throwIfAborted(signal);
        await abortableSleep(100, signal);
      }
    }

    const result = state.apiResult;
    if (result !== undefined && result !== null) {
      if (!result.ok) throw mapApiError(result, `iniciar combate de "${brute}"`);
      return parseFightConfirmation(result, logger);
    }

    // Sin respuesta capturada: si ya estamos en /fight/:id, el servidor probablemente creó el combate.
    const pathname = this.session.currentUrl().pathname;
    if (/\/fight\//.test(pathname)) {
      const fightId = pathname.split('/').filter(Boolean).pop() ?? null;
      logger.warn('fight_created_without_response', { brute, fightId, message: 'Página de combate alcanzada sin respuesta capturada.' });
      return { fightId, known: false, xpWon: null, fightsLeft: null, victories: null, losses: null };
    }

    const alerts = await getVisibleAlerts(page);
    const classified = classifyAlertText(alerts, `iniciar combate de "${brute}"`);
    if (classified) throw classified;
    throw new ActionOutcomeUnknownError(
      `No se confirmó el combate contra "${opponent.nameGuess ?? 'oponente'}". Alertas: ${alerts.join(' | ') || 'ninguna'}`,
    );
  }
}
