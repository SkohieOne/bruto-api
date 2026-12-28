// Aplicación del panel La Bruta: sesión (cookie HttpOnly + CSRF), SSE en tiempo real,
// router de pestañas, tema claro/oscuro, drawer móvil y orquestación de vistas.

import { api, setCsrfToken } from './js/api.js';
import { createPrefsStore } from './auth-store.js';
import { confirmDialog, esc, fmtSeconds, fmtTime, toast } from './js/ui.js';
import { createDashboardView } from './js/views/dashboard.js';
import { createBrutesView } from './js/views/brutes.js';
import { createAccountsView } from './js/views/accounts.js';
import { createCreationView } from './js/views/creation.js';
import { createRunsView } from './js/views/runs.js';
import { createAutomationView } from './js/views/automation.js';
import { createSystemView } from './js/views/system.js';
import { createLiveView } from './js/views/live.js';
import { createFightsView } from './js/views/fights.js';
import { createTournamentsView } from './js/views/tournaments.js';
import { createRanksView } from './js/views/ranks.js';
import { createClanView } from './js/views/clan.js';
import { createLogsView } from './js/views/logs.js';
import { createSettingsView } from './js/views/settings.js';
import { openOnboarding } from './js/views/onboarding.js';
import { createSseClient } from './js/sse.js';
import { applyI18n, t } from './js/i18n.js';
import { DEFAULT_MODE, TABS as REGISTRY_TABS, isTabVisible, normalizeMode, searchRegistry, tabLabel } from './ui-registry.js';

// Las pestañas y sus etiquetas viven en web/ui-registry.js (nivel normal/avanzado).
const TABS = Object.fromEntries(
  Object.entries(REGISTRY_TABS).map(([id, entry]) => [id, { ...entry, title: entry.label, subtitle: entry.subtitle }]),
);
const DEFAULT_UI_MODE = DEFAULT_MODE;

const SIDEBAR_KEY = 'labruta_sidebar_collapsed';

function readSidebarCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSidebarCollapsed(value) {
  try {
    if (value) window.localStorage.setItem(SIDEBAR_KEY, '1');
    else window.localStorage.removeItem(SIDEBAR_KEY);
  } catch {
    // Sin almacenamiento local: solo se aplica en memoria.
  }
}

const STATUS_TONE = {
  running: ['blue', 'En ejecución'],
  queued: ['blue', 'En cola'],
  idle: ['gray', 'En reposo'],
  completed: ['green', 'Completado'],
  paused_auth: ['amber', 'Sesión caducada'],
  paused_challenge: ['amber', 'Captcha o 2FA'],
  paused_level_up: ['amber', 'Nivel pendiente'],
  paused_creation: ['amber', 'Creación pendiente'],
  error: ['red', 'Error'],
  failed: ['red', 'Error'],
};

const prefs = createPrefsStore({ local: window.localStorage, session: window.sessionStorage });

const el = {
  loginView: document.getElementById('login-view'),
  appView: document.getElementById('app-view'),
  loginForm: document.getElementById('login-form'),
  loginToken: document.getElementById('login-token'),
  loginRemember: document.getElementById('login-remember'),
  loginError: document.getElementById('login-error'),
  loginSubmit: document.getElementById('login-submit'),
  sidebar: document.getElementById('sidebar'),
  backdrop: document.getElementById('drawer-backdrop'),
  menuBtn: document.getElementById('menu-btn'),
  sidebarClose: document.getElementById('sidebar-close'),
  pageTitle: document.getElementById('page-title'),
  pageSubtitle: document.getElementById('page-subtitle'),
  livePill: document.getElementById('live-pill'),
  liveText: document.getElementById('live-text'),
  lastUpdated: document.getElementById('last-updated'),
  themeBtn: document.getElementById('theme-btn'),
  refreshBtn: document.getElementById('refresh-btn'),
  logoutBtn: document.getElementById('logout-btn'),
  onboardingBtn: document.getElementById('onboarding-btn'),
  sidebarToggle: document.getElementById('sidebar-toggle'),
  quickSearch: document.getElementById('quick-search'),
  quickSearchWrap: document.getElementById('quick-search-wrap'),
  quickResults: document.getElementById('quick-results'),
  runNowBtn: document.getElementById('run-now-btn'),
  runMenu: document.getElementById('run-menu'),
  helpBtn: document.getElementById('help-btn'),
  accountPickerWrap: document.getElementById('account-picker-wrap'),
  modeToggle: document.getElementById('mode-toggle'),
  accountSelect: document.getElementById('account-select'),
  globalStatusDot: document.getElementById('global-status-dot'),
  globalStatusText: document.getElementById('global-status-text'),
  sideVersion: document.getElementById('side-version'),
  navBadge: document.getElementById('nav-badge-brutes'),
  navItems: [...document.querySelectorAll('.nav-item[data-tab]')],
  sections: {
    dashboard: document.getElementById('tab-dashboard'),
    live: document.getElementById('tab-live'),
    fights: document.getElementById('tab-fights'),
    brutes: document.getElementById('tab-brutes'),
    accounts: document.getElementById('tab-accounts'),
    creation: document.getElementById('tab-creation'),
    runs: document.getElementById('tab-runs'),
    automation: document.getElementById('tab-automation'),
    tournaments: document.getElementById('tab-tournaments'),
    ranks: document.getElementById('tab-ranks'),
    clan: document.getElementById('tab-clan'),
    logs: document.getElementById('tab-logs'),
    settings: document.getElementById('tab-settings'),
    system: document.getElementById('tab-system'),
  },
};

const state = {
  session: null,
  overview: null,
  jobs: null,
  logs: null,
  login: null,
  tab: 'dashboard',
  source: null,
  liveSource: null,
  live: false,
  sessionCheckAt: 0,
  onboardAutoShown: false,
  lastLoginJson: '',
  lastOverviewAt: 0,
  accountFilter: '',
  accountMap: new Map(),
  uiMode: normalizeMode(prefs.getUiMode()),
};

const ctx = {
  prefs,
  getOverview: () => state.overview,
  getJobs: () => state.jobs,
  getLogs: () => state.logs,
  getLogin: () => state.login,
  setLogin: (login) => {
    state.login = login && typeof login === 'object' ? login : null;
  },
  getSession: () => state.session,
  navigate: (tab) => switchTab(tab),
  openBrute: (name) => {
    switchTab('brutes');
    views.brutes.openDetail(name);
  },
  refreshOverview: () => refreshOverview().catch(() => undefined),
  runJob: (mode) => runJob(mode),
  confirm: (options) => confirmDialog(options),
  openOnboarding: () => openOnboarding(ctx),
  refreshViews: () => {
    if (TABS[state.tab]) views[state.tab].show();
  },
  logout: () => logout(),
  setTheme: (theme) => {
    prefs.setTheme(theme);
    applyTheme(theme);
  },
  setSidebarCollapsed: (value) => setSidebarCollapsed(value === true),
  isSidebarCollapsed: () => document.getElementById('app-view')?.classList.contains('sidebar-collapsed') === true,
  getUiMode: () => state.uiMode,
  setUiMode: (mode, options) => setUiMode(mode, options),
  showMoreOptions: (tab) => showMoreOptions(tab),
  getAccountFilter: () => state.accountFilter,
  matchesAccount: (bruteName) =>
    !state.accountFilter || state.accountMap.get(String(bruteName || '').toLowerCase()) === state.accountFilter,
  reconnectLive: () => startLiveStream(true),
  openFight: (id) => {
    if (!id) return;
    switchTab('fights');
    views.fights.openFight(id);
  },
};

const views = {
  dashboard: createDashboardView(ctx),
  live: createLiveView(ctx),
  fights: createFightsView(ctx),
  brutes: createBrutesView(ctx),
  accounts: createAccountsView(ctx),
  creation: createCreationView(ctx),
  runs: createRunsView(ctx),
  automation: createAutomationView(ctx),
  tournaments: createTournamentsView(ctx),
  ranks: createRanksView(ctx),
  clan: createClanView(ctx),
  logs: createLogsView(ctx),
  settings: createSettingsView(ctx),
  system: createSystemView(ctx),
};

// ---------------------------------------------------------------------------
// Modo de interfaz (Normal / Avanzado)
// ---------------------------------------------------------------------------

function applyMode(mode, { persistLocal = true } = {}) {
  state.uiMode = normalizeMode(mode);
  if (persistLocal) prefs.setUiMode(state.uiMode);
  document.body.dataset.uiMode = state.uiMode;
  if (el.appView) el.appView.dataset.uiMode = state.uiMode;
  if (el.modeToggle) {
    for (const btn of el.modeToggle.querySelectorAll('[data-mode]')) {
      const active = btn.getAttribute('data-mode') === state.uiMode;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('active', active);
    }
  }
  for (const item of el.navItems) {
    const tab = item.getAttribute('data-tab');
    const visible = isTabVisible(tab, state.uiMode);
    item.hidden = !visible;
    const label = item.querySelector('span[data-i18n]') || item.querySelector('span');
    if (label) label.textContent = tabLabel(tab, state.uiMode);
  }
  if (TABS[state.tab] && !el.appView.hidden) {
    el.pageTitle.textContent = tabLabel(state.tab, state.uiMode);
    document.title = `${tabLabel(state.tab, state.uiMode)} · La Bruta`;
  }
}

async function setUiMode(mode, { persist = true, silent = false } = {}) {
  const next = normalizeMode(mode);
  applyMode(next);
  for (const view of Object.values(views)) {
    if (typeof view.setMode === 'function') {
      try {
        view.setMode(next);
      } catch {
        // La vista aún no está montada.
      }
    }
  }
  if (!isTabVisible(state.tab, next)) switchTab('dashboard');
  else views[state.tab]?.show?.();
  if (persist && state.session) {
    try {
      await api('/api/ui-prefs', { method: 'POST', body: { mode: next } });
    } catch (err) {
      if (err.status !== 401) toast('No se pudo guardar el modo en el servidor. Se recuerda en este navegador.', 'warning');
    }
  }
  void silent;
}

// «Más opciones» ya no abre un modal: lleva directamente a la sección real.
async function showMoreOptions(tab, settingId = '') {
  if (!tab || !TABS[tab]) return;
  if (!isTabVisible(tab, state.uiMode)) await setUiMode('advanced', { silent: true });
  if (state.tab !== tab) switchTab(tab);
  if (settingId) {
    window.setTimeout(() => {
      const node = document.querySelector(`[data-setting-id="${CSS.escape(settingId)}"]`);
      if (node) {
        if (node.tagName === 'DETAILS') node.open = true;
        node.scrollIntoView({ block: 'center', behavior: 'auto' });
        node.focus?.({ preventScroll: true });
      }
    }, 80);
  }
}

async function promptAdvancedRoute(tab) {
  const ok = await confirmDialog({
    title: 'Sección del modo Avanzado',
    message: `«${tabLabel(tab, 'advanced')}» solo está disponible en el modo Avanzado. ¿Quieres activarlo para abrirla?`,
    confirmLabel: 'Activar modo Avanzado',
    danger: false,
    iconName: 'sparkles',
  });
  if (ok) {
    await setUiMode('advanced', { silent: true });
    switchTab(tab);
  } else if (state.tab !== 'dashboard') {
    switchTab('dashboard');
  }
}

// ---------------------------------------------------------------------------
// Tema
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  const value = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', value);
  const use = el.themeBtn?.querySelector('use');
  if (use) use.setAttribute('href', value === 'dark' ? '#i-sun' : '#i-moon');
  if (el.themeBtn) {
    el.themeBtn.setAttribute('aria-label', value === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro');
    el.themeBtn.title = value === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro';
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', value === 'dark' ? '#080d18' : '#f3f6fb');
}

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  prefs.setTheme(next);
  applyTheme(next);
}

// ---------------------------------------------------------------------------
// Login / logout / sesión
// ---------------------------------------------------------------------------

function closeOverlays() {
  try {
    views.accounts.closeRemote();
  } catch {
    // Sin vista inicializada.
  }
  document.getElementById('onboarding-modal')?.remove();
  document.getElementById('remote-modal')?.remove();
  const modal = document.getElementById('modal');
  if (modal) modal.hidden = true;
}

function setLoginBusy(busy) {
  el.loginSubmit.disabled = busy;
  const label = el.loginSubmit.querySelector('.btn-label');
  if (label) label.textContent = busy ? 'Entrando…' : 'Entrar';
}

function showLogin(message = '') {
  state.session = null;
  setCsrfToken('');
  closeSse();
  closeOverlays();
  el.appView.hidden = true;
  el.loginView.hidden = false;
  document.title = 'La Bruta · Acceso';
  el.loginError.textContent = message;
  el.loginError.hidden = !message;
  el.loginToken.value = '';
  el.loginRemember.checked = prefs.getRemember();
  setLoginBusy(false);
  closeDrawer();
  setTimeout(() => {
    if (!el.loginView.hidden) el.loginToken.focus({ preventScroll: true });
  }, 30);
}

function forceLogout(message) {
  if (!state.session && el.loginView.hidden === false) return;
  showLogin(message || 'Tu sesión ha caducado. Vuelve a entrar.');
}

async function enterApp(session) {
  state.session = session;
  setCsrfToken(session.csrfToken || '');
  el.loginView.hidden = true;
  el.appView.hidden = false;
  el.loginToken.value = '';
  el.loginError.hidden = true;
  setLoginBusy(false);
  // El modo se guarda en el servidor por usuario; localStorage queda como respaldo.
  try {
    const pref = await api('/api/ui-prefs');
    applyMode(normalizeMode(pref?.mode), { persistLocal: true });
  } catch {
    applyMode(state.uiMode, { persistLocal: true });
  }
  const hashRaw = window.location.hash.replace(/^#/, '').split('/')[0];
  const hashTab = TABS[hashRaw] ? hashRaw : '';
  const initialTab = hashTab || (isTabVisible(state.tab, state.uiMode) ? state.tab : 'dashboard') || 'dashboard';
  state.tab = initialTab;
  if (!isTabVisible(initialTab, state.uiMode)) {
    applyMode(state.uiMode, { persistLocal: true });
    state.tab = 'dashboard';
    if (el.pageTitle) el.pageTitle.textContent = tabLabel('dashboard', state.uiMode);
    await promptAdvancedRoute(initialTab);
  } else {
    switchTab(initialTab);
  }
  startSse();
  startLiveStream();
  await refreshOverview().catch((err) => {
    if (err.status !== 401) toast(err.message || 'No se pudo cargar el estado del panel.', 'error');
  });
}

async function loginWithToken(token, remember) {
  const res = await api('/api/auth/login', { method: 'POST', body: { token, remember } });
  prefs.setRemember(remember === true);
  await enterApp(res);
}

function wireLogin() {
  el.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = el.loginToken.value.trim();
    if (!token) {
      el.loginError.textContent = 'Introduce el token de administración.';
      el.loginError.hidden = false;
      el.loginToken.focus();
      return;
    }
    setLoginBusy(true);
    el.loginError.hidden = true;
    try {
      await loginWithToken(token, el.loginRemember.checked);
    } catch (err) {
      el.loginError.textContent = err.message || 'No se pudo iniciar sesión.';
      el.loginError.hidden = false;
      setLoginBusy(false);
      el.loginToken.focus();
      el.loginToken.select();
    }
  });
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // Aunque falle la petición, la sesión local se cierra.
  }
  toast('Sesión cerrada.', 'info');
  showLogin('');
}

window.addEventListener('labruta:unauthorized', () => {
  if (!el.appView.hidden) forceLogout('Tu sesión ha caducado o se cerró en otro lugar. Vuelve a entrar.');
});

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

function setLive(online) {
  if (state.live === online && el.livePill.classList.contains(online ? 'online' : 'offline')) return;
  state.live = online;
  el.livePill.classList.toggle('online', online);
  el.livePill.classList.toggle('offline', !online);
  el.liveText.textContent = online ? 'En vivo' : 'Reconectando…';
  el.livePill.title = online ? 'Conexión en tiempo real activa (SSE)' : 'Sin conexión en tiempo real; reintentando…';
}

function handleEvent(event) {
  let data;
  try {
    data = JSON.parse(event.data);
  } catch {
    return;
  }
  switch (event.type) {
    case 'hello':
      setLive(true);
      break;
    case 'overview':
      handleOverview(data);
      break;
    case 'jobs':
      state.jobs = data;
      views.runs.onJobs(data);
      break;
    case 'logs':
      state.logs = data;
      views.runs.onLogs(data);
      views.logs.onLogs(data);
      break;
    case 'account-login': {
      const entry = data && data.accountLogin ? data.accountLogin : null;
      if (entry && typeof views.accounts.onAccountLogin === 'function') views.accounts.onAccountLogin(entry);
      break;
    }
    case 'login': {
      const login = data && data.login ? data.login : null;
      const stateKey = login ? `${login.accountId}:${login.state}` : '';
      const changed = stateKey !== state.lastLoginJson;
      state.lastLoginJson = stateKey;
      state.login = login;
      views.accounts.onLogin(login);
      if (changed && !login) {
        // La sesión de login remoto terminó: refresca el resumen.
        refreshOverview().catch(() => undefined);
      }
      break;
    }
    default:
      break;
  }
}

function closeSse() {
  if (state.source) {
    state.source.close();
    state.source = null;
  }
  if (state.liveSource) {
    state.liveSource.close();
    state.liveSource = null;
  }
  views.live.onStatus('closed');
  state.live = false;
  el.livePill.classList.remove('online', 'offline');
  el.liveText.textContent = 'Sin conexión';
}

// Stream de actividad en vivo por bruto (/api/stream): snapshot + eventos + Last-Event-ID.
function startLiveStream(force = false) {
  if (state.liveSource) {
    state.liveSource.close();
    state.liveSource = null;
  }
  if (!state.session) return;
  views.live.onStatus('connecting');
  state.liveSource = createSseClient({
    url: '/api/stream',
    onEvent: (name, data) => {
      if (name === 'hello') {
        views.live.onHello(data);
      } else if (name === 'snapshot') {
        views.live.setSnapshot(data);
      } else if (name === 'live') {
        if (!data || typeof data !== 'object') return;
        views.live.onEvent(data);
        const ev = data.event;
        if (!ev) return;
        views.fights.onLive(ev);
        if (typeof views.tournaments.onLive === 'function') views.tournaments.onLive(ev);
        if (typeof views.ranks.onLive === 'function') views.ranks.onLive(ev);
        if (typeof views.brutes?.onLive === 'function') views.brutes.onLive(ev);
        if (ev.type === 'fight_finished' && ev.data && ev.data.replaySaved && ev.data.replayId) {
          showReplayNotice(ev);
        }
      }
    },
    onStatus: (status, info) => views.live.onStatus(status, info),
    onUnauthorized: () => forceLogout('Tu sesión ha caducado. Vuelve a entrar.'),
  });
  if (force) toast('Reconectando actividad en vivo…', 'info');
}

// Aviso flotante no intrusivo: al terminar un combate nuevo ofrece abrir la repetición
// sin cambiar de pestaña ni interrumpir lo que el usuario esté viendo.
function showReplayNotice(ev) {
  document.getElementById('fight-notice')?.remove();
  const data = ev.data || {};
  const brute = typeof ev.brute === 'string' ? ev.brute : 'Bruto';
  const outcome = data.outcome === 'win' ? 'victoria' : data.outcome === 'loss' ? 'derrota' : 'combate terminado';
  const box = document.createElement('div');
  box.id = 'fight-notice';
  box.className = 'fight-notice';
  box.setAttribute('role', 'status');
  box.setAttribute('aria-live', 'polite');
  const text = document.createElement('span');
  text.className = 'fight-notice-text';
  text.textContent = `Nuevo combate de ${brute}: ${outcome}${data.opponent ? ` contra ${data.opponent}` : ''}.`;
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'btn btn-primary btn-sm';
  open.id = 'fight-notice-open';
  open.textContent = 'Ver repetición';
  open.addEventListener('click', () => {
    box.remove();
    ctx.openFight(data.replayId);
  });
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-btn';
  close.setAttribute('aria-label', 'Descartar aviso');
  close.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg>';
  close.addEventListener('click', () => box.remove());
  box.append(text, open, close);
  document.body.appendChild(box);
  window.setTimeout(() => {
    if (box.isConnected) box.remove();
  }, 15000);
}

function startSse() {
  closeSse();
  el.liveText.textContent = 'Conectando…';
  // Mismo cliente SSE que /api/stream: backoff con jitter, Last-Event-ID y estado observable.
  state.source = createSseClient({
    url: '/api/events',
    onEvent: (name, data) => handleEvent({ type: name, data: JSON.stringify(data) }),
    onStatus: (status, info) => {
      if (status === 'open') {
        setLive(true);
        return;
      }
      if (status === 'closed') return;
      setLive(false);
      if (status === 'reconnecting' || status === 'error' || status === 'limited') {
        const retry = info && Number.isFinite(info.retryInMs) ? ` en ${Math.max(1, Math.round(info.retryInMs / 1000))} s` : '';
        el.liveText.textContent = `Reconectando${retry}…`;
      }
      const now = Date.now();
      if (now - state.sessionCheckAt < 4000) return;
      state.sessionCheckAt = now;
      api('/api/auth/session')
        .then((session) => {
          if (!session || !session.authenticated) {
            forceLogout('Tu sesión ha caducado. Vuelve a entrar.');
            return;
          }
          if (session.csrfToken) {
            setCsrfToken(session.csrfToken);
            if (state.session) state.session.csrfToken = session.csrfToken;
          }
        })
        .catch(() => undefined);
    },
    onUnauthorized: () => forceLogout('Tu sesión ha caducado. Vuelve a entrar.'),
  });
}

// ---------------------------------------------------------------------------
// Resumen y estado lateral
// ---------------------------------------------------------------------------

function updateSidebar(o) {
  const meta = STATUS_TONE[o.status] || STATUS_TONE.idle;
  if (el.globalStatusDot) el.globalStatusDot.className = `status-dot dot-${meta[0] === 'gray' ? 'gray' : meta[0]}`;
  const parts = [meta[1]];
  if (o.lastRun?.startedAt) {
    const mins = Math.max(0, Math.round((Date.now() - Date.parse(o.lastRun.startedAt)) / 60000));
    parts.push(mins < 1 ? 'última ahora mismo' : mins < 60 ? `última hace ${mins} min` : `última hace ${Math.floor(mins / 60)} h`);
  }
  if (o.schedule?.enabled && o.schedule?.time) parts.push(`próxima ${o.schedule.time} UTC`);
  else parts.push('sin programación');
  const alertCount = Array.isArray(o.alerts) ? o.alerts.length : 0;
  if (alertCount > 0) parts.push(`${alertCount} alerta${alertCount === 1 ? '' : 's'}`);
  if (el.globalStatusText) el.globalStatusText.textContent = parts.join(' · ');
  const statusWrap = document.getElementById('global-status');
  if (statusWrap) {
    const session = (o.accounts || []).map((a) => a.session?.state || 'unknown');
    const sessionNote = session.length ? `Sesiones: ${session.join(', ')}` : 'Sin cuentas';
    statusWrap.title = `${meta[1]} · ${sessionNote}${alertCount ? ` · ${alertCount} alerta(s)` : ''}`;
  }
  if (el.sideVersion) el.sideVersion.textContent = `La Bruta v${o.version || '—'} · panel local`;
  const pending = (o.pendingBrutes || []).length;
  if (el.navBadge) {
    el.navBadge.hidden = pending === 0;
    el.navBadge.textContent = pending > 9 ? '9+' : String(pending);
    el.navBadge.title = `${pending} subida(s) de nivel pendiente(s)`;
  }
}

function handleOverview(o) {
  if (!o || typeof o !== 'object') return;
  state.overview = o;
  const wasEmpty = !state.onboardAutoShown;
  updateSidebar(o);
  views.dashboard.update(o);
  views.accounts.onOverview(o);
  views.creation.onOverview(o);
  views.brutes.onOverview(o);
  views.runs.onOverview(o);
  views.automation.onOverview(o);
  views.tournaments.onOverview(o);
  views.settings.onOverview(o);
  populateAccounts(o);
  state.lastOverviewAt = Date.now();
  updateLastUpdated();
  if (wasEmpty && !prefs.isOnboardingDone() && (o.totals?.brutes ?? 0) === 0 && !o.lastRun) {
    const fresh =
      (o.accounts || []).length === 0 ||
      (o.accounts || []).every((account) => ['unknown', 'pending_login', 'expired'].includes(account.session?.state));
    if (fresh) {
      state.onboardAutoShown = true;
      openOnboarding(ctx);
    }
  }
}

// ---------------------------------------------------------------------------
// Selector de cuenta, búsqueda rápida y barra lateral colapsable
// ---------------------------------------------------------------------------

function populateAccounts(o) {
  if (!el.accountSelect) return;
  const accounts = Array.isArray(o?.accounts) ? o.accounts : [];
  const current = state.accountFilter;
  const options = [`<option value="">${t('accounts.all')}</option>`]
    .concat(accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.label || a.id)}${a.excluded ? ' (excluida)' : ''}</option>`))
    .join('');
  if (el.accountSelect.dataset.signature !== options) {
    el.accountSelect.innerHTML = options;
    el.accountSelect.dataset.signature = options;
  }
  el.accountSelect.value = accounts.some((a) => a.id === current) ? current : '';
  if (el.accountSelect.value !== current) state.accountFilter = el.accountSelect.value;
  // El selector de cuenta solo aparece cuando hay más de una cuenta.
  if (el.accountPickerWrap) el.accountPickerWrap.hidden = accounts.length <= 1;
}

async function loadAccountMap() {
  try {
    const data = await api('/api/accounts');
    const map = new Map();
    for (const account of data?.accounts || []) {
      for (const brute of account.brutes || []) map.set(String(brute.name || '').toLowerCase(), account.id);
    }
    state.accountMap = map;
  } catch {
    // Sin mapa de cuentas: el filtro se queda en «Todas».
  }
}

function refreshCurrentView() {
  const view = views[state.tab];
  if (view && typeof view.show === 'function') {
    try {
      view.show();
    } catch {
      // La vista aún no está montada.
    }
  }
}

function setSidebarCollapsed(value) {
  const collapsed = value === true;
  document.getElementById('app-view')?.classList.toggle('sidebar-collapsed', collapsed);
  writeSidebarCollapsed(collapsed);
  if (el.sidebarToggle) {
    const label = t(collapsed ? 'sidebar.expand' : 'sidebar.collapse');
    el.sidebarToggle.setAttribute('aria-label', label);
    el.sidebarToggle.title = label;
    el.sidebarToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
}

function quickItems(query = '') {
  const o = state.overview;
  const items = searchRegistry(query, state.uiMode).map((item) => ({
    type: item.type,
    label: item.label,
    hint: item.hint,
    action: () => {
      if (item.type === 'setting') {
        if (item.tab === state.tab) {
          if (state.uiMode === 'advanced' && item.settingId) {
            const node = document.querySelector(`[data-setting-id="${CSS.escape(item.settingId)}"]`);
            if (node?.tagName === 'DETAILS') node.open = true;
            node?.scrollIntoView({ block: 'center', behavior: 'auto' });
          }
          return;
        }
        switchTab(item.tab);
        if (state.uiMode === 'advanced' && item.settingId) {
          window.setTimeout(() => {
            const node = document.querySelector(`[data-setting-id="${CSS.escape(item.settingId)}"]`);
            if (node?.tagName === 'DETAILS') node.open = true;
            node?.scrollIntoView({ block: 'center', behavior: 'auto' });
          }, 80);
        }
        return;
      }
      switchTab(item.id);
    },
  }));
  for (const brute of o?.brutes || []) {
    if (query && !`${brute.name} bruto`.toLowerCase().includes(query.toLowerCase())) continue;
    items.push({ type: 'brute', label: brute.name, hint: `Bruto · nivel ${brute.level ?? '—'}`, action: () => ctx.openBrute(brute.name) });
  }
  for (const account of o?.accounts || []) {
    if (query && !`${account.label || account.id} cuenta`.toLowerCase().includes(query.toLowerCase())) continue;
    items.push({ type: 'account', label: account.label || account.id, hint: 'Cuenta', action: () => switchTab('accounts') });
  }
  return items;
}

function renderQuickResults(query) {
  if (!el.quickResults) return;
  const q = query.trim().toLowerCase();
  if (!q) {
    el.quickResults.hidden = true;
    el.quickResults.innerHTML = '';
    return;
  }
  const matches = quickItems(q).slice(0, 8);
  el.quickResults.setAttribute('aria-expanded', 'true');
  if (matches.length === 0) {
    el.quickResults.innerHTML = `<div class="quick-empty muted small">Sin resultados para «${q.replaceAll('<', '&lt;')}»</div>`;
    el.quickResults.hidden = false;
    return;
  }
  el.quickResults.innerHTML = matches
    .map(
      (item, index) =>
        `<button type="button" class="quick-item" role="option" data-quick="${index}"><span class="quick-label">${item.label.replaceAll('<', '&lt;')}</span><span class="muted small">${item.hint}</span></button>`,
    )
    .join('');
  el.quickResults.hidden = false;
  el.quickResults._matches = matches;
}

function runQuick(index = 0) {
  const matches = el.quickResults?._matches || [];
  const item = matches[index];
  if (!item) return;
  el.quickResults.hidden = true;
  el.quickResults.innerHTML = '';
  if (el.quickSearch) el.quickSearch.value = '';
  item.action();
}

async function refreshOverview() {
  const o = await api('/api/overview');
  handleOverview(o);
  void loadAccountMap();
  return o;
}

async function refreshJobs() {
  const data = await api('/api/jobs');
  state.jobs = data;
  views.runs.onJobs(data);
  return data;
}

// ---------------------------------------------------------------------------
// Acciones globales
// ---------------------------------------------------------------------------

async function runJob(mode) {
  let title = 'Ejecutar el bot en modo real';
  let message =
    'Se jugarán combates reales en el sitio con las cuentas activas y se aplicarán las estrategias de subida de nivel configuradas. ¿Continuar?';
  let confirmLabel = 'Ejecutar real';
  let danger = true;
  let iconName = 'play';
  if (mode === 'dry-run') {
    title = 'Lanzar una simulación';
    message = 'El bot recorrerá el proceso completo sin jugar combates reales ni aplicar mejoras. ¿Continuar?';
    confirmLabel = 'Simular';
    danger = false;
    iconName = 'flask';
  } else if (mode === 'scheduled') {
    title = 'Lanzar la ejecución programada';
    message = 'Ejecuta el mismo flujo que el horario automático. Si el modo real está activo, jugará combates reales. ¿Continuar?';
    confirmLabel = 'Ejecutar programada';
    iconName = 'calendar';
  }
  const ok = await confirmDialog({ title, message, confirmLabel, danger, iconName });
  if (!ok) return;
  try {
    const res = await api('/api/run', { method: 'POST', body: { mode, confirm: true } });
    toast(res.queued ? 'Trabajo encolado: se ejecutará cuando el bot esté libre.' : 'Trabajo iniciado.', 'success');
    await refreshJobs().catch(() => undefined);
    refreshOverview().catch(() => undefined);
  } catch (err) {
    toast(err.message || 'No se pudo lanzar la ejecución.', 'error');
    if (err.status === 409) refreshOverview().catch(() => undefined);
  }
}

function closeDrawer() {
  el.sidebar.classList.remove('open');
  el.backdrop.hidden = true;
  el.menuBtn.setAttribute('aria-expanded', 'false');
}

function openDrawer() {
  el.sidebar.classList.add('open');
  el.backdrop.hidden = false;
  el.menuBtn.setAttribute('aria-expanded', 'true');
  el.sidebarClose.focus({ preventScroll: true });
}

function switchTab(tab) {
  if (!TABS[tab]) return;
  if (!isTabVisible(tab, state.uiMode)) {
    void promptAdvancedRoute(tab);
    return;
  }
  state.tab = tab;
  closeDrawer();
  for (const item of el.navItems) {
    const active = item.getAttribute('data-tab') === tab;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  for (const [name, section] of Object.entries(el.sections)) {
    section.hidden = name !== tab;
  }
  el.pageTitle.textContent = tabLabel(tab, state.uiMode);
  el.pageSubtitle.textContent = TABS[tab].subtitle;
  el.pageSubtitle.title = TABS[tab].subtitle;
  document.title = `${tabLabel(tab, state.uiMode)} · La Bruta`;
  try {
    if (window.location.hash !== `#${tab}`) history.pushState({ tab }, '', `#${tab}`);
  } catch {
    // Sin historial disponible.
  }
  views[tab].show();
  const main = document.getElementById('main-content');
  if (main) main.scrollTop = 0;
  window.scrollTo({ top: 0, behavior: 'auto' });
}

async function manualRefresh() {
  el.refreshBtn.disabled = true;
  try {
    await refreshOverview();
    views[state.tab].show();
  } catch (err) {
    if (err.status !== 401) toast(err.message || 'No se pudieron actualizar los datos.', 'error');
  } finally {
    el.refreshBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Reloj de «hace X» para trabajos activos
// ---------------------------------------------------------------------------

function ageText(seconds) {
  if (seconds < 5) return 'ahora mismo';
  if (seconds < 60) return `hace ${seconds} s`;
  if (seconds < 3600) return `hace ${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `hace ${Math.floor(seconds / 3600)} h`;
  return `hace ${Math.floor(seconds / 86400)} d`;
}

function updateLastUpdated() {
  if (!el.lastUpdated) return;
  if (!state.lastOverviewAt) {
    el.lastUpdated.textContent = '';
    return;
  }
  const seconds = Math.max(0, Math.round((Date.now() - state.lastOverviewAt) / 1000));
  el.lastUpdated.textContent = `Actualizado ${ageText(seconds)}`;
}

/** Actualiza las insignias de frescura («Leído hace X») sin recargar la vista. */
function updateFreshBadges() {
  for (const node of document.querySelectorAll('[data-fresh-ts]')) {
    const ts = Date.parse(node.getAttribute('data-fresh-ts') || '');
    const ttl = Number(node.getAttribute('data-fresh-ttl') || '600');
    if (node.hasAttribute('data-fresh-syncing')) continue;
    if (Number.isNaN(ts)) {
      node.textContent = 'Sin leer todavía';
      node.dataset.freshState = 'unknown';
      continue;
    }
    const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
    const stale = seconds > Math.max(0, ttl);
    node.dataset.freshState = stale ? 'stale' : 'fresh';
    const prefix = node.getAttribute('data-fresh-prefix') || 'Leído';
    node.textContent = `${prefix} ${ageText(seconds)}${stale ? ' · obsoleto' : ' · al día'}`;
  }
}

function startTicker() {
  setInterval(() => {
    for (const node of document.querySelectorAll('[data-since]')) {
      const since = Date.parse(node.getAttribute('data-since') || '');
      if (Number.isNaN(since)) continue;
      const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
      node.textContent = fmtSeconds(seconds);
    }
    updateLastUpdated();
    updateFreshBadges();
  }, 1000);
}

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

function wireStatic() {
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('[data-goto-tab]') : null;
    if (!link) return;
    const tab = link.getAttribute('data-goto-tab');
    if (tab && TABS[tab]) ctx.navigate(tab);
  });
  el.themeBtn.addEventListener('click', toggleTheme);
  el.refreshBtn.addEventListener('click', () => {
    void manualRefresh();
  });
  el.logoutBtn.addEventListener('click', () => {
    void logout();
  });
  el.onboardingBtn.addEventListener('click', () => {
    closeDrawer();
    openOnboarding(ctx);
  });
  if (el.modeToggle) {
    el.modeToggle.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-mode]');
      if (!btn) return;
      const mode = btn.getAttribute('data-mode');
      if (normalizeMode(mode) === state.uiMode) return;
      void setUiMode(mode);
    });
  }
  el.menuBtn.addEventListener('click', openDrawer);
  el.sidebarClose.addEventListener('click', closeDrawer);
  el.backdrop.addEventListener('click', closeDrawer);
  if (el.sidebarToggle) {
    el.sidebarToggle.addEventListener('click', () => setSidebarCollapsed(!ctx.isSidebarCollapsed()));
  }
  if (el.runNowBtn && el.runMenu) {
    const closeMenu = () => {
      el.runMenu.hidden = true;
      el.runNowBtn.setAttribute('aria-expanded', 'false');
    };
    const openMenu = () => {
      el.runMenu.hidden = false;
      el.runNowBtn.setAttribute('aria-expanded', 'true');
      el.runMenu.querySelector('.menu-item')?.focus({ preventScroll: true });
    };
    el.runNowBtn.addEventListener('click', () => (el.runMenu.hidden ? openMenu() : closeMenu()));
    el.runMenu.addEventListener('click', (event) => {
      const item = event.target.closest('.menu-item');
      if (!item) return;
      closeMenu();
      if (item.id === 'run-now-sim') void runJob('dry-run');
      else if (item.id === 'run-now-real') void runJob('run');
      else if (item.id === 'run-now-runs') switchTab('runs');
    });
    el.runMenu.addEventListener('keydown', (event) => {
      const items = [...el.runMenu.querySelectorAll('.menu-item')];
      const index = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(index + 1) % items.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(index - 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu();
        el.runNowBtn.focus({ preventScroll: true });
      }
    });
    document.addEventListener('click', (event) => {
      if (el.runMenu.hidden) return;
      if (event.target.closest('.run-now-wrap')) return;
      closeMenu();
    });
  }
  if (el.helpBtn) {
    el.helpBtn.addEventListener('click', () => {
      void confirmDialog({
        title: 'Ayuda rápida',
        message:
          'Inicio resume si el bot necesita algo, cuándo corre y cómo fue la última ejecución. Cambia entre Normal y Avanzado en la barra superior o con Alt+M. Pulsa Ctrl+K (o Cmd+K) para buscar secciones, brutos y ajustes. En Avanzado verás «Detalles técnicos» dentro de las vistas más densas.',
        confirmLabel: 'Entendido',
        danger: false,
        iconName: 'info',
      });
    });
  }
  if (el.quickSearch) {
    el.quickSearch.addEventListener('input', () => renderQuickResults(el.quickSearch.value));
    el.quickSearch.addEventListener('focus', () => {
      if (el.quickSearch.value.trim()) renderQuickResults(el.quickSearch.value);
    });
    el.quickSearch.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        runQuick(0);
      } else if (event.key === 'Escape') {
        el.quickSearch.value = '';
        renderQuickResults('');
        el.quickSearch.blur();
      }
    });
    el.quickSearch.addEventListener('blur', () => {
      window.setTimeout(() => {
        if (el.quickResults) el.quickResults.hidden = true;
      }, 120);
    });
  }
  if (el.quickResults) {
    el.quickResults.addEventListener('mousedown', (event) => {
      const button = event.target.closest('[data-quick]');
      if (!button) return;
      event.preventDefault();
      runQuick(Number.parseInt(button.getAttribute('data-quick') || '0', 10) || 0);
    });
  }
  if (el.accountSelect) {
    el.accountSelect.addEventListener('change', () => {
      state.accountFilter = el.accountSelect.value || '';
      refreshCurrentView();
    });
  }
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      el.quickSearch?.focus();
      el.quickSearch?.select();
      return;
    }
    if (event.key === 'Escape') {
      if (el.runMenu && !el.runMenu.hidden) {
        el.runMenu.hidden = true;
        el.runNowBtn?.setAttribute('aria-expanded', 'false');
        el.runNowBtn?.focus({ preventScroll: true });
      }
      if (el.sidebar.classList.contains('open')) closeDrawer();
      if (el.quickResults && !el.quickResults.hidden) {
        el.quickResults.hidden = true;
        if (el.quickSearch) el.quickSearch.value = '';
      }
      return;
    }
    if (el.loginView.hidden === false || el.appView.hidden === true) return;
    const target = event.target;
    const typing = target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
    if (event.key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      el.quickSearch?.focus();
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key.toLowerCase() === 'm') {
        event.preventDefault();
        void setUiMode(state.uiMode === 'advanced' ? 'normal' : 'advanced');
        return;
      }
      const order = ['dashboard', 'accounts', 'brutes', 'fights', 'tournaments', 'automation', 'live', 'logs', 'system'];
      const digit = Number.parseInt(event.key, 10);
      if (Number.isFinite(digit) && digit >= 1 && digit <= order.length) {
        event.preventDefault();
        switchTab(order[digit - 1]);
        return;
      }
      const map = { b: 'brutes', t: 'tournaments', a: 'settings', s: 'system', i: 'dashboard', c: 'accounts', f: 'fights', l: 'logs' };
      const tab = map[event.key.toLowerCase()];
      if (tab && !typing) {
        event.preventDefault();
        switchTab(tab);
      }
    }
  });
  for (const item of el.navItems) {
    item.addEventListener('click', () => switchTab(item.getAttribute('data-tab')));
  }
  window.addEventListener('popstate', () => {
    const tab = window.location.hash.replace(/^#/, '').split('/')[0];
    if (TABS[tab] && tab !== state.tab && state.session) switchTab(tab);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.session) refreshOverview().catch(() => undefined);
  });
}

// CSP estricta: los anchos dinámicos llegan como data-width y se aplican por CSSOM
// (la asignación a element.style no es un atributo style inline y no la bloquea style-src).
function hydrateDataWidths(root) {
  if (!root || root.nodeType !== 1) return;
  const nodes = root.matches('[data-width]') ? [root, ...root.querySelectorAll('[data-width]')] : [...root.querySelectorAll('[data-width]')];
  for (const node of nodes) {
    const width = node.getAttribute('data-width');
    if (width) node.style.width = width;
    node.removeAttribute('data-width');
  }
}

function installDataWidthHydrator() {
  hydrateDataWidths(document.body);
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) hydrateDataWidths(node);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

async function boot() {
  installDataWidthHydrator();
  applyTheme(currentTheme());
  applyI18n();
  setSidebarCollapsed(readSidebarCollapsed());
  applyMode(state.uiMode, { persistLocal: false });
  wireStatic();
  wireLogin();
  startTicker();
  try {
    const session = await api('/api/auth/session');
    if (session && session.authenticated) {
      await enterApp(session);
    } else {
      showLogin();
    }
  } catch (err) {
    showLogin(
      err && err.message ? `${err.message} Comprueba que el panel esté iniciado.` : 'No se pudo conectar con el servidor del panel.',
    );
  }
}

void boot();
