// Worker del panel web para LEVEL UP!: lista opciones o confirma una mejora
// usando las mismas páginas y el mismo lock que el bot. Imprime SOLO JSON por stdout.

import { getGameDate } from '../bot.js';
import { effectiveBruteSettings, loadAccountsSafe } from '../accounts.js';
import { BrowserSession } from '../browser.js';
import { loadConfig } from '../config.js';
import { BotPauseError, errorMessage } from '../errors.js';
import { decisionAudit, scoreLevelUpChoices } from '../levelup-smart.js';
import { buildApiClient } from '../api-client.js';
import { Logger } from '../logger.js';
import { CellPage } from '../pages/cell.js';
import { LevelUpPage } from '../pages/levelup.js';
import { acquireRunLock, StateStore, type RunLock } from '../storage.js';
import { describeChoiceForDisplay, itemCacheFileFor, readItemTextCache } from '../item-descriptions.js';

const BRUTE_NAME = /^[A-Za-z0-9_-]{1,60}$/;

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function pauseCode(err: unknown): string {
  if (!(err instanceof BotPauseError)) return 'error';
  switch (err.code) {
    case 'AUTH_REQUIRED':
      return 'auth_required';
    case 'CHALLENGE_REQUIRED':
      return 'challenge_required';
    case 'LOCKED':
      return 'locked';
    case 'RATE_LIMITED':
      return 'rate_limited';
    case 'SELECTOR_NOT_FOUND':
      return 'selector_not_found';
    case 'HTTP_ERROR':
    case 'TRANSIENT_EXHAUSTED':
      return 'http_error';
    default:
      return 'error';
  }
}

async function main(): Promise<number> {
  const [mode, brute, rawIndex] = process.argv.slice(2);
  if ((mode !== 'list' && mode !== 'choose') || !brute || !BRUTE_NAME.test(brute)) {
    emit({ ok: false, error: 'bad_arguments' });
    return 2;
  }
  const index = mode === 'choose' ? Number.parseInt(rawIndex ?? '', 10) : null;
  if (mode === 'choose' && (index === null || !Number.isInteger(index) || index < 0)) {
    emit({ ok: false, error: 'bad_arguments' });
    return 2;
  }

  const config = loadConfig({ brute });
  const runId = `web-${Date.now()}`;
  const logger = new Logger({
    runId,
    level: config.logLevel,
    dir: config.logDir,
    maxBytes: config.logMaxBytes,
    maxFiles: config.logMaxFiles,
    console: false,
  });
  const signal = new AbortController().signal;
  let lock: RunLock | null = null;
  let browser: BrowserSession | null = null;

  try {
    lock = acquireRunLock(config.lockFile, logger);
    browser = await BrowserSession.launch(config, logger, signal);
    const api = buildApiClient(config, browser);
    const cell = new CellPage(browser, api);
    const levelUp = new LevelUpPage(browser, api);
    const snapshot = await cell.open(brute);
    if (!snapshot.levelUpPending) {
      emit({ ok: false, error: 'no_level_up_pending', brute });
      return 0;
    }
    const screen = await levelUp.open(brute, snapshot.level);
    const itemCache = readItemTextCache(itemCacheFileFor(config.stateFile));
    const options = screen.choices.map((choice) => ({
      index: choice.index,
      type: choice.type,
      label: choice.label,
      upgrade: choice.upgrade,
      hpMalusPct: choice.hpMalusPct,
      choiceId: choice.choiceId,
      info: describeChoiceForDisplay(choice, itemCache),
    }));
    const previousLevel = snapshot.level ?? screen.previousLevel;
    // Recomendación del motor smart para la ficha del bruto (no envía nada al sitio).
    const accountsData = loadAccountsSafe(config.accountsFile, config.userDataDir);
    const smartSettings = effectiveBruteSettings(accountsData, brute, config.levelUpStrategy);
    const decision = scoreLevelUpChoices({
      brute,
      currentLevel: previousLevel,
      nextLevel: screen.nextLevel,
      build: snapshot.build,
      choices: screen.choices,
      profile: smartSettings.buildProfile,
      weights: smartSettings.buildWeights,
      minConfidence: config.levelUpMinConfidence,
    });
    const audit = decisionAudit(decision);
    const recommendation = {
      engineVersion: decision.engineVersion,
      profile: decision.profile,
      weights: decision.weights,
      confidence: decision.confidence,
      minConfidence: decision.minConfidence,
      lowConfidence: decision.lowConfidence,
      reason: decision.reason,
      dataComplete: decision.dataComplete,
      explanation: decision.explanation,
      recommended: decision.recommended,
      scores: decision.scores,
      simulationSupported: false,
    };
    if (mode === 'list') {
      emit({ ok: true, brute, previousLevel, nextLevel: screen.nextLevel, options, recommendation });
      return 0;
    }

    const choice = screen.choices.find((candidate) => candidate.index === index);
    if (!choice) {
      emit({ ok: false, error: 'invalid_choice', options });
      return 0;
    }
    const confirmation = await levelUp.confirm(brute, choice);
    const after = await cell.open(brute);
    const confirmedBy = confirmation.apiConfirmed ? 'api' : 'ui';
    const newLevel = after.level ?? confirmation.level;
    const store = new StateStore(config.stateFile, logger, false);
    store.load();
    store.touchBrute(brute, runId, new Date());
    const acceptedRecommendation = decision.recommended?.index === index;
    store.recordLevelUp(brute, {
      ...audit,
      date: getGameDate(new Date(), config.gameTimezone),
      strategy: 'manual',
      source: 'web',
      confirmedBy,
      choiceId: choice.choiceId,
      choiceLabel: choice.label,
      choiceType: choice.type,
      previousLevel,
      newLevel,
      unlockedFights: after.fightsLeft,
      reason: acceptedRecommendation ? 'web_accepted_recommendation' : 'web_manual_choice',
    });
    store.save();
    emit({
      ok: true,
      brute,
      choiceLabel: choice.label,
      previousLevel,
      newLevel,
      unlockedFights: after.fightsLeft,
      confirmedBy,
      levelUpPending: after.levelUpPending,
      options,
      recommendation,
    });
    return 0;
  } catch (err) {
    emit({ ok: false, error: pauseCode(err), message: errorMessage(err).slice(0, 300) });
    return 1;
  } finally {
    if (browser) await browser.close();
    if (lock) lock.release();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    emit({ ok: false, error: 'error', message: errorMessage(err).slice(0, 300) });
    process.exitCode = 1;
  });
