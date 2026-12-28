// Integración del worker de grabación contra el sitio simulado con canvas animado:
// arranca, detecta el final por DOM («Replay»), guarda un WebM reproducible con
// miniatura y metadatos; cubre también el fallo (sin canvas) y el lock compartido.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runWorker(payload, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'web', 'replay-worker.js'), JSON.stringify(payload)], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => (err += chunk.toString('utf8')));
    child.on('exit', (code) => {
      const line = out
        .split(/\r?\n/)
        .map((value) => value.trim())
        .filter(Boolean)
        .at(-1);
      let json;
      try {
        json = line ? JSON.parse(line) : null;
      } catch {
        json = null;
      }
      resolve({ code, json, out, err });
    });
  });
}

function workerEnv(dir, mockUrl, overrides = {}) {
  return {
    ...process.env,
    LABRUTA_ENV_FILE: path.join(dir, 'missing.env'),
    BASE_URL: mockUrl,
    STATE_FILE: path.join(dir, 'state.json'),
    LOCK_FILE: path.join(dir, 'bot.lock'),
    LOG_DIR: path.join(dir, 'logs'),
    FIGHT_REPLAY_DIR: path.join(dir, 'fights'),
    REPLAY_WIDTH: '640',
    REPLAY_HEIGHT: '384',
    REPLAY_FPS: '15',
    REPLAY_BITRATE_KBPS: '600',
    REPLAY_TIMEOUT_MS: '20000',
    REPLAY_MAX_DURATION_MS: '15000',
    REPLAY_SETTLE_MS: '500',
    HEADLESS: 'true',
    LOG_LEVEL: 'error',
    ...overrides,
  };
}

test('el worker graba el canvas animado, detecta el final y genera un WebM reproducible', { timeout: 90000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-replay-worker-'));
  const mock = await startMockSite({
    brutes: { Brutus: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'none' } },
    fightAnimationMs: 1200,
  });
  try {
    const res = await runWorker(
      { fightId: 'fight-mock-1', brute: 'Brutus', opponent: 'Rival', outcome: 'win', date: '2026-12-22', source: 'mock' },
      workerEnv(dir, mock.url),
    );
    assert.equal(res.code, 0, `worker falló: ${res.out} ${res.err}`.slice(0, 800));
    assert.equal(res.json?.ok, true);
    assert.equal(res.json.recording.id, 'fight-mock-1');
    assert.equal(res.json.recording.width, 640);
    assert.equal(res.json.recording.height, 384);
    assert.equal(res.json.recording.fps, 15);
    assert.equal(res.json.recording.hasAudio, false);
    assert.equal(res.json.recording.source, 'mock');
    assert.ok(res.json.recording.durationMs >= 900, `duración ${res.json.recording.durationMs}`);
    assert.ok(res.json.recording.bytes > 2000, `bytes ${res.json.recording.bytes}`);
    assert.equal(existsSync(path.join(dir, 'bot.lock')), false, 'libera el lock al terminar');

    const videoFile = path.join(dir, 'fights', 'fight-mock-1', 'replay.webm');
    const metaFile = path.join(dir, 'fights', 'fight-mock-1', 'meta.json');
    const posterFile = path.join(dir, 'fights', 'fight-mock-1', 'poster.jpg');
    assert.ok(existsSync(videoFile));
    assert.ok(existsSync(metaFile));
    assert.ok(existsSync(posterFile));
    const bytes = readFileSync(videoFile);
    assert.deepEqual([...bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], 'cabecera EBML/WebM');
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    assert.equal(meta.bytes, bytes.length);
    const poster = readFileSync(posterFile);
    assert.deepEqual([...poster.subarray(0, 3)], [0xff, 0xd8, 0xff], 'miniatura JPEG');

    // Reproducible en Chromium: dimensiones correctas, avanza y pinta contenido real.
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const info = await page.evaluate(
        async ({ b64 }) => {
          const bin = atob(b64);
          const buf = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) buf[i] = bin.charCodeAt(i);
          const video = document.createElement('video');
          video.muted = true;
          video.src = URL.createObjectURL(new Blob([buf], { type: 'video/webm' }));
          await new Promise((resolve, reject) => {
            video.onloadeddata = resolve;
            video.onerror = () => reject(new Error('error de vídeo'));
            setTimeout(() => reject(new Error('timeout cargando vídeo')), 6000);
          });
          await video.play().catch(() => undefined);
          await new Promise((resolve) => setTimeout(resolve, 450));
          video.pause();
          const canvas = document.createElement('canvas');
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(video, 0, 0);
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let colored = 0;
          for (let i = 0; i < data.length; i += 400) {
            if (data[i] + data[i + 1] + data[i + 2] > 60) colored += 1;
          }
          return { w: video.videoWidth, h: video.videoHeight, t: video.currentTime, colored };
        },
        { b64: bytes.toString('base64') },
      );
      assert.equal(info.w, 640);
      assert.equal(info.h, 384);
      assert.ok(info.t > 0.1, `el vídeo avanza (t=${info.t})`);
      assert.ok(info.colored > 200, `fotogramas con contenido (${info.colored})`);
    } finally {
      await browser.close();
    }
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fallo de grabación: si la página no pinta canvas, el worker termina con error y sin archivo', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-replay-fail-'));
  const mock = await startMockSite({
    brutes: { Brutus: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'none' } },
    fightRenderBroken: true,
  });
  try {
    const res = await runWorker(
      { fightId: 'fight-mock-broken', brute: 'Brutus', opponent: 'Rival', outcome: 'loss', date: '2026-12-22', source: 'mock' },
      workerEnv(dir, mock.url, { REPLAY_TIMEOUT_MS: '5000' }),
    );
    assert.equal(res.code, 1);
    assert.equal(res.json?.ok, false);
    assert.ok(typeof res.json?.error === 'string' && res.json.error.length > 0);
    assert.equal(existsSync(path.join(dir, 'fights', 'fight-mock-broken')), false);
    assert.equal(existsSync(path.join(dir, 'bot.lock')), false, 'libera el lock aunque falle');
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lockfile compartido con el bot: si el bot está activo, el worker no graba', { timeout: 30000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-replay-lock-'));
  // PID vivo (el del propio test) simula al bot en ejecución.
  writeFileSync(path.join(dir, 'bot.lock'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  const mock = await startMockSite({
    brutes: { Brutus: { level: 2, xp: 0, fightsLeft: 1, levelUpPending: false, tournament: 'none' } },
  });
  try {
    const res = await runWorker(
      { fightId: 'fight-locked', brute: 'Brutus', opponent: 'Rival', outcome: 'win', date: '2026-12-22', source: 'mock' },
      workerEnv(dir, mock.url),
    );
    assert.equal(res.code, 1);
    assert.equal(res.json?.ok, false);
    assert.match(String(res.json?.error), /LOCKED|otra ejecución/i);
    assert.equal(existsSync(path.join(dir, 'fights', 'fight-locked')), false);
    // El lock del bot sigue intacto (no lo borra un lock ajeno).
    assert.equal(existsSync(path.join(dir, 'bot.lock')), true);
  } finally {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
