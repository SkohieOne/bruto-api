// Vista «En vivo»: actividad por bruto en tiempo real (SSE), estado actual,
// combate en curso, último resultado y línea de tiempo de las últimas acciones.
// Render con requestAnimationFrame (throttling), estado acotado en memoria,
// estados de carga/vacío/error y ARIA live moderado.

import { api } from '../api.js';
import { badge, emptyState, esc, fmtDate, icon, skeletonCards } from '../ui.js';

const STATUS_META = {
  idle: { label: 'En reposo', tone: 'neutral', icon: 'clock' },
  fighting: { label: 'Combatiendo', tone: 'info', icon: 'runs' },
  leveling: { label: 'Subiendo nivel', tone: 'accent', icon: 'brutes' },
  tournament: { label: 'Torneo', tone: 'warning', icon: 'star' },
  paused: { label: 'Pausado', tone: 'warning', icon: 'alert' },
};

const OUTCOME_META = {
  win: { label: 'Victoria', tone: 'success' },
  loss: { label: 'Derrota', tone: 'danger' },
  unknown: { label: 'Pendiente de resultado', tone: 'neutral' },
};

const EVENT_ICON = {
  run_started: 'play',
  brute_started: 'brute',
  fight_started: 'runs',
  fight_finished: 'check',
  level_up_pending: 'star',
  level_up_chosen: 'star',
  tournament_started: 'star',
  tournament_registered: 'star',
  paused: 'alert',
  run_completed: 'check',
};

const TIMELINE_MAX = 60;
const ANNOUNCE_TYPES = new Set(['fight_finished', 'level_up_chosen', 'paused', 'run_completed', 'tournament_registered']);

function describe(event) {
  const d = event.data || {};
  const name = (value, max = 28) => {
    const text = typeof value === 'string' ? value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? `${text.slice(0, max)}…` : text || 'oponente';
  };
  switch (event.type) {
    case 'run_started':
      return `Ejecución iniciada (${d.mode === 'dry_run' ? 'simulación' : 'real'})`;
    case 'brute_started':
      return `Revisando bruto${typeof d.fightsLeft === 'number' ? ` · ${d.fightsLeft} combates` : ''}`;
    case 'fight_started':
      return d.planned
        ? `Simulación: combate planificado contra ${name(d.opponent)}`
        : `Combate iniciado contra ${name(d.opponent)}${typeof d.opponentLevel === 'number' ? ` (nivel ${d.opponentLevel})` : ''}`;
    case 'fight_finished': {
      if (d.planned) return 'Simulación: combate no enviado';
      const result = d.outcome === 'win' ? 'ganado' : d.outcome === 'loss' ? 'perdido' : 'con resultado desconocido';
      return `Combate ${result} contra ${name(d.opponent)}${typeof d.xpWon === 'number' ? ` · +${d.xpWon} XP` : ''}`;
    }
    case 'level_up_pending':
      return `Subida de nivel pendiente${typeof d.level === 'number' ? ` (nivel ${d.level})` : ''}`;
    case 'level_up_chosen':
      if (d.status === 'completed') return `Mejora elegida: ${name(d.choiceLabel, 40)}`;
      if (d.status === 'planned') return `Mejora recomendada: ${name(d.choiceLabel, 40)}`;
      return `Subida de nivel ${d.status === 'paused' ? 'pausada' : 'fallida'}`;
    case 'tournament_started':
      return d.planned ? 'Simulación: inscripción a torneo planificada' : 'Inscripción a torneo iniciada';
    case 'tournament_registered': {
      const labels = {
        registered: 'Torneo: inscrito',
        already: 'Torneo: ya inscrito',
        unavailable: 'Torneo no disponible',
        failed: 'Torneo: fallo al inscribir',
        planned: 'Simulación: torneo planificado',
      };
      return labels[d.outcome] || 'Torneo';
    }
    case 'paused':
      return `Pausa (${name(d.code, 30)}): ${name(d.message, 120)}`;
    case 'run_completed':
      return `Ejecución terminada: ${name(d.status, 30)} · ${d.fightsCompleted ?? 0} combates · ${d.wins ?? 0}V/${d.losses ?? 0}D`;
    default:
      return 'Evento';
  }
}

function statusMessage(state, info) {
  switch (state) {
    case 'connecting':
      return 'Conectando con la actividad en vivo…';
    case 'reconnecting':
      return `Reconectando… (intento ${info?.attempt ?? 1})`;
    case 'limited':
      return 'Demasiadas conexiones en vivo. Reintentando en unos segundos…';
    case 'error':
      return `Sin conexión en vivo. Reintentando en ${Math.max(1, Math.round((info?.retryInMs ?? 0) / 1000))} s…`;
    case 'unauthorized':
      return 'Tu sesión ha caducado. Vuelve a entrar para ver la actividad en vivo.';
    case 'closed':
      return 'Conexión en vivo cerrada.';
    default:
      return '';
  }
}

export function createLiveView(ctx) {
  const el = document.getElementById('tab-live');
  let initialized = false;
  let renderRaf = 0;
  let loadPromise = null;
  const state = {
    loaded: false,
    snapshot: null,
    brutes: new Map(),
    activeRun: null,
    counts: { brutes: 0, fighting: 0, leveling: 0, tournament: 0, paused: 0 },
    lastEventAt: null,
    timeline: [],
    status: 'connecting',
    statusInfo: {},
    error: '',
  };
  let announceText = '';
  let announceAt = 0;
  let announceTimer = 0;

  function init() {
    el.innerHTML = '<div id="live-root"></div><div class="sr-only" role="status" aria-live="polite" id="live-announce"></div>';
    el.addEventListener('click', onClick);
    initialized = true;
  }

  function onClick(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target) return;
    const action = target.getAttribute('data-action');
    if (action === 'retry-live') {
      ctx.reconnectLive?.();
    } else if (action === 'open-fight') {
      const id = target.getAttribute('data-id');
      if (id) ctx.openFight?.(id);
    }
  }

  function scheduleRender() {
    if (!initialized || renderRaf) return;
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0;
      render();
    });
  }

  function setSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    state.snapshot = snap;
    state.loaded = true;
    state.error = '';
    state.activeRun = snap.activeRun || null;
    state.lastEventAt = snap.lastEventAt || null;
    state.counts = snap.counts || state.counts;
    state.brutes = new Map();
    for (const brute of Array.isArray(snap.brutes) ? snap.brutes : []) {
      if (brute && typeof brute.name === 'string') state.brutes.set(brute.name, brute);
    }
    if (state.brutes.size > 0 && state.lastEventAt === null) state.lastEventAt = snap.updatedAt || null;
    scheduleRender();
  }

  function onHello(data) {
    state.status = 'open';
    state.statusInfo = {};
    if (data && state.lastEventAt === null) state.lastEventAt = data.time || null;
    scheduleRender();
  }

  function onStatus(status, info = {}) {
    state.status = status;
    state.statusInfo = info;
    scheduleRender();
  }

  function applyEvent(payload) {
    const event = payload?.event;
    if (!event || typeof event.type !== 'string') return;
    state.loaded = true;
    if (payload.counts) state.counts = payload.counts;
    if (payload.activeRun !== undefined) state.activeRun = payload.activeRun;
    const brute = payload.brute;
    if (brute && typeof brute.name === 'string') state.brutes.set(brute.name, brute);
    state.lastEventAt = event.ts || new Date().toISOString();
    const text = describe(event);
    state.timeline.unshift({
      seq: event.seq,
      ts: event.ts,
      type: event.type,
      brute: event.brute || null,
      text,
    });
    if (state.timeline.length > TIMELINE_MAX) state.timeline.length = TIMELINE_MAX;
    if (ANNOUNCE_TYPES.has(event.type)) announce(`${brute?.name || 'Ejecución'}: ${text}`);
    scheduleRender();
  }

  function announce(text) {
    // ARIA live moderado: como mucho un anuncio cada 4 s (el último manda).
    if (state.status !== 'open') return;
    const now = Date.now();
    const send = () => {
      announceTimer = 0;
      announceAt = Date.now();
      announceText = text;
      const node = document.getElementById('live-announce');
      if (node) node.textContent = announceText;
    };
    if (now - announceAt >= 4000) {
      if (announceTimer) clearTimeout(announceTimer);
      send();
    } else if (!announceTimer) {
      announceTimer = window.setTimeout(send, 4000 - (now - announceAt));
    }
  }

  function statusTone(stateName) {
    if (stateName === 'open') return 'online';
    if (stateName === 'connecting' || stateName === 'reconnecting') return 'pending';
    return 'offline';
  }

  function renderTimeline(items, limit) {
    if (!items.length) return '<p class="muted small">Sin acciones todavía.</p>';
    return `<ul class="live-timeline">${items
      .slice(0, limit)
      .map(
        (item) =>
          `<li class="live-tl-item"><span class="live-tl-icon" aria-hidden="true">${icon(EVENT_ICON[item.type] || 'info', 13)}</span><time class="live-tl-time muted small" datetime="${esc(item.ts || '')}" title="${esc(item.ts ? fmtDate(item.ts) : '')}">${esc(
            item.ts ? fmtDate(item.ts) : 'sin fecha',
          )}</time><span class="live-tl-text">${item.brute ? `<strong>${esc(item.brute)}</strong> · ` : ''}${esc(item.text)}</span></li>`,
      )
      .join('')}</ul>`;
  }

  function renderBruteCard(brute) {
    const meta = STATUS_META[brute.status] || STATUS_META.idle;
    const parts = [];
    parts.push(`<div class="live-brute-head"><h3>${esc(brute.name)}</h3>${badge(meta.label, meta.tone, meta.icon)}</div>`);
    if (brute.fight && brute.status === 'fighting') {
      const since = brute.fight.startedAt ? `hace <span data-since="${esc(brute.fight.startedAt)}">—</span>` : '';
      parts.push(
        `<p class="live-line"><span class="muted small">Combate ${brute.fight.planned ? 'planificado' : 'en curso'}:</span> <strong>${esc(
          brute.fight.opponent || 'oponente',
        )}</strong>${typeof brute.fight.opponentLevel === 'number' ? ` <span class="muted small">(nivel ${brute.fight.opponentLevel})</span>` : ''} <span class="muted small">${since}</span></p>`,
      );
    }
    if (brute.lastResult) {
      const result = OUTCOME_META[brute.lastResult.outcome] || OUTCOME_META.unknown;
      const extra = [
        typeof brute.lastResult.xpWon === 'number' ? `+${brute.lastResult.xpWon} XP` : null,
        brute.lastResult.opponent ? `vs ${esc(brute.lastResult.opponent)}` : null,
        brute.lastResult.planned ? 'simulación' : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const replayBtn =
        brute.lastResult.replaySaved && brute.lastResult.replayId
          ? `<button type="button" class="btn btn-secondary btn-sm" data-action="open-fight" data-id="${esc(brute.lastResult.replayId)}">${icon('play', 13)}<span>Ver repetición</span></button>`
          : '';
      parts.push(
        `<p class="live-line"><span class="muted small">Último combate:</span> ${badge(result.label, result.tone)} <span class="small">${extra}</span> ${replayBtn}</p>`,
      );
    }
    if (brute.levelUp && (brute.status === 'leveling' || brute.levelUp.status === 'paused' || brute.levelUp.status === 'failed')) {
      parts.push(
        `<p class="live-line small"><span class="muted">Subida de nivel:</span> ${esc(brute.levelUp.label || brute.levelUp.status)}</p>`,
      );
    }
    if (brute.paused && brute.status === 'paused') {
      parts.push(
        `<p class="live-line small live-warn"><span class="muted">Pausa:</span> ${esc(brute.paused.code)} — ${esc(brute.paused.message)}</p>`,
      );
    }
    if (Array.isArray(brute.timeline) && brute.timeline.length > 0) {
      parts.push(
        `<div class="live-brute-tl"><span class="muted small">Histórico del bruto (al conectar)</span>${renderTimeline(
          brute.timeline.map((entry) => ({ ...entry, brute: null })),
          4,
        )}</div>`,
      );
    }
    return `<article class="card live-brute" data-brute="${esc(brute.name)}" data-status="${esc(brute.status)}">${parts.join('')}</article>`;
  }

  function render() {
    if (!initialized) return;
    const root = document.getElementById('live-root');
    if (!root) return;
    const bannerMessage = state.status === 'open' ? '' : statusMessage(state.status, state.statusInfo);
    const brutes = [...state.brutes.values()].sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
    const connected = state.status === 'open';
    const head = `
      <div class="live-top">
        <div class="live-status-row">
          <span class="live-pill ${statusTone(state.status)}" id="live-conn-pill">
            <span class="live-dot" aria-hidden="true"></span>
            <span id="live-conn-text">${
              state.status === 'open'
                ? 'En directo'
                : state.status === 'connecting'
                  ? 'Conectando…'
                  : state.status === 'reconnecting' || state.status === 'error' || state.status === 'limited'
                    ? 'Reconectando…'
                    : 'Sin conexión'
            }</span>
          </span>
          <span class="muted small" id="live-last-event">Último evento: ${
            state.lastEventAt ? `hace <span data-since="${esc(state.lastEventAt)}">—</span>` : '—'
          }</span>
          <button type="button" class="btn btn-ghost btn-sm" id="live-reconnect" data-action="retry-live" title="Reinicia la conexión en vivo">${icon('refresh', 13)}<span>Reconectar</span></button>
        </div>
        <div class="live-stats" aria-label="Contadores de actividad">
          <div class="live-stat"><span class="live-stat-num">${state.counts.brutes ?? brutes.length}</span><span class="muted small">Brutos</span></div>
          <div class="live-stat"><span class="live-stat-num">${state.counts.fighting ?? 0}</span><span class="muted small">Combatiendo</span></div>
          <div class="live-stat"><span class="live-stat-num">${state.counts.leveling ?? 0}</span><span class="muted small">Subiendo nivel</span></div>
          <div class="live-stat"><span class="live-stat-num">${state.counts.tournament ?? 0}</span><span class="muted small">Torneo</span></div>
          <div class="live-stat"><span class="live-stat-num">${state.counts.paused ?? 0}</span><span class="muted small">Pausados</span></div>
        </div>
      </div>`;
    const banner = bannerMessage
      ? `<div class="live-banner ${state.status === 'unauthorized' ? 'is-error' : ''}" role="status" id="live-banner">
          ${icon('wifi', 15)}<span>${esc(bannerMessage)}</span>
          ${state.status === 'unauthorized' ? '' : `<button type="button" class="btn btn-secondary btn-sm" data-action="retry-live">${icon('refresh', 13)}<span>Reconectar ahora</span></button>`}
        </div>`
      : '';
    if (!state.loaded) {
      if (state.error) {
        root.innerHTML = `${head}${banner}<div class="card">${emptyState(state.error, 'alert', 'Comprueba la conexión con el panel y reintenta.')}
          <div class="action-row center-row"><button type="button" class="btn btn-secondary" data-action="retry-live">${icon('refresh', 15)}<span>Reintentar</span></button></div></div>`;
      } else {
        root.innerHTML = `${head}${banner}<div class="card"><p class="muted small" id="live-loading">Cargando actividad en vivo…</p>${skeletonCards(3)}</div>`;
      }
      return;
    }
    const runCard = state.activeRun
      ? `<div class="card live-run">
          <div class="live-run-row">
            ${badge('En ejecución', 'info', 'play')}
            <strong>${state.activeRun.mode === 'dry_run' ? 'Simulación (DRY_RUN)' : 'Modo real'}</strong>
            <span class="muted small">Iniciada hace <span data-since="${esc(state.activeRun.startedAt)}">—</span></span>
            ${state.activeRun.account ? `<span class="muted small">Cuenta: ${esc(state.activeRun.account)}</span>` : ''}
          </div>
        </div>`
      : '';
    const cards = brutes.length
      ? `<div class="live-grid" id="live-brutes">${brutes.map(renderBruteCard).join('')}</div>`
      : `<div class="card" id="live-empty">${emptyState(
          'Sin actividad todavía',
          'runs',
          'Cuando el bot inicie una ejecución (real o DRY_RUN) verás aquí el estado de cada bruto en tiempo real.',
        )}</div>`;
    // El bloque global solo aparece cuando hay acciones SSE reales: evita el
    // mensaje vacío contradictorio con las tarjetas que sí muestran actividad.
    const globalTimeline = state.timeline.length
      ? `<div class="card live-feed" id="live-feed">
          <div class="card-head"><div><h2>En directo (SSE)</h2><p class="muted small">Acciones recibidas mientras esta pantalla está abierta (máximo ${TIMELINE_MAX} en memoria). Cada una lleva fecha y hora.</p></div></div>
          ${renderTimeline(state.timeline, TIMELINE_MAX)}
        </div>`
      : '';
    root.innerHTML = `${head}${banner}${runCard}${cards}${globalTimeline}`;
    root.dataset.connected = connected ? 'true' : 'false';
  }

  function show() {
    if (!initialized) init();
    if (!state.loaded && !loadPromise) {
      loadPromise = api('/api/live')
        .then((data) => {
          if (data && Array.isArray(data.brutes)) setSnapshot(data);
        })
        .catch((err) => {
          if (err && err.status === 401) return;
          state.error = err?.message || 'No se pudo cargar la actividad en vivo.';
          scheduleRender();
        })
        .finally(() => {
          loadPromise = null;
        });
    }
    render();
  }

  return {
    show,
    setSnapshot,
    onHello,
    onStatus,
    onEvent: applyEvent,
  };
}
