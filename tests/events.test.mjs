// Tests unitarios del bus de eventos: esquema Zod, saneado, publicación JSONL con
// rotación, lectura incremental (EventTail), buffer circular (EventHub) y estado
// en vivo por bruto (LiveTracker). No usa red ni el sitio real.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  EventHub,
  EventPublisher,
  EventTail,
  LiveTracker,
  describeLiveEvent,
  liveEventSchema,
  liveEventToJson,
  sanitizeName,
  sanitizeText,
} from '../dist/events.js';

const RUN = 'run-test-0001';
const TS = '2026-12-20T10:00:00.000Z';

function makeEvent(overrides = {}) {
  return {
    runId: RUN,
    account: 'default',
    ts: TS,
    ...overrides,
  };
}

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-events-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('esquema Zod: acepta los 10 tipos y rechaza eventos inválidos', () => {
  const samples = [
    { type: 'run_started', brute: null, data: { mode: 'dry_run', headless: true, brutes: 0 } },
    { type: 'brute_started', brute: 'Brutus', data: { phase: 'daily', level: 3, fightsLeft: 2 } },
    { type: 'fight_started', brute: 'Brutus', data: { fightId: null, opponent: 'Rival', opponentLevel: 2, planned: false } },
    {
      type: 'fight_finished',
      brute: 'Brutus',
      data: {
        fightId: 'fight-1',
        opponent: 'Rival',
        outcome: 'win',
        xpWon: 4,
        fightsLeft: 1,
        replaySaved: true,
        replayId: 'fight-1',
        planned: false,
      },
    },
    { type: 'level_up_pending', brute: 'Brutus', data: { level: 3 } },
    {
      type: 'level_up_chosen',
      brute: 'Brutus',
      data: { status: 'completed', strategy: 'manual', choiceLabel: '+1 en Fuerza', choiceType: 'strength', previousLevel: 3, newLevel: 4 },
    },
    { type: 'tournament_started', brute: 'Brutus', data: { planned: false } },
    { type: 'tournament_registered', brute: 'Brutus', data: { outcome: 'registered' } },
    { type: 'paused', brute: null, data: { code: 'paused_auth', message: 'Sesión caducada', reason: null, scope: 'run' } },
    {
      type: 'run_completed',
      brute: null,
      data: {
        status: 'completed',
        fightsCompleted: 1,
        wins: 1,
        losses: 0,
        xpGained: 4,
        levelUpsCompleted: 0,
        tournamentsRegistered: 0,
        durationMs: 1234,
      },
    },
  ];
  const seen = new Set();
  for (const sample of samples) {
    const parsed = liveEventSchema.safeParse(makeEvent(sample));
    assert.equal(parsed.success, true, `debe aceptar ${sample.type}: ${parsed.success ? '' : JSON.stringify(parsed.error.issues)}`);
    seen.add(parsed.data.type);
  }
  assert.equal(seen.size, 10);

  assert.equal(liveEventSchema.safeParse(makeEvent({ type: 'inventado', brute: null, data: {} })).success, false);
  assert.equal(
    liveEventSchema.safeParse(makeEvent({ type: 'fight_finished', brute: null, data: { fightId: null } })).success,
    false,
    'faltan campos obligatorios',
  );
  assert.equal(
    liveEventSchema.safeParse(
      makeEvent({ type: 'paused', brute: 'x'.repeat(61), data: { code: 'a', message: 'b', reason: null, scope: 'run' } }),
    ).success,
    false,
    'nombre demasiado largo',
  );
  assert.equal(
    liveEventSchema.safeParse({ type: 'run_started', data: { mode: 'real', headless: true, brutes: 0 } }).success,
    false,
    'faltan runId/ts',
  );
});

test('sanitizeText y sanitizeName eliminan HTML, controles y recortan longitud', () => {
  assert.equal(sanitizeText('<b>Hola</b> mundo'), 'Hola mundo');
  assert.equal(sanitizeText('  linea\n\nnueva\tcon   espacios  '), 'linea nueva con espacios');
  assert.equal(sanitizeText('abc<script>alert(1)</script>', 10), 'abc alert(');
  assert.equal(sanitizeText('x'.repeat(500)).length, 160);
  assert.equal(sanitizeText(null), '');
  assert.equal(sanitizeName('  Bruto_1  '), 'Bruto_1');
  assert.equal(sanitizeName('<img src=x onerror=alert(1)>'), null, 'una etiqueta HTML completa se elimina');
  assert.equal(sanitizeName('<b>Bruto</b> 1'), 'Bruto 1');
  assert.equal(sanitizeName('   '), null);
  assert.equal(sanitizeName('x'.repeat(100))?.length, 60);
});

test('EventPublisher escribe JSONL, completa runId/ts/account y rota por tamaño', () =>
  withTempDir((dir) => {
    const file = path.join(dir, 'events.jsonl');
    const errors = [];
    const publisher = new EventPublisher({
      file,
      maxBytes: 600,
      maxFiles: 3,
      runId: RUN,
      account: 'default',
      onError: (m) => errors.push(m),
    });

    const first = publisher.publish({ type: 'run_started', brute: null, data: { mode: 'real', headless: true, brutes: 1 } });
    assert.ok(first);
    assert.equal(first.runId, RUN);
    assert.equal(first.account, 'default');
    assert.ok(Date.parse(first.ts));

    const second = publisher.publish({
      type: 'fight_finished',
      brute: 'Brutus',
      data: {
        fightId: 'fight-1',
        opponent: 'Rival',
        outcome: 'win',
        xpWon: 4,
        fightsLeft: 1,
        replaySaved: false,
        replayId: null,
        planned: false,
      },
    });
    assert.equal(second.account, 'default');

    // Evento inválido: no lanza, devuelve null, no escribe y avisa una sola vez.
    const bad = publisher.publish({ type: 'paused', brute: null, data: { code: '', message: 'x', reason: null, scope: 'run' } });
    assert.equal(bad, null);
    assert.equal(errors.length, 1);

    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].type, 'run_started');
    assert.equal(lines[1].brute, 'Brutus');

    // Rotación: al superar maxBytes se rota a .1, .2… sin pasar de maxFiles.
    for (let i = 0; i < 12; i += 1) {
      publisher.publish({ type: 'brute_started', brute: `Bruto${i}`, data: { phase: 'daily', level: 1, fightsLeft: 1 } });
    }
    const files = readdirSync(dir).filter((name) => name.startsWith('events.jsonl'));
    assert.ok(files.includes('events.jsonl'));
    assert.ok(files.includes('events.jsonl.1'));
    assert.ok(!files.includes('events.jsonl.3'), 'maxFiles=3 conserva el actual + 2 rotados');
    assert.ok(statSync(file).size <= 600 + 200);
  }));

test('EventTail lee solo líneas nuevas, tolera líneas corruptas y rotación/truncado', () =>
  withTempDir((dir) => {
    const file = path.join(dir, 'events.jsonl');
    const tail = new EventTail(file);
    assert.deepEqual(tail.readNew(), [], 'archivo inexistente');

    const line = (i) =>
      JSON.stringify({
        runId: RUN,
        ts: TS,
        account: null,
        type: 'brute_started',
        brute: `B${i}`,
        data: { phase: 'daily', level: 1, fightsLeft: 1 },
      });
    writeFileSync(file, `${line(1)}\n${line(2)}\n`);
    assert.deepEqual(
      tail.readNew().map((event) => event.brute),
      ['B1', 'B2'],
    );
    assert.deepEqual(tail.readNew(), [], 'sin novedades');

    // Línea corrupta + línea nueva + línea parcial (sin salto final).
    const partial3 = line(3);
    appendFileSync(file, `{roto\n${partial3.slice(0, 12)}`);
    assert.deepEqual(tail.readNew(), [], 'una línea parcial no se entrega hasta completarse');
    appendFileSync(file, `${partial3.slice(12)}\n${line(5)}\n`);
    assert.deepEqual(
      tail.readNew().map((event) => event.brute),
      ['B3', 'B5'],
    );

    // Truncado/rotación: archivo más pequeño que el offset previo => reinicia desde 0.
    writeFileSync(file, `${line(6)}\n`);
    assert.deepEqual(
      tail.readNew().map((event) => event.brute),
      ['B6'],
    );
  }));

test('EventHub: buffer acotado, seq creciente, reanudación y suscriptores', () => {
  const hub = new EventHub(3);
  const seen = [];
  const unsubscribe = hub.subscribe((entry) => seen.push(entry.seq));
  const entries = [];
  for (let i = 0; i < 5; i += 1) {
    entries.push(
      hub.ingest({
        ...makeEvent({ type: 'brute_started', brute: `B${i}`, data: { phase: 'daily', level: 1, fightsLeft: 1 } }),
      }),
    );
  }
  assert.deepEqual(
    entries.map((entry) => entry.seq),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  assert.equal(hub.lastSeq, 5);
  assert.equal(hub.recent().length, 3);
  assert.deepEqual(
    hub.recent(10).map((entry) => entry.seq),
    [3, 4, 5],
  );

  assert.equal(hub.canResume(5), true, 'sin eventos nuevos');
  assert.equal(hub.canResume(2), true, 'justo antes del primero del buffer');
  assert.equal(hub.canResume(1), false, 'demasiado antiguo');
  assert.equal(hub.canResume(6), false);
  assert.equal(hub.canResume(-1), false);
  assert.deepEqual(
    hub.since(3).map((entry) => entry.seq),
    [4, 5],
  );
  const json = JSON.parse(liveEventToJson(entries[4]));
  assert.equal(json.seq, 5);
  assert.equal(json.type, 'brute_started');
  unsubscribe();
  hub.ingest(
    makeEvent({
      type: 'run_completed',
      brute: null,
      data: {
        status: 'completed',
        fightsCompleted: 0,
        wins: 0,
        losses: 0,
        xpGained: 0,
        levelUpsCompleted: 0,
        tournamentsRegistered: 0,
        durationMs: null,
      },
    }),
  );
  assert.equal(seen.length, 5, 'el suscriptor dado de baja no recibe más');
});

test('LiveTracker deriva estado por bruto, contadores, línea de tiempo y nombres sembrados', () => {
  const tracker = new LiveTracker();
  tracker.seedBruteNames(['Brutus', 'Otra']);
  assert.deepEqual(
    tracker.snapshot().brutes.map((b) => [b.name, b.status]),
    [
      ['Brutus', 'idle'],
      ['Otra', 'idle'],
    ],
  );

  const hub = new EventHub(50);
  const push = (event) => tracker.apply(hub.ingest(makeEvent(event)));

  push({ type: 'run_started', brute: null, data: { mode: 'real', headless: true, brutes: 1 } });
  assert.equal(tracker.getActiveRun()?.runId, RUN);
  assert.equal(tracker.getActiveRun()?.mode, 'real');

  push({ type: 'brute_started', brute: 'Brutus', data: { phase: 'daily', level: 3, fightsLeft: 2 } });
  assert.equal(tracker.getBrute('Brutus')?.status, 'idle');

  push({ type: 'fight_started', brute: 'Brutus', data: { fightId: null, opponent: 'RivalUno', opponentLevel: 2, planned: false } });
  let brute = tracker.getBrute('Brutus');
  assert.equal(brute.status, 'fighting');
  assert.equal(brute.fight.opponent, 'RivalUno');
  assert.equal(tracker.counts().fighting, 1);

  push({
    type: 'fight_finished',
    brute: 'Brutus',
    data: {
      fightId: 'fight-9',
      opponent: 'RivalUno',
      outcome: 'win',
      xpWon: 5,
      fightsLeft: 1,
      replaySaved: true,
      replayId: 'fight-9',
      planned: false,
    },
  });
  brute = tracker.getBrute('Brutus');
  assert.equal(brute.status, 'idle');
  assert.equal(brute.fight, null);
  assert.deepEqual(
    {
      outcome: brute.lastResult.outcome,
      xpWon: brute.lastResult.xpWon,
      replayId: brute.lastResult.replayId,
      replaySaved: brute.lastResult.replaySaved,
    },
    { outcome: 'win', xpWon: 5, replayId: 'fight-9', replaySaved: true },
  );
  assert.equal(tracker.getActiveRun()?.runId, RUN, 'activeRun sigue vivo');

  push({ type: 'level_up_pending', brute: 'Brutus', data: { level: 3 } });
  assert.equal(tracker.getBrute('Brutus').status, 'leveling');
  assert.equal(tracker.counts().leveling, 1);

  push({
    type: 'level_up_chosen',
    brute: 'Brutus',
    data: { status: 'completed', strategy: 'manual', choiceLabel: '+1 en Fuerza', choiceType: 'strength', previousLevel: 3, newLevel: 4 },
  });
  assert.equal(tracker.getBrute('Brutus').status, 'idle');
  assert.equal(tracker.getBrute('Brutus').levelUp.label, '+1 en Fuerza');

  push({ type: 'tournament_started', brute: 'Brutus', data: { planned: false } });
  assert.equal(tracker.counts().tournament, 1);
  push({ type: 'tournament_registered', brute: 'Brutus', data: { outcome: 'registered' } });
  assert.equal(tracker.getBrute('Brutus').status, 'idle');

  push({ type: 'paused', brute: 'Brutus', data: { code: 'paused_auth', message: 'Sesión caducada', reason: 'auth', scope: 'run' } });
  brute = tracker.getBrute('Brutus');
  assert.equal(brute.status, 'paused');
  assert.equal(brute.paused.code, 'paused_auth');
  assert.equal(tracker.counts().paused, 1);
  assert.ok(brute.timeline.length > 0);
  assert.ok(brute.timeline.length <= 20, 'línea de tiempo acotada');
  assert.ok(brute.timeline.some((entry) => entry.type === 'fight_finished' && /Combate ganado/.test(entry.text)));
  assert.equal(brute.lastEventAt, TS);
  assert.equal(typeof brute.timeline[0].seq, 'number');

  push({
    type: 'run_completed',
    brute: null,
    data: {
      status: 'completed',
      fightsCompleted: 1,
      wins: 1,
      losses: 0,
      xpGained: 5,
      levelUpsCompleted: 1,
      tournamentsRegistered: 1,
      durationMs: 900,
    },
  });
  assert.equal(tracker.getActiveRun(), null);
  assert.equal(tracker.getBrute('Brutus').status, 'paused', 'una pausa explícita se conserva al cerrar la ejecución');

  // Eventos repetidos (mismo seq) se ignoran.
  const before = tracker.snapshot().brutes.length;
  tracker.apply({
    seq: 1,
    event: makeEvent({ type: 'paused', brute: 'Otra', data: { code: 'x', message: 'y', reason: null, scope: 'run' } }),
  });
  assert.equal(tracker.snapshot().brutes.length, before);

  // Descripciones legibles y sin HTML.
  assert.match(
    describeLiveEvent(makeEvent({ type: 'paused', brute: null, data: { code: 'c', message: '<b>hola</b>', reason: null, scope: 'run' } })),
    /Pausa \(c\): hola/,
  );
  assert.match(
    describeLiveEvent(makeEvent({ type: 'run_started', brute: null, data: { mode: 'dry_run', headless: true, brutes: 0 } })),
    /simulación/,
  );
  assert.equal(existsSync('/nonexistent-path-should-not-matter'), false);
});
