// Tests unitarios (cifrado AES-256-GCM, redacción, estados de sesión, límite de
// intentos, keepalive) e integración del worker de login contra el sitio simulado
// con Chromium headless: login correcto, credenciales erróneas, captcha, 2FA,
// cuenta bloqueada, renovación sin credenciales, renovación con credenciales
// guardadas (descifradas en memoria) y keepalive. Verifica que la contraseña no
// aparece en stdout/stderr, logs ni accounts.json.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAccount, loadAccounts, writeAccounts } from '../dist/accounts.js';
import {
  CredentialStore,
  CredentialsError,
  decryptSecret,
  encryptSecret,
  loadMasterKey,
  parseMasterKey,
  redactSecretText,
  redactSecretsDeep,
} from '../dist/credentials.js';
import { classifyLoginText, deriveSessionState, LoginAttemptLimiter, planNextKeepalive } from '../dist/login-detect.js';
import { startMockSite } from './helpers/mock-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = path.join(ROOT, 'dist', 'web', 'account-login-worker.js');
const SECRET = 'S3cr3t-Passw0rd-UNICO-987654';

function runLoginWorker(mockUrl, env, mode, accountId, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, mode, accountId], {
      cwd: ROOT,
      env: {
        ...process.env,
        BASE_URL: mockUrl,
        USER_DATA_DIR: path.join(env.dir, 'profile'),
        STATE_FILE: path.join(env.dir, 'state.json'),
        ACCOUNTS_FILE: env.accountsFile,
        LOCK_FILE: path.join(env.dir, 'bot.lock'),
        LOG_DIR: path.join(env.dir, 'logs'),
        HEADLESS: 'true',
        DRY_RUN: 'false',
        MIN_DELAY_MS: '0',
        MAX_DELAY_MS: '0',
        NAV_TIMEOUT_MS: '15000',
        ACTION_TIMEOUT_MS: '4000',
        CONTENT_TIMEOUT_MS: '4000',
        AUTH_TIMEOUT_MS: '4000',
        LOGIN_TIMEOUT_MS: '8000',
        RETRY_BASE_DELAY_MS: '50',
        RETRY_MAX_DELAY_MS: '150',
        WEBHOOK_URL: '',
        TELEGRAM_BOT_TOKEN: '',
        TELEGRAM_CHAT_ID: '',
        LEVEL_UP_STRATEGY: 'manual',
        LEVEL_UP_WEBHOOK_URL: '',
        LEVEL_UP_WEBHOOK_TOKEN: '',
        LOG_LEVEL: 'info',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timeout del worker. stdout=${stdout.slice(-800)} stderr=${stderr.slice(-800)}`));
    }, 90_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      const lines = stdout
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      let result;
      try {
        result = JSON.parse(lines.at(-1) ?? 'null');
      } catch {
        result = null;
      }
      resolve({ code, stdout, stderr, result, lines });
    });
    child.stdin.end(JSON.stringify(payload ?? {}));
  });
}

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-login-'));
  const file = path.join(dir, 'accounts.json');
  const ctx = { cwd: dir, defaultProfileDir: path.join(dir, 'profile') };
  const data = loadAccounts(file, ctx);
  createAccount(data, { label: 'Sonda', id: 'sonda', username: 'sonda-user' }, ctx);
  data.accounts.sonda.profileDir = path.resolve(dir, 'profiles', 'sonda');
  writeAccounts(file, data);
  return { dir, accountsFile: file, ctx };
}

function assertNoSecret(env, res, extra = []) {
  for (const text of [res.stdout, res.stderr, readFileSync(env.accountsFile, 'utf8'), ...extra]) {
    assert.ok(!String(text).includes(SECRET), 'la contraseña no debe aparecer en stdout/stderr/accounts/estado');
  }
  const logsDir = path.join(env.dir, 'logs');
  if (existsSync(logsDir)) {
    for (const name of readdirSync(logsDir)) {
      const content = readFileSync(path.join(logsDir, name), 'utf8');
      assert.ok(!content.includes(SECRET), `la contraseña no debe aparecer en logs/${name}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Unitarios
// ---------------------------------------------------------------------------

test('cifrado AES-256-GCM: ida y vuelta, clave incorrecta y manipulación fallan', () => {
  const key = randomBytes(32);
  const enc = encryptSecret(SECRET, key);
  assert.notEqual(enc.data, SECRET);
  assert.ok(!Buffer.from(enc.data, 'base64').toString('utf8').includes(SECRET));
  assert.equal(decryptSecret(enc, key), SECRET);
  assert.throws(() => decryptSecret(enc, randomBytes(32)), CredentialsError);
  const tampered = { ...enc, data: Buffer.from('x' + Buffer.from(enc.data, 'base64').toString('binary'), 'binary').toString('base64') };
  assert.throws(() => decryptSecret(tampered, key), CredentialsError);
  // IV distinto en cada cifrado.
  assert.notEqual(encryptSecret(SECRET, key).iv, enc.iv);
});

test('clave maestra: hex/base64 válidos, inválidos y archivo con permisos 0600', () => {
  const key = randomBytes(32);
  assert.equal(parseMasterKey(key.toString('hex')).length, 32);
  assert.equal(parseMasterKey(key.toString('base64')).length, 32);
  assert.throws(() => parseMasterKey('corta'), CredentialsError);
  assert.throws(() => parseMasterKey(''), CredentialsError);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-key-'));
  const keyFile = path.join(dir, 'master.key');
  writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 });
  chmodSync(keyFile, 0o600);
  assert.deepEqual(loadMasterKey({ keyFile }), key);
  chmodSync(keyFile, 0o644);
  assert.throws(() => loadMasterKey({ keyFile }), CredentialsError);
  assert.throws(() => loadMasterKey({ keyFile: path.join(dir, 'no-existe') }), CredentialsError);
});

test('almacén de credenciales: guarda cifrado, carga, borra y permisos 0600', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-store-'));
  const file = path.join(dir, 'credentials.json');
  const store = new CredentialStore(file);
  const key = randomBytes(32);
  assert.equal(store.has('sonda'), false);
  store.save('sonda', SECRET, key);
  assert.equal(store.has('sonda'), true);
  const raw = readFileSync(file, 'utf8');
  assert.ok(!raw.includes(SECRET), 'el archivo no contiene la contraseña en claro');
  assert.ok(raw.includes('"iv"') && raw.includes('"tag"') && raw.includes('"data"'));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(store.load('sonda', key), SECRET);
  assert.throws(() => store.load('sonda', randomBytes(32)), CredentialsError);
  assert.throws(() => store.load('sonda', null), CredentialsError);
  assert.equal(store.remove('sonda'), true);
  assert.equal(store.has('sonda'), false);
  assert.throws(() => store.load('sonda', key), CredentialsError);
});

test('redacción de secretos en texto y objetos anidados', () => {
  assert.equal(redactSecretText(`error con ${SECRET} dentro`, [SECRET]), 'error con [redactado] dentro');
  const out = redactSecretsDeep({ password: SECRET, nested: { msg: `fallo ${SECRET}`, token: 'abc', ok: true } }, [SECRET]);
  assert.equal(out.password, '[redactado]');
  assert.equal(out.nested.msg, 'fallo [redactado]');
  assert.equal(out.nested.token, '[redactado]');
  assert.equal(out.nested.ok, true);
  assert.ok(!JSON.stringify(out).includes(SECRET));
});

test('estados de sesión derivados, clasificación de textos, límite de intentos y keepalive', () => {
  const now = new Date('2026-12-22T12:00:00Z');
  assert.equal(
    deriveSessionState({ state: 'active', checkedAt: now.toISOString(), expiresAt: '2026-12-23T00:00:00Z', now }),
    'expiring_soon',
  );
  assert.equal(deriveSessionState({ state: 'active', checkedAt: now.toISOString(), expiresAt: '2027-01-20T00:00:00Z', now }), 'active');
  assert.equal(deriveSessionState({ state: 'active', checkedAt: now.toISOString(), expiresAt: '2026-12-21T00:00:00Z', now }), 'expired');
  assert.equal(deriveSessionState({ state: 'active', checkedAt: '2026-11-01T00:00:00Z', expiresAt: null, now }), 'expired');
  assert.equal(deriveSessionState({ state: 'challenge', checkedAt: now.toISOString(), expiresAt: null, now }), 'challenge');
  assert.equal(classifyLoginText('Invalid credentials'), 'invalid_credentials');
  assert.equal(classifyLoginText('Account blocked'), 'blocked');
  assert.equal(classifyLoginText('Captcha verification required'), 'challenge');
  assert.equal(classifyLoginText('Enter the verification code from your authenticator app'), 'challenge');
  assert.equal(classifyLoginText('Todo correcto'), null);
  const limiter = new LoginAttemptLimiter(1000, 2);
  assert.equal(limiter.check('u').allowed, true);
  limiter.fail('u');
  limiter.fail('u');
  assert.equal(limiter.check('u').allowed, false);
  assert.equal(limiter.check('u', Date.now() + 5000).allowed, true);
  const a = planNextKeepalive(now, () => 0.5);
  assert.equal(a, new Date(now.getTime() + 12 * 3600_000).toISOString());
  const b = planNextKeepalive(now, () => 0.25);
  assert.ok(Date.parse(b) >= now.getTime() + 11 * 3600_000 && Date.parse(b) <= now.getTime() + 13 * 3600_000);
});

// ---------------------------------------------------------------------------
// Integración con sitio simulado + Playwright
// ---------------------------------------------------------------------------

for (const scenario of [
  { name: 'login correcto', loginBehavior: 'ok', expectOk: true, outcome: 'authenticated', state: 'active' },
  { name: 'credenciales incorrectas', loginBehavior: 'invalid', expectOk: false, outcome: 'invalid_credentials', state: 'expired' },
  { name: 'captcha', loginBehavior: 'challenge', expectOk: false, outcome: 'challenge', state: 'challenge' },
  { name: '2FA', loginBehavior: '2fa', expectOk: false, outcome: 'challenge', state: 'challenge' },
  { name: 'cuenta bloqueada', loginBehavior: 'blocked', expectOk: false, outcome: 'blocked', state: 'expired' },
]) {
  test(`worker de login: ${scenario.name}`, async () => {
    const env = setup();
    const mock = await startMockSite({
      auth: 'login',
      loginBehavior: scenario.loginBehavior,
      loginUser: 'sonda-user',
      loginPass: SECRET,
      brutes: { alpha: { level: 2, xp: 4, fightsLeft: 3 } },
    });
    try {
      const res = await runLoginWorker(mock.url, env, 'login', 'sonda', { username: 'sonda-user', password: SECRET });
      assert.ok(res.result, `sin JSON de salida: ${res.stdout} ${res.stderr}`);
      assert.equal(res.result.outcome, scenario.outcome, `stdout=${res.stdout} stderr=${res.stderr}`);
      assert.equal(res.result.ok, scenario.expectOk);
      assert.equal(res.result.state, scenario.state);
      assert.equal(res.lines.length, 1, 'el worker imprime una sola línea JSON');
      assertNoSecret(env, res);
      const accounts = JSON.parse(readFileSync(env.accountsFile, 'utf8'));
      const session = accounts.accounts.sonda.session;
      if (scenario.expectOk) {
        assert.equal(session.state, 'active');
        assert.ok(session.lastLoginAt);
        assert.ok(session.nextKeepaliveAt);
        assert.ok(Math.abs(Date.parse(session.nextKeepaliveAt) - Date.now() - 12 * 3600_000) <= 3600_000);
      } else if (scenario.outcome === 'challenge') {
        assert.equal(session.state, 'challenge');
      }
      assert.ok(!JSON.stringify(accounts).includes(SECRET));
    } finally {
      await mock.close();
    }
  });
}

test('renovar sin credenciales con sesión caducada no inventa sesión; keepalive la conserva y el login con credenciales la recupera', async () => {
  const env = setup();
  const mock = await startMockSite({
    auth: 'login',
    loginBehavior: 'ok',
    loginUser: 'sonda-user',
    loginPass: SECRET,
    brutes: { alpha: { level: 2, xp: 4, fightsLeft: 3 } },
  });
  try {
    // 1) Login inicial con credenciales.
    const first = await runLoginWorker(mock.url, env, 'login', 'sonda', { username: 'sonda-user', password: SECRET });
    assert.equal(first.result.outcome, 'authenticated', `stdout=${first.stdout} stderr=${first.stderr}`);
    // 2) Keepalive con la sesión activa: sigue autenticado.
    const keep = await runLoginWorker(mock.url, env, 'keepalive', 'sonda', {});
    assert.equal(keep.result.outcome, 'authenticated');
    assert.equal(keep.code, 0);
    assertNoSecret(env, keep);
    // 3) El sitio invalida la sesión (caducidad forzada).
    mock.state.auth = 'expired';
    // 4) Renovar sin credenciales: no hay sesión recuperable.
    const renewNoCreds = await runLoginWorker(mock.url, env, 'renew', 'sonda', {});
    assert.equal(renewNoCreds.result.ok, false);
    assert.equal(renewNoCreds.result.outcome, 'unknown');
    // 5) Renovar con credenciales descifradas en memoria (simula el almacén cifrado): recupera.
    const key = randomBytes(32);
    const enc = encryptSecret(SECRET, key);
    assert.equal(decryptSecret(enc, key), SECRET);
    const renewCreds = await runLoginWorker(mock.url, env, 'renew', 'sonda', { username: 'sonda-user', password: decryptSecret(enc, key) });
    assert.equal(renewCreds.result.outcome, 'authenticated', `stdout=${renewCreds.stdout} stderr=${renewCreds.stderr}`);
    assertNoSecret(env, renewCreds);
    const accounts = JSON.parse(readFileSync(env.accountsFile, 'utf8'));
    assert.equal(accounts.accounts.sonda.session.state, 'active');
    assert.ok(!JSON.stringify(accounts).includes(SECRET));
  } finally {
    await mock.close();
  }
});
