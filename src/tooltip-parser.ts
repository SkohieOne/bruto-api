// Parser puro de tooltips del sitio (texto plano de [role="tooltip"]).
// Separa título, descripción y líneas de efecto numérico. No traduce ni inventa:
// solo estructura lo leído. Se usa en la celda y en los tests con fixtures.

export interface ParsedTooltip {
  /** Primera línea (nombre visible del elemento) o null si está vacío. */
  title: string | null;
  /** Frase descriptiva sin cifras de efecto; null si no hay. */
  description: string | null;
  /** Líneas con efectos numéricos tal como las muestra el sitio (p. ej. "+20% damage"). */
  effectLines: string[];
  /** Valores numéricos detectados en los efectos (p. ej. "20 %", "+3", "10"). */
  numbers: string[];
}

const EFFECT_HINT = /(?:\+\s*\d|\d+(?:[.,]\d+)?\s*%|\b\d+\s*(?:hp|pv|points?|pts?|turn|turns?|rounds?|damage|damage|sec|seconds?|times?|x)\b|[x×]\s*\d)/i;

/** Extrae los valores numéricos legibles de una línea de efecto. */
export function extractNumericTokens(text: string): string[] {
  const out: string[] = [];
  const re = /(?:[+-]\s*\d+(?:[.,]\d+)?\s*%?|\d+(?:[.,]\d+)?\s*%?)/g;
  for (const match of text.matchAll(re)) {
    const token = match[0].replace(/\s+/g, ' ').trim();
    if (token && !out.includes(token)) out.push(token);
  }
  return out;
}

/** Parsea el texto visible de un tooltip del sitio. */
export function parseTooltipText(raw: string | null | undefined): ParsedTooltip {
  const lines = String(raw ?? '')
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (lines.length === 0) return { title: null, description: null, effectLines: [], numbers: [] };

  let title: string | null = null;
  let rest = lines;
  const first = lines[0]!;
  // Un título no termina en punto ni es una frase larga.
  if (first.length <= 48 && !/[.!?]$/.test(first)) {
    title = first;
    rest = lines.slice(1);
  }

  const effectLines: string[] = [];
  const descriptionLines: string[] = [];
  for (const line of rest) {
    if (EFFECT_HINT.test(line) && line.length <= 120 && !/[.!?]\s+\S/.test(line.replace(EFFECT_HINT, ''))) {
      effectLines.push(line);
    } else {
      descriptionLines.push(line);
    }
  }

  const description = descriptionLines.length > 0 ? descriptionLines.join(' ').slice(0, 400) : null;
  const numbers: string[] = [];
  for (const line of effectLines) {
    for (const token of extractNumericTokens(line)) {
      if (!numbers.includes(token)) numbers.push(token);
    }
  }
  return { title, description, effectLines, numbers };
}
