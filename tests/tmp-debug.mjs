import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFixtureJson, startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const choices = loadFixtureJson('level-up-priority-choices.json').choices;
const mock = await startMockSite({
  brutes: { alpha: { level: 3, xp: 30, fightsLeft: 0, levelUpPending: true, tournament: 'registered' } },
  levelUpChoices: choices,
  unlockFights: 0,
});
const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-dbg-'));
const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'index.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    BASE_URL: mock.url,
    USER_DATA_DIR: path.join(dir, 'profile'),
    STATE_FILE: path.join(dir, 'state.json'),
    LOCK_FILE: path.join(dir, 'bot.lock'),
    LOG_DIR: path.join(dir, 'logs'),
    HEADLESS: 'true',
    DRY_RUN: 'false',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    LEVEL_UP_STRATEGY: 'priority',
    WEBHOOK_URL: '',
    LOG_LEVEL: 'info',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', () => {});
child.stderr.on('data', () => {});
await new Promise((resolve) => child.on('exit', resolve));
console.log('child exited');
await mock.close();
console.log('mock closed');
setTimeout(() => {
  console.log('handles', process._getActiveHandles().map((h) => h.constructor?.name));
  console.log('requests', process._getActiveRequests().map((h) => h.constructor?.name));
  process.exit(0);
}, 2500).unref();
