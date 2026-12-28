// Vista Inicio: centro de mando. Responde en tres segundos si el bot necesita
// algo, cuándo corre, cómo fue la última ejecución y cómo van los brutos.

import { api } from '../api.js';
import { winsLossesChart, xpChart } from '../charts.js';
import { badge, createTable, esc, fmtDate, fmtDuration, icon, num, runBadge, skeletonCards, skeletonTable, toast } from '../ui.js';

const CHART_DAYS = { 7: 7, 14: 14 };

function localGameDay() {
  return new Date().toISOString().slice(0, 10);
}

function shortAge(iso) {
  if (!iso) return '—';
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 1) return 'hace un momento';
  if (mins < 60) return `hace ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.floor(hours / 24)} d`;
}

export function createDashboardView(ctx) {
  const el = document.getElementById('tab-dashboard');
  let initialized = false;
  let runsTable = null;
  let busyAuto = false;
  let chartDays = 7;
  let latest = null;

  function init() {
    el.innerHTML = `
      <div id="dash-alerts" class="dash-alerts" aria-live="polite"></div>
      <section class="cmd-hero card" aria-labelledby="dash-headline">
        <div class="cmd-hero-main">
          <p class="eyebrow">Estado del bot</p>
          <div class="cmd-headline-row">
            <span id="dash-dot" class="status-dot dot-idle" aria-hidden="true"></span>
            <h2 id="dash-headline">Cargando…</h2>
          </div>
          <p id="dash-detail" class="cmd-detail muted"></p>
          <div class="cmd-hero-actions">
            <button type="button" class="btn btn-secondary" data-run="dry-run">${icon('flask', 16)}<span>Simular</span></button>
            <button type="button" class="btn btn-primary" data-run="run">${icon('play', 16)}<span>Ejecutar ahora</span></button>
            <a class="btn btn-ghost" href="#runs" data-goto="runs">${icon('runs', 16)}<span>Ver ejecuciones</span></a>
          </div>
        </div>
        <div class="cmd-hero-side">
          <div class="cmd-panel" id="dash-when">
            <div class="cmd-panel-head"><span class="eyebrow">Cuándo corre</span><button type="button" class="link-btn" data-goto="automation">Horario</button></div>
            <p class="cmd-when" id="dash-next">—</p>
            <label class="mode-switch" for="dash-auto" title="Activa o pausa la ejecución programada diaria">
              <input type="checkbox" id="dash-auto" role="switch" />
              <span class="mode-switch-track" aria-hidden="true"></span>
              <span>Automático</span>
            </label>
          </div>
          <div class="cmd-panel">
            <div class="cmd-panel-head"><span class="eyebrow">Última ejecución</span><span id="dash-last-age" class="muted small"></span></div>
            <div class="cmd-last-grid" id="dash-last">
              <div><strong id="dash-last-fights">—</strong><span>combates</span></div>
              <div><strong id="dash-last-vd">—</strong><span>victorias / derrotas</span></div>
              <div><strong id="dash-last-xp">—</strong><span>XP</span></div>
              <div><strong id="dash-last-time">—</strong><span>duración</span></div>
            </div>
            <p class="muted small" id="dash-last-note"></p>
          </div>
        </div>
      </section>

      <section aria-labelledby="dash-today-title">
        <div class="section-head">
          <h2 id="dash-today-title">Hoy</h2>
          <span class="muted small" id="dash-today-date"></span>
        </div>
        <div class="stats-grid cmd-kpis" id="dash-stats"></div>
      </section>

      <section class="cmd-grid-2" aria-label="Actividad de los últimos días">
        <div class="card cmd-card">
          <div class="card-head">
            <div><h2>Victorias y derrotas</h2><p class="muted small">Por día de juego (UTC)</p></div>
            <div class="segmented segmented-sm" role="group" aria-label="Periodo del gráfico">
              <button type="button" class="seg-btn" data-chart-days="7" aria-pressed="true">7 días</button>
              <button type="button" class="seg-btn" data-chart-days="14" aria-pressed="false">14 días</button>
            </div>
          </div>
          <div id="dash-chart-wl"></div>
        </div>
        <div class="card cmd-card">
          <div class="card-head"><div><h2>XP por día</h2><p class="muted small">Experiencia ganada en combates</p></div></div>
          <div id="dash-chart-xp"></div>
        </div>
      </section>

      <section class="card cmd-card" aria-labelledby="dash-brutes-title">
        <div class="card-head">
          <div><h2 id="dash-brutes-title">Tus brutos</h2><p class="muted small">Nivel, XP, combates restantes y torneo de hoy</p></div>
          <button type="button" class="btn btn-ghost btn-sm" data-goto="brutes">Ver todos ${icon('chevron-right', 14)}</button>
        </div>
        <div id="dash-brutes" class="brute-rows"></div>
      </section>

      <section class="card cmd-card" aria-labelledby="dash-runs-title">
        <div class="card-head">
          <div><h2 id="dash-runs-title">Últimas ejecuciones</h2><p class="muted small">Historial reciente del bot</p></div>
          <button type="button" class="btn btn-ghost btn-sm" data-goto="runs">Ver todas ${icon('chevron-right', 14)}</button>
        </div>
        <div id="dash-runs"></div>
      </section>

      <details class="tech-details advanced-only" id="dash-tech">
        <summary>Detalles técnicos</summary>
        <div id="dash-tech-body" class="tech-body muted small"></div>
      </details>`;

    runsTable = createTable(el.querySelector('#dash-runs'), {
      rows: [],
      pageSize: 5,
      searchPlaceholder: 'Filtrar ejecuciones…',
      emptyText: 'Sin ejecuciones registradas todavía.',
      emptyHint: 'Lanza una simulación o espera a la próxima ejecución programada.',
      searchValue: (r) => `${r.startedAt || ''} ${r.status || ''} ${r.dryRun ? 'simulacion' : 'real'}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        {
          key: 'fecha',
          label: 'Inicio',
          sortValue: (r) => r.startedAt || '',
          render: (r) =>
            `<span class="nowrap">${esc(fmtDate(r.startedAt))}</span><div class="muted small">${r.dryRun ? 'Simulación' : 'Real'}${r.gameDate ? ` · ${esc(r.gameDate)}` : ''}</div>`,
        },
        { key: 'estado', label: 'Estado', sortValue: (r) => r.status || '', render: (r) => runBadge(r.status) },
        {
          key: 'combates',
          label: 'Combates',
          align: 'right',
          sortValue: (r) => r.fightsCompleted || 0,
          render: (r) => `<span class="mono">${esc(r.fightsCompleted)} / ${esc(r.fightsAttempted)}</span>`,
        },
        {
          key: 'vd',
          label: 'V / D',
          align: 'right',
          sortValue: (r) => (r.wins || 0) - (r.losses || 0),
          render: (r) => `<span class="mono">${esc(r.wins)} / ${esc(r.losses)}</span>`,
        },
        {
          key: 'xp',
          label: 'XP',
          align: 'right',
          sortValue: (r) => r.xpGained || 0,
          render: (r) => `<span class="mono">+${esc(r.xpGained)}</span>`,
        },
        {
          key: 'duracion',
          label: 'Duración',
          align: 'right',
          sortable: true,
          sortValue: (r) => (r.startedAt && r.finishedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : 0),
          render: (r) => `<span class="nowrap muted">${esc(fmtDuration(r.startedAt, r.finishedAt))}</span>`,
        },
      ],
    });

    el.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const goto = target.closest('[data-goto]');
      if (goto) {
        event.preventDefault();
        ctx.navigate(goto.getAttribute('data-goto'));
        return;
      }
      const runBtn = target.closest('[data-run]');
      if (runBtn) {
        ctx.runJob(runBtn.getAttribute('data-run'));
        return;
      }
      const brute = target.closest('[data-open-brute]');
      if (brute) {
        ctx.openBrute(brute.getAttribute('data-open-brute'));
        return;
      }
      const daysBtn = target.closest('[data-chart-days]');
      if (daysBtn) {
        chartDays = Number(daysBtn.getAttribute('data-chart-days')) === 14 ? 14 : 7;
        for (const btn of el.querySelectorAll('[data-chart-days]')) {
          btn.setAttribute('aria-pressed', btn === daysBtn ? 'true' : 'false');
        }
        if (latest) renderCharts(latest);
      }
    });

    el.addEventListener('change', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLElement) || input.id !== 'dash-auto' || busyAuto) return;
      void toggleAuto(input);
    });
    initialized = true;
  }

  async function toggleAuto(input) {
    const enable = input.checked;
    if (enable) {
      const ok = await ctx.confirm({
        title: 'Activar el modo automático',
        message: 'El bot se ejecutará cada día a la hora indicada. Si el modo real está activo, jugará combates reales. Puedes pausarlo cuando quieras.',
        confirmLabel: 'Activar automático',
        danger: false,
        iconName: 'calendar',
      });
      if (!ok) {
        input.checked = false;
        return;
      }
    }
    busyAuto = true;
    input.disabled = true;
    try {
      const sched = await api('/api/scheduler');
      const spec = sched.schedule || {};
      const res = await api('/api/scheduler', {
        method: 'POST',
        body: {
          enabled: enable,
          time: spec.time || '00:20',
          days: Array.isArray(spec.days) && spec.days.length ? spec.days : [0, 1, 2, 3, 4, 5, 6],
          jitterMaxSeconds: Number.isInteger(spec.jitterMaxSeconds) ? spec.jitterMaxSeconds : 300,
        },
      });
      toast(res.ok ? (enable ? 'Automático activado.' : 'Automático pausado.') : 'Guardado, pero el programador devolvió avisos.', res.ok ? 'success' : 'warning');
      ctx.refreshOverview();
    } catch (err) {
      input.checked = !enable;
      toast(err.message || 'No se pudo cambiar el modo automático.', 'error');
    } finally {
      busyAuto = false;
      input.disabled = false;
    }
  }

  function renderCharts(o) {
    const series = Array.isArray(o.series) ? o.series : [];
    const slice = series.slice(-CHART_DAYS[chartDays]);
    const wl = el.querySelector('#dash-chart-wl');
    const xp = el.querySelector('#dash-chart-xp');
    if (wl) wl.innerHTML = winsLossesChart(slice);
    if (xp) xp.innerHTML = xpChart(slice);
    void CHART_DAYS;
  }

  function renderAlerts(o, pending) {
    const wrap = el.querySelector('#dash-alerts');
    if (!wrap) return;
    const rows = [];
    for (const name of pending) {
      rows.push({
        tone: 'warning',
        title: `Mejora pendiente en ${name}`,
        message: 'Tu bruto ha subido de nivel. Elige la mejora para continuar.',
        action: `<button type="button" class="btn btn-primary btn-sm" data-open-brute="${esc(name)}">${icon('sparkles', 14)}<span>Elegir mejora</span></button>`,
      });
    }
    for (const alert of Array.isArray(o.alerts) ? o.alerts : []) {
      if (/nivel|level|mejora/i.test(`${alert.title} ${alert.message}`) && pending.length > 0) continue;
      const sessionLike = /sesi[oó]n|cuenta|captcha|2fa|renovar|reautent/i.test(`${alert.title} ${alert.message}`);
      rows.push({
        tone: alert.level === 'danger' ? 'danger' : alert.level === 'warning' ? 'warning' : 'info',
        title: alert.title,
        message: alert.message,
        action: sessionLike
          ? `<button type="button" class="btn btn-primary btn-sm" data-goto="accounts">${icon('refresh', 14)}<span>Renovar sesión</span></button>`
          : `<button type="button" class="btn btn-secondary btn-sm" data-goto="runs">${icon('info', 14)}<span>Ver ejecuciones</span></button>`,
      });
    }
    wrap.innerHTML = rows.length
      ? rows
          .map(
            (row) => `<div class="alert alert-${row.tone}">
              ${icon(row.tone === 'info' ? 'info' : 'alert', 18)}
              <div class="alert-body"><span class="alert-title">${esc(row.title)}</span><span class="alert-message">${esc(row.message)}</span></div>
              <div class="alert-actions">${row.action}</div>
            </div>`,
          )
          .join('')
      : '';
  }

  function renderBrutes(o) {
    const wrap = el.querySelector('#dash-brutes');
    if (!wrap) return;
    const brutes = Array.isArray(o.brutes) ? o.brutes : [];
    if (brutes.length === 0) {
      wrap.innerHTML = `<div class="empty-inline"><p>Todavía no hay brutos registrados.</p><p class="muted small">Añade una cuenta y sincroniza para descubrirlos.</p><button type="button" class="btn btn-secondary btn-sm" data-goto="accounts">Ir a Cuentas</button></div>`;
      return;
    }
    wrap.innerHTML = brutes
      .map((b) => {
        const level = b.level === null || b.level === undefined ? '—' : b.level;
        const left = b.fightsLeft === null || b.fightsLeft === undefined ? '—' : b.fightsLeft;
        const xp = typeof b.xpGained === 'number' ? `${num(b.xpGained)} XP` : '— XP';
        const badges = [
          b.levelUpPending ? badge('Mejora pendiente', 'warning', 'sparkles') : '',
          b.tournamentRegisteredToday ? badge('Torneo inscrito', 'success', 'trophy') : badge('Torneo sin inscribir', 'neutral', 'trophy'),
        ].join(' ');
        return `<button type="button" class="brute-row" data-open-brute="${esc(b.name)}">
          <span class="brute-avatar" aria-hidden="true">${esc(String(b.name || '?').slice(0, 1).toUpperCase())}</span>
          <span class="brute-row-main"><strong>${esc(b.name)}</strong><span class="muted small">${b.rank ? `Rango ${esc(b.rank)}` : 'Rango pendiente'} · ${xp}</span></span>
          <span class="brute-row-stat"><strong>Nv ${esc(level)}</strong><span class="muted small">nivel</span></span>
          <span class="brute-row-stat"><strong>${esc(left)}</strong><span class="muted small">combates restantes</span></span>
          <span class="brute-row-badges">${badges}</span>
        </button>`;
      })
      .join('');
  }

  function update(o) {
    if (!o) return;
    if (!initialized || !el.querySelector('#dash-stats')) {
      initialized = false;
      init();
    }
    latest = o;
    const pending = Array.isArray(o.pendingBrutes) ? o.pendingBrutes : [];
    const alerts = Array.isArray(o.alerts) ? o.alerts : [];
    const needsAttention = pending.length > 0 || alerts.some((a) => a.level === 'danger' || a.level === 'warning');
    const busyNow = Boolean(o.job?.active || o.lock?.active);

    const dot = el.querySelector('#dash-dot');
    const headline = el.querySelector('#dash-headline');
    const detail = el.querySelector('#dash-detail');
    if (dot) dot.className = `status-dot ${busyNow ? 'dot-blue' : needsAttention ? 'dot-amber' : 'dot-green'}`;
    if (headline) headline.textContent = busyNow ? 'Trabajando ahora' : needsAttention ? 'Necesita algo de ti' : 'Todo en orden';
    if (detail) {
      if (busyNow) {
        detail.textContent = 'El bot está en una ejecución. Puedes seguir el detalle en «En vivo».';
      } else if (pending.length > 0) {
        detail.textContent = `Hay ${pending.length} bruto${pending.length === 1 ? '' : 's'} con una mejora pendiente. Elige la mejora para seguir.`;
      } else if (needsAttention) {
        detail.textContent = 'Revisa las alertas de abajo y completa la acción sugerida.';
      } else {
        const real = o.settings && o.settings.dryRun === false;
        detail.textContent = real
          ? 'Sin alertas pendientes. El bot está listo para jugar combates reales cuando lo pidas o según el horario.'
          : 'Sin alertas pendientes. El modo simulación está activo: no se juegan combates reales.';
      }
    }
    renderAlerts(o, pending);
    for (const btn of el.querySelectorAll('[data-run]')) btn.disabled = busyNow;

    // ¿Cuándo corre?
    const schedule = o.schedule || { enabled: false, time: '00:20' };
    const next = el.querySelector('#dash-next');
    if (next) {
      next.textContent = schedule.enabled
        ? `Próxima ejecución a las ${schedule.time} (UTC), todos los días.`
        : 'Sin programación. Solo corre cuando lo lanzas a mano.';
    }
    const auto = el.querySelector('#dash-auto');
    if (auto) {
      auto.checked = Boolean(schedule.enabled);
      auto.disabled = busyAuto;
    }

    // ¿Cómo fue la última?
    const run = o.lastRun;
    const set = (id, text) => {
      const node = el.querySelector(id);
      if (node) node.textContent = text;
    };
    set('#dash-last-fights', run ? `${run.fightsCompleted ?? 0}/${run.fightsAttempted ?? 0}` : '—');
    set('#dash-last-vd', run ? `V${run.wins ?? 0} D${run.losses ?? 0}` : '—');
    set('#dash-last-xp', run ? `+${run.xpGained ?? 0}` : '—');
    set('#dash-last-time', run ? fmtDuration(run.startedAt, run.finishedAt) : '—');
    set('#dash-last-age', run?.startedAt ? shortAge(run.startedAt) : '');
    const lastNote = el.querySelector('#dash-last-note');
    if (lastNote) {
      lastNote.textContent = run
        ? `${run.dryRun ? 'Simulación' : 'Ejecución real'} · ${fmtDate(run.startedAt)}${run.levelUpsPaused ? ` · ${run.levelUpsPaused} mejora(s) pendiente(s)` : ''}`
        : 'Aún no hay ejecuciones registradas.';
    }

    // KPIs de hoy (día de juego UTC).
    const today = localGameDay();
    const entry = (o.series || []).find((s) => s.date === today) || { wins: 0, losses: 0, xp: 0 };
    const fightsToday = (entry.wins || 0) + (entry.losses || 0);
    const t = o.totals || {};
    set('#dash-today-date', `Día de juego ${today} (UTC) · ${t.brutes ?? 0} bruto(s)`);
    const kpis = [
      { label: 'Combates hoy', value: num(fightsToday), sub: fightsToday ? 'Victoria y derrota cuentan' : 'Todavía no hay combates hoy', iconName: 'sword', tone: '' },
      { label: 'Victorias hoy', value: num(entry.wins || 0), sub: fightsToday ? `${Math.round(((entry.wins || 0) / fightsToday) * 100)} % de victorias` : '—', iconName: 'star', tone: 'tone-green' },
      { label: 'Derrotas hoy', value: num(entry.losses || 0), sub: fightsToday ? `${Math.round(((entry.losses || 0) / fightsToday) * 100)} % de derrotas` : '—', iconName: 'alert', tone: 'tone-red' },
      { label: 'XP hoy', value: num(entry.xp || 0), sub: 'Experiencia en combates de hoy', iconName: 'automation', tone: 'tone-blue' },
      { label: 'Combates restantes', value: num(t.fightsLeft || 0), sub: 'Último estado conocido', iconName: 'clock', tone: 'tone-amber' },
    ];
    const stats = el.querySelector('#dash-stats');
    if (stats) {
      stats.innerHTML = kpis
        .map(
          (s) => `<div class="stat">
            <div class="stat-top"><span class="stat-label">${esc(s.label)}</span><span class="stat-icon ${s.tone}">${icon(s.iconName, 17)}</span></div>
            <div class="stat-value">${esc(s.value)}</div>
            <div class="stat-sub">${esc(s.sub)}</div>
          </div>`,
        )
        .join('');
    }

    renderCharts(o);
    renderBrutes(o);
    runsTable?.update(o.recentRuns || []);

    const tech = el.querySelector('#dash-tech-body');
    if (tech) {
      const lock = o.lock?.active ? `ocupado (pid ${o.lock.pid ?? '?'})` : o.lock?.stale ? 'bloqueo huérfano' : 'libre';
      const fresh = o.freshness || {};
      tech.innerHTML = `<dl class="tech-list">
        <dt>Bloqueo de ejecución</dt><dd>${esc(lock)}</dd>
        <dt>Estado interno</dt><dd><code>${esc(o.status || 'idle')}</code></dd>
        <dt>Trabajo activo</dt><dd>${esc(o.job?.active?.kind || 'ninguno')}</dd>
        <dt>Trabajos en cola</dt><dd>${esc(o.jobs?.pending ?? (o.job?.pending || 0))}</dd>
        <dt>Versión</dt><dd>${esc(o.version || '—')}</dd>
        <dt>Frescura</dt><dd>${esc(fresh.lastResult ? `${fresh.lastResult.mode} · ${fresh.lastResult.ok ? 'ok' : fresh.lastResult.error || 'error'}` : 'sin datos')}</dd>
      </dl>`;
    }
  }

  return {
    setMode() {
      if (initialized && latest) update(latest);
    },
    skeleton() {
      if (initialized && el.querySelector('#dash-stats')) return;
      el.innerHTML = `<div class="card cmd-hero">${skeletonTable(3)}</div>${skeletonCards(5)}<div class="cmd-grid-2"><div class="card">${skeletonTable(3)}</div><div class="card">${skeletonTable(3)}</div></div>`;
    },
    show() {
      if (!initialized) init();
      if (latest) update(latest);
    },
    update,
  };
}
