// Preferencias no secretas del panel en el navegador (tema, «Recordarme», onboarding).
// El token de administración NUNCA se guarda aquí: se canjea por una cookie HttpOnly
// emitida por el servidor. Módulo ESM sin dependencias: lo usan app.js y los tests.

export const PREFS_KEY = 'labruta_prefs_v1';
export const ALLOWED_KEYS = ['theme', 'remember', 'onboardingDone', 'uiMode'];

function safeRead(storage, key) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return null;
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeWrite(storage, key, value) {
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(key, value);
      return true;
    }
  } catch {
    // Modo privado o cuota agotada: se usa solo la memoria.
  }
  return false;
}

function safeRemove(storage, key) {
  try {
    if (storage && typeof storage.removeItem === 'function') storage.removeItem(key);
  } catch {
    // Sin acceso al almacenamiento.
  }
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (raw.theme === 'light' || raw.theme === 'dark') out.theme = raw.theme;
  if (typeof raw.remember === 'boolean') out.remember = raw.remember;
  if (typeof raw.onboardingDone === 'boolean') out.onboardingDone = raw.onboardingDone;
  if (raw.uiMode === 'normal' || raw.uiMode === 'advanced') out.uiMode = raw.uiMode;
  return out;
}

export function createPrefsStore({ local, session } = {}) {
  let memory = {};

  function load() {
    const parsedRaw = safeRead(local, PREFS_KEY);
    if (parsedRaw) {
      try {
        memory = { ...memory, ...normalize(JSON.parse(parsedRaw)) };
      } catch {
        // JSON corrupto: se ignora.
      }
    }
    return { ...memory };
  }

  function save() {
    const text = JSON.stringify(memory);
    if (!safeWrite(local, PREFS_KEY, text)) safeWrite(session, PREFS_KEY, text);
  }

  return {
    get(key, fallback) {
      if (!ALLOWED_KEYS.includes(key)) return fallback;
      const all = load();
      return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : fallback;
    },

    set(key, value) {
      if (!ALLOWED_KEYS.includes(key)) return;
      memory = { ...load(), [key]: value };
      save();
    },

    getTheme() {
      return this.get('theme', 'dark') === 'light' ? 'light' : 'dark';
    },

    setTheme(theme) {
      this.set('theme', theme === 'light' ? 'light' : 'dark');
    },

    getRemember() {
      return this.get('remember', false) === true;
    },

    setRemember(value) {
      this.set('remember', value === true);
    },

    isOnboardingDone() {
      return this.get('onboardingDone', false) === true;
    },

    setOnboardingDone(value) {
      this.set('onboardingDone', value === true);
    },

    getUiMode() {
      return this.get('uiMode', 'normal') === 'advanced' ? 'advanced' : 'normal';
    },

    setUiMode(value) {
      this.set('uiMode', value === 'advanced' ? 'advanced' : 'normal');
    },

    /** Borra todas las preferencias guardadas (no hay secretos). */
    clear() {
      memory = {};
      safeRemove(local, PREFS_KEY);
      safeRemove(session, PREFS_KEY);
    },
  };
}
