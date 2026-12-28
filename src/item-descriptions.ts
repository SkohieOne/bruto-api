// Descripciones en español de elementos del bruto: catálogo propio versionado,
// caché privada de textos leídos del sitio (data/, fuera de git) y resolución
// con «Descripción no disponible» + motivo cuando no hay texto verificado.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CATALOG_SOURCE, CATALOG_VERSION, findCatalogEntry, type CatalogKind } from './data/catalog.es.js';

export interface CachedItemText {
  key: string;
  kind: CatalogKind;
  name: string;
  label: string;
  lang: string | null;
  siteDescription: string | null;
  siteEffect: string | null;
  numbers: string[];
  capturedAt: string;
}

export interface ItemTextCache {
  version: number;
  items: Record<string, CachedItemText>;
}

export interface ItemTextInput {
  kind: CatalogKind;
  name: string;
  label?: string | null;
  description?: string | null;
  effect?: string | null;
}

export interface ItemDescriptionView {
  kind: CatalogKind;
  key: string;
  nameEs: string;
  descriptionEs: string | null;
  effectEs: string | null;
  source: string;
  available: boolean;
  unavailableReason: string | null;
  /** Texto literal del sitio (inglés u otro idioma), solo si se leyó del DOM/tooltip. */
  siteText: { lang: string | null; description: string | null; effect: string | null } | null;
}

function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function itemTextKey(kind: string, name: string): string {
  return `${kind}:${norm(name)}`;
}

export function itemCacheFileFor(stateFile: string): string {
  return path.join(path.dirname(stateFile), 'item-descriptions.json');
}

/** Lee la caché privada de textos del sitio; estructura vacía si falta o está corrupta. */
export function readItemTextCache(file: string): ItemTextCache {
  try {
    if (!existsSync(file)) return { version: 1, items: {} };
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<ItemTextCache>;
    if (!parsed || typeof parsed !== 'object' || !parsed.items || typeof parsed.items !== 'object') {
      return { version: 1, items: {} };
    }
    return { version: 1, items: parsed.items as Record<string, CachedItemText> };
  } catch {
    return { version: 1, items: {} };
  }
}

/** Guarda en la caché privada los textos leídos del DOM/tooltip (nunca en el repo). */
export function recordItemTexts(
  file: string,
  items: readonly ItemTextInput[],
  options: { lang?: string | null; now?: Date } = {},
): number {
  const cache = readItemTextCache(file);
  const now = (options.now ?? new Date()).toISOString();
  let changed = 0;
  for (const item of items) {
    const description = item.description?.trim() || null;
    const effect = item.effect?.trim() || null;
    if (!description && !effect) continue;
    const key = itemTextKey(item.kind, item.name);
    const existing = cache.items[key];
    if (existing && existing.siteDescription === description && existing.siteEffect === effect && existing.lang === (options.lang ?? existing.lang ?? null)) {
      continue;
    }
    cache.items[key] = {
      key,
      kind: item.kind,
      name: item.name,
      label: item.label ?? item.name,
      lang: options.lang ?? existing?.lang ?? null,
      siteDescription: description,
      siteEffect: effect,
      numbers: extractNumbers([effect, description].filter(Boolean).join(' ')),
      capturedAt: now,
    };
    changed += 1;
  }
  if (changed > 0) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    } catch {
      // La caché es un extra: si no se puede escribir, la ficha sigue con el catálogo.
      return 0;
    }
  }
  return changed;
}

function extractNumbers(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/(?:[+-]\s*\d+(?:[.,]\d+)?\s*%?|\d+(?:[.,]\d+)?\s*%?)/g)) {
    const token = match[0].replace(/\s+/g, ' ').trim();
    if (token && !out.includes(token)) out.push(token);
  }
  return out.slice(0, 8);
}

function cacheLookup(cache: ItemTextCache | null, kind: CatalogKind, names: Array<string | null | undefined>): CachedItemText | null {
  if (!cache) return null;
  for (const name of names) {
    if (!name) continue;
    const hit = cache.items[itemTextKey(kind, name)];
    if (hit) return hit;
  }
  return null;
}

/** Resuelve nombre/descripción/efecto en español para un elemento del bruto. */
export function resolveItemDescription(item: ItemTextInput, cache: ItemTextCache | null = null): ItemDescriptionView {
  const catalog = findCatalogEntry(item.kind, [item.name, item.label]);
  const cached = cacheLookup(cache, item.kind, [item.name, item.label]);
  const numbers = cached?.numbers?.length ? cached.numbers : extractNumbers([item.effect, item.description].filter(Boolean).join(' '));
  const numericSuffix = numbers.length > 0 ? `Valores numéricos leídos en el sitio: ${numbers.join(', ')}.` : null;
  const siteText =
    item.description || item.effect || cached?.siteDescription || cached?.siteEffect
      ? {
          lang: cached?.lang ?? null,
          description: item.description ?? cached?.siteDescription ?? null,
          effect: item.effect ?? cached?.siteEffect ?? null,
        }
      : null;

  if (catalog) {
    return {
      kind: item.kind,
      key: catalog.key,
      nameEs: catalog.nameEs,
      descriptionEs: catalog.descriptionEs,
      effectEs: [catalog.effectEs, numericSuffix].filter(Boolean).join(' ') || null,
      source: catalog.source,
      available: true,
      unavailableReason: null,
      siteText,
    };
  }

  const key = itemTextKey(item.kind, item.name).split(':')[1] ?? norm(item.name);
  const label = (item.label || item.name || '').trim();
  const spanishSite = cached && cached.lang && cached.lang.toLowerCase().startsWith('es') && cached.siteDescription;
  if (spanishSite) {
    return {
      kind: item.kind,
      key,
      nameEs: label || cached.name,
      descriptionEs: cached.siteDescription,
      effectEs: [cached.siteEffect, numericSuffix].filter(Boolean).join(' ') || null,
      source: 'sitio-dom (es)',
      available: true,
      unavailableReason: null,
      siteText,
    };
  }

  const hasForeignText = Boolean(siteText?.description || cached?.siteDescription);
  return {
    kind: item.kind,
    key,
    nameEs: label || item.name,
    descriptionEs: null,
    effectEs: numericSuffix,
    source: 'no-disponible',
    available: false,
    unavailableReason: hasForeignText
      ? 'Solo hay texto del sitio en otro idioma (inglés); no se traduce por suposición.'
      : 'Sin descripción verificada en el catálogo ni en el DOM/tooltip del sitio.',
    siteText,
  };
}

export interface ChoiceTextInput {
  type?: string | null;
  label: string;
  weapon?: string | null;
  skill?: string | null;
  pet?: string | null;
  stat1?: string | null;
  stat1Value?: number | null;
  stat2?: string | null;
  stat2Value?: number | null;
}

/** Deduce clase y nombres de una opción/registro de subida («New weapon : Knife», «+12 in HP»). */
export function describeLevelUpChoice(choice: ChoiceTextInput, cache: ItemTextCache | null = null): ItemDescriptionView & { labelEs: string } {
  return resolveChoice(choice, cache) as ItemDescriptionView & { labelEs: string };
}

function resolveChoice(choice: ChoiceTextInput, cache: ItemTextCache | null): ItemDescriptionView & { labelEs: string } {
  const label = String(choice.label ?? '').trim();
  const lower = label.toLowerCase();
  let kind: CatalogKind = 'stat';
  let name = '';
  if (choice.weapon) {
    kind = 'weapon';
    name = choice.weapon;
  } else if (choice.skill) {
    kind = 'skill';
    name = choice.skill;
  } else if (choice.pet) {
    kind = 'pet';
    name = choice.pet;
  } else if (choice.stat1) {
    kind = 'stat';
    name = choice.stat1;
  } else if (/\bweapon\b|arma/i.test(lower)) {
    kind = 'weapon';
    name = /:\s*(.+)$/.exec(label)?.[1]?.trim() ?? '';
  } else if (/\b(skill|competencia|habilidad|t[eé]cnica)\b/i.test(lower)) {
    kind = 'skill';
    name = /:\s*(.+)$/.exec(label)?.[1]?.trim() ?? '';
  } else if (/\b(pet|mascota)\b/i.test(lower)) {
    kind = 'pet';
    name = /:\s*(.+)$/.exec(label)?.[1]?.trim() ?? '';
  } else {
    const statMatch = /([+-]?\d+)\s+in\s+(HP|health|Strength|Agility|Speed)|([+-]?\d+)\s+en\s+(Vida|Fuerza|Agilidad|Velocidad)/i.exec(label);
    if (statMatch) {
      name = statMatch[2] ?? statMatch[4] ?? '';
    }
  }

  // Subidas combinadas (dos estadísticas): la descripción de la primera y el detalle de ambas.
  const base = resolveItemDescription({ kind, name, label }, cache);
  let labelEs = base.nameEs;
  if (!choice.stat1 && !choice.stat2 && kind === 'stat') {
    const simple = /([+-]?\d+)\s+(?:in|en)\s+(?:HP|health|Strength|Agility|Speed|Vida|Fuerza|Agilidad|Velocidad)/i.exec(label);
    if (simple) labelEs = `${simple[1]} ${base.nameEs}`;
  }
  const parts: string[] = [];
  if (choice.stat1 || choice.stat2) {
    const s1 = choice.stat1 ? resolveItemDescription({ kind: 'stat', name: choice.stat1, label: choice.stat1 }, cache) : null;
    const s2 = choice.stat2 ? resolveItemDescription({ kind: 'stat', name: choice.stat2, label: choice.stat2 }, cache) : null;
    const v1 = choice.stat1Value ?? null;
    const v2 = choice.stat2Value ?? null;
    if (s1) parts.push(`${v1 !== null ? `+${v1}` : ''} ${s1.nameEs}`.trim());
    if (s2) parts.push(`${v2 !== null ? `+${v2}` : ''} ${s2.nameEs}`.trim());
    if (parts.length > 0) labelEs = parts.join(' y ');
  }
  return { ...base, labelEs };
}

/** Versión compacta para el historial de mejoras (levelUps[]) y opciones pendientes. */
export function describeChoiceForDisplay(choice: ChoiceTextInput, cache: ItemTextCache | null = null) {
  const resolved = describeLevelUpChoice(choice, cache);
  return {
    kind: resolved.kind,
    key: resolved.key,
    nameEs: resolved.nameEs,
    labelEs: resolved.labelEs,
    descriptionEs: resolved.descriptionEs,
    effectEs: resolved.effectEs,
    source: resolved.source,
    available: resolved.available,
    unavailableReason: resolved.unavailableReason,
  };
}

export { CATALOG_SOURCE, CATALOG_VERSION };
