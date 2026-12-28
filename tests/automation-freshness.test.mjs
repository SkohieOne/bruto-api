// Contrato de la fuente única de pasos de ejecución, frescura (TTL/backoff) y
// carga de configuración: lo que guarda el panel llega igual al bot.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTOMATION_FLOW, AUTOMATION_STEPS, clientAutomationModule, envValueForStep } from '../dist/automation-steps.js';
import { loadConfig } from '../dist/config.js';
import { ageMs, backoffMs, freshnessState, isDataStale, tournamentDataIsStale } from '../dist/freshness.js';
import { SAFE_CONFIG_DEFAULTS, SETTINGS } from '../web/ui-registry.js';

test('fuente única: pasos, flujo, /api/meta y defaults del cliente coinciden', () => {
  const ids = AUTOMATION_STEPS.map((step) => step.id);
  assert.deepEqual(ids, ['sync', 'fights', 'levelUp', 'tournament']);
  const fields = AUTOMATION_STEPS.map((step) => step.configField);
  assert.equal(new Set(fields).size, fields.length, 'campos de config únicos');
  const envKeys = AUTOMATION_STEPS.map((step) => step.envKey);
  assert.equal(new Set(envKeys).size, envKeys.length, 'variables de entorno únicas');
  assert.deepEqual(AUTOMATION_FLOW.map((item) => item.id), ['sync', 'fights', 'levelUp', 'tournament', 'summary']);
  for (const step of AUTOMATION_STEPS) {
    assert.equal(SAFE_CONFIG_DEFAULTS[step.configField], step.defaultValue, `default de ${step.configField}`);
    assert.ok(SETTINGS.some((entry) => entry.tab === 'automation' && entry.level === 'normal' && entry.id), 'hay ajustes en Automatización Normal');
  }
  const client = clientAutomationModule();
  for (const step of AUTOMATION_STEPS) assert.ok(client.includes(step.configField) && client.includes(step.label));
  assert.equal(envValueForStep(AUTOMATION_STEPS.find((s) => s.envFormat === 'onoff'), true), 'on');
  assert.equal(envValueForStep(AUTOMATION_STEPS.find((s) => s.envFormat === 'bool'), false), 'false');
});

test('config del bot: cada interruptor del panel (env) llega a AppConfig', () => {
  const keys = ['RUN_FIGHTS', 'AUTO_TOURNAMENT_REGISTER', 'RUN_TOURNAMENTS', 'RUN_LEVEL_UP', 'AUTO_SYNC', 'SYNC_TTL_SECONDS', 'TOURNAMENT_SYNC_TTL_SECONDS'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const restore = () => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  try {
    // Mismos valores que escribe /api/config al mover los interruptores del panel.
    Object.assign(process.env, {
      RUN_FIGHTS: 'false',
      AUTO_TOURNAMENT_REGISTER: 'off',
      RUN_TOURNAMENTS: 'false',
      RUN_LEVEL_UP: 'false',
      AUTO_SYNC: 'false',
      SYNC_TTL_SECONDS: '120',
      TOURNAMENT_SYNC_TTL_SECONDS: '3600',
    });
    const cfg = loadConfig();
    assert.equal(cfg.runFights, false);
    assert.equal(cfg.autoTournamentRegister, false);
    assert.equal(cfg.runTournaments, false);
    assert.equal(cfg.runLevelUp, false);
    assert.equal(cfg.autoSync, false);
    assert.equal(cfg.syncTtlSeconds, 120);
    assert.equal(cfg.tournamentSyncTtlSeconds, 3600);
    for (const key of keys) delete process.env[key];
    const defaults = loadConfig();
    assert.equal(defaults.runFights, true);
    assert.equal(defaults.runTournaments, true);
    assert.equal(defaults.runLevelUp, true);
    assert.equal(defaults.autoSync, true);
    assert.equal(defaults.syncTtlSeconds, 600);
  } finally {
    restore();
  }
});

test('frescura: TTL por tipo de dato, estados y backoff con tope', () => {
  const now = new Date('2026-12-23T12:00:00.000Z');
  assert.equal(freshnessState(null, 600, now), 'unknown');
  assert.equal(freshnessState('no-es-fecha', 600, now), 'unknown');
  assert.equal(freshnessState('2026-12-23T11:55:00.000Z', 600, now), 'fresh');
  assert.equal(freshnessState('2026-12-23T11:49:59.000Z', 600, now), 'stale');
  assert.equal(freshnessState('2026-12-23T11:00:00.000Z', 600, now, true), 'syncing');
  assert.equal(ageMs('2026-12-23T11:59:30.000Z', now), 30_000);
  assert.equal(isDataStale('2026-12-23T11:00:00.000Z', 21600, now), false, 'torneos tienen TTL largo');
  assert.equal(tournamentDataIsStale('2026-12-23T05:00:00.000Z', 21600, now), true);
  assert.equal(backoffMs(0), 30_000);
  assert.equal(backoffMs(3), 240_000);
  assert.equal(backoffMs(20), 30 * 60_000, 'backoff con tope');
});
