// Asistente de primera configuración en 3 pasos:
// 1) añadir cuenta · 2) elegir estrategia · 3) activar automático.
// Se puede omitir; nada se ejecuta en el sitio real sin confirmación.

import { api } from '../api.js';
import { esc, icon, sessionBadge, toast } from '../ui.js';
import { configToNormalStrategy, normalStrategyToConfig, SETTINGS } from '../../ui-registry.js';

// Opciones y etiquetas del ajuste normal «Estrategia de mejora» (ui-registry).
const STRATEGY_SETTING = SETTINGS.find((s) => s.id === 'strategy');
const STRATEGY_LABELS = Object.fromEntries((STRATEGY_SETTING?.options || []).map((o) => [o.value, `${o.label} — ${o.hint}`]));
const ONBOARDING_STRATEGIES = ['recommended', 'priority', 'ask', 'first'];

export function openOnboarding(ctx) {
  const overlayRoot = document.getElementById('overlay-root');
  if (!overlayRoot) return;
  const existing = overlayRoot.querySelector('#onboarding-modal');
  if (existing) existing.remove();

  const overview = ctx.getOverview() || {};
  const settings = overview.settings || {};
  const accounts = () => ctx.getOverview()?.accounts || [];
  const hasActiveAccount = accounts().some((a) => ['active', 'expiring_soon'].includes(a.session?.state));
  const state = {
    // Si ya hay una cuenta activa, el asistente empieza directamente en la estrategia.
    step: hasActiveAccount ? 1 : 0,
    strategy: configToNormalStrategy(settings),
    strategySaved: false,
    strategySaving: false,
    autoTime: (overview.schedule && overview.schedule.time) || '00:20',
    autoEnabled: Boolean(overview.schedule && overview.schedule.enabled),
    adding: false,
    addError: '',
    savedAuto: false,
    previousFocus: document.activeElement,
  };

  const steps = [
    {
      title: 'Añade tu cuenta del juego',
      iconName: 'accounts',
      render: () => {
        const list = accounts();
        const active = list.filter((a) => ['active', 'expiring_soon'].includes(a.session?.state));
        const rows = list.length
          ? `<ul class="onboarding-list">${list
              .map((account) => `<li><strong>${esc(account.label)}</strong> ${sessionBadge(account.session)}</li>`)
              .join('')}</ul>`
          : '';
        const addForm =
          active.length > 0
            ? `<p class="form-ok">${icon('check', 16)} Ya tienes una cuenta lista para usar.</p>`
            : `<form id="onb-account-form" class="stack-sm" autocomplete="on">
              <label class="field"><span>Usuario de EternalTwin</span><input type="text" id="onb-username" name="username" autocomplete="username" maxlength="120" required spellcheck="false" placeholder="Tu usuario"></label>
              <label class="field"><span>Contraseña</span><input type="password" id="onb-password" name="password" autocomplete="current-password" maxlength="512" required placeholder="Tu contraseña"></label>
              <label class="field"><span>Nombre visible (opcional)</span><input type="text" id="onb-label" maxlength="40" placeholder="Ej.: Cuenta principal" autocomplete="off"></label>
              <label class="check"><input type="checkbox" id="onb-save-creds"><span>Renovar automáticamente (guardar credenciales cifradas) <small class="muted">Opcional. La contraseña solo se usa en memoria si no marcas esta casilla.</small></span></label>
              <div class="row">
                <button type="button" class="btn btn-primary" id="onb-add-account" ${state.adding ? 'disabled' : ''}>${icon('key', 15)}<span>${state.adding ? 'Iniciando sesión…' : 'Añadir cuenta'}</span></button>
                <span class="muted small">Se abre una sesión de Playwright en el servidor. Puede tardar unos segundos.</span>
              </div>
              ${state.addError ? `<p class="form-error" role="alert">${esc(state.addError)}</p>` : ''}
            </form>`;
        return `<p>Primero conecta tu cuenta de EternalTwin. La contraseña nunca se guarda en el estado ni en los registros.</p>
          ${rows}${addForm}
          <p class="muted small">¿Prefieres hacerlo con más detalle? <button type="button" class="link-btn" data-onb-goto="accounts">Ir a Cuentas</button></p>`;
      },
    },
    {
      title: 'Elige la estrategia de mejora',
      iconName: 'brute',
      render: () => {
        const options = ONBOARDING_STRATEGIES
          .map((value) => `<option value="${value}" ${state.strategy === value ? 'selected' : ''}>${esc(STRATEGY_LABELS[value] || value)}</option>`)
          .join('');
        return `<p>Cuando un bruto suba de nivel, ¿qué debe hacer el bot?</p>
          <label class="field"><span>Estrategia de mejora</span><select id="onb-strategy">${options}</select></label>
          <p class="muted small">Con «Recomendada» el bot calcula la mejor opción y te la propone en «Brutos». Con «Preguntarme» se pausa y eliges tú. Con «Primera opción» elige la primera mejora.</p>
          <div class="row">
            <button type="button" class="btn btn-secondary btn-sm" id="onb-save-strategy" ${state.strategySaving ? 'disabled' : ''}>${icon('check', 15)}<span>${state.strategySaved ? 'Guardada' : 'Guardar estrategia'}</span></button>
            <span class="muted small" id="onb-strategy-note">${state.strategySaved ? 'Estrategia guardada.' : 'Puedes cambiarla después en «Ajustes».'}</span>
          </div>`;
      },
    },
    {
      title: 'Activa el modo automático',
      iconName: 'calendar',
      render:
        () => `<p>El bot puede ejecutarse solo cada día a una hora fija. Si prefieres lanzarlo a mano, desmarca la casilla o pulsa «Ejecutar ahora» en Inicio.</p>
        <label class="check"><input type="checkbox" id="onb-auto" role="switch" ${state.autoEnabled ? 'checked' : ''}><span>Activar modo automático cada día</span></label>
        <label class="field u-mt-10"><span>Cada día a las… (UTC)</span><input type="time" id="onb-auto-time" value="${esc(state.autoTime)}"></label>
        <p class="muted small" id="onb-auto-mode">${autoModeNote()}</p>
        <div class="row">
          <button type="button" class="btn btn-secondary btn-sm" id="onb-save-auto">${icon('check', 15)}<span>${state.savedAuto ? 'Automático actualizado' : 'Guardar horario'}</span></button>
          <span class="muted small" id="onb-auto-note">${state.savedAuto ? 'Preferencia guardada.' : 'Se puede cambiar en Inicio o Ajustes.'}</span>
        </div>`,
    },
  ];

  function autoModeNote() {
    if (!state.autoEnabled) return 'El modo automático está desactivado: el bot no se ejecutará solo hasta que actives la casilla. Puedes lanzarlo a mano cuando quieras.';
    return settings.dryRun
      ? 'Con la casilla marcada, el bot se ejecutará solo cada día en modo simulación: no jugará combates reales.'
      : 'Con la casilla marcada, el bot se ejecutará solo cada día y jugará combates reales.';
  }

  function onTabKey(event) {
    if (event.key !== 'Tab') return;
    const focusables = [...modal.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter(
      (node) => !node.disabled && node.offsetParent !== null,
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

  const modal = document.createElement('div');
  modal.className = 'modal modal-visible';
  modal.id = 'onboarding-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'onboarding-title');
  overlayRoot.appendChild(modal);

  function close({ finish = false, skipped = false } = {}) {
    document.removeEventListener('keydown', onKey, true);
    modal.remove();
    if (finish || skipped) {
      ctx.prefs.setOnboardingDone(true);
      if (ctx.refreshViews) ctx.refreshViews();
      toast(
        skipped ? 'Asistente omitido. Puedes reabrirlo desde la barra lateral.' : 'Asistente completado.',
        skipped ? 'info' : 'success',
      );
    }
    if (state.previousFocus && typeof state.previousFocus.focus === 'function') {
      state.previousFocus.focus({ preventScroll: true });
    }
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close({ skipped: true });
      return;
    }
    onTabKey(event);
  }

  function render() {
    const step = steps[state.step];
    const total = steps.length;
    modal.innerHTML = `<div class="modal-card onboarding-card" role="document">
      <div class="modal-head">
        <div class="modal-icon"><span id="onb-icon">${icon(step.iconName, 22)}</span></div>
        <div class="grow">
          <h2 id="onboarding-title">${esc(step.title)}</h2>
          <p class="muted small">Paso ${state.step + 1} de ${total}</p>
        </div>
        <button type="button" class="icon-btn" id="onb-close" aria-label="Omitir asistente y cerrar" title="Omitir asistente">${icon('close', 17)}</button>
      </div>
      <div class="onboarding-progress" aria-hidden="true">
        ${steps.map((_, idx) => `<span class="onboarding-dot ${idx < state.step ? 'done' : idx === state.step ? 'active' : ''}"></span>`).join('')}
      </div>
      <div class="onboarding-body">${step.render()}</div>
      <div class="modal-actions">
        <span class="spacer"></span>
        ${state.step > 0 ? `<button type="button" class="btn btn-secondary" id="onb-back">${icon('chevron-left', 15)}<span>Anterior</span></button>` : ''}
        ${
          state.step < total - 1
            ? state.step === 0
              ? `<button type="button" class="btn btn-secondary" id="onb-next"><span>Siguiente</span>${icon('chevron-right', 15)}</button>`
              : `<button type="button" class="btn btn-primary" id="onb-next"><span>Siguiente</span>${icon('chevron-right', 15)}</button>`
            : `<button type="button" class="btn btn-primary" id="onb-finish">${icon('check', 15)}<span>Terminar</span></button>`
        }
      </div>
    </div>`;

    modal.onclick = (event) => {
      if (event.target === modal) close({ skipped: true });
    };
  }

  modal.addEventListener('click', async (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.id === 'onb-close' || target.id === 'onb-skip') return close({ skipped: true });
    if (target.id === 'onb-back') {
      state.step = Math.max(0, state.step - 1);
      render();
      return;
    }
    if (target.id === 'onb-next') {
      state.step = Math.min(steps.length - 1, state.step + 1);
      render();
      return;
    }
    if (target.id === 'onb-finish') return close({ finish: true });
    const goto = target.getAttribute('data-onb-goto');
    if (goto) {
      close({ finish: true });
      ctx.navigate(goto);
      return;
    }
    if (target.id === 'onb-add-account') {
      const userInput = modal.querySelector('#onb-username');
      const passInput = modal.querySelector('#onb-password');
      const labelInput = modal.querySelector('#onb-label');
      const saveInput = modal.querySelector('#onb-save-creds');
      const username = userInput ? userInput.value.trim() : '';
      const password = passInput ? passInput.value : '';
      if (!username || !password) {
        state.addError = 'Introduce usuario y contraseña.';
        render();
        return;
      }
      const body = {
        username,
        password,
        label: (labelInput && labelInput.value.trim()) || username,
        saveCredentials: Boolean(saveInput && saveInput.checked),
      };
      if (passInput) passInput.value = '';
      state.adding = true;
      state.addError = '';
      render();
      try {
        await api('/api/accounts/add', { method: 'POST', body });
        body.password = '';
        state.adding = false;
        toast('Cuenta añadida con sesión activa.', 'success');
        await ctx.refreshOverview?.();
        render();
      } catch (err) {
        body.password = '';
        state.adding = false;
        state.addError = err.message || 'No se pudo añadir la cuenta.';
        render();
      }
      return;
    }
    if (target.id === 'onb-save-strategy') {
      const select = modal.querySelector('#onb-strategy');
      state.strategy = select ? select.value : state.strategy;
      state.strategySaving = true;
      target.disabled = true;
      try {
        await api('/api/config', { method: 'POST', body: normalStrategyToConfig(state.strategy) });
        state.strategySaved = true;
        toast('Estrategia guardada.', 'success');
        ctx.refreshOverview();
      } catch (err) {
        toast(err.message || 'No se pudo guardar la estrategia.', 'error');
      } finally {
        state.strategySaving = false;
        render();
      }
      return;
    }
    if (target.id === 'onb-save-auto') {
      const auto = modal.querySelector('#onb-auto');
      const timeInput = modal.querySelector('#onb-auto-time');
      const enabled = Boolean(auto && auto.checked);
      const time = (timeInput && timeInput.value) || '00:20';
      if (!/^\d{2}:\d{2}$/.test(time)) {
        toast('Indica una hora válida en formato HH:MM.', 'warning');
        return;
      }
      if (enabled && !settings.dryRun) {
        const ok = await ctx.confirm({
          title: 'Activar el modo automático en real',
          message: `El bot jugará combates reales cada día a las ${time} UTC. ¿Continuar?`,
          confirmLabel: 'Activar automático',
          danger: true,
        });
        if (!ok) return;
      }
      target.disabled = true;
      try {
        await api('/api/scheduler', {
          method: 'POST',
          body: { enabled, time, days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300 },
        });
        state.autoEnabled = enabled;
        state.autoTime = time;
        state.savedAuto = true;
        toast(enabled ? 'Modo automático activado.' : 'Modo automático desactivado.', 'success');
        ctx.refreshOverview();
        render();
      } catch (err) {
        toast(err.message || 'No se pudo guardar el horario.', 'error');
        target.disabled = false;
      }
    }
  });

  modal.addEventListener('change', (event) => {
    if (event.target && event.target.id === 'onb-strategy') {
      state.strategy = event.target.value;
      state.strategySaved = false;
    } else if (event.target && event.target.id === 'onb-auto') {
      state.autoEnabled = event.target.checked;
      const note = modal.querySelector('#onb-auto-mode');
      if (note) note.textContent = autoModeNote();
    } else if (event.target && event.target.id === 'onb-auto-time') {
      state.autoTime = event.target.value;
    }
  });

  document.addEventListener('keydown', onKey, true);
  render();
  modal.querySelector('#onb-next, #onb-finish')?.focus({ preventScroll: true });
}
