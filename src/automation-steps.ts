// Única fuente de verdad de los pasos de la ejecución automática.
// La usan el bot (config), el servidor (/api/meta, /api/config, overview) y el
// cliente (módulo /automation.js) para que los interruptores no se dupliquen.

export type AutomationStepId = 'sync' | 'fights' | 'levelUp' | 'tournament';

export interface AutomationStep {
  id: AutomationStepId;
  order: number;
  /** Etiqueta corta del interruptor. */
  label: string;
  /** Descripción breve del efecto. */
  description: string;
  /** Campo booleano en /api/config, overview.settings y el módulo cliente. */
  configField: 'autoSync' | 'runFights' | 'runLevelUp' | 'autoTournamentRegister';
  /** Variable de entorno que persiste el ajuste. */
  envKey: string;
  /** Valor por defecto (comportamiento previo). */
  defaultValue: boolean;
  /** Formato del valor en .env: 'bool' (true/false) u 'onoff' (on/off). */
  envFormat: 'bool' | 'onoff';
  /** Etiqueta del paso en el orden del flujo. */
  flowLabel: string;
}

export const AUTOMATION_STEPS: readonly AutomationStep[] = [
  {
    id: 'sync',
    order: 1,
    label: 'Sincronización de datos',
    description: 'Lee stats, rango, armas, habilidades y torneos del sitio cuando el dato supera su antigüedad máxima (TTL).',
    configField: 'autoSync',
    envKey: 'AUTO_SYNC',
    defaultValue: true,
    envFormat: 'bool',
    flowLabel: 'Sincronizar datos',
  },
  {
    id: 'fights',
    order: 2,
    label: 'Combates diarios',
    description: 'Juega los combates diarios disponibles de cada bruto (o los planifica en DRY_RUN).',
    configField: 'runFights',
    envKey: 'RUN_FIGHTS',
    defaultValue: true,
    envFormat: 'bool',
    flowLabel: 'Combates',
  },
  {
    id: 'levelUp',
    order: 3,
    label: 'Subida de nivel automática',
    description: 'Resuelve las mejoras pendientes con la estrategia elegida. Si se desactiva, la mejora queda pendiente para que elijas tú.',
    configField: 'runLevelUp',
    envKey: 'RUN_LEVEL_UP',
    defaultValue: true,
    envFormat: 'bool',
    flowLabel: 'Subida de nivel',
  },
  {
    id: 'tournament',
    order: 4,
    label: 'Inscripción a torneo',
    description: 'Inscribe a cada bruto en el torneo diario si el sitio muestra el aviso (respeta exclusiones y precedencia).',
    configField: 'autoTournamentRegister',
    envKey: 'AUTO_TOURNAMENT_REGISTER',
    defaultValue: true,
    envFormat: 'onoff',
    flowLabel: 'Torneo',
  },
] as const;

export const AUTOMATION_FLOW: readonly { id: AutomationStepId | 'summary'; label: string }[] = [
  ...AUTOMATION_STEPS.slice().sort((a, b) => a.order - b.order).map((step) => ({ id: step.id, label: step.flowLabel })),
  { id: 'summary', label: 'Resumen' },
];

export function automationStepById(id: string): AutomationStep | undefined {
  return AUTOMATION_STEPS.find((step) => step.id === id);
}

/** Módulo ESM que sirve el servidor en /automation.js (misma fuente que el backend). */
export function clientAutomationModule(): string {
  return [
    `export const AUTOMATION_STEPS = ${JSON.stringify(AUTOMATION_STEPS)};`,
    `export const AUTOMATION_FLOW = ${JSON.stringify(AUTOMATION_FLOW)};`,
    'export function automationStepById(id) { return AUTOMATION_STEPS.find((step) => step.id === id); }',
    '',
  ].join('\n');
}

/** Convierte el valor booleano de un paso al valor textual de .env. */
export function envValueForStep(step: AutomationStep, enabled: boolean): string {
  if (step.envFormat === 'onoff') return enabled ? 'on' : 'off';
  return enabled ? 'true' : 'false';
}
