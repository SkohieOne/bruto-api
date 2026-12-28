// Vista Rangos: escalera de 12 rangos oficiales, progreso por bruto,
// requisitos verificados y línea de tiempo de ascensos/reinicios de nivel.
// Solo lee /api/ranks (datos de state.json); nunca habla con el juego.

import { api } from '../api.js';
import { badge, emptyState, esc, fmtDate, fmtRelative, icon, skeletonCards, toast } from '../ui.js';

const CHANGE_META = {
  rank_up: ['Subida de rango', 'success', 'crown'],
  ascend: ['Ascensión', 'violet', 'star'],
  level_reset_unknown: ['Reinicio de nivel (rango sin verificar)', 'warning', 'alert'],
};

function rankBadge(ranking, ascensions = null) {
  if (ranking === null || ranking === undefined) return badge('Rango pendiente', 'neutral', 'crown');
  const position = 12 - ranking;
  const asc = typeof ascensions === 'number' && ascensions > 0 ? ` · ${ascensions} asc.` : '';
  return badge(`Rango ${position}/12${asc}`, position >= 10 ? 'violet' : 'info', 'crown');
}

export function createRanksView(ctx) {
  const el = document.getElementById('tab-ranks');
  let initialized = false;
  let loading = false;
  let data = null;
  let error = '';
  let accountFilter = '';

  function init() {
    el.innerHTML = `
      <div id="ranks-summary">${skeletonCards(3)}</div>
      <div class="card">
        <div class="card-head">
          <div>
            <h2>Escalera de rangos</h2>
            <p class="muted small">Una sola escalera, del Rango 1/12 al 12/12. Se sube ganando torneos diarios; al subir, el bruto vuelve a nivel 1.</p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="ranks-refresh">${icon('refresh', 14)}<span>Actualizar</span></button>
        </div>
        <div id="ranks-ladder" class="rank-ladder" role="list" aria-label="Escalera de rangos"></div>
      </div>
      <div class="grid-2">
        <div class="card">
                      <div class="card-head"><div><h2>Progreso por bruto</h2><p class="muted small">Requisitos: ganar los torneos diarios que marca tu rango. Si el sitio aún no ha expuesto las victorias, el progreso queda pendiente y no se estima.</p></div></div>
          <div id="ranks-brutes"></div>
        </div>
        <div class="card">
          <div class="card-head"><div><h2>Requisitos y reglas</h2><p class="muted small">Verificado en el código oficial (Zenoo/labrute).</p></div></div>
          <ul class="rules-list">
            <li>${icon('trophy', 15)} <span>Se sube de rango al ganar suficientes <strong>torneos diarios</strong>: 1 victoria en el rango 11, 12 en el rango 1.</span></li>
            <li>${icon('crown', 15)} <span>Tras subir de rango, el bruto <strong>vuelve a nivel 1</strong> y pierde nivel, destino, XP y victorias de torneo acumuladas.</span></li>
            <li>${icon('shield', 15)} <span>Conserva el primer bonus, el equipo básico y las recompensas de ascensión anteriores.</span></li>
            <li>${icon('star', 15)} <span>En el rango máximo se <strong>asciende</strong>: 12 + ascensiones victorias; se elige una mejora permanente.</span></li>
            <li>${icon('calendar', 15)} <span>Con un ascenso pendiente no se puede inscribir en el siguiente torneo diario.</span></li>
          </ul>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>Línea de tiempo de ascensos</h2><p class="muted small">Cambios detectados al comparar nivel y rango entre ejecuciones. Un reinicio de nivel no se trata como error.</p></div></div>
        <div id="ranks-timeline"></div>
      </div>`;

    el.addEventListener('click', (event) => {
      const target = event.target.closest('button, [data-open-brute]');
      if (!target) return;
      if (target.id === 'ranks-refresh') return void load();
      const brute = target.getAttribute('data-open-brute');
      if (brute) ctx.openBrute?.(brute);
    });
    initialized = true;
  }

  function renderSummary() {
    const wrap = el.querySelector('#ranks-summary');
    if (!wrap) return;
    if (error) {
      wrap.innerHTML = emptyState(error, 'alert', 'Comprueba la conexión con el panel y reintenta.');
      return;
    }
    const brutes = Array.isArray(data?.brutes) ? data.brutes : [];
    const known = brutes.filter((b) => b.rank !== null && b.rank !== undefined);
    const ascensions = known.reduce((acc, b) => acc + (b.ascensions ?? 0), 0);
    const timeline = Array.isArray(data?.timeline) ? data.timeline : [];
    const verifiedChanges = timeline.filter((t) => t.type !== 'level_reset_unknown').length;
    const cards = [
      { label: 'Brutos con rango verificado', value: `${known.length}/${brutes.length}`, sub: 'El resto queda pendiente hasta leer el rango del sitio', iconName: 'crown', tone: 'tone-amber' },
      { label: 'Ascensiones acumuladas', value: ascensions, sub: 'Recompensas permanentes verificadas', iconName: 'star', tone: 'tone-violet' },
      { label: 'Cambios de rango registrados', value: verifiedChanges, sub: `${timeline.length} evento(s) en la línea de tiempo`, iconName: 'chart', tone: 'tone-blue' },
    ];
    wrap.innerHTML = `<div class="stats-grid stats-grid-3">${cards
      .map(
        (c) =>
          `<div class="stat"><div class="stat-top"><span class="stat-label">${esc(c.label)}</span><span class="stat-icon ${c.tone}">${icon(c.iconName, 17)}</span></div><div class="stat-value">${esc(c.value)}</div><div class="stat-sub">${esc(c.sub)}</div></div>`,
      )
      .join('')}</div>`;
  }

  function renderLadder() {
    const wrap = el.querySelector('#ranks-ladder');
    if (!wrap) return;
    const ladder = Array.isArray(data?.ladder) ? [...data.ladder].reverse() : [];
    const brutes = (Array.isArray(data?.brutes) ? data.brutes : []).filter((b) => !accountFilter || ctx.matchesAccount?.(b.name) !== false);
    if (!ladder.length) {
      wrap.innerHTML = emptyState('Sin escalera de rangos disponible.', 'crown');
      return;
    }
    wrap.innerHTML = ladder
      .map((step) => {
        const atRank = brutes.filter((b) => b.rank === step.ranking);
        const isMax = step.isMax;
        return `<div class="rank-step ${isMax ? 'rank-step-max' : ''}" role="listitem" aria-label="Rango ${esc(step.position)}/12: ${esc(step.label)}">
          <span class="rank-step-num" aria-hidden="true">${esc(step.position)}</span>
          <div class="rank-step-main">
            <strong>Rango ${esc(step.position)}/12 · ${esc(step.label)}${isMax ? ' · máximo' : ''}</strong>
            <span class="muted small">${isMax ? `Ascenso: ${step.winsNeeded} + ascensiones victorias` : `${step.winsNeeded} victoria(s) de torneo para subir`}</span>
            <div class="rank-step-people">${
              atRank.length
                ? atRank.map((b) => `<button type="button" class="link-btn small" data-open-brute="${esc(b.name)}">${esc(b.name)}</button>`).join('')
                : '<span class="muted small">Sin brutos</span>'
            }</div>
          </div>
        </div>`;
      })
      .join('');
  }

  function renderBrutes() {
    const wrap = el.querySelector('#ranks-brutes');
    if (!wrap) return;
    const brutes = (Array.isArray(data?.brutes) ? data.brutes : []).filter((b) => !accountFilter || ctx.matchesAccount?.(b.name) !== false);
    if (!brutes.length) {
      wrap.innerHTML = emptyState('Sin brutos registrados.', 'brute', 'Sincroniza una cuenta desde «Cuentas».');
      return;
    }
    wrap.innerHTML = `<div class="rank-list">${brutes
      .map((b) => {
        const p = b.progress;
        const needed = p ? p.winsNeeded : null;
        const wins = p ? p.tournamentWins : null;
        const pct = needed && wins !== null ? Math.min(100, Math.round((wins / needed) * 100)) : 0;
        const progressText =
          wins === null
            ? 'Victorias de torneo: <strong>pendiente</strong> (el sitio aún no las muestra en la celda); no se estima el progreso'
            : `${wins} / ${needed} victorias de torneo${p?.remaining !== null && p?.remaining !== undefined ? ` · faltan ${p.remaining}` : ''}`;
        return `<div class="rank-row">
          <div class="rank-row-head">
            <button type="button" class="link-btn td-strong" data-open-brute="${esc(b.name)}">${esc(b.name)}</button>
            <span class="muted small">Nivel ${esc(b.level ?? '—')}</span>
            ${rankBadge(b.rank, b.ascensions)}
          </div>
          <div class="rank-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Progreso de ${esc(b.name)} hacia el siguiente rango">
            <svg class="rank-progress-svg" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="rank-progress-bar" x="0" y="0" width="${pct}" height="8" rx="4"></rect></svg>
          </div>
          <p class="muted small">${
            p
              ? `${esc(p.label)} → ${p.nextStep === 'ascend' ? 'ascender' : esc(p.nextLabel || '—')} · ${progressText}`
              : 'Rango pendiente de leer en el sitio: no se estima progreso.'
          }</p>
        </div>`;
      })
      .join('')}</div>`;
  }

  function renderTimeline() {
    const wrap = el.querySelector('#ranks-timeline');
    if (!wrap) return;
    const timeline = Array.isArray(data?.timeline) ? data.timeline : [];
    if (!timeline.length) {
      wrap.innerHTML = emptyState('Todavía no hay cambios de rango registrados.', 'crown', 'Se detectan automáticamente cuando un bruto vuelve a nivel 1 tras ganar torneos.');
      return;
    }
    wrap.innerHTML = `<div class="table-scroll"><table class="table data-table"><thead><tr><th>Cuándo</th><th>Bruto</th><th>Cambio</th><th>Rango</th><th>Nivel</th><th>Estado</th></tr></thead><tbody>${timeline
      .map((entry) => {
        const meta = CHANGE_META[entry.type] || ['Cambio', 'neutral', 'crown'];
        const rankText = `${entry.previousRank ?? '?'} → ${entry.newRank ?? '?'}`;
        return `<tr>
          <td><span class="nowrap">${esc(fmtDate(entry.at))}</span><div class="muted small">${esc(fmtRelative(entry.at))}</div></td>
          <td><button type="button" class="link-btn td-strong" data-open-brute="${esc(entry.brute)}">${esc(entry.brute)}</button></td>
          <td>${badge(meta[0], meta[1], meta[2])}</td>
          <td class="mono nowrap">${esc(rankText)}</td>
          <td class="mono nowrap">${esc(entry.previousLevel ?? '?')} → ${esc(entry.newLevel ?? '?')}</td>
          <td>${entry.verified ? badge('Verificado', 'success', 'check') : badge('Pendiente de verificar', 'warning', 'info')}</td>
        </tr>`;
      })
      .join('')}</tbody></table></div>`;
  }

  async function load() {
    if (!initialized || loading) return;
    loading = true;
    error = '';
    accountFilter = ctx.getAccountFilter ? ctx.getAccountFilter() : '';
    try {
      data = await api('/api/ranks');
    } catch (err) {
      if (err && err.status === 401) {
        loading = false;
        return;
      }
      error = err?.message || 'No se pudieron cargar los rangos.';
    } finally {
      loading = false;
    }
    renderSummary();
    renderLadder();
    renderBrutes();
    renderTimeline();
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
      if (event.type === 'rank_changed') {
        const d = event.data || {};
        if (d.change === 'rank_up') toast(`${event.brute || 'Un bruto'} sube de rango y vuelve a nivel 1.`, 'success', 'Subida de rango');
        else if (d.change === 'ascend') toast(`${event.brute || 'Un bruto'} ha ascendido y vuelve a nivel 1.`, 'success', 'Ascensión');
        else toast(`${event.brute || 'Un bruto'} ha vuelto a nivel 1; el rango no se pudo verificar.`, 'info', 'Reinicio de nivel');
        if (!el.hidden) void load();
      }
    },
  };
}
