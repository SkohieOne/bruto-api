// Vista Ajustes: primero lo del usuario (mejora, horario, apariencia, idioma y
// accesibilidad). En Avanzado se añade «Detalles técnicos» plegado con etiquetas
// humanas y la restauración de valores seguros.

import { api } from '../api.js';
import { setLocale, getLocale, availableLocales } from '../i18n.js';
import { badge, esc, exportRows, icon, toast } from '../ui.js';
import { SAFE_CONFIG_DEFAULTS, advancedGroups, configToNormalStrategy, normalStrategyToConfig } from '../../ui-registry.js';

const SHORTCUTS = [
  ['Ctrl / ⌘ + K', 'Abrir la búsqueda rápida'],
  ['/', 'Enfocar la búsqueda rápida'],
  ['Alt + 1 … 9', 'Ir a las primeras nueve secciones'],
  ['Alt + M', 'Cambiar entre modo Normal y Avanzado'],
  ['Esc', 'Cerrar menú, aviso o diálogo'],
];

// Etiquetas humanas para los grupos técnicos (sin jerga ni nombres internos).
const HUMAN = {
  'strategy-priority': ['Prioridad fija por tipo de mejora', 'Orden: mascotas, habilidades, armas y estadísticas. Si un dato no se puede verificar, se pausa la mejora.'],
  'strategy-brute': ['Estrategia distinta por bruto o cuenta', 'Un bruto o una cuenta pueden usar una estrategia diferente a la general.'],
  'build-profiles': ['Perfil de crecimiento del bruto', 'Ajusta qué estadísticas favorece el bot al recomendar una mejora.'],
  credentials: ['Credenciales guardadas', 'Permite guardar la contraseña cifrada para renovar la sesión automáticamente. Es opcional.'],
  'scheduler-detailed': ['Horario detallado', 'Hora del día de juego, días activos y margen aleatorio para no ejecutar siempre al mismo minuto.'],
  'limits-jitter': ['Límites de actividad', 'Tope de acciones, combates por bruto y espera aleatoria entre ejecuciones.'],
  'time-window': ['Franja horaria permitida', 'Solo se ejecuta dentro de la franja configurada. Fuera de ella pide confirmación.'],
  'dry-run': ['Modo real o simulación', 'En simulación no se juegan combates reales ni se aplican mejoras. Cambiar a real pide confirmación.'],
  creation: ['Creación automática de brutos', 'Puede crear brutos y comprar slots gastando oro. Desactivado por defecto.'],
  webhooks: ['Avisos externos', 'Envía avisos a Discord, Slack, Telegram u otro servicio. Las direcciones se configuran fuera del panel.'],
  'logs-events': ['Registro de actividad', 'Historial detallado de lo que hace el bot, con filtros y descarga.'],
  'replay-queue': ['Grabación de combates', 'Cola que genera los vídeos de los combates cuando se piden.'],
  retention: ['Retención y copias', 'Días que se guarda el historial y cuándo se hacen copias de seguridad.'],
  'system-health': ['Salud del sistema', 'Memoria, disco, servicio y seguridad del panel. Solo lectura.'],
  audit: ['Auditoría y acceso', 'Registro de acciones del panel y cambio del token de administración.'],
  export: ['Exportación de datos', 'Descarga el estado, las ejecuciones o las preferencias.'],
  'env-readonly': ['Configuración del entorno', 'Resumen de solo lectura. Los secretos nunca salen del servidor.'],
};

function advancedRowsHtml() {
  return advancedGroups()
    .map(
      ({ group, items }) => `<div class="adv-group">
        <h3 class="adv-group-title">${esc(group)}</h3>
        ${items
          .map((setting) => {
            const [label, desc] = HUMAN[setting.id] || [setting.label, setting.description];
            const target = setting.tab === 'system' ? 'Sistema' : setting.tab === 'accounts' ? 'Cuentas' : setting.tab === 'brutes' ? 'Brutos' : setting.tab === 'automation' ? 'Automatización' : setting.tab === 'logs' ? 'Registros' : setting.tab === 'runs' ? 'Ejecuciones' : 'Crear bruto';
            return `<details class="adv-section" data-setting-id="${esc(setting.id)}" tabindex="-1">
              <summary>
                <span class="adv-summary-main">
                  <strong>${esc(label)}</strong>
                  <span class="muted small">${esc(desc)}</span>
                </span>
                ${setting.risk ? badge('Pide confirmación', 'warning', 'alert') : ''}
              </summary>
              <div class="adv-section-body">
                <button type="button" class="btn btn-secondary btn-sm" data-goto="${esc(setting.tab)}" data-focus-setting="${esc(setting.id)}">
                  ${icon('chevron-right', 14)}<span>Ir a ${esc(target)}</span>
                </button>
              </div>
            </details>`;
          })
          .join('')}
      </div>`,
    )
    .join('');
}

function timeZoneNote(time) {
  const m = /^(\d{2}):(\d{2})$/.exec(time || '');
  if (!m) return '';
  try {
    const today = new Date();
    const utc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), Number(m[1]), Number(m[2])));
    const local = utc.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    return `Las ${m[1]}:${m[2]} UTC son las ${local} en tu hora local.`;
  } catch {
    return '';
  }
}

export function createSettingsView(ctx) {
  const el = document.getElementById('tab-settings');
  let initialized = false;
  let mode = ctx.getUiMode?.() || 'normal';
  let schedule = null;
  let saving = false;
  let strategyDirty = false;
  let renderedMode = '';

  function init() {
    el.innerHTML = `
      <div class="settings-page">
        <div class="grid-2">
          <section class="card" aria-labelledby="set-improve-title">
            <div class="card-head">
              <div><h2 id="set-improve-title">Mejoras al subir de nivel</h2><p class="muted small">Qué hace el bot cuando un bruto sube de nivel.</p></div>
            </div>
            <div class="settings-block">
              <label class="field" for="normal-strategy">
                <span>Estrategia de mejora</span>
                <select id="normal-strategy" title="Elige cómo decidir las subidas de nivel">
                  <option value="recommended">Recomendada — te propone la mejor opción</option>
                  <option value="priority">Máxima prioridad — mascotas › habilidades › armas › stats</option>
                  <option value="ask">Preguntarme — se pausa y eliges tú</option>
                  <option value="first">Primera opción — elige la primera disponible</option>
                </select>
              </label>
              <p class="muted small" id="normal-strategy-hint"></p>
            </div>
          </section>

          <section class="card" aria-labelledby="set-schedule-title">
            <div class="card-head">
              <div><h2 id="set-schedule-title">Horario</h2><p class="muted small">Cuándo corre el bot solo, cada día.</p></div>
              <button type="button" class="link-btn" data-goto="automation">Ver en Automatización</button>
            </div>
            <div class="settings-block">
              <label class="check" for="normal-schedule-enabled">
                <input type="checkbox" id="normal-schedule-enabled" role="switch" />
                <span>Automático (ejecutar cada día)</span>
              </label>
              <label class="field u-mt-10" for="normal-schedule-time">
                <span>Hora (día de juego UTC)</span>
                <input type="time" id="normal-schedule-time" value="00:20" />
              </label>
              <p class="muted small" id="normal-schedule-local"></p>
              <p class="muted small">El día de juego cambia a medianoche UTC. Se añade una espera corta aleatoria para no ejecutar siempre al mismo minuto.</p>
            </div>
          </section>
        </div>

        <div class="grid-2">
          <section class="card" aria-labelledby="set-appearance-title">
            <div class="card-head">
              <div><h2 id="set-appearance-title">Apariencia</h2><p class="muted small">Se guarda solo en este navegador.</p></div>
            </div>
            <div class="settings-block">
              <div class="segmented" role="radiogroup" aria-label="Tema del panel">
                <label class="segmented-opt"><input type="radio" name="set-theme" value="dark" id="set-theme-dark"><span>${icon('moon', 15)} Oscuro</span></label>
                <label class="segmented-opt"><input type="radio" name="set-theme" value="light" id="set-theme-light"><span>${icon('sun', 15)} Claro</span></label>
              </div>
            </div>
            <div class="settings-block">
              <label class="check"><input type="checkbox" id="set-reduced-motion"><span>Reducir animaciones</span></label>
              <p class="muted small">Se suma a la preferencia de tu sistema operativo.</p>
            </div>
            <div class="settings-block">
              <label class="check"><input type="checkbox" id="set-sidebar-collapsed"><span>Menú lateral compacto en escritorio</span></label>
            </div>
          </section>

          <section class="card" aria-labelledby="set-lang-title">
            <div class="card-head">
              <div><h2 id="set-lang-title">Idioma y ayuda</h2><p class="muted small">Textos del panel y atajos de teclado.</p></div>
            </div>
            <div class="settings-block">
              <label class="field" for="set-locale"><span>Idioma</span>
                <select id="set-locale">${availableLocales().map((code) => `<option value="${esc(code)}"${code === getLocale() ? ' selected' : ''}>${code === 'es' ? 'Español' : esc(code)}</option>`).join('')}</select>
              </label>
            </div>
            <div class="settings-block">
              <details class="inline-details">
                <summary>Atajos de teclado</summary>
                <ul class="shortcut-list">${SHORTCUTS.map(([key, desc]) => `<li><kbd>${esc(key)}</kbd> <span>${esc(desc)}</span></li>`).join('')}</ul>
              </details>
            </div>
            <div class="action-row">
              <button type="button" class="btn btn-ghost" id="set-export-prefs">${icon('download', 15)}<span>Exportar preferencias</span></button>
              <button type="button" class="btn btn-ghost" id="set-help">${icon('info', 15)}<span>Ayuda</span></button>
              <button type="button" class="btn btn-ghost" id="set-reset">${icon('trash', 15)}<span>Restablecer</span></button>
            </div>
            <p class="muted small settings-foot" id="set-version"></p>
          </section>
        </div>

        <div class="action-row settings-save-row">
          <button type="button" class="btn btn-primary" id="normal-settings-save">${icon('check', 15)}<span>Guardar ajustes</span></button>
          <span class="muted small" id="normal-settings-note">Los cambios de tema, idioma y accesibilidad se aplican al momento.</span>
        </div>

        <section class="card advanced-only" id="advanced-options-card" aria-labelledby="set-tech-title">
          <div class="card-head">
            <div><h2 id="set-tech-title">Opciones avanzadas</h2><p class="muted small">Cada bloque indica su comportamiento. Las acciones de riesgo piden confirmación.</p></div>
            <button type="button" class="btn btn-secondary btn-sm" id="advanced-restore-defaults">${icon('refresh', 14)}<span>Restaurar valores seguros</span></button>
          </div>
          <details class="tech-details" id="set-tech-details">
            <summary>Detalles técnicos</summary>
            <div class="adv-groups">${advancedRowsHtml()}</div>
          </details>
        </section>
      </div>`;

    el.addEventListener('change', onChange);
    el.addEventListener('click', onClick);
    initialized = true;
  }

  function onChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'set-theme-dark' || target.id === 'set-theme-light') {
      ctx.setTheme(target.value === 'light' ? 'light' : 'dark');
    } else if (target.id === 'set-sidebar-collapsed') {
      ctx.setSidebarCollapsed(target.checked);
    } else if (target.id === 'set-locale') {
      if (setLocale(target.value)) {
        syncControls();
        toast('Idioma cambiado. Recarga la página para aplicar todos los textos.', 'success');
      }
    } else if (target.id === 'set-reduced-motion') {
      document.documentElement.classList.toggle('reduce-motion', target.checked);
    } else if (target.id === 'normal-strategy') {
      if (event.isTrusted) strategyDirty = true;
      updateStrategyHint(target.value);
    } else if (target.id === 'normal-schedule-time') {
      const local = el.querySelector('#normal-schedule-local');
      if (local) local.textContent = timeZoneNote(target.value);
    }
  }

  function updateStrategyHint(value) {
    const hint = el.querySelector('#normal-strategy-hint');
    const map = {
      recommended: 'El bot calcula la mejor mejora y te la propone. No gasta nada hasta que la aceptas.',
      priority: 'Prioridad fija: mascotas, luego habilidades, armas y estadísticas. Si una opción no se puede validar, se pausa y te avisa.',
      ask: 'El bot se pausa y te avisa. Tú eliges la mejora desde «Brutos».',
      first: 'El bot elige la primera mejora disponible en la pantalla de subida.',
    };
    if (hint) hint.textContent = map[value] || '';
  }

  async function loadSchedule() {
    try {
      schedule = await api('/api/scheduler');
      const spec = schedule.schedule || {};
      const enabled = el.querySelector('#normal-schedule-enabled');
      const time = el.querySelector('#normal-schedule-time');
      if (enabled) enabled.checked = Boolean(spec.enabled);
      if (time) time.value = spec.time || '00:20';
      const local = el.querySelector('#normal-schedule-local');
      if (local) local.textContent = timeZoneNote(spec.time || '00:20');
    } catch {
      // Si falla, se conservan los valores por defecto.
    }
  }

  async function save() {
    if (saving) return;
    const strategySelect = el.querySelector('#normal-strategy');
    const enabledInput = el.querySelector('#normal-schedule-enabled');
    const timeInput = el.querySelector('#normal-schedule-time');
    if (!strategySelect || !enabledInput || !timeInput) return;
    const enabled = enabledInput.checked;
    const time = timeInput.value || '00:20';
    if (!/^\d{2}:\d{2}$/.test(time)) {
      toast('Indica una hora válida en formato HH:MM.', 'warning');
      return;
    }
    if (enabled && !schedule?.schedule?.enabled) {
      const ok = await ctx.confirm({
        title: 'Activar el modo automático',
        message: `El bot se ejecutará cada día a las ${time} UTC. Si el modo real está activo, jugará combates reales. Puedes pausarlo cuando quieras.`,
        confirmLabel: 'Activar automático',
        danger: false,
        iconName: 'calendar',
      });
      if (!ok) return;
    }
    const button = el.querySelector('#normal-settings-save');
    if (button) button.disabled = true;
    saving = true;
    try {
      const patch = normalStrategyToConfig(strategySelect.value);
      await api('/api/config', { method: 'POST', body: patch });
      const current = schedule?.schedule || {};
      const res = await api('/api/scheduler', {
        method: 'POST',
        body: {
          enabled,
          time,
          days: Array.isArray(current.days) && current.days.length ? current.days : [0, 1, 2, 3, 4, 5, 6],
          jitterMaxSeconds: Number.isInteger(current.jitterMaxSeconds) ? current.jitterMaxSeconds : 300,
        },
      });
      schedule = { ...(schedule || {}), schedule: res.schedule };
      strategyDirty = false;
      const note = el.querySelector('#normal-settings-note');
      if (note) note.textContent = 'Ajustes guardados.';
      toast(res.ok ? 'Ajustes guardados.' : 'Ajustes guardados, pero el programador devolvió avisos.', res.ok ? 'success' : 'warning');
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudieron guardar los ajustes.', 'error');
    } finally {
      saving = false;
      if (button) button.disabled = false;
    }
  }

  async function restoreDefaults() {
    const ok = await ctx.confirm({
      title: 'Restaurar valores seguros',
      message:
        'Se activa la simulación, la estrategia pasa a «Preguntarme», se desactivan la creación y la compra de slots y el horario automático. No borra cuentas, brutos ni credenciales.',
      confirmLabel: 'Restaurar valores',
      danger: true,
      iconName: 'refresh',
    });
    if (!ok) return;
    try {
      await api('/api/config', { method: 'POST', body: SAFE_CONFIG_DEFAULTS });
      await api('/api/scheduler', {
        method: 'POST',
        body: { enabled: false, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300 },
      });
      toast('Valores seguros restaurados.', 'success');
      ctx.refreshOverview();
      schedule = null;
      void loadSchedule();
      syncControls();
    } catch (err) {
      toast(err.message || 'No se pudieron restaurar los valores.', 'error');
    }
  }

  async function onClick(event) {
    const target = event.target.closest('button, [data-goto]');
    if (!target) return;
    if (target.id === 'normal-settings-save') {
      void save();
      return;
    }
    if (target.id === 'advanced-restore-defaults') {
      void restoreDefaults();
      return;
    }
    if (target.id === 'set-export-prefs') {
      exportRows({
        filename: 'labruta-preferencias',
        format: 'json',
        rows: [
          {
            theme: ctx.prefs.getTheme(),
            remember: ctx.prefs.getRemember(),
            onboardingDone: ctx.prefs.isOnboardingDone(),
            uiMode: ctx.prefs.getUiMode(),
            locale: getLocale(),
          },
        ],
        columns: [
          { label: 'Tema', value: (r) => r.theme },
          { label: 'Recordarme', value: (r) => r.remember },
          { label: 'Asistente completado', value: (r) => r.onboardingDone },
          { label: 'Modo de interfaz', value: (r) => r.uiMode },
          { label: 'Idioma', value: (r) => r.locale },
        ],
      });
      toast('Preferencias exportadas.', 'success');
      return;
    }
    if (target.id === 'set-help') {
      ctx.confirm({
        title: 'Ayuda rápida',
        message:
          'En Normal tienes todas las secciones: Inicio, Brutos, Combates, Torneos, Automatización y Sistema. En Avanzado se añaden detalles técnicos y controles finos dentro de «Detalles técnicos». Cambia de modo con el conmutador de la barra superior o con Alt+M.',
        confirmLabel: 'Entendido',
        danger: false,
        iconName: 'info',
      });
      return;
    }
    if (target.id === 'set-reset') {
      const ok = await ctx.confirm({
        title: 'Restablecer preferencias',
        message: 'Se borran tema, Recordarme, modo de interfaz y estado del asistente en este navegador. No afecta a la sesión ni a los datos del bot.',
        confirmLabel: 'Restablecer',
        danger: true,
        iconName: 'trash',
      });
      if (!ok) return;
      ctx.prefs.clear();
      ctx.setTheme('dark');
      ctx.setSidebarCollapsed(false);
      toast('Preferencias restablecidas.', 'success');
      syncControls();
      return;
    }
    const goto = target.getAttribute('data-goto');
    if (goto) {
      const settingId = target.getAttribute('data-focus-setting') || '';
      ctx.navigate(goto);
      if (settingId && ctx.getUiMode?.() === 'advanced') {
        window.setTimeout(() => {
          const node = document.querySelector(`[data-setting-id="${CSS.escape(settingId)}"]`);
          if (node?.tagName === 'DETAILS') node.open = true;
          node?.scrollIntoView({ block: 'center', behavior: 'auto' });
        }, 80);
      }
    }
  }

  function syncControls() {
    const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    const dark = el.querySelector('#set-theme-dark');
    const light = el.querySelector('#set-theme-light');
    if (dark) dark.checked = theme === 'dark';
    if (light) light.checked = theme === 'light';
    const collapsed = el.querySelector('#set-sidebar-collapsed');
    if (collapsed) collapsed.checked = ctx.isSidebarCollapsed();
    const motion = el.querySelector('#set-reduced-motion');
    if (motion) motion.checked = document.documentElement.classList.contains('reduce-motion');
    const version = el.querySelector('#set-version');
    if (version) version.textContent = `La Bruta v${ctx.getOverview()?.version || '—'} · ${getLocale() === 'es' ? 'Español' : getLocale()} · panel local`;
    const settings = ctx.getOverview()?.settings;
    const strategy = el.querySelector('#normal-strategy');
    if (strategy && settings && !strategyDirty) {
      strategy.value = configToNormalStrategy(settings);
      updateStrategyHint(strategy.value);
    }
  }

  function renderIfNeeded() {
    const signature = `${mode}:${ctx.isSidebarCollapsed()}`;
    if (!initialized || !el.querySelector('.settings-page') || renderedMode !== signature) {
      if (initialized) el.querySelector('.settings-page')?.remove();
      if (renderedMode !== signature || !initialized) init();
      renderedMode = signature;
    }
    if (mode === 'normal') el.querySelector('#set-sidebar-collapsed')?.closest('.settings-block')?.setAttribute('hidden', '');
    else el.querySelector('#set-sidebar-collapsed')?.closest('.settings-block')?.removeAttribute('hidden');
  }

  return {
    setMode(next) {
      const value = next === 'advanced' ? 'advanced' : 'normal';
      if (value === mode) return;
      mode = value;
      renderedMode = '';
      if (!el.hidden) show();
    },
    show() {
      renderIfNeeded();
      strategyDirty = false;
      syncControls();
      void loadSchedule();
      const label = el.querySelector('#normal-strategy');
      if (label) updateStrategyHint(label.value);
    },
    onOverview() {
      if (initialized && !el.hidden) syncControls();
    },
  };
}
