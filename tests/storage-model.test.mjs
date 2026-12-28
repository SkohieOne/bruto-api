// Modelo de datos: state.json con torneos[], rango, build y retrato.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { StateStore } from '../dist/storage.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

function tempFile() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'labruta-model-'));
  return { dir, file: path.join(dir, 'state.json') };
}

test('estado antiguo sin campos nuevos carga con valores por defecto', () => {
  const { dir, file } = tempFile();
  try {
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        brutes: {
          Brutus: {
            id: 'Brutus',
            name: 'Brutus',
            firstSeenAt: '2026-12-01T00:00:00.000Z',
            lastSeenAt: '2026-12-01T00:00:00.000Z',
            lastKnown: { level: 7, xp: null, fightsLeft: 2, wins: null, losses: null, updatedAt: '2026-12-01T00:00:00.000Z' },
            days: {},
            totals: { fightsCompleted: 0, wins: 0, losses: 0, tournamentRegistrations: 0, levelUpsCompleted: 0 },
            levelUps: [],
            fights: [],
          },
        },
        runs: [],
      }),
    );
    const store = new StateStore(file, logger, false);
    store.load();
    assert.equal(store.current.brutes.Brutus.rank, null);
    assert.equal(store.current.brutes.Brutus.ascensions, null);
    assert.deepEqual(store.current.brutes.Brutus.rankHistory, []);
    assert.equal(store.current.brutes.Brutus.build, null);
    assert.equal(store.current.brutes.Brutus.portrait, null);
    assert.deepEqual(store.current.tournaments, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('upsert de torneo es idempotente y un resultado verificado no se degrada', () => {
  const { dir, file } = tempFile();
  try {
    const store = new StateStore(file, logger, false);
    store.load();
    const base = {
      brute: 'Brutus',
      date: '2026-12-22',
      type: 'daily',
      status: 'registered',
      outcome: 'unknown',
      roundReached: null,
      wins: null,
      losses: null,
      place: null,
      rewardGold: null,
      rewardXp: null,
      rounds: 6,
      verified: true,
      source: 'state',
      registeredAt: '2026-12-21T10:00:00.000Z',
      readAt: '2026-12-21T10:00:00.000Z',
    };
    store.upsertTournament(base);
    store.upsertTournament({ ...base, registeredAt: '2026-12-21T10:05:00.000Z' });
    assert.equal(store.current.tournaments.length, 1);
    store.upsertTournament({ ...base, source: 'dom', status: 'completed', outcome: 'winner', wins: 6, place: 1, rewardGold: 100, rewardXp: 1, readAt: '2026-12-22T00:10:00.000Z' });
    assert.equal(store.current.tournaments.length, 1);
    assert.equal(store.current.tournaments[0].outcome, 'winner');
    assert.equal(store.current.tournaments[0].registeredAt, '2026-12-21T10:00:00.000Z', 'conserva la inscripción');
    // Un registro unknown posterior no pisa el verificado.
    store.upsertTournament({ ...base, verified: false, source: 'dom', status: 'unknown', outcome: 'unknown', wins: null, place: null });
    assert.equal(store.current.tournaments[0].outcome, 'winner');
    assert.equal(store.current.tournaments[0].wins, 6);
    store.save();
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.tournaments.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('registra build, rango, cambio de rango y retrato', () => {
  const { dir, file } = tempFile();
  try {
    const store = new StateStore(file, logger, false);
    store.load();
    const now = new Date('2026-12-22T10:00:00.000Z');
    store.updateBruteBuild('Brutus', { level: 7, hp: 80, strength: 3, agility: 4, speed: 2, weapons: ['sai'], skills: ['treat'], pets: ['dog'] }, 'cell_dom', now);
    store.setBruteRank('Brutus', 11, 0, now);
    store.recordRankChange(
      'Brutus',
      { date: '2026-12-22', type: 'rank_up', verified: true, previousLevel: 7, newLevel: 1, previousRank: 11, newRank: 10, previousAscensions: 0, newAscensions: 0, reason: 'rank_increased_and_level_reset' },
      now,
    );
    store.setBrutePortrait('Brutus', { ok: false, file: null, capturedAt: null, width: null, height: null, reason: 'element_not_found' }, now);
    store.save();
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    const brute = saved.brutes.Brutus;
    assert.equal(brute.build.source, 'cell_dom');
    assert.deepEqual(brute.build.pets, ['dog']);
    assert.equal(brute.rank, 10);
    assert.equal(brute.rankHistory.length, 1);
    assert.equal(brute.rankHistory[0].type, 'rank_up');
    assert.equal(brute.portrait.ok, false);
    assert.equal(brute.portrait.reason, 'element_not_found');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('registra choiceCategory en el historial de subidas de nivel', () => {
  const { dir, file } = tempFile();
  try {
    const store = new StateStore(file, logger, false);
    store.load();
    store.recordLevelUp('Brutus', {
      date: '2026-12-22',
      strategy: 'priority',
      source: 'bot',
      confirmedBy: 'ui',
      choiceId: 'c1',
      choiceLabel: 'New pet : Bear',
      choiceType: 'pet',
      choiceCategory: 'pet',
      previousLevel: 4,
      newLevel: 5,
      unlockedFights: 3,
      engineVersion: 'priority-1.0.0',
      reason: 'priority:pet;tiebreak=screen_order',
    });
    const rec = store.current.brutes.Brutus.levelUps[0];
    assert.equal(rec.choiceCategory, 'pet');
    assert.equal(rec.engineVersion, 'priority-1.0.0');
    assert.equal(rec.reason, 'priority:pet;tiebreak=screen_order');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
