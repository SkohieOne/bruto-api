// Vista Sistema: salud del sistema, seguridad de la sesión, backups y auditoría.

import { api, setCsrfToken } from '../api.js';
import {
  badge,
  confirmDialog,
  createTable,
  esc,
  fmtBytes,
  fmtDate,
  fmtDurationMs,
  fmtRelative,
  fmtSeconds,
  fmtTime,
  icon,
  sessionBadge,
  setupAccordions,
  showTokenModal,
  skeleton,
  skeletonCards,
  skeletonTable,
  toast,
} from '../ui.js';

function accordionSection({ id, title, desc, open = false, badgeHtml = '', body = '' }) {
  const toggleId = `${id}-toggle`;
  const panelId = `${id}-panel`;
  return `<section class="card density-section" aria-labelledby="${toggleId}">
    <h2 class="density-heading">
      <button type="button" class="density-toggle" id="${toggleId}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${panelId}" data-accordion-toggle>
        <span class="density-toggle-main">
          <span class="density-toggle-title">${esc(title)}${badgeHtml ? ` ${badgeHtml}` : ''}</span>
          <span class="density-toggle-desc">${esc(desc)}</span>
        </span>
        <span class="density-toggle-icon" aria-hidden="true">${icon('chevron-right', 16)}</span>
      </button>
    </h2>
    <div class="density-panel" id="${panelId}" role="region" aria-labelledby="${toggleId}"${open ? '' : ' hidden'}>
      ${body}
    </div>
  </section>`;
}

const AUDIT_RESULT_META = {
  ok: ['Correcto', 'success'],
  denied: ['Denegado', 'warning'],
  error: ['Error', 'danger'],
};

const AUDIT_ACTION_LABEL = {
  'auth.login': 'Inicio de sesión',
  'auth.logout': 'Cierre de sesión',
  'auth.rotate_token': 'Rotación de token',
  'auth.csrf': 'CSRF rechazado',
  'account.create': 'Cuenta creada',
  'account.delete': 'Cuenta eliminada',
  'account.update': 'Cuenta actualizada',
  'account.sync': 'Sincronización',
  'account.login.start': 'Login guiado iniciado',
  'account.login.stop': 'Login guiado cancelado',
  'account.login.result': 'Login guiado terminado',
  'brute.update': 'Bruto actualizado',
  'brute.levelup.list': 'Opciones LEVEL UP',
  'brute.levelup.choose': 'Mejora elegida',
  'job.start': 'Ejecución lanzada',
  'job.retry': 'Reintento',
  'job.cancel': 'Trabajo cancelado',
  'config.update': 'Configuración',
  'scheduler.apply': 'Scheduler',
  'webhook.test': 'Prueba de webhook',
  'backup.create': 'Backup',
};

function auditResultBadge(result) {
  const meta = AUDIT_RESULT_META[result] || [result || '—', 'neutral'];
  return badge(meta[0], meta[1]);
}

function timerSummary(timer, fallback = 'No disponible') {
  if (!timer) return fallback;
  if (timer.available === false) return 'systemd no disponible';
  if (timer.skipped) return 'Control desactivado en este entorno';
  if (!timer.installed) return 'No instalado';
  const parts = [];
  parts.push(timer.enabled ? 'habilitado' : 'deshabilitado');
  if (timer.active) parts.push('activo');
  if (timer.nextRun) parts.push(`próxima: ${fmtDate(timer.nextRun)}`);
  return parts.join(' · ');
}

export function createSystemView(ctx) {
  const el = document.getElementById('tab-system');
  let initialized = false;
  let health = null;
  let backups = null;
  let backupsMeta = null;
  let auditTable = null;
  let auditAction = '';
  let loading = false;

  function init() {
    el.innerHTML = `
      <section class="card density-summary" id="system-summary" aria-labelledby="system-summary-title">
        <div class="density-summary-main">
          <div class="hero-status">
            <span class="status-dot dot-idle" id="system-summary-dot" aria-hidden="true"></span>
            <h2 id="system-summary-title">Cargando estado…</h2>
          </div>
          <p class="muted" id="system-summary-text">Comprobando servicio, memoria, disco y bloqueo…</p>
          <div class="hero-meta" id="system-summary-meta"></div>
        </div>
        <div class="density-summary-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="health-refresh">${icon('refresh', 14)}<span>Actualizar</span></button>
        </div>
      </section>

      <div class="density-sections" id="system-sections">
        ${accordionSection({
          id: 'system-sec-health',
          title: 'Salud y servicio',
          desc: 'Estado del servicio, memoria, disco, bloqueo y actividad.',
          open: true,
          body: `<div id="health-root" class="health-grid">${skeletonCards(4)}</div>`,
        })}

        ${accordionSection({
          id: 'system-sec-data',
          title: 'Cuentas y archivos',
          desc: 'Sesión de cada cuenta y tamaño de los archivos de datos.',
          body: '<div id="health-extra"></div>',
        })}

        ${accordionSection({
          id: 'system-sec-security',
          title: 'Seguridad de la sesión',
          desc: 'Cookie, CSRF, conexión y protección del acceso.',
          body: `<div id="security-info" class="kv-list">${skeleton(4)}</div>
            <div class="density-actions"><button type="button" class="btn btn-secondary btn-sm" id="open-onboarding">${icon('sparkles', 15)}<span>Abrir asistente</span></button></div>`,
        })}

        ${accordionSection({
          id: 'system-sec-backups',
          title: 'Copias de seguridad',
          desc: 'Copias disponibles, retención y creación bajo demanda.',
          body: `<div class="density-actions"><button type="button" class="btn btn-primary btn-sm" id="backup-now">${icon('download', 15)}<span>Crear backup</span></button></div>
            <div id="backups-root">${skeletonTable(3)}</div>`,
        })}

        ${accordionSection({
          id: 'system-sec-audit',
          title: 'Auditoría de acciones',
          desc: 'Quién, cuándo y qué; nunca guarda tokens ni contraseñas.',
          body: `<label class="field density-filter"><span>Filtrar por acción</span><select id="audit-action"><option value="">Todas las acciones</option></select></label>
            <div id="audit-table">${skeletonTable(5)}</div>`,
        })}

        ${accordionSection({
          id: 'system-sec-risk',
          title: 'Acciones de riesgo',
          desc: 'Rotar el token cierra las demás sesiones y muestra el token nuevo una sola vez.',
          badgeHtml: badge('Riesgo: confirmación', 'warning', 'alert'),
          body: `<div class="density-risk">
              <p class="muted small">El token actual dejará de funcionar y se cerrarán las demás sesiones del panel.</p>
              <button type="button" class="btn btn-danger" id="rotate-token-btn">${icon('key', 16)}<span>Rotar token de administración</span></button>
            </div>`,
        })}
      </div>`;

    setupAccordions(el);

    auditTable = createTable(el.querySelector('#audit-table'), {
      rows: [],
      pageSize: 10,
      searchPlaceholder: 'Buscar por actor, objetivo, detalle…',
      emptyText: 'Sin registros de auditoría.',
      emptyHint: 'Las acciones del panel (login, ejecuciones, cambios…) aparecerán aquí.',
      searchValue: (entry) =>
        `${entry.actor} ${entry.ip} ${entry.action} ${AUDIT_ACTION_LABEL[entry.action] || ''} ${entry.target || ''} ${entry.detail || ''} ${entry.result}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        {
          key: 'fecha',
          label: 'Cuándo',
          sortValue: (entry) => entry.ts,
          render: (entry) =>
            `<span class="nowrap">${esc(fmtDate(entry.ts))}</span><div class="muted small">${esc(fmtRelative(entry.ts))}</div>`,
        },
        {
          key: 'actor',
          label: 'Quién',
          sortValue: (entry) => entry.actor,
          render: (entry) => `<span class="mono">${esc(entry.actor)}</span><div class="muted small mono">${esc(entry.ip)}</div>`,
        },
        {
          key: 'accion',
          label: 'Acción',
          sortValue: (entry) => entry.action,
          render: (entry) =>
            `<span class="td-strong">${esc(AUDIT_ACTION_LABEL[entry.action] || entry.action)}</span><div class="muted small mono">${esc(entry.action)}</div>`,
        },
        {
          key: 'objetivo',
          label: 'Objetivo',
          sortValue: (entry) => entry.target || '',
          render: (entry) => (entry.target ? `<span class="mono has-wrap">${esc(entry.target)}</span>` : '<span class="muted">—</span>'),
        },
        { key: 'resultado', label: 'Resultado', sortValue: (entry) => entry.result, render: (entry) => auditResultBadge(entry.result) },
        {
          key: 'detalle',
          label: 'Detalle',
          sortable: false,
          render: (entry) => `<span class="muted small has-wrap">${esc(entry.detail || '—')}</span>`,
        },
      ],
    });

    el.addEventListener('click', async (event) => {
      const target = event.target.closest('button');
      if (!target || target.disabled) return;
      if (target.id === 'health-refresh') return loadAll(true);
      if (target.id === 'backup-now') return createBackup(target);
      if (target.id === 'rotate-token-btn') return rotateToken();
      if (target.id === 'open-onboarding') return ctx.openOnboarding();
    });
    el.querySelector('#audit-action').addEventListener('change', (event) => {
      auditAction = event.target.value;
      loadAudit().catch(() => undefined);
    });
    initialized = true;
  }

  // -------------------------------------------------------------------------
  // Salud
  // -------------------------------------------------------------------------

  function pctTone(pct) {
    if (pct >= 90) return 'tone-red';
    if (pct >= 75) return 'tone-amber';
    return 'tone-green';
  }

  function renderHealth(h) {
    const root = el.querySelector('#health-root');
    const extra = el.querySelector('#health-extra');
    if (!root || !extra) return;
    const memTone = pctTone(h.memory.usedPct);
    const diskTone = pctTone(h.disk.usedPct);
    const lock = h.lock || {};
    const lockLabel = lock.active ? 'Activo' : lock.stale ? 'Huérfano' : 'Libre';
    const lockTone = lock.active ? 'tone-red' : lock.stale ? 'tone-amber' : 'tone-green';
    const sched = h.scheduler || {};
    const timerTone = sched.userTimer && sched.userTimer.active ? 'tone-green' : sched.linger === false ? 'tone-amber' : '';
    const items = [
      {
        title: 'Servicio',
        iconName: 'system',
        value: `v${h.version}`,
        sub: `PID ${h.pid} · Node ${h.node} · ${h.platform}<br>Activo desde hace ${esc(fmtSeconds(h.uptimeSeconds))}`,
      },
      {
        title: 'Memoria RAM',
        iconName: 'ram',
        value: `${h.memory.usedPct} %`,
        bar: `<div class="progress ${memTone}" role="img" aria-label="Memoria usada: ${h.memory.usedPct} %"><span data-width="${Math.min(100, h.memory.usedPct)}%"></span></div>`,
        sub: `${esc(fmtBytes(h.memory.totalBytes - h.memory.freeBytes))} usados de ${esc(fmtBytes(h.memory.totalBytes))} · proceso ${esc(fmtBytes(h.memory.processRssBytes))}`,
      },
      {
        title: 'Disco',
        iconName: 'disk',
        value: `${h.disk.usedPct} %`,
        bar: `<div class="progress ${diskTone}" role="img" aria-label="Disco usado: ${h.disk.usedPct} %"><span data-width="${Math.min(100, h.disk.usedPct)}%"></span></div>`,
        sub: `${esc(fmtBytes(h.disk.freeBytes))} libres de ${esc(fmtBytes(h.disk.totalBytes))} en <code>${esc(h.disk.path)}</code>`,
      },
      {
        title: 'Lock del bot',
        iconName: lock.active ? 'lock' : 'unlock',
        value: lockLabel,
        bar: `<div class="progress ${lockTone}"><span data-width="${lock.active ? 100 : lock.stale ? 50 : 0}%"></span></div>`,
        sub: lock.active
          ? `pid ${lock.pid ?? '?'} · desde ${esc(fmtDate(lock.startedAt))}`
          : lock.stale
            ? `restos de pid ${lock.pid ?? '?'}; se limpiará al lanzar el bot`
            : 'Ningún proceso del bot en curso',
      },
      {
        title: 'Trabajo en curso',
        iconName: 'runs',
        value: h.job && h.job.active ? h.job.active.kind || 'activo' : 'Ninguno',
        sub:
          h.job && h.job.active
            ? `ID <span class="mono">${esc(h.job.active.id)}</span> · desde ${esc(fmtTime(h.job.active.startedAt))}<br>${h.job.queued} en cola`
            : `${h.job ? h.job.queued : 0} trabajo(s) en cola`,
      },
      {
        title: 'Sesiones del panel',
        iconName: 'shield',
        value: `${h.sessions.active} activa(s)`,
        sub: h.login
          ? `Login guiado en curso: cuenta <strong>${esc(h.login.accountId)}</strong> (${esc(h.login.state)})`
          : 'Sin login guiado abierto',
      },
      {
        title: 'Scheduler',
        iconName: 'calendar',
        value:
          sched.userTimer && sched.userTimer.active
            ? 'Timer activo'
            : sched.schedule && sched.schedule.enabled
              ? 'Timer inactivo'
              : 'Desactivado',
        bar: `<div class="progress ${timerTone}"><span data-width="${sched.userTimer && sched.userTimer.active ? 100 : sched.schedule && sched.schedule.enabled ? 35 : 0}%"></span></div>`,
        sub:
          sched.mode === 'internal'
            ? `Scheduler interno: ${esc(timerSummary(sched.userTimer))}`
            : `Usuario: ${esc(timerSummary(sched.userTimer))}<br>Sistema: ${esc(timerSummary(sched.systemTimer))}${sched.linger === false ? ' - <strong>linger desactivado</strong>' : ''}`,
      },
      {
        title: 'Copias de seguridad',
        iconName: 'download',
        value: `${h.backupsCount} copia(s)`,
        sub: h.lastBackup
          ? `Última: ${esc(fmtDate(h.lastBackup.createdAt))} (${esc(fmtRelative(h.lastBackup.createdAt))})`
          : 'Todavía no hay backups',
      },
    ];
    const healthCard = (item) => `<div class="health-item">
          <div class="health-head">${icon(item.iconName, 16)}<span>${esc(item.title)}</span></div>
          <div class="health-value">${esc(item.value)}</div>
          ${item.bar || ''}
          <div class="health-sub">${item.sub}</div>
        </div>`;
    root.className = 'health-grid';
    root.innerHTML = `<h3 class="density-subtitle density-span">Servicio</h3>${items.slice(0, 4).map(healthCard).join('')}<h3 class="density-subtitle density-span">Actividad</h3>${items.slice(4).map(healthCard).join('')}`;
    updateSystemSummary();

    const accounts = h.accounts || [];
    const files = h.dataFiles || [];
    extra.innerHTML = `<div class="grid-2">
      <div class="card">
        <div class="card-head"><div><h2>Cuentas del juego</h2><p class="muted small">Sesión, última comprobación y sincronización</p></div></div>
        <div class="kv-list">
          ${
            accounts.length === 0
              ? '<div class="empty">' + icon('accounts', 24) + '<p>Sin cuentas configuradas.</p></div>'
              : accounts
                  .map(
                    (account) => `<div class="kv">
                      <span><strong>${esc(account.label)}</strong> <span class="mono">${esc(account.id)}</span>${account.excluded ? ` ${badge('Excluida', 'neutral')}` : ''}</span>
                      <span class="row u-gap-8">${sessionBadge({ state: account.state })}<span class="muted small">${account.checkedAt ? esc(fmtRelative(account.checkedAt)) : 'sin comprobar'} · sync ${account.lastSyncAt ? esc(fmtRelative(account.lastSyncAt)) : 'nunca'}</span></span>
                    </div>`,
                  )
                  .join('')
          }
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>Archivos de datos</h2><p class="muted small">Tamaño y última modificación</p></div></div>
        <div class="kv-list">
          ${files
            .map(
              (file) => `<div class="kv">
                <span class="mono">${esc(file.name)}</span>
                <span class="row u-gap-8">${file.exists ? `<span class="small">${esc(fmtBytes(file.bytes))}</span><span class="muted small">${esc(fmtRelative(file.updatedAt))}</span>` : badge('No existe', 'neutral')}</span>
              </div>`,
            )
            .join('')}
        </div>
      </div>
    </div>`;
  }

  function renderSecurity() {
    const wrap = el.querySelector('#security-info');
    if (!wrap) return;
    const session = ctx.getSession() || {};
    const h = health;
    const httpsOn = window.location.protocol === 'https:';
    const rows = [
      ['Sesión del panel', 'Cookie HttpOnly + SameSite=Strict (sin token en JavaScript)'],
      ['Expira', session.expiresAt ? `${esc(fmtDate(session.expiresAt))} (${esc(fmtRelative(session.expiresAt))})` : '—'],
      ['Duración', session.remember ? '30 días («Recordarme»)' : 'Sesión de navegador · máx. 12 h'],
      ['Actor', session.actor ? `<span class="mono">${esc(session.actor)}</span>` : '—'],
      ['CSRF', 'Token por sesión en cabecera X-CSRF-Token'],
      ['Conexión actual', httpsOn ? 'HTTPS' : 'HTTP local (túnel SSH o proxy inverso)'],
      ['Proxy / TLS', h ? `TLS nativo: ${h.serverTls ? 'sí' : 'no'} · trust proxy: ${h.serverTrustProxy ? 'sí' : 'no'}` : '—'],
      ['Bloqueo por intentos', '5 fallos por IP → 15 minutos'],
    ];
    const rowHtml = ([k, v]) => `<div class="kv"><span>${esc(k)}</span><span class="small">${v}</span></div>`;
    wrap.innerHTML = `<h3 class="density-subtitle density-subtitle-inline">Sesión</h3>${rows.slice(0, 4).map(rowHtml).join('')}<h3 class="density-subtitle density-subtitle-inline">Protección</h3>${rows.slice(4).map(rowHtml).join('')}`;
  }

  function updateSystemSummary() {
    const title = el.querySelector('#system-summary-title');
    const text = el.querySelector('#system-summary-text');
    const meta = el.querySelector('#system-summary-meta');
    const dot = el.querySelector('#system-summary-dot');
    if (!title || !text || !meta || !health) return;
    const mem = health.memory?.usedPct ?? 0;
    const disk = health.disk?.usedPct ?? 0;
    const lock = health.lock || {};
    const lockLabel = lock.active ? 'Activo' : lock.stale ? 'Huérfano' : 'Libre';
    const alert = mem >= 90 || disk >= 90 || lock.active;
    const warn = mem >= 75 || disk >= 75 || lock.stale;
    title.textContent = alert ? 'Atención requerida' : warn ? 'Revisa el sistema' : 'Sistema estable';
    if (dot) dot.className = `status-dot dot-${alert ? 'red' : warn ? 'amber' : 'green'}`;
    text.textContent = alert
      ? 'Memoria o disco al límite, o hay un proceso del bot en curso. Revisa los datos clave.'
      : warn
        ? 'Algún indicador supera el 75 % o hay restos de un proceso. Revisa los datos clave.'
        : 'Servicio operativo, memoria y disco con margen y lock libre.';
    meta.innerHTML = [
      badge(`RAM ${mem} %`, mem >= 90 ? 'danger' : mem >= 75 ? 'warning' : 'success', 'ram'),
      badge(`Disco ${disk} %`, disk >= 90 ? 'danger' : disk >= 75 ? 'warning' : 'success', 'disk'),
      badge(`Lock: ${lockLabel}`, lock.active ? 'danger' : lock.stale ? 'warning' : 'success', 'lock'),
    ].join('');
  }

  function renderBackups() {
    const wrap = el.querySelector('#backups-root');
    if (!wrap) return;
    const list = backups || [];
    if (list.length === 0) {
      wrap.innerHTML = `<div class="empty">${icon('download', 26)}<p>Todavía no hay copias de seguridad.</p><p class="muted small">Pulsa «Crear backup» o activa el timer diario <code>labruta-backup.timer</code>.</p></div>`;
      return;
    }
    wrap.innerHTML = `<div class="backup-list">${list
      .slice(0, 8)
      .map(
        (b) => `<div class="kv">
          <span><strong class="mono">${esc(b.name)}</strong><div class="muted small">${esc(fmtDate(b.createdAt))} · ${(b.files || []).length} archivo(s)</div></span>
          <span class="row u-gap-8">${badge(fmtBytes(b.totalBytes), 'neutral')}</span>
        </div>`,
      )
      .join('')}</div>
    <p class="muted small u-mt-10">Retención: se conservan las últimas <strong>${esc(backupsMeta?.retention ?? '—')}</strong> copias. ${esc(backupsMeta?.scheduleHint || '')}</p>`;
    const sec = el.querySelector('#security-info');
    void sec;
  }

  // -------------------------------------------------------------------------
  // Carga
  // -------------------------------------------------------------------------

  async function loadHealth() {
    health = await api('/api/system/health');
    const overview = ctx.getOverview();
    if (overview?.server) {
      health.serverTls = overview.server.tls;
      health.serverTrustProxy = overview.server.trustProxy;
    }
    renderHealth(health);
    renderSecurity();
  }

  async function loadBackups() {
    const res = await api('/api/backups');
    backups = res.backups || [];
    backupsMeta = res;
    renderBackups();
  }

  async function loadAudit() {
    const params = new URLSearchParams({ limit: '200' });
    if (auditAction) params.set('action', auditAction);
    const res = await api(`/api/audit?${params.toString()}`);
    const select = el.querySelector('#audit-action');
    const current = auditAction;
    const actions = res.actions || [];
    select.innerHTML = `<option value="">Todas las acciones</option>${actions.map((a) => `<option value="${esc(a)}">${esc(AUDIT_ACTION_LABEL[a] || a)}</option>`).join('')}`;
    select.value = actions.includes(current) ? current : '';
    if (!actions.includes(current)) auditAction = '';
    if (auditTable) auditTable.update(res.entries || []);
  }

  async function loadAll(silent = false) {
    if (loading) return;
    loading = true;
    const refreshBtn = initialized ? el.querySelector('#health-refresh') : null;
    if (refreshBtn) refreshBtn.disabled = true;
    try {
      if (!health) el.querySelector('#health-root').innerHTML = skeletonCards(4);
      await loadHealth();
      await Promise.all([loadBackups(), loadAudit()]);
      if (silent) toast('Estado actualizado.', 'success');
    } catch (err) {
      if (!health && initialized) {
        const title = el.querySelector('#system-summary-title');
        const detail = el.querySelector('#system-summary-text');
        const dot = el.querySelector('#system-summary-dot');
        if (title) title.textContent = 'No se pudo cargar el estado';
        if (detail) detail.textContent = `${err.message || 'Error al consultar la salud del sistema.'} Pulsa Actualizar para reintentar.`;
        if (dot) dot.className = 'status-dot dot-red';
      }
      if (err.status !== 401) toast(err.message || 'No se pudo cargar la salud del sistema.', 'error');
    } finally {
      loading = false;
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  async function createBackup(button) {
    button.disabled = true;
    try {
      const res = await api('/api/backup', { method: 'POST' });
      toast(`Backup encolado (${(res.job?.id || '').slice(0, 12)}…). Aparecerá en la lista al terminar.`, 'success');
      ctx.refreshOverview();
      setTimeout(() => {
        loadBackups()
          .then(() => loadHealth())
          .catch(() => undefined);
      }, 2800);
    } catch (err) {
      toast(err.message || 'No se pudo crear el backup.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function rotateToken() {
    const ok = await confirmDialog({
      title: 'Rotar el token de administración',
      message:
        'Se generará un token nuevo y se guardará en .env. El token actual deja de funcionar y se cerrarán todas las demás sesiones del panel. El token nuevo se muestra una sola vez: cópialo y actualiza tu archivo seguro o gestor de contraseñas.',
      confirmLabel: 'Rotar token',
      danger: true,
      iconName: 'key',
    });
    if (!ok) return;
    try {
      const res = await api('/api/auth/rotate-token', { method: 'POST' });
      setCsrfToken(res.csrfToken || '');
      const session = ctx.getSession();
      if (session && res.csrfToken) session.csrfToken = res.csrfToken;
      await showTokenModal(
        'Nuevo token de administración',
        res.token,
        'Guárdalo ahora: no se volverá a mostrar. El archivo «Token Panel La Bruta.txt» o tu gestor de contraseñas debe actualizarse con este valor. Las demás sesiones ya están cerradas.',
      );
      toast('Token rotado correctamente.', 'success');
      await Promise.all([loadHealth(), loadAudit()]).catch(() => undefined);
    } catch (err) {
      toast(err.message || 'No se pudo rotar el token.', 'error');
    }
  }

  return {
    skeleton() {
      el.innerHTML = `${skeletonCards(4)}${skeletonTable(6)}`;
    },
    show() {
      if (!initialized) init();
      void loadAll(false);
    },
    onOverview() {
      // La salud se refresca al entrar en la pestaña o con el botón Actualizar.
    },
  };
}

void fmtDurationMs;
