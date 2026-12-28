// Tests unitarios del almacén de grabaciones (data/fights/<id>/): guardado atómico,
// validación Zod, seguridad de rutas y retención por días y por tamaño.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ReplayStore } from '../dist/replay-store.js';

const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(300, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(120, 3)]);

function meta(id, recordedAt = new Date().toISOString(), overrides = {}) {
  return {
    brute: 'Brutus',
    opponent: 'Rival',
    outcome: 'win',
    date: '2026-12-22',
    recordedAt,
    durationMs: 3200,
    width: 640,
    height: 384,
    fps: 15,
    bitrateKbps: 600,
    hasAudio: false,
    source: 'mock',
    ...overrides,
  };
}

function withStore(fn, options = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-replay-store-'));
  const store = new ReplayStore({ dir, retentionDays: 30, maxMb: 50, ...options });
  try {
    return fn(store, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('guarda vídeo, miniatura y meta válidos y los devuelve saneados', () => {
  withStore((store, dir) => {
    const saved = store.save({ id: 'fight-1', video: WEBM, poster: JPEG, meta: meta('fight-1') });
    assert.ok(saved);
    assert.equal(saved.bytes, WEBM.length);
    assert.equal(store.has('fight-1'), true);
    assert.equal(store.hasPoster('fight-1'), true);
    assert.deepEqual(store.getMeta('fight-1'), saved);
    assert.ok(existsSync(path.join(dir, 'fight-1', 'replay.webm')));
    assert.ok(existsSync(path.join(dir, 'fight-1', 'poster.jpg')));
    assert.ok(existsSync(path.join(dir, 'fight-1', 'meta.json')));
    assert.equal(store.videoPath('fight-1'), path.join(dir, 'fight-1', 'replay.webm'));
  });
});

test('rechaza vídeos sin cabecera WebM, ids peligrosos y metadatos inválidos', () => {
  withStore((store, dir) => {
    assert.equal(store.save({ id: 'fight-2', video: Buffer.from('no es webm'), meta: meta('fight-2') }), null);
    assert.equal(store.save({ id: '../escape', video: WEBM, meta: meta('x') }), null);
    assert.equal(store.dirFor('../escape'), null);
    assert.equal(store.dirFor('a/b'), null);
    assert.equal(store.save({ id: 'fight-3', video: WEBM, meta: meta('fight-3', undefined, { width: 0 }) }), null);
    assert.equal(store.save({ id: 'fight-4', video: WEBM, meta: meta('fight-4', undefined, { outcome: 'empate' }) }), null);
    assert.equal(store.has('fight-2'), false);
    assert.deepEqual(readdirSync(dir), []);
  });
});

test('getMeta ignora meta corrupta o de otro id y remove borra la carpeta', () => {
  withStore((store, dir) => {
    assert.ok(store.save({ id: 'fight-5', video: WEBM, poster: JPEG, meta: meta('fight-5') }));
    writeFileSync(path.join(dir, 'fight-5', 'meta.json'), '{ roto');
    assert.equal(store.getMeta('fight-5'), null);
    assert.ok(store.save({ id: 'fight-5', video: WEBM, meta: meta('fight-5') }));
    writeFileSync(path.join(dir, 'fight-5', 'meta.json'), JSON.stringify({ ...meta('fight-5'), id: 'otro' }));
    assert.equal(store.getMeta('fight-5'), null);
    assert.equal(store.remove('fight-5'), true);
    assert.equal(existsSync(path.join(dir, 'fight-5')), false);
    assert.equal(store.remove('fight-5'), false);
  });
});

test('retención por días: borra las grabaciones antiguas y conserva las recientes', () => {
  withStore(
    (store, dir) => {
      const now = Date.parse('2026-12-22T12:00:00.000Z');
      const old = new Date(now - 40 * 86_400_000).toISOString();
      const recent = new Date(now - 2 * 86_400_000).toISOString();
      assert.ok(store.save({ id: 'vieja', video: WEBM, meta: meta('vieja', old) }));
      assert.ok(store.save({ id: 'nueva', video: WEBM, meta: meta('nueva', recent) }));
      assert.equal(store.prune(now), 1);
      assert.equal(existsSync(path.join(dir, 'vieja')), false);
      assert.equal(store.has('nueva'), true);
    },
    { retentionDays: 30, maxMb: 50 },
  );
  // Sin límite de días (0) no borra por antigüedad.
  withStore(
    (store, dir) => {
      assert.ok(store.save({ id: 'muyvieja', video: WEBM, meta: meta('muyvieja', '2000-01-01T00:00:00.000Z') }));
      assert.equal(store.prune(Date.now()), 0);
      assert.equal(store.has('muyvieja'), true);
      assert.ok(existsSync(path.join(dir, 'muyvieja')));
    },
    { retentionDays: 0, maxMb: 50 },
  );
});

test('retención por tamaño: borra primero las más antiguas hasta bajar del máximo', () => {
  withStore(
    (store, dir) => {
      const base = Date.parse('2026-12-22T12:00:00.000Z');
      const big = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(400 * 1024, 5)]);
      for (const [i, id] of ['a', 'b', 'c'].entries()) {
        assert.ok(store.save({ id, video: big, meta: meta(id, new Date(base - (3 - i) * 60_000).toISOString()) }));
      }
      // 3 × ~400 KB ≈ 1,2 MB; con máximo 0,6 MB debe quedar solo la más reciente.
      const removed = store.prune(base);
      assert.equal(removed, 2);
      assert.equal(store.has('a'), false);
      assert.equal(store.has('b'), false);
      assert.equal(store.has('c'), true);
      assert.deepEqual(readdirSync(dir), ['c']);
    },
    { retentionDays: 30, maxMb: 0.6 },
  );
});

test('prune limpia carpetas temporales huérfanas', () => {
  withStore((store, dir) => {
    mkdirSync(path.join(dir, 'fight-x.tmp-123'), { recursive: true });
    utimesSync(path.join(dir, 'fight-x.tmp-123'), new Date(), new Date());
    store.prune();
    assert.deepEqual(readdirSync(dir), []);
  });
});
