// Utilidades puras para interpretar textos de la interfaz (inglés/español).

import { AuthRequiredError, BotPauseError } from './errors.js';
import { SELECTORS } from './selectors.js';

export function anyPattern(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

export function firstMatchInt(text: string, patterns: readonly RegExp[]): number | null {
  for (const re of patterns) {
    const match = re.exec(text);
    const raw = match?.[1];
    if (raw !== undefined) {
      const value = Number.parseInt(raw, 10);
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

/** Lee "You have N fights left today" / "You have one fight left today" (y ES). */
export function parseFightsLeft(text: string): number | null {
  const many = firstMatchInt(text, SELECTORS.cell.fightsLeftMany);
  if (many !== null) return many;
  if (anyPattern(text, SELECTORS.cell.fightsLeftOne)) return 1;
  return null;
}

export function parseLevel(text: string): number | null {
  return firstMatchInt(text, SELECTORS.cell.levelBody);
}

export function isResting(text: string): boolean {
  return anyPattern(text, SELECTORS.cell.restingBody);
}

export function hasTournamentPrompt(text: string): boolean {
  return anyPattern(text, SELECTORS.cell.tournamentPromptBody);
}

export function isTournamentRegistered(text: string): boolean {
  return anyPattern(text, SELECTORS.cell.tournamentRegisteredBody);
}

export function parseCardLevel(text: string): number | null {
  return firstMatchInt(text, SELECTORS.arena.levelInCard);
}

/** Heurística solo para logs: primera línea útil de la tarjeta de oponente. */
export function guessNameFromCard(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (/^(level|nivel)\b/i.test(line)) continue;
    if (/^(hp|pv|strength|fuerza|agility|agilidad|speed|velocidad)\b/i.test(line)) continue;
    if (/^\d+$/.test(line)) continue;
    if (line.length <= 40) return line;
  }
  return lines[0]?.slice(0, 40) ?? null;
}

/**
 * Clasifica alertas visibles de la app (MUI Alert) en pausas globales.
 * Devuelve null si la alerta no corresponde a sesión, rate limit o captcha.
 */
export function classifyAlertText(alerts: readonly string[], context: string): BotPauseError | null {
  const joined = alerts.join(' | ').trim();
  if (!joined) return null;
  if (anyPattern(joined, SELECTORS.labels.rateLimited)) {
    return new BotPauseError('RATE_LIMITED', `Rate limit detectado en ${context}: ${joined}`);
  }
  if (anyPattern(joined, SELECTORS.labels.challenge) || anyPattern(joined, SELECTORS.labels.fingerprint)) {
    return new BotPauseError('CHALLENGE_REQUIRED', `Captcha o verificación detectada en ${context}: ${joined}`);
  }
  if (anyPattern(joined, SELECTORS.labels.authRequired)) {
    return new AuthRequiredError(`Sesión no válida en ${context}: ${joined}`);
  }
  return null;
}
