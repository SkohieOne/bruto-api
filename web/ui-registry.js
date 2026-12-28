// Registro único de pantallas, secciones y ajustes del panel.
// Cada entrada declara su nivel (normal | advanced). Las vistas y la navegación
// se filtran desde aquí para no duplicar código entre modos.
// Módulo ESM puro (sin DOM): lo usan app.js, las vistas y los tests.

export const UI_MODES = ['normal', 'advanced'];
export const DEFAULT_MODE = 'normal';

/** Pestañas del panel. En modo Normal solo se muestran las de level: 'normal' (5). */
export const TABS = {
  dashboard: {
    level: 'normal',
    label: 'Inicio',
    normalLabel: 'Inicio',
    subtitle: 'Estado del bot, alertas y resumen del día',
    icon: 'dashboard',
  },
  brutes: {
    level: 'normal',
    label: 'Brutos',
    normalLabel: 'Brutos',
    subtitle: 'Tus brutos, nivel, combates, torneos y mejoras pendientes',
    icon: 'brute',
  },
  accounts: {
    level: 'normal',
    label: 'Cuentas',
    normalLabel: 'Cuentas',
    subtitle: 'Añadir cuenta, estado de sesión y renovar',
    icon: 'accounts',
  },
  fights: {
    level: 'normal',
    label: 'Combates',
    normalLabel: 'Combates',
    subtitle: 'Últimos combates, resultado, repetición y vídeo',
    icon: 'video',
  },
  automation: {
    level: 'normal',
    label: 'Automatización',
    normalLabel: 'Automatización',
    subtitle: 'Qué hace el bot, en qué orden y última actividad',
    icon: 'automation',
  },
  settings: {
    level: 'normal',
    label: 'Ajustes',
    normalLabel: 'Ajustes',
    subtitle: 'Mejoras, horario, apariencia, idioma y accesibilidad',
    icon: 'settings',
  },
  creation: {
    level: 'normal',
    label: 'Crear bruto',
    normalLabel: 'Crear bruto',
    subtitle: 'Oro, slots, creación de brutos e historial por cuenta',
    icon: 'plus',
  },
  tournaments: {
    level: 'normal',
    label: 'Torneos',
    subtitle: 'Torneo de hoy, inscripción, historial y rendimiento por bruto',
    icon: 'trophy',
  },
  ranks: {
    level: 'normal',
    label: 'Rangos',
    subtitle: 'Escalera de rangos, progreso y línea de tiempo de ascensos',
    icon: 'crown',
  },
  clan: {
    level: 'normal',
    label: 'Clan',
    subtitle: 'Función social: alcance y alternativas',
    icon: 'shield',
  },
  runs: {
    level: 'normal',
    label: 'Ejecuciones',
    subtitle: 'Cola de trabajos, historial y reintentos',
    icon: 'runs',
  },
  live: {
    level: 'normal',
    label: 'En vivo',
    subtitle: 'Actividad por bruto en tiempo real',
    icon: 'wifi',
  },
  logs: {
    level: 'normal',
    label: 'Registros',
    subtitle: 'Log estructurado del bot, filtros y exportación',
    icon: 'terminal',
  },
  system: {
    level: 'normal',
    label: 'Sistema',
    normalLabel: 'Sistema',
    subtitle: 'Salud, seguridad, copias de seguridad y auditoría',
    icon: 'system',
  },
};

/**
 * Ajustes y secciones. Los de nivel normal son los mínimos de Ajustes.
 * Los avanzados se agrupan en secciones plegables; cada uno indica dónde se
 * edita realmente (tab) y su valor por defecto seguro.
 */
export const SETTINGS = [
  // --- Normal ---
  {
    id: 'strategy',
    group: 'Mejoras',
    level: 'normal',
    tab: 'settings',
    label: 'Estrategia de mejora',
    description: 'Qué hace el bot cuando un bruto sube de nivel.',
    defaultValue: 'recommended',
    options: [
      { value: 'recommended', label: 'Recomendada', hint: 'Calcula la mejor opción y te la propone sin gastar nada.' },
      { value: 'priority', label: 'Máxima prioridad', hint: 'Mascotas › habilidades › armas › estadísticas. Para y avisa si hay datos desconocidos.' },
      { value: 'ask', label: 'Preguntarme', hint: 'Se pausa y te avisa para que elijas tú.' },
      { value: 'first', label: 'Primera opción', hint: 'Elige la primera mejora disponible.' },
    ],
  },
  {
    id: 'auto-sync',
    group: 'Automatización',
    level: 'normal',
    tab: 'automation',
    label: 'Sincronización de datos',
    description: 'Actualiza nivel, rango, armas, habilidades y torneos de tus brutos cuando el dato está anticuado.',
    defaultValue: true,
  },
  {
    id: 'auto-fights',
    group: 'Automatización',
    level: 'normal',
    tab: 'automation',
    label: 'Combates diarios',
    description: 'Juega los combates diarios disponibles de cada bruto (o los planifica en modo simulación).',
    defaultValue: true,
  },
  {
    id: 'auto-level-up',
    group: 'Automatización',
    level: 'normal',
    tab: 'automation',
    label: 'Subida de nivel automática',
    description: 'Resuelve las mejoras pendientes con la estrategia elegida. Si se desactiva, la mejora queda pendiente para que elijas tú.',
    defaultValue: true,
  },
  {
    id: 'auto-tournament',
    group: 'Automatización',
    level: 'normal',
    tab: 'automation',
    label: 'Inscripción a torneo',
    description: 'Inscribe a cada bruto en el torneo diario si el sitio muestra el aviso; respeta exclusiones y precedencia.',
    defaultValue: true,
  },
  {
    id: 'strategy-priority',
    group: 'Brutos y cuentas',
    level: 'advanced',
    tab: 'settings',
    label: 'Estrategia de prioridad fija',
    description: 'Mascotas › habilidades › armas › estadísticas. Desempate determinista; si hay datos unknown se pausa (paused_level_up).',
    defaultValue: 'Heredar estrategia global',
  },
  {
    id: 'schedule',
    group: 'Horario',
    level: 'normal',
    tab: 'settings',
    label: 'Horario simple',
    description: 'Ejecuta el bot cada día a una hora fija.',
    defaultValue: { enabled: false, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6] },
  },
  // --- Avanzado ---
  {
    id: 'strategy-brute',
    group: 'Brutos y cuentas',
    level: 'advanced',
    tab: 'brutes',
    label: 'Estrategias por bruto y cuenta',
    description: 'Anula la estrategia global para un bruto o una cuenta concreta.',
    defaultValue: 'Heredar estrategia global',
  },
  {
    id: 'build-profiles',
    group: 'Brutos y cuentas',
    level: 'advanced',
    tab: 'brutes',
    label: 'Perfiles y pesos de build',
    description: 'Perfil (balanced, glass_cannon, tank, speed, custom) y pesos del motor smart.',
    defaultValue: 'balanced',
  },
  {
    id: 'credentials',
    group: 'Brutos y cuentas',
    level: 'advanced',
    tab: 'accounts',
    label: 'Credenciales cifradas y reautenticación',
    description: 'Guardar, borrar o reintroducir credenciales cifradas (AES-256-GCM) para renovar.',
    defaultValue: 'Sin credenciales guardadas',
    risk: true,
  },
  {
    id: 'scheduler-detailed',
    group: 'Automatización',
    level: 'advanced',
    tab: 'automation',
    label: 'Scheduler detallado',
    description: 'Hora UTC, días, jitter, timers systemd por cuenta, linger y cron.',
    defaultValue: 'Desactivado · 00:20 UTC · jitter 300 s',
    risk: true,
  },
  {
    id: 'limits-jitter',
    group: 'Automatización',
    level: 'advanced',
    tab: 'automation',
    label: 'Límites y jitter',
    description: 'Tope de acciones, combates por bruto/día, torneos y espera aleatoria.',
    defaultValue: '20 acciones · límite del servidor · jitter 300 s',
  },
  {
    id: 'time-window',
    group: 'Automatización',
    level: 'advanced',
    tab: 'automation',
    label: 'Ventana horaria',
    description: 'Franja horaria (GAME_TIMEZONE) y ejecución real fuera de ventana con confirmación.',
    defaultValue: '00:00–23:59 UTC',
    risk: true,
  },
  {
    id: 'dry-run',
    group: 'Automatización',
    level: 'advanced',
    tab: 'automation',
    label: 'Modo real / simulación',
    description: 'DRY_RUN=true simula sin jugar; desactivarlo juega combates reales y pide confirmación.',
    defaultValue: 'Real por defecto (DRY_RUN=false) · restaurar activa simulación',
    risk: true,
  },
  {
    id: 'creation',
    group: 'Automatización',
    level: 'advanced',
    tab: 'creation',
    label: 'Creación de brutos y compra de slots',
    description: 'Crear brutos automáticamente o comprar slots gasta oro: desactivado por defecto.',
    defaultValue: 'Desactivado · sin compras',
    risk: true,
  },
  {
    id: 'webhooks',
    group: 'Notificaciones',
    level: 'advanced',
    tab: 'automation',
    label: 'Webhooks y eventos',
    description: 'Discord, Slack, Telegram o JSON; las URLs y tokens viven solo en .env.',
    defaultValue: 'Sin webhook · todos los eventos',
  },
  {
    id: 'logs-events',
    group: 'Observabilidad',
    level: 'advanced',
    tab: 'logs',
    label: 'Logs y eventos',
    description: 'Log JSONL con nivel, filtros, descarga y flujo SSE en vivo.',
    defaultValue: 'info · rotación 5 MB × 5',
  },
  {
    id: 'replay-queue',
    group: 'Observabilidad',
    level: 'advanced',
    tab: 'runs',
    label: 'Cola de grabaciones y ejecuciones',
    description: 'Estado de la cola de vídeos y de los trabajos del bot.',
    defaultValue: 'Automática · reintentos limitados',
  },
  {
    id: 'retention',
    group: 'Observabilidad',
    level: 'advanced',
    tab: 'system',
    label: 'Retención y copias',
    description: 'Días de estado, retención de vídeos y backups diarios.',
    defaultValue: '90 días de estado · copias diarias',
  },
  {
    id: 'system-health',
    group: 'Sistema y seguridad',
    level: 'advanced',
    tab: 'system',
    label: 'Salud del sistema',
    description: 'RAM, disco, lock, servicio, TLS y estado del entorno.',
    defaultValue: 'Solo lectura',
  },
  {
    id: 'audit',
    group: 'Sistema y seguridad',
    level: 'advanced',
    tab: 'system',
    label: 'Auditoría y rotación de token',
    description: 'Registro de acciones del panel y rotación del token de administración.',
    defaultValue: 'Auditoría activada',
    risk: true,
  },
  {
    id: 'export',
    group: 'Sistema y seguridad',
    level: 'advanced',
    tab: 'system',
    label: 'Exportaciones',
    description: 'Exportar estado, ejecuciones, preferencias y copias de seguridad.',
    defaultValue: 'Bajo demanda',
  },
  {
    id: 'env-readonly',
    group: 'Sistema y seguridad',
    level: 'advanced',
    tab: 'automation',
    label: 'Configuración .env no sensible',
    description: 'Resumen de solo lectura del entorno; los secretos nunca se envían al navegador.',
    defaultValue: 'Solo lectura',
  },
];

/** Valores seguros para «Restaurar valores por defecto» (/api/config). */
export const SAFE_CONFIG_DEFAULTS = {
  dryRun: true,
  autoSync: true,
  runFights: true,
  runLevelUp: true,
  autoTournamentRegister: true,
  levelUpStrategy: 'manual',
  levelUpRecommendOnly: false,
  levelUpMinConfidence: 5,
  levelUpMaxChained: 3,
  scheduleJitterMaxSeconds: 300,
  createEnabled: false,
  slotPurchase: 'off',
  slotAutoConfirm: false,
  notifyEvents: null,
};

/** Navegación primaria: 6 entradas con secciones hijas. */
export const NAV_GROUPS = [
  { title: '', items: [{ tab: 'dashboard' }] },
  {
    title: 'Tus brutos',
    items: [
      { tab: 'brutes', children: ['creation', 'ranks'] },
      { tab: 'fights' },
    ],
  },
  { title: 'Competición', items: [{ tab: 'tournaments', children: ['clan'] }] },
  { title: 'Operación', items: [{ tab: 'automation', children: ['runs', 'live'] }] },
  { title: 'Administración', items: [{ tab: 'system', children: ['logs', 'settings', 'accounts'] }] },
];

export const NAV_LABEL_OVERRIDE = {
  brutes: 'Brutos',
  fights: 'Combates',
  tournaments: 'Torneos',
  automation: 'Automatización',
  system: 'Sistema',
};

export function navLabel(tab) {
  return NAV_LABEL_OVERRIDE[tab] || tabLabel(tab, 'normal');
}

export function normalizeMode(mode) {
  return mode === 'advanced' ? 'advanced' : 'normal';
}

export function isTabVisible(tab, mode) {
  const entry = TABS[tab];
  if (!entry) return false;
  return normalizeMode(mode) === 'advanced' || entry.level === 'normal';
}

export function visibleTabs(mode) {
  return Object.entries(TABS)
    .filter(([, entry]) => normalizeMode(mode) === 'advanced' || entry.level === 'normal')
    .map(([id]) => id);
}

export function tabLabel(tab, mode) {
  const entry = TABS[tab];
  if (!entry) return tab;
  return normalizeMode(mode) === 'normal' && entry.normalLabel ? entry.normalLabel : entry.label;
}

export function isAdvancedTab(tab) {
  return Boolean(TABS[tab] && TABS[tab].level === 'advanced');
}

export function settingsForMode(mode) {
  return SETTINGS.filter((setting) => normalizeMode(mode) === 'advanced' || setting.level === 'normal');
}

export function normalSettings() {
  return SETTINGS.filter((setting) => setting.level === 'normal');
}

export function advancedSettings() {
  return SETTINGS.filter((setting) => setting.level === 'advanced');
}

/** Agrupa los ajustes avanzados por sección plegable, conservando el orden. */
export function advancedGroups() {
  const groups = new Map();
  for (const setting of advancedSettings()) {
    if (!groups.has(setting.group)) groups.set(setting.group, []);
    groups.get(setting.group).push(setting);
  }
  return [...groups.entries()].map(([group, items]) => ({ group, items }));
}

/** Búsqueda rápida: pestañas visibles y, en Avanzado, también ajustes. */
export function searchRegistry(query, mode) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return [];
  const ranked = [];
  const rank = (label, extra) => {
    const l = label.toLowerCase();
    if (l === q) return 0;
    if (l.startsWith(q)) return 1;
    if (l.includes(q)) return 2;
    return extra.includes(q) ? 3 : -1;
  };
  for (const [id, entry] of Object.entries(TABS)) {
    if (!isTabVisible(id, mode)) continue;
    const label = tabLabel(id, mode);
    const score = rank(label, `${entry.subtitle} ${id}`.toLowerCase());
    if (score >= 0) ranked.push({ score, item: { type: 'tab', id, label, hint: entry.subtitle, tab: id } });
  }
  for (const setting of settingsForMode(mode)) {
    const score = rank(setting.label, `${setting.description} ${setting.group} ${setting.id}`.toLowerCase());
    if (score < 0) continue;
    ranked.push({
      score: score + 1,
      item: {
        type: 'setting',
        id: setting.id,
        label: setting.label,
        hint: `${setting.group} · por defecto: ${formatDefault(setting.defaultValue)}`,
        tab: setting.tab,
        settingId: setting.id,
      },
    });
  }
  ranked.sort((a, b) => a.score - b.score);
  return ranked.map((entry) => entry.item);
}

export function formatDefault(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (value && typeof value === 'object') {
    if ('time' in value) return `${value.enabled ? 'Activado' : 'Desactivado'} · ${value.time} UTC`;
    return JSON.stringify(value);
  }
  return String(value ?? '—');
}

/** Estrategia normal -> parche para /api/config. */
export function normalStrategyToConfig(value) {
  if (value === 'ask') return { levelUpStrategy: 'manual', levelUpRecommendOnly: false };
  if (value === 'first') return { levelUpStrategy: 'first', levelUpRecommendOnly: false };
  if (value === 'priority') return { levelUpStrategy: 'priority', levelUpRecommendOnly: false };
  return { levelUpStrategy: 'smart', levelUpRecommendOnly: true };
}

/** Configuración actual -> estrategia normal. */
export function configToNormalStrategy(settings) {
  if (!settings) return 'recommended';
  if (settings.levelUpStrategy === 'manual') return 'ask';
  if (settings.levelUpStrategy === 'first') return 'first';
  if (settings.levelUpStrategy === 'priority') return 'priority';
  if (settings.levelUpStrategy === 'smart') return 'recommended';
  return 'recommended';
}
