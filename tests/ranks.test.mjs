// Rangos oficiales: escalera, victorias necesarias y detección de ascenso/reinicio.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BASE_RANKING,
  RANK_COUNT,
  detectRankReset,
  parseRankText,
  rankLabel,
  rankLadder,
  rankProgress,
  winsNeededToRankUp,
} from '../dist/ranks.js';

test('escalera: 12 rangos oficiales de 11 (inicial) a 0 (máximo)', () => {
  const ladder = rankLadder();
  assert.equal(RANK_COUNT, 12);
  assert.equal(BASE_RANKING, 11);
  assert.equal(ladder.length, 12);
  assert.equal(ladder[0].ranking, 11);
  assert.equal(ladder[0].position, 1);
  assert.equal(ladder[0].winsNeeded, 1);
  assert.equal(ladder[11].ranking, 0);
  assert.equal(ladder[11].position, 12);
  assert.equal(ladder[11].isMax, true);
  assert.equal(rankLabel(11), 'Rango 1');
  assert.equal(rankLabel(0), 'Rango 12');
  assert.equal(rankLabel(99), 'Rango desconocido');
});

test('victorias necesarias: 12 - ranking; en rango 0 se suma 1 por ascensión', () => {
  assert.equal(winsNeededToRankUp(11), 1);
  assert.equal(winsNeededToRankUp(10), 2);
  assert.equal(winsNeededToRankUp(1), 11);
  assert.equal(winsNeededToRankUp(0), 12);
  assert.equal(winsNeededToRankUp(0, 3), 15);
  assert.equal(winsNeededToRankUp(-1), 0);
});

test('progreso: siguiente rango y desconocido si no hay victorias verificadas', () => {
  const p = rankProgress(5, 2, null);
  assert.equal(p.nextRanking, 4);
  assert.equal(p.nextLabel, 'Rango 8');
  assert.equal(p.winsNeeded, 7);
  assert.equal(p.tournamentWins, null);
  assert.equal(p.remaining, null);
  const q = rankProgress(0, 1, 13);
  assert.equal(q.nextStep, 'ascend');
  assert.equal(q.winsNeeded, 13);
  assert.equal(q.remaining, 0);
});

test('parseRankText lee el rango explícito del DOM y devuelve null si no está', () => {
  assert.equal(parseRankText('Level 7\nRank 10\nYou have 3 fights left today.'), 10);
  assert.equal(parseRankText('Rango: 0'), 0);
  assert.equal(parseRankText('Level 5 sin rango visible'), null);
  assert.equal(parseRankText('Rank 99'), null);
});

test('detecta subida de rango con reinicio a nivel 1 y lo marca verificado', () => {
  const change = detectRankReset({
    previousLevel: 15,
    nextLevel: 1,
    previousRank: 11,
    nextRank: 10,
    previousAscensions: 0,
    nextAscensions: 0,
  });
  assert.ok(change);
  assert.equal(change.type, 'rank_up');
  assert.equal(change.verified, true);
  assert.equal(change.nextRank, 10);
  assert.equal(change.nextLevel, 1);
});

test('detecta ascensión en el rango máximo cuando suben las ascensiones', () => {
  const change = detectRankReset({
    previousLevel: 40,
    nextLevel: 1,
    previousRank: 0,
    nextRank: 0,
    previousAscensions: 1,
    nextAscensions: 2,
  });
  assert.ok(change);
  assert.equal(change.type, 'ascend');
  assert.equal(change.verified, true);
});

test('reinicio de nivel sin rango verificado queda como unknown, no como error', () => {
  const change = detectRankReset({
    previousLevel: 9,
    nextLevel: 1,
    previousRank: null,
    nextRank: null,
    previousAscensions: null,
    nextAscensions: null,
  });
  assert.ok(change);
  assert.equal(change.type, 'level_reset_unknown');
  assert.equal(change.verified, false);
  assert.equal(change.reason, 'rank_unknown');
});

test('no hay cambio si el nivel no baja a 1 o si antes ya era 1', () => {
  assert.equal(detectRankReset({ previousLevel: 7, nextLevel: 8, previousRank: 11, nextRank: 11, previousAscensions: 0, nextAscensions: 0 }), null);
  assert.equal(detectRankReset({ previousLevel: 1, nextLevel: 1, previousRank: 10, nextRank: 10, previousAscensions: 0, nextAscensions: 0 }), null);
  assert.equal(detectRankReset({ previousLevel: null, nextLevel: 1, previousRank: null, nextRank: 10, previousAscensions: null, nextAscensions: 0 }), null);
});
