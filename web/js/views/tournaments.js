// Vista Torneos: torneo de hoy (estado, inscripción y resultado), historial con
// filtros y exportación, tasa de éxito por bruto y gráfico ligero de rendimiento.
// Solo lee datos ya registrados por el bot (/api/tournaments); el stream SSE
// actualiza la vista cuando hay inscripción o resultado.

import { api } from '../api.js';
import { badge, confirmDialog, createTable, emptyState, esc, exportRows, fmtDate, fmtRelative, icon, skeletonCards, skeletonTable, toast } from '../ui.js';

const OUTCOME_META = {
  winner: ['Ganador', 'success', 'trophy'],
  eliminated: ['Eliminado', 'neutral', 'sword'],
  unknown: ['Pendiente de resultado', 'warning', 'clock'],
};

const TYPE_LABEL = {
  daily: 'Diario',
  global: 'Global',
  unlimited_global: 'Global ilimitado',
  battle_royale: 'Battle Royale',
  unknown: 'Sin tipo confirmado',
};

function outcomeBadge(outcome) {
  const meta = OUTCOME_META[outcome] || OUTCOME_META.unknown;
  return badge(meta[0], meta[1], meta[2]);
}

function fmtPct(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(value * 100)} %`;
}

/** Gráfico SVG ligero: barras de torneos jugados y línea de ganados por fecha. */
function performanceChart(series) {
  const points = Array.isArray(series) ? series : [];
  if (!points.length) return '<p class="muted small">Aún no hay resultados de torneos para dibujar.</p>';
  const width = 560;
  const height = 150;
  const pad = { l: 28, r: 12, t: 12, b: 26 };
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const max = Math.max(1, ...points.map((p) => Math.max(p.tournaments, p.won, 1)));
  const slot = innerW / points.length;
  const barW = Math.max(6, Math.min(26, slot * 0.55));
  const bars = points
    .map((p, i) => {
      const x = pad.l + i * slot + (slot - barW) / 2;
      const h = (p.tournaments / max) * innerH;
      const y = pad.t + innerH - h;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" rx="3" class="chart-bar"></rect>
        <title>${esc(p.date)}: ${p.tournaments} torneo(s), ${p.won} ganado(s), ${p.rounds} ronda(s)</title>`;
    })
    .join('');
  const line = points
    .map((p, i) => {
      const x = pad.l + i * slot + slot / 2;
      const y = pad.t + innerH - (p.won / max) * innerH;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
  const labels = points
    .map((p, i) => {
      if (points.length > 7 && i % 2 !== 0 && i !== points.length - 1) return '';
      const x = pad.l + i * slot + slot / 2;
      return `<text x="${x.toFixed(1)}" y="${height - 8}" text-anchor="middle" class="chart-label">${esc(String(p.date).slice(5))}</text>`;
    })
    .join('');
  return `<figure class="chart-figure">
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Rendimiento en torneos: barras de torneos jugados y línea de torneos ganados por fecha" class="chart-svg">
      <line x1="${pad.l}" y1="${pad.t + innerH}" x2="${width - pad.r}" y2="${pad.t + innerH}" class="chart-axis"></line>
      <text x="4" y="${pad.t + 6}" class="chart-label">${max}</text>
      <text x="4" y="${pad.t + innerH}" class="chart-label">0</text>
      ${bars}
      <path d="${line}" class="chart-line"></path>
      ${labels}
    </svg>
    <figcaption class="muted small">Barras: torneos con resultado por fecha. Línea: torneos ganados. Pasa el puntero por una barra para ver el detalle.</figcaption>
  </figure>`;
}

export function createTournamentsView(ctx) {
  const el = document.getElementById('tab-tournaments');
  let initialized = false;
  let table = null;
  let loading = false;
  let data = null;
  let error = '';
  let accountFilter = '';

  function init() {
    el.innerHTML = `
      <div id="tour-summary">${skeletonCards(3)}</div>
      <div class="card">
        <div class="card-head">
          <div>
            <h2 id="tour-today-title">Torneo de hoy</h2>
            <p class="muted small">Una fila por bruto: resultado del torneo de hoy e inscripción para el siguiente. El bot solo pulsa la inscripción si la celda muestra el aviso.</p>
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-primary btn-sm" id="tour-bulk-register" hidden>${icon('trophy', 14)}<span>Inscribir pendientes</span></button>
            <button type="button" class="btn btn-secondary btn-sm" id="tour-refresh">${icon('refresh', 14)}<span>Actualizar</span></button>
          </div>
        </div>
        <div id="tour-today" aria-live="polite">${skeletonTable(3)}</div>
      </div>
      <div class="card">
        <div class="card-head">
          <div>
            <h2>Historial de torneos</h2>
            <p class="muted small">Resultados leídos tras cada torneo. Lo que el sitio aún no muestra queda como «pendiente de resultado» y no cuenta como verificado.</p>
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-ghost btn-sm" id="tour-export-csv">${icon('download', 14)}<span>CSV</span></button>
            <button type="button" class="btn btn-ghost btn-sm" id="tour-export-json">${icon('download', 14)}<span>JSON</span></button>
          </div>
        </div>
        <div id="tour-table" aria-live="polite">${skeletonTable(5)}</div>
      </div>
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><div><h2>Tasa de éxito por bruto</h2><p class="muted small">Torneos ganados / torneos con resultado verificado.</p></div></div>
          <div id="tour-brutes"></div>
        </div>
        <div class="card">
          <div class="card-head"><div><h2>Rendimiento</h2><p class="muted small">Últimos 14 días con actividad</p></div></div>
          <div id="tour-chart"></div>
        </div>
      </div>`;

    table = createTable(el.querySelector('#tour-table'), {
      rows: [],
      pageSize: 10,
      searchPlaceholder: 'Filtrar por bruto, fecha, tipo o resultado…',
      emptyText: 'Todavía no hay resultados de torneos.',
      emptyHint: 'Cuando el bot lea el historial del sitio tras un torneo, aparecerán aquí.',
      searchValue: (r) =>
        `${r.brute} ${r.date} ${TYPE_LABEL[r.type] || r.type} ${r.outcome} ${(OUTCOME_META[r.outcome] || OUTCOME_META.unknown)[0]} ${r.verified ? 'verificado' : 'pendiente de confirmar'}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        { key: 'fecha', label: 'Fecha', sortValue: (r) => r.date || '', render: (r) => `<span class="mono nowrap">${esc(r.date || '—')}</span><div class="muted small">${esc(TYPE_LABEL[r.type] || r.type)}</div>` },
        { key: 'bruto', label: 'Bruto', sortValue: (r) => r.brute, render: (r) => `<button type="button" class="link-btn td-strong" data-open-brute="${esc(r.brute)}">${esc(r.brute)}</button>` },
        {
          key: 'resultado',
          label: 'Resultado',
          sortValue: (r) => r.outcome || '',
          render: (r) => `${outcomeBadge(r.outcome)}${r.verified ? '' : ' <span class="muted small">pendiente de confirmar</span>'}`,
        },
        { key: 'puesto', label: 'Puesto', align: 'right', sortValue: (r) => r.place ?? 9999, render: (r) => `<span class="mono">${r.place === null || r.place === undefined ? '—' : `#${esc(r.place)}`}</span>` },
        {
          key: 'rondas',
          label: 'Rondas · V/D',
          align: 'right',
          sortValue: (r) => r.wins ?? -1,
          render: (r) =>
            `<span class="mono nowrap">${r.roundReached === null || r.roundReached === undefined ? '—' : esc(r.roundReached)}</span><div class="muted small mono">${r.wins ?? '—'}V · ${r.losses ?? '—'}D</div>`,
        },
        {
          key: 'recompensa',
          label: 'Recompensa',
          align: 'right',
          sortable: false,
          render: (r) => {
            const parts = [];
            if (r.rewardGold !== null && r.rewardGold !== undefined) parts.push(`${esc(r.rewardGold)} oro`);
            if (r.rewardXp !== null && r.rewardXp !== undefined) parts.push(`${esc(r.rewardXp)} XP`);
            return parts.length ? `<span class="small nowrap">${parts.join(' · ')}</span>` : '<span class="muted">—</span>';
          },
        },
        {
          key: 'origen',
          label: 'Lectura',
          sortValue: (r) => r.readAt || '',
          render: (r) => `<span class="muted small">${r.source === 'dom' ? 'DOM' : r.source === 'state' ? 'Inscripción' : 'Backfill'}${r.registeredAt ? ` · inscrito ${esc(fmtDate(r.registeredAt))}` : ''}</span>`,
        },
      ],
    });

    el.addEventListener('click', (event) => {
      const target = event.target.closest('button, [data-open-brute]');
      if (!target) return;
      if (target.id === 'tour-refresh') return void load();
      if (target.id === 'tour-bulk-register') return void bulkRegister();
      if (target.getAttribute('data-tour-register')) return void registerOne(target.getAttribute('data-tour-register'), target);
      if (target.id === 'tour-export-csv' || target.id === 'tour-export-json')
        return doExport(target.id === 'tour-export-json' ? 'json' : 'csv');
      const brute = target.getAttribute('data-open-brute');
      if (brute) return ctx.openBrute?.(brute);
    });
    initialized = true;
  }

  async function registerOne(brute, button) {
    const ok = await confirmDialog({
      title: `Inscribir a ${brute} en el próximo torneo diario`,
      message: 'Se abrirá la celda real con Playwright y se pulsará el aviso de inscripción solo si el sitio lo muestra. La inscripción no se puede deshacer desde el panel.',
      confirmLabel: 'Inscribir en el torneo',
      iconName: 'trophy',
      danger: false,
    });
    if (!ok) return;
    if (button) button.disabled = true;
    try {
      const res = await api(`/api/brutes/${encodeURIComponent(brute)}/tournament/register`, { method: 'POST', body: {} });
      if (res.ok === false) toast(`No se pudo inscribir a «${brute}»: ${res.reason || res.message || res.error || 'motivo desconocido'}.`, 'warning');
      else if (res.outcome === 'already') toast(`«${brute}» ya estaba inscrito en el próximo torneo (omitido sin error).`, 'info');
      else if (res.outcome === 'planned' || res.planned) toast(`Simulación: «${brute}» se inscribiría en el torneo del ${res.nextDate || 'próximo día'} (no se pulsó nada).`, 'info');
      else toast(`«${brute}» inscrito en el torneo del ${res.nextDate || 'próximo día'}.`, 'success');
    } catch (err) {
      toast(err?.message || `No se pudo inscribir a «${brute}». Reintenta en unos segundos.`, 'error');
    } finally {
      if (button) button.disabled = false;
      void load();
    }
  }

  async function bulkRegister() {
    const eligible = Array.isArray(data?.summary?.bulkEligible) ? data.summary.bulkEligible : [];
    if (!eligible.length) {
      toast('No hay brutos pendientes de inscripción (o están excluidos).', 'info');
      return;
    }
    const ok = await confirmDialog({
      title: `Inscribir ${eligible.length} bruto(s) en el próximo torneo diario`,
      message: `Se abrirá la celda real de cada bruto con Playwright y se pulsará el aviso de inscripción solo si el sitio lo muestra: ${eligible.join(', ')}. Los brutos excluidos no se tocan.`,
      confirmLabel: `Inscribir ${eligible.length} bruto(s)`,
      iconName: 'trophy',
      danger: false,
    });
    if (!ok) return;
    const btn = el.querySelector('#tour-bulk-register');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/tournaments/register-bulk', { method: 'POST', body: { brutes: eligible } });
      const registered = Array.isArray(res.registered) ? res.registered.length : 0;
      const planned = Array.isArray(res.planned) ? res.planned.length : 0;
      const failed = Array.isArray(res.failed) ? res.failed.length : 0;
      const skipped = Array.isArray(res.skipped) ? res.skipped.length : 0;
      if (failed > 0) {
        toast(`Inscripción masiva: ${registered} inscrito(s)/omitido(s), ${planned} simulado(s), ${failed} con error, ${skipped} omitido(s). Revisa la tabla y reintenta los fallidos.`, 'warning');
      } else {
        toast(`Inscripción masiva: ${registered} bruto(s) inscrito(s)${planned ? `, ${planned} simulado(s)` : ''}${skipped ? `, ${skipped} omitido(s)` : ''}.`, 'success');
      }
    } catch (err) {
      toast(err?.message || 'No se pudo completar la inscripción masiva.', 'error');
    } finally {
      if (btn) btn.disabled = false;
      void load();
    }
  }

  function visibleRecords() {
    const records = Array.isArray(data?.records) ? data.records : [];
    return records.filter((r) => !accountFilter || ctx.matchesAccount?.(r.brute) !== false);
  }

  function doExport(kind) {
    const rows = visibleRecords();
    if (rows.length === 0) {
      toast('No hay resultados de torneos que exportar.', 'info');
      return;
    }
    exportRows({
      filename: `torneos-${new Date().toISOString().slice(0, 10)}`,
      format: kind,
      rows,
      columns: [
        { label: 'Fecha', value: (r) => r.date },
        { label: 'Bruto', value: (r) => r.brute },
        { label: 'Tipo', value: (r) => TYPE_LABEL[r.type] || r.type },
        { label: 'Resultado', value: (r) => r.outcome },
        { label: 'Puesto', value: (r) => r.place ?? '' },
        { label: 'Rondas', value: (r) => r.roundReached ?? '' },
        { label: 'Victorias', value: (r) => r.wins ?? '' },
        { label: 'Derrotas', value: (r) => r.losses ?? '' },
        { label: 'Oro', value: (r) => r.rewardGold ?? '' },
        { label: 'XP', value: (r) => r.rewardXp ?? '' },
        { label: 'Verificado', value: (r) => (r.verified ? 'sí' : 'no') },
        { label: 'Origen', value: (r) => r.source },
      ],
    });
    toast(`Exportado en ${kind.toUpperCase()}.`, 'success');
  }

  function renderSummary() {
    const wrap = el.querySelector('#tour-summary');
    if (!wrap) return;
    if (error) {
      wrap.innerHTML = emptyState(error, 'alert', 'Comprueba la conexión con el panel y reintenta.');
      return;
    }
    const s = data?.summary || {};
    const records = visibleRecords();
    // Solo cuentan como resultado los torneos con ganador o eliminado verificados;
    // una inscripción sin resultado no altera la tasa de éxito.
    const verified = records.filter((r) => r.verified && (r.outcome === 'winner' || r.outcome === 'eliminated'));
    const won = verified.filter((r) => r.outcome === 'winner').length;
    const today = (s.today || []).filter((t) => !accountFilter || ctx.matchesAccount?.(t.brute) !== false);
    const registeredNext = today.filter((t) => t.registeredForNext).length;
    const cards = [
      {
        label: 'Resultados verificados',
        value: verified.length,
        sub: `${records.length} registro(s) en total · éxito ${fmtPct(verified.length ? won / verified.length : null)}`,
        iconName: 'trophy',
        tone: 'tone-amber',
      },
      {
        label: 'Inscritos para el siguiente',
        value: `${registeredNext}/${today.length}`,
        sub: `Torneo de hoy: ${esc(s.todayDate || '—')}`,
        iconName: 'calendar',
        tone: 'tone-blue',
      },
      {
        label: 'Última lectura del historial',
        value: s.lastReadAt ? fmtRelative(s.lastReadAt) : '—',
        sub: s.lastReadAt ? fmtDate(s.lastReadAt) : 'Sin lecturas todavía',
        iconName: 'clock',
        tone: 'tone-violet',
      },
    ];
    wrap.innerHTML = `<div class="stats-grid stats-grid-3">${cards
      .map(
        (c) =>
          `<div class="stat"><div class="stat-top"><span class="stat-label">${esc(c.label)}</span><span class="stat-icon ${c.tone}">${icon(c.iconName, 17)}</span></div><div class="stat-value">${esc(c.value)}</div><div class="stat-sub">${esc(c.sub)}</div></div>`,
      )
      .join('')}</div>`;
  }

  function renderToday() {
    const wrap = el.querySelector('#tour-today');
    if (!wrap) return;
    const today = (data?.summary?.today || []).filter((t) => !accountFilter || ctx.matchesAccount?.(t.brute) !== false);
    if (!today.length) {
      wrap.innerHTML = emptyState('Sin brutos registrados.', 'brute', 'Sincroniza una cuenta desde «Cuentas».');
      return;
    }
    const stateTone = { finished: 'success', in_progress: 'info', registered: 'success', not_registered: 'warning', unavailable: 'neutral', unread: 'neutral' };
    const todayDate = data?.summary?.todayDate || 'hoy';
    const nextDates = [...new Set(today.map((t) => t.nextDate).filter(Boolean))];
    const nextDate = nextDates.length ? nextDates.join(', ') : 'siguiente día de juego';
    const title = el.querySelector('#tour-today-title');
    if (title) title.textContent = `Torneo de hoy (${todayDate}) e inscripción para el siguiente (${nextDate})`;
    wrap.innerHTML = `<div class="table-scroll"><table class="table data-table tour-today-table">
      <caption class="sr-only">Torneo de hoy (${esc(todayDate)}) e inscripción para el siguiente (${esc(nextDate)})</caption>
      <thead><tr><th scope="col">Bruto</th><th scope="col">Rango</th><th scope="col">Torneo de hoy · ${esc(todayDate)}</th><th scope="col">Inscripción siguiente · ${esc(nextDate)}</th><th scope="col" class="align-right">Última ronda</th><th scope="col">Acción</th></tr></thead><tbody>${today
      .map((t) => {
        const last = t.lastRound;
        const lastText = last
          ? `${esc(last.date)} · ${esc(TYPE_LABEL[last.type] || last.type)}<div class="muted small">${last.roundReached !== null && last.roundReached !== undefined ? `Ronda ${esc(last.roundReached)} · ` : ''}${last.place !== null && last.place !== undefined ? `Puesto #${esc(last.place)} · ` : ''}${last.outcome === 'winner' ? 'Campeón' : 'Eliminado'}</div>`
          : '<span class="muted small">Sin resultados leídos</span>';
        const state = t.todayState || (t.todayResult ? 'finished' : t.registeredForNext ? 'registered' : 'unread');
        const stateBadge = badge(t.todayLabel || (state === 'finished' ? 'Finalizado' : state === 'registered' ? 'Inscrito' : state === 'not_registered' ? 'No inscrito' : state === 'in_progress' ? 'En curso' : state === 'unavailable' ? 'No disponible' : 'Sin leer todavía'), stateTone[state] || 'neutral', state === 'finished' ? 'trophy' : 'calendar');
        return `<tr>
          <td><button type="button" class="link-btn td-strong" data-open-brute="${esc(t.brute)}">${esc(t.brute)}</button><div class="muted small">Nivel ${esc(t.level ?? '—')}${t.excluded ? ' · excluido' : ''}</div></td>
          <td>${t.rank === null || t.rank === undefined ? '<span class="muted small">Rango pendiente</span>' : badge(`Rango ${12 - t.rank}/12`, 'info', 'crown')}</td>
          <td>${stateBadge}${t.todayDetail ? `<div class="muted small">${esc(t.todayDetail)}</div>` : ''}</td>
          <td>${t.registeredForNext ? badge(`Inscrito para el ${t.nextDate || nextDate}`, 'success', 'check') : badge('Sin inscribir en el siguiente', 'warning', 'clock')}</td>
          <td class="small align-right">${lastText}</td>
          <td>${t.canRegister && !t.excluded ? `<button type="button" class="btn btn-secondary btn-sm" data-tour-register="${esc(t.brute)}">${icon('trophy', 13)}<span>Inscribir</span></button>` : '<span class="muted small">—</span>'}</td>
        </tr>`;
      })
      .join('')}</tbody></table></div>`;
    const bulkBtn = el.querySelector('#tour-bulk-register');
    if (bulkBtn) {
      const eligible = Array.isArray(data?.summary?.bulkEligible) ? data.summary.bulkEligible : [];
      bulkBtn.hidden = eligible.length === 0;
      bulkBtn.disabled = eligible.length === 0;
      bulkBtn.querySelector('span').textContent = `Inscribir pendientes (${eligible.length})`;
    }
  }

  function renderBrutes() {
    const wrap = el.querySelector('#tour-brutes');
    if (!wrap) return;
    const brutes = (data?.summary?.byBrute || []).filter((b) => !accountFilter || ctx.matchesAccount?.(b.brute) !== false);
    if (!brutes.length) {
      wrap.innerHTML = emptyState('Sin resultados por bruto.', 'trophy', 'Aparecerán cuando el bot lea el historial de torneos.');
      return;
    }
    wrap.innerHTML = `<div class="table-scroll"><table class="table data-table"><thead><tr><th>Bruto</th><th class="align-right">Jugados</th><th class="align-right">Ganados</th><th class="align-right">Tasa de éxito</th><th class="align-right">Mejor puesto</th><th class="align-right">Oro</th></tr></thead><tbody>${brutes
      .map(
        (b) => `<tr>
          <td><button type="button" class="link-btn td-strong" data-open-brute="${esc(b.brute)}">${esc(b.brute)}</button>${b.latestDate ? `<div class="muted small">Último: ${esc(b.latestDate)}</div>` : ''}</td>
          <td class="mono align-right">${esc(b.verified)}/${esc(b.played)}</td>
          <td class="mono align-right">${esc(b.tournamentsWon)}</td>
          <td class="mono align-right">${esc(fmtPct(b.successRate))}</td>
          <td class="mono align-right">${b.bestPlace === null ? '—' : `#${esc(b.bestPlace)}`}</td>
          <td class="mono align-right">${esc(b.totalRewardGold)}</td>
        </tr>`,
      )
      .join('')}</tbody></table></div>`;
  }

  async function load() {
    if (!initialized || loading) return;
    loading = true;
    error = '';
    accountFilter = ctx.getAccountFilter ? ctx.getAccountFilter() : '';
    try {
      data = await api('/api/tournaments');
    } catch (err) {
      if (err && err.status === 401) {
        loading = false;
        return;
      }
      error = err?.message || 'No se pudieron cargar los torneos.';
    } finally {
      loading = false;
    }
    renderSummary();
    renderToday();
    renderBrutes();
    const chart = el.querySelector('#tour-chart');
    if (chart) chart.innerHTML = performanceChart(data?.summary?.series || []);
    if (table) table.update(visibleRecords());
  }

  return {
    show() {
      if (!initialized) init();
      void load();
    },
    onOverview() {
      if (initialized && !el.hidden) void load();
    },
    onLive(event) {
      if (!event || !initialized) return;
      if (event.type === 'tournament_registered' && event.data?.outcome === 'registered') {
        toast(`${event.brute || 'Un bruto'} se ha inscrito en el próximo torneo diario.`, 'success', 'Torneo');
        if (!el.hidden) void load();
      } else if (event.type === 'tournament_registered' && event.data?.outcome === 'failed') {
        toast(`No se pudo inscribir a ${event.brute || 'un bruto'} en el torneo.`, 'error', 'Torneo');
        if (!el.hidden) void load();
      } else if (event.type === 'tournament_result') {
        const d = event.data || {};
        const label = d.outcome === 'winner' ? 'ganado' : d.outcome === 'eliminated' ? 'eliminado' : 'resultado desconocido';
        toast(`${event.brute || 'Un bruto'}: torneo del ${d.date || '—'} ${label}${d.place ? ` (puesto #${d.place})` : ''}.`, 'info', 'Resultado de torneo');
        if (!el.hidden) void load();
      }
    },
  };
}
