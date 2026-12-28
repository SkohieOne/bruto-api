// Worker de grabación del render real de la pelea (proceso aparte, poca RAM).
// Abre la página oficial /:bruto/fight/:id en un contexto aislado y anónimo (sin
// perfil ni credenciales), espera a que el canvas del juego esté visible, graba
// su contenido con canvas.captureStream + MediaRecorder (WebM VP8) a resolución y
// bitrate configurables, y detecta el final por DOM (botón «Replay») más
// estabilidad del canvas. Nunca envía PATCH /api/fight ni lanza combates.
// Usa el mismo lockfile que el bot: una sola grabación o ejecución a la vez.

import { randomUUID } from 'node:crypto';
import { chromium, type Browser, type Page } from 'playwright';
import { loadConfig } from '../config.js';
import { errorMessage } from '../errors.js';
import { Logger } from '../logger.js';
import { ReplayStore } from '../replay-store.js';
import { acquireRunLock, type RunLock } from '../storage.js';

interface Payload {
  fightId: string;
  brute: string;
  opponent: string | null;
  outcome: 'win' | 'loss' | 'unknown';
  date: string | null;
  source: 'site' | 'mock';
}

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePayload(raw: string | undefined): Payload | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<Payload>;
    if (typeof data.fightId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(data.fightId)) return null;
    if (typeof data.brute !== 'string' || data.brute.length === 0) return null;
    return {
      fightId: data.fightId,
      brute: data.brute.slice(0, 80),
      opponent: typeof data.opponent === 'string' ? data.opponent.slice(0, 80) : null,
      outcome: data.outcome === 'win' || data.outcome === 'loss' ? data.outcome : 'unknown',
      date: typeof data.date === 'string' ? data.date.slice(0, 40) : null,
      source: data.source === 'mock' ? 'mock' : 'site',
    };
  } catch {
    return null;
  }
}

interface CanvasBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function canvasBox(page: Page): Promise<CanvasBox | null> {
  const box = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const style = getComputedStyle(canvas);
    if (style.visibility === 'hidden' || style.display === 'none' || rect.width < 32 || rect.height < 32) return null;
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  if (!box) return null;
  const vw = page.viewportSize()?.width ?? 1280;
  const vh = page.viewportSize()?.height ?? 800;
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const width = Math.min(vw - x, Math.floor(box.width));
  const height = Math.min(vh - y, Math.floor(box.height));
  if (width < 32 || height < 32) return null;
  return { x, y, width, height };
}

async function main(): Promise<number> {
  const payload = parsePayload(process.argv[2]);
  if (!payload) {
    emit({ ok: false, error: 'Argumentos de grabación no válidos.' });
    return 2;
  }
  const config = loadConfig({});
  const replay = config.replayVideo;
  if (!replay.enabled) {
    emit({ ok: false, error: 'La grabación de vídeo está desactivada.' });
    return 1;
  }
  const store = new ReplayStore({
    dir: config.fightReplay.dir,
    retentionDays: config.fightReplay.retentionDays,
    maxMb: config.fightReplay.maxMb,
  });
  const logger = new Logger({
    runId: `replay-${randomUUID().slice(0, 8)}`,
    level: config.logLevel,
    dir: config.logDir,
    maxBytes: config.logMaxBytes,
    maxFiles: config.logMaxFiles,
    console: false,
  });

  let lock: RunLock | null = null;
  let browser: Browser | null = null;
  try {
    lock = acquireRunLock(config.lockFile, logger);
    const url = `${config.baseUrl.replace(/\/+$/, '')}/${encodeURIComponent(payload.brute)}/fight/${encodeURIComponent(payload.fightId)}`;
    browser = await chromium.launch({
      headless: true,
      args: [
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-component-update',
        '--mute-audio',
        '--js-flags=--max-old-space-size=256',
      ],
      timeout: Math.min(replay.timeoutMs, 30_000),
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'es-ES',
      deviceScaleFactor: 1,
      reducedMotion: 'no-preference',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(replay.timeoutMs);

    const chunks: Buffer[] = [];
    let finishRecording: ((info: { durationMs: number; frames: number; mime: string }) => void) | null = null;
    const recordingDone = new Promise<{ durationMs: number; frames: number; mime: string }>((resolve) => {
      finishRecording = resolve;
    });
    await page.exposeFunction('__mbReplayChunk', (b64: string) => {
      if (typeof b64 === 'string' && b64.length > 0) chunks.push(Buffer.from(b64, 'base64'));
    });
    await page.exposeFunction('__mbReplayDone', (info: { durationMs?: number; frames?: number; mime?: string }) => {
      finishRecording?.({
        durationMs: Math.max(1, Math.round(Number(info?.durationMs) || 1)),
        frames: Math.max(0, Math.round(Number(info?.frames) || 0)),
        mime: typeof info?.mime === 'string' ? info.mime : 'video/webm',
      });
    });

    const navTimeout = Math.min(replay.timeoutMs, 40_000);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: navTimeout });

    // 1) Espera a que el visor del juego muestre el canvas.
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector('canvas');
        if (!canvas) return false;
        const rect = canvas.getBoundingClientRect();
        const style = getComputedStyle(canvas);
        return style.visibility !== 'hidden' && style.display !== 'none' && rect.width >= 32 && rect.height >= 32;
      },
      null,
      { timeout: Math.max(1000, replay.timeoutMs) },
    );
    // Si existe el botón de pausa del juego, la reproducción ya arrancó; si el
    // visor no lo tiene, se espera un instante para que el canvas empiece a pintar.
    const hasPause = await page
      .waitForFunction(
        () => [...document.querySelectorAll('button')].some((b) => /pause/i.test(b.getAttribute('aria-label') || '')),
        null,
        { timeout: Math.min(4000, replay.timeoutMs) },
      )
      .then(() => true)
      .catch(() => false);
    if (!hasPause) await sleep(300);
    await page
      .locator('canvas')
      .first()
      .scrollIntoViewIfNeeded()
      .catch(() => undefined);
    const box = await canvasBox(page);
    if (!box) throw new Error('El canvas del juego no está visible.');
    const posterBox = box;

    // 2) Arranca la grabación del canvas del juego en un lienzo intermedio a la
    //    resolución configurada (el canvas oficial mide 500x300).
    const startedAt = Date.now();
    const mime = await page.evaluate(
      async ({ width, height, fps, bitrateKbps }) => {
        const source = document.querySelector('canvas');
        if (!source) throw new Error('canvas no encontrado');
        const stage = document.createElement('canvas');
        stage.width = width;
        stage.height = height;
        const ctx = stage.getContext('2d', { alpha: false });
        if (!ctx) throw new Error('sin contexto 2D');
        let raf = 0;
        let frames = 0;
        const draw = (): void => {
          try {
            ctx.drawImage(source, 0, 0, width, height);
            frames += 1;
          } catch {
            // cuadro perdido: se reintenta en el siguiente
          }
          raf = requestAnimationFrame(draw);
        };
        raf = requestAnimationFrame(draw);
        const candidates = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'];
        const chosen = candidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));
        if (!chosen) throw new Error('MediaRecorder no soporta WebM');
        const stream = stage.captureStream(fps);
        const recorder = new MediaRecorder(stream, { mimeType: chosen, videoBitsPerSecond: Math.max(200, bitrateKbps) * 1000 });
        const t0 = performance.now();
        let chain: Promise<void> = Promise.resolve();
        recorder.ondataavailable = (event: BlobEvent) => {
          const blob = event.data;
          if (!blob || blob.size === 0) return;
          chain = chain
            .then(async () => {
              const bytes = new Uint8Array(await blob.arrayBuffer());
              let bin = '';
              const step = 0x8000;
              for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)));
              await (window as unknown as { __mbReplayChunk: (b64: string) => Promise<void> }).__mbReplayChunk(btoa(bin));
            })
            .catch(() => undefined);
        };
        recorder.onstop = () => {
          cancelAnimationFrame(raf);
          for (const track of stream.getTracks()) track.stop();
          void chain.then(() => {
            void (window as unknown as { __mbReplayDone: (info: Record<string, unknown>) => Promise<void> }).__mbReplayDone({
              durationMs: Math.round(performance.now() - t0),
              frames,
              mime: chosen,
            });
          });
        };
        (window as unknown as { __mbReplayStop: () => void }).__mbReplayStop = () => {
          if (recorder.state !== 'inactive') recorder.stop();
        };
        recorder.start(1000);
        return chosen;
      },
      { width: replay.width, height: replay.height, fps: replay.fps, bitrateKbps: replay.bitrateKbps },
    );

    // 3) Miniatura (fotograma del inicio) y espera del final: botón «Replay»
    //    en el DOM + canvas estable durante settleMs, con tope de duración.
    let poster: Buffer | null = null;
    await sleep(Math.min(900, Math.max(200, Math.floor(replay.maxDurationMs / 4))));
    poster = await page.screenshot({ type: 'jpeg', quality: 82, clip: posterBox }).catch(() => null);

    const pollMs = 250;
    const stableNeeded = Math.max(1, Math.ceil(replay.settleMs / pollMs));
    let replaySeen = false;
    let stable = 0;
    let lastHash = '';
    let endReason = 'max_duration';
    while (Date.now() - startedAt < replay.maxDurationMs) {
      await sleep(pollMs);
      const state = await page
        .evaluate(() => ({
          replay: [...document.querySelectorAll('button')].some((b) => /replay/i.test(b.getAttribute('aria-label') || '')),
        }))
        .catch(() => ({ replay: false }));
      if (state.replay) replaySeen = true;
      if (replaySeen) {
        const shot = await page.screenshot({ type: 'png', clip: posterBox }).catch(() => null);
        const hash = shot
          ? `${shot.length}:${shot.subarray(0, 24).toString('hex')}:${shot.subarray(shot.length - 24).toString('hex')}`
          : '';
        if (hash && hash === lastHash) stable += 1;
        else {
          stable = 0;
          lastHash = hash;
        }
        if (stable >= stableNeeded) {
          endReason = 'replay_stable';
          break;
        }
      }
    }
    const durationBeforeStop = Date.now() - startedAt;
    await page.evaluate(() => (window as unknown as { __mbReplayStop?: () => void }).__mbReplayStop?.()).catch(() => undefined);
    const info = await Promise.race([recordingDone, sleep(6000).then(() => null)]);
    if (!info) throw new Error('La grabación no terminó a tiempo (MediaRecorder).');
    await browser.close();
    browser = null;

    const video = Buffer.concat(chunks);
    if (video.length < 32) throw new Error('La grabación quedó vacía.');
    const durationMs = Math.max(1, Math.min(replay.maxDurationMs, info.durationMs || durationBeforeStop));
    const saved = store.save({
      id: payload.fightId,
      video,
      poster,
      meta: {
        brute: payload.brute,
        opponent: payload.opponent,
        outcome: payload.outcome,
        date: payload.date,
        recordedAt: new Date().toISOString(),
        durationMs,
        width: replay.width,
        height: replay.height,
        fps: replay.fps,
        bitrateKbps: replay.bitrateKbps,
        hasAudio: false,
        source: payload.source,
      },
    });
    if (!saved) throw new Error('No se pudo guardar la grabación en disco.');
    emit({
      ok: true,
      recording: saved,
      endReason,
      frames: info.frames,
      mime,
      bytes: video.length,
      chunks: chunks.length,
    });
    return 0;
  } catch (err) {
    emit({ ok: false, error: errorMessage(err).slice(0, 300) });
    return 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    lock?.release();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    emit({ ok: false, error: errorMessage(err).slice(0, 300) });
    process.exitCode = 1;
  });
