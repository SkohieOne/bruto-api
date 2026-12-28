// Presentación de rango y torneos en la ficha: parser DOM (fixture anonimizada),
// progreso hacia el siguiente rango, estado del torneo de hoy, resumen, historial
// con rango antes/después y línea de tiempo unificada.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { extractTournamentRowsRaw } from '../dist/cell-dom.js';
import { SELECTORS } from '../dist/selectors.js';
import { parseTournamentRows, roundBreakdown, tournamentStreak } from '../dist/tournaments.js';
import {
  buildBruteJourney,
  buildRankProgress,
  buildTournamentSummary,
  decorateTournamentHistory,
  levelAcrossRanks,
  rankAtDate,
  rankLadderView,
  rankRequirementText,
  rankTier,
  tournamentToday,
  verifiedTournamentWins,
} from '../dist/brute-journey.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = readFileSync(path.join(here, 'fixtures', 'tournaments-history-anonymized.html'), 'utf8');
const SEL = SELECTORS.cell.dom;

let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true });
});
test.after(async () => {
  await browser?.close();
});

async function readRows(html) {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
  const rows = await page.evaluate(extractTournamentRowsRaw, {
    sel: {
      main: SEL.main,
      table: SEL.tournamentsTable,
      row: SEL.tournamentsRow,
      date: SEL.tournamentsDate,
      link: SEL.tournamentsLink,
      result: SEL.tournamentsResult,
      fallbackLink: SEL.tournamentsFallbackLink,
    },
  });
  await page.close();
  return rows;
}

function rec(overrides) {
  return {
    brute: 'Sample-Brute',
    date: '2026-12-21',
    type: 'daily',
    status: 'completed',
    outcome: 'eliminated',
    roundReached: null,
    wins: null,
    losses: null,
    place: null,
    rewardGold: null,
    rewardXp: null,
    rounds: null,
    verified: true,
    source: 'dom',
    registeredAt: null,
    readAt: '2026-12-23T10:00:00.000Z',
    url: null,
    ...overrides,
  };
}

test('fixture DOM de torneos: extrae fecha, enlace/tipo y puesto; parser real y dedupe', async () => {
  const rows = await readRows(fixture);
  assert.equal(rows.length, 4, 'la fila duplicada se descarta ya en la extracción');
  assert.deepEqual(rows[0], { date: '22/12/2026', label: 'Global tournament', href: '/Sample-Brute/tournament/global/2026-12-22', result: '8192nd' });
  const { entries, skipped } = parseTournamentRows('Sample-Brute', rows);
  assert.equal(entries.length, 4);
  assert.equal(skipped, 0);
  const dailyWin = entries.find((e) => e.date === '2026-12-21');
  assert.equal(dailyWin.type, 'daily');
  assert.equal(dailyWin.outcome, 'winner');
  assert.equal(dailyWin.place, 1);
  assert.equal(dailyWin.wins, 6);
  assert.equal(dailyWin.roundReached, 6);
  assert.equal(dailyWin.rewardGold, 100);
  assert.equal(dailyWin.rewardXp, 1);
  assert.equal(dailyWin.verified, true);
  assert.equal(dailyWin.url, '/Sample-Brute/tournament/2026-12-21');
  const dailyLost = entries.find((e) => e.date === '2026-12-20');
  assert.equal(dailyLost.outcome, 'eliminated');
  assert.equal(dailyLost.place, 8);
  assert.equal(dailyLost.wins, 3);
  assert.equal(dailyLost.roundReached, 3);
  assert.equal(dailyLost.rewardGold, null);
  const global = entries.find((e) => e.date === '2026-12-22');
  assert.equal(global.type, 'global');
  assert.equal(global.outcome, 'eliminated');
  assert.equal(global.place, 8192);
  assert.equal(global.wins, null, 'sin rondas verificadas no se deducen victorias del global');
  assert.equal(global.roundReached, null);
});

test('sin tabla: respaldo por enlaces visibles del cuerpo', async () => {
  const rows = await readRows('<main><ul><li>20/12/2026 16th <a href="/X/tournament/2026-12-20">Daily tournament</a></li></ul></main>');
  assert.equal(rows.length, 1);
  const { entries } = parseTournamentRows('X', rows);
  assert.equal(entries[0].date, '2026-12-20');
  assert.equal(entries[0].place, 16);
  assert.equal(entries[0].wins, 2);
});

test('desglose por ronda y racha: solo torneos diarios verificados con victorias', () => {
  const records = [
    rec({ date: '2026-12-21', outcome: 'winner', wins: 6, roundReached: 6, place: 1, rewardGold: 100, rewardXp: 1 }),
    rec({ date: '2026-12-20', outcome: 'eliminated', wins: 2, roundReached: 2, place: 16 }),
    rec({ date: '2026-12-19', outcome: 'eliminated', wins: 0, roundReached: 0, place: 64 }),
  ];
  const rounds = roundBreakdown(records);
  assert.equal(rounds.length, 6);
  assert.deepEqual(rounds[0], { round: 1, played: 3, won: 2, lost: 1 });
  assert.deepEqual(rounds[1], { round: 2, played: 2, won: 2, lost: 0 });
  assert.deepEqual(rounds[2], { round: 3, played: 2, won: 1, lost: 1 });
  assert.deepEqual(rounds[5], { round: 6, played: 1, won: 1, lost: 0 });
  assert.deepEqual(tournamentStreak(records), { outcome: 'winner', count: 1 });
  assert.deepEqual(tournamentStreak(records.slice(1)), { outcome: 'eliminated', count: 2 });
  assert.deepEqual(tournamentStreak([]), { outcome: null, count: 0 });
});

test('categoría de rango y requisito en una frase', () => {
  assert.equal(rankTier(1).key, 'bronze');
  assert.equal(rankTier(5).key, 'silver');
  assert.equal(rankTier(8).key, 'gold');
  assert.equal(rankTier(12).key, 'legend');
  assert.equal(rankRequirementText(11, null), 'Gana un torneo para ascender.');
  assert.equal(rankRequirementText(9, null), 'Gana 3 torneos para ascender.');
  assert.equal(rankRequirementText(0, 0), 'Gana 12 torneos diarios para la siguiente ascensión.');
  assert.equal(rankRequirementText(0, 2), 'Gana 14 torneos diarios para la siguiente ascensión.');
});

test('progreso de rango: victorias verificadas desde el último ascenso; sin historial = unknown', () => {
  const records = [
    rec({ date: '2026-12-21', outcome: 'winner', wins: 6, place: 1, rewardGold: 100, rewardXp: 1 }),
    rec({ date: '2026-12-10', outcome: 'winner', wins: 6, place: 1, rewardGold: 100, rewardXp: 1 }),
  ];
  const changes = [
    { at: '2026-12-15T08:00:00.000Z', date: '2026-12-15', type: 'rank_up', verified: true, previousLevel: 4, newLevel: 1, previousRank: 11, newRank: 10, previousAscensions: 0, newAscensions: 0 },
  ];
  const info = verifiedTournamentWins(records, changes, true);
  assert.equal(info.wins, 1, 'solo cuenta la victoria posterior al ascenso');
  assert.equal(info.since, '2026-12-15');
  const prog = buildRankProgress(10, 0, records, changes, true);
  assert.equal(prog.label, 'Rango 2');
  assert.equal(prog.winsNeeded, 2);
  assert.equal(prog.winsVerified, 1);
  assert.equal(prog.barValue, 1);
  assert.equal(prog.barMax, 2);
  assert.equal(prog.requirement, 'Gana 2 torneos para ascender.');
  const unknown = buildRankProgress(11, null, records, changes, false);
  assert.equal(unknown.winsVerified, null);
  assert.equal(unknown.barValue, null);
  assert.equal(unknown.winsSource, 'unknown');
});

test('estado del torneo de hoy: finalizado, en curso, inscrito, no inscrito, no disponible y sin leer', () => {
  const today = '2026-12-23';
  const finished = tournamentToday({
    records: [rec({ date: '2026-12-23', outcome: 'eliminated', roundReached: 2, place: 16 })],
    prompt: false,
    todayUtc: today,
  });
  assert.equal(finished.state, 'finished');
  assert.match(finished.label, /Finalizado · ronda 2 · puesto #16/);

  const inProgress = tournamentToday({
    records: [rec({ date: '2026-12-23', status: 'registered', outcome: 'unknown', verified: true, source: 'state', registeredAt: '2026-12-23T09:15:00.000Z' })],
    prompt: false,
    todayUtc: today,
  });
  assert.equal(inProgress.state, 'in_progress');
  assert.equal(inProgress.label, 'En curso');

  const registered = tournamentToday({
    records: [rec({ date: '2026-12-24', status: 'registered', outcome: 'unknown', verified: true, source: 'state', registeredAt: '2026-12-23T09:15:00.000Z' })],
    prompt: false,
    todayUtc: today,
  });
  assert.equal(registered.state, 'registered');
  assert.match(registered.label, /Inscrito/);
  assert.ok(registered.label.includes('09:15') || registered.label.includes('10:15') || registered.label.includes('08:15'), 'hora local de la inscripción');

  const notRegistered = tournamentToday({ records: [], prompt: true, todayUtc: today });
  assert.equal(notRegistered.state, 'not_registered');
  assert.equal(notRegistered.canRegister, true);
  const excluded = tournamentToday({ records: [], prompt: true, todayUtc: today, excluded: true });
  assert.equal(excluded.canRegister, false);
  assert.match(excluded.detail, /excluido/);

  const unavailable = tournamentToday({ records: [], prompt: false, todayUtc: today });
  assert.equal(unavailable.state, 'unavailable');
  assert.equal(unavailable.canRegister, false);
  const unread = tournamentToday({ records: [], prompt: null, todayUtc: today });
  assert.equal(unread.state, 'unread');
});

test('resumen de torneos: jugados, títulos, mejor ronda, tasa, recompensas y racha', () => {
  const records = [
    rec({ date: '2026-12-21', outcome: 'winner', wins: 6, roundReached: 6, place: 1, rewardGold: 100, rewardXp: 1 }),
    rec({ date: '2026-12-20', outcome: 'eliminated', wins: 3, roundReached: 3, place: 8 }),
    rec({ date: '2026-12-22', type: 'global', outcome: 'eliminated', place: 8192 }),
    rec({ date: '2026-12-24', status: 'registered', outcome: 'unknown', verified: true }),
  ];
  const summary = buildTournamentSummary(records, true, '2026-12-23T10:00:00.000Z');
  assert.equal(summary.played, 3);
  assert.equal(summary.verified, 3);
  assert.equal(summary.titles, 1);
  assert.equal(summary.dailyPlayed, 2);
  assert.equal(summary.dailyWon, 1);
  assert.equal(summary.bestRound, 6);
  assert.equal(summary.bestPlace, 1);
  assert.equal(summary.rewardGold, 100);
  assert.equal(summary.rewardXp, 1);
  assert.ok(Math.abs(summary.successRate - 1 / 3) < 1e-9);
  assert.equal(summary.streak.outcome, 'eliminated');
  assert.equal(summary.streak.count, 1);
  assert.equal(summary.historyRead, true);
});

test('rango antes/después por torneo e historial decorado', () => {
  const changes = [
    { at: '2026-12-21T18:00:00.000Z', date: '2026-12-21', type: 'rank_up', verified: true, previousLevel: 5, newLevel: 1, previousRank: 11, newRank: 10, previousAscensions: 0, newAscensions: 0 },
  ];
  assert.deepEqual(rankAtDate(changes, 10, '2026-12-21'), { before: 11, after: 10 });
  assert.deepEqual(rankAtDate(changes, 10, '2026-12-22'), { before: 10, after: 10 });
  assert.deepEqual(rankAtDate(changes, 10, '2026-12-20'), { before: 11, after: 11 });
  assert.deepEqual(rankAtDate([], 11, '2026-12-20'), { before: 11, after: 11 });
  assert.deepEqual(rankAtDate([], null, '2026-12-20'), { before: null, after: null });
  const history = decorateTournamentHistory(
    [rec({ date: '2026-12-21', outcome: 'winner', wins: 6, place: 1, rewardGold: 100, rewardXp: 1 }), rec({ date: '2026-12-20', outcome: 'eliminated', place: 16 })],
    10,
    changes,
  );
  assert.equal(history.length, 2);
  assert.equal(history[0].date, '2026-12-21');
  assert.equal(history[0].rankBeforeLabel, 'Rango 1');
  assert.equal(history[0].rankAfterLabel, 'Rango 2');
  assert.equal(history[1].rankBeforeLabel, 'Rango 1');
  assert.equal(history[1].rankAfterLabel, 'Rango 1');
});

test('línea de tiempo unificada: ascenso con reinicio, subida de nivel y torneos', () => {
  const changes = [
    { at: '2026-12-21T18:00:00.000Z', date: '2026-12-21', type: 'rank_up', verified: true, previousLevel: 5, newLevel: 1, previousRank: 11, newRank: 10, previousAscensions: 0, newAscensions: 0 },
    { at: '2026-12-20T09:00:00.000Z', date: '2026-12-20', type: 'level_reset_unknown', verified: false, previousLevel: 4, newLevel: 1, previousRank: 10, newRank: 10, previousAscensions: 0, newAscensions: 0 },
  ];
  const levelUps = [
    { at: '2026-12-22T10:00:00.000Z', previousLevel: 1, newLevel: 2, status: 'completed', choiceLabel: 'Knife', choiceType: 'weapon', strategy: 'priority', engineVersion: 'priority-1.0.0' },
    { at: '2026-12-22T11:00:00.000Z', previousLevel: 2, newLevel: 3, status: 'paused', choiceLabel: 'Sai' },
  ];
  const tournaments = [rec({ date: '2026-12-21', outcome: 'winner', wins: 6, roundReached: 6, place: 1, rewardGold: 100, rewardXp: 1 })];
  const journey = buildBruteJourney({ rankChanges: changes, levelUps, tournaments });
  const kinds = journey.map((e) => e.kind);
  assert.deepEqual(kinds, ['level_up', 'rank_up', 'tournament', 'level_reset']);
  assert.match(journey.find((e) => e.kind === 'rank_up').title, /Rango 1 → Rango 2/);
  assert.match(journey.find((e) => e.kind === 'rank_up').detail, /vuelve al nivel 1/);
  assert.match(journey.find((e) => e.kind === 'level_reset').detail, /No es un error/);
  assert.match(journey.find((e) => e.kind === 'tournament').detail, /campeón · ronda 6 · puesto #1 · 100 oro · 1 XP/);
});

test('nivel a lo largo de los rangos y escalera con estados passed/current/future', () => {
  const changes = [
    { at: '2026-12-21T18:00:00.000Z', date: '2026-12-21', type: 'rank_up', verified: true, previousLevel: 5, newLevel: 1, previousRank: 11, newRank: 10, previousAscensions: 0, newAscensions: 0 },
  ];
  const points = levelAcrossRanks({
    levelUps: [{ at: '2026-12-20T10:00:00.000Z', previousLevel: 4, newLevel: 5, status: 'completed' }],
    rankChanges: changes,
    currentRank: 10,
    currentLevel: 3,
  });
  assert.deepEqual(points.map((p) => [p.position, p.level, p.current]), [
    [1, 5, false],
    [2, 3, true],
  ]);
  const ladder = rankLadderView(10);
  assert.equal(ladder.length, 12);
  assert.equal(ladder[0].state, 'passed');
  assert.equal(ladder[1].state, 'current');
  assert.equal(ladder[2].state, 'future');
  assert.equal(ladder[11].state, 'future');
  assert.ok(rankLadderView(null).every((s) => s.state === 'future'));
});
