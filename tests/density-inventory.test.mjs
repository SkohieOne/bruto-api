// Inventario de campos de las pantallas Avanzadas Automatización y Salud del sistema.
// Compara la lista de campos/acciones anterior a la reorganización de densidad con el
// código actual: ninguno puede desaparecer de las vistas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const AUTOMATION_FIELDS_BEFORE = [
  'auto-step-sync',
  'auto-step-fights',
  'auto-step-levelUp',
  'auto-step-tournament',
  'automation-flow',
  'automation-last',
  'sched-reload',
  'sched-enabled',
  'sched-time',
  'sched-jitter',
  'sched-days',
  'sched-save',
  'sched-note',
  'sched-result',
  'scheduler-info',
  'webhooks-list',
  'notify-events',
  'webhook-test-btn',
  'webhook-test-result',
  'setting-dryrun',
  'setting-strategy',
  'settings-save',
  'settings-readonly',
  'settings-form',
  'notify-form',
];

const SYSTEM_FIELDS_BEFORE = [
  'health-refresh',
  'health-root',
  'health-extra',
  'security-info',
  'open-onboarding',
  'backups-root',
  'backup-now',
  'audit-action',
  'audit-table',
  'rotate-token-btn',
];

function hasField(source, id) {
  if (id.startsWith('auto-step-')) {
    // Los interruptores se generan desde AUTOMATION_STEPS.
    return source.includes('id="auto-step-${esc(step.id)}"');
  }
  return source.includes(`id="${id}"`);
}

test('inventario Avanzado: Automatización conserva todos los campos y acciones originales', () => {
  const source = read('web/js/views/automation.js');
  for (const id of AUTOMATION_FIELDS_BEFORE) {
    assert.ok(hasField(source, id), `falta el campo/acción de Automatización: ${id}`);
  }
  assert.ok(source.includes('name="sched-day"'), 'faltan los días del horario');
  assert.ok(source.includes('name="notify-event"'), 'faltan los eventos de aviso');
  assert.equal((source.match(/const NOTIFY_GROUPS = \[/g) || []).length, 1, 'los eventos deben agruparse una sola vez');
  const advanced = source.slice(source.indexOf('function initAdvanced()'), source.indexOf('function updateSummary()'));
  assert.equal((advanced.match(/accordionSection\(\{/g) || []).length, 6, 'Automatización Avanzado debe tener 6 secciones plegables');
  assert.equal((advanced.match(/open: true/g) || []).length, 1, 'solo la primera sección debe abrirse por defecto');
});

test('inventario Avanzado: Salud del sistema conserva todos los campos y acciones originales', () => {
  const source = read('web/js/views/system.js');
  for (const id of SYSTEM_FIELDS_BEFORE) {
    assert.ok(hasField(source, id), `falta el campo/acción de Salud del sistema: ${id}`);
  }
  assert.ok(source.includes('id="system-summary"'), 'falta el resumen superior de Sistema');
  const init = source.slice(source.indexOf('function init()'), source.indexOf('function pctTone('));
  assert.equal((init.match(/accordionSection\(\{/g) || []).length, 6, 'Sistema debe tener 6 secciones plegables');
  assert.equal((init.match(/open: true/g) || []).length, 1, 'solo la primera sección debe abrirse por defecto');
  assert.ok(init.indexOf('rotate-token-btn') > init.indexOf('system-sec-risk'), 'rotar token debe ir en el bloque final de riesgo');
});

test('secciones plegables usan button con aria-expanded y aria-controls', () => {
  for (const rel of ['web/js/views/automation.js', 'web/js/views/system.js']) {
    const source = read(rel);
    assert.ok(source.includes('aria-expanded='), `${rel}: falta aria-expanded`);
    assert.ok(source.includes('aria-controls='), `${rel}: falta aria-controls`);
    assert.ok(source.includes('data-accordion-toggle'), `${rel}: falta el botón plegable`);
    assert.ok(source.includes('setupAccordions'), `${rel}: falta enlazar el comportamiento plegable`);
  }
  const ui = read('web/js/ui.js');
  assert.match(ui, /export function setupAccordions/);
  assert.match(ui, /setAttribute\('aria-expanded'/);
  assert.match(ui, /panel\.hidden = !open/);
});
