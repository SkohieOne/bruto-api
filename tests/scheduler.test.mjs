// Tests del scheduler: validación del horario, unidades systemd de usuario y aplicación sin systemctl.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SCHEDULE,
  applyScheduler,
  calendarFor,
  normalizeSchedule,
  readScheduleFile,
  renderServiceUnit,
  renderTimerUnit,
  writeScheduleFile,
} from '../dist/web/scheduler.js';

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-sched-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const base = { enabled: true, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300 };

test('normalizeSchedule acepta horarios válidos y normaliza días duplicados', () => {
  assert.deepEqual(normalizeSchedule(base), base);
  const normalized = normalizeSchedule({ enabled: true, time: '23:59', days: [5, 1, 5, 3], jitterMaxSeconds: 0 });
  assert.deepEqual(normalized, { enabled: true, time: '23:59', days: [1, 3, 5], jitterMaxSeconds: 0 });
  // Parcial: completa con la base.
  assert.deepEqual(normalizeSchedule({ time: '04:30' }, { ...base, enabled: false }), { ...base, enabled: false, time: '04:30' });
  assert.deepEqual(normalizeSchedule({ enabled: false }), { ...base, enabled: false });
});

test('normalizeSchedule rechaza valores no válidos', () => {
  const invalid = [
    null,
    undefined,
    [],
    'texto',
    { ...base, time: '24:00' },
    { ...base, time: '9:05' },
    { ...base, time: '12:60' },
    { ...base, time: 930 },
    { ...base, days: [] },
    { ...base, days: [7] },
    { ...base, days: [-1] },
    { ...base, days: [1.5] },
    { ...base, days: 'todos' },
    { ...base, jitterMaxSeconds: -1 },
    { ...base, jitterMaxSeconds: 7201 },
    { ...base, jitterMaxSeconds: 1.5 },
    { ...base, enabled: 'yes' },
  ];
  for (const input of invalid) {
    assert.equal(normalizeSchedule(input), null, `debería rechazar ${JSON.stringify(input)}`);
  }
});

test('calendarFor genera OnCalendar en UTC según los días', () => {
  assert.equal(calendarFor({ ...base, time: '00:20' }), '*-*-* 00:20:00 UTC');
  assert.equal(calendarFor({ ...base, time: '03:15', days: [5, 1, 3, 1] }), 'Mon,Wed,Fri *-*-* 03:15:00 UTC');
  assert.equal(calendarFor({ ...base, time: '23:59', days: [0, 6] }), 'Sun,Sat *-*-* 23:59:00 UTC');
});

test('renderServiceUnit y renderTimerUnit generan unidades coherentes', () => {
  const service = renderServiceUnit({
    unitName: 'mybrute-bot-casa',
    description: 'Cuenta casa',
    projectRoot: '/home/builder/mybrute-bot',
    nodePath: '/home/builder/.local/opt/node/bin/node',
    accountId: 'casa',
    jitterMaxSeconds: 120,
  });
  assert.match(service, /^# Generado por el panel de La Bruta\./);
  assert.match(service, /WorkingDirectory=\/home\/builder\/mybrute-bot/);
  assert.match(
    service,
    /ExecStart=\/usr\/bin\/flock -n \/tmp\/labruta-mybrute-bot-casa\.lock \/home\/builder\/\.local\/opt\/node\/bin\/node \/home\/builder\/mybrute-bot\/scripts\/run-scheduled\.mjs --account casa --jitter 120/,
  );
  assert.match(service, /Type=oneshot/);

  const globalService = renderServiceUnit({
    unitName: 'mybrute-bot',
    description: 'Global',
    projectRoot: '/opt/labruta',
    nodePath: '/usr/bin/node',
    jitterMaxSeconds: 0,
  });
  assert.match(globalService, /run-scheduled\.mjs --jitter 0\n/);
  assert.equal(globalService.includes('--account'), false);

  const timer = renderTimerUnit(
    { ...base, days: [1, 3, 5], time: '03:15' },
    {
      unitName: 'mybrute-bot',
      serviceName: 'mybrute-bot.service',
      description: 'Global (timer)',
    },
  );
  assert.match(timer, /OnCalendar=Mon,Wed,Fri \*-\*-\* 03:15:00 UTC/);
  assert.match(timer, /Persistent=true/);
  assert.match(timer, /Unit=mybrute-bot\.service/);
  assert.match(timer, /WantedBy=timers\.target/);

  // Una descripción con salto de línea no puede inyectar directivas systemd.
  const dirty = 'Cuenta casa\nExecStartPre=/bin/true';
  const dirtyService = renderServiceUnit({
    unitName: 'mybrute-bot-casa',
    description: dirty,
    projectRoot: '/home/builder/mybrute-bot',
    nodePath: '/usr/bin/node',
    accountId: 'casa',
    jitterMaxSeconds: 0,
  });
  assert.equal(dirtyService.split('\n').some((line) => line.startsWith('ExecStartPre=')), false);
  assert.match(dirtyService, /^Description=Cuenta casa ExecStartPre=\/bin\/true$/m);
  const dirtyTimer = renderTimerUnit(base, { unitName: 'mybrute-bot-casa', serviceName: 'mybrute-bot-casa.service', description: dirty });
  assert.equal(dirtyTimer.split('\n').some((line) => line.startsWith('ExecStartPre=')), false);
});

test('applyScheduler (SCHEDULER_CTL=off) escribe unidades global y por cuenta y limpia obsoletas', async (t) => {
  const unitDir = tempDir(t);
  const projectRoot = tempDir(t);
  // Restos previos: una unidad gestionada obsoleta y un archivo ajeno que no debe tocarse.
  writeFileSync(path.join(unitDir, 'mybrute-bot-vieja.timer'), 'old');
  writeFileSync(path.join(unitDir, 'mybrute-bot-vieja.service'), 'old');
  writeFileSync(path.join(unitDir, 'otra-cosa.timer'), 'ajeno');

  const accounts = [
    { id: 'casa', label: 'Casa', excluded: false, schedule: { enabled: true, time: '01:10', days: [1, 2, 3, 4, 5], jitterMaxSeconds: 60 } },
    { id: 'fuera', label: 'Excluida', excluded: true, schedule: { enabled: true, time: '02:00', days: [0], jitterMaxSeconds: 10 } },
    { id: 'apagada', label: 'Apagada', excluded: false, schedule: { enabled: false, time: '02:00', days: [0], jitterMaxSeconds: 10 } },
  ];

  const result = await applyScheduler({
    global: { enabled: true, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300 },
    accounts,
    unitDir,
    projectRoot,
    nodePath: '/usr/bin/node',
    ctl: 'off',
  });

  assert.equal(result.ok, true);
  assert.equal(result.systemctl.skipped, true);
  assert.deepEqual(result.units.map((u) => u.unit).sort(), ['mybrute-bot', 'mybrute-bot-casa']);
  const casa = result.units.find((u) => u.unit === 'mybrute-bot-casa');
  assert.equal(casa.kind, 'account');
  assert.equal(casa.accountId, 'casa');
  assert.equal(casa.nextRun, 'Mon,Tue,Wed,Thu,Fri *-*-* 01:10:00 UTC');
  assert.equal(result.removed.includes('mybrute-bot-vieja'), true);
  assert.equal(result.removed.includes('mybrute-bot'), false);
  assert.equal(
    result.warnings.some((w) => w.includes('Excluida')),
    true,
  );

  const files = readdirSync(unitDir).sort();
  assert.deepEqual(files, [
    'mybrute-bot-casa.service',
    'mybrute-bot-casa.timer',
    'mybrute-bot.service',
    'mybrute-bot.timer',
    'otra-cosa.timer',
  ]);
  const casaService = readFileSync(path.join(unitDir, 'mybrute-bot-casa.service'), 'utf8');
  assert.match(casaService, /--account casa --jitter 60/);
  const casaTimer = readFileSync(path.join(unitDir, 'mybrute-bot-casa.timer'), 'utf8');
  assert.match(casaTimer, /OnCalendar=Mon,Tue,Wed,Thu,Fri \*-\*-\* 01:10:00 UTC/);
  assert.match(casaTimer, /Unit=mybrute-bot-casa\.service/);
  assert.equal(readFileSync(path.join(unitDir, 'otra-cosa.timer'), 'utf8'), 'ajeno');

  // Desactivar todo retira solo las unidades gestionadas.
  const off = await applyScheduler({
    global: { ...DEFAULT_SCHEDULE, enabled: false },
    accounts: accounts.map((a) => ({ ...a, schedule: { ...a.schedule, enabled: false } })),
    unitDir,
    projectRoot,
    nodePath: '/usr/bin/node',
    ctl: 'off',
  });
  assert.equal(off.units.length, 0);
  assert.deepEqual(off.removed.sort(), ['mybrute-bot', 'mybrute-bot-casa']);
  assert.deepEqual(readdirSync(unitDir), ['otra-cosa.timer']);
  assert.equal(existsSync(path.join(unitDir, 'mybrute-bot.timer')), false);
});

test('readScheduleFile / writeScheduleFile: ida y vuelta, archivo ausente o corrupto', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'schedule.json');
  const missing = readScheduleFile(file);
  assert.equal(missing.enabled, false);
  assert.equal(missing.time, '00:20');
  assert.equal(missing.days.length, 7);

  const spec = { enabled: true, time: '06:45', days: [6, 0], jitterMaxSeconds: 900 };
  writeScheduleFile(file, spec);
  assert.deepEqual(normalizeSchedule(JSON.parse(readFileSync(file, 'utf8'))), { ...spec, days: [0, 6] });
  assert.deepEqual(readScheduleFile(file), { ...spec, days: [0, 6] });

  writeFileSync(file, '{corrupto');
  const fallback = readScheduleFile(file);
  assert.equal(fallback.enabled, false);
  assert.deepEqual(fallback.days, [0, 1, 2, 3, 4, 5, 6]);
});
