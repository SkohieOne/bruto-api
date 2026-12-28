// Tests del scheduler interno (contenedor): cálculo de próxima ejecución UTC,
// reconciliación de horarios global/cuenta, disparo único, cola y exclusión.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeNextRun, InternalScheduler } from '../dist/web/internal-scheduler.js';

function spec(overrides = {}) {
  return { enabled: true, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300, ...overrides };
}

test('computeNextRun: próxima hora UTC y días de la semana', () => {
  // 2026-12-25 es viernes (5). A las 00:10 UTC, 00:20 es hoy.
  const sameDay = computeNextRun(spec(), new Date('2026-12-25T00:10:00.000Z'));
  assert.equal(sameDay?.toISOString(), '2026-12-25T00:20:00.000Z');
  // A las 00:20:00 exactas ya es estrictamente futuro: salta al día siguiente.
  const nextDay = computeNextRun(spec(), new Date('2026-12-25T00:20:00.000Z'));
  assert.equal(nextDay?.toISOString(), '2026-12-26T00:20:00.000Z');
  // Solo lunes (1): desde viernes salta al lunes 28.
  const monday = computeNextRun(spec({ days: [1] }), new Date('2026-12-25T12:00:00.000Z'));
  assert.equal(monday?.toISOString(), '2026-12-28T00:20:00.000Z');
  assert.equal(computeNextRun(spec({ enabled: false }), new Date('2026-12-25T00:00:00.000Z')), null);
  assert.equal(computeNextRun(spec({ days: [] }), new Date('2026-12-25T00:00:00.000Z')), null);
});

test('InternalScheduler: dispara una sola vez, avanza la próxima y respeta cuentas excluidas', () => {
  let now = new Date('2026-12-25T00:19:59.000Z');
  const fired = [];
  const events = [];
  let config = {
    global: spec(),
    accounts: [
      { id: 'secundaria', label: 'Secundaria', excluded: false, schedule: spec({ time: '00:21' }) },
      { id: 'excluida', label: 'Excluida', excluded: true, schedule: spec({ time: '00:21' }) },
    ],
  };
  const scheduler = new InternalScheduler({
    readConfig: () => config,
    onDue: (entry) => {
      fired.push(entry.unit);
      return { queued: true, jobId: `job-${entry.unit}` };
    },
    onEvent: (event) => events.push(event),
    now: () => now,
    tickMs: 60_000,
  });

  const applied = scheduler.apply(now);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.units.map((u) => u.unit), ['mybrute-bot', 'mybrute-bot-secundaria']);
  assert.equal(applied.units[0].nextRun, '2026-12-25T00:20:00.000Z');
  assert.equal(scheduler.status().nextRun, '2026-12-25T00:20:00.000Z');

  // Antes de la hora no dispara nada.
  assert.deepEqual(scheduler.tick(new Date('2026-12-25T00:19:59.900Z')), []);
  // A las 00:20 dispara el global y lo avanza a mañana.
  now = new Date('2026-12-25T00:20:00.000Z');
  const fires = scheduler.tick(now);
  assert.equal(fires.length, 1);
  assert.equal(fires[0].unit, 'mybrute-bot');
  assert.equal(fires[0].queued, true);
  assert.equal(fires[0].jobId, 'job-mybrute-bot');
  const afterFirst = scheduler.status();
  assert.equal(afterFirst.entries.find((e) => e.unit === 'mybrute-bot').nextRun, '2026-12-26T00:20:00.000Z');
  assert.equal(afterFirst.entries.find((e) => e.unit === 'mybrute-bot-secundaria').nextRun, '2026-12-25T00:21:00.000Z');
  assert.equal(afterFirst.lastFire.unit, 'mybrute-bot');
  // Repetir el tick en el mismo minuto no vuelve a disparar.
  assert.deepEqual(scheduler.tick(new Date('2026-12-25T00:20:05.000Z')), []);
  // A las 00:21 dispara la cuenta secundaria.
  const second = scheduler.tick(new Date('2026-12-25T00:21:00.000Z'));
  assert.equal(second.length, 1);
  assert.equal(second[0].unit, 'mybrute-bot-secundaria');
  assert.equal(second[0].accountId, 'secundaria');
  assert.deepEqual(fired, ['mybrute-bot', 'mybrute-bot-secundaria']);
  assert.ok(events.some((event) => event.type === 'fire' && event.unit === 'mybrute-bot'));
  // La cuenta excluida nunca entra en el plan.
  assert.equal(scheduler.status().entries.some((e) => e.unit === 'mybrute-bot-excluida'), false);

  // Desactivar el horario global lo retira y deja la cuenta.
  config = { ...config, global: spec({ enabled: false }) };
  const removed = scheduler.apply(now);
  assert.deepEqual(removed.units.map((u) => u.unit), ['mybrute-bot-secundaria']);
  assert.equal(scheduler.status().entries.some((e) => e.unit === 'mybrute-bot'), false);
});

test('InternalScheduler: si la cola rechaza el trabajo lo registra como omitido sin avanzar de más', () => {
  let now = new Date('2026-12-25T00:20:00.000Z');
  const scheduler = new InternalScheduler({
    readConfig: () => ({ global: spec(), accounts: [] }),
    onDue: () => ({ queued: false, reason: 'queue_full' }),
    now: () => now,
    tickMs: 60_000,
  });
  scheduler.apply(new Date('2026-12-25T00:19:00.000Z'));
  const fires = scheduler.tick(now);
  assert.equal(fires.length, 1);
  assert.equal(fires[0].queued, false);
  assert.equal(fires[0].reason, 'queue_full');
  assert.equal(scheduler.status().lastFire.reason, 'queue_full');
  assert.equal(scheduler.status().entries[0].nextRun, '2026-12-26T00:20:00.000Z');
});
