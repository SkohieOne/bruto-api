import { randomUUID } from 'node:crypto';
import type { BrowserSession } from './browser.js';
import type { MyBruteConfig } from './config.js';

// ── Constantes de protocolo ────────────────────────────────────────────────

export const BRUTE_VERSION = '2.105.2';
export const SITE_ORIGIN = 'https://brute.eternaltwin.org';

const KNOWN_ORIGINS = [
  'https://brute.eternaltwin.org',
  'https://labrute.eternaltwin.org',
  'https://mybrute.eternaltwin.org',
  'https://elbruto.eternaltwin.org',
  'https://meinbrutalo.eternaltwin.org',
];

const HEADER_VERIF_PREFIX = 'labrute-header-verification';
const VERIF_PREFIX = 'x-verif-x-';

// ── PRNG determinista (idéntico al bundle) ─────────────────────────────────

const memoCache = new Map<string, number>();

function ta(seed: string, memoize = true): number {
  if (memoize) {
    const cached = memoCache.get(seed);
    if (cached !== undefined) return cached;
  }
  let n = 0;
  for (let i = 0; i < seed.length; i++) {
    const r = seed.charCodeAt(i);
    n = (n << 5) - n + r;
    n &= n;
  }
  const result = Math.abs(n) / 2147483647;
  if (memoize) {
    memoCache.set(seed, result);
    if (memoCache.size > 1000) {
      const first = memoCache.keys().next().value;
      if (first) memoCache.delete(first);
    }
  }
  return result;
}

function na(min: number, max: number, seed?: string, memoize = true): number {
  if (min > max) return 0;
  if (min === max) return min;
  const rand = seed ? ta(seed, memoize) : Math.random();
  return Math.floor(rand * (max - min + 1) + min);
}

// ── Cabeceras canarias (aa()) ──────────────────────────────────────────────

function canaryHeaders(csrfToken: string): Record<string, string> {
  const seed = `${HEADER_VERIF_PREFIX}-${csrfToken}`;
  const count = na(1, 7, `numHeaders-${seed}`);
  const result: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const nameKey = `header-name-${i}-${seed}`;
    const valueKey = `header-value-${i}-${seed}`;
    const name = `${VERIF_PREFIX}${Math.floor(ta(nameKey) * 1e6).toString(36)}`;
    const value = Math.floor(ta(valueKey) * 0xe8d4a51000).toString(36);
    result[name] = value;
  }
  return result;
}

// ── FPE payload transform (Go()) ───────────────────────────────────────────

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
const SA = 'QqWwEeRrTtYyUuIiOoPpAaSsDdFfGgH~JjKkLlZzXxCcVvBbNnMm1234567890-_h';

function ca(len: number, idx: number): number {
  return (idx * 9301 + 49297 * len) % 233280;
}

function fpeTransform(obj: unknown): string {
  let str = JSON.stringify(obj);
  const len = str.length;
  str = Array.from(str)
    .map((c, i) => {
      const r = ca(len, i) % 256;
      return String.fromCharCode(c.charCodeAt(0) ^ r);
    })
    .join('');
  str = str.split('').reverse().join('');
  const chars = Array.from(str);
  for (let i = 0; i < chars.length - 1; i += 2) {
    const tmp = chars[i];
    chars[i] = typeof chars[i + 1] === 'string' ? chars[i + 1]! : '';
    chars[i + 1] = typeof tmp === 'string' ? tmp : '';
  }
  str = chars.join('');
  const encoder = new TextEncoder();
  const bytes = encoder.encode(str);
  let binaryStr = '';
  for (let i = 0; i < bytes.length; i++) {
    binaryStr += String.fromCharCode(Number(bytes[i]));
  }
  const b64 = btoa(binaryStr);
  let result = '';
  for (let i = 0; i < b64.length; i++) {
    const idx = BASE64_ALPHABET.indexOf(b64[i]!);
    result += idx === -1 ? b64[i] : SA[idx];
  }
  return result;
}

// ── Synthesize visitorId (estable 32 hex chars) ────────────────────────────

function synthesizeVisitorId(): string {
  return randomUUID().replace(/-/g, '');
}

// ── Cliente API ────────────────────────────────────────────────────────────

export interface ApiClientConfig {
  /** Site origin to use for relative paths and cookie domain */
  siteOrigin?: string;
  /** VisitorId for x-fp header; auto-synthesized if absent */
  visitorId?: string;
  /** CSRF token; fetched from /api/csrf if absent */
  csrfToken?: string;
  /** Browser lang for x-brute-lang */
  lang?: string;
  /** Fetch implementation (default: global fetch) */
  fetchImpl?: typeof fetch;
}

export interface CsrfResponse {
  csrfToken: string;
}

export interface FpeResponse {
  eventId: string;
  visitorId: string;
}

export interface AuthenticateResponse {
  [key: string]: unknown;
}

export interface BruteCreateRequest {
  name: string;
  user: string;
  gender: string;
  body: string;
  colors: string;
  master: string | null;
  eventId: string | null;
}

export interface BruteCreateResponse {
  brute: Record<string, unknown>;
  goldLost: number;
  newLimit: number;
}

export interface FightsLeftResponse {
  fightsLeft: number;
}

export interface LevelUpChoicesResponse {
  choices: unknown[];
}

export interface FightResponse {
  id: string;
  xpWon: number;
  fightsLeft: number;
  victories: number;
  losses: number;
}

export interface TournamentRegisterResponse {
  success: boolean;
}

export class ApiClient {
  private siteOrigin: string;
  private csrfToken: string | null = null;
  private visitorId: string;
  private lang: string;
  private fetchImpl: typeof fetch;

  constructor(config: ApiClientConfig = {}) {
    this.siteOrigin = config.siteOrigin ?? SITE_ORIGIN;
    this.visitorId = config.visitorId ?? synthesizeVisitorId();
    this.csrfToken = config.csrfToken ?? null;
    this.lang = config.lang ?? 'en';
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
  }

  private get originPrefix(): string {
    return KNOWN_ORIGINS.includes(this.siteOrigin) ? this.siteOrigin : '';
  }

  // ── CSRF ──────────────────────────────────────────────────────────────────

  async getCsrfToken(): Promise<string> {
    const url = `${this.originPrefix}/api/csrf`;
    const res = await this.fetchImpl(url, {
      headers: { Accept: 'application/json' },
      credentials: 'include',
    });
    const json = (await res.json()) as CsrfResponse;
    if (!json.csrfToken) throw new Error('CSRF fetch returned no csrfToken');
    this.csrfToken = json.csrfToken;
    return this.csrfToken;
  }

  async ensureCsrf(): Promise<string> {
    if (this.csrfToken) return this.csrfToken;
    return this.getCsrfToken();
  }

  // ── Core request (mirror de Y()) ─────────────────────────────────────────

  async request<T>(
    endpoint: string,
    body?: unknown,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' = 'GET',
    extraQuery: Record<string, string> = {},
  ): Promise<T> {
    const csrf = await this.ensureCsrf();
    const canaries = canaryHeaders(csrf);

    const prefix = this.originPrefix;
    let url = `${prefix}${endpoint}`;

    let requestBody: string | undefined;

    if (method === 'GET') {
      url += `?${new URLSearchParams({ ...(body as Record<string, string> ?? {}), ...extraQuery }).toString()}`;
    } else {
      url += `?${new URLSearchParams(extraQuery).toString()}`;
      if (body !== undefined && body !== null) {
        requestBody = JSON.stringify(body);
      }
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'x-csrf-token': csrf,
      'x-fp': this.visitorId,
      'x-brute-version': BRUTE_VERSION,
      'x-brute-lang': this.lang,
      ...canaries,
      ...(requestBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
    };

    const res = await this.fetchImpl(url, {
      headers,
      method,
      body: requestBody,
      credentials: 'include',
    });

    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) {
      const json = await res.json();
      if (res.status >= 200 && res.status < 300) {
        return json as T;
      }
      if (res.status === 403 && typeof json === 'object' && json !== null && 'message' in json && json.message === 'Invalid CSRF token') {
        // CSRF mismatch: refetch and retry once
        this.csrfToken = null;
        await this.getCsrfToken();
        return this.request<T>(endpoint, body, method, extraQuery);
      }
      throw json as T;
    }

    const text = await res.text();
    throw { message: text, statusText: res.statusText, status: res.status } as T;
  }

  // ── Fingerprint / FPE / Authenticate ─────────────────────────────────────

  /**
   * Llama a POST /api/fpe con el visitorId sintético y devuelve el eventId.
   * El servidor valida que visitorId sea 32 hex chars.
   */
  async registerFingerprint(): Promise<FpeResponse> {
    const payload = { visitorId: this.visitorId };
    const encoded = fpeTransform(payload);
    return this.request<FpeResponse>('/api/fpe', { data: encoded }, 'POST');
  }

  /**
   * Consume el receipt de fpe2 y autentica al usuario.
   * Requiere haber llamado registerFingerprint() primero.
   */
  async authenticate(eventId: string): Promise<AuthenticateResponse> {
    return this.request<AuthenticateResponse>('/api/user/authenticate', { eventId }, 'POST');
  }

  /** Flujo completo: CSRF → FPE → authenticate */
  async login(): Promise<AuthenticateResponse> {
    await this.ensureCsrf();
    const fpe = await this.registerFingerprint();
    return this.authenticate(fpe.eventId);
  }

  /** Getter para el visitorId activo */
  getVisitorId(): string {
    return this.visitorId;
  }


  // ── Endpoints: GET de solo lectura (§8 pasos 1-6) ─────────────────────────

  /** GET /api/brute/:name/for-hook → brute completa con master/clan/user/tournaments */
  async getBruteForHook(name: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/api/brute/${encodeURIComponent(name)}/for-hook`,
    );
  }

  /** GET /api/brute/:name/available → booleano desnudo */
  async isNameAvailable(name: string): Promise<boolean> {
    return this.request<boolean>(
      `/api/brute/${encodeURIComponent(name)}/available`,
    );
  }

  /** GET /api/brute/:name/level-up-choices → { choices } */
  async getLevelUpChoices(name: string): Promise<LevelUpChoicesResponse> {
    return this.request<LevelUpChoicesResponse>(
      `/api/brute/${encodeURIComponent(name)}/level-up-choices`,
    );
  }

  /** GET /api/brute/:name/get-opponents/:level → array de oponentes */
  async getOpponents(name: string, level: number): Promise<unknown[]> {
    return this.request<unknown[]>(
      `/api/brute/${encodeURIComponent(name)}/get-opponents/${level}`,
    );
  }

  /** GET /api/brute/:name/fights-left → { fightsLeft } */
  async getFightsLeft(name: string): Promise<FightsLeftResponse> {
    return this.request<FightsLeftResponse>(
      `/api/brute/${encodeURIComponent(name)}/fights-left`,
    );
  }

  /** GET /api/tournament/:name/history → últimos 100 torneos con place */
  async getTournamentHistory(name: string): Promise<unknown[]> {
    return this.request<unknown[]>(
      `/api/tournament/${encodeURIComponent(name)}/history`,
    );
  }

  /** GET /api/fight/:id → Fight & { favoritedBy } (repetición de un combate) */
  async getFight(id: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/api/fight/${encodeURIComponent(id)}`,
    );
  }

  // ── Endpoints: escrituras (§8 pasos 7-10) ─────────────────────────────────

  /** PATCH /api/brute/:name/level-up → Brute */
  async levelUp(name: string, choiceId: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `/api/brute/${encodeURIComponent(name)}/level-up`,
      { choiceId },
      'PATCH',
    );
  }

  /** PUT /api/brute → { brute, goldLost, newLimit } */
  async createBrute(payload: BruteCreateRequest): Promise<BruteCreateResponse> {
    return this.request<BruteCreateResponse>('/api/brute', payload, 'PUT');
  }

  /** PATCH /api/fight → { id, xpWon, fightsLeft, victories, losses } */
  async fight(brute1: string, brute2: string): Promise<FightResponse> {
    return this.request<FightResponse>('/api/fight', { brute1, brute2 }, 'PATCH');
  }

  /** PATCH /api/tournament/:name/register → { success: true } */
  async registerTournament(name: string): Promise<TournamentRegisterResponse> {
    return this.request<TournamentRegisterResponse>(
      `/api/tournament/${encodeURIComponent(name)}/register`,
      undefined,
      'PATCH',
    );
  }
}

// ── Factory (ban-evasion fase 1) ───────────────────────────────────────────

/**
 * Cliente de API ligado al mismo origen que el navegador y con credenciales
 * por cookies del contexto Chromium: inyecta la cabecera Cookie en el fetch
 * del ApiClient porque el renderer de Chromium no expone cookies al fetch
 * (el propio navegador sí lo hace dentro de sus page.evaluate).
 */
export function buildApiClient(config: MyBruteConfig, browser: BrowserSession): ApiClient {
  const origin = config.baseUrl;
  return new ApiClient({
    siteOrigin: origin,
    fetchImpl: async (url, init) => {
      const cookies = await browser.cookies(origin);
      const host = new URL(origin).hostname.replace(/^[.]/, '');
      const cookieHeader = cookies
        .filter((cookie) => cookie.domain.replace(/^[.]/, '') === host)
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join('; ');
      const headers = new Headers(init?.headers);
      if (cookieHeader && !headers.has('Cookie')) headers.set('Cookie', cookieHeader);
      return fetch(url, { ...init, headers });
    },
  });
}
