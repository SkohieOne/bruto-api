// Tests unitarios de la cola de grabación: una sola grabación simultánea,
// estados pending/recording/ready/failed, reintento controlado, duplicados,
// deshabilitada y recuperación desde disco.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ReplayQueue } from '../dist/replay-queue.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeStore() {
  const metas = new Map();
  return {
    metas,
    has: (id) => metas.has(id),
    getMeta: (id) => metas.get(id) ?? null,
    hasPoster: (id) => metas.has(id),
  };
}

function fakeMeta(id) {
  return {
    id,
    brute: 'Brutus',
    opponent: 'Rival',
    outcome: 'win',
    date: '2026-12-22',
    recordedAt: new Date().toISOString(),
    durationMs: 2500,
    width: 640,
    height: 384,
    fps: 15,
    bitrateKbps: 600,
    bytes: 12345,
    hasAudio: false,
    source: 'mock',
  };
}

function makeQueue(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-replay-queue-'));
  const store = overrides.store ?? fakeStore();
  const timers = [];
  const queue = new ReplayQueue({
    store,
    enabled: true,
    maxRetries: 1,
    retryDelayMs: 1000,
    stateFile: path.join(dir, 'replays.json'),
    runner: overrides.runner ?? (async (_job) => ({ ok: true })),
    schedule: (fn, ms) => {
      const handle = { fn, ms, cleared: false };
      timers.push(handle);
      return handle;
    },
    cancelSchedule: (handle) => {
      handle.cleared = true;
    },
    ...overrides.options,
  });
  const cleanup = () => {
    queue.stop();
    rmSync(dir, { recursive: true, force: true });
  };
  return { queue, store, timers, dir, cleanup };
}

const job = (id, extra = {}) => ({ id, brute: 'Brutus', opponent: 'Rival', outcome: 'win', date: '2026-12-22', ...extra });

test('una sola grabación simultánea y orden FIFO', async () => {
  const gates = new Map();
  let active = 0;
  let maxActive = 0;
  const calls = [];
  const { queue, store, cleanup } = makeQueue({
    runner: async (j) => {
      calls.push(j.id);
      active += 1;
      maxActive = Math.max(maxActive, active);
      const gate = deferred();
      gates.set(j.id, gate);
      const result = await gate.promise;
      active -= 1;
      return result;
    },
  });
  try {
    queue.init();
    const first = queue.enqueue(job('fight-a'));
    assert.equal(first.ok, true);
    assert.equal(first.view.status, 'recording');
    const second = queue.enqueue(job('fight-b'));
    assert.equal(second.ok, true);
    assert.equal(second.view.status, 'pending');
    assert.deepEqual(calls, ['fight-a']);
    assert.equal(queue.activeJobId, 'fight-a');

    store.metas.set('fight-a', fakeMeta('fight-a'));
    gates.get('fight-a').resolve({ ok: true });
    await tick();
    await tick();
    assert.equal(queue.view('fight-a').status, 'ready');
    assert.equal(queue.view('fight-a').videoUrl, '/api/fights/fight-a/video');
    assert.equal(queue.view('fight-a').downloadUrl, '/api/fights/fight-a/video?download=1');
    assert.deepEqual(calls, ['fight-a', 'fight-b']);
    assert.equal(queue.view('fight-b').status, 'recording');

    store.metas.set('fight-b', fakeMeta('fight-b'));
    gates.get('fight-b').resolve({ ok: true });
    await tick();
    await tick();
    assert.equal(queue.view('fight-b').status, 'ready');
    assert.equal(maxActive, 1);
    assert.equal(queue.activeJobId, null);
  } finally {
    cleanup();
  }
});

test('no duplica: si está pendiente, grabando o lista no vuelve a lanzar el runner', async () => {
  const gate = deferred();
  const calls = [];
  const { queue, store, cleanup } = makeQueue({
    runner: async (j) => {
      calls.push(j.id);
      return gate.promise;
    },
  });
  try {
    queue.init();
    queue.enqueue(job('fight-dup'));
    store.metas.set('fight-dup', fakeMeta('fight-dup'));
    const again = queue.enqueue(job('fight-dup'));
    assert.equal(again.ok, true);
    assert.deepEqual(calls, ['fight-dup']);
    gate.resolve({ ok: false, error: 'tarde' });
    await tick();
    await tick();
    // Aunque el runner falló, el archivo existe en disco: la vista manda «ready».
    assert.equal(queue.view('fight-dup').status, 'ready');
    assert.equal(queue.enqueue(job('fight-dup')).view.status, 'ready');
    assert.deepEqual(calls, ['fight-dup']);
  } finally {
    cleanup();
  }
});

test('deshabilitada y argumentos inválidos', () => {
  const { queue, cleanup } = makeQueue({ options: { enabled: false } });
  try {
    queue.init();
    const res = queue.enqueue(job('fight-a'));
    assert.equal(res.ok, false);
    assert.equal(res.code, 'disabled');
    assert.equal(queue.view('fight-a').status, 'none');
    const bad = queue.enqueue(job('../x'));
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'invalid');
  } finally {
    cleanup();
  }
});

test('reintento automático controlado: falla, espera y al segundo intento queda lista', async () => {
  let attempts = 0;
  let clock = 1_000_000;
  const { queue, store, timers, cleanup } = makeQueue({
    runner: async (j) => {
      attempts += 1;
      await Promise.resolve();
      if (attempts === 1) return { ok: false, error: 'timeout simulado' };
      store.metas.set(j.id, fakeMeta(j.id));
      return { ok: true };
    },
    options: { maxRetries: 1, retryDelayMs: 1000, now: () => clock },
  });
  try {
    queue.init();
    queue.enqueue(job('fight-r'));
    await tick();
    await tick();
    assert.equal(attempts, 1);
    let view = queue.view('fight-r');
    assert.equal(view.status, 'pending');
    assert.equal(view.error, 'timeout simulado');
    assert.equal(view.attempts, 1);
    assert.equal(queue.activeJobId, null);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 1000);
    // Se dispara el temporizador de reintento (con el reloj avanzado).
    clock += 1000;
    timers[0].fn();
    await tick();
    await tick();
    view = queue.view('fight-r');
    assert.equal(view.status, 'ready');
    assert.equal(view.attempts, 2);
    assert.equal(attempts, 2);
  } finally {
    cleanup();
  }
});

test('fallo permanente: estado failed con error y un pedido manual reintenta', async () => {
  let attempts = 0;
  const { queue, store, cleanup } = makeQueue({
    runner: async (j) => {
      attempts += 1;
      await Promise.resolve();
      if (attempts === 1) return { ok: false, error: 'canvas no encontrado' };
      store.metas.set(j.id, fakeMeta(j.id));
      return { ok: true };
    },
    options: { maxRetries: 0 },
  });
  try {
    queue.init();
    queue.enqueue(job('fight-f'));
    await tick();
    await tick();
    let view = queue.view('fight-f');
    assert.equal(view.status, 'failed');
    assert.equal(view.error, 'canvas no encontrado');
    assert.equal(view.meta, null);
    // El botón «Reintentar grabación» vuelve a encolar y conserva el contador de intentos.
    const retry = queue.enqueue(job('fight-f'));
    assert.equal(retry.ok, true);
    assert.equal(retry.view.status, 'recording');
    await tick();
    await tick();
    view = queue.view('fight-f');
    assert.equal(view.status, 'ready');
    assert.equal(view.attempts, 2);
  } finally {
    cleanup();
  }
});

test('si el runner dice ok pero no hay archivo en disco, se considera fallo', async () => {
  const { queue, store, cleanup } = makeQueue({ runner: async () => ({ ok: true }), options: { maxRetries: 0 } });
  try {
    queue.init();
    queue.enqueue(job('fight-ghost'));
    await tick();
    await tick();
    assert.equal(queue.view('fight-ghost').status, 'failed');
    assert.match(queue.view('fight-ghost').error, /sin archivo/i);
    store.metas.clear();
  } finally {
    cleanup();
  }
});

test('recuperación desde disco: lo que quedó grabando vuelve a pendiente y se reanuda', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-replay-queue-'));
  const store = fakeStore();
  store.metas.set('fight-ready', fakeMeta('fight-ready'));
  const stateFile = path.join(dir, 'replays.json');
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: [
        {
          id: 'fight-interrupted',
          brute: 'Brutus',
          opponent: 'Rival',
          outcome: 'win',
          date: '2026-12-22',
          status: 'recording',
          attempts: 1,
          autoRetries: 0,
          error: null,
          requestedAt: '2026-12-22T10:00:00.000Z',
          startedAt: '2026-12-22T10:00:01.000Z',
          finishedAt: null,
          nextAttemptAt: 0,
        },
        {
          id: 'fight-ready',
          brute: 'Brutus',
          opponent: 'Rival',
          outcome: 'win',
          date: '2026-12-22',
          status: 'ready',
          attempts: 1,
          autoRetries: 0,
          error: null,
          requestedAt: '2026-12-22T09:00:00.000Z',
          startedAt: '2026-12-22T09:00:01.000Z',
          finishedAt: '2026-12-22T09:00:05.000Z',
          nextAttemptAt: 0,
        },
        {
          id: 'fight-lost',
          brute: 'Brutus',
          opponent: 'Rival',
          outcome: 'win',
          date: '2026-12-22',
          status: 'ready',
          attempts: 1,
          autoRetries: 0,
          error: null,
          requestedAt: '2026-12-22T08:00:00.000Z',
          startedAt: null,
          finishedAt: null,
          nextAttemptAt: 0,
        },
      ],
    }),
  );
  const calls = [];
  const queue = new ReplayQueue({
    store,
    enabled: true,
    maxRetries: 0,
    retryDelayMs: 0,
    stateFile,
    runner: async (j) => {
      calls.push(j.id);
      store.metas.set(j.id, fakeMeta(j.id));
      return { ok: true };
    },
  });
  try {
    queue.init();
    await tick();
    await tick();
    await tick();
    await tick();
    assert.deepEqual(calls.sort(), ['fight-interrupted', 'fight-lost']);
    assert.equal(queue.view('fight-interrupted').status, 'ready');
    assert.equal(queue.view('fight-ready').status, 'ready');
    const persisted = JSON.parse(readFileSync(stateFile, 'utf8'));
    assert.equal(persisted.items.length, 3);
    assert.equal(
      persisted.items.every((item) => item.status === 'ready'),
      true,
    );
  } finally {
    queue.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
