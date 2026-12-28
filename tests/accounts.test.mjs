// Tests de cuentas del juego, preferencias por cuenta/bruto y sincronización.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  AccountsError,
  applyBrutePolicy,
  applySyncResult,
  createAccount,
  effectiveBruteSettings,
  effectiveLevelUpStrategy,
  ensureDefaultAccount,
  freshAccounts,
  loadAccounts,
  loginCommandFor,
  readAccounts,
  removeAccount,
  resolveProfileDir,
  setAccountStrategy,
  setBruteSettings,
  updateAccountSession,
  writeAccounts,
} from '../dist/accounts.js';

function tempAccountsFile() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-accounts-'));
  return { dir, file: path.join(dir, 'accounts.json'), ctx: { cwd: dir, defaultProfileDir: path.join(dir, 'profile') } };
}

test('loadAccounts garantiza la cuenta principal con el perfil actual del bot', () => {
  const { file, ctx } = tempAccountsFile();
  const data = loadAccounts(file, ctx);
  const accounts = Object.values(data.accounts);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].id, 'default');
  assert.equal(accounts[0].isDefault, true);
  assert.equal(accounts[0].label, 'Cuenta principal');
  assert.equal(resolveProfileDir(accounts[0].profileDir, ctx.cwd), ctx.defaultProfileDir);
  assert.equal(accounts[0].session.state, 'unknown');
  assert.equal(accounts[0].levelUpStrategy, 'inherit');
  assert.equal(existsSync(file), false, 'leer no debe escribir el archivo');
});

test('createAccount valida etiqueta/ID y crea un perfil aislado sin credenciales', () => {
  const { dir, ctx } = tempAccountsFile();
  const data = freshAccounts();
  const account = createAccount(data, { label: 'Cuenta de Ana', id: 'cuenta-ana' }, ctx);
  assert.equal(account.id, 'cuenta-ana');
  assert.equal(account.profileDir, './data/profiles/cuenta-ana');
  assert.notEqual(resolveProfileDir(account.profileDir, dir), ctx.defaultProfileDir);
  assert.equal(account.session.state, 'pending_login');
  assert.equal(account.lastSyncAt, null);
  assert.equal(loginCommandFor(account), 'cd ~/mybrute-bot && USER_DATA_DIR=./data/profiles/cuenta-ana npm run login');
  assert.deepEqual(Object.keys(account).sort(), [
    'createTargetBrutes',
    'createdAt',
    'creation',
    'excluded',
    'id',
    'isDefault',
    'label',
    'lastSyncAt',
    'levelUpStrategy',
    'limits',
    'profileDir',
    'schedule',
    'session',
    'slotPurchase',
    'slotSpendConfirmedAt',
    'tournamentJitterMaxSeconds',
    'tournamentPreferredTime',
    'username',
  ]);
  assert.throws(
    () => createAccount(data, { label: 'x' }, ctx),
    (err) => err instanceof AccountsError && err.code === 'invalid_label',
  );
  assert.throws(
    () => createAccount(data, { label: 'Casa\nExecStartPre=/bin/true' }, ctx),
    (err) => err instanceof AccountsError && err.code === 'invalid_label',
  );
  assert.throws(
    () => createAccount(data, { label: 'Casa\tTab' }, ctx),
    (err) => err instanceof AccountsError && err.code === 'invalid_label',
  );
  assert.throws(
    () => createAccount(data, { label: 'Otra', id: 'cuenta-ana' }, ctx),
    (err) => err instanceof AccountsError && err.code === 'duplicate_id',
  );
  assert.throws(
    () => createAccount(data, { label: 'Otra', id: 'ID MAL' }, ctx),
    (err) => err instanceof AccountsError && err.code === 'invalid_id',
  );
  // Sin ID: se genera un slug único.
  const second = createAccount(data, { label: 'Cuenta de Ana' }, ctx);
  assert.equal(second.id, 'cuenta-de-ana');
  const third = createAccount(data, { label: 'Cuenta de Ana' }, ctx);
  assert.equal(third.id, 'cuenta-de-ana-2');
  assert.equal(new Set(Object.keys(data.accounts)).size, 4);
});

test('writeAccounts/loadAccounts: round-trip JSON con permisos 0600 y tolerancia a archivos corruptos', () => {
  const { file, ctx } = tempAccountsFile();
  const data = loadAccounts(file, ctx);
  createAccount(data, { label: 'Secundaria' }, ctx);
  setAccountStrategy(data, 'secundaria', 'first');
  writeAccounts(file, data);
  const loaded = readAccounts(file, ctx);
  assert.equal(Object.keys(loaded.accounts).length, 2);
  assert.equal(loaded.accounts.secundaria.label, 'Secundaria');
  assert.equal(loaded.accounts.secundaria.levelUpStrategy, 'first');
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
  }
  // Archivo corrupto → estructura nueva, sin lanzar.
  const corruptDir = mkdtempSync(path.join(os.tmpdir(), 'mb-accounts-bad-'));
  const corruptFile = path.join(corruptDir, 'accounts.json');
  writeFileSync(corruptFile, '{no es json');
  const fresh = loadAccounts(corruptFile, ctx);
  assert.equal(Object.keys(fresh.accounts).length, 1);
  assert.equal(fresh.accounts.default.isDefault, true);
});

test('precedencia de estrategia LEVEL_UP: bruto > cuenta > global', () => {
  const { ctx } = tempAccountsFile();
  const data = freshAccounts();
  ensureDefaultAccount(data, ctx);
  createAccount(data, { label: 'Secundaria', id: 'secundaria' }, ctx);
  assert.equal(effectiveLevelUpStrategy(data, 'alpha', 'manual'), 'manual');
  assert.equal(effectiveLevelUpStrategy(null, 'alpha', 'heuristic'), 'heuristic');

  setAccountStrategy(data, 'secundaria', 'cheapest');
  setBruteSettings(data, 'alpha', { accountId: 'secundaria' });
  assert.equal(effectiveLevelUpStrategy(data, 'alpha', 'manual'), 'cheapest');
  setBruteSettings(data, 'alpha', { levelUpStrategy: 'first' });
  assert.equal(effectiveLevelUpStrategy(data, 'alpha', 'manual'), 'first');
  setBruteSettings(data, 'alpha', { levelUpStrategy: 'inherit' });
  assert.equal(effectiveLevelUpStrategy(data, 'alpha', 'manual'), 'cheapest');
  setAccountStrategy(data, 'secundaria', 'inherit');
  assert.equal(effectiveLevelUpStrategy(data, 'alpha', 'manual'), 'manual');
  // La cuenta principal fija su estrategia para sus brutos; alpha sigue en la secundaria.
  setAccountStrategy(data, 'default', 'webhook');
  assert.equal(effectiveLevelUpStrategy(data, 'beta', 'manual'), 'webhook');
  assert.equal(effectiveLevelUpStrategy(data, 'alpha', 'manual'), 'manual');
  const eff = effectiveBruteSettings(data, 'alpha', 'manual');
  assert.equal(eff.accountId, 'secundaria');
  assert.equal(eff.effectiveStrategy, 'manual');
});

test('preferencias por bruto: principal único, excluido y validaciones', () => {
  const { ctx } = tempAccountsFile();
  const data = freshAccounts();
  ensureDefaultAccount(data, ctx);
  createAccount(data, { label: 'Secundaria', id: 'secundaria' }, ctx);

  setBruteSettings(data, 'alpha', { primary: true });
  setBruteSettings(data, 'beta', { primary: true });
  assert.equal(data.brutes.alpha.primary, false);
  assert.equal(data.brutes.beta.primary, true);
  assert.equal(data.brutes.alpha.excluded, false);

  setBruteSettings(data, 'alpha', { primary: true });
  setBruteSettings(data, 'beta', { excluded: true, accountId: 'secundaria' });
  assert.equal(data.brutes.alpha.primary, true);
  assert.equal(data.brutes.beta.primary, false);
  const eff = effectiveBruteSettings(data, 'beta', 'manual');
  assert.equal(eff.excluded, true);
  assert.equal(eff.accountId, 'secundaria');
  const policy = applyBrutePolicy(['gamma', 'alpha', 'beta', 'delta'], data);
  assert.deepEqual(policy.excluded, ['beta']);
  assert.deepEqual(policy.targets, ['alpha', 'gamma', 'delta'], 'alpha es principal y va primero aunque se descubra después');

  assert.throws(
    () => setBruteSettings(data, 'alpha', { levelUpStrategy: 'nope' }),
    (err) => err instanceof AccountsError && err.code === 'invalid_strategy',
  );
  assert.throws(
    () => setBruteSettings(data, 'alpha', { accountId: 'fantasma' }),
    (err) => err instanceof AccountsError && err.code === 'invalid_account_ref',
  );
  assert.throws(
    () => setBruteSettings(data, '../mal', { primary: true }),
    (err) => err instanceof AccountsError && err.code === 'invalid_brute',
  );
  assert.throws(
    () => setAccountStrategy(data, 'default', 'nope'),
    (err) => err instanceof AccountsError && err.code === 'invalid_strategy',
  );
  assert.throws(
    () => setAccountStrategy(data, 'fantasma', 'first'),
    (err) => err instanceof AccountsError && err.code === 'unknown_account',
  );
});

test('applySyncResult vincula brutos a la cuenta, actualiza sesión y fecha de sync', () => {
  const { ctx } = tempAccountsFile();
  const data = freshAccounts();
  ensureDefaultAccount(data, ctx);
  createAccount(data, { label: 'Secundaria', id: 'secundaria' }, ctx);
  setBruteSettings(data, 'alpha', { primary: true, excluded: true });

  const now = new Date('2026-12-20T10:00:00.000Z');
  applySyncResult(
    data,
    'secundaria',
    [
      { name: 'alpha', level: 4, fightsLeft: 2, levelUpPending: false, tournament: 'registered', resting: false },
      { name: 'beta', level: 1, fightsLeft: 0, levelUpPending: true, tournament: 'can_register', resting: true },
    ],
    now,
  );
  assert.equal(data.accounts.secundaria.session.state, 'active');
  assert.equal(data.accounts.secundaria.lastSyncAt, now.toISOString());
  assert.equal(data.brutes.alpha.accountId, 'secundaria');
  assert.equal(data.brutes.alpha.primary, true, 'conserva las preferencias existentes');
  assert.equal(data.brutes.alpha.excluded, true);
  assert.equal(data.brutes.beta.accountId, 'secundaria');
  assert.equal(data.brutes.beta.levelUpStrategy, 'inherit');
  assert.throws(
    () => applySyncResult(data, 'fantasma', []),
    (err) => err instanceof AccountsError && err.code === 'unknown_account',
  );

  updateAccountSession(data, 'secundaria', 'expired', 'La sesión no está activa.', now);
  assert.equal(data.accounts.secundaria.session.state, 'expired');
  assert.equal(data.accounts.secundaria.session.message, 'La sesión no está activa.');
});

test('removeAccount protege la cuenta principal y desvincula brutos de la eliminada', () => {
  const { ctx } = tempAccountsFile();
  const data = freshAccounts();
  ensureDefaultAccount(data, ctx);
  createAccount(data, { label: 'Secundaria', id: 'secundaria' }, ctx);
  createAccount(data, { label: 'Tercera', id: 'tercera' }, ctx);
  setBruteSettings(data, 'alpha', { accountId: 'secundaria', primary: true });

  assert.throws(
    () => removeAccount(data, 'default'),
    (err) => err instanceof AccountsError && err.code === 'protected_account',
  );
  removeAccount(data, 'secundaria');
  assert.equal(data.accounts.secundaria, undefined);
  assert.equal(data.brutes.alpha.accountId, null);
  assert.equal(data.brutes.alpha.primary, true);
  assert.throws(
    () => removeAccount(data, 'secundaria'),
    (err) => err instanceof AccountsError && err.code === 'unknown_account',
  );
});

test('el archivo de cuentas no contiene campos de contraseña, cookies ni tokens', () => {
  const { file, ctx } = tempAccountsFile();
  const data = loadAccounts(file, ctx);
  createAccount(data, { label: 'Secundaria' }, ctx);
  applySyncResult(data, 'secundaria', [
    { name: 'alpha', level: 2, fightsLeft: 1, levelUpPending: false, tournament: 'unavailable', resting: false },
  ]);
  writeAccounts(file, data);
  const raw = readFileSync(file, 'utf8');
  assert.doesNotMatch(raw, /password|passwd|cookie|token|secret|authorization/i);
  assert.match(raw, /"accountId": "secundaria"/);
});
