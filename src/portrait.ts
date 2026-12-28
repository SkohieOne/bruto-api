// Captura del personaje renderizado por el juego (solo Playwright, sin fetch propio).
// El sitio pinta al bruto como <img alt="<bruto>" src="data:image/png;base64,...">
// (render oficial con transparencia y resolución nativa ~2x). Se guarda ese PNG
// tal cual; si no existe se hace screenshot del elemento a 2x con fondo
// transparente. Nunca se redibuja el personaje ni se copian assets al repo.

import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CDPSession, Page } from 'playwright';
import { decodePngDataUrl, pngSize } from './cell-dom.js';
import type { AppConfig } from './config.js';

export const PORTRAIT_RETENTION_DAYS = 30;
export const PORTRAIT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const LEGACY_CANDIDATES = ['[data-mb-brute-visual]', 'main canvas', 'main svg[class*="brute" i]'];

export type PortraitCapture =
  | { ok: true; buffer: Buffer; width: number; height: number; source: 'official_img_data_url' | 'official_img_screenshot' | 'element_screenshot'; selector: string }
  | { ok: false; reason: string };

export function portraitsDir(config: AppConfig): string {
  const override = process.env.PORTRAITS_DIR?.trim();
  return override ? path.resolve(process.cwd(), override) : path.join(path.dirname(config.stateFile), 'portraits');
}

export function portraitFile(dir: string, brute: string): string {
  return path.join(dir, `${brute}.png`);
}

/** Retención por días y límite total en bytes; conserva siempre la captura recién hecha. */
export function prunePortraits(dir: string, keepFile: string): void {
  try {
    const files = readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.png'))
      .map((name) => {
        const full = path.join(dir, name);
        try {
          const st = statSync(full);
          return { full, mtime: st.mtimeMs, size: st.size };
        } catch {
          return null;
        }
      })
      .filter((item): item is { full: string; mtime: number; size: number } => item !== null)
      .sort((a, b) => b.mtime - a.mtime);
    const cutoff = Date.now() - PORTRAIT_RETENTION_DAYS * 86_400_000;
    let total = 0;
    for (const file of files) {
      const isKept = path.resolve(file.full) === path.resolve(keepFile);
      if (!isKept && (file.mtime < cutoff || total + file.size > PORTRAIT_MAX_TOTAL_BYTES)) {
        rmSync(file.full, { force: true });
        continue;
      }
      total += file.size;
    }
  } catch {
    // La limpieza es best-effort; no invalida la captura.
  }
}

/** Guarda el PNG en data/portraits (privado, fuera de git por .gitignore). */
export function savePortrait(dir: string, brute: string, buffer: Buffer): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = portraitFile(dir, brute);
  writeFileSync(file, buffer, { mode: 0o600 });
  prunePortraits(dir, file);
  return file;
}

async function withScale2x<T>(page: Page, fn: () => Promise<T>): Promise<T> {
  let cdp: CDPSession | null = null;
  try {
    cdp = await page.context().newCDPSession(page);
    const viewport = page.viewportSize() ?? { width: 1366, height: 900 };
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 2, mobile: false });
  } catch {
    cdp = null;
  }
  try {
    return await fn();
  } finally {
    if (cdp) {
      await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
  }
}

/** Busca el <img alt="<bruto>"> con data URL PNG más grande dentro de <main>. */
async function findOfficialDataImage(page: Page, brute: string): Promise<{ src: string; width: number } | null> {
  try {
    return await page.evaluate((name) => {
      const main = document.querySelector('main') || document.querySelector('#root') || document.body;
      let best: { src: string; width: number } | null = null;
      for (const img of [...main.querySelectorAll('img')]) {
        if (img.getAttribute('alt') !== name) continue;
        const src = img.getAttribute('src') || '';
        const width = img.getBoundingClientRect().width;
        if (!src.startsWith('data:image/png;base64,') || width < 24) continue;
        if (!best || width > best.width) best = { src, width };
      }
      return best;
    }, brute);
  } catch {
    return null;
  }
}

async function screenshotBestImg(page: Page, brute: string): Promise<{ buffer: Buffer; width: number; height: number; selector: string } | null> {
  try {
    const handle = await page.evaluateHandle((name) => {
      const main = document.querySelector('main') || document.querySelector('#root') || document.body;
      let best: Element | null = null;
      let bestWidth = 0;
      for (const img of [...main.querySelectorAll('img')]) {
        if (img.getAttribute('alt') !== name) continue;
        const box = img.getBoundingClientRect();
        if (box.width < 24 || box.height < 24) continue;
        if (box.width > bestWidth) {
          best = img;
          bestWidth = box.width;
        }
      }
      return best;
    }, brute);
    const element = handle.asElement();
    if (!element) {
      await handle.dispose();
      return null;
    }
    const locator = element as unknown as { boundingBox: () => Promise<{ width: number; height: number } | null>; screenshot: (o: Record<string, unknown>) => Promise<Buffer> };
    const box = await locator.boundingBox();
    if (!box || box.width < 24 || box.height < 24 || box.width > 600 || box.height > 900) {
      await handle.dispose();
      return null;
    }
    const buffer = await withScale2x(page, () => locator.screenshot({ type: 'png', omitBackground: true, timeout: 10_000 }));
    await handle.dispose();
    const size = pngSize(buffer);
    if (!size) return null;
    return { buffer, width: size.width, height: size.height, selector: `main img[alt="${brute}"]` };
  } catch {
    return null;
  }
}

/**
 * Captura el personaje del bruto desde la página actual (debe ser su celda).
 * Devuelve el PNG y su origen, o el motivo exacto del fallo.
 */
export async function captureBrutePortrait(page: Page, brute: string): Promise<PortraitCapture> {
  // La SPA pinta al bruto después de hidratar: esperar a que aparezca su <img alt>.
  await page
    .waitForFunction(
      (name) =>
        [...document.querySelectorAll('img')].some((img) => img.getAttribute('alt') === name && img.getBoundingClientRect().width >= 24) ||
        Boolean(document.querySelector('[data-mb-brute-visual], main canvas, svg[class*="brute" i]')),
      brute,
      { timeout: 8000 },
    )
    .catch(() => undefined);
  // 1) Render oficial: <img alt="bruto"> con PNG en data URL (resolución nativa, transparente).
  let official = await findOfficialDataImage(page, brute);
  for (let attempt = 0; !official && attempt < 8; attempt += 1) {
    await page.waitForTimeout(300);
    official = await findOfficialDataImage(page, brute);
  }
  if (official) {
    const buffer = decodePngDataUrl(official.src);
    if (buffer) {
      const size = pngSize(buffer);
      if (size) return { ok: true, buffer, width: size.width, height: size.height, source: 'official_img_data_url', selector: `main img[alt="${brute}"][src^="data:image/png;base64,"]` };
      return { ok: false, reason: 'data_url_invalid_png' };
    }
    return { ok: false, reason: 'data_url_decode_failed' };
  }
  // 2) Screenshot del <img> oficial del bruto a 2x y sin fondo.
  const img = await screenshotBestImg(page, brute);
  if (img) return { ok: true, ...img, source: 'official_img_screenshot' };

  // 3) Respaldo para mock/versiones con canvas u otro contenedor visual.
  let reason = 'brute_image_not_found';
  for (const selector of LEGACY_CANDIDATES) {
    try {
      const locator = page.locator(selector).first();
      if ((await locator.count()) === 0) continue;
      if (!(await locator.isVisible())) {
        reason = 'element_not_visible';
        continue;
      }
      const box = await locator.boundingBox();
      if (!box) {
        reason = 'element_without_size';
        continue;
      }
      if (box.width < 24 || box.height < 24) {
        reason = 'element_too_small';
        continue;
      }
      if (box.width > 1400 || box.height > 1400) {
        reason = 'element_too_large';
        continue;
      }
      const buffer = await withScale2x(page, () => locator.screenshot({ type: 'png', omitBackground: true, timeout: 10_000 }));
      const size = pngSize(buffer);
      if (!size) {
        reason = 'screenshot_not_png';
        continue;
      }
      return { ok: true, buffer, width: size.width, height: size.height, source: 'element_screenshot', selector };
    } catch (err) {
      reason = `screenshot_failed:${(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
    }
  }
  return { ok: false, reason };
}
