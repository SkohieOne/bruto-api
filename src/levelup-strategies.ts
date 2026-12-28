// ÚNICA fuente de verdad de las estrategias LEVEL UP.
// La usan config.ts (Zod), accounts.ts (validación de cuentas/brutos), el
// servidor del panel, el worker de level-up y el cliente (el servidor genera
// /strategies.js a partir de este módulo; no hay listas duplicadas en web/).

export const LEVEL_UP_STRATEGIES = ['manual', 'first', 'cheapest', 'heuristic', 'smart', 'priority', 'webhook'] as const;

export type LevelUpStrategy = (typeof LEVEL_UP_STRATEGIES)[number];

export const STRATEGY_OR_INHERIT = ['inherit', ...LEVEL_UP_STRATEGIES] as const;
export type StrategyOrInherit = (typeof STRATEGY_OR_INHERIT)[number];

export interface LevelUpStrategyMeta {
  id: StrategyOrInherit;
  label: string;
  /** Texto corto para tablas y badges. */
  short: string;
  description: string;
  /** Requiere LEVEL_UP_WEBHOOK_URL. */
  needsWebhook?: boolean;
}

export const LEVEL_UP_STRATEGY_META: readonly LevelUpStrategyMeta[] = [
  {
    id: 'inherit',
    label: 'Heredar estrategia global',
    short: 'Heredar',
    description: 'Usa la estrategia global del panel.',
  },
  {
    id: 'manual',
    label: 'Preguntarme (Manual)',
    short: 'Preguntarme',
    description: 'No elige: pausa el bruto con paused_level_up y te avisa para que elijas.',
  },
  {
    id: 'first',
    label: 'Primera opción',
    short: 'Primera',
    description: 'Elige la primera mejora disponible en la pantalla de LEVEL UP.',
  },
  {
    id: 'cheapest',
    label: 'La más barata',
    short: 'Más barata',
    description: 'Elige la opción con menor coste según la pantalla de LEVEL UP.',
  },
  {
    id: 'heuristic',
    label: 'Heurística',
    short: 'Heurística',
    description: 'Puntuación heurística sobre el tipo de mejora y los datos de la celda.',
  },
  {
    id: 'smart',
    label: 'Recomendada (Smart)',
    short: 'Recomendada',
    description: 'Puntúa efecto, sinergia, decrecientes, fase y riesgo; pausa si la confianza es baja.',
  },
  {
    id: 'priority',
    label: 'Prioridad (mascota › habilidad › arma › stats)',
    short: 'Prioridad',
    description: 'Elige la mejor opción de la categoría de mayor prioridad disponible (mascota › habilidad › arma › estadísticas), con desempate determinista; pausa si una opción no se puede clasificar.',
  },
  {
    id: 'webhook',
    label: 'Webhook',
    short: 'Webhook',
    description: 'Envía las opciones a LEVEL_UP_WEBHOOK_URL y aplica la decisión recibida.',
    needsWebhook: true,
  },
];

export function isLevelUpStrategy(value: unknown): value is LevelUpStrategy {
  return typeof value === 'string' && (LEVEL_UP_STRATEGIES as readonly string[]).includes(value);
}

export function isStrategyOrInherit(value: unknown): value is StrategyOrInherit {
  return typeof value === 'string' && (STRATEGY_OR_INHERIT as readonly string[]).includes(value);
}

export function strategyMeta(id: string): LevelUpStrategyMeta | undefined {
  return LEVEL_UP_STRATEGY_META.find((meta) => meta.id === id);
}

/** Código del módulo ESM que sirve el panel en /strategies.js. */
export function clientStrategiesModule(): string {
  const payload = JSON.stringify({
    LEVEL_UP_STRATEGIES,
    STRATEGY_OR_INHERIT,
    STRATEGY_META: LEVEL_UP_STRATEGY_META,
  });
  return `// Generado por el servidor desde src/levelup-strategies.ts. No editar a mano.
const DATA = ${payload};
export const LEVEL_UP_STRATEGIES = DATA.LEVEL_UP_STRATEGIES;
export const STRATEGY_OR_INHERIT = DATA.STRATEGY_OR_INHERIT;
export const STRATEGY_META = DATA.STRATEGY_META;
const LABELS = Object.fromEntries(STRATEGY_META.map((m) => [m.id, m.label]));
const SHORTS = Object.fromEntries(STRATEGY_META.map((m) => [m.id, m.short]));
export function strategyLabel(id, { short = false } = {}) {
  return (short ? SHORTS[id] : LABELS[id]) || id || '—';
}
export function strategyNeedsWebhook(id) {
  return Boolean(STRATEGY_META.find((m) => m.id === id)?.needsWebhook);
}
export function strategyOptions(current, { webhookReady = true, placeholder = false } = {}) {
  return STRATEGY_OR_INHERIT.filter((value) => !placeholder || value !== 'inherit')
    .map((value) => {
      const disabled = strategyNeedsWebhook(value) && !webhookReady && current !== value;
      const label = placeholder && value === 'inherit' ? 'Heredar estrategia global' : strategyLabel(value);
      return \`<option value="\${value}" \${current === value ? 'selected' : ''} \${disabled ? 'disabled' : ''}>\${label}\${disabled ? ' (requiere URL)' : ''}</option>\`;
    })
    .join('');
}
`;
}
