// Torneos: parser del historial leído por DOM, puesto oficial y resumen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BACKFILL_MAX_ENTRIES,
  DAILY_TOURNAMENT_REWARD_GOLD,
  DAILY_TOURNAMENT_REWARD_XP,
  DAILY_TOURNAMENT_ROUNDS,
  computePlace,
  parseTournamentEntry,
  parseTournamentHistoryText,
  summarizeByBrute,
  tournamentSeries,
} from '../dist/tournaments.js';

test('constantes oficiales verificadas', () => {
  assert.equal(DAILY_TOURNAMENT_ROUNDS, 6);
  assert.equal(DAILY_TOURNAMENT_REWARD_GOLD, 100);
  assert.equal(DAILY_TOURNAMENT_REWARD_XP, 1);
});

test('puesto oficial = 2^(rondas - victorias)', () => {
  assert.equal(computePlace(6, 6), 1);
  assert.equal(computePlace(6, 5), 2);
  assert.equal(computePlace(6, 0), 64);
  assert.equal(computePlace(6, 7), null);
});

test('parsea una entrada diaria con victorias, derrotas y recompensa', () => {
  const rec = parseTournamentEntry('Brutus', '2026-12-22 daily — 6 wins, 0 losses, 100 gold, 1 XP — place #1');
  assert.ok(rec);
  assert.equal(rec.brute, 'Brutus');
  assert.equal(rec.date, '2026-12-22');
  assert.equal(rec.type, 'daily');
  assert.equal(rec.wins, 6);
  assert.equal(rec.losses, 0);
  assert.equal(rec.place, 1);
  assert.equal(rec.outcome, 'winner');
  assert.equal(rec.rewardGold, 100);
  assert.equal(rec.rewardXp, 1);
  assert.equal(rec.source, 'backfill');
  assert.equal(rec.verified, true);
});

test('una entrada sin ganador con 3 victorias implica puesto 8 (eliminado en ronda 4)', () => {
  const rec = parseTournamentEntry('Brutus', '2026-12-21 daily — round 4 — 3 wins');
  assert.ok(rec);
  assert.equal(rec.wins, 3);
  assert.equal(rec.roundReached, 4);
  assert.equal(rec.place, 8);
  assert.equal(rec.outcome, 'eliminated');
  assert.equal(rec.rewardGold, null);
});

test('reconoce torneos globales y aplica su recompensa de ganador', () => {
  const rec = parseTournamentEntry('Brutus', '2026-12-20 global — winner — 150 gold');
  assert.ok(rec);
  assert.equal(rec.type, 'global');
  assert.equal(rec.outcome, 'winner');
  assert.equal(rec.rewardGold, 150);
  assert.equal(rec.rewardXp, 1);
});

test('lo que no tiene fecha o datos verificables no se inventa', () => {
  assert.equal(parseTournamentEntry('Brutus', 'daily tournament results'), null);
  assert.equal(parseTournamentEntry('Brutus', '2026-12-22'), null);
  assert.equal(parseTournamentEntry('Brutus', ''), null);
});

test('el backfill se acota y deduplica por fecha y tipo', () => {
  const lines = ['texto sin datos'];
  for (let i = 1; i <= 30; i += 1) {
    const day = String(i).padStart(2, '0');
    lines.push(`2026-11-${day} daily — ${i % 6} wins — place #${computePlace(6, i % 6)}`);
    if (i === 3) lines.push(lines[1]);
  }
  // El límite de backfill corta antes de llegar a las líneas 12..30 y a la duplicada tardía.
  const parsed = parseTournamentHistoryText('Brutus', lines.join('\n'));
  assert.equal(parsed.entries.length, BACKFILL_MAX_ENTRIES);
  assert.ok(parsed.skipped >= 1);
  const dedup = parseTournamentHistoryText('Brutus', [`2026-11-01 daily — 6 wins — place #1`, `2026-11-01 daily — 6 wins — place #1`, `2026-11-02 daily — 1 win`].join('\n'));
  assert.equal(dedup.entries.length, 2);
  assert.equal(dedup.skipped, 1);
});

test('resumen por bruto: tasa de éxito = ganados / verificados y serie por fecha', () => {
  const records = [
    parseTournamentEntry('Brutus', '2026-12-20 daily — 6 wins — place #1'),
    parseTournamentEntry('Brutus', '2026-12-21 daily — 2 wins'),
    parseTournamentEntry('Brutus', '2026-12-22 daily — 6 wins — place #1'),
    parseTournamentEntry('Brutus', '2026-12-23 daily — 4 wins'),
    { brute: 'Brutus', date: '2026-12-24', type: 'daily', status: 'unknown', outcome: 'unknown', roundReached: null, wins: null, losses: null, place: null, rewardGold: null, rewardXp: null, rounds: 6, verified: false, source: 'dom', registeredAt: null, readAt: '' },
  ];
  const [stats] = summarizeByBrute(records);
  assert.equal(stats.brute, 'Brutus');
  assert.equal(stats.played, 4, 'la inscripción sin resultado no cuenta como jugada');
  assert.equal(stats.verified, 4);
  assert.equal(stats.tournamentsWon, 2);
  assert.equal(stats.successRate, 0.5);
  assert.equal(stats.bestPlace, 1);
  assert.equal(stats.totalRewardGold, 200);
  assert.equal(stats.latestDate, '2026-12-23');
  const series = tournamentSeries(records);
  assert.equal(series.length, 4);
  assert.equal(series[0].date, '2026-12-20');
  assert.equal(series[0].won, 1);
  assert.equal(series[1].rounds, 2);
});
