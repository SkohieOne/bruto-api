// Tests unitarios de seguridad del panel: sesiones, throttle, CSRF, cookies y rotación.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthManager, LoginThrottle, SESSION_COOKIE } from '../dist/web/auth.js';
import { FixedWindowLimiter, parseCookies, redactSecrets, safeEqualText, sameOriginRequest } from '../dist/web/security.js';

const TOKEN = 'token-admin-de-prueba-0123456789';

function makeAuth(overrides = {}) {
  let clock = 1_700_000_000_000;
  let counter = 0;
  const auth = new AuthManager({
    token: TOKEN,
    cookieSecure: false,
    now: () => clock,
    random: (bytes) => `${'r'.repeat(Math.max(1, bytes - 4))}${String((counter += 1)).padStart(4, '0')}`,
    ...overrides,
  });
  return {
    auth,
    advance(ms) {
      clock += ms;
    },
    now: () => clock,
  };
}

test('login correcto crea sesión y cookie HttpOnly + SameSite=Strict sin Max-Age por defecto', () => {
  const { auth } = makeAuth();
  const result = auth.login(TOKEN, false, '127.0.0.1');
  assert.equal(result.ok, true);
  const session = result.session;
  assert.equal(auth.expiresInSeconds(session), 12 * 60 * 60);
  const cookie = auth.sessionCookie(session, false);
  assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\//);
  assert.equal(cookie.includes('Max-Age'), false, 'sin Recordarme la cookie es de sesión de navegador');
  assert.equal(cookie.includes('Secure'), false);
  const secureCookie = auth.sessionCookie(session, true);
  assert.match(secureCookie, /Secure/);
  assert.equal(auth.hasSession(session.id), true);
  assert.equal(auth.authenticate(`${SESSION_COOKIE}=${session.id}`)?.id, session.id);
});

test('con Recordarme la cookie dura 30 días (Max-Age)', () => {
  const { auth } = makeAuth();
  const result = auth.login(TOKEN, true, '127.0.0.1');
  assert.equal(result.ok, true);
  assert.equal(auth.expiresInSeconds(result.session), 30 * 24 * 60 * 60);
  const cookie = auth.sessionCookie(result.session, false);
  assert.match(cookie, /Max-Age=2592000/);
  assert.match(auth.clearCookie(false), /Max-Age=0/);
});

test('la sesión caduca a las 12 h (o 30 días con Recordarme)', () => {
  const { auth, advance } = makeAuth();
  const normal = auth.login(TOKEN, false, 'ip-1');
  const remembered = auth.login(TOKEN, true, 'ip-2');
  advance(12 * 60 * 60 * 1000 + 1);
  assert.equal(auth.authenticate(`${SESSION_COOKIE}=${normal.session.id}`), null);
  assert.equal(auth.authenticate(`${SESSION_COOKIE}=${remembered.session.id}`)?.id, remembered.session.id);
  advance(31 * 24 * 60 * 60 * 1000);
  assert.equal(auth.authenticate(`${SESSION_COOKIE}=${remembered.session.id}`), null);
});

test('5 intentos fallidos bloquean la IP 15 minutos y el bloqueo aplica también al token correcto', () => {
  const { auth, advance } = makeAuth();
  for (let i = 1; i <= 4; i += 1) {
    const failure = auth.login('token-malo', false, '10.0.0.7');
    assert.equal(failure.ok, false);
    assert.equal(failure.code, 'invalid_token');
    assert.equal(failure.remainingAttempts, 5 - i);
  }
  const locked = auth.login('token-malo', false, '10.0.0.7');
  assert.equal(locked.ok, false);
  assert.equal(locked.code, 'locked');
  assert.equal(locked.retryAfterSeconds, 15 * 60);
  const stillLocked = auth.login(TOKEN, false, '10.0.0.7');
  assert.equal(stillLocked.ok, false);
  assert.equal(stillLocked.code, 'locked');
  // Otra IP no está afectada.
  assert.equal(auth.login(TOKEN, false, '10.0.0.8').ok, true);
  advance(15 * 60 * 1000 + 1);
  assert.equal(auth.login(TOKEN, false, '10.0.0.7').ok, true);
});

test('un login correcto limpia los fallos previos de la IP', () => {
  const { auth } = makeAuth();
  for (let i = 0; i < 3; i += 1) auth.login('mal', false, '10.1.1.1');
  assert.equal(auth.login(TOKEN, false, '10.1.1.1').ok, true);
  const after = auth.login('mal', false, '10.1.1.1');
  assert.equal(after.ok, false);
  assert.equal(after.remainingAttempts, 4);
});

test('LoginThrottle con reloj inyectado: ventana de fallos y desbloqueo', () => {
  let now = 0;
  const throttle = new LoginThrottle({ maxFailures: 3, failureWindowMs: 1000, lockMs: 5000, now: () => now });
  assert.equal(throttle.lockedFor('ip'), 0);
  throttle.recordFailure('ip');
  throttle.recordFailure('ip');
  now = 1500; // los dos fallos anteriores caducan
  throttle.recordFailure('ip');
  throttle.recordFailure('ip');
  const locked = throttle.recordFailure('ip');
  assert.equal(locked.locked, true);
  assert.equal(throttle.lockedFor('ip'), 5);
  now += 5001;
  assert.equal(throttle.lockedFor('ip'), 0);
});

test('CSRF por sesión: solo el token exacto de la sesión es válido', () => {
  const { auth } = makeAuth();
  const a = auth.login(TOKEN, false, 'ip');
  const b = auth.login(TOKEN, false, 'ip');
  assert.equal(a.ok && b.ok, true);
  assert.equal(auth.csrfMatches(a.session, a.session.csrfToken), true);
  assert.equal(auth.csrfMatches(a.session, b.session.csrfToken), false);
  assert.equal(auth.csrfMatches(a.session, undefined), false);
  assert.equal(auth.csrfMatches(a.session, ''), false);
  assert.equal(auth.csrfMatches(a.session, [a.session.csrfToken]), true);
  assert.notEqual(a.session.csrfToken, a.session.id);
});

test('rotateToken invalida las demás sesiones, regenera id/CSRF y cambia el token admin', () => {
  const { auth } = makeAuth();
  const keep = auth.login(TOKEN, false, 'ip-a');
  const other = auth.login(TOKEN, false, 'ip-b');
  assert.equal(keep.ok && other.ok, true);
  const rotated = auth.rotateToken('token-nuevo', keep.session);
  assert.ok(rotated);
  assert.notEqual(rotated.id, keep.session.id);
  assert.notEqual(rotated.csrfToken, keep.session.csrfToken);
  assert.equal(auth.authenticate(`${SESSION_COOKIE}=${keep.session.id}`), null, 'la cookie antigua deja de valer');
  assert.equal(auth.authenticate(`${SESSION_COOKIE}=${other.session.id}`), null, 'las otras sesiones se cierran');
  assert.equal(auth.authenticate(`${SESSION_COOKIE}=${rotated.id}`)?.id, rotated.id);
  assert.equal(auth.login(TOKEN, false, 'ip-c').ok, false, 'el token viejo ya no sirve');
  assert.equal(auth.login('token-nuevo', false, 'ip-c').ok, true, 'el token nuevo sí');
  assert.equal(auth.activeCount(), 2);
});

test('helpers de seguridad: cookies, comparación constante, Origin y redacción', () => {
  const cookies = parseCookies('otra=1; labruta_session=abc123; tema=oscuro');
  assert.equal(cookies.labruta_session, 'abc123');
  assert.equal(cookies.tema, 'oscuro');
  assert.deepEqual(parseCookies(undefined), {});
  assert.equal(safeEqualText('abc', 'abc'), true);
  assert.equal(safeEqualText('abc', 'abd'), false);
  assert.equal(safeEqualText(undefined, 'abc'), false);
  assert.equal(sameOriginRequest({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' } }, null), true);
  assert.equal(sameOriginRequest({ headers: { origin: 'http://evil.example', host: '127.0.0.1:3000' } }, null), false);
  assert.equal(sameOriginRequest({ headers: {} }, null), true, 'curl/tests sin Origin siguen permitidos');
  assert.equal(sameOriginRequest({ headers: { origin: 'https://panel.example' } }, 'https://panel.example'), true);
  const redacted = redactSecrets('url https://hooks.example/secret-token-123?access_token=abc123');
  assert.equal(redacted.includes('secret-token-123'), false);
  assert.equal(redacted.includes('abc123'), false);
});

test('FixedWindowLimiter corta al superar el máximo y se recupera en la siguiente ventana', () => {
  let now = 1000;
  const limiter = new FixedWindowLimiter({ windowMs: 60_000, max: 2, now: () => now });
  assert.equal(limiter.check('ip').allowed, true);
  assert.equal(limiter.check('ip').allowed, true);
  const blocked = limiter.check('ip');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= 60);
  assert.equal(limiter.check('otra').allowed, true);
  now += 60_001;
  assert.equal(limiter.check('ip').allowed, true);
});
