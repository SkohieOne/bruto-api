// Helper: construye un AppConfig válido con variables de entorno aisladas.
import { loadConfig } from '../../dist/config.js';

const DEFAULTS = {
  BASE_URL: 'http://127.0.0.1:9',
  DRY_RUN: 'false',
  LEVEL_UP_WEBHOOK_URL: '',
  LEVEL_UP_WEBHOOK_TOKEN: '',
  WEBHOOK_URL: '',
  TELEGRAM_BOT_TOKEN: '',
  TELEGRAM_CHAT_ID: '',
  WEBHOOK_MAX_RETRIES: '2',
  WEBHOOK_RETRY_BASE_DELAY_MS: '50',
  WEBHOOK_RETRY_MAX_DELAY_MS: '120',
  WEBHOOK_TIMEOUT_MS: '2000',
};

export function makeConfig(overrides = {}) {
  const vars = { ...DEFAULTS, ...overrides };
  const saved = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    process.env[key] = String(value);
  }
  try {
    return loadConfig({});
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

export function fakeLogger() {
  return {
    info() {},
    warn() {},
    error() {},
    debug() {},
  };
}
