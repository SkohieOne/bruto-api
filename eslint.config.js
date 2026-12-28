// ESLint (flat config) para el JavaScript del proyecto: frontend web/, scripts y tests.
// El backend TypeScript (src/) se valida con `tsc --strict` (npm run typecheck), ya que
// typescript-eslint aún no admite TypeScript 7.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default [
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'data/**',
      'logs/**',
      'backups/**',
      'certs/**',
      'profile/**',
      'test-results/**',
      'playwright-report/**',
      'tests/fixtures/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'smart'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
  {
    files: ['web/**/*.js'],
    languageOptions: { globals: { ...globals.browser, CSS: 'readonly' } },
  },
  {
    files: ['scripts/**/*.mjs', 'tests/**/*.mjs', 'eslint.config.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // Script clásico que fija el tema antes del primer pintado: usa var a propósito.
    files: ['web/theme-init.js'],
    rules: { 'no-var': 'off' },
  },
  prettier,
];
