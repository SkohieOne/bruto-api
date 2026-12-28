// Celda del bruto: lectura de estado (combates restantes, nivel, level-up
// pendiente, torneo), navegación a la Arena e inscripción al torneo diario.

import { z } from 'zod';
import type { BrowserSession } from '../browser.js';
import type { ApiClient } from '../api-client.js';
import { ActionOutcomeUnknownError, AuthRequiredError, BotPauseError, UiTimeoutError } from '../errors.js';
import { mapApiError, waitForApiResponse } from '../http.js';
import {
  buildCellProfile,
  extractCellRaw,
  extractDestinyRaw,
  extractTournamentRowsRaw,
  type CellDomSelectors,
  type CellProfile,
  type ProfileItem,
  type RawDestiny,
} from '../cell-dom.js';
import type { BruteBuild } from '../levelup-smart.js';
import { parseRankText } from '../ranks.js';
import { classifyAlertText, hasTournamentPrompt, isResting, isTournamentRegistered, parseFightsLeft, parseLevel } from '../parsing.js';
import { SELECTORS, SELECTOR_TIMEOUTS } from '../selectors.js';
import type { RawTournamentRow } from '../tournaments.js';
import { parseTooltipText } from '../tooltip-parser.js';
import {
  abortableSleep,
  anyVisible,
  firstVisibleOrThrow,
  getVisibleAlerts,
  isLoginConfirmed,
  markClickableByBackground,
  readBodyText,
  throwIfAborted,
} from '../ui.js';

export type TournamentAvailability = 'can_register' | 'registered' | 'unavailable';

export interface CellSnapshot {
  fightsLeft: number | null;
  resting: boolean;
  levelUpPending: boolean;
  level: number | null;
  arenaAvailable: boolean;
  tournament: TournamentAvailability;
  /** Build del bruto capturado de GET /api/brute/:bruto/for-hook (null si no se pudo leer). */
  build: BruteBuild | null;
  /** Ranking oficial 11..0 si la celda lo muestra en el DOM; null = unknown. */
  rank: number | null;
  /** Ascensiones si la celda las muestra; null = unknown. */
  ascensions: number | null;
  /** Origen de los datos del build: DOM de la celda, dato pasivo de la celda o desconocido. */
  domBuildSource?: 'cell_dom' | 'cell_data' | 'unknown';
  /** Perfil completo leído del DOM real (celda + /destiny); null si no se leyó nada. */
  profile?: CellProfile | null;
}

export type CellDomProfile = CellProfile;

/** Completa con los datos legacy (mock/versiones antiguas) los huecos del perfil real. */
function mergeProfiles(primary: CellProfile, fallback: CellProfile): CellProfile {
  return {
    ...primary,
    level: primary.level ?? fallback.level,
    hp: primary.hp ?? fallback.hp,
    strength: primary.strength ?? fallback.strength,
    agility: primary.agility ?? fallback.agility,
    speed: primary.speed ?? fallback.speed,
    destiny: primary.destiny ?? fallback.destiny,
    xpCurrent: primary.xpCurrent ?? fallback.xpCurrent,
    xpNeeded: primary.xpNeeded ?? fallback.xpNeeded,
    rank: primary.rank ?? fallback.rank,
    rankingPosition: primary.rankingPosition ?? fallback.rankingPosition,
    weapons: primary.weapons.length > 0 ? primary.weapons : fallback.weapons,
    skills: primary.skills.length > 0 ? primary.skills : fallback.skills,
    pets: primary.pets.length > 0 ? primary.pets : fallback.pets,
    items: primary.items.length > 0 ? primary.items : fallback.items,
    fate: primary.fate.length > 0 ? primary.fate : fallback.fate,
    fights: primary.fights.length > 0 ? primary.fights : fallback.fights,
  };
}

const apiBuildSchema = z.object({
  level: z.number().int().nullable().optional(),
  hpValue: z.number().nullable().optional(),
  strengthValue: z.number().nullable().optional(),
  agilityValue: z.number().nullable().optional(),
  speedValue: z.number().nullable().optional(),
  weapons: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  pets: z.array(z.string()).optional(),
});

export class CellPage {
  constructor(private readonly session: BrowserSession, readonly client: ApiClient) {}

  cellPath(brute: string): string {
    return `/${encodeURIComponent(brute)}/cell`;
  }

  async open(brute: string): Promise<CellSnapshot> {
    const { logger } = this.session;
    // Observación pasiva del build (armas, habilidades, mascotas y stats) que pide la
    // propia celda. El bot no hace fetch ni pide la URL por su cuenta: solo lee la
    // respuesta que el cliente recibe (módulo único de observación: src/http.ts).
    const first = await this.loadWithBuild(brute, false);
    // El build solo cuenta como leído si trae algún dato real (stats o items); un
    // perfil con solo nivel/rango del DOM no basta y se reintenta una vez.
    const meaningful =
      first.build !== null &&
      (first.build.hp !== null ||
        first.build.strength !== null ||
        first.build.agility !== null ||
        first.build.speed !== null ||
        first.build.weapons.length > 0 ||
        first.build.skills.length > 0 ||
        first.build.pets.length > 0);
    if (first.build && meaningful) return first;
    // La lectura del cuerpo puede perderse si la página navega a la vez; se recarga
    // una vez la celda para dejar que su propio cliente pida el build de nuevo.
    const second = await this.loadWithBuild(brute, true);
    if (!second.build) logger.debug('brute_build_unavailable', { brute });
    return second;
  }

  private async loadWithBuild(brute: string, reload: boolean): Promise<CellSnapshot> {
    const { page, config } = this.session;
    const buildPromise = waitForApiResponse(page, {
      method: 'GET',
      pathPredicate: (pathname) => /\/api\/brute\/[^/]+\/for-hook\/?$/.test(pathname),
      timeoutMs: config.timeouts.content,
    });
    if (reload) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: config.timeouts.content }).catch(() => undefined);
      if (!/\/cell\/?$/.test(this.session.currentUrl().pathname)) await this.session.goto(this.cellPath(brute));
    } else {
      await this.session.goto(this.cellPath(brute));
    }
    const snapshot = await this.waitAndRead(brute);
    // 0) Capturar ya el build pasivo: si se navega a /destiny antes de leer el cuerpo
    //    de la respuesta, el cuerpo se pierde y el build quedaría vacío.
    const result = await buildPromise;
    const dataBuild = result && result.ok && result.json !== undefined && result.json !== null ? this.parseBuildJson(result.json) : null;
    // 1) Lectura real del DOM de la celda + página /destiny (con vuelta a la celda).
    let domProfile: CellProfile | null = null;
    try {
      domProfile = await this.readRealProfile(brute);
    } catch {
      domProfile = null;
    }
    // 2) Respaldo: selectores genéricos anteriores (mock/versiones antiguas). Se leen
    //    siempre para completar huecos (p. ej. armas que el DOM real no nombre).
    const legacy = await this.readLegacyDomProfile();
    if (domProfile && legacy) domProfile = mergeProfiles(domProfile, legacy);
    else if (!domProfile) domProfile = legacy;
    // La celda manda: si el DOM trae datos del bruto se usan; el build pasivo solo completa huecos.
    const build = domProfile ? this.mergeWithDomProfile(dataBuild, domProfile) : dataBuild;
    return {
      ...snapshot,
      level: domProfile?.level ?? snapshot.level,
      rank: domProfile?.rank ?? snapshot.rank,
      build,
      profile: domProfile,
      domBuildSource: domProfile ? 'cell_dom' : dataBuild ? 'cell_data' : 'unknown',
    };
  }

  /**
   * Lectura real: DOM de la celda (stats, XP, clase, rango, iconos poseídos,
   * visual y combates) + hover de habilidades para descripción/icono +
   * /:bruto/destiny (armas, habilidades, mascotas y subidas por nivel).
   * Solo lee: nunca pulsa botones ni envía formularios.
   */
  async readRealProfile(brute: string): Promise<CellProfile | null> {
    const { page } = this.session;
    const htmlLang = await page.evaluate(() => (document.documentElement.lang || '').trim().toLowerCase() || null).catch(() => null);
    const raw = await page.evaluate(extractCellRaw, { sel: SELECTORS.cell.dom as CellDomSelectors, brute });
    const details: Record<string, { title: string; description: string; effect?: string | null }> = {};
    const icons: Record<string, string> = {};
    const key = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const skill of raw.skillIcons.filter((item) => item.owned).slice(0, 8)) {
      try {
        const locator = page.locator(`img[src*="/images/skills/"][alt="${skill.alt.replace(/"/g, '')}"]`).first();
        // Espera a que la rejilla de habilidades esté pintada antes de hacer hover.
        await locator.waitFor({ state: 'attached', timeout: 4000 });
        await locator.scrollIntoViewIfNeeded({ timeout: 1500 });
        // El tooltip MUI se activa al pasar el ratón por el contenedor padre del icono.
        const parent = locator.locator('xpath=..');
        const hoverTarget = (await parent.count()) > 0 ? parent.first() : locator;
        await hoverTarget.hover({ timeout: 2500 });
        await page.waitForTimeout(400);
        const tipText = await page.evaluate(() => {
          const tips = [...document.querySelectorAll('[role="tooltip"], .MuiTooltip-tooltip')];
          const last = tips[tips.length - 1] as HTMLElement | undefined;
          return last ? last.innerText : null;
        });
        if (tipText) {
          const parsed = parseTooltipText(tipText);
          details[key(skill.alt)] = {
            title: parsed.title || skill.alt,
            description: (parsed.description || '').slice(0, 240),
            effect: parsed.effectLines.length > 0 ? parsed.effectLines.join(' ').slice(0, 200) : null,
          };
        }
        const shot = await locator.screenshot({ type: 'png', omitBackground: true, timeout: 5000 });
        if (shot.length > 64 && shot.length < 24 * 1024) icons[key(skill.alt)] = `data:image/png;base64,${shot.toString('base64')}`;
      } catch {
        // Se continúa con el resto; lo que no se lea queda como no disponible.
      }
      await page.mouse.move(0, 0).catch(() => undefined);
    }

    let destiny: RawDestiny | null = null;
    const { config } = this.session;
    try {
      await this.session.goto(`/${encodeURIComponent(brute)}/destiny`);
      const deadline = Date.now() + Math.min(config.timeouts.content, 3500);
      while (Date.now() < deadline) {
        throwIfAborted(this.session.signal);
        const probe = await page.evaluate((sel) => {
          const main = document.querySelector(sel.main) || document.body;
          const entries = main.querySelectorAll(sel.entry).length;
          return { entries, text: (main.textContent || '').slice(0, 400).toLowerCase() };
        }, { main: 'main', entry: SELECTORS.cell.destinyEntry });
        if (probe.entries > 0) {
          destiny = await page.evaluate(extractDestinyRaw, { main: 'main' });
          break;
        }
        // Página de error o destino vacío (mock/sitio): no gastar el tiempo de espera.
        if (/not found|no destiny|404/.test(probe.text)) break;
        await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, this.session.signal);
      }
    } catch {
      // Sin /destiny: se conserva lo leído en la celda.
    }
    // Volver a la celda para que el bot continúe desde el estado esperado.
    try {
      await this.session.goto(this.cellPath(brute));
    } catch {
      // Si la vuelta falla, el siguiente paso del bot abrirá la celda igualmente.
    }

    const profile = buildCellProfile({ raw, destiny, skillDetails: details, skillIcons: icons, lang: htmlLang });
    const hasData =
      profile.level !== null ||
      profile.hp !== null ||
      profile.strength !== null ||
      profile.agility !== null ||
      profile.speed !== null ||
      profile.rank !== null ||
      profile.items.length > 0 ||
      profile.fate.length > 0 ||
      profile.fights.length > 0;
    return hasData ? profile : null;
  }

  /**
   * Lee del DOM de la celda el perfil del bruto (stats, armas, habilidades y mascotas).
   * Solo lee elementos visibles: atributos data-stat/data-weapon/data-skill/data-pet o
   * imágenes con src /weapons|skills|pets/ y alt/title. Si no hay nada, devuelve null
   * y se conserva como unknown / dato pasivo de la celda.
   */
  async readLegacyDomProfile(): Promise<CellDomProfile | null> {
    try {
      const raw = await this.session.page.evaluate(() => {
        const out = {
          stats: {} as Record<string, number>,
          weapons: [] as string[],
          skills: [] as string[],
          pets: [] as string[],
        };
        const clean = (value: string | null | undefined): string => String(value ?? '').trim().slice(0, 60);
        const pushUnique = (list: string[], value: string): void => {
          if (value && !list.some((item) => item.toLowerCase() === value.toLowerCase())) list.push(value);
        };
        document.querySelectorAll('[data-stat]').forEach((node) => {
          const stat = (node.getAttribute('data-stat') ?? '').toLowerCase();
          const value = Number(node.getAttribute('data-value') ?? node.textContent ?? '');
          if (['hp', 'strength', 'agility', 'speed'].includes(stat) && Number.isFinite(value) && value >= 0) {
            out.stats[stat] = Math.round(value);
          }
        });
        const attrMap: Array<[string, string[]]> = [
          ['data-weapon', out.weapons],
          ['data-skill', out.skills],
          ['data-pet', out.pets],
        ];
        for (const [attr, list] of attrMap) {
          document.querySelectorAll(`[${attr}]`).forEach((node) => {
            const name = clean(node.getAttribute(attr) || node.getAttribute('alt') || node.getAttribute('title'));
            if (name) pushUnique(list, name);
          });
        }
        document.querySelectorAll('img[src]').forEach((img) => {
          const src = img.getAttribute('src') ?? '';
          const match = /\/(weapons?|skills?|pets?)\/([^/?#]+)\.(?:webp|png|svg|jpe?g)/i.exec(src);
          if (!match) return;
          const kind = (match[1] ?? '').toLowerCase();
          const list = kind.startsWith('weapon') ? out.weapons : kind.startsWith('skill') ? out.skills : out.pets;
          const name = clean(img.getAttribute('alt') || img.getAttribute('title') || decodeURIComponent(match[2] ?? ''));
          if (name) pushUnique(list, name);
        });
        return out;
      });
      const weapons = Array.isArray(raw.weapons) ? raw.weapons.filter((v) => typeof v === 'string') : [];
      const skills = Array.isArray(raw.skills) ? raw.skills.filter((v) => typeof v === 'string') : [];
      const pets = Array.isArray(raw.pets) ? raw.pets.filter((v) => typeof v === 'string') : [];
      const stat = (key: string): number | null => (typeof raw.stats?.[key] === 'number' ? raw.stats[key]! : null);
      const hasAny = weapons.length + skills.length + pets.length > 0 || ['hp', 'strength', 'agility', 'speed'].some((key) => stat(key) !== null);
      if (!hasAny) return null;
      const items: ProfileItem[] = [
        ...weapons.map((name) => ({ kind: 'weapon' as const, name, label: name, description: null, icon: null })),
        ...skills.map((name) => ({ kind: 'skill' as const, name, label: name, description: null, icon: null })),
        ...pets.map((name) => ({ kind: 'pet' as const, name, label: name, description: null, icon: null })),
      ];
      return {
        level: null,
        hp: stat('hp'),
        strength: stat('strength'),
        agility: stat('agility'),
        speed: stat('speed'),
        destiny: null,
        xpCurrent: null,
        xpNeeded: null,
        rank: null,
        rankingPosition: null,
        weapons,
        skills,
        pets,
        items,
        fate: [],
        fights: [],
      };
    } catch {
      return null;
    }
  }

  private mergeWithDomProfile(dataBuild: BruteBuild | null, dom: CellDomProfile): BruteBuild {
    // El nivel del DOM real manda si existe; si no, el del build pasivo.
    const level = dom.level ?? dataBuild?.level ?? null;
    return {
      level,
      hp: dom.hp ?? dataBuild?.hp ?? null,
      strength: dom.strength ?? dataBuild?.strength ?? null,
      agility: dom.agility ?? dataBuild?.agility ?? null,
      speed: dom.speed ?? dataBuild?.speed ?? null,
      weapons: dom.weapons.length > 0 ? dom.weapons : (dataBuild?.weapons ?? []),
      skills: dom.skills.length > 0 ? dom.skills : (dataBuild?.skills ?? []),
      pets: dom.pets.length > 0 ? dom.pets : (dataBuild?.pets ?? []),
    };
  }

  private parseBuildJson(json: unknown): BruteBuild | null {
    const parsed = apiBuildSchema.safeParse(json);
    if (!parsed.success) return null;
    const data = parsed.data;
    return {
      level: data.level ?? null,
      hp: data.hpValue ?? null,
      strength: data.strengthValue ?? null,
      agility: data.agilityValue ?? null,
      speed: data.speedValue ?? null,
      weapons: data.weapons ?? [],
      skills: data.skills ?? [],
      pets: data.pets ?? [],
    };
  }

  private async readSnapshot(): Promise<CellSnapshot | null> {
    const page = this.session.page;
    const body = await readBodyText(page);
    const levelUpPending = await anyVisible(page, SELECTORS.cell.levelUpLink);
    const arenaAvailable = await anyVisible(page, SELECTORS.cell.arenaLink);
    const fights = parseFightsLeft(body);
    const resting = isResting(body);

    let tournament: TournamentAvailability = 'unavailable';
    if (hasTournamentPrompt(body)) tournament = 'can_register';
    else if (isTournamentRegistered(body)) tournament = 'registered';

    // Rango y ascensiones solo si la celda los muestra de forma explícita.
    let rank: number | null = null;
    let ascensions: number | null = null;
    try {
      rank = parseRankText(body);
      const rankAttr = await page.locator('[data-rank]').first().getAttribute('data-rank', { timeout: 300 }).catch(() => null);
      if (rankAttr !== null) rank = parseRankText(`Rank ${rankAttr}`) ?? rank;
      const ascAttr = await page.locator('[data-ascensions]').first().getAttribute('data-ascensions', { timeout: 300 }).catch(() => null);
      if (ascAttr !== null && /^\d+$/.test(ascAttr)) ascensions = Number.parseInt(ascAttr, 10);
      else {
        const m = /\bascensions?\s*[:#-]?\s*(\d+)\b/i.exec(body);
        if (m?.[1]) ascensions = Number.parseInt(m[1], 10);
      }
    } catch {
      // Sin datos de rango en el DOM: quedan como unknown.
    }

    // Señal de que la celda ya terminó de cargar.
    if (fights === null && !resting && !levelUpPending && !arenaAvailable && tournament === 'unavailable') {
      return null;
    }
    return {
      fightsLeft: fights ?? (resting ? 0 : null),
      resting,
      levelUpPending,
      level: parseLevel(body),
      arenaAvailable,
      tournament,
      build: null,
      profile: null,
      rank,
      ascensions,
    };
  }

  /**
   * Abre el historial de torneos del bruto (/:bruto/tournaments) y lee el DOM:
   * filas de la tabla (fecha, enlace/tipo, puesto) con respaldo de enlaces visibles,
   * y el texto completo como último respaldo del parser. Solo lectura.
   */
  async readTournamentHistory(brute: string): Promise<{ text: string; url: string; rows: RawTournamentRow[] }> {
    await this.session.goto(`/${encodeURIComponent(brute)}/tournaments`);
    // La página es una SPA: el cuerpo existe antes de que se pinten los datos.
    // Se sondea hasta que aparezcan filas de la tabla o el mensaje de «sin torneos».
    const deadline = Date.now() + this.session.config.timeouts.content;
    let body = '';
    const emptyRe = /no tournaments|not played|hasn['’]t played|no hay torneos|no ha jugado/i;
    while (Date.now() < deadline) {
      throwIfAborted(this.session.signal);
      body = await readBodyText(this.session.page);
      const rows = await this.extractTournamentRows().catch(() => [] as RawTournamentRow[]);
      if (rows.length > 0 || emptyRe.test(body)) {
        return { text: body, url: this.session.currentUrl().pathname, rows };
      }
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, this.session.signal);
    }
    return { text: body, url: this.session.currentUrl().pathname, rows: [] };
  }

  /** Extrae las filas de la tabla real de torneos (con fallback a los enlaces del cuerpo). */
  private async extractTournamentRows(): Promise<RawTournamentRow[]> {
    const sel = SELECTORS.cell.dom;
    const cfg = {
      main: sel.main,
      table: sel.tournamentsTable ?? 'table',
      row: sel.tournamentsRow ?? 'tbody tr',
      date: sel.tournamentsDate ?? 'th, td:first-child',
      link: sel.tournamentsLink ?? 'a[href*="/tournament/"]',
      result: sel.tournamentsResult ?? 'td:last-child',
      fallbackLink: sel.tournamentsFallbackLink ?? 'a[href*="/tournament/"]',
    };
    return this.session.page.evaluate(extractTournamentRowsRaw, { sel: cfg });
  }

  async waitAndRead(brute: string): Promise<CellSnapshot> {
    const { page, config, signal } = this.session;
    const deadline = Date.now() + config.timeouts.content;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      // El botón de login aparece un momento durante la hidratación aunque haya sesión.
      if (await isLoginConfirmed(page, undefined, signal)) {
        throw new AuthRequiredError(`La sesión no está activa en la celda de "${brute}".`);
      }
      const snapshot = await this.readSnapshot();
      if (snapshot) return snapshot;
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    const alerts = await getVisibleAlerts(page);
    if (await anyVisible(page, SELECTORS.auth.loginButton)) {
      throw new AuthRequiredError(`La sesión no está activa en la celda de "${brute}".`, { alerts });
    }
    throw new BotPauseError(
      'SELECTOR_NOT_FOUND',
      `No se pudo leer la celda de "${brute}" (¿cambió el frontend o el bruto ya no existe?).`,
      { url: page.url(), alerts },
    );
  }

  async clickArena(): Promise<void> {
    const { page, config, signal } = this.session;
    const link = await firstVisibleOrThrow(page, SELECTORS.cell.arenaLink, 'enlace Arena de la celda', {
      timeoutMs: config.timeouts.content,
      signal,
    });
    await this.session.pace('arena_click');
    await link.click();
    try {
      await this.session.waitForPath((pathname) => /\/arena\/?$/.test(pathname), config.timeouts.action);
    } catch (err) {
      if (err instanceof UiTimeoutError) {
        const alerts = await getVisibleAlerts(page);
        if (await anyVisible(page, SELECTORS.auth.loginButton)) {
          throw new AuthRequiredError('La sesión caducó al abrir la Arena.', { alerts });
        }
        throw new BotPauseError('SELECTOR_NOT_FOUND', 'Al pulsar el enlace Arena no se abrió /arena.', {
          url: page.url(),
          alerts,
        });
      }
      throw err;
    }
  }

  /**
   * Inscripción al próximo torneo diario si la celda muestra el aviso.
   * El botón real es un div con fondo ".../cell/tournament.webp" (sin texto).
   */
  async registerTournament(brute: string): Promise<'registered' | 'unavailable' | 'already'> {
    const { page, config, signal, logger } = this.session;
    // La celda es una SPA: tras volver de /destiny (lectura del perfil) el cuerpo
    // puede tardar en pintar el aviso. Hay que esperar antes de decidir
    // "unavailable"; si no, la inscripción se omite aunque el botón exista.
    const settleMs = Math.min(config.timeouts.content, 10000);
    const promptDeadline = Date.now() + settleMs;
    let promptReady = false;
    while (Date.now() < promptDeadline) {
      throwIfAborted(signal);
      const body = await readBodyText(page);
      if (isTournamentRegistered(body)) return 'already';
      if (hasTournamentPrompt(body)) {
        promptReady = true;
        break;
      }
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    if (!promptReady) return 'unavailable';

    // El botón con fondo ".../cell/tournament.webp" se pinta junto al aviso;
    // se sondea un poco por si el DOM aún está montando el panel.
    let marked: Awaited<ReturnType<typeof markClickableByBackground>> = [];
    const buttonDeadline = Date.now() + settleMs;
    while (Date.now() < buttonDeadline) {
      throwIfAborted(signal);
      marked = await markClickableByBackground(
        page,
        SELECTORS.cell.tournamentButtonBackgroundImageFragment,
        SELECTORS.cell.tournamentButtonAttribute,
        { minWidth: 40, minHeight: 30 },
      );
      if (marked.length > 0) break;
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }
    if (marked.length === 0) {
      throw new BotPauseError('SELECTOR_NOT_FOUND', `No se encontró el botón de inscripción al torneo de "${brute}".`, {
        url: page.url(),
      });
    }

    const responsePromise = waitForApiResponse(page, {
      method: 'PATCH',
      pathPredicate: (pathname) => pathname.includes('/api/tournament/') && pathname.endsWith('/register'),
      timeoutMs: config.timeouts.action,
    });

    await this.session.pace('tournament_register_click');
    await page.locator(`[${SELECTORS.cell.tournamentButtonAttribute}="0"]`).first().click();
    const result = await responsePromise;

    if (result && !result.ok) {
      throw mapApiError(result, `inscripción al torneo de "${brute}"`);
    }

    // Confirmación visual (texto del panel o toast de éxito), sin bloquear demasiado.
    const confirmDeadline = Date.now() + SELECTOR_TIMEOUTS.uiConfirmMs;
    let registeredInUi = false;
    while (Date.now() < confirmDeadline) {
      throwIfAborted(signal);
      const body = await readBodyText(page);
      if (isTournamentRegistered(body)) {
        registeredInUi = true;
        break;
      }
      const alerts = await getVisibleAlerts(page);
      if (alerts.some((alert) => SELECTORS.labels.tournamentSuccess.some((re) => re.test(alert)))) {
        registeredInUi = true;
        break;
      }
      await abortableSleep(SELECTOR_TIMEOUTS.pollIntervalMs, signal);
    }

    if (result) {
      if (!registeredInUi) {
        logger.warn('tournament_ui_not_confirmed', {
          brute,
          message: 'La API confirmó la inscripción; la UI no cambió a tiempo.',
        });
      }
      return 'registered';
    }
    if (registeredInUi) return 'registered';

    const alerts = await getVisibleAlerts(page);
    const classified = classifyAlertText(alerts, `inscripción al torneo de "${brute}"`);
    if (classified) throw classified;
    throw new ActionOutcomeUnknownError(
      `No se confirmó la inscripción al torneo de "${brute}" (sin respuesta de red). Alertas: ${alerts.join(' | ') || 'ninguna'}`,
    );
  }
}
