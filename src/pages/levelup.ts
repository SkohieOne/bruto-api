// Pantalla de subida de nivel (/:bruto/level-up).
// Flujo: pulsar <button>Level up!</button> en la celda, esperar la pantalla,
// leer las tarjetas con botón Validate (div con fondo /level-up/button.png),
// correlacionarlas con la respuesta pasiva de GET .../level-up-choices y
// confirmar con PATCH /api/brute/:bruto/level-up (body { choiceId }).

import { z } from 'zod';
import type { BrowserSession } from '../browser.js';
import type { ApiClient } from '../api-client.js';
import { ActionOutcomeUnknownError, BotPauseError, UiTimeoutError, errorMessage } from '../errors.js';
import { isRecord, mapApiError, waitForApiResponse, type ApiResult } from '../http.js';
import { detectUpgrade, inferChoiceType, normalizeChoiceType, parseHpMalusPct, type LevelUpChoice } from '../levelup.js';
import { classifyAlertText, firstMatchInt } from '../parsing.js';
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

const apiChoiceSchema = z.object({
  id: z.string().min(1),
  type: z.string().nullable().optional(),
  weapon: z.string().nullable().optional(),
  skill: z.string().nullable().optional(),
  pet: z.string().nullable().optional(),
  stat1: z.string().nullable().optional(),
  stat1Value: z.number().nullable().optional(),
  stat2: z.string().nullable().optional(),
  stat2Value: z.number().nullable().optional(),
});
const apiChoicesSchema = z.object({ choices: z.array(apiChoiceSchema) });
type ApiChoice = z.infer<typeof apiChoiceSchema>;

export interface LevelUpScreen {
  previousLevel: number | null;
  nextLevel: number | null;
  choices: LevelUpChoice[];
}

export interface LevelUpConfirmation {
  apiConfirmed: boolean;
  level: number | null;
}

interface DomChoice {
  index: number;
  label: string;
}

function mergeChoices(domChoices: readonly DomChoice[], apiChoices: readonly ApiChoice[]): { choices: LevelUpChoice[]; fromApi: boolean } {
  const alignedByIndex = apiChoices.length === domChoices.length;
  let matched = 0;
  const choices = domChoices.map((dom): LevelUpChoice => {
    let api: ApiChoice | undefined = alignedByIndex ? apiChoices[dom.index] : undefined;
    if (!api) {
      const lower = dom.label.toLowerCase();
      api = apiChoices.find((candidate) => {
        const name = (candidate.weapon ?? candidate.skill ?? candidate.pet ?? '').toLowerCase().replace(/_/g, ' ');
        return name.length > 0 && lower.includes(name);
      });
    }
    if (api) matched += 1;
    const inferred = inferChoiceType(dom.label);
    const declared = api ? normalizeChoiceType(api.type) : 'unknown';
    return {
      index: dom.index,
      choiceId: api?.id ?? null,
      type: declared === 'unknown' ? inferred : declared,
      label: dom.label,
      weapon: api?.weapon ?? null,
      skill: api?.skill ?? null,
      pet: api?.pet ?? null,
      stat1: api?.stat1 ?? null,
      stat1Value: api?.stat1Value ?? null,
      stat2: api?.stat2 ?? null,
      stat2Value: api?.stat2Value ?? null,
      upgrade: detectUpgrade(dom.label),
      hpMalusPct: parseHpMalusPct(dom.label),
    };
  });
  return { choices, fromApi: choices.length > 0 && matched === choices.length };
}

export class LevelUpPage {
  constructor(private readonly session: BrowserSession, readonly client: ApiClient) {}

  private async readValidateButtons(): Promise<DomChoice[]> {
    const { page } = this.session;
    const marked = await markClickableByBackground(
      page,
      SELECTORS.levelUp.validateBackgroundImageFragment,
      SELECTORS.levelUp.validateAttribute,
      { minWidth: 40, minHeight: 20 },
    );
    if (marked.length === 0) return [];
    return page.evaluate(
      ({ attr, validateSource }) => {
        const validateRe = new RegExp(validateSource, 'i');
        return [...document.querySelectorAll<HTMLElement>(`[${attr}]`)].map((el, index) => {
          const parent = el.parentElement;
          const box =
            parent && parent.firstElementChild && parent.firstElementChild !== el ? (parent.firstElementChild as HTMLElement) : null;
          const raw = (box?.innerText || parent?.innerText || el.innerText || '').trim();
          const label = raw
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && !validateRe.test(line))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          return { index, label };
        });
      },
      { attr: SELECTORS.levelUp.validateAttribute, validateSource: SELECTORS.levelUp.validateText.source },
    );
  }

  /** Pulsa "Level up!" en la celda, espera /level-up y devuelve las opciones válidas visibles. */
  async open(brute: string, currentLevel: number | null): Promise<LevelUpScreen> {
    const { page, config, signal, logger } = this.session;
    const levelUpButton = await findFirstVisible(page, SELECTORS.cell.levelUpLink, {
      timeoutMs: config.timeouts.content,
      signal,
    });
    if (!levelUpButton) {
      throw new BotPauseError('SELECTOR_NOT_FOUND', `No se encontró el botón "Level up!" en la celda de "${brute}".`, {
        url: page.url(),
      });
    }

    // Observación pasiva: la pantalla pide las opciones al montarse.
    const choicesPromise: Promise<ApiResult | null> = waitForApiResponse(page, {
      method: 'GET',
      pathPredicate: (pathname) => /\/api\/brute\/[^/]+\/level-up-choices\/?$/.test(pathname),
      timeoutMs: config.timeouts.content,
    });

    await this.session.pace('level_up_click');
    try {
      await levelUpButton.click();
    } catch (err) {
      throw new BotPauseError('SELECTOR_NOT_FOUND', `No se pudo pulsar "Level up!" en la celda de "${brute}": ${errorMessage(err)}`, {
        url: page.url(),
      });
    }

    try {
      await this.session.waitForPath((pathname) => /\/level-up\/?$/.test(pathname), config.timeouts.action);
    } catch (err) {
      if (err instanceof UiTimeoutError) {
        const alerts = await getVisibleAlerts(page);
        if (await isLoginConfirmed(page, undefined, signal)) {
          throw new BotPauseError('AUTH_REQUIRED', `La sesión no está activa al abrir la pantalla de level-up de "${brute}".`, { alerts });
        }
        const classified = classifyAlertText(alerts, `abrir level-up de "${brute}"`);
        if (classified) throw classified;
        throw new BotPauseError('SELECTOR_NOT_FOUND', `Al pulsar "Level up!" no se abrió /${brute}/level-up.`, {
          url: page.url(),
          alerts,
        });
      }
      throw err;
    }

    const deadline = Date.now() + config.timeouts.content;
    let domChoices: DomChoice[] = [];
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      if (await isLoginConfirmed(page, undefined, signal)) {
        throw new BotPauseError('AUTH_REQUIRED', `La sesión no está activa en la pantalla de level-up de "${brute}".`);
      }
      domChoices = await this.readValidateButtons();
      if (domChoices.length > 0) break;
      const alerts = await getVisibleAlerts(page);
      const classified = classifyAlertText(alerts, `cargar level-up de "${brute}"`);
      if (classified) throw classified;
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    if (domChoices.length === 0) {
      const alerts = await getVisibleAlerts(page);
      throw new BotPauseError('SELECTOR_NOT_FOUND', `No aparecieron opciones de mejora válidas para "${brute}".`, {
        url: page.url(),
        alerts,
      });
    }

    const choicesResult = await choicesPromise;
    let apiChoices: ApiChoice[] = [];
    if (choicesResult) {
      if (choicesResult.ok) {
        const parsed = apiChoicesSchema.safeParse(choicesResult.json);
        if (parsed.success) apiChoices = parsed.data.choices;
        else logger.warn('level_up_choices_unexpected_shape', { brute });
      } else {
        const mapped = mapApiError(choicesResult, `consultar opciones de level-up de "${brute}"`);
        if (mapped instanceof BotPauseError) throw mapped;
        logger.warn('level_up_choices_failed', { brute, status: choicesResult.status });
      }
    }

    const body = await readBodyText(page);
    const reached = firstMatchInt(body, SELECTORS.levelUp.reachedLevelBody);
    const merged = mergeChoices(domChoices, apiChoices);
    const nextLevel = reached ?? (currentLevel !== null ? currentLevel + 1 : null);
    const previousLevel = currentLevel ?? (nextLevel !== null ? nextLevel - 1 : null);
    logger.info('level_up_options_loaded', {
      brute,
      previousLevel,
      nextLevel,
      optionCount: merged.choices.length,
      fromApi: merged.fromApi,
      options: merged.choices.map((choice) => ({
        index: choice.index,
        type: choice.type,
        label: choice.label,
        upgrade: choice.upgrade,
        choiceId: choice.choiceId,
      })),
    });
    return { previousLevel, nextLevel, choices: merged.choices };
  }

  /**
   * Pulsa Validate de la opción elegida y captura la respuesta de PATCH .../level-up.
   * No reintenta el envío: si no hay confirmación fiable lanza ActionOutcomeUnknownError.
   */
  async confirm(brute: string, choice: LevelUpChoice): Promise<LevelUpConfirmation> {
    const { page, config, signal, logger } = this.session;
    const locator = page.locator(`[${SELECTORS.levelUp.validateAttribute}="${choice.index}"]`).first();
    if ((await locator.count()) === 0) {
      throw new ActionOutcomeUnknownError(`La opción "${choice.label}" ya no está disponible en la pantalla de level-up de "${brute}".`);
    }

    const responsePromise: Promise<ApiResult | null> = waitForApiResponse(page, {
      method: 'PATCH',
      pathPredicate: (pathname) => /\/api\/brute\/[^/]+\/level-up\/?$/.test(pathname),
      timeoutMs: config.timeouts.action,
    });

    await this.session.pace('level_up_validate_click');
    try {
      await locator.click();
    } catch (err) {
      throw new ActionOutcomeUnknownError(`No se pudo pulsar "Validate" para "${choice.label}" en "${brute}": ${errorMessage(err)}`);
    }

    const result = await responsePromise;
    if (result && !result.ok) {
      throw mapApiError(result, `elegir mejora de nivel de "${brute}" (${choice.label})`);
    }
    if (result && result.ok) {
      const record = isRecord(result.json) ? result.json : {};
      const level = typeof record.level === 'number' ? record.level : null;
      const xp = typeof record.xp === 'number' ? record.xp : null;
      logger.info('level_up_api_confirmed', { brute, choiceLabel: choice.label, level, xp });
      return { apiConfirmed: true, level };
    }

    // Sin respuesta capturada: confirmar por navegación a la celda (sin reintentar).
    const deadline = Date.now() + config.timeouts.action;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      const pathname = this.session.currentUrl().pathname;
      if (/\/cell\/?$/.test(pathname)) {
        logger.warn('level_up_confirmed_by_url', {
          brute,
          choiceLabel: choice.label,
          message: 'La mejora se confirmó por navegación a la celda, sin respuesta de red capturada.',
        });
        return { apiConfirmed: false, level: null };
      }
      const alerts = await getVisibleAlerts(page);
      const classified = classifyAlertText(alerts, `elegir mejora de nivel de "${brute}"`);
      if (classified) throw classified;
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    const alerts = await getVisibleAlerts(page);
    const classified = classifyAlertText(alerts, `elegir mejora de nivel de "${brute}"`);
    if (classified) throw classified;
    throw new ActionOutcomeUnknownError(
      `No se confirmó la mejora de nivel de "${brute}" (${choice.label}). Alertas: ${alerts.join(' | ') || 'ninguna'}`,
    );
  }
}
