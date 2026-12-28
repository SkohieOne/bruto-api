// Vista Registros: log estructurado del bot (/api/logs) con filtros por nivel y
// evento, tabla ordenable/paginada, exportación CSV/JSON y actualización por SSE.

import { api } from '../api.js';
import { badge, createTable, esc, exportRows, fmtTime, icon, skeletonTable, toast } from '../ui.js';

function levelTone(level) {
  return level === 'error' ? 'danger' : level === 'warn' ? 'warning' : level === 'info' ? 'info' : 'neutral';
}

function summarize(entry) {
  const d = entry.data && typeof entry.data === 'object' ? entry.data : null;
  if (!d) return '—';
  if (typeof d.message === 'string' && d.message.trim()) return d.message;
  if (typeof d.error === 'string' && d.error.trim()) return `error: ${d.error}`;
  try {
    return Object.entries(d)
      .slice(0, 5)
      .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      .join(' · ');
  } catch {
    return '—';
  }
}

export function createLogsView(ctx) {
  const el = document.getElementById('tab-logs');
  let initialized = false;
  let table = null;
  let last = null;
  let loading = false;

  function init() {
    el.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div><h2>Registros del bot</h2><p class="muted small">Log estructurado (<code>logs/mybrute-bot.log</code>, sin secretos). Se actualiza por SSE.</p></div>
          <div class="action-row">
            <button type="button" class="btn btn-ghost btn-sm" id="logsx-csv">${icon('download', 14)}<span>CSV</span></button>
            <button type="button" class="btn btn-ghost btn-sm" id="logsx-json">${icon('download', 14)}<span>JSON</span></button>
            <button type="button" class="btn btn-secondary btn-sm" id="logsx-refresh">${icon('refresh', 14)}<span>Actualizar</span></button>
          </div>
        </div>
        <div class="filters row u-mb-12">
          <label class="field"><span>Nivel</span><select id="logsx-level"><option value="">Todos</option><option value="debug">debug</option><option value="info">info</option><option value="warn">warn</option><option value="error">error</option></select></label>
          <label class="field"><span>Evento</span><select id="logsx-event"><option value="">Todos</option></select></label>
        </div>
        <div id="logsx-table" aria-live="polite">${skeletonTable(8)}</div>
      </div>`;

    table = createTable(el.querySelector('#logsx-table'), {
      rows: [],
      pageSize: 15,
      searchPlaceholder: 'Buscar texto, bruto, error…',
      emptyText: 'Todavía no hay registros del bot.',
      emptyHint: 'Se crean al lanzar una ejecución o una simulación.',
      searchValue: (e) => `${e.msg || ''} ${e.level || ''} ${e.data ? JSON.stringify(e.data) : ''}`,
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
            return `<span class="muted small has-wrap" title="${esc(full.slice(0, 600))}">${esc(summarize(e))}</span>`;
          },
        },
      ],
    });

    el.addEventListener('change', (event) => {
      const id = event.target?.id;
      if (id === 'logsx-level' || id === 'logsx-event') apply();
    });
    el.addEventListener('click', (event) => {
      const target = event.target.closest('button');
      if (!target) return;
      if (target.id === 'logsx-refresh') return void load();
      if (target.id === 'logsx-csv' || target.id === 'logsx-json') {
        const rows = table ? table.rows() : [];
        if (!rows.length) {
          toast('No hay registros que exportar.', 'info');
          return;
        }
        exportRows({
          filename: `registros-${new Date().toISOString().slice(0, 10)}`,
          format: target.id === 'logsx-json' ? 'json' : 'csv',
          rows,
          columns: [
            { label: 'Hora', value: (e) => e.ts || '' },
            { label: 'Nivel', value: (e) => e.level || '' },
            { label: 'Evento', value: (e) => e.msg || '' },
            { label: 'Bruto', value: (e) => (e.data && e.data.brute) || '' },
            { label: 'Detalle', value: (e) => summarize(e) },
          ],
        });
        toast('Registros exportados.', 'success');
      }
    });
    initialized = true;
  }

  function apply() {
    const data = last || ctx.getLogs();
    if (!data || !table) return;
    const level = el.querySelector('#logsx-level')?.value || '';
    const eventName = el.querySelector('#logsx-event')?.value || '';
    const entries = (data.entries || []).filter((e) => (!level || e.level === level) && (!eventName || e.msg === eventName));
    table.update(entries);
    const eventSel = el.querySelector('#logsx-event');
    if (eventSel) {
      const current = eventSel.value;
      const events = data.events || [];
      eventSel.innerHTML = `<option value="">Todos</option>${events.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
      eventSel.value = events.includes(current) ? current : '';
    }
  }

  async function load() {
    if (!initialized || loading) return;
    loading = true;
    try {
      last = await api('/api/logs?limit=300');
      apply();
    } catch (err) {
      if (err && err.status !== 401) toast(err.message || 'No se pudieron cargar los registros.', 'error');
    } finally {
      loading = false;
    }
  }

  return {
    show() {
      if (!initialized) init();
      void load();
    },
    onLogs(data) {
      last = data;
      if (initialized && !el.hidden) apply();
    },
  };
}
