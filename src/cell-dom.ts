// Lectura del DOM real de la celda y del destino del bruto (My Brute / EternalTwin).
// Ver docs/cell-dom.md para la ubicación exacta de cada dato.
// - extractCellRaw / extractDestinyRaw se ejecutan dentro de la página (Playwright
//   page.evaluate) y solo leen el DOM; no hacen fetch ni escuchan la red.
// - buildCellProfile es puro (sin DOM) y se prueba con fixtures HTML en tests.

import type { RawTournamentRow } from './tournaments.js';

export type ItemKind = 'weapon' | 'skill' | 'pet' | 'stat';

export interface ProfileItem {
  kind: ItemKind;
  /** Identificador/nombre tal como lo muestra el sitio (p. ej. "Knife", "Treat"). */
  name: string;
  /** Etiqueta legible en español para la ficha. */
  label: string;
  /** Descripción tomada del tooltip del DOM; null si el sitio no la expone. */
  description: string | null;
  /** Línea(s) de efecto leídas del tooltip (texto literal del sitio). */
  effect?: string | null;
  /** Icono capturado del DOM como data URL PNG; null si no se pudo capturar. */
  icon: string | null;
}

export interface FateEntry {
  level: number;
  kind: ItemKind;
  name: string;
  label: string;
}

export interface SiteFight {
  fightId: string | null;
  text: string;
  outcome: 'win' | 'loss' | 'levelup' | 'unknown';
  xp: number | null;
}

export interface CellDomSelectors {
  main: string;
  levelHeading: string;
  rankLink: string;
  skillIcon: string;
  fightLink: string;
  logIcon: string;
  /** Tabla de /:bruto/tournaments (fecha, enlace/tipo, puesto) y respaldo de enlaces. */
  tournamentsTable?: string;
  tournamentsRow?: string;
  tournamentsDate?: string;
  tournamentsLink?: string;
  tournamentsResult?: string;
  tournamentsFallbackLink?: string;
}

export interface RawSkillIcon {
  alt: string;
  src: string;
  owned: boolean;
  width: number;
}

export interface RawCell {
  bodyText: string;
  levelText: string | null;
  xpLabel: string | null;
  destiny: string | null;
  rankHref: string | null;
  rankText: string | null;
  skillIcons: RawSkillIcon[];
  visual: { alt: string; isPngDataUrl: boolean; width: number; height: number; naturalWidth: number; naturalHeight: number } | null;
  fights: Array<{ fightId: string | null; text: string; iconSrc: string | null; xpText: string | null }>;
}

export interface RawDestiny {
  entries: Array<{ level: number; verb: string; name: string }>;
}

export interface CellProfile {
  level: number | null;
  hp: number | null;
  strength: number | null;
  agility: number | null;
  speed: number | null;
  destiny: string | null;
  xpCurrent: number | null;
  xpNeeded: number | null;
  rank: number | null;
  rankingPosition: number | null;
  weapons: string[];
  skills: string[];
  pets: string[];
  items: ProfileItem[];
  fate: FateEntry[];
  fights: SiteFight[];
  /** Idioma de la página en la que se leyeron los tooltips (p. ej. "en"). */
  lang?: string | null;
}

/** Se ejecuta en la página de la celda. Recibe un único objeto serializable. */
export function extractCellRaw(args: { sel: CellDomSelectors; brute: string }): RawCell {
  const { sel, brute } = args;
  const main = (document.querySelector(sel.main) || document.body) as HTMLElement;
  const bodyText = main.innerText || '';
  const clean = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();

  const headings = [...main.querySelectorAll(sel.levelHeading)];
  const heading = headings.find((h) => /^(Level|Nivel)\s+\d+$/i.test(clean(h.textContent))) || null;
  const levelText = heading ? clean(heading.textContent) : null;

  let xpLabel: string | null = null;
  if (heading) {
    const holder = heading.parentElement;
    const card = heading.closest('.MuiPaper-root') || main;
    const xpEl = holder?.querySelector('[aria-label*="/"]') || card.querySelector('[aria-label*="/"]');
    const label = xpEl?.getAttribute('aria-label') ?? null;
    if (label && /^\d+\s*\/\s*\d+$/.test(label.trim())) xpLabel = label.trim();
  }

  // Clase/destino (p. ej. "Padawan"): <p> corto en la misma fila que el nivel.
  let destiny: string | null = null;
  if (heading) {
    const row = heading.parentElement?.parentElement;
    if (row) {
      for (const p of [...row.querySelectorAll('p')]) {
        const t = clean(p.textContent);
        if (t && t.length <= 30 && !/level|nivel|health|points?|points? de vie|experience|expérience/i.test(t)) {
          destiny = t;
          break;
        }
      }
    }
  }

  const rankLink = main.querySelector(sel.rankLink) as HTMLAnchorElement | null;

  const skillIcons: RawSkillIcon[] = [];
  for (const img of [...main.querySelectorAll(sel.skillIcon)]) {
    const alt = clean(img.getAttribute('alt'));
    const src = img.getAttribute('src') || '';
    const box = img.getBoundingClientRect();
    if (!alt || box.width < 8) continue;
    const parent = img.parentElement;
    const opacity = parent ? Number.parseFloat(getComputedStyle(parent).opacity || '1') : 1;
    skillIcons.push({ alt, src, owned: Number.isFinite(opacity) ? opacity > 0.6 : true, width: Math.round(box.width) });
  }

  // Personaje: <img alt="<bruto>" src="data:image/png;base64,...">; el más grande es el de la celda.
  let visual: RawCell['visual'] = null;
  for (const img of [...main.querySelectorAll('img')]) {
    if (img.getAttribute('alt') !== brute) continue;
    const src = img.getAttribute('src') || '';
    const box = img.getBoundingClientRect();
    const candidate = {
      alt: brute,
      isPngDataUrl: /^data:image\/png;base64,/.test(src),
      width: Math.round(box.width),
      height: Math.round(box.height),
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    };
    if (!visual || candidate.width > visual.width) visual = candidate;
  }

  const fights: RawCell['fights'] = [];
  const seen = new Set<string>();
  for (const a of [...main.querySelectorAll(sel.fightLink)]) {
    const href = a.getAttribute('href') || '';
    const match = /\/fight\/([^/?#]+)/.exec(href);
    const fightId = match?.[1] ?? null;
    if (fightId) {
      if (seen.has(fightId)) continue;
      seen.add(fightId);
    }
    const card = a.closest('.MuiPaper-root') || a.parentElement;
    const cardText = clean((card as HTMLElement | null)?.innerText);
    const iconSrc = card?.querySelector(sel.logIcon)?.getAttribute('src') ?? null;
    const xpMatch = /(\d+)\s+experience points? gained/i.exec(cardText) || /(\d+)\s+puntos? de experiencia/i.exec(cardText);
    fights.push({ fightId, text: clean(a.textContent), iconSrc, xpText: xpMatch ? `${xpMatch[1]} xp` : null });
    if (fights.length >= 12) break;
  }

  return { bodyText, levelText, xpLabel, destiny, rankHref: rankLink?.getAttribute('href') ?? null, rankText: rankLink ? clean(rankLink.innerText) : null, skillIcons, visual, fights };
}

/** Se ejecuta en la página /:bruto/destiny: entradas "Level N | New weapon : Knife". */
export function extractDestinyRaw(sel: { main: string }): RawDestiny {
  const main = document.querySelector(sel.main) || document.body;
  const clean = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
  const entries: RawDestiny['entries'] = [];
  for (const aside of [...main.querySelectorAll('li > aside')]) {
    const heads = [...aside.querySelectorAll('h6')].map((h) => clean(h.textContent));
    const verb = clean(aside.querySelector('span')?.textContent);
    if (heads.length < 2 || !verb) continue;
    const level = Number.parseInt((/(\d+)/.exec(heads[0] ?? '') || [])[1] ?? '', 10);
    if (!Number.isFinite(level)) continue;
    entries.push({ level, verb, name: heads[1] ?? '' });
  }
  return { entries };
}

const STAT_ES: Record<string, string> = { HP: 'Vida', Strength: 'Fuerza', Agility: 'Agilidad', Speed: 'Velocidad' };

/** Convierte las entradas del destino en hitos de nivel y objetos poseídos. */
export function parseFate(entries: RawDestiny['entries']): FateEntry[] {
  const fate: FateEntry[] = [];
  for (const entry of entries) {
    const verb = entry.verb.replace(/\s+/g, ' ').trim();
    const name = entry.name.trim();
    if (!name) continue;
    if (/^new weapon/i.test(verb)) fate.push({ level: entry.level, kind: 'weapon', name, label: name });
    else if (/^new skill/i.test(verb)) fate.push({ level: entry.level, kind: 'skill', name, label: name });
    else if (/^new pet/i.test(verb)) fate.push({ level: entry.level, kind: 'pet', name, label: name });
    else {
      const stat = /^([+-]?\d+)\s+in\s+(HP|Strength|Agility|Speed)$/i.exec(`${verb} ${name}`);
      if (stat) {
        const raw = stat[2] ?? '';
        const key = Object.keys(STAT_ES).find((k) => k.toLowerCase() === raw.toLowerCase()) || raw;
        fate.push({ level: entry.level, kind: 'stat', name: key, label: `${stat[1]} en ${STAT_ES[key] ?? key}` });
      }
    }
  }
  // El sitio puede repetir la misma entrada en varias ramas del árbol de destino.
  const seen = new Set<string>();
  return fate.filter((entry) => {
    const key = `${entry.level}|${entry.kind}|${norm(entry.name)}|${entry.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function prettyCamel(id: string): string {
  return id
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export interface ProfileInputs {
  raw: RawCell;
  destiny: RawDestiny | null;
  /** Tooltip (nombre + descripción + efecto) por nombre normalizado del icono de habilidad. */
  skillDetails?: Record<string, { title: string; description: string; effect?: string | null }>;
  /** Idioma de la página al leer los tooltips. */
  lang?: string | null;
  /** Icono capturado del DOM (data URL PNG) por nombre normalizado (alt del icono). */
  skillIcons?: Record<string, string>;
}

/** Parser puro: construye el perfil del bruto desde lo leído en la celda y el destino. */
export function buildCellProfile(input: ProfileInputs): CellProfile {
  const { raw, destiny } = input;
  const body = raw.bodyText || '';
  const num = (re: RegExp): number | null => {
    const m = re.exec(body);
    const v = m?.[1] !== undefined ? Number.parseInt(m[1], 10) : NaN;
    return Number.isFinite(v) ? v : null;
  };

  const level = raw.levelText ? Number.parseInt((/(\d+)/.exec(raw.levelText) || [])[1] ?? '', 10) : num(/\b(?:Level|Nivel)\s+(\d+)\b/i);
  const hp = num(/(\d+)\s*health points/i) ?? num(/(\d+)\s*puntos? de vida/i);
  const strength = num(/Strength\s*:\s*(\d+)/i) ?? num(/Fuerza\s*:\s*(\d+)/i);
  const agility = num(/Agility\s*:\s*(\d+)/i) ?? num(/Agilidad\s*:\s*(\d+)/i);
  const speed = num(/Speed\s*:\s*(\d+)/i) ?? num(/Velocidad\s*:\s*(\d+)/i);

  let xpCurrent: number | null = null;
  let xpNeeded: number | null = null;
  const xp = raw.xpLabel ? /^(\d+)\s*\/\s*(\d+)$/.exec(raw.xpLabel.trim()) : null;
  if (xp) {
    xpCurrent = Number.parseInt(xp[1] ?? '', 10);
    xpNeeded = Number.parseInt(xp[2] ?? '', 10);
  }

  const rankMatch = raw.rankHref ? /\/ranking\/(\d+)/.exec(raw.rankHref) : null;
  const rankNum = rankMatch ? Number.parseInt(rankMatch[1] ?? '', 10) : NaN;
  const rank = Number.isFinite(rankNum) && rankNum >= 0 && rankNum <= 11 ? rankNum : null;
  const posMatch = raw.rankText ? /(\d[\d.,\s]*)/.exec(raw.rankText.replace(/Ranking\s*:?/i, '')) : null;
  const rankingPosition = posMatch ? Number.parseInt(posMatch[1]!.replace(/[^\d]/g, ''), 10) : null;

  const fate = destiny ? parseFate(destiny.entries) : [];
  const details = input.skillDetails ?? {};
  const icons = input.skillIcons ?? {};

  const items: ProfileItem[] = [];
  const seen = new Set<string>();
  const addItem = (item: ProfileItem): void => {
    const key = `${item.kind}:${norm(item.name)}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };
  const skillDetailFor = (name: string): { title: string; description: string; effect?: string | null } | undefined => {
    const key = norm(name);
    return details[key] ?? Object.entries(details).find(([k]) => k === key || k.includes(key) || key.includes(k))?.[1];
  };
  const iconFor = (alt: string): string | null => icons[norm(alt)] ?? null;

  for (const entry of fate) {
    if (entry.kind === 'stat') {
      addItem({ kind: 'stat', name: entry.name, label: entry.label, description: null, icon: null });
      continue;
    }
    if (entry.kind === 'skill') {
      const detail = skillDetailFor(entry.name);
      addItem({ kind: 'skill', name: detail?.title || entry.name, label: detail?.title || entry.name, description: detail?.description || null, effect: detail?.effect ?? null, icon: iconFor(entry.name) });
    } else {
      addItem({ kind: entry.kind, name: entry.name, label: entry.name, description: null, icon: null });
    }
  }
  for (const icon of raw.skillIcons) {
    if (!icon.owned) continue;
    const normAlt = norm(icon.alt);
    if (seen.has(`skill:${normAlt}`)) continue;
    const detail = details[normAlt];
    addItem({ kind: 'skill', name: detail?.title || prettyCamel(icon.alt), label: detail?.title || prettyCamel(icon.alt), description: detail?.description || null, effect: detail?.effect ?? null, icon: icons[normAlt] ?? null });
  }

  const byKind = (kind: ItemKind): string[] => items.filter((item) => item.kind === kind).map((item) => item.name);
  const fights: SiteFight[] = raw.fights.map((fight) => {
    const icon = fight.iconSrc ?? '';
    const outcome: SiteFight['outcome'] = /win/i.test(icon) ? 'win' : /lose/i.test(icon) ? 'loss' : /up/i.test(icon) ? 'levelup' : 'unknown';
    const xpMatch = fight.xpText ? /(\d+)/.exec(fight.xpText) : null;
    return { fightId: fight.fightId, text: fight.text, outcome, xp: xpMatch ? Number.parseInt(xpMatch[1] ?? '', 10) : null };
  });

  return {
    level,
    hp,
    strength,
    agility,
    speed,
    destiny: raw.destiny,
    xpCurrent,
    xpNeeded,
    rank,
    rankingPosition,
    weapons: byKind('weapon'),
    skills: byKind('skill'),
    pets: byKind('pet'),
    items,
    fate,
    fights,
    lang: input.lang ?? null,
  };
}

/** Extrae un base64 PNG de un data URL; null si no es un PNG data URL válido. */
export function decodePngDataUrl(src: string | null | undefined): Buffer | null {
  if (!src) return null;
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(src.trim());
  if (!match?.[1]) return null;
  try {
    const buf = Buffer.from(match[1], 'base64');
    if (buf.length < 8 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
    if (buf.length > 3 * 1024 * 1024) return null;
    return buf;
  } catch {
    return null;
  }
}

/** Lee ancho/alto de la cabecera IHDR de un PNG. */
export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export interface TournamentDomSelectors {
  main: string;
  table: string;
  row: string;
  date: string;
  link: string;
  result: string;
  fallbackLink: string;
}

/**
 * Extrae las filas de la tabla real de /:bruto/tournaments (DOM verificado el
 * 2026-12-23): Date (th, DD/MM/YYYY) | Tournament (a[href*="/tournament/"]) |
 * Result (td, puesto ordinal). Si no hay tabla, usa los enlaces visibles como respaldo.
 */
export function extractTournamentRowsRaw(args: { sel: TournamentDomSelectors }): RawTournamentRow[] {
  const s = args.sel;
  const root = (document.querySelector(s.main) || document.querySelector('#root') || document.body) as HTMLElement;
  const clean = (value: string | null | undefined): string => String(value ?? '').replace(/\s+/g, ' ').trim();
  const rows: RawTournamentRow[] = [];
  const seen = new Set<string>();
  for (const table of [...root.querySelectorAll(s.table)]) {
    for (const tr of [...table.querySelectorAll(s.row)]) {
      const link = tr.querySelector(s.link);
      const dateNode = tr.querySelector(s.date);
      const resultNode = tr.querySelector(s.result);
      const date = clean(dateNode?.textContent);
      const label = clean(link?.textContent || tr.querySelector('td:nth-child(2)')?.textContent);
      const href = link?.getAttribute('href') ?? null;
      const result = clean(resultNode?.textContent);
      if (!date && !label) continue;
      const key = `${date}|${href ?? ''}|${result}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ date, label, href, result });
    }
  }
  if (rows.length === 0) {
    for (const link of [...root.querySelectorAll(s.fallbackLink)]) {
      const href = link.getAttribute('href') ?? null;
      const label = clean(link.textContent);
      const ctx = clean(link.closest('tr, li')?.textContent || link.parentElement?.textContent);
      if (!label && !ctx) continue;
      const key = `${href ?? ''}|${ctx}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ordinal = /\b\d{1,6}(?:st|nd|rd|th)\b/i.exec(ctx);
      rows.push({ date: ctx, label, href, result: ordinal ? ordinal[0] : '' });
    }
  }
  return rows.slice(0, 40);
}
