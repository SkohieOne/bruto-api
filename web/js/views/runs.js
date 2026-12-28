// Vista Ejecuciones: lanzar el bot, cola persistente con reintento y registros en vivo.

import { api } from '../api.js';
import {
  badge,
  confirmDialog,
  createTable,
  esc,
  fmtDurationMs,
  fmtRelative,
  fmtTime,
  icon,
  JOB_KIND_LABEL,
  jobBadge,
  runBadge,
  skeletonTable,
  toast,
} from '../ui.js';

function summarizeJob(job) {
  const s = job.summary && typeof job.summary === 'object' ? job.summary : null;
  if (!s) return '<span class="muted">—</span>';
  if (job.kind === 'backup') {
    const files = Array.isArray(s.files) ? s.files.length : 0;
    return `<span>${icon('download', 13)} ${files} archivo(s)${Array.isArray(s.removed) && s.removed.length ? ` · ${s.removed.length} antigua(s) eliminada(s)` : ''}</span>`;
  }
  const status = typeof s.status === 'string' ? runBadge(s.status) : '';
  const parts = [status];
  if (typeof s.fightsCompleted === 'number')
    parts.push(`<span class="mono">${s.fightsCompleted}/${s.fightsAttempted ?? s.fightsCompleted} combates</span>`);
  if (typeof s.wins === 'number' || typeof s.losses === 'number')
    parts.push(`<span class="mono">V ${s.wins ?? 0} · D ${s.losses ?? 0}</span>`);
  if (typeof s.xpGained === 'number') parts.push(`<span class="mono">+${s.xpGained} XP</span>`);
  if (typeof s.levelUpsCompleted === 'number' && s.levelUpsCompleted > 0) parts.push(badge(`${s.levelUpsCompleted} nivel`, 'accent'));
  return `<div class="row u-gap-6">${parts.join('')}</div>`;
}

function summarizeLog(entry) {
  const d = entry.data && typeof entry.data === 'object' ? entry.data : null;
  if (!d) return '—';
  if (typeof d.message === 'string' && d.message.trim()) return d.message;
  if (typeof d.error === 'string' && d.error.trim()) return `error: ${d.error}`;
  try {
    const entries = Object.entries(d).slice(0, 5);
    if (entries.length === 0) return '—';
    return entries.map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`).join(' · ');
  } catch {
    return '—';
  }
}

function levelTone(level) {
  return level === 'error' ? 'danger' : level === 'warn' ? 'warning' : level === 'info' ? 'info' : 'neutral';
}

export function createRunsView(ctx) {
  const el = document.getElementById('tab-runs');
  let initialized = false;
  let jobsTable = null;
  let logsTable = null;
  let lastJobs = null;
  let lastLogs = null;
  let autoLogs = true;

  function init() {
    el.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div><h2>Lanzar el bot</h2><p class="muted small">Un trabajo a la vez. La cola espera al lockfile del bot y guarda el historial en <code>data/jobs.json</code>.</p></div>
          <div class="hero-lock" id="runs-lock-badges"></div>
        </div>
        <div class="action-row">
          <button type="button" class="btn btn-secondary" id="action-dry">${icon('flask', 16)}<span>Simular (DRY_RUN)</span></button>
          <button type="button" class="btn btn-primary" id="action-run">${icon('play', 16)}<span>Ejecutar real</span></button>
          <button type="button" class="btn btn-secondary" id="action-scheduled">${icon('calendar', 16)}<span>Ejecución programada</span></button>
          <button type="button" class="btn btn-ghost" id="action-backup">${icon('download', 16)}<span>Crear backup</span></button>
        </div>
        <p id="action-hint" class="muted small u-mt-10" role="status"></p>
        <div id="active-job" class="pending-panel"></div>
      </div>
      <div class="card">
        <div class="card-head">
          <div><h2>Cola e historial de ejecuciones</h2><p class="muted small">Reintento controlado: máximo 2 por trabajo y solo si falló.</p></div>
          <span id="jobs-summary" class="muted small"></span>
        </div>
        <div id="jobs-table"></div>
      </div>
      <div class="card">
        <div class="card-head">
          <div><h2>Registros en vivo</h2><p class="muted small"><code>logs/mybrute-bot.log</code> · se actualizan por SSE</p></div>
          <div class="row">
            <label class="check"><input type="checkbox" id="logs-auto" checked><span>Auto</span></label>
            <button type="button" class="btn btn-secondary btn-sm" id="logs-refresh">${icon('refresh', 14)}<span>Actualizar</span></button>
          </div>
        </div>
        <div class="filters row u-mb-12">
          <label class="field"><span>Nivel</span><select id="logs-level"><option value="">Todos</option></select></label>
          <label class="field"><span>Evento</span><select id="logs-event"><option value="">Todos</option></select></label>
        </div>
        <div id="logs-table"></div>
      </div>`;

    jobsTable = createTable(el.querySelector('#jobs-table'), {
      rows: [],
      pageSize: 6,
      searchPlaceholder: 'Filtrar por tipo, estado, resumen…',
      emptyText: 'Sin ejecuciones en el historial.',
      emptyHint: 'Lanza una simulación o una ejecución real para empezar.',
      searchValue: (j) => `${JOB_KIND_LABEL[j.kind] || j.kind} ${j.status} ${j.error || ''} ${JSON.stringify(j.summary || {})}`,
      initialSort: { key: 'inicio', dir: 'desc' },
      columns: [
        {
          key: 'inicio',
          label: 'Inicio',
          sortValue: (j) => j.startedAt || j.queuedAt,
          render: (j) =>
            `<span class="nowrap">${esc(fmtTime(j.startedAt || j.queuedAt))}</span><div class="muted small">${esc(fmtRelative(j.startedAt || j.queuedAt))}${j.trigger === 'retry' ? ` · ${badge('reintento', 'neutral')}` : ''}</div>`,
        },
        {
          key: 'tipo',
          label: 'Tipo',
          sortValue: (j) => j.kind,
          render: (j) =>
            `<span class="td-strong">${esc(JOB_KIND_LABEL[j.kind] || j.kind)}</span>${j.retries ? `<div class="muted small">${j.retries} reintento(s)</div>` : ''}`,
        },
        { key: 'estado', label: 'Estado', sortValue: (j) => j.status, render: (j) => jobBadge(j) },
        {
          key: 'duracion',
          label: 'Duración',
          align: 'right',
          sortable: true,
          sortValue: (j) => j.durationMs ?? 0,
          render: (j) => `<span class="nowrap muted">${esc(fmtDurationMs(j.durationMs))}</span>`,
        },
        { key: 'resultado', label: 'Resumen', sortable: false, render: (j) => summarizeJob(j) },
        {
          key: 'acciones',
          label: 'Acciones',
          sortable: false,
          align: 'right',
          render: (j) => {
            const maxRetries = lastJobs?.maxRetries ?? 2;
            if (j.status === 'failed' && (j.retries || 0) < maxRetries) {
              return `<button type="button" class="btn btn-secondary btn-sm" data-retry="${esc(j.id)}">${icon('refresh', 13)}<span>Reintentar</span></button>`;
            }
            if (j.status === 'failed') return `<span class="muted small">Límite de reintentos</span>`;
            return '';
          },
        },
      ],
    });

    logsTable = createTable(el.querySelector('#logs-table'), {
      rows: [],
      pageSize: 15,
      searchPlaceholder: 'Buscar texto, bruto, error…',
      emptyText: 'Todavía no hay registros del bot.',
      emptyHint: 'Se crean al lanzar una ejecución o una simulación.',
      searchValue: (e) => `${e.msg} ${e.level} ${e.data ? JSON.stringify(e.data) : ''}`,
      initialSort: { key: 'hora', dir: 'desc' },
      columns: [
        {
          key: 'hora',
          label: 'Hora',
          sortValue: (e) => e.ts || '',
          render: (e) => `<span class="mono nowrap">${esc(fmtTime(e.ts))}</span>`,
        },
        { key: 'nivel', label: 'Nivel', sortValue: (e) => e.level || '', render: (e) => badge(e.level || 'info', levelTone(e.level)) },
        { key: 'evento', label: 'Evento', sortValue: (e) => e.msg || '', render: (e) => `<span class="mono">${esc(e.msg)}</span>` },
        {
          key: 'bruto',
          label: 'Bruto',
          sortValue: (e) => (e.data && typeof e.data.brute === 'string' ? e.data.brute : ''),
          render: (e) => esc(e.data && typeof e.data.brute === 'string' ? e.data.brute : '—'),
        },
        {
          key: 'detalle',
          label: 'Detalle',
          sortable: false,
          render: (e) => {
            const full = e.data ? JSON.stringify(e.data) : '';
            return `<span class="muted small has-wrap" title="${esc(full.slice(0, 600))}">${esc(summarizeLog(e))}</span>`;
          },
        },
      ],
    });

    el.addEventListener('click', async (event) => {
      const target = event.target.closest('button');
      if (!target || target.disabled) return;
      if (target.id === 'action-dry') return ctx.runJob('dry-run');
      if (target.id === 'action-run') return ctx.runJob('run');
      if (target.id === 'action-scheduled') return ctx.runJob('scheduled');
      if (target.id === 'action-backup') return createBackup(target);
      if (target.id === 'logs-refresh') return refreshLogs();
      const retryId = target.getAttribute('data-retry');
      if (retryId) {
        const ok = await confirmDialog({
          title: 'Reintentar ejecución',
          message: 'Se añadirá un nuevo trabajo a la cola con el mismo tipo. Se ejecutará cuando el bot esté libre.',
          confirmLabel: 'Reintentar',
          danger: false,
        });
        if (!ok) return;
        try {
          await api(`/api/jobs/${encodeURIComponent(retryId)}/retry`, { method: 'POST' });
          toast('Reintento encolado.', 'success');
          await refreshJobs();
          ctx.refreshOverview();
        } catch (err) {
          toast(err.message || 'No se pudo reintentar el trabajo.', 'error');
        }
      }
    });

    el.querySelector('#logs-auto').addEventListener('change', (event) => {
      autoLogs = event.target.checked;
      if (autoLogs) applyLogs();
    });
    el.querySelector('#logs-level').addEventListener('change', applyLogs);
    el.querySelector('#logs-event').addEventListener('change', applyLogs);
    initialized = true;
  }

  async function createBackup(button) {
    button.disabled = true;
    try {
      const res = await api('/api/backup', { method: 'POST' });
      toast(`Backup encolado (${res.job.id.slice(0, 12)}…).`, 'success');
      await refreshJobs();
      ctx.refreshOverview();
      setTimeout(() => {
        refreshJobs().catch(() => undefined);
      }, 2500);
    } catch (err) {
      toast(err.message || 'No se pudo crear el backup.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  function applyLogs() {
    const data = lastLogs || ctx.getLogs();
    if (!data || !logsTable) return;
    const level = el.querySelector('#logs-level')?.value || '';
    const eventName = el.querySelector('#logs-event')?.value || '';
    const entries = (data.entries || []).filter((entry) => (!level || entry.level === level) && (!eventName || entry.msg === eventName));
    logsTable.update(entries);

    const levelSel = el.querySelector('#logs-level');
    const eventSel = el.querySelector('#logs-event');
    const events = data.events || [];
    const currentEvent = eventSel.value;
    eventSel.innerHTML = `<option value="">Todos</option>${events.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
    eventSel.value = events.includes(currentEvent) ? currentEvent : '';
    for (const levelName of data.levels || ['debug', 'info', 'warn', 'error']) {
      if (![...levelSel.options].some((opt) => opt.value === levelName)) {
        const opt = document.createElement('option');
        opt.value = levelName;
        opt.textContent = levelName;
        levelSel.appendChild(opt);
      }
    }
  }

  function renderActive() {
    const data = lastJobs || ctx.getJobs();
    const overview = ctx.getOverview();
    const badges = el.querySelector('#runs-lock-badges');
    const hint = el.querySelector('#action-hint');
    const activeWrap = el.querySelector('#active-job');
    const active = data && data.active ? data.active : null;
    const lock = overview && overview.lock ? overview.lock : null;
    const busy = Boolean(active || (lock && lock.active));

    if (badges) {
      const parts = [];
      if (active) parts.push(badge('Trabajo en curso', 'info', 'play'));
      else if (lock && lock.active) parts.push(badge(`Lock activo · pid ${lock.pid ?? '?'}`, 'warning', 'lock'));
      else parts.push(badge('Bot libre', 'success', 'unlock'));
      if (data && data.pending > 0) parts.push(badge(`${data.pending} en cola`, 'neutral', 'clock'));
      badges.innerHTML = parts.join('');
    }
    for (const id of ['action-dry', 'action-run', 'action-scheduled', 'action-backup']) {
      const btn = el.querySelector(`#${id}`);
      if (btn) btn.disabled = busy;
    }
    if (hint) {
      if (active)
        hint.innerHTML = `En curso: <strong>${esc(JOB_KIND_LABEL[active.kind] || active.kind)}</strong>${active.startedAt ? ` · desde hace <span data-since="${esc(active.startedAt)}">…</span>` : ''}${data && data.pending > 0 ? ` · ${data.pending} trabajo(s) en cola` : ''}. Los botones se habilitan al terminar.`;
      else if (lock && lock.active)
        hint.textContent = `El lockfile está activo (pid ${lock.pid ?? '?'}), probablemente por una ejecución programada. Los botones se habilitan cuando termine.`;
      else hint.textContent = 'Sin ejecuciones activas. Puedes lanzar una simulación, una ejecución real o un backup.';
    }
    if (activeWrap) {
      if (active) {
        activeWrap.innerHTML = `<div class="pending-card">
          <div class="row-between">
            <div class="row"><strong>${esc(JOB_KIND_LABEL[active.kind] || active.kind)}</strong>${jobBadge(active)}</div>
            <span class="muted small">ID <span class="mono">${esc(active.id)}</span></span>
          </div>
          <div class="progress" aria-label="Ejecución en curso"><span class="progress-indeterminate"></span></div>
          <div class="muted small">Iniciado ${esc(fmtTime(active.startedAt))} (${esc(fmtRelative(active.startedAt))}). El resumen aparecerá aquí y en el historial al terminar.</div>
        </div>`;
      } else {
        activeWrap.innerHTML = '';
      }
    }
    if (jobsTable) jobsTable.update(data ? data.jobs || [] : []);
    const summary = el.querySelector('#jobs-summary');
    if (summary && data) {
      const total = (data.jobs || []).length;
      const failed = (data.jobs || []).filter((j) => j.status === 'failed').length;
      summary.textContent = `${total} trabajo(s) · ${failed} fallido(s)`;
    }
  }

  async function refreshJobs() {
    const data = await api('/api/jobs');
    lastJobs = data;
    renderActive();
    return data;
  }

  async function refreshLogs() {
    const data = await api('/api/logs?limit=500');
    lastLogs = data;
    applyLogs();
    return data;
  }

  return {
    skeleton() {
      el.innerHTML = `<div class="card">${skeletonTable(2)}</div><div class="card">${skeletonTable(5)}</div>`;
    },
    show() {
      if (!initialized) init();
      if (lastJobs) renderActive();
      refreshJobs()
        .then(() => refreshLogs())
        .catch((err) => {
          if (err.status !== 401) toast(err.message || 'No se pudieron cargar las ejecuciones.', 'error');
        });
    },
    onJobs(data) {
      lastJobs = data;
      if (initialized) renderActive();
    },
    onLogs(data) {
      lastLogs = data;
      if (initialized) applyLogs();
    },
    onOverview() {
      if (initialized) renderActive();
    },
  };
}
