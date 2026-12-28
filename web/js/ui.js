// Utilidades de interfaz: escape, formatos, iconos, toasts, modal accesible,
// skeletons y tablas con orden, filtro y paginación.

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function icon(name, size = 18, extraClass = '') {
  return `<svg class="icon ${extraClass}" width="${size}" height="${size}" aria-hidden="true" focusable="false"><use href="#i-${esc(name)}"></use></svg>`;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function fmtDate(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function fmtShortDate(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}`;
}

export function fmtTime(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function fmtDurationMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

export function fmtDuration(start, end) {
  const a = toDate(start);
  const b = toDate(end);
  if (!a || !b) return '—';
  return fmtDurationMs(b.getTime() - a.getTime());
}

export function fmtRelative(value) {
  const date = toDate(value);
  if (!date) return '—';
  const diff = Math.round((Date.now() - date.getTime()) / 1000);
  if (diff < 0) return 'en el futuro';
  if (diff < 60) return `hace ${diff} s`;
  if (diff < 3600) return `hace ${Math.round(diff / 60)} min`;
  if (diff < 86400) return `hace ${Math.round(diff / 3600)} h`;
  return `hace ${Math.round(diff / 86400)} d`;
}

export function fmtSeconds(total) {
  if (typeof total !== 'number' || !Number.isFinite(total) || total < 0) return '—';
  const s = Math.round(total);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h < 48) return `${h} h ${m} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export function fmtBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('es-ES') : '—';
}

export function badge(text, tone = 'neutral', iconName = null) {
  return `<span class="badge badge-${esc(tone)}">${iconName ? icon(iconName, 13) : ''}${esc(text)}</span>`;
}

export function skeleton(lines = 3, className = '') {
  let html = `<div class="skeleton-block ${className}" aria-hidden="true">`;
  for (let i = 0; i < lines; i += 1)
    html += `<div class="skeleton skeleton-line sk-w-${i === lines - 1 ? 62 : 100 - (i % 3) * 9}"></div>`;
  html += '</div>';
  return html;
}

export function skeletonCards(count = 4) {
  let html = '<div class="stats-grid" aria-hidden="true">';
  for (let i = 0; i < count; i += 1) {
    html +=
      '<div class="stat skeleton-card"><div class="skeleton skeleton-line sk-w-45"></div><div class="skeleton skeleton-title"></div><div class="skeleton skeleton-line sk-w-70"></div></div>';
  }
  html += '</div>';
  return html;
}

export function skeletonTable(rows = 5) {
  let html = '<div class="skeleton-table" aria-hidden="true">';
  for (let i = 0; i < rows; i += 1) html += `<div class="skeleton skeleton-row"></div>`;
  html += '</div>';
  return html;
}

/** Secciones plegables accesibles: button[aria-expanded] + panel con aria-controls. */
export function setupAccordions(root = document) {
  const scope = root && root.querySelectorAll ? root : document;
  for (const button of scope.querySelectorAll('button[data-accordion-toggle]')) {
    const panel = document.getElementById(button.getAttribute('aria-controls') || '');
    if (!panel) continue;
    const apply = (open) => {
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
      panel.hidden = !open;
    };
    apply(button.getAttribute('aria-expanded') === 'true');
    if (button.dataset.accordionBound === '1') continue;
    button.dataset.accordionBound = '1';
    button.addEventListener('click', () => apply(button.getAttribute('aria-expanded') !== 'true'));
  }
}

export function emptyState(text, iconName = 'info', hint = '') {
  return `<div class="empty">${icon(iconName, 26)}<p>${esc(text)}</p>${hint ? `<p class="muted small">${esc(hint)}</p>` : ''}</div>`;
}

let toastCounter = 0;

export function toast(message, type = 'info', title = '') {
  const wrap = document.getElementById('toast-container');
  if (!wrap) return;
  const id = `toast-${(toastCounter += 1)}`;
  const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warning' ? 'alert' : 'info';
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.id = id;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span class="toast-icon">${icon(iconName, 18)}</span><div class="toast-body">${title ? `<strong>${esc(title)}</strong>` : ''}<span>${esc(message)}</span></div><button type="button" class="toast-close" aria-label="Cerrar aviso">${icon('close', 14)}</button>`;
  const remove = () => el.remove();
  el.querySelector('.toast-close').addEventListener('click', remove);
  wrap.appendChild(el);
  while (wrap.children.length > 5) wrap.firstElementChild?.remove();
  setTimeout(remove, type === 'error' ? 8000 : 5000);
}

// ---------------------------------------------------------------------------
// Modal accesible (foco atrapado, Escape, restauración de foco)
// ---------------------------------------------------------------------------

let modalState = null;

function trapFocus(modal, event) {
  if (event.key !== 'Tab') return;
  const focusables = [...modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
    (el) => !el.disabled && el.offsetParent !== null,
  );
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Abre el modal genérico. buttons: [{label, value, variant, onClick?}] — onClick puede
 * devolver false para mantener abierto el modal. Devuelve una promesa con el value elegido.
 */
export function openModal({ title, text = '', extraHtml = '', buttons = [], iconName = 'info', tone = 'default', onOpen = null }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('modal');
    if (!modal) {
      resolve(null);
      return;
    }
    if (modalState) modalState.close(null);
    const previousFocus = document.activeElement;
    document.getElementById('modal-title').textContent = title;
    const textEl = document.getElementById('modal-text');
    textEl.innerHTML = text ? `<p>${esc(text)}</p>` : '';
    textEl.hidden = !text;
    const extra = document.getElementById('modal-extra');
    extra.innerHTML = extraHtml;
    extra.hidden = !extraHtml;
    const iconEl = document.getElementById('modal-icon');
    iconEl.className = `modal-icon modal-icon-${tone}`;
    iconEl.innerHTML = icon(iconName, 22);
    const actions = document.getElementById('modal-actions');
    actions.innerHTML = '';
    modal.hidden = false;
    modal.classList.remove('modal-visible');
    // Fuerza un frame para la transición.
    requestAnimationFrame(() => modal.classList.add('modal-visible'));

    let closed = false;
    const close = (value) => {
      if (closed) return;
      closed = true;
      modal.hidden = true;
      modal.classList.remove('modal-visible');
      document.removeEventListener('keydown', onKey, true);
      if (onOpenCleanup) onOpenCleanup();
      modalState = null;
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus({ preventScroll: true });
      resolve(value);
    };
    let onOpenCleanup = null;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(null);
      } else {
        trapFocus(modal, event);
      }
    };
    document.addEventListener('keydown', onKey, true);
    modal.onclick = (event) => {
      if (event.target === modal) close(null);
    };

    for (const button of buttons) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `btn ${button.variant || 'btn-secondary'}`;
      if (button.html) el.innerHTML = button.html;
      else el.textContent = button.label || 'Aceptar';
      el.addEventListener('click', async () => {
        if (button.onClick) {
          el.disabled = true;
          try {
            const result = await button.onClick({ close, button: el });
            if (result === false) return;
            close(result === undefined ? (button.value ?? true) : result);
          } catch {
            // El onClick gestiona su propio error.
          } finally {
            el.disabled = false;
          }
          return;
        }
        close(button.value ?? true);
      });
      actions.appendChild(el);
      if (button.autofocus) el.dataset.autofocus = 'true';
    }
    modalState = { close };
    if (onOpen) {
      const result = onOpen({ close, modal });
      if (typeof result === 'function') onOpenCleanup = result;
    }
    const focusTarget =
      actions.querySelector('[data-autofocus="true"]') || actions.querySelector('button') || modal.querySelector('.modal-card');
    if (focusTarget) {
      if (focusTarget === modal.querySelector('.modal-card')) focusTarget.setAttribute('tabindex', '-1');
      focusTarget.focus({ preventScroll: true });
    }
  });
}

export function confirmDialog({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = true,
  iconName = danger ? 'alert' : 'info',
}) {
  return openModal({
    title,
    text: message,
    iconName,
    tone: danger ? 'danger' : 'default',
    buttons: [
      { label: cancelLabel, value: false, variant: 'btn-secondary', autofocus: true },
      { label: confirmLabel, value: true, variant: danger ? 'btn-danger' : 'btn-primary' },
    ],
  }).then((value) => value === true);
}

export function showTokenModal(title, token, warning) {
  const body = `<div class="secret-box"><code id="rotated-token">${esc(token)}</code><button type="button" class="btn btn-secondary btn-sm" data-copy="${esc(token)}">${icon('copy', 15)}<span>Copiar</span></button></div><p class="form-warning">${esc(warning)}</p>`;
  return openModal({
    title,
    html: '',
    extraHtml: body,
    iconName: 'key',
    tone: 'warning',
    buttons: [{ label: 'He guardado el token', value: true, variant: 'btn-primary', autofocus: true }],
    onOpen: ({ modal }) => {
      const copyBtn = modal.querySelector('[data-copy]');
      const handler = async () => {
        const text = copyBtn?.getAttribute('data-copy') || '';
        const ok = await copyText(text);
        toast(ok ? 'Token copiado al portapapeles.' : 'No se pudo copiar. Selecciónalo manualmente.', ok ? 'success' : 'error');
      };
      copyBtn?.addEventListener('click', handler);
      return () => copyBtn?.removeEventListener('click', handler);
    },
  });
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Se intenta el método clásico.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Tabla con orden, filtro y paginación
// ---------------------------------------------------------------------------

/**
 * config: { columns: [{key, label, sortable, align, render(row), sortValue(row)}], rows,
 *   pageSize, searchable, searchPlaceholder, searchValue(row), emptyText, emptyHint,
 *   rowKey(row), initialSort: {key, dir}, totalLabel }
 * Devuelve { update(rows), rows(), state }.
 */
export function createTable(container, config) {
  const columns = config.columns || [];
  const pageSize = config.pageSize || 8;
  const state = {
    rows: [...(config.rows || [])],
    sortKey: config.initialSort?.key || null,
    sortDir: config.initialSort?.dir === 'asc' ? 'asc' : 'desc',
    page: 1,
    q: '',
  };
  const searchable = config.searchable !== false;

  container.classList.add('table-widget');
  container.innerHTML = '';
  const toolbar = document.createElement('div');
  toolbar.className = 'table-toolbar';
  let input = null;
  if (searchable) {
    const label = document.createElement('label');
    label.className = 'table-search';
    label.innerHTML = `${icon('search', 16)}<span class="sr-only">${esc(config.searchPlaceholder || 'Filtrar')}</span>`;
    input = document.createElement('input');
    input.type = 'search';
    input.placeholder = config.searchPlaceholder || 'Filtrar…';
    input.autocomplete = 'off';
    input.spellcheck = false;
    label.appendChild(input);
    toolbar.appendChild(label);
    input.addEventListener('input', () => {
      state.q = input.value;
      state.page = 1;
      renderBody();
    });
  }
  const count = document.createElement('span');
  count.className = 'table-count muted small';
  toolbar.appendChild(count);
  const body = document.createElement('div');
  body.className = 'table-scroll';
  const footer = document.createElement('div');
  footer.className = 'table-footer';
  container.append(toolbar, body, footer);

  function valueFor(row, col) {
    if (col.sortValue) return col.sortValue(row);
    return row[col.key];
  }

  function compareRows(a, b, col) {
    const av = valueFor(a, col);
    const bv = valueFor(b, col);
    if (typeof av === 'number' && typeof bv === 'number') return av - bv;
    if (typeof av === 'boolean' && typeof bv === 'boolean') return Number(av) - Number(bv);
    return String(av ?? '').localeCompare(String(bv ?? ''), 'es', { numeric: true, sensitivity: 'base' });
  }

  function viewRows() {
    const q = state.q.trim().toLowerCase();
    let rows = state.rows;
    if (q) {
      rows = rows.filter((row) => {
        const haystack = config.searchValue ? config.searchValue(row) : JSON.stringify(row);
        return String(haystack || '')
          .toLowerCase()
          .includes(q);
      });
    }
    if (state.sortKey) {
      const col = columns.find((c) => c.key === state.sortKey);
      if (col) {
        rows = [...rows].sort((a, b) => {
          const cmp = compareRows(a, b, col);
          return state.sortDir === 'asc' ? cmp : -cmp;
        });
      }
    }
    return rows;
  }

  function renderBody() {
    const rows = viewRows();
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    if (state.page > pages) state.page = pages;
    if (state.page < 1) state.page = 1;
    const start = (state.page - 1) * pageSize;
    const pageRows = rows.slice(start, start + pageSize);

    if (total === 0) {
      body.innerHTML = `<div class="empty">${icon('search', 24)}<p>${esc(config.emptyText || 'No hay datos que mostrar.')}</p>${config.emptyHint ? `<p class="muted small">${esc(config.emptyHint)}</p>` : ''}</div>`;
    } else {
      const head = columns
        .map((col) => {
          const active = state.sortKey === col.key;
          const ariaSort =
            col.sortable === false ? '' : ` aria-sort="${active ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}"`;
          const alignClass = col.align === 'right' ? ' ta-r' : col.align === 'center' ? ' ta-c' : '';
          if (col.sortable === false) {
            return `<th scope="col" class="${alignClass.trim()}"${ariaSort}>${esc(col.label)}</th>`;
          }
          const arrow = active ? (state.sortDir === 'asc' ? '↑' : '↓') : '↕';
          return `<th scope="col" class="${alignClass.trim()}"${ariaSort}><button type="button" class="th-sort${active ? ' active' : ''}" data-sort="${esc(col.key)}">${esc(col.label)}<span class="th-arrow" aria-hidden="true">${arrow}</span></button></th>`;
        })
        .join('');
      const bodyHtml = pageRows
        .map((row) => {
          const key = config.rowKey ? config.rowKey(row) : '';
          const cells = columns
            .map((col) => {
              const alignClass = col.align === 'right' ? ' ta-r' : col.align === 'center' ? ' ta-c' : '';
              const content = col.render ? col.render(row) : esc(row[col.key] ?? '—');
              return `<td class="${(col.cellClass || '') + alignClass}">${content}</td>`;
            })
            .join('');
          return `<tr${key !== '' ? ` data-row-key="${esc(key)}"` : ''}>${cells}</tr>`;
        })
        .join('');
      body.innerHTML = `<table class="data-table"><thead><tr>${head}</tr></thead><tbody>${bodyHtml}</tbody></table>`;
    }

    const shownFrom = total === 0 ? 0 : start + 1;
    const shownTo = Math.min(total, start + pageSize);
    count.textContent = config.totalLabel ? `${total} ${total === 1 ? 'resultado' : 'resultados'}` : `${shownFrom}–${shownTo} de ${total}`;
    footer.hidden = pages <= 1;
    footer.innerHTML = `<span class="muted small">Mostrando ${shownFrom}–${shownTo} de ${total}</span>
      <div class="pager">
        <button type="button" class="icon-btn" data-page="prev" aria-label="Página anterior" ${state.page <= 1 ? 'disabled' : ''}>${icon('chevron-left', 16)}</button>
        <span class="pager-info small" aria-live="polite">Página ${state.page} de ${pages}</span>
        <button type="button" class="icon-btn" data-page="next" aria-label="Página siguiente" ${state.page >= pages ? 'disabled' : ''}>${icon('chevron-right', 16)}</button>
      </div>`;
  }

  body.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-sort]');
    if (!button) return;
    const key = button.getAttribute('data-sort');
    if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
    else {
      state.sortKey = key;
      const col = columns.find((c) => c.key === key);
      state.sortDir = col && col.defaultDir ? col.defaultDir : 'desc';
    }
    renderBody();
    const again = body.querySelector(`button[data-sort="${CSS.escape(key || '')}"]`);
    if (again) again.focus();
  });
  footer.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-page]');
    if (!button) return;
    const pages = Math.max(1, Math.ceil(viewRows().length / pageSize));
    if (button.dataset.page === 'prev') state.page = Math.max(1, state.page - 1);
    else state.page = Math.min(pages, state.page + 1);
    renderBody();
  });

  renderBody();
  return {
    update(rows) {
      state.rows = [...rows];
      renderBody();
    },
    rows() {
      return viewRows();
    },
    state,
  };
}

/** Descarga filas como CSV (con BOM para Excel) o JSON. columns: [{ label, value(row) }]. */
export function exportRows({ filename = 'export', format = 'csv', rows = [], columns = [] }) {
  const base = String(filename).replace(/\.(csv|json)$/i, '');
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeCols = Array.isArray(columns) ? columns : [];
  let text;
  let mime = 'text/csv;charset=utf-8';
  let ext = 'csv';
  if (format === 'json') {
    mime = 'application/json;charset=utf-8';
    ext = 'json';
    text = JSON.stringify(
      safeRows.map((row) => {
        const out = {};
        for (const col of safeCols) out[col.label] = typeof col.value === 'function' ? col.value(row) : row[col.key];
        return out;
      }),
      null,
      2,
    );
  } else {
    const escCsv = (value) => {
      const str = value === null || value === undefined ? '' : String(value);
      return /[";\n\r]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
    };
    const header = safeCols.map((col) => escCsv(col.label)).join(';');
    const lines = safeRows.map((row) =>
      safeCols.map((col) => escCsv(typeof col.value === 'function' ? col.value(row) : row[col.key])).join(';'),
    );
    text = `\uFEFF${header}\n${lines.join('\n')}\n`;
  }
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${base}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function statusTone(status) {
  switch (status) {
    case 'running':
    case 'queued':
      return 'info';
    case 'completed':
    case 'succeeded':
    case 'saved':
    case 'ok':
      return 'success';
    case 'idle':
    case 'skipped_window':
      return 'neutral';
    case 'paused_auth':
    case 'paused_challenge':
    case 'paused_level_up':
    case 'paused_locked':
    case 'warning':
      return 'warning';
    case 'error':
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

export const STATUS_META = {
  idle: { label: 'En reposo', desc: 'Sin ejecuciones recientes o bot en espera.' },
  running: { label: 'En ejecución', desc: 'El bot está trabajando en este momento.' },
  completed: { label: 'Completado', desc: 'La última ejecución terminó correctamente.' },
  paused_auth: { label: 'Sesión caducada', desc: 'Renueva la sesión desde Cuentas → Renovar sesión.' },
  paused_challenge: { label: 'Captcha o 2FA', desc: 'Completa la verificación desde Cuentas → Renovar sesión.' },
  paused_level_up: { label: 'Nivel pendiente', desc: 'Hay una subida de nivel pendiente de elegir.' },
  error: { label: 'Error', desc: 'La última ejecución falló o se pausó por un error.' },
};

export const RUN_STATUS_META = {
  completed: ['Completado', 'success'],
  completed_with_errors: ['Con avisos', 'warning'],
  skipped_window: ['Fuera de ventana', 'neutral'],
  paused_auth: ['Sesión caducada', 'warning'],
  paused_challenge: ['Captcha o 2FA', 'warning'],
  paused_level_up: ['Nivel pendiente', 'warning'],
  paused_locked: ['Bloqueada', 'neutral'],
  paused_rate_limit: ['Límite del sitio', 'warning'],
  paused_http: ['Error HTTP', 'danger'],
  paused_selector: ['Selector roto', 'danger'],
  failed: ['Error', 'danger'],
  aborted: ['Cancelada', 'neutral'],
};

export function runBadge(status) {
  const meta = RUN_STATUS_META[status] || [status || 'Desconocido', 'neutral'];
  return badge(meta[0], meta[1]);
}

export function jobBadge(job) {
  if (!job) return badge('—', 'neutral');
  switch (job.status) {
    case 'running':
      return badge('En ejecución', 'info', 'play');
    case 'queued':
      return badge('En cola', 'neutral', 'clock');
    case 'succeeded': {
      const s = job.summary && typeof job.summary === 'object' ? job.summary : null;
      if (s && typeof s.status === 'string' && ['completed_with_errors', 'skipped_window', 'paused_level_up'].includes(s.status)) {
        return badge(RUN_STATUS_META[s.status]?.[0] || 'Con avisos', RUN_STATUS_META[s.status]?.[1] || 'warning');
      }
      if (s && typeof s.status === 'string' && ['paused_auth', 'paused_challenge', 'paused_locked'].includes(s.status)) {
        return badge(RUN_STATUS_META[s.status]?.[0] || s.status, 'warning');
      }
      return badge('Completado', 'success', 'check');
    }
    case 'failed': {
      const err = job.error || 'error';
      if (err === 'paused_auth') return badge('Sesión caducada', 'warning');
      if (err === 'paused_challenge') return badge('Captcha o 2FA', 'warning');
      if (err === 'paused_level_up') return badge('Nivel pendiente', 'warning');
      if (err === 'paused_locked') return badge('Bloqueada', 'warning');
      if (err === 'interrupted') return badge('Interrumpido', 'warning');
      if (err === 'bot_busy') return badge('Bot ocupado', 'warning');
      if (err === 'retry_limit') return badge('Sin reintentos', 'neutral');
      return badge('Fallido', 'danger', 'alert');
    }
    default:
      return badge(job.status, 'neutral');
  }
}

export const JOB_KIND_LABEL = {
  run: 'Ejecución real',
  'dry-run': 'Simulación (DRY_RUN)',
  scheduled: 'Programada',
  backup: 'Backup',
};

export const SESSION_META = {
  active: ['Sesión activa', 'success', 'check'],
  expiring_soon: ['Caduca pronto', 'warning', 'clock'],
  expired: ['Sesión caducada', 'danger', 'alert'],
  challenge: ['Captcha / 2FA', 'warning', 'shield'],
  pending_login: ['Login pendiente', 'warning', 'key'],
  unknown: ['Sin comprobar', 'neutral', 'clock'],
  error: ['Error de sesión', 'danger', 'alert'],
};

export function sessionBadge(session) {
  const meta = SESSION_META[session && session.state] || SESSION_META.unknown;
  return badge(meta[0], meta[1], meta[2]);
}

export const CHOICE_TYPE_LABEL = {
  strength: 'Fuerza',
  agility: 'Agilidad',
  endurance: 'Resistencia',
  hp: 'Vida',
  weapon: 'Arma',
  skill: 'Habilidad',
  heal: 'Curación',
  unknown: 'Mejora',
};

export const DAY_NAMES_SHORT = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
export const DAY_NAMES_LONG = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
