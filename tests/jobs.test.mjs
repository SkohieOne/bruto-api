// Tests de la cola de trabajos persistente (data/jobs.json): ejecución, cola,
// límites, reintentos, recuperación de interrumpidos y espera al lockfile.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobQueue } from '../dist/web/jobs.js';

const NODE = process.execPath;

function tempFile(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-jobs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'jobs.json');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, { timeoutMs = 6000, label = 'condición' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Tiempo agotado esperando ${label}`);
    await sleep(25);
  }
}

function makeQueue(t, overrides = {}) {
  const file = overrides.file ?? tempFile(t);
  // Reloj monótono: evita empates en queuedAt/startedAt cuando varios trabajos se encolan en el mismo milisegundo.
  let clock = 1_700_000_000_000;
  const queue = new JobQueue({
    file,
    maxRetries: 2,
    lockPollMs: 40,
    ...overrides,
    now:
      overrides.now ??
      (() => {
        clock += 5;
        return new Date(clock);
      }),
    isLockActive: overrides.isLockActive ?? (() => false),
    buildCommand: overrides.buildCommand ?? (() => ({ file: NODE, args: ['-e', 'console.log(JSON.stringify({ok:true, value:42}))'] })),
  });
  return { queue, file };
}

test('un trabajo correcto guarda resumen JSON, duración y persiste en disco', async (t) => {
  const { queue, file } = makeQueue(t);
  const result = queue.enqueue('dry-run');
  assert.equal(result.ok, true);
  assert.equal(result.job.kind, 'dry-run');
  const done = await waitFor(
    () => {
      const job = queue.get(result.job.id);
      return job && job.status === 'succeeded' ? job : null;
    },
    { label: 'trabajo correcto' },
  );
  assert.equal(done.exitCode, 0);
  assert.deepEqual(done.summary, { ok: true, value: 42 });
  assert.equal(typeof done.durationMs, 'number');
  assert.ok(done.finishedAt);
  assert.equal(queue.pendingCount(), 0);
  assert.equal(queue.active(), null);

  assert.equal(existsSync(file), true);
  const disk = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(disk.schemaVersion, 1);
  assert.equal(disk.jobs.length, 1);
  assert.equal(disk.jobs[0].status, 'succeeded');
});

test('onSummary aporta el resumen de state.json y las pausas controladas se reflejan en error', async (t) => {
  const { queue } = makeQueue(t, {
    buildCommand: () => ({ file: NODE, args: ['-e', 'process.exit(0)'] }),
    onSummary: () => ({ run: { status: 'paused_level_up', fightsCompleted: 2, wins: 1, losses: 1, xpGained: 6 } }),
  });
  const result = queue.enqueue('run');
  assert.equal(result.ok, true);
  const done = await waitFor(
    () => {
      const job = queue.get(result.job.id);
      return job && job.finishedAt ? job : null;
    },
    { label: 'resumen de state.json' },
  );
  assert.equal(done.status, 'succeeded');
  assert.equal(done.error, 'paused_level_up');
  assert.equal(done.summary.fightsCompleted, 2);
  assert.equal(done.summary.status, 'paused_level_up');
});

test('un solo trabajo activo: bot_busy sin cola y allowQueue encola en orden', async (t) => {
  const slow = () => ({ file: NODE, args: ['-e', 'setTimeout(() => console.log("ok"), 220)'] });
  const { queue } = makeQueue(t, { buildCommand: slow });
  const first = queue.enqueue('run');
  assert.equal(first.ok, true);
  assert.equal(first.queued, false);

  const rejected = queue.enqueue('dry-run');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 409);
  assert.equal(rejected.error, 'bot_busy');

  const second = queue.enqueue('backup', { allowQueue: true });
  assert.equal(second.ok, true);
  assert.equal(second.queued, true);
  const third = queue.enqueue('dry-run', { allowQueue: true });
  assert.equal(third.ok, true);
  assert.equal(third.queued, true);
  assert.equal(queue.pendingCount(), 2);

  await waitFor(() => [first.job.id, second.job.id, third.job.id].every((id) => queue.get(id)?.status === 'succeeded'), {
    label: 'cola completa',
  });
  const starts = [first, second, third].map((r) => Date.parse(queue.get(r.job.id).startedAt));
  assert.ok(starts[0] <= starts[1] && starts[1] <= starts[2], 'deben ejecutarse en orden FIFO');
  // El listado muestra primero el más reciente.
  assert.equal(queue.list()[0].id, third.job.id);
});

test('la cola tiene un máximo de trabajos pendientes (queue_full)', async (t) => {
  const { queue } = makeQueue(t, {
    maxPending: 2,
    buildCommand: () => ({ file: NODE, args: ['-e', 'setTimeout(() => {}, 300)'] }),
  });
  const active = queue.enqueue('run');
  assert.equal(active.ok, true);
  const q1 = queue.enqueue('dry-run', { allowQueue: true });
  const q2 = queue.enqueue('backup', { allowQueue: true });
  assert.equal(q1.ok, true);
  assert.equal(q2.ok, true);
  const full = queue.enqueue('dry-run', { allowQueue: true });
  assert.equal(full.ok, false);
  assert.equal(full.code, 429);
  assert.equal(full.error, 'queue_full');
  await waitFor(() => queue.pendingCount() === 0 && queue.active() === null, { timeoutMs: 8000, label: 'vaciar cola' });
});

test('fallo, reintento controlado (máx. 2) y límites', async (t) => {
  const { queue } = makeQueue(t, {
    buildCommand: () => ({ file: NODE, args: ['-e', 'process.exit(3)'] }),
  });
  const first = queue.enqueue('dry-run');
  assert.equal(first.ok, true);
  await waitFor(() => queue.get(first.job.id)?.status === 'failed', { label: 'fallo' });
  const failed = queue.get(first.job.id);
  assert.equal(failed.error, 'exit_3');
  assert.equal(failed.exitCode, 3);

  const retry1 = queue.retry(first.job.id);
  assert.equal(retry1.ok, true);
  assert.equal(retry1.job.trigger, 'retry');
  assert.equal(retry1.job.retries, 1);
  assert.equal(retry1.job.retryOf, first.job.id);
  await waitFor(() => queue.get(retry1.job.id)?.status === 'failed', { label: 'reintento 1' });

  const retry2 = queue.retry(retry1.job.id);
  assert.equal(retry2.ok, true);
  assert.equal(retry2.job.retries, 2);
  await waitFor(() => queue.get(retry2.job.id)?.status === 'failed', { label: 'reintento 2' });

  const retry3 = queue.retry(retry2.job.id);
  assert.equal(retry3.ok, false);
  assert.equal(retry3.code, 409);
  assert.equal(retry3.error, 'retry_limit');
  assert.equal(queue.retry('no-existe').error, 'job_not_found');
  assert.equal(queue.retry('no-existe').code, 404);

  // Un trabajo correcto no se puede reintentar.
  const okQueue = makeQueue(t);
  const good = okQueue.queue.enqueue('dry-run');
  await waitFor(() => okQueue.queue.get(good.job.id)?.status === 'succeeded', { label: 'trabajo correcto' });
  const notRetryable = okQueue.queue.retry(good.job.id);
  assert.equal(notRetryable.error, 'job_not_retryable');
  assert.equal(notRetryable.code, 409);
});

test('los trabajos interrumpidos se marcan como fallidos al recargar la cola', (t) => {
  const file = tempFile(t);
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      jobs: [
        {
          id: 'job-viejo',
          kind: 'run',
          trigger: 'panel',
          status: 'running',
          queuedAt: '2026-01-01T00:00:00.000Z',
          startedAt: '2026-01-01T00:00:01.000Z',
          finishedAt: null,
          durationMs: null,
          exitCode: null,
          signal: null,
          retryOf: null,
          retries: 0,
          summary: null,
          error: null,
        },
        {
          id: 'job-hecho',
          kind: 'backup',
          trigger: 'panel',
          status: 'succeeded',
          queuedAt: '2026-01-01T00:00:00.000Z',
          startedAt: '2026-01-01T00:00:01.000Z',
          finishedAt: '2026-01-01T00:00:02.000Z',
          durationMs: 1000,
          exitCode: 0,
          signal: null,
          retryOf: null,
          retries: 0,
          summary: null,
          error: null,
        },
      ],
    }),
  );
  const queue = new JobQueue({
    file,
    isLockActive: () => false,
    buildCommand: () => ({ file: NODE, args: ['-e', ''] }),
  });
  const interrupted = queue.get('job-viejo');
  assert.equal(interrupted.status, 'failed');
  assert.equal(interrupted.error, 'interrupted');
  assert.ok(interrupted.finishedAt);
  assert.equal(queue.get('job-hecho').status, 'succeeded');
  assert.equal(queue.active(), null);
});

test('si el lockfile está activo el trabajo espera en cola y arranca al liberarse', async (t) => {
  let locked = true;
  const { queue } = makeQueue(t, { isLockActive: () => locked, lockPollMs: 40 });
  // Sin allowQueue, un lock activo rechaza el trabajo (bot_busy).
  const rejected = queue.enqueue('dry-run');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 409);
  assert.equal(rejected.error, 'bot_busy');
  // Con allowQueue (reintentos / cola explícita) espera a que el lock se libere.
  const result = queue.enqueue('dry-run', { allowQueue: true });
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  await sleep(160);
  assert.equal(queue.get(result.job.id).status, 'queued');
  assert.equal(queue.active(), null);
  locked = false;
  const done = await waitFor(
    () => {
      const job = queue.get(result.job.id);
      return job && job.status === 'succeeded' ? job : null;
    },
    { label: 'arranque tras liberar lock' },
  );
  assert.equal(done.status, 'succeeded');
});

test('stop() cancela el trabajo en curso y deja de aceptar nuevos drenajes', async (t) => {
  const { queue } = makeQueue(t, {
    buildCommand: () => ({ file: NODE, args: ['-e', 'setTimeout(() => {}, 2000)'] }),
  });
  const result = queue.enqueue('run');
  assert.equal(result.ok, true);
  await waitFor(() => queue.get(result.job.id)?.status === 'running', { label: 'trabajo en ejecución' });
  queue.stop();
  const stopped = await waitFor(
    () => {
      const job = queue.get(result.job.id);
      return job && job.status === 'failed' ? job : null;
    },
    { label: 'cancelación' },
  );
  assert.match(String(stopped.error), /^signal_|interrupted|exit_/);
  assert.equal(queue.active(), null);
});
