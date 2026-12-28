// Unitarios del registro único de UI: navegación de 6 entradas primarias,
// Normal con experiencia completa, valores seguros, búsqueda y estrategias.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_MODE,
  SAFE_CONFIG_DEFAULTS,
  SETTINGS,
  TABS,
  UI_MODES,
  NAV_GROUPS,
  advancedGroups,
  advancedSettings,
  configToNormalStrategy,
  formatDefault,
  isAdvancedTab,
  isTabVisible,
  normalSettings,
  normalStrategyToConfig,
  navLabel,
  normalizeMode,
  searchRegistry,
  settingsForMode,
  tabLabel,
  visibleTabs,
} from '../web/ui-registry.js';

test('registro: todos los niveles son válidos y las pestañas tienen metadatos', () => {
  assert.deepEqual(UI_MODES, ['normal', 'advanced']);
  assert.equal(DEFAULT_MODE, 'normal');
  assert.ok(Object.keys(TABS).length >= 13);
  const expectedIcons = {
    dashboard: 'dashboard',
    brutes: 'brute',
    accounts: 'accounts',
    fights: 'video',
    settings: 'settings',
    creation: 'plus',
    tournaments: 'trophy',
    ranks: 'crown',
    clan: 'shield',
    automation: 'automation',
    runs: 'runs',
    live: 'wifi',
    logs: 'terminal',
    system: 'system',
  };
  for (const [id, entry] of Object.entries(TABS)) {
    assert.ok(['normal', 'advanced'].includes(entry.level), `${id} level inválido`);
    assert.ok(entry.label && entry.subtitle && entry.icon, `${id} sin metadatos`);
    assert.equal(entry.icon, expectedIcons[id], `${id} con icono inesperado`);
  }
  for (const setting of SETTINGS) {
    assert.ok(['normal', 'advanced'].includes(setting.level), `${setting.id} level inválido`);
    assert.ok(TABS[setting.tab], `${setting.id} apunta a pestaña inexistente`);
    assert.ok(setting.label && setting.description, `${setting.id} sin texto`);
    assert.ok(setting.defaultValue !== undefined, `${setting.id} sin valor por defecto`);
  }
  const ids = SETTINGS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'ids de ajustes duplicados');
  for (const expectedId of ['retention', 'export', 'credentials', 'webhooks', 'audit']) {
    assert.ok(ids.includes(expectedId), `falta el ajuste ${expectedId}`);
  }
});

test('navegación: 6 entradas primarias y Normal con la experiencia completa', () => {
  // Seis entradas primarias: Inicio, Brutos, Combates, Torneos, Automatización y Sistema.
  const primaries = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.tab));
  assert.deepEqual(primaries, ['dashboard', 'brutes', 'fights', 'tournaments', 'automation', 'system']);
  assert.equal(NAV_GROUPS.length, 5, 'cuatro grupos con subtítulo más Inicio');
  const children = NAV_GROUPS.flatMap((group) => group.items.flatMap((item) => item.children || []));
  for (const tab of children) assert.ok(TABS[tab], `hijo ${tab} inexistente`);
  assert.deepEqual(children, ['creation', 'ranks', 'clan', 'runs', 'live', 'logs', 'settings', 'accounts']);
  assert.equal(navLabel('fights'), 'Combates');
  assert.equal(navLabel('system'), 'Sistema');

  const normal = visibleTabs('normal');
  assert.equal(normal.length, Object.keys(TABS).length, 'Normal no oculta secciones esenciales');
  for (const tab of normal) {
    assert.equal(isTabVisible(tab, 'normal'), true);
    assert.equal(isAdvancedTab(tab), false);
    if (TABS[tab].normalLabel) assert.equal(tabLabel(tab, 'normal'), TABS[tab].normalLabel);
  }
  for (const tab of ['tournaments', 'ranks', 'live', 'creation', 'system']) {
    assert.ok(normal.includes(tab), `${tab} visible en Normal`);
  }
  assert.equal(isAdvancedTab('automation'), false);
});

test('navegación Avanzado: aparecen todas las pestañas y ajustes', () => {
  const advanced = visibleTabs('advanced');
  assert.ok(advanced.length > 5);
  assert.equal(advanced.length, Object.keys(TABS).length);
  assert.ok(advanced.includes('creation'));
  assert.ok(advanced.includes('automation'));
  assert.ok(advanced.includes('system'));
  assert.equal(settingsForMode('advanced').length, SETTINGS.length);
  assert.equal(settingsForMode('normal').length, normalSettings().length);
  assert.ok(advancedSettings().length >= 10);
  const groups = advancedGroups();
  assert.ok(groups.length >= 4);
  assert.equal(
    groups.reduce((sum, g) => sum + g.items.length, 0),
    advancedSettings().length,
  );
  assert.deepEqual(
    groups.map((g) => g.group),
    ['Brutos y cuentas', 'Automatización', 'Notificaciones', 'Observabilidad', 'Sistema y seguridad'],
  );
  const groupOf = (id) => groups.find((g) => g.items.some((item) => item.id === id))?.group;
  assert.equal(groupOf('retention'), 'Observabilidad');
  assert.equal(groupOf('export'), 'Sistema y seguridad');
});

test('ajustes Normal: mínimos, en español claro y con valores seguros', () => {
  assert.deepEqual(
    normalSettings().map((s) => s.id),
    ['strategy', 'auto-sync', 'auto-fights', 'auto-level-up', 'auto-tournament', 'schedule'],
  );
  for (const step of normalSettings().filter((s) => s.id.startsWith('auto-'))) {
    assert.equal(step.defaultValue, true, `${step.id} activo por defecto`);
    assert.equal(step.tab, 'automation');
  }
  const strategy = normalSettings().find((s) => s.id === 'strategy');
  assert.equal(strategy.defaultValue, 'recommended');
  assert.deepEqual(
    strategy.options.map((o) => o.label),
    ['Recomendada', 'Máxima prioridad', 'Preguntarme', 'Primera opción'],
  );
  const schedule = normalSettings().find((s) => s.id === 'schedule');
  assert.equal(schedule.defaultValue.enabled, false);
  assert.equal(schedule.defaultValue.time, '00:20');
  assert.equal(formatDefault(schedule.defaultValue), 'Desactivado · 00:20 UTC');
});

test('valores por defecto seguros: sin gasto real al restaurar', () => {
  assert.equal(SAFE_CONFIG_DEFAULTS.dryRun, true);
  assert.equal(SAFE_CONFIG_DEFAULTS.createEnabled, false);
  assert.equal(SAFE_CONFIG_DEFAULTS.slotPurchase, 'off');
  assert.equal(SAFE_CONFIG_DEFAULTS.slotAutoConfirm, false);
  assert.equal(SAFE_CONFIG_DEFAULTS.scheduleJitterMaxSeconds, 300);
  assert.equal(SAFE_CONFIG_DEFAULTS.levelUpRecommendOnly, false);
  assert.equal(SAFE_CONFIG_DEFAULTS.levelUpStrategy, 'manual');
  assert.equal(SAFE_CONFIG_DEFAULTS.notifyEvents, null);
  const dryRun = advancedSettings().find((s) => s.id === 'dry-run');
  assert.match(dryRun.defaultValue, /DRY_RUN=false/, 'el texto por defecto debe coincidir con .env.example y README');
});

test('estrategia Normal ↔ configuración del servidor', () => {
  assert.deepEqual(normalStrategyToConfig('recommended'), { levelUpStrategy: 'smart', levelUpRecommendOnly: true });
  assert.deepEqual(normalStrategyToConfig('ask'), { levelUpStrategy: 'manual', levelUpRecommendOnly: false });
  assert.deepEqual(normalStrategyToConfig('first'), { levelUpStrategy: 'first', levelUpRecommendOnly: false });
  assert.deepEqual(normalStrategyToConfig('desconocida'), { levelUpStrategy: 'smart', levelUpRecommendOnly: true });
  assert.equal(configToNormalStrategy({ levelUpStrategy: 'manual' }), 'ask');
  assert.equal(configToNormalStrategy({ levelUpStrategy: 'first' }), 'first');
  assert.equal(configToNormalStrategy({ levelUpStrategy: 'smart', levelUpRecommendOnly: true }), 'recommended');
  assert.equal(configToNormalStrategy(null), 'recommended');
});

test('búsqueda rápida respeta el modo', () => {
  const normalTabs = searchRegistry('automatización', 'normal');
  assert.ok(normalTabs.some((r) => r.type === 'tab' && r.id === 'automation'), 'Automatización visible en Normal');
  assert.equal(normalTabs.some((r) => r.id === 'scheduler-detailed'), false, 'ajustes avanzados ocultos en Normal');
  assert.equal(
    searchRegistry('combates', 'normal').some((r) => r.type === 'tab' && r.id === 'fights'),
    true,
  );
  const normalSettingsSearch = searchRegistry('estrategia', 'normal');
  assert.ok(normalSettingsSearch.some((r) => r.type === 'setting' && r.id === 'strategy'));
  assert.equal(
    normalSettingsSearch.some((r) => r.id === 'webhooks'),
    false,
  );

  const adv = searchRegistry('webhooks', 'advanced');
  assert.ok(adv.some((r) => r.type === 'setting' && r.id === 'webhooks' && r.tab === 'automation'));
  assert.ok(searchRegistry('scheduler', 'advanced').some((r) => r.id === 'scheduler-detailed'));
  assert.ok(searchRegistry('auditoría', 'advanced').some((r) => r.id === 'audit'));
  assert.ok(searchRegistry('exportaciones', 'advanced').some((r) => r.type === 'setting' && r.id === 'export'));
  assert.ok(searchRegistry('retención', 'advanced').some((r) => r.type === 'setting' && r.id === 'retention'));
  assert.ok(searchRegistry('salud', 'advanced').some((r) => r.type === 'tab' && r.id === 'system'));
  assert.equal(searchRegistry('', 'advanced').length, 0);
});

test('normalizeMode y etiquetas', () => {
  assert.equal(normalizeMode('advanced'), 'advanced');
  assert.equal(normalizeMode('normal'), 'normal');
  assert.equal(normalizeMode('raro'), 'normal');
  assert.equal(normalizeMode(undefined), 'normal');
  assert.equal(tabLabel('brutes', 'normal'), 'Brutos');
  assert.equal(tabLabel('brutes', 'advanced'), 'Brutos');
  assert.equal(tabLabel('fights', 'normal'), 'Combates');
  assert.equal(tabLabel('automation', 'advanced'), 'Automatización');
  assert.equal(tabLabel('system', 'normal'), 'Sistema');
});
