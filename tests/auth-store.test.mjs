// Tests de las preferencias no secretas del panel (tema, «Recordarme», onboarding).
// El token de administración ya NO se guarda en el navegador: se canjea por una cookie HttpOnly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWED_KEYS, PREFS_KEY, createPrefsStore } from '../web/auth-store.js';

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function throwingStorage() {
  return {
    getItem() {
      throw new Error('almacenamiento bloqueado');
    },
    setItem() {
      throw new Error('almacenamiento bloqueado');
    },
    removeItem() {
      throw new Error('almacenamiento bloqueado');
    },
  };
}

test('solo se permiten claves no secretas (nunca token/session)', () => {
  assert.deepEqual([...ALLOWED_KEYS].sort(), ['onboardingDone', 'remember', 'theme', 'uiMode']);
  assert.equal(
    ALLOWED_KEYS.some((key) => /token|session|csrf|password/i.test(key)),
    false,
  );
});

test('tema y Recordarme se guardan en localStorage bajo labruta_prefs_v1', () => {
  const local = fakeStorage();
  const session = fakeStorage();
  const prefs = createPrefsStore({ local, session });
  prefs.setTheme('light');
  prefs.setRemember(true);
  const raw = JSON.parse(local.getItem(PREFS_KEY));
  assert.deepEqual(raw, { theme: 'light', remember: true });
  assert.equal(session.getItem(PREFS_KEY), null);
  // Nueva instancia (recarga): conserva las preferencias.
  const reloaded = createPrefsStore({ local, session });
  assert.equal(reloaded.getTheme(), 'light');
  assert.equal(reloaded.getRemember(), true);
  assert.equal(reloaded.isOnboardingDone(), false);
  assert.equal(reloaded.getUiMode(), 'normal');
  prefs.setUiMode('advanced');
  assert.equal(createPrefsStore({ local, session }).getUiMode(), 'advanced');
  prefs.setUiMode('raro');
  assert.equal(prefs.getUiMode(), 'normal');
});

test('valores inválidos se normalizan o ignoran', () => {
  const local = fakeStorage();
  local.setItem(PREFS_KEY, JSON.stringify({ theme: 'neon', remember: 'yes', onboardingDone: 1, token: 'NO-DEBE-GUARDARSE' }));
  const prefs = createPrefsStore({ local });
  assert.equal(prefs.getTheme(), 'dark');
  assert.equal(prefs.getRemember(), false);
  assert.equal(prefs.isOnboardingDone(), false);
  assert.equal(prefs.get('token', 'fallback'), 'fallback');
  prefs.set('token', 'secreto');
  assert.equal(local.getItem(PREFS_KEY).includes('secreto'), false);
  prefs.setTheme('otro');
  assert.equal(prefs.getTheme(), 'dark');
});

test('JSON corrupto o claves desconocidas no rompen la carga', () => {
  const local = fakeStorage();
  local.setItem(PREFS_KEY, '{no es json');
  const prefs = createPrefsStore({ local });
  assert.equal(prefs.getTheme(), 'dark');
  prefs.setTheme('light');
  assert.equal(JSON.parse(local.getItem(PREFS_KEY)).theme, 'light');
});

test('clear() borra todas las preferencias (no hay secretos que limpiar)', () => {
  const local = fakeStorage();
  const session = fakeStorage();
  const prefs = createPrefsStore({ local, session });
  prefs.setTheme('light');
  prefs.setOnboardingDone(true);
  prefs.clear();
  assert.equal(local.getItem(PREFS_KEY), null);
  assert.equal(session.getItem(PREFS_KEY), null);
  assert.equal(prefs.getTheme(), 'dark');
  assert.equal(prefs.isOnboardingDone(), false);
});

test('sin localStorage se usa sessionStorage y, si falla, solo memoria', () => {
  const local = throwingStorage();
  const session = fakeStorage();
  const prefs = createPrefsStore({ local, session });
  prefs.setRemember(true);
  assert.equal(JSON.parse(session.getItem(PREFS_KEY)).remember, true);
  assert.equal(prefs.getRemember(), true);

  const memoryOnly = createPrefsStore({ local: throwingStorage(), session: throwingStorage() });
  memoryOnly.setTheme('light');
  assert.equal(memoryOnly.getTheme(), 'light');
  assert.equal(createPrefsStore({}).get('remember', false), false);
  memoryOnly.clear();
  assert.equal(memoryOnly.getTheme(), 'dark');
});
