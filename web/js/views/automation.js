// Vista Automatización: editor del scheduler (systemd timer de usuario), notificaciones
// por evento con prueba de webhook y parámetros del bot.
// En Avanzado la información se agrupa en resumen + secciones plegables; Normal conserva su plantilla.

import { api } from '../api.js';
import { LEVEL_UP_STRATEGIES, strategyLabel } from '../../strategies.js';
import { AUTOMATION_FLOW, AUTOMATION_STEPS } from '../../automation.js';
import { badge, DAY_NAMES_LONG, DAY_NAMES_SHORT, esc, fmtDate, fmtDurationMs, fmtRelative, icon, setupAccordions, skeleton, toast } from '../ui.js';

const NOTIFY_EVENT_LABEL = {
  paused_auth: 'Sesión caducada',
  paused_challenge: 'Captcha o 2FA',
  paused_level_up: 'Subida de nivel pendiente',
  paused_rate_limit: 'Límite del sitio (rate limit)',
  paused_http: 'Error HTTP',
  paused_selector: 'Selector roto',
  run_completed: 'Ejecución completada',
  error: 'Error',
};

const NOTIFY_EVENT_HELP = {
  paused_auth: 'El bot se pausó porque la sesión no es válida.',
  paused_challenge: 'El sitio pide captcha o 2FA.',
  paused_level_up: 'Hay una mejora LEVEL UP esperando decisión.',
  paused_rate_limit: 'El sitio ha limitado las peticiones.',
  paused_http: 'Respuesta HTTP inesperada del sitio.',
  paused_selector: 'La página del juego cambió y no se encontró un elemento.',
  run_completed: 'Resumen al terminar cada ejecución real o simulación.',
  error: 'Fallos inesperados del bot.',
};

// Agrupación de eventos para el modo Avanzado (ningún grupo supera 3 casillas).
const NOTIFY_GROUPS = [
  { id: 'session', title: 'Sesión y acceso', events: ['paused_auth', 'paused_challenge'] },
  { id: 'flow', title: 'Mejoras y límites', events: ['paused_level_up', 'paused_creation', 'paused_rate_limit'] },
  { id: 'errors', title: 'Errores del sitio', events: ['paused_http', 'paused_selector', 'error'] },
  { id: 'run', title: 'Cierre de ejecución', events: ['run_completed'] },
];

// Etiquetas derivadas de la única fuente de verdad (/strategies.js).
const STRATEGY_LABELS = Object.fromEntries(LEVEL_UP_STRATEGIES.map((id) => [id, strategyLabel(id)]));

const UNIT_DAYS = [1, 2, 3, 4, 5, 6, 0];

// Descripciones sin jerga para el modo Normal; en Avanzado se usa el detalle técnico.
const NORMAL_STEP_DESC = {
  sync: 'Actualiza nivel, rango, armas y torneos de tus brutos cuando el dato está anticuado.',
  fights: 'Juega los combates diarios disponibles de cada bruto.',
  levelUp: 'Resuelve las mejoras pendientes con la estrategia que elijas.',
  tournament: 'Inscribe a cada bruto en el torneo diario cuando el sitio lo permite.',
};

const NORMAL_STEP_LABEL = {
  sync: 'Actualizar datos',
};

function timerLine(timer, skippedLabel = 'Control systemd desactivado en este entorno') {
  if (!timer) return '—';
  if (timer.skipped) return skippedLabel;
  if (timer.available === false) return 'systemd no disponible';
  if (!timer.installed) return 'No instalado';
  const parts = [timer.enabled ? 'habilitado' : 'deshabilitado', timer.active ? 'activo' : 'inactivo'];
  if (timer.nextRun) parts.push(`próxima ejecución: ${fmtDate(timer.nextRun)}`);
  return parts.join(' · ');
}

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

export function createAutomationView(ctx) {
  const el = document.getElementById('tab-automation');
  let initialized = false;
  let mode = ctx.getUiMode?.() || 'normal';
  let sched = null;
  let schedDirty = false;
  let notifyDirty = false;
  let settingsDirty = false;
  let savingStep = false;

  function syncMode() {
    const current = ctx.getUiMode?.() === 'advanced' ? 'advanced' : 'normal';
    if (current !== mode) {
      mode = current;
      initialized = false;
    }
  }

  function init() {
    syncMode();
    if (mode === 'advanced') initAdvanced();
    else initNormal();
    bindEvents();
    initialized = true;
  }

  function bindEvents() {
    el.querySelector('#automation-steps')?.addEventListener('change', onToggleStep);
    el.querySelector('#schedule-form')?.addEventListener('submit', onSaveSchedule);
    el.querySelector('#schedule-form')?.addEventListener('change', () => {
      schedDirty = true;
      const note = el.querySelector('#sched-note');
      if (note) note.textContent = 'Hay cambios sin aplicar.';
    });
    el.querySelector('#sched-reload')?.addEventListener('click', () => {
      schedDirty = false;
      loadScheduler(true).catch(() => undefined);
    });
    el.querySelector('#notify-form')?.addEventListener('submit', onSaveNotify);
    el.querySelector('#notify-form')?.addEventListener('change', () => {
      notifyDirty = true;
    });
    el.querySelector('#webhook-test-btn')?.addEventListener('click', testWebhook);
    el.querySelector('#settings-form')?.addEventListener('submit', onSaveSettings);
    el.querySelector('#settings-form')?.addEventListener('change', () => {
      settingsDirty = true;
    });
  }

  // -------------------------------------------------------------------------
  // Plantilla Normal (sin cambios de textos ni de estructura)
  // -------------------------------------------------------------------------

  function initNormal() {
    el.innerHTML = `
      <div class="card automation-now" id="automation-now">
        <div class="card-head">
          <div><h2>Qué hace el bot automáticamente</h2><p class="muted small">Cada interruptor se guarda al instante y se aplica en la próxima ejecución. Activar o desactivar aquí no ejecuta nada ahora mismo.</p></div>
          <span id="automation-saved" class="muted small automation-saved" role="status" aria-live="polite"></span>
        </div>
        <div id="automation-steps" class="automation-steps">${skeleton(4)}</div>
        <div class="automation-flow-wrap">
          <div class="section-title">Orden real del flujo</div>
          <ol id="automation-flow" class="automation-flow" aria-label="Orden de ejecución"></ol>
        </div>
        <div class="advanced-only automation-advanced">
          <div class="section-title">Última acción de cada paso</div>
          <div id="automation-last" class="kv-list"></div>
          <p class="muted small">Precedencia: lo fijado en una cuenta o en la ficha de un bruto manda sobre el interruptor global. La hora preferida del torneo y su jitter se ajustan en <button type="button" class="link-btn" data-goto-tab="settings">Ajustes</button>.</p>
        </div>
      </div>

      <div class="advanced-only" id="automation-advanced-cards">
      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div><h2 id="sched-card-title">Scheduler · systemd timer</h2><p id="sched-card-desc" class="muted small">Genera y activa unidades de usuario (<code>~/.config/systemd/user</code>) para la ejecución diaria. Requiere <code>loginctl enable-linger</code> para seguir funcionando sin sesión abierta.</p></div>
            <button type="button" class="btn btn-ghost btn-sm" id="sched-reload">${icon('refresh', 14)}<span>Recargar</span></button>
          </div>
          <form id="schedule-form" class="stack-sm" autocomplete="off">
            <label class="check"><input type="checkbox" id="sched-enabled"><span>Activar ejecución programada <small class="muted">Al activarla se crearán los timers al guardar.</small></span></label>
            <div class="form-grid">
              <label class="field"><span>Hora (UTC)</span><input type="time" id="sched-time" required></label>
              <label class="field"><span>Jitter máximo (segundos)</span><input type="number" id="sched-jitter" min="0" max="7200" step="1" required></label>
            </div>
            <fieldset>
              <legend>Días de ejecución</legend>
              <div class="days-row" id="sched-days" role="group" aria-label="Días de ejecución"></div>
            </fieldset>
            <div class="form-actions u-mt-4">
              <button type="submit" class="btn btn-primary" id="sched-save">${icon('calendar', 16)}<span>Guardar y aplicar timer</span></button>
              <span class="muted small" id="sched-note"></span>
            </div>
          </form>
          <div id="sched-result" class="result-box" hidden></div>
          <hr class="divider">
          <div class="section-title u-mb-8">Estado de la programación</div>
          <div id="scheduler-info" class="scheduler-grid">${skeleton(4)}</div>
        </div>

        <div class="card">
          <div class="card-head">
            <div><h2>Notificaciones</h2><p class="muted small">Las URLs y tokens de webhook viven solo en <code>.env</code> del servidor; nunca se muestran ni se envían al navegador.</p></div>
          </div>
          <div id="webhooks-list" class="kv-list"></div>
          <div class="section-title u-mt-14-mb-8">Avisar por evento</div>
          <form id="notify-form" class="stack-sm" autocomplete="off">
            <div class="checks-grid" id="notify-events"></div>
            <div class="form-actions u-mt-4">
              <button type="submit" class="btn btn-primary btn-sm">${icon('check', 15)}<span>Guardar eventos</span></button>
              <button type="button" class="btn btn-secondary btn-sm" id="webhook-test-btn">${icon('send', 15)}<span>Probar webhook</span></button>
            </div>
          </form>
          <div id="webhook-test-result" class="result-box" hidden></div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div><h2>Parámetros del bot</h2><p class="muted small">Se guardan en <code>.env</code> y se aplican en la próxima ejecución.</p></div>
          </div>
          <form id="settings-form" class="stack-sm" autocomplete="off">
            <div class="form-grid">
              <label class="field"><span>Modo de ejecución</span>
                <select id="setting-dryrun">
                  <option value="true">Simulación (DRY_RUN=true) — no juega</option>
                  <option value="false">Real (DRY_RUN=false) — juega combates</option>
                </select>
              </label>
              <label class="field"><span>Estrategia LEVEL UP global</span><select id="setting-strategy"></select></label>
            </div>
            <div class="form-actions u-mt-4">
              <button type="submit" class="btn btn-primary btn-sm" id="settings-save">${icon('check', 15)}<span>Guardar parámetros</span></button>
              <span class="muted small">El jitter se edita en el scheduler; los eventos, arriba.</span>
            </div>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><div><h2>Configuración de solo lectura</h2><p class="muted small">Resumen del entorno del servidor</p></div></div>
          <div id="settings-readonly" class="kv-list">${skeleton(4)}</div>
        </div>
      </div>
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Plantilla Avanzado: resumen + secciones plegables
  // -------------------------------------------------------------------------

  function initAdvanced() {
    el.innerHTML = `
      <section class="card density-summary" id="automation-summary" aria-labelledby="automation-summary-title">
        <div class="density-summary-main">
          <div class="hero-status">
            <span class="status-dot dot-green" id="automation-summary-dot" aria-hidden="true"></span>
            <h2 id="automation-summary-title">Automatización</h2>
          </div>
          <p class="muted" id="automation-summary-text">Cargando estado de la automatización…</p>
          <div class="hero-meta" id="automation-summary-meta"></div>
        </div>
      </section>

      <div class="density-sections" id="automation-sections">
        ${accordionSection({
          id: 'automation-sec-steps',
          title: 'Qué hace el bot',
          desc: 'Cada interruptor se guarda al instante y se aplica en la próxima ejecución.',
          open: true,
          body: `<span id="automation-saved" class="muted small automation-saved" role="status" aria-live="polite"></span>
            <div id="automation-steps" class="automation-steps">${skeleton(4)}</div>`,
        })}

        ${accordionSection({
          id: 'automation-sec-flow',
          title: 'Flujo y última actividad',
          desc: 'Orden real de los pasos y última acción registrada de cada uno.',
          body: `<section class="density-subsection">
              <h3 class="density-subtitle">Orden real del flujo</h3>
              <ol id="automation-flow" class="automation-flow" aria-label="Orden de ejecución"></ol>
            </section>
            <section class="density-subsection">
              <h3 class="density-subtitle">Última acción de cada paso</h3>
              <div id="automation-last" class="kv-list"></div>
              <p class="muted small">Precedencia: cuenta o bruto > interruptor global. La hora del torneo y su jitter se ajustan en <button type="button" class="link-btn" data-goto-tab="settings">Ajustes</button>.</p>
            </section>`,
        })}

        ${accordionSection({
          id: 'automation-sec-schedule',
          title: 'Horario',
          desc: 'Ejecución programada diaria con timers de usuario.',
          body: `<form id="schedule-form" class="stack-sm" autocomplete="off">
              <label class="check"><input type="checkbox" id="sched-enabled"><span>Activar ejecución programada</span></label>
              <div class="form-grid">
                <label class="field"><span>Hora (UTC)</span><input type="time" id="sched-time" required></label>
                <label class="field"><span>Jitter máximo (segundos)</span><input type="number" id="sched-jitter" min="0" max="7200" step="1" required></label>
              </div>
              <fieldset>
                <legend>Días de ejecución</legend>
                <div class="days-row" id="sched-days" role="group" aria-label="Días de ejecución"></div>
              </fieldset>
              <div class="form-actions">
                <button type="submit" class="btn btn-primary" id="sched-save">${icon('calendar', 16)}<span>Guardar y aplicar timer</span></button>
                <button type="button" class="btn btn-ghost btn-sm" id="sched-reload">${icon('refresh', 14)}<span>Recargar</span></button>
                <span class="muted small" id="sched-note"></span>
              </div>
            </form>
            <div id="sched-result" class="result-box" hidden></div>`,
        })}

        ${accordionSection({
          id: 'automation-sec-status',
          title: 'Estado y entorno',
          desc: 'Programación activa y datos de solo lectura del servidor.',
          body: `<section class="density-subsection">
              <h3 class="density-subtitle">Estado de la programación</h3>
              <div id="scheduler-info" class="scheduler-grid">${skeleton(4)}</div>
            </section>
            <section class="density-subsection">
              <h3 class="density-subtitle">Entorno del servidor</h3>
              <div id="settings-readonly" class="kv-list">${skeleton(4)}</div>
            </section>`,
        })}

        ${accordionSection({
          id: 'automation-sec-notify',
          title: 'Notificaciones',
          desc: 'Destinos configurados y eventos que generan aviso.',
          body: `<section class="density-subsection">
              <h3 class="density-subtitle">Destinos</h3>
              <div id="webhooks-list" class="kv-list"></div>
              <div class="form-actions">
                <button type="button" class="btn btn-secondary btn-sm" id="webhook-test-btn">${icon('send', 15)}<span>Probar webhook</span></button>
                <span class="muted small">Las URLs y tokens viven solo en <code>.env</code>.</span>
              </div>
              <div id="webhook-test-result" class="result-box" hidden></div>
            </section>
            <section class="density-subsection">
              <h3 class="density-subtitle">Eventos por tipo</h3>
              <form id="notify-form" class="stack-sm" autocomplete="off">
                <div class="notify-groups" id="notify-events"></div>
                <div class="form-actions">
                  <button type="submit" class="btn btn-primary btn-sm">${icon('check', 15)}<span>Guardar eventos</span></button>
                </div>
              </form>
            </section>`,
        })}

        ${accordionSection({
          id: 'automation-sec-risk',
          title: 'Parámetros y modo de ejecución',
          desc: 'Se guardan en .env; pasar a modo real juega combates reales y pide confirmación.',
          badgeHtml: badge('Riesgo: confirmación', 'warning', 'alert'),
          body: `<form id="settings-form" class="stack-sm" autocomplete="off">
              <div class="form-grid">
                <label class="field"><span>Modo de ejecución</span>
                  <select id="setting-dryrun">
                    <option value="true">Simulación (DRY_RUN=true) — no juega</option>
                    <option value="false">Real (DRY_RUN=false) — juega combates</option>
                  </select>
                </label>
                <label class="field"><span>Estrategia LEVEL UP global</span><select id="setting-strategy"></select></label>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn btn-primary btn-sm" id="settings-save">${icon('check', 15)}<span>Guardar parámetros</span></button>
                <span class="muted small" id="settings-note"></span>
              </div>
            </form>`,
        })}
      </div>`;

    setupAccordions(el);
  }

  function updateSummary() {
    const title = el.querySelector('#automation-summary-title');
    const text = el.querySelector('#automation-summary-text');
    const meta = el.querySelector('#automation-summary-meta');
    const dot = el.querySelector('#automation-summary-dot');
    if (!title || !text || !meta) return;
    const settings = ctx.getOverview()?.settings;
    if (!settings) {
      title.textContent = 'Automatización';
      text.textContent = 'Cargando estado de la automatización…';
      return;
    }
    const total = AUTOMATION_STEPS.length;
    const active = AUTOMATION_STEPS.filter((step) => stepEnabled(settings, step)).length;
    const schedule = sched?.schedule || {};
    const scheduleOn = Boolean(schedule.enabled);
    const hooks = settings.webhooks || {};
    const destinations = [hooks.webhookConfigured, hooks.telegramConfigured, hooks.levelUpWebhookConfigured].filter(Boolean).length;
    const eventsLabel = settings.notifyEvents === null ? 'todos los eventos' : `${(settings.notifyEvents || []).length} evento(s)`;
    const tone = active === total ? 'green' : active > 0 ? 'amber' : 'gray';
    title.textContent = active === total ? 'Automatización completa' : active > 0 ? 'Automatización parcial' : 'Automatización desactivada';
    if (dot) dot.className = `status-dot dot-${tone}`;
    text.textContent = `${active} de ${total} pasos activos; el horario está ${scheduleOn ? 'activado' : 'desactivado'}.`;
    meta.innerHTML = [
      badge(`${active}/${total} pasos activos`, active === total ? 'success' : active > 0 ? 'warning' : 'neutral', 'check'),
      badge(`Horario: ${scheduleOn ? `${schedule.time || '00:20'} UTC` : 'Desactivado'}`, scheduleOn ? 'info' : 'neutral', 'calendar'),
      badge(`Avisos: ${destinations} destino(s) · ${eventsLabel}`, destinations ? 'info' : 'neutral', 'bell'),
    ].join('');
  }

  // -------------------------------------------------------------------------
  // Scheduler
  // -------------------------------------------------------------------------

  function renderDayChips(days) {
    const wrap = el.querySelector('#sched-days');
    if (!wrap) return;
    wrap.innerHTML = UNIT_DAYS.map(
      (day) =>
        `<label class="day-chip"><input type="checkbox" name="sched-day" value="${day}" ${(days || []).includes(day) ? 'checked' : ''}>${DAY_NAMES_SHORT[day]}</label>`,
    ).join('');
  }

  function fillScheduleForm(spec) {
    el.querySelector('#sched-enabled').checked = Boolean(spec.enabled);
    el.querySelector('#sched-time').value = spec.time || '00:20';
    el.querySelector('#sched-jitter').value = spec.jitterMaxSeconds ?? 300;
    renderDayChips(spec.days || [0, 1, 2, 3, 4, 5, 6]);
  }

  function renderSchedulerInfo() {
    const wrap = el.querySelector('#scheduler-info');
    if (!wrap) return;
    if (!sched) {
      wrap.innerHTML = skeleton(3);
      updateSummary();
      return;
    }
    const schedule = sched.schedule || {};
    const days = (schedule.days || []).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    const internalMode = sched.mode === 'internal';
    const systemTimer = sched.systemTimer;
    const userTimer = sched.userTimer;
    const linger = sched.linger;
    const titleEl = el.querySelector('#sched-card-title');
    const descEl = el.querySelector('#sched-card-desc');
    if (titleEl) titleEl.textContent = internalMode ? 'Scheduler · interno (contenedor)' : 'Scheduler · systemd timer';
    if (descEl) {
      descEl.innerHTML = internalMode
        ? 'El scheduler corre dentro del proceso del panel: no necesita systemd ni linger. Los horarios se aplican al guardar.'
        : 'Genera y activa unidades de usuario (<code>~/.config/systemd/user</code>) para la ejecución diaria. Requiere <code>loginctl enable-linger</code> para seguir funcionando sin sesión abierta.';
    }
    const accountSchedules = (sched.accounts || []).filter((account) => account.schedule && account.schedule.enabled && !account.excluded);
    const cards = [
      {
        title: 'Horario global',
        iconName: 'calendar',
        badgeHtml: schedule.enabled ? badge('Activado', 'success') : badge('Desactivado', 'neutral'),
        lines: schedule.enabled
          ? [
              `Hora: ${esc(schedule.time)} UTC`,
              `Días: ${esc(days.map((d) => DAY_NAMES_LONG[d] || d).join(', '))}`,
              `Jitter: hasta ${esc(schedule.jitterMaxSeconds)} s`,
            ]
          : ['Sin ejecución programada.'],
      },
      {
        title: internalMode ? 'Scheduler interno' : 'Timer de usuario',
        iconName: 'clock',
        badgeHtml: userTimer && userTimer.active ? badge('Activo', 'success') : badge('Inactivo', 'neutral'),
        lines: [
          esc(internalMode ? timerLine(userTimer, 'Scheduler interno detenido') : timerLine(userTimer)),
          ...(internalMode && sched.internal && sched.internal.lastFire
            ? [`Último disparo: ${esc(fmtDate(sched.internal.lastFire.at))} · ${sched.internal.lastFire.queued ? 'en cola' : 'omitido'} (${esc(sched.internal.lastFire.unit)})`]
            : []),
        ],
      },
      internalMode
        ? {
            title: 'Timer del sistema',
            iconName: 'system',
            badgeHtml: badge('No aplica', 'neutral'),
            lines: ['En contenedor no se usan timers de systemd.'],
          }
        : {
            title: 'Timer del sistema (antiguo)',
            iconName: 'system',
            badgeHtml:
              systemTimer && systemTimer.installed
                ? badge(systemTimer.installed ? 'Instalado' : 'No instalado', systemTimer.enabled ? 'warning' : 'neutral')
                : badge('No instalado', 'neutral'),
            lines: [
              esc(timerLine(systemTimer)),
              systemTimer && systemTimer.installed ? 'Si existe, desactívalo para no duplicar ejecuciones.' : 'El panel usa timers de usuario.',
            ],
          },
      internalMode
        ? {
            title: 'Linger y cron',
            iconName: 'shield',
            badgeHtml: badge('No requerido', 'success'),
            lines: ['El scheduler interno vive mientras el contenedor está activo.'],
          }
        : {
            title: 'Linger y cron',
            iconName: 'shield',
            badgeHtml: linger === false ? badge('Linger desactivado', 'warning') : badge('Correcto', 'success'),
            lines: [
              linger === null
                ? 'No se pudo comprobar linger.'
                : linger
                  ? 'Linger activado: los timers corren sin sesión abierta.'
                  : 'Ejecuta: sudo loginctl enable-linger ' + '<usuario>',
              sched.cron && sched.cron.configured
                ? `Cron detectado (${esc(sched.cron.entries)} entrada(s)); revisa que no duplique al timer.`
                : 'Sin entradas de cron conocidas.',
            ],
          },
      {
        title: internalMode ? 'Unidades lógicas' : 'Unidades',
        iconName: 'folder',
        badgeHtml: badge(internalMode ? 'scheduler interno' : 'systemd --user', 'neutral'),
        lines: [
          `${internalMode ? 'Modo' : 'Directorio'}: <code>${esc(sched.unitDir)}</code>`,
          ...(internalMode && sched.internal && Array.isArray(sched.internal.entries)
            ? sched.internal.entries.map((entry) => `${esc(entry.unit)} · próxima: ${esc(fmtDate(entry.nextRun))}`)
            : []),
        ],
      },
      {
        title: 'Horarios por cuenta',
        iconName: 'accounts',
        badgeHtml: badge(`${accountSchedules.length} activo(s)`, accountSchedules.length ? 'info' : 'neutral'),
        lines:
          accountSchedules.length > 0
            ? accountSchedules.map(
                (account) =>
                  `${esc(account.label)}: ${esc(account.schedule.time)} UTC${account.schedule.days.length === 7 ? ' (todos los días)' : ''}`,
              )
            : ['Ninguna cuenta tiene horario propio activado. Se usa el horario global.'],
      },
    ];
    wrap.innerHTML = cards
      .map(
        (card) => `<div class="sched-item">
          <div class="sched-title">${icon(card.iconName, 16)}<span>${esc(card.title)}</span> ${card.badgeHtml}</div>
          ${card.lines.map((line) => `<span class="muted small">${line}</span>`).join('')}
        </div>`,
      )
      .join('');
    updateSummary();
  }

  async function loadScheduler(notify = false) {
    sched = await api('/api/scheduler');
    if (!schedDirty) fillScheduleForm(sched.schedule || {});
    renderSchedulerInfo();
    if (notify) toast('Estado del scheduler actualizado.', 'success');
  }

  function renderApplyResult(result) {
    const box = el.querySelector('#sched-result');
    if (!box || !result) return;
    box.hidden = false;
    box.className = `result-box ${result.ok ? 'result-ok' : 'result-err'}`;
    const lines = [];
    lines.push(
      `<div class="result-row">${result.ok ? badge('Aplicado', 'success', 'check') : badge('Con errores', 'danger', 'alert')}<span class="muted small">Directorio: <code>${esc(result.unitDir)}</code></span></div>`,
    );
    if (Array.isArray(result.units) && result.units.length > 0) {
      lines.push(
        `<ul class="onboarding-list u-m-0">${result.units
          .map(
            (unit) =>
              `<li><strong class="mono">${esc(unit.unit)}</strong> · ${unit.kind === 'account' ? `cuenta ${esc(unit.accountId)}` : 'global'} · próxima: ${esc(fmtDate(unit.nextRun))}</li>`,
          )
          .join('')}</ul>`,
      );
    }
    if (Array.isArray(result.removed) && result.removed.length > 0)
      lines.push(`<span class="muted small">Unidades retiradas: ${esc(result.removed.join(', '))}</span>`);
    if (result.systemctl && result.systemctl.skipped)
      lines.push(
        `<span class="muted small">${sched && sched.mode === 'internal' ? 'Scheduler interno: horarios recargados en el proceso del panel.' : 'systemctl no se invocó (SCHEDULER_CTL=off): solo se escribieron los archivos de unidad.'}</span>`,
      );
    if (result.systemctl && Array.isArray(result.systemctl.errors) && result.systemctl.errors.length > 0) {
      lines.push(`<div class="form-error">${result.systemctl.errors.map((err) => esc(err)).join('<br>')}</div>`);
      lines.push(
        '<span class="muted small">Si el error es de systemd de usuario, comprueba <code>loginctl enable-linger</code> y que exista <code>/run/user/&lt;uid&gt;/bus</code>. Las unidades quedan escritas y se activarán al recargar.</span>',
      );
    }
    if (Array.isArray(result.warnings) && result.warnings.length > 0)
      lines.push(`<span class="form-warning">${result.warnings.map((w) => esc(w)).join('<br>')}</span>`);
    box.innerHTML = lines.join('');
  }

  async function onSaveSchedule(event) {
    event.preventDefault();
    const button = el.querySelector('#sched-save');
    const enabled = el.querySelector('#sched-enabled').checked;
    const time = el.querySelector('#sched-time').value;
    const jitter = Number(el.querySelector('#sched-jitter').value);
    const days = [...el.querySelectorAll('input[name="sched-day"]:checked')].map((input) => Number(input.value));

    if (!/^\d{2}:\d{2}$/.test(time)) {
      toast('Indica una hora válida en formato HH:MM.', 'warning');
      return;
    }
    if (!Number.isInteger(jitter) || jitter < 0 || jitter > 7200) {
      toast('El jitter debe ser un entero entre 0 y 7200 segundos.', 'warning');
      return;
    }
    if (days.length === 0) {
      toast('Selecciona al menos un día de ejecución.', 'warning');
      return;
    }
    if (enabled) {
      const ok = await ctx.confirm({
        title: 'Activar la ejecución programada',
        message: `El bot se ejecutará automáticamente a las ${time} UTC (${days.length} día(s) por semana) con el horario configurado. Si DRY_RUN está desactivado, jugará combates reales. Puedes desactivarlo en cualquier momento desde este panel.`,
        confirmLabel: 'Activar y aplicar',
        danger: false,
        iconName: 'calendar',
      });
      if (!ok) return;
    }
    button.disabled = true;
    try {
      const res = await api('/api/scheduler', { method: 'POST', body: { enabled, time, days, jitterMaxSeconds: jitter } });
      schedDirty = false;
      renderApplyResult(res.result);
      toast(
        res.ok ? 'Scheduler guardado y aplicado.' : 'Scheduler guardado, pero systemctl devolvió errores.',
        res.ok ? 'success' : 'warning',
      );
      const note = el.querySelector('#sched-note');
      if (note) note.textContent = '';
      await loadScheduler(false);
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudo guardar el scheduler.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Qué hace la ejecución automática (interruptores desde la fuente única)
  // ---------------------------------------------------------------------------

  function stepEnabled(settings, step) {
    if (!settings) return step.defaultValue;
    if (step.id === 'tournament') return settings.autoTournamentRegister !== false && settings.runTournaments !== false;
    const value = settings[step.configField];
    return value === undefined ? step.defaultValue : value !== false;
  }

  function renderAutomation() {
    const o = ctx.getOverview();
    const settings = o?.settings;
    const stepLabel = (step) => NORMAL_STEP_LABEL[step.id] || step.label;
    const stepDesc = (step) => (mode === 'normal' && NORMAL_STEP_DESC[step.id]) || step.description;
    const wrap = el.querySelector('#automation-steps');
    const flowWrap = el.querySelector('#automation-flow');
    if (!wrap || !flowWrap) return;
    if (!settings) {
      wrap.innerHTML = skeleton(4);
      flowWrap.innerHTML = '';
      return;
    }
    if (savingStep) return;
    wrap.innerHTML = AUTOMATION_STEPS.map((step) => {
      const on = stepEnabled(settings, step);
      return `
        <div class="automation-step ${on ? 'is-on' : 'is-off'}" data-step="${esc(step.id)}">
          <div class="automation-step-main">
            <label class="check automation-step-label" for="auto-step-${esc(step.id)}">
              <input type="checkbox" id="auto-step-${esc(step.id)}" role="switch" data-step-field="${esc(step.configField)}" aria-describedby="auto-step-${esc(step.id)}-desc" ${on ? 'checked' : ''}>
              <span>${esc(stepLabel(step))}</span>
            </label>
            <p class="muted small" id="auto-step-${esc(step.id)}-desc">${esc(stepDesc(step))}</p>
          </div>
          <div class="automation-step-side">
            ${badge(on ? 'Activo' : 'Omitido', on ? 'success' : 'neutral')}
            <span class="muted small">${on ? 'Se aplica en la próxima ejecución' : 'No se ejecutará'}</span>
          </div>
        </div>`;
    }).join('');

    const activeIds = new Set(AUTOMATION_STEPS.filter((step) => stepEnabled(settings, step)).map((step) => step.id));
    flowWrap.innerHTML = AUTOMATION_FLOW.map((item, index) => {
      const isSummary = item.id === 'summary';
      const active = isSummary ? activeIds.size > 0 : activeIds.has(item.id);
      return `<li class="flow-step ${active ? 'is-active' : 'is-off'}" data-flow-step="${esc(item.id)}">
        <span class="flow-num" aria-hidden="true">${index + 1}</span>
        <span class="flow-label">${esc(item.id === 'sync' ? 'Actualizar datos' : item.label)}</span>
        ${badge(active ? 'Activo' : 'Omitido', active ? 'success' : 'neutral')}
      </li>`;
    }).join('');

    const lastWrap = el.querySelector('#automation-last');
    if (lastWrap) {
      const last = o?.automationLast || {};
      lastWrap.innerHTML = AUTOMATION_STEPS.map((step) => {
        const entry = last[step.id];
        const value = entry
          ? `${esc(entry.text)} <span class="muted">(${esc(fmtRelative(entry.at))})</span>`
          : '<span class="muted">Sin actividad registrada</span>';
        return `<div class="kv" data-last-step="${esc(step.id)}"><span>${esc(stepLabel(step))}</span><span class="small">${value}</span></div>`;
      }).join('');
    }
    updateSummary();
  }

  async function onToggleStep(event) {
    const input = event.target instanceof Element ? event.target.closest('input[data-step-field]') : null;
    if (!(input instanceof HTMLInputElement)) return;
    const step = AUTOMATION_STEPS.find((item) => item.configField === input.dataset.stepField);
    if (!step) return;
    const wanted = input.checked;
    const status = el.querySelector('#automation-saved');
    savingStep = true;
    input.disabled = true;
    input.closest('.automation-step')?.classList.add('is-saving');
    if (status) status.textContent = `Guardando ${step.label}…`;
    try {
      await api('/api/config', { method: 'POST', body: { [step.configField]: wanted } });
      if (status) status.textContent = `Guardado: ${step.label} ${wanted ? 'activado' : 'desactivado'}. Se aplica en la próxima ejecución.`;
      toast(`${step.label}: ${wanted ? 'activado' : 'desactivado'}.`, 'success');
      savingStep = false;
      await ctx.refreshOverview();
    } catch (err) {
      input.checked = !wanted;
      if (status) status.textContent = err.message || 'No se pudo guardar el interruptor.';
      toast(err.message || `No se pudo guardar ${step.label}.`, 'error');
    } finally {
      savingStep = false;
      input.disabled = false;
      input.closest('.automation-step')?.classList.remove('is-saving');
      renderAutomation();
    }
  }

  function notifyEventField(name, selected) {
    const checked = selected === null || selected.has(name);
    return `<label class="check" title="${esc(NOTIFY_EVENT_HELP[name] || '')}"><input type="checkbox" name="notify-event" value="${esc(name)}" ${checked ? 'checked' : ''}><span>${esc(NOTIFY_EVENT_LABEL[name] || name)}<small class="muted">${esc(NOTIFY_EVENT_HELP[name] || name)}</small></span></label>`;
  }

  function renderNotifications() {
    const o = ctx.getOverview();
    const settings = o?.settings;
    if (!settings) return;
    const hooks = settings.webhooks || {};
    const hookRows = [
      [
        'Webhook principal',
        hooks.webhookConfigured
          ? badge(`Configurado (${hooks.webhookKind || 'genérico'})`, 'success', 'check')
          : badge('No configurado', 'neutral'),
      ],
      ['Telegram', hooks.telegramConfigured ? badge('Configurado', 'success', 'check') : badge('No configurado', 'neutral')],
      [
        'Webhook de LEVEL UP',
        hooks.levelUpWebhookConfigured ? badge('Configurado', 'success', 'check') : badge('No configurado', 'neutral'),
      ],
    ];
    el.querySelector('#webhooks-list').innerHTML = hookRows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span>${v}</div>`).join('');

    if (!notifyDirty) {
      const selected = settings.notifyEvents === null ? null : new Set(settings.notifyEvents || []);
      const events = settings.availableNotifyEvents || [];
      const wrap = el.querySelector('#notify-events');
      if (mode === 'advanced') {
        const grouped = new Set();
        const sections = NOTIFY_GROUPS.map((group) => {
          const names = group.events.filter((name) => events.includes(name));
          for (const name of names) grouped.add(name);
          if (names.length === 0) return '';
          return `<fieldset class="notify-group">
            <legend class="density-subtitle">${esc(group.title)}</legend>
            <div class="checks-grid">${names.map((name) => notifyEventField(name, selected)).join('')}</div>
          </fieldset>`;
        });
        const rest = events.filter((name) => !grouped.has(name));
        if (rest.length > 0) {
          sections.push(
            `<fieldset class="notify-group"><legend class="density-subtitle">Otros</legend><div class="checks-grid">${rest.map((name) => notifyEventField(name, selected)).join('')}</div></fieldset>`,
          );
        }
        wrap.className = 'notify-groups';
        wrap.innerHTML = sections.join('');
      } else {
        wrap.className = 'checks-grid';
        wrap.innerHTML = events.map((name) => notifyEventField(name, selected)).join('');
      }
    }
    updateSummary();
  }

  async function onSaveNotify(event) {
    event.preventDefault();
    const all = [...el.querySelectorAll('input[name="notify-event"]')];
    const checked = all.filter((input) => input.checked).map((input) => input.value);
    if (checked.length === 0) {
      toast('Selecciona al menos un evento (si no, no se enviaría ningún aviso).', 'warning');
      return;
    }
    const body = { notifyEvents: checked.length === all.length ? null : checked };
    try {
      await api('/api/config', { method: 'POST', body });
      notifyDirty = false;
      toast(checked.length === all.length ? 'Se avisará de todos los eventos.' : `Se avisará de ${checked.length} evento(s).`, 'success');
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudieron guardar los eventos.', 'error');
    }
  }

  async function testWebhook(event) {
    const button = event.currentTarget;
    const box = el.querySelector('#webhook-test-result');
    button.disabled = true;
    button.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>Probando…</span>`;
    box.hidden = true;
    try {
      const res = await api('/api/webhook/test', { method: 'POST' });
      box.hidden = false;
      if (res.error === 'no_webhook_configured') {
        box.className = 'result-box result-err';
        box.innerHTML = `<div class="result-row">${badge('Sin destino', 'warning', 'alert')}<span>No hay ningún webhook ni Telegram configurado en <code>.env</code>.</span></div><span class="muted small">Añade <code>WEBHOOK_URL</code> (o <code>TELEGRAM_BOT_TOKEN</code> + <code>TELEGRAM_CHAT_ID</code>) y reinicia el panel.</span>`;
        toast('No hay webhook configurado.', 'warning');
        return;
      }
      const results = Array.isArray(res.results) ? res.results : [];
      box.className = `result-box ${res.ok ? 'result-ok' : 'result-err'}`;
      const rows = results
        .map(
          (r) => `<div class="result-row">
            ${r.ok ? badge('Entregado', 'success', 'check') : badge('Falló', 'danger', 'alert')}
            <strong>${esc(r.channel)}</strong><span class="mono muted small">${esc(r.kind)}</span>
            <span class="muted small">HTTP ${r.status ?? '—'} · ${esc(r.attempts)} intento(s) · ${esc(fmtDurationMs(r.durationMs))}</span>
          </div>${r.error ? `<span class="form-error">${esc(r.error)}</span>` : ''}`,
        )
        .join('');
      box.innerHTML = `${rows}<span class="muted small">Evento de prueba enviado a las ${esc(fmtDate(res.testedAt))} (${esc(fmtRelative(res.testedAt))}).</span>`;
      toast(res.ok ? 'Webhook probado correctamente.' : 'La prueba del webhook falló. Revisa el detalle.', res.ok ? 'success' : 'error');
    } catch (err) {
      box.hidden = false;
      box.className = 'result-box result-err';
      box.innerHTML = `<span class="form-error">${esc(err.message || 'No se pudo probar el webhook.')}</span>`;
      toast(err.message || 'No se pudo probar el webhook.', 'error');
    } finally {
      button.disabled = false;
      button.innerHTML = `${icon('send', 15)}<span>Probar webhook</span>`;
    }
  }

  // -------------------------------------------------------------------------
  // Parámetros del bot
  // -------------------------------------------------------------------------

  function renderSettings() {
    const o = ctx.getOverview();
    const settings = o?.settings;
    if (!settings) return;
    const strategySelect = el.querySelector('#setting-strategy');
    const webhookReady = Boolean(settings.webhooks?.levelUpWebhookConfigured);
    if (!settingsDirty) {
      strategySelect.innerHTML = LEVEL_UP_STRATEGIES
        .map((value) => {
          const disabled = value === 'webhook' && !webhookReady && settings.levelUpStrategy !== 'webhook';
          return `<option value="${value}" ${settings.levelUpStrategy === value ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${esc(STRATEGY_LABELS[value] || value)}${disabled ? ' — no configurado' : ''}</option>`;
        })
        .join('');
      el.querySelector('#setting-dryrun').value = settings.dryRun ? 'true' : 'false';
    }
    const server = o?.server || {};
    const rows = [
      ['URL del sitio', `<code>${esc(settings.siteUrl)}</code>`],
      ['Escucha del panel', `<code>${esc(server.host || '—')}:${esc(server.port ?? '—')}</code>`],
      ['TLS nativo', server.tls ? badge('Activado', 'success') : badge('Desactivado', 'neutral')],
      ['Proxy inverso confiable', server.trustProxy ? badge('Sí (X-Forwarded-*)', 'info') : badge('No', 'neutral')],
      ['Jitter programado', `${esc(settings.scheduleJitterMaxSeconds)} s`],
      ['Eventos de aviso', settings.notifyEvents === null ? 'Todos' : `${settings.notifyEvents.length} seleccionado(s)`],
    ];
    el.querySelector('#settings-readonly').innerHTML = rows
      .map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span class="small">${v}</span></div>`)
      .join('');
    updateSummary();
  }

  async function onSaveSettings(event) {
    event.preventDefault();
    const button = el.querySelector('#settings-save');
    const dryRun = el.querySelector('#setting-dryrun').value === 'true';
    const levelUpStrategy = el.querySelector('#setting-strategy').value;
    if (!dryRun) {
      const ok = await ctx.confirm({
        title: 'Desactivar DRY_RUN',
        message: 'El bot pasará a jugar combates reales en el sitio cuando se ejecute (manual o programado). ¿Guardar el modo real?',
        confirmLabel: 'Guardar modo real',
        danger: true,
      });
      if (!ok) return;
    }
    button.disabled = true;
    try {
      await api('/api/config', { method: 'POST', body: { dryRun, levelUpStrategy } });
      settingsDirty = false;
      toast('Parámetros guardados.', 'success');
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudieron guardar los parámetros.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  return {
    setMode(next) {
      const value = next === 'advanced' ? 'advanced' : 'normal';
      if (value === mode) return;
      mode = value;
      initialized = false;
    },
    skeleton() {
      el.innerHTML =
        mode === 'advanced'
          ? `<section class="card density-summary">${skeleton(3)}</section><div class="card">${skeleton(6)}</div>`
          : `<div class="grid-2"><div class="card">${skeleton(6)}</div><div class="card">${skeleton(6)}</div></div>`;
    },
    show() {
      syncMode();
      if (!initialized) init();
      schedDirty = false;
      notifyDirty = false;
      settingsDirty = false;
      renderAutomation();
      renderNotifications();
      renderSettings();
      loadScheduler(false).catch((err) => {
        if (err.status !== 401) toast(err.message || 'No se pudo cargar el scheduler.', 'error');
      });
    },
    onOverview(o) {
      if (!initialized) return;
      renderAutomation();
      renderNotifications();
      renderSettings();
      void o;
    },
  };
}
