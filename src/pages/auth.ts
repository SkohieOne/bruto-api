// Detección de sesión y login manual asistido (OAuth de EternalTwin).
// El bot nunca escribe credenciales, nunca resuelve CAPTCHA y nunca hace 2FA.

import type { BrowserSession } from '../browser.js';
import { AuthRequiredError, BotPauseError } from '../errors.js';
import type { Notifier } from '../notifier.js';
import { SELECTORS, SELECTOR_TIMEOUTS } from '../selectors.js';
import {
  LOGIN_CONFIRM_MS,
  abortableSleep,
  anyVisible,
  findFirstVisible,
  getVisibleAlerts,
  isLoginConfirmed,
  throwIfAborted,
} from '../ui.js';

export type AuthState = 'authenticated' | 'unauthenticated' | 'challenge' | 'unknown';

export class AuthFlow {
  constructor(
    private readonly session: BrowserSession,
    private readonly notifier: Notifier,
  ) {}

  async detectOnce(): Promise<AuthState> {
    const page = this.session.page;
    if (await anyVisible(page, SELECTORS.auth.loggedIn)) return 'authenticated';
    if (await anyVisible(page, SELECTORS.auth.loginButton)) return 'unauthenticated';
    if (await anyVisible(page, SELECTORS.auth.manualChallenge)) return 'challenge';
    return 'unknown';
  }

  private async waitForDecision(timeoutMs: number): Promise<AuthState> {
    const page = this.session.page;
    const { signal } = this.session;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      throwIfAborted(signal);
      if (await anyVisible(page, SELECTORS.auth.loggedIn)) return 'authenticated';
      if (await anyVisible(page, SELECTORS.auth.manualChallenge)) return 'challenge';
      if (await anyVisible(page, SELECTORS.auth.loginButton)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return 'unknown';
        // El botón de login puede ser solo el estado previo a hidratar la sesión.
        if (await isLoginConfirmed(page, Math.min(LOGIN_CONFIRM_MS, remaining), signal)) return 'unauthenticated';
        continue;
      }
      if (Date.now() >= deadline) return 'unknown';
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
  }

  async ensureAuthenticated(): Promise<void> {
    const { session, notifier } = this;
    const { config, logger } = session;
    const page = session.page;
    await session.goto('/');
    const initial = await this.waitForDecision(config.timeouts.authProbe);
    if (initial === 'authenticated') {
      logger.info('session_active', { urlHost: session.currentUrl().hostname });
      return;
    }

    if (config.headless) {
      const alerts = await getVisibleAlerts(page);
      if (initial === 'challenge') {
        throw new BotPauseError(
          'CHALLENGE_REQUIRED',
          'Se detectó un captcha/2FA en una ejecución headless. Se requiere intervención manual.',
          {
            state: initial,
            alerts,
          },
        );
      }
      throw new AuthRequiredError(
        'La sesión no está activa y HEADLESS está activo. Ejecuta el bot con --headed para iniciar sesión manualmente.',
        { state: initial, alerts },
      );
    }

    // Modo headed: login asistido por una persona en la ventana del navegador.
    if (initial === 'unauthenticated' || initial === 'unknown') {
      const loginButton = await findFirstVisible(page, SELECTORS.auth.loginButton, {
        timeoutMs: initial === 'unknown' ? 0 : config.timeouts.action,
        signal: session.signal,
      });
      if (loginButton) {
        await session.pace('login_click');
        await loginButton.click();
        logger.info('manual_login_started', {
          message: 'Completa el login de EternalTwin en la ventana del navegador. El bot no escribe credenciales.',
        });
      } else if (initial === 'unauthenticated') {
        throw new AuthRequiredError('No se encontró el botón de inicio de sesión.', { state: initial });
      } else {
        logger.info('manual_login_waiting', {
          urlHost: session.currentUrl().hostname,
          message: 'Estado de sesión aún desconocido; esperando login manual en la ventana.',
        });
      }
    } else if (initial === 'challenge') {
      logger.warn('manual_challenge_detected', { message: 'Captcha/2FA detectado en la página inicial; esperando intervención manual.' });
      await notifier.warning('paused_challenge', 'Se detectó un captcha/2FA. Completa el paso manualmente en la ventana del navegador.', {
        phase: 'login',
        waitingForManualStep: true,
      });
    } else {
      logger.info('manual_login_waiting', {
        urlHost: session.currentUrl().hostname,
        message: 'Estado de sesión aún desconocido; esperando login manual en la ventana.',
      });
    }

    const deadline = Date.now() + config.timeouts.login;
    let lastNotice = 0;
    let challengeNotified = initial === 'challenge';
    while (Date.now() < deadline) {
      throwIfAborted(session.signal);
      const state = await this.detectOnce();
      if (state === 'authenticated') {
        logger.info('session_established', { message: 'Sesión guardada en el perfil persistente.' });
        return;
      }
      if (state === 'challenge' && !challengeNotified) {
        challengeNotified = true;
        logger.warn('manual_challenge_detected', {
          message: 'Captcha/2FA detectado durante el login; se espera intervención manual (el bot no lo resuelve).',
        });
        await notifier.warning(
          'paused_challenge',
          'Se detectó un captcha/2FA durante el login. Completa el paso manualmente; el bot no intenta resolverlo.',
          { phase: 'login', waitingForManualStep: true },
        );
      }
      if (Date.now() - lastNotice >= 15000) {
        lastNotice = Date.now();
        logger.info('manual_login_still_waiting', { urlHost: session.currentUrl().hostname, state });
      }
      await abortableSleep(500, session.signal);
    }

    const alerts = await getVisibleAlerts(page);
    throw new AuthRequiredError('Tiempo de espera agotado para el login manual. La sesión no está activa.', { alerts });
  }
}
