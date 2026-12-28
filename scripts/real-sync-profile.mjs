// Sincronización REAL de solo lectura del perfil (celda + /destiny + tooltips):
// abre el sitio con Playwright, lee el perfil del bruto, lo guarda en state.json
// y cachea los textos del sitio en data/item-descriptions.json. No combate,
// no inscribe, no elige mejoras ni gasta nada.
import { errorMessage } from '../dist/errors.js';
import { loadConfig } from '../dist/config.js';
import { Logger } from '../dist/logger.js';
import { BrowserSession } from '../dist/browser.js';
import { CellPage } from '../dist/pages/cell.js';
import { acquireRunLock, StateStore } from '../dist/storage.js';

const brute = process.argv[2] || 'sdaadsdasf123';
if (!/^[A-Za-z0-9_-]{1,60}$/.test(brute)) {
  console.error('Nombre de bruto no válido.');
  process.exit(2);
}
const config = loadConfig({ brute });
const runId = `real-profile-${Date.now()}`;
const logger = new Logger({
  runId,
  level: config.logLevel,
  dir: config.logDir,
  maxBytes: config.logMaxBytes,
  maxFiles: config.logMaxFiles,
  console: false,
});
let lock = null;
let browser = null;
try {
  lock = acquireRunLock(config.lockFile, logger);
  browser = await BrowserSession.launch(config, logger, new AbortController().signal);
  const cell = new CellPage(browser);
  const snapshot = await cell.open(brute);
  const profile = snapshot.profile ?? (await cell.readRealProfile(brute));
  if (!profile) throw new Error('La celda no devolvió perfil.');
  const store = new StateStore(config.stateFile, logger, false);
  store.load();
  const now = new Date();
  store.touchBrute(brute, runId, now);
  store.setTournamentPrompt(brute, snapshot.tournament === 'can_register', now);
  store.updateBruteProfile(brute, profile, 'cell_dom', now);
  store.updateBruteSnapshot(brute, { level: snapshot.level ?? profile.level, fightsLeft: snapshot.fightsLeft }, now);
  if (snapshot.rank !== null || snapshot.ascensions !== null) store.setBruteRank(brute, snapshot.rank, snapshot.ascensions, now);
  store.save();
  console.log(
    JSON.stringify(
      {
        ok: true,
        brute,
        level: profile.level,
        lang: profile.lang,
        items: profile.items.map((item) => ({
          kind: item.kind,
          name: item.name,
          label: item.label,
          hasDescription: Boolean(item.description),
          hasEffect: Boolean(item.effect),
          hasIcon: Boolean(item.icon),
        })),
      },
      null,
      2,
    ),
  );
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (lock) lock.release();
}
