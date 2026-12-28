// Tests unitarios del parser de combates, del motor de reproducción determinista
// y del almacén de repeticiones (filtros, paginación y retención). Solo fixtures
// anonimizadas locales: no usa red ni datos reales.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FightStore } from '../dist/fight-store.js';
import { STEP_TYPE_NAMES, buildReplay, compactFightFromRaw, storedFightSchema, summarizeFight, toFightSummary } from '../dist/fights.js';

const rawSample = JSON.parse(readFileSync(new URL('./fixtures/fight-raw-sample.json', import.meta.url), 'utf8'));
const rawDegraded = JSON.parse(readFileSync(new URL('./fixtures/fight-raw-degraded.json', import.meta.url), 'utf8'));

const META = {
  brute: 'BrutoAnon',
  opponent: 'RivalAnon',
  outcome: 'win',
  xpWon: 4,
  source: 'fixture',
  savedAt: '2026-12-20T18:42:12.000Z',
};

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-fights-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('compactFightFromRaw: participantes, pasos, resultado y resumen desde la respuesta tipo sitio', () => {
  const stored = compactFightFromRaw(rawSample, META);
  assert.equal(storedFightSchema.safeParse(stored).success, true);
  assert.equal(stored.version, 1);
  assert.equal(stored.id, 'anon-fight-0001');
  assert.equal(stored.brute, 'BrutoAnon');
  assert.equal(stored.opponent, 'RivalAnon');
  assert.equal(stored.outcome, 'win');
  assert.equal(stored.xpWon, 4);
  assert.equal(stored.source, 'fixture');
  assert.equal(stored.seed, null, 'sin semilla verificada en la API actual');
  assert.equal(stored.degraded, false);
  assert.equal(stored.degradeReason, null);
  assert.deepEqual(stored.meta, { background: 'plaine', modifiers: [] });

  assert.equal(stored.participants.length, 2);
  const [left, right] = stored.participants;
  assert.deepEqual(
    { name: left.name, side: left.side, isMain: left.isMain, isPet: left.isPet, level: left.level, maxHp: left.maxHp, hp: left.hp },
    { name: 'BrutoAnon', side: 'L', isMain: true, isPet: false, level: 4, maxHp: 120, hp: 120 },
  );
  assert.deepEqual(
    { name: right.name, side: right.side, isMain: right.isMain, level: right.level },
    { name: 'RivalAnon', side: 'R', isMain: true, level: 3 },
  );
  assert.deepEqual(left.weaponIds, ['0']);
  assert.deepEqual(left.skillIds, ['1']);
  assert.deepEqual(right.weaponIds, ['1']);

  assert.equal(stored.steps.length, 11);
  const kinds = stored.steps.map((step) => step.kind);
  assert.deepEqual(kinds, ['other', 'other', 'move', 'item', 'hit', 'miss', 'hit', 'heal', 'hit', 'death', 'end']);
  const hit = stored.steps[4];
  assert.equal(hit.a, 9);
  assert.equal(hit.actor, 'BrutoAnon');
  assert.equal(hit.target, 'RivalAnon');
  assert.equal(hit.amount, 12);
  assert.equal(hit.critical, false);
  assert.equal(hit.weapon, '#0');
  assert.match(hit.text, /Golpea de BrutoAnon a RivalAnon \(12 de daño\)/);
  assert.equal(stored.steps[6].critical, true);
  assert.equal(stored.steps[5].kind, 'miss');
  assert.match(stored.steps[7].text, /Curación de RivalAnon \(\+5 vida\)/);
  assert.equal(stored.steps[7].amount, 5);
  assert.equal(stored.steps[9].kind, 'death');
  assert.equal(stored.steps[9].actor, 'RivalAnon');
  assert.equal(stored.steps[10].kind, 'end');
  assert.equal(
    stored.steps.every((step) => step.known),
    true,
  );
  assert.ok(stored.summary.includes('Victoria de BrutoAnon'));
  assert.ok(stored.summary.includes('11 pasos'));
  assert.ok(stored.summary.includes('3 golpes'));

  const summary = toFightSummary(stored);
  assert.equal(summary.steps, 11);
  assert.equal(summary.id, stored.id);
  assert.equal('participants' in summary, false, 'el listado no arrastra pasos ni participantes');

  // El resultado puede deducirse del paso End si no viene en meta.
  const inferred = compactFightFromRaw(rawSample, { ...META, outcome: undefined, opponent: null });
  assert.equal(inferred.outcome, 'win');
  assert.equal(inferred.opponent, 'RivalAnon');
});

test('compactFightFromRaw: datos ausentes o no reconocidos degradan a modo resumen sin inventar campos', () => {
  const degraded = compactFightFromRaw(rawDegraded, {
    brute: 'BrutoAnon',
    opponent: 'RivalAnon',
    outcome: undefined,
    xpWon: 4,
    source: 'fixture',
  });
  assert.equal(degraded.degraded, true);
  assert.match(degraded.degradeReason, /pasos/);
  assert.deepEqual(degraded.steps, []);
  assert.equal(degraded.participants.length, 2);
  assert.equal(degraded.outcome, 'loss', 'winnerId del rival');
  assert.equal(degraded.seed, null);

  const garbage = compactFightFromRaw('no-es-un-combate', { brute: '<b>Bruto</b>', opponent: null, outcome: 'unknown' });
  assert.equal(garbage.degraded, true);
  assert.equal(garbage.brute, 'Bruto');
  assert.equal(garbage.steps.length, 0);
  assert.equal(garbage.id, 'unknown');
  assert.match(garbage.summary, /sin datos de repetición/);
  assert.equal(storedFightSchema.safeParse(garbage).success, true);

  // Paso con código desconocido: queda como unknown (no se inventa su efecto).
  const unknownStepRaw = {
    ...rawSample,
    steps: JSON.stringify([
      { a: 999, f: 0 },
      { a: 26, w: 0 },
    ]),
  };
  const unknownStep = compactFightFromRaw(unknownStepRaw, META);
  assert.equal(unknownStep.steps[0].kind, 'unknown');
  assert.equal(unknownStep.steps[0].known, false);
  assert.match(unknownStep.steps[0].text, /Acción desconocida/);
  assert.match(unknownStep.summary, /1 acción\(es\) sin verificar/);
  assert.equal(unknownStep.degraded, false);
  assert.equal(unknownStep.steps[1].kind, 'end');
  assert.equal('9' in STEP_TYPE_NAMES, true);
  assert.equal('999' in STEP_TYPE_NAMES, false);

  // Textos del juego con HTML: se sanean al guardar.
  const xss = compactFightFromRaw(
    {
      ...rawSample,
      fighters: JSON.stringify([
        { id: 0, team: 'L', name: '<img src=x onerror=alert(1)>', type: 'brute', maxHp: 50, hp: 50 },
        { id: 1, team: 'R', name: 'Rival<script>', type: 'brute', maxHp: 50, hp: 50 },
      ]),
    },
    META,
  );
  assert.equal(xss.participants[0].name.includes('<'), false);
  assert.equal(xss.participants[1].name.includes('<'), false);
  assert.equal(summarizeFight(xss.participants, xss.steps, 'win').includes('<'), false);
});

test('buildReplay: determinista, vida por lado correcta, curación con tope, K.O. y ganador', () => {
  const stored = compactFightFromRaw(rawSample, META);
  const replayA = buildReplay(stored);
  const replayB = buildReplay(stored);
  assert.deepEqual(replayA, replayB);
  assert.equal(replayA.id, stored.id);
  assert.equal(replayA.brute, 'BrutoAnon');
  assert.equal(replayA.outcome, 'win');
  assert.equal(replayA.degraded, false);
  assert.equal(replayA.fighters.length, 2);
  assert.deepEqual(
    replayA.fighters.map((f) => [f.side, f.name, f.maxHp, f.hp]),
    [
      ['L', 'BrutoAnon', 120, 111],
      ['R', 'RivalAnon', 110, 0],
    ],
    'los luchadores llevan la vida final tras aplicar los pasos',
  );
  assert.equal(replayA.frames.length, stored.steps.length);
  const hp = replayA.frames.map((frame) => [frame.hpL, frame.hpR]);
  assert.deepEqual(hp, [
    [120, 110],
    [120, 110],
    [120, 110],
    [120, 110],
    [120, 98],
    [120, 98],
    [111, 98],
    [111, 103],
    [111, 73],
    [111, 0],
    [111, 0],
  ]);
  const hitFrame = replayA.frames[4];
  assert.deepEqual(
    { kind: hitFrame.kind, actorSide: hitFrame.actorSide, targetSide: hitFrame.targetSide, amount: hitFrame.amount },
    { kind: 'hit', actorSide: 'L', targetSide: 'R', amount: 12 },
  );
  assert.equal(replayA.frames[6].critical, true);
  assert.equal(replayA.frames[7].targetSide, 'R', 'la curación va al lado del actor');
  assert.equal(replayA.frames[9].kind, 'death');
  assert.equal(replayA.frames[10].winner, 'L');
  assert.equal(replayA.winner, 'L');
  assert.ok(replayA.durationMs > 0);
  assert.ok(replayA.frames.every((frame) => frame.posL >= 0 && frame.posL <= 1 && frame.posR >= 0 && frame.posR <= 1));

  // Curación con tope en maxHp.
  const healFight = storedFightSchema.parse({
    ...stored,
    id: 'heal-1',
    steps: [
      {
        t: 0,
        a: 6,
        kind: 'heal',
        actor: 'BrutoAnon',
        target: 'BrutoAnon',
        amount: 30,
        critical: false,
        weapon: null,
        text: 'Curación de BrutoAnon (+30 vida)',
        known: true,
      },
    ],
    participants: stored.participants.map((p) => (p.side === 'L' ? { ...p, hp: 100 } : p)),
  });
  const healReplay = buildReplay(healFight);
  assert.equal(healReplay.frames[0].hpL, 120);
  assert.equal(healReplay.frames[0].targetSide, 'L');

  // Combate degradado / sin pasos: un único frame de resumen no reproducible.
  const degraded = compactFightFromRaw(rawDegraded, { ...META, outcome: undefined });
  const degradedReplay = buildReplay(degraded);
  assert.equal(degradedReplay.degraded, true);
  assert.match(degradedReplay.degradeReason, /pasos/);
  assert.equal(degradedReplay.frames.length, 1);
  assert.equal(degradedReplay.frames[0].kind, 'other');
  assert.equal(degradedReplay.frames[0].known, false);
  assert.equal(degradedReplay.winner, 'R', 'sin pasos, el ganador sale del resultado');
  assert.equal(degradedReplay.fighters[0].name, 'BrutoAnon');
  assert.ok(degradedReplay.summary.length > 0);
});

test('FightStore: guardar, leer, filtrar, paginar y retención por días y tamaño', () =>
  withTempDir((dir) => {
    const store = new FightStore({ dir, retentionDays: 30, maxMb: 50 });
    const base = compactFightFromRaw(rawSample, META);
    const make = (id, brute, date, outcome) => ({
      ...base,
      id,
      brute,
      date,
      savedAt: date,
      outcome,
      ...(outcome === 'loss' ? { opponent: 'RivalDos' } : {}),
    });
    assert.ok(store.save(make('f-001', 'BrutoAnon', '2026-12-18T10:00:00.000Z', 'win')));
    assert.ok(store.save(make('f-002', 'BrutoAnon', '2026-12-19T10:00:00.000Z', 'loss')));
    assert.ok(store.save(make('f-003', 'OtroBruto', '2026-12-20T10:00:00.000Z', 'win')));

    assert.equal(store.get('f-001')?.id, 'f-001');
    assert.equal(store.get('no-existe'), null);
    assert.equal(store.get('../etc/passwd'), null);
    assert.equal(store.save({ id: '../x' }), null, 'entrada inválida rechazada');

    const all = store.list();
    assert.deepEqual(
      all.items.map((item) => item.id),
      ['f-003', 'f-002', 'f-001'],
      'más reciente primero',
    );
    assert.equal(all.total, 3);
    assert.equal(all.pages, 1);

    const byBrute = store.list({ brute: 'brutoanon' });
    assert.equal(byBrute.total, 2, 'el filtro de bruto también busca en el rival');
    const byResult = store.list({ result: 'win' });
    assert.deepEqual(
      byResult.items.map((item) => item.id),
      ['f-003', 'f-001'],
    );
    const byDate = store.list({ from: '2026-12-19', to: '2026-12-19' });
    assert.deepEqual(
      byDate.items.map((item) => item.id),
      ['f-002'],
    );
    const page2 = store.list({ page: 2, pageSize: 2 });
    assert.deepEqual(
      page2.items.map((item) => item.id),
      ['f-001'],
    );
    assert.equal(page2.pages, 2);
    assert.equal(page2.page, 2);

    // Retención por días: con 30 días y el corte real (2026-12-21) no se borra nada aún.
    const now = Date.parse('2026-12-22T10:00:00.000Z');
    assert.equal(store.prune(now), 0, 'con retentionDays=30 los 3 archivos siguen vigentes');
    // Con 2 días de retención, el corte es 2026-12-20T10:00Z: caen f-001 y f-002; f-003 justo en el corte se conserva.
    const shortStore = new FightStore({ dir, retentionDays: 2, maxMb: 50 });
    assert.equal(shortStore.prune(now), 2);
    assert.equal(store.get('f-001'), null);
    assert.equal(store.get('f-002'), null);
    assert.ok(store.get('f-003'));

    // Retención por tamaño: con maxMb muy bajo se eliminan los más antiguos primero.
    const small = new FightStore({ dir, retentionDays: 0, maxMb: 0.0001 });
    assert.equal(small.prune(now), 1);
    assert.equal(store.list().total, 0);
  }));

test('compactFightFromRaw: respuesta real anonimizada resuelve actores por index numérico', () => {
  const rawReal = JSON.parse(readFileSync(new URL('./fixtures/fight-real-anon.json', import.meta.url), 'utf8'));
  const stored = compactFightFromRaw(rawReal, { brute: 'BrutoAnon', opponent: 'RivalAnon', outcome: 'win', xpWon: 2, source: 'fixture' });
  assert.equal(stored.degraded, false);
  assert.equal(stored.steps.length, 59);
  assert.equal(stored.steps.filter((step) => !step.known).length, 0);
  assert.equal(stored.participants.length, 2);
  assert.equal(stored.participants[0].name, 'BrutoAnon');
  assert.equal(stored.participants[1].name, 'RivalAnon');
  assert.deepEqual(stored.participants[0].weaponIds, ['8']);
  assert.deepEqual(stored.participants[1].weaponIds, ['15']);
  assert.equal(stored.seed, null);
  assert.equal(stored.meta.background, '1.jpg');
  const hit = stored.steps.find((step) => step.a === 9 && step.amount === 60);
  assert.ok(hit, 'golpe crítico de 60');
  assert.equal(hit.actor, 'BrutoAnon');
  assert.equal(hit.target, 'RivalAnon');
  assert.equal(hit.critical, true);
  assert.equal(stored.steps.find((step) => step.a === 24)?.actor, 'RivalAnon');
  assert.equal(stored.steps.at(-1).kind, 'end');
  const replay = buildReplay(stored);
  assert.equal(replay.frames.length, 59);
  assert.equal(replay.winner, 'L');
  assert.deepEqual(
    replay.fighters.map((f) => [f.hp, f.maxHp]),
    [
      [7, 70],
      [0, 70],
    ],
  );
  assert.match(stored.summary, /59 pasos · 14 golpes · 172 de daño/);
});
