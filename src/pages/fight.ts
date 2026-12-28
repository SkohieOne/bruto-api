// Página de combate del sitio (/:bruto/fight/:id): captura de forma pasiva la
// respuesta de GET /api/fight/:id que pide el propio cliente. El bot no llama a
// la API por su cuenta ni replica cabeceras: solo navega y lee lo que llega.
// Un fallo aquí nunca rompe el flujo del combate (la repetición es opcional).
//
// Nota: el cliente real pide la repetición en otro origen
// (https://brute.eternaltwin.org/api/fight/:id?); el predicado compara solo el
// pathname, así que también la captura. Si la primera lectura llega vacía
// (carrera con la navegación del propio cliente), se reintenta recargando la
// página de combate una vez.

import type { BrowserSession } from '../browser.js';
import type { ApiClient } from '../api-client.js';
import { errorMessage } from '../errors.js';
import { waitForApiResponse } from '../http.js';

export type FightCaptureResult = { ok: true; raw: unknown } | { ok: false; reason: string };

export class FightPage {
  constructor(private readonly session: BrowserSession, readonly client: ApiClient) {}

  private async attempt(brute: string, fightId: string, reload: boolean): Promise<FightCaptureResult> {
    const { page, config, logger } = this.session;
    const wanted = `/api/fight/${encodeURIComponent(fightId)}`.toLowerCase();
    const timeoutMs = Math.min(config.timeouts.fightCreate, 20_000);
    const responsePromise = waitForApiResponse(page, {
      method: 'GET',
      pathPredicate: (pathname) => pathname.toLowerCase() === wanted,
      timeoutMs,
    });
    try {
      if (reload) await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs });
      else await this.session.goto(`/${encodeURIComponent(brute)}/fight/${encodeURIComponent(fightId)}`);
    } catch (err) {
      logger.warn('fight_capture_navigation_failed', { brute, fightId, error: errorMessage(err).slice(0, 160) });
    }
    const result = await responsePromise;
    if (!result) return { ok: false, reason: 'sin respuesta de /api/fight/:id' };
    if (!result.ok) return { ok: false, reason: `HTTP ${result.status} en /api/fight/:id` };
    if (result.json === undefined || result.json === null) return { ok: false, reason: 'respuesta vacía de /api/fight/:id' };
    return { ok: true, raw: result.json };
  }

  async capture(brute: string, fightId: string): Promise<FightCaptureResult> {
    const first = await this.attempt(brute, fightId, false);
    if (first.ok) return first;
    const second = await this.attempt(brute, fightId, true);
    return second.ok ? second : second;
  }
}
