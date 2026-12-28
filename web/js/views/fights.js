// Vista «Combates»: historial de repeticiones guardadas (data/fights), filtros
// por bruto, resultado y fecha, paginación y visor de reproducción Canvas 2D.
// «Seguir en directo»: al terminar un combate nuevo se refresca la lista y se
// ofrece abrirlo sin interrumpir la reproducción o vista actual.

import { api } from '../api.js';
import { createFightViewer } from '../fight-viewer.js';
import { badge, emptyState, esc, exportRows, fmtDate, icon, skeletonTable, toast } from '../ui.js';

const RESULT_LABEL = {
  win: { label: 'Victoria', tone: 'success', iconName: 'trophy' },
  loss: { label: 'Derrota', tone: 'danger', iconName: 'close' },
  unknown: { label: 'Pendiente de resultado', tone: 'neutral', iconName: 'clock' },
};

const PAGE_SIZES = [10, 20, 50];

export function createFightsView(_ctx) {
  const el = document.getElementById('tab-fights');
  let initialized = false;
  let viewer = null;
  let viewerEl = null;
  let loading = false;
  let mode = _ctx.getUiMode?.() || 'normal';
  let reloadTimer = 0;
  const filters = { brute: '', result: 'all', from: '', to: '', page: 1, pageSize: 10 };
  const state = {
    data: null,
    error: '',
    openId: null,
    viewerLoading: false,
    viewerError: '',
    follow: true,
  };

  function init() {
    el.innerHTML = `
      <div class="fights-layout">
        <section class="card fights-filters" aria-label="Filtros de combates">
          <form id="fights-filters" class="filters" autocomplete="off">
            <label class="field grow">
              <span>Bruto o rival</span>
              <input id="fights-brute" name="brute" type="search" maxlength="60" placeholder="Nombre del bruto o rival" value="${esc(filters.brute)}" />
            </label>
            <label class="field">
              <span>Resultado</span>
              <select id="fights-result" name="result">
                <option value="all"${filters.result === 'all' ? ' selected' : ''}>Todos</option>
                <option value="win"${filters.result === 'win' ? ' selected' : ''}>Victoria</option>
                <option value="loss"${filters.result === 'loss' ? ' selected' : ''}>Derrota</option>
                <option value="unknown"${filters.result === 'unknown' ? ' selected' : ''}>Pendiente de resultado</option>
              </select>
            </label>
            <label class="field">
              <span>Desde</span>
              <input id="fights-from" name="from" type="date" value="${esc(filters.from)}" />
            </label>
            <label class="field">
              <span>Hasta</span>
              <input id="fights-to" name="to" type="date" value="${esc(filters.to)}" />
            </label>
            <label class="field">
              <span>Por página</span>
              <select id="fights-pagesize" name="pageSize">
                ${PAGE_SIZES.map((size) => `<option value="${size}"${filters.pageSize === size ? ' selected' : ''}>${size}</option>`).join('')}
              </select>
            </label>
            <div class="action-row">
              <button type="submit" class="btn btn-primary btn-sm" id="fights-apply">${icon('search', 14)}<span>Aplicar</span></button>
              <button type="button" class="btn btn-ghost btn-sm" id="fights-clear">Limpiar</button>
            </div>
            <label class="check fights-follow" title="Refresca la lista y avisa al terminar un combate nuevo">
              <input type="checkbox" id="fights-follow"${state.follow ? ' checked' : ''} />
              <span>Seguir en directo</span>
            </label>
          </form>
        </section>
        <div id="fights-viewer" hidden></div>
        <section class="card" aria-label="Historial de combates" id="fights-list-card">
          <div class="card-head">
            <div>
              <h2>Combates guardados</h2>
              <p class="muted small" id="fights-retention">Repeticiones del render real. El vídeo se genera solo cuando lo pides.</p>
            </div>
            <div class="action-row">
              <button type="button" class="btn btn-ghost btn-sm fights-advanced" id="fights-export-csv">${icon('download', 14)}<span>CSV</span></button>
              <button type="button" class="btn btn-ghost btn-sm fights-advanced" id="fights-export-json">${icon('download', 14)}<span>JSON</span></button>
              <button type="button" class="btn btn-ghost btn-sm" id="fights-refresh">${icon('refresh', 14)}<span>Actualizar</span></button>
            </div>
          </div>
          <div id="fights-table" aria-live="polite"></div>
          <div id="fights-pager" class="pager"></div>
        </section>
      </div>`;
    viewerEl = document.getElementById('fights-viewer');
    viewer = createFightViewer(viewerEl);
    viewer.setOnClose(() => closeFight());
    el.addEventListener('submit', onSubmit);
    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    let debounce = 0;
    el.querySelector('#fights-brute')?.addEventListener('input', () => {
      if (debounce) clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        const input = document.getElementById('fights-brute');
        if (!input) return;
        filters.brute = input.value.trim();
        filters.page = 1;
        void load();
      }, 350);
    });
    initialized = true;
  }

  function query() {
    const params = new URLSearchParams();
    if (filters.brute) params.set('brute', filters.brute);
    if (filters.result && filters.result !== 'all') params.set('result', filters.result);
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
    params.set('page', String(filters.page));
    params.set('pageSize', String(filters.pageSize));
    return params.toString();
  }

  function readFilters() {
    const brute = document.getElementById('fights-brute');
    const result = document.getElementById('fights-result');
    const from = document.getElementById('fights-from');
    const to = document.getElementById('fights-to');
    const pageSize = document.getElementById('fights-pagesize');
    filters.brute = brute ? brute.value.trim() : '';
    filters.result = result ? result.value : 'all';
    filters.from = from ? from.value : '';
    filters.to = to ? to.value : '';
    const size = pageSize ? Number.parseInt(pageSize.value, 10) : filters.pageSize;
    filters.pageSize = PAGE_SIZES.includes(size) ? size : 10;
    if (filters.from && filters.to && filters.from > filters.to) {
      const tmp = filters.from;
      filters.from = filters.to;
      filters.to = tmp;
      if (from) from.value = filters.from;
      if (to) to.value = filters.to;
    }
  }

  async function load() {
    if (!initialized || loading) return;
    loading = true;
    state.error = '';
    if (!state.data) renderTable();
    try {
      const data = await api(`/api/fights?${query()}`);
      state.data = data;
      state.error = '';
      if (data && typeof data.pages === 'number' && filters.page > data.pages) {
        filters.page = data.pages;
        loading = false;
        return load();
      }
    } catch (err) {
      if (err && err.status === 401) {
        loading = false;
        return;
      }
      state.error = err?.message || 'No se pudieron cargar las peleas.';
    } finally {
      loading = false;
    }
    renderTable();
    renderPager();
    renderRetention();
  }

  function renderRetention() {
    const node = document.getElementById('fights-retention');
    if (!node) return;
    const retention = state.data?.retention;
    if (retention) {
      const days = retention.days === 0 ? 'sin límite de días' : `${retention.days} días`;
      node.textContent = `Repeticiones del render real · retención: ${days}, máximo ${retention.maxMb} MB.`;
    }
  }

  function renderTable() {
    const wrap = document.getElementById('fights-table');
    if (!wrap) return;
    if (state.error) {
      wrap.innerHTML = `${emptyState(state.error, 'alert', 'Reintenta con el botón «Actualizar».')}
        <div class="action-row center-row"><button type="button" class="btn btn-secondary btn-sm" id="fights-retry">${icon('refresh', 14)}<span>Reintentar</span></button></div>`;
      return;
    }
    if (!state.data) {
      wrap.innerHTML = skeletonTable(5);
      return;
    }
    const rawItems = Array.isArray(state.data.items) ? state.data.items : [];
    const allItems = rawItems.filter((fight) => !_ctx?.matchesAccount || _ctx.matchesAccount(fight.brute));
    const items = allItems;
    if (items.length === 0) {
      const filtered = filters.brute || filters.result !== 'all' || filters.from || filters.to;
      wrap.innerHTML = emptyState(
        filtered ? 'Ningún combate coincide con los filtros.' : 'Todavía no hay combates guardados.',
        'runs',
        filtered
          ? 'Prueba a quitar algún filtro o ampliar las fechas.'
          : 'Los combates se guardan al terminar y su repetición se puede ver al instante. El vídeo se genera solo cuando lo pides.',
      );
      return;
    }
    const rows = items
      .map((fight) => {
        const result = RESULT_LABEL[fight.outcome] || RESULT_LABEL.unknown;
        const active = state.openId === fight.id;
        const hasReplay = fight.hasReplay === true || (typeof fight.steps === 'number' && fight.steps > 0);
        const content = hasReplay
          ? `${badge('Repetición', 'success', 'play')} <span class="muted small" title="El vídeo se genera solo cuando lo pides">vídeo al pedir</span>`
          : `${badge('Sin repetición', 'neutral', 'video')}`;
        return `<tr data-fight-id="${esc(fight.id)}"${active ? ' class="is-active"' : ''}>
          <td class="nowrap">${esc(fmtDate(fight.date))}</td>
          <td><strong>${esc(fight.brute)}</strong>${fight.degraded ? ` ${badge('resumen', 'warning')}` : ''}</td>
          <td>${esc(fight.opponent || '—')}</td>
          <td>${badge(result.label, result.tone, result.iconName)}</td>
          <td class="nowrap">${typeof fight.xpWon === 'number' ? `+${fight.xpWon}` : '—'}</td>
          <td class="fight-content-cell">${content}</td>
          <td class="nowrap">${
            hasReplay
              ? `<button type="button" class="btn btn-secondary btn-sm" data-action="open" data-id="${esc(fight.id)}" aria-label="Ver repetición de ${esc(fight.brute)} contra ${esc(fight.opponent || 'rival')}">${icon('play', 13)}<span>Ver repetición</span></button>`
              : `<span class="muted small">—</span>`
          }</td>
        </tr>`;
      })
      .join('');
    wrap.innerHTML = `<div class="table-wrap">
      <table class="table data-table fights-table">
        <caption class="sr-only">Combates guardados con resultado y repetición disponible</caption>
        <thead><tr><th scope="col">Fecha</th><th scope="col">Bruto</th><th scope="col">Rival</th><th scope="col">Resultado</th><th scope="col">XP</th><th scope="col">Contenido</th><th scope="col" aria-label="Acciones"></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  }

  function renderPager() {
    const pager = document.getElementById('fights-pager');
    if (!pager) return;
    const data = state.data;
    if (!data || !Array.isArray(data.items) || data.total === 0) {
      pager.innerHTML = '';
      return;
    }
    const page = data.page || 1;
    const pages = data.pages || 1;
    pager.innerHTML = `
      <button type="button" class="icon-btn" data-action="page" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Página anterior">${icon('chevron-left', 16)}</button>
      <span class="muted small" id="fights-page-info">Página ${page} de ${pages} · ${data.total} pelea${data.total === 1 ? '' : 's'}</span>
      <button type="button" class="icon-btn" data-action="page" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="Página siguiente">${icon('chevron-right', 16)}</button>`;
  }

  function renderViewerShell(html) {
    if (!viewerEl) return;
    viewerEl.hidden = false;
    viewerEl.innerHTML = html;
  }

  async function openFight(id) {
    if (!initialized) init();
    if (!id) return;
    state.openId = id;
    state.viewerError = '';
    state.viewerLoading = true;
    if (viewer) viewer.destroy();
    renderViewerShell(
      `<div class="card fv-loading"><p class="muted small" id="fv-loading">Cargando repetición…</p>${skeletonTable(2)}</div>`,
    );
    renderTable();
    try {
      const data = await api(`/api/fights/${encodeURIComponent(id)}`);
      if (state.openId !== id) return;
      state.viewerLoading = false;
      viewerEl.innerHTML = '';
      if (!viewer) {
        viewer = createFightViewer(viewerEl);
        viewer.setOnClose(() => closeFight());
      }
      viewer.mount(data);
    } catch (err) {
      if (state.openId !== id || (err && err.status === 401)) return;
      state.viewerLoading = false;
      state.viewerError = err?.message || 'No se pudo abrir la repetición.';
      renderViewerShell(`<div class="card">${emptyState(state.viewerError, 'alert', 'Puede haber caducado por retención o no estar guardada.')}
        <div class="action-row center-row"><button type="button" class="btn btn-secondary btn-sm" data-action="close-viewer">Cerrar</button></div></div>`);
    }
    if (!el.hidden) viewerEl.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  }

  function closeFight() {
    state.openId = null;
    if (viewer) viewer.destroy();
    if (viewerEl) {
      viewerEl.hidden = true;
      viewerEl.innerHTML = '';
    }
    renderTable();
  }

  function onSubmit(event) {
    if (!event.target || event.target.id !== 'fights-filters') return;
    event.preventDefault();
    readFilters();
    filters.page = 1;
    void load();
  }

  function onChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'fights-follow') {
      state.follow = target.checked;
      return;
    }
    if (['fights-result', 'fights-from', 'fights-to', 'fights-pagesize'].includes(target.id)) {
      readFilters();
      filters.page = 1;
      void load();
    }
  }

  function onClick(event) {
    const target =
      event.target instanceof Element
        ? event.target.closest(
            '[data-action], #fights-clear, #fights-refresh, #fights-retry, #fights-export-csv, #fights-export-json',
          )
        : null;
    if (!target) return;
    if (target.id === 'fights-export-csv' || target.id === 'fights-export-json') {
      const items = (Array.isArray(state.data?.items) ? state.data.items : []).filter(
        (fight) => !_ctx?.matchesAccount || _ctx.matchesAccount(fight.brute),
      );
      if (items.length === 0) {
        toast('No hay peleas que exportar.', 'info');
        return;
      }
      exportRows({
        filename: `combates-${new Date().toISOString().slice(0, 10)}`,
        format: target.id === 'fights-export-json' ? 'json' : 'csv',
        rows: items,
        columns: [
          { label: 'Fecha', value: (f) => f.date || '' },
          { label: 'Bruto', value: (f) => f.brute || '' },
          { label: 'Rival', value: (f) => f.opponent || '' },
          { label: 'Resultado', value: (f) => (RESULT_LABEL[f.outcome] || RESULT_LABEL.unknown).label },
          { label: 'XP', value: (f) => (typeof f.xpWon === 'number' ? f.xpWon : '') },
          { label: 'Pasos', value: (f) => (typeof f.steps === 'number' ? f.steps : '') },
        ],
      });
      toast('Combates exportados.', 'success');
      return;
    }
    if (target.id === 'fights-clear') {
      filters.brute = '';
      filters.result = 'all';
      filters.from = '';
      filters.to = '';
      filters.page = 1;
      const form = document.getElementById('fights-filters');
      if (form) {
        for (const [key, value] of Object.entries({ 'fights-brute': '', 'fights-result': 'all', 'fights-from': '', 'fights-to': '' })) {
          const input = document.getElementById(key);
          if (input) input.value = value;
        }
      }
      void load();
      return;
    }
    if (target.id === 'fights-refresh' || target.id === 'fights-retry') {
      void load();
      return;
    }
    const action = target.getAttribute('data-action');
    if (action === 'open') {
      const id = target.getAttribute('data-id');
      if (id) void openFight(id);
    } else if (action === 'page') {
      const page = Number.parseInt(target.getAttribute('data-page') || '', 10);
      if (Number.isFinite(page) && page >= 1) {
        filters.page = page;
        void load();
      }
    } else if (action === 'close-viewer') {
      closeFight();
    }
  }

  /** Evento en vivo: si es un combate nuevo con repetición y «Seguir en directo» está activo, refresca la lista. */
  function onLive(event) {
    if (!initialized || !state.follow) return;
    if (!event || event.type !== 'fight_finished') return;
    if (!event.data || event.data.planned || !event.data.replaySaved) return;
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(() => {
      reloadTimer = 0;
      if (document.hidden || el.hidden) return;
      filters.page = 1;
      void load();
    }, 1200);
  }

  function show() {
    if (!initialized) init();
    if (state.openId && viewerEl && !viewerEl.hidden) {
      viewerEl.scrollIntoView({ behavior: 'auto', block: 'nearest' });
    }
    void load();
  }

  return {
    setMode(next) {
      mode = next === 'advanced' ? 'advanced' : 'normal';
      if (initialized) renderTable();
    },
    show,
    openFight,
    closeFight,
    onLive,
    reload: () => load(),
  };
}
