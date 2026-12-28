// Bus de eventos tipado (Zod) del bot y del panel.
// - Publicación: el bot (u otro proceso) añade líneas JSON a data/events.jsonl
//   con rotación por tamaño; nunca lanza errores hacia el flujo del bot.
// - Consumo: el servidor del panel lee las líneas nuevas (EventTail), las mete
//   en un buffer en memoria acotado (EventHub) y las reparte por SSE.
// - Estado en vivo: LiveTracker deriva el estado por bruto solo con eventos
//   (misma lógica para el snapshot y para el directo; sin duplicar en el front).

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const NAME_MAX = 60;
const TEXT_MAX = 300;

const nullableShort = (max: number) => z.string().max(max).nullable();
const intOrNull = z.number().int().nullable();

const base = {
  runId: z.string().min(1).max(80),
  brute: nullableShort(NAME_MAX),
  account: nullableShort(32),
  ts: z.string().min(1).max(40),
};

export const liveEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('run_started'),
    data: z.object({
      mode: z.enum(['dry_run', 'real']),
      headless: z.boolean(),
      brutes: z.number().int().min(0).max(1000),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('brute_started'),
    data: z.object({
      phase: z.string().max(30),
      level: intOrNull,
      fightsLeft: intOrNull,
    }),
  }),
  z.object({
    ...base,
    type: z.literal('fight_started'),
    data: z.object({
      fightId: nullableShort(120),
      opponent: nullableShort(NAME_MAX),
      opponentLevel: intOrNull,
      planned: z.boolean(),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('fight_finished'),
    data: z.object({
      fightId: nullableShort(120),
      opponent: nullableShort(NAME_MAX),
      outcome: z.enum(['win', 'loss', 'unknown']),
      xpWon: intOrNull,
      fightsLeft: intOrNull,
      replaySaved: z.boolean(),
      replayId: nullableShort(120),
      planned: z.boolean(),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('level_up_pending'),
    data: z.object({ level: intOrNull }),
  }),
  z.object({
    ...base,
    type: z.literal('level_up_chosen'),
    data: z.object({
      status: z.enum(['completed', 'planned', 'paused', 'failed']),
      strategy: z.string().max(30),
      choiceLabel: nullableShort(120),
      choiceType: nullableShort(30),
      previousLevel: intOrNull,
      newLevel: intOrNull,
    }),
  }),
  z.object({
    ...base,
    type: z.literal('tournament_started'),
    data: z.object({ planned: z.boolean() }),
  }),
  z.object({
    ...base,
    type: z.literal('tournament_registered'),
    data: z.object({
      outcome: z.enum(['registered', 'already', 'unavailable', 'failed', 'planned', 'skipped']),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('tournament_result'),
    data: z.object({
      date: z.string().max(10),
      tournamentType: z.string().max(20),
      outcome: z.enum(['winner', 'eliminated', 'unknown']),
      place: intOrNull,
      wins: intOrNull,
      verified: z.boolean(),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('rank_changed'),
    data: z.object({
      change: z.enum(['rank_up', 'ascend', 'level_reset_unknown']),
      verified: z.boolean(),
      previousRank: intOrNull,
      newRank: intOrNull,
      previousLevel: intOrNull,
      newLevel: intOrNull,
      ascensions: intOrNull,
    }),
  }),
  z.object({
    ...base,
    type: z.literal('paused'),
    data: z.object({
      code: z.string().min(1).max(40),
      message: z.string().max(TEXT_MAX),
      reason: nullableShort(60),
      scope: z.enum(['run', 'brute', 'creation', 'level_up', 'tournament']),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('run_completed'),
    data: z.object({
      status: z.string().max(40),
      fightsCompleted: z.number().int().min(0),
      wins: z.number().int().min(0),
      losses: z.number().int().min(0),
      xpGained: z.number().int().min(0),
      levelUpsCompleted: z.number().int().min(0),
      tournamentsRegistered: z.number().int().min(0),
      durationMs: intOrNull,
    }),
  }),
]);

export type LiveEvent = z.infer<typeof liveEventSchema>;
export type LiveEventType = LiveEvent['type'];
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Evento listo para publicar: el runId/ts/account los pone el publicador. */
export type NewLiveEvent = DistributiveOmit<LiveEvent, 'runId' | 'ts'> & { ts?: string };
export type PublishInput = DistributiveOmit<LiveEvent, 'runId' | 'ts' | 'account'> & {
  account?: string | null;
  ts?: string;
};

export interface HubEvent {
  seq: number;
  event: LiveEvent;
}

// ---------------------------------------------------------------------------
// Saneado de textos (nombres del juego, mensajes)
// ---------------------------------------------------------------------------

/** Quita controles, etiquetas HTML y recorta. El frontend siempre escapa además. */
export function sanitizeText(value: unknown, maxLength = 160): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeName(value: unknown, maxLength = NAME_MAX): string | null {
  const text = sanitizeText(value, maxLength);
  return text.length > 0 ? text : null;
}

// ---------------------------------------------------------------------------
// Persistencia JSONL con rotación
// ---------------------------------------------------------------------------

export function rotateFile(file: string, maxFiles: number): void {
  try {
    if (maxFiles <= 0) {
      if (existsSync(file)) unlinkSync(file);
      return;
    }
    const oldest = `${file}.${maxFiles}`;
    if (existsSync(oldest)) unlinkSync(oldest);
    for (let i = maxFiles - 1; i >= 1; i -= 1) {
      const from = i === 1 ? file : `${file}.${i - 1}`;
      const to = `${file}.${i}`;
      if (existsSync(from)) renameSync(from, to);
    }
    if (existsSync(file)) unlinkSync(file);
  } catch {
    // Si no se puede rotar, se sigue escribiendo en el archivo actual.
  }
}

/** Añade una línea al archivo de eventos, rotando por tamaño. */
export function appendEventLine(file: string, line: string, maxBytes: number, maxFiles: number): boolean {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      size = 0;
    }
    if (maxBytes > 0 && size > 0 && size + line.length + 1 > maxBytes) rotateFile(file, maxFiles);
    appendFileSync(file, `${line}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export interface EventPublisherOptions {
  file: string;
  maxBytes: number;
  maxFiles: number;
  runId: string;
  account?: string | null;
  onError?: (message: string) => void;
}

/** Publicador del bot: valida con Zod y añade el evento a data/events.jsonl. */
export class EventPublisher {
  private warned = false;

  constructor(private readonly options: EventPublisherOptions) {}

  publish(input: PublishInput): LiveEvent | null {
    const candidate = {
      ...input,
      runId: this.options.runId,
      ts: input.ts ?? new Date().toISOString(),
      account: input.account ?? this.options.account ?? null,
    };
    const parsed = liveEventSchema.safeParse(candidate);
    if (!parsed.success) {
      this.warn(`evento inválido (${input.type}): ${parsed.error.issues[0]?.message ?? 'desconocido'}`);
      return null;
    }
    const event = parsed.data;
    const ok = appendEventLine(this.options.file, JSON.stringify(event), this.options.maxBytes, this.options.maxFiles);
    if (!ok) this.warn('no se pudo escribir el evento en disco');
    return event;
  }

  private warn(message: string): void {
    if (this.warned) return;
    this.warned = true;
    this.options.onError?.(message);
  }
}

/** Lee solo las líneas nuevas de un JSONL (con tolerancia a rotación/truncado). */
export class EventTail {
  private offset = 0;
  private inode: number | null = null;
  private remainder = '';

  constructor(private readonly file: string) {}

  /** Al arrancar: se salta lo antiguo y empieza cerca del final (RAM acotada). */
  skipToEnd(maxTailBytes: number): void {
    this.offset = 0;
    this.inode = null;
    this.remainder = '';
    try {
      const st = statSync(this.file);
      this.inode = st.ino;
      this.offset = Math.max(0, st.size - maxTailBytes);
    } catch {
      this.offset = 0;
    }
  }

  readNew(): LiveEvent[] {
    let st;
    try {
      st = statSync(this.file);
    } catch {
      return [];
    }
    if (st.size === 0) return [];
    if (this.inode !== null && (this.inode !== st.ino || st.size < this.offset)) {
      // Archivo rotado o truncado: se empieza de cero.
      this.offset = 0;
      this.remainder = '';
    }
    this.inode = st.ino;
    if (st.size <= this.offset) return [];
    const length = st.size - this.offset;
    const buffer = Buffer.allocUnsafe(length);
    let fd: number | null = null;
    try {
      fd = openSync(this.file, 'r');
      readSync(fd, buffer, 0, length, this.offset);
    } catch {
      return [];
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // sin recurso que cerrar
        }
      }
    }
    this.offset += length;
    const chunk = this.remainder + buffer.toString('utf8');
    const lines = chunk.split('\n');
    this.remainder = lines.pop() ?? '';
    const events: LiveEvent[] = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      try {
        const parsed = liveEventSchema.safeParse(JSON.parse(line));
        if (parsed.success) events.push(parsed.data);
      } catch {
        // Línea corrupta o incompleta: se ignora.
      }
    }
    return events;
  }
}

/** Buffer circular en memoria de eventos con suscriptores (para SSE). */
export class EventHub {
  private buffer: HubEvent[] = [];
  private seq = 0;
  private readonly listeners = new Set<(entry: HubEvent) => void>();

  constructor(private readonly maxBuffer = 500) {}

  get lastSeq(): number {
    return this.seq;
  }

  ingest(event: LiveEvent): HubEvent {
    this.seq += 1;
    const entry: HubEvent = { seq: this.seq, event };
    this.buffer.push(entry);
    if (this.buffer.length > this.maxBuffer) this.buffer.splice(0, this.buffer.length - this.maxBuffer);
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Un suscriptor roto no afecta al resto.
      }
    }
    return entry;
  }

  /** ¿El buffer aún permite reanudar exactamente después de `lastSeq`? */
  canResume(lastSeq: number): boolean {
    if (!Number.isInteger(lastSeq) || lastSeq < 0) return false;
    if (lastSeq === this.seq) return true;
    if (this.buffer.length === 0) return false;
    const first = this.buffer[0];
    if (!first) return false;
    return lastSeq >= first.seq - 1 && lastSeq <= this.seq;
  }

  since(lastSeq: number): HubEvent[] {
    return this.buffer.filter((entry) => entry.seq > lastSeq);
  }

  recent(limit = 50): HubEvent[] {
    return this.buffer.slice(-limit);
  }

  subscribe(listener: (entry: HubEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

// ---------------------------------------------------------------------------
// Estado en vivo por bruto (derivado solo de eventos)
// ---------------------------------------------------------------------------

export type LiveStatus = 'idle' | 'fighting' | 'leveling' | 'tournament' | 'paused';

export interface LiveTimelineEntry {
  seq: number;
  ts: string;
  type: LiveEventType;
  text: string;
}

export interface LiveFight {
  id: string | null;
  opponent: string | null;
  opponentLevel: number | null;
  startedAt: string;
  planned: boolean;
}

export interface LiveResult {
  outcome: 'win' | 'loss' | 'unknown';
  opponent: string | null;
  xpWon: number | null;
  at: string;
  replayId: string | null;
  replaySaved: boolean;
  planned: boolean;
}

export interface LiveBrute {
  name: string;
  status: LiveStatus;
  fight: LiveFight | null;
  lastResult: LiveResult | null;
  levelUp: { status: string; at: string; label: string | null } | null;
  tournament: { outcome: string; at: string } | null;
  paused: { code: string; message: string; at: string } | null;
  timeline: LiveTimelineEntry[];
  lastEventAt: string | null;
  runId: string | null;
  account: string | null;
}

export interface LiveSnapshot {
  updatedAt: string;
  activeRun: { runId: string; mode: 'dry_run' | 'real'; startedAt: string; account: string | null } | null;
  lastEventAt: string | null;
  brutes: LiveBrute[];
  counts: { brutes: number; fighting: number; leveling: number; tournament: number; paused: number };
}

const TIMELINE_MAX = 20;

function newLiveBrute(name: string): LiveBrute {
  return {
    name,
    status: 'idle',
    fight: null,
    lastResult: null,
    levelUp: null,
    tournament: null,
    paused: null,
    timeline: [],
    lastEventAt: null,
    runId: null,
    account: null,
  };
}

/** Texto corto y legible para la línea de tiempo (se sanea aquí). */
export function describeLiveEvent(event: LiveEvent): string {
  switch (event.type) {
    case 'run_started': {
      const d = event.data;
      return `Ejecución iniciada (${d.mode === 'dry_run' ? 'simulación' : 'real'}${d.headless ? ', headless' : ''})`;
    }
    case 'brute_started': {
      const d = event.data;
      return `Revisando bruto (${sanitizeText(d.phase, 30)}${d.fightsLeft !== null ? `, ${d.fightsLeft} combates` : ''})`;
    }
    case 'fight_started': {
      const d = event.data;
      return d.planned
        ? `Simulación: combate planificado contra ${sanitizeText(d.opponent, 30) || 'oponente'}`
        : `Combate iniciado contra ${sanitizeText(d.opponent, 30) || 'oponente'}${d.opponentLevel !== null ? ` (nivel ${d.opponentLevel})` : ''}`;
    }
    case 'fight_finished': {
      const d = event.data;
      if (d.planned) return 'Simulación: combate no enviado';
      const result = d.outcome === 'win' ? 'ganado' : d.outcome === 'loss' ? 'perdido' : 'con resultado desconocido';
      return `Combate ${result} contra ${sanitizeText(d.opponent, 30) || 'oponente'}${d.xpWon !== null ? ` · +${d.xpWon} XP` : ''}`;
    }
    case 'level_up_pending': {
      const d = event.data;
      return `Subida de nivel pendiente${d.level !== null ? ` (nivel ${d.level})` : ''}`;
    }
    case 'level_up_chosen': {
      const d = event.data;
      if (d.status === 'completed') {
        return `Mejora elegida: ${sanitizeText(d.choiceLabel, 40) || 'mejora'} (${sanitizeText(d.strategy, 20)})`;
      }
      if (d.status === 'planned') {
        return `Mejora recomendada: ${sanitizeText(d.choiceLabel, 40) || 'mejora'}`;
      }
      return `Subida de nivel ${d.status === 'paused' ? 'pausada' : 'fallida'}`;
    }
    case 'tournament_started': {
      return event.data.planned ? 'Simulación: inscripción a torneo planificada' : 'Inscripción a torneo iniciada';
    }
    case 'tournament_registered': {
      const labels: Record<string, string> = {
        registered: 'Torneo: inscrito',
        already: 'Torneo: ya inscrito',
        unavailable: 'Torneo no disponible',
        failed: 'Torneo: fallo al inscribir',
        planned: 'Simulación: torneo planificado',
        skipped: 'Torneo: inscripción omitida',
      };
      return labels[event.data.outcome] ?? 'Torneo';
    }
    case 'tournament_result': {
      const d = event.data;
      const outcome = d.outcome === 'winner' ? 'ganado' : d.outcome === 'eliminated' ? 'eliminado' : 'resultado desconocido';
      const place = d.place !== null ? ` · puesto ${d.place}` : '';
      return `Torneo ${sanitizeText(d.date, 10)}: ${outcome}${place}${d.verified ? '' : ' (sin verificar)'}`;
    }
    case 'rank_changed': {
      const d = event.data;
      if (d.change === 'rank_up') return 'Subida de rango: el bruto vuelve a nivel 1';
      if (d.change === 'ascend') return 'Ascensión: el bruto vuelve a nivel 1';
      return 'Reinicio de nivel detectado (rango sin verificar)';
    }
    case 'paused': {
      const d = event.data;
      return `Pausa (${sanitizeText(d.code, 30)}): ${sanitizeText(d.message, 120)}`;
    }
    case 'run_completed': {
      const d = event.data;
      return `Ejecución terminada: ${sanitizeText(d.status, 30)} · ${d.fightsCompleted} combates · ${d.wins}V/${d.losses}D · ${d.xpGained} XP`;
    }
  }
}

/** Deriva estado por bruto a partir de eventos; memoria acotada (timeline 20). */
export class LiveTracker {
  private readonly brutes = new Map<string, LiveBrute>();
  private activeRun: LiveSnapshot['activeRun'] = null;
  private lastEventAt: string | null = null;
  private lastSeq = 0;

  /** Precarga nombres de brutos conocidos (de state.json) como idle. */
  seedBruteNames(names: readonly string[]): void {
    for (const name of names) {
      const clean = sanitizeName(name);
      if (clean && !this.brutes.has(clean)) this.brutes.set(clean, newLiveBrute(clean));
    }
  }

  apply(entry: HubEvent): void {
    const { seq, event } = entry;
    if (seq <= this.lastSeq) return;
    this.lastSeq = seq;
    this.lastEventAt = event.ts;
    const text = describeLiveEvent(event);
    if (event.type === 'run_started') {
      this.activeRun = { runId: event.runId, mode: event.data.mode, startedAt: event.ts, account: event.account };
    } else if (event.type === 'run_completed') {
      if (this.activeRun?.runId === event.runId) this.activeRun = null;
      // Al cerrar la ejecución ningún bruto queda "en curso".
      for (const brute of this.brutes.values()) {
        if (brute.status === 'fighting' || brute.status === 'leveling' || brute.status === 'tournament') {
          brute.status = brute.paused ? 'paused' : 'idle';
        }
        brute.fight = null;
      }
    }

    const name = sanitizeName(event.brute);
    if (!name) return;
    let brute = this.brutes.get(name);
    if (!brute) {
      brute = newLiveBrute(name);
      this.brutes.set(name, brute);
    }
    brute.lastEventAt = event.ts;
    brute.runId = event.runId;
    if (event.account !== null) brute.account = event.account;
    if (event.type !== 'run_started' && event.type !== 'run_completed') {
      brute.timeline.unshift({ seq, ts: event.ts, type: event.type, text });
      if (brute.timeline.length > TIMELINE_MAX) brute.timeline.length = TIMELINE_MAX;
    }

    switch (event.type) {
      case 'brute_started':
        brute.status = 'idle';
        brute.fight = null;
        brute.paused = null;
        break;
      case 'fight_started':
        brute.status = 'fighting';
        brute.paused = null;
        brute.fight = {
          id: event.data.fightId,
          opponent: event.data.opponent,
          opponentLevel: event.data.opponentLevel,
          startedAt: event.ts,
          planned: event.data.planned,
        };
        break;
      case 'fight_finished':
        brute.status = 'idle';
        brute.fight = null;
        brute.lastResult = {
          outcome: event.data.outcome,
          opponent: event.data.opponent,
          xpWon: event.data.xpWon,
          at: event.ts,
          replayId: event.data.replayId,
          replaySaved: event.data.replaySaved,
          planned: event.data.planned,
        };
        break;
      case 'level_up_pending':
        brute.status = 'leveling';
        brute.paused = null;
        brute.levelUp = { status: 'pending', at: event.ts, label: null };
        break;
      case 'level_up_chosen':
        brute.status = event.data.status === 'paused' || event.data.status === 'failed' ? 'paused' : 'idle';
        brute.levelUp = { status: event.data.status, at: event.ts, label: event.data.choiceLabel };
        if (brute.status === 'paused') {
          brute.paused = {
            code: `level_up_${event.data.status}`,
            message: event.data.choiceLabel ? `Mejora: ${event.data.choiceLabel}` : 'Subida de nivel sin completar',
            at: event.ts,
          };
        }
        break;
      case 'tournament_started':
        brute.status = 'tournament';
        brute.paused = null;
        break;
      case 'tournament_registered':
        brute.status = event.data.outcome === 'failed' ? 'paused' : 'idle';
        brute.tournament = { outcome: event.data.outcome, at: event.ts };
        if (brute.status === 'paused') {
          brute.paused = { code: 'tournament_failed', message: 'No se pudo inscribir en el torneo', at: event.ts };
        }
        break;
      case 'tournament_result':
        brute.tournament = { outcome: event.data.outcome, at: event.ts };
        break;
      case 'rank_changed':
        // El cambio de rango no altera el estado de combate; queda en el timeline del evento.
        break;
      case 'paused':
        brute.status = 'paused';
        brute.fight = null;
        brute.paused = { code: event.data.code, message: event.data.message, at: event.ts };
        break;
      default:
        break;
    }
  }

  getActiveRun(): LiveSnapshot['activeRun'] {
    return this.activeRun;
  }

  getBrute(name: string): LiveBrute | null {
    return this.brutes.get(name) ?? null;
  }

  counts(): LiveSnapshot['counts'] {
    const counts = { brutes: this.brutes.size, fighting: 0, leveling: 0, tournament: 0, paused: 0 };
    for (const brute of this.brutes.values()) {
      if (brute.status !== 'idle') counts[brute.status] += 1;
    }
    return counts;
  }

  snapshot(): LiveSnapshot {
    const brutes = [...this.brutes.values()].sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
    return {
      updatedAt: new Date().toISOString(),
      activeRun: this.activeRun,
      lastEventAt: this.lastEventAt,
      brutes,
      counts: this.counts(),
    };
  }
}

export function liveEventToJson(entry: HubEvent): string {
  return JSON.stringify({ seq: entry.seq, ...entry.event });
}
