// Unitarios del rediseño «La Bruta»: estructura de navegación, bugs concretos
// corregidos (t(es), chips de código, estrategia unificada, hasReplay) y
// tokens visuales de la identidad arena.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LEVEL_UP_STRATEGY_META, strategyMeta } from '../dist/levelup-strategies.js';
import { storedFightSchema, toFightSummary } from '../dist/fights.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('shell: 6 entradas primarias, command palette y sin chips ambiguos', () => {
  const html = read('web/index.html');
  const primary = html.match(/class="nav-item nav-primary"/g) || [];
  assert.equal(primary.length, 6, 'seis entradas primarias');
  for (const tab of ['dashboard', 'brutes', 'fights', 'tournaments', 'automation', 'system']) {
    assert.match(html, new RegExp(`nav-primary" data-tab="${tab}"`), `${tab} es primaria`);
  }
  for (const child of ['creation', 'ranks', 'clan', 'runs', 'live', 'logs', 'settings', 'accounts']) {
    assert.match(html, new RegExp(`nav-child" data-tab="${child}"`), `${child} está como sección hija`);
  }
  assert.match(html, /id="run-now-btn"/, 'acción primaria Ejecutar ahora');
  assert.match(html, /id="run-menu"[^>]*role="menu"/, 'menú de ejecución');
  assert.match(html, /id="help-btn"/, 'botón de ayuda');
  assert.doesNotMatch(html, /live-pill" class="live-pill"/, 'sin pill «En vivo» duplicado visible');
  assert.doesNotMatch(html, /Completado|v1\.0\.0|Lock libre/, 'sin chips ambiguos en el shell');
});

test('CSS: tokens de identidad, tipografía mínima y chips de código sin rotura vertical', () => {
  const css = read('web/styles.css');
  for (const token of ['--accent: #E8552D', '--success: #1F9D6B', '--danger: #D64545', '--warning: #D9A441', '--info: #3B6FD9', '--bg: #0E1116', '--bg: #F5F0E6']) {
    assert.ok(css.includes(token), `token presente: ${token}`);
  }
  assert.match(css, /--font-display:/, 'tipografía display');
  assert.match(css, /--text-2xs: 13px/, 'metadatos >= 13px');
  assert.doesNotMatch(css, /--text-xs: 11\.5px/, 'sin 11.5px');
  assert.match(css, /\.rules-list code[\s\S]*white-space: nowrap[\s\S]*overflow-x: auto/, 'chips de código no se parten letra a letra');
  assert.match(css, /\.chart-axis[\s\S]*font-size: 12px/, 'textos de gráfico >= 12px');
  assert.match(css, /@media \(max-width: 760px\)/, 'responsive móvil');
  assert.match(css, /prefers-reduced-motion/, 'respeta movimiento reducido');
});

test('Ajustes: sin t(es), avanzado plegado y pie legible', () => {
  const src = read('web/js/views/settings.js');
  assert.doesNotMatch(src, /t\(\$\{getLocale\(\)\}\)|t\(es\)/, 'sin t(es) en el pie');
  assert.match(src, /La Bruta v\$\{[^}]+\} · \$\{getLocale\(\) === 'es' \? 'Español'/, 'pie legible');
  assert.match(src, /Detalles técnicos/, 'detalles técnicos plegados');
  assert.match(src, /data-setting-id=/, 'conserva las secciones avanzadas');
  assert.doesNotMatch(src, /data-more-options/, 'sin «Más opciones» modal');
  assert.match(src, /id="normal-strategy"/, 'estrategia primero');
  assert.match(src, /id="normal-schedule-enabled"/, 'horario enlazado');
  assert.match(src, /id="set-locale"/, 'idioma en la vista principal');
  assert.match(src, /id="set-reduced-motion"/, 'accesibilidad en la vista principal');
});

test('Inicio: centro de mando sin bloqueo técnico y con las cuatro respuestas', () => {
  const src = read('web/js/views/dashboard.js');
  assert.match(src, /Necesita algo de ti/, 'responde si necesita algo');
  assert.match(src, /Cuándo corre/, 'responde cuándo corre');
  assert.match(src, /Última ejecución/, 'responde cómo fue la última');
  assert.match(src, /Tus brutos/, 'responde cómo van los brutos');
  assert.match(src, /data-chart-days="14"/, 'gráfico de 7/14 días');
  assert.doesNotMatch(src, /Lock libre|BLOQUEO/, 'sin bloqueo técnico en el dashboard');
  assert.match(src, /Combates restantes/, 'KPI de combates restantes');
});

test('Combates: hasReplay expuesto y «Ver repetición» al instante', () => {
  const src = read('web/js/views/fights.js');
  assert.match(src, /hasReplay/, 'la tabla usa hasReplay');
  assert.match(src, /Ver repetición/, 'botón de repetición inmediata');
  assert.match(src, /vídeo al pedir/, 'el vídeo es bajo demanda');
  assert.doesNotMatch(src, /Desconocido/, 'sin «Desconocido»');
  assert.doesNotMatch(src, /data-more-options/, 'sin «Más opciones»');
  const sample = storedFightSchema.parse({
    version: 1,
    id: 'fight-test-1',
    brute: 'Bruto',
    opponent: 'Rival',
    date: '2026-12-24T10:00:00.000Z',
    savedAt: '2026-12-24T10:00:00.000Z',
    outcome: 'win',
    xpWon: 2,
    source: 'fixture',
    seed: null,
    participants: [],
    steps: [],
    summary: 'Victoria',
    degraded: false,
    degradeReason: null,
  });
  const summary = toFightSummary(sample);
  assert.equal(typeof summary.hasReplay, 'boolean', 'resumen con hasReplay');
  assert.equal(summary.hasReplay, false, 'sin pasos ni participantes no hay repetición');
});

test('Vocabulario único de estrategias y torneos sin «unknown» visible', () => {
  assert.equal(strategyMeta('manual')?.short, 'Preguntarme');
  assert.equal(strategyMeta('smart')?.short, 'Recomendada');
  assert.ok(LEVEL_UP_STRATEGY_META.some((m) => m.label === 'Preguntarme (Manual)'));
  for (const file of ['web/js/views/tournaments.js', 'web/js/views/ranks.js', 'web/js/views/live.js']) {
    const src = read(file);
    assert.doesNotMatch(src, /'Desconocido'|>Unknown<|'Unknown'/, `${file} sin texto «Desconocido»`);
  }
  assert.match(read('web/js/views/tournaments.js'), /Pendiente de resultado/);
  assert.match(read('web/js/views/ranks.js'), /Rango \$\{esc\(step\.position\)\}\/12/);
});

test('En vivo: cada acción lleva fecha y el bloque global no contradice a las tarjetas', () => {
  const src = read('web/js/views/live.js');
  assert.match(src, /item\.ts \? fmtDate\(item\.ts\) : 'sin fecha'/, 'fecha en cada acción');
  assert.match(src, /En directo \(SSE\)/, 'distingue SSE');
  assert.match(src, /Histórico del bruto \(al conectar\)/, 'distingue histórico');
  assert.match(src, /state\.timeline\.length\s*\?/, 'el bloque global solo aparece con acciones');
});

test('Onboarding: empieza en el paso 2 con cuenta activa, un CTA y texto condicional', () => {
  const src = read('web/js/views/onboarding.js');
  assert.match(src, /hasActiveAccount \? 1 : 0/, 'empieza en estrategia si ya hay cuenta activa');
  assert.match(src, /function autoModeNote\(\)/, 'el texto del modo depende de la casilla');
  assert.doesNotMatch(src, /id="onb-skip"/, 'sin X + Omitir duplicados');
  assert.match(src, /onTabKey/, 'foco atrapado con Tab');
});

test('Cuentas y Crear bruto: añadir cuenta plegado y reglas en ayuda plegada', () => {
  const accounts = read('web/js/views/accounts.js');
  assert.match(accounts, /<details class="card add-account-card"/, 'añadir cuenta plegable');
  assert.match(accounts, /addDetails\.open = !hasActive/, 'plegado si hay cuenta activa');
  assert.doesNotMatch(accounts, /data-more-options/, 'sin «Más opciones»');
  const creation = read('web/js/views/creation.js');
  assert.match(creation, /<details class="card rules-card">/, 'reglas verificadas plegadas');
});
