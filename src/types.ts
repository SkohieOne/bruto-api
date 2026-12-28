// Tipos compartidos del resumen de ejecución y de la máquina de estados.

export type RunStatus =
  | 'completed'
  | 'completed_with_errors'
  | 'skipped_window'
  | 'paused_locked'
  | 'paused_auth'
  | 'paused_challenge'
  | 'paused_rate_limit'
  | 'paused_http'
  | 'paused_selector'
  | 'paused_level_up'
  | 'paused_creation'
  | 'failed'
  | 'aborted';

export type BruteRunStatus = 'completed' | 'partial' | 'skipped' | 'failed' | 'planned';

import type { LevelUpStrategy } from './levelup-strategies.js';

export type LevelUpRunStrategy = LevelUpStrategy;

/** Resultado de una subida de nivel (una por elemento; puede haber varias por bruto y run). */
export interface LevelUpRunSummary {
  strategy: LevelUpRunStrategy;
  status: 'completed' | 'planned' | 'paused' | 'failed';
  choiceId: string | null;
  choiceLabel: string | null;
  choiceType: string | null;
  /** Categoría elegida por la estrategia de prioridad (pet/skill/weapon/stats). */
  choiceCategory?: string | null;
  previousLevel: number | null;
  newLevel: number | null;
  /** Combates que la celda muestra tras la mejora (0 si no desbloqueó ninguno). */
  unlockedFights: number | null;
  reason: string | null;
  /** Auditoría del motor smart (motor clásico: ausente). */
  engineVersion?: string | null;
  profile?: string | null;
  confidence?: number | null;
  lowConfidence?: boolean;
  recommendationOnly?: boolean;
  alternatives?: {
    index: number;
    choiceId: string | null;
    label: string | null;
    type: string;
    total: number;
    known: boolean;
    breakdown: { effect: number; synergy: number; diminishing: number; phase: number; risk: number };
    notes: string[];
  }[];
}

/** Detalle por bruto de una ejecución. */
export interface BruteRunSummary {
  brute: string;
  fightsAttempted: number;
  fightsCompleted: number;
  fightsFailed: number;
  fightsSkipped: boolean;
  fightsPlanned: number;
  wins: number;
  losses: number;
  xpGained: number;
  fightsLeftBefore: number | null;
  fightsLeftAfter: number | null;
  levelUpPending: boolean;
  levelUps: LevelUpRunSummary[];
  tournamentAttempted: number;
  tournamentRegistered: boolean;
  tournamentFailed: boolean;
  tournamentSkipped: boolean;
  tournamentPlanned: boolean;
  skippedReasons: string[];
  error: string | null;
}

/** Resumen final de una ejecución (se guarda en state.json, últimos 30). */
export interface RunSummary {
  runId: string;
  startedAt: string;
  finishedAt: string | null;
  mode: {
    dryRun: boolean;
    headless: boolean;
  };
  status: RunStatus;
  gameDate: string;
  bruteFilter: string | null;
  brutesDiscovered: number;
  brutesSelected: number;
  /** Brutos seleccionados que entraron en el procesamiento. */
  brutesProcessed: number;
  /** Brutos sin ninguna acción completada ni planificada. */
  brutesSkipped: number;
  /** Brutos con un error propio (no de pausa global). */
  brutesFailed: number;
  /** Envíos de combate intentados en modo real. */
  fightsAttempted: number;
  /** Combates confirmados (respuesta 2xx o página de combate alcanzada). */
  fightsCompleted: number;
  fightsFailed: number;
  /** Brutos a los que se omitió el bucle de combates (nivel pendiente, tope, límite, sin combates, dry-run). */
  fightsSkipped: number;
  fightsPlanned: number;
  wins: number;
  losses: number;
  xpGained: number;
  tournamentsAttempted: number;
  tournamentsRegistered: number;
  tournamentsSkipped: number;
  tournamentsFailed: number;
  tournamentsPlanned: number;
  levelUpsCompleted: number;
  levelUpsPlanned: number;
  levelUpsPaused: number;
  levelUpsFailed: number;
  /** Creación de brutos y compra de slots con oro. */
  creationsCompleted: number;
  creationsPlanned: number;
  creationsFailed: number;
  slotPurchasesCompleted: number;
  slotPurchasesPlanned: number;
  /** Motivos de pausa/omisión de creación (p. ej. name_taken, no_slots, insufficient_funds). */
  creationReasons: string[];
  actionsExecuted: number;
  actionsSimulated: number;
  actionsLimitReached: boolean;
  details: BruteRunSummary[];
  errors: string[];
  notificationEvents: string[];
}

/** Estado de un bruto en el resumen diario: se deriva de sus contadores. */
export function deriveBruteStatus(detail: BruteRunSummary): BruteRunStatus {
  if (detail.error) return 'failed';
  // Acción enviada sin resultado confirmado (pausa global a mitad de combate/inscripción).
  if (detail.fightsAttempted > detail.fightsCompleted + detail.fightsFailed) return 'partial';
  if (detail.tournamentAttempted > 0 && !detail.tournamentRegistered && !detail.tournamentFailed && !detail.tournamentSkipped) {
    return 'partial';
  }
  if (detail.fightsCompleted > 0 || detail.tournamentRegistered) return 'completed';
  if (detail.fightsPlanned > 0 || detail.tournamentPlanned) return 'planned';
  if (detail.fightsAttempted > 0 || detail.tournamentAttempted > 0) return 'partial';
  return 'skipped';
}
