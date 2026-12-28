// Vista Cuentas: multi-cuenta real (perfil aislado, estrategia, límites, horario y
// exclusión por cuenta), sincronización y login guiado en navegador remoto.

import { api, apiBlob } from '../api.js';
import { STRATEGY_OR_INHERIT, strategyLabel, strategyOptions } from '../../strategies.js';
import {
  badge,
  confirmDialog,
  createTable,
  DAY_NAMES_SHORT,
  esc,
  fmtDate,
  fmtRelative,
  icon,
  sessionBadge,
  skeletonCards,
  toast,
} from '../ui.js';

// Etiquetas derivadas de la única fuente de verdad (/strategies.js).
const STRATEGY_LABELS = Object.fromEntries(STRATEGY_OR_INHERIT.map((id) => [id, strategyLabel(id)]));

const SESSION_COPY = {
  active: 'La sesión está activa. Si el sitio la invalida, el bot se pausará y te avisará.',
  expiring_soon: 'La sesión está activa pero caduca pronto. Renueva o revisa la próxima comprobación.',
  expired: 'La sesión ha caducado. Renueva la sesión para que el bot pueda jugar.',
  challenge: 'El sitio pide captcha o 2FA. Completa la verificación en la vista remota.',
  pending_login: 'Esta cuenta aún no tiene sesión iniciada. Usa «Renovar sesión».',
  unknown: 'Todavía no se ha comprobado la sesión. Pulsa «Sincronizar».',
  error: 'La última comprobación falló. Revisa el mensaje y vuelve a sincronizar.',
};

const LOGIN_STATE_LABEL = {
  starting: 'Iniciando navegador remoto…',
  waiting: 'Esperando inicio de sesión en el sitio…',
  challenge: 'Verificación requerida (captcha o 2FA)…',
  authenticated: 'Sesión iniciada correctamente.',
  error: 'El navegador remoto tuvo un error.',
  timeout: 'Tiempo de espera agotado.',
  closed: 'El navegador remoto se cerró.',
};

function loginStateLabel(login) {
  if (!login) return '';
  return LOGIN_STATE_LABEL[login.state] || login.message || login.state;
}

export function createAccountsView(ctx) {
  const el = document.getElementById('tab-accounts');
  const overlayRoot = document.getElementById('overlay-root');
  let initialized = false;
  let data = null;
  let overview = null;
  const busy = new Set();
  let remote = null;
  let lastSig = '';
  let refreshTimer = null;
  let refreshing = false;
  let needsRefresh = false;
  let lastLoginKey = '';

  function strategiesForForm(account) {
    const webhookReady = Boolean(overview?.settings?.webhooks?.levelUpWebhookConfigured);
    return strategyOptions(account.levelUpStrategy || 'inherit', { webhookReady });
  }

  function init() {
    el.innerHTML = `
      <details class="card add-account-card" id="add-account-details">
        <summary><span class="add-account-title">Añadir cuenta del juego</span><span class="muted small">Usuario y contraseña de EternalTwin</span></summary>
        <div class="add-account-body">
        <p class="muted small">El servidor inicia sesión en EternalTwin con Playwright en un perfil aislado y sincroniza tus brutos. La contraseña solo se usa en memoria: nunca se guarda en registros, estado ni respuestas.</p>
        <form id="account-form" class="inline-form auth-add-form" autocomplete="on">
          <label class="field grow"><span>Usuario de EternalTwin</span><input type="text" id="account-username" name="username" autocomplete="username" maxlength="120" placeholder="Tu usuario" required spellcheck="false"></label>
          <label class="field grow"><span>Contraseña</span>
            <span class="password-wrap">
              <input type="password" id="account-password" name="password" autocomplete="current-password" maxlength="512" placeholder="Tu contraseña" required>
              <button type="button" class="btn btn-ghost btn-sm" data-toggle-password="account-password" aria-label="Mostrar contraseña" aria-pressed="false">${icon('eye', 15)}</button>
            </span>
          </label>
          <label class="field grow"><span>Nombre visible (opcional)</span><input type="text" id="account-label" name="label" maxlength="40" placeholder="Ej.: Cuenta principal" autocomplete="off"></label>
          <label class="field accounts-advanced"><span>ID (opcional)</span><input type="text" id="account-id" maxlength="32" pattern="[a-z0-9][a-z0-9_-]{1,31}" placeholder="cuenta-2" autocomplete="off" spellcheck="false"></label>
          <button type="submit" class="btn btn-primary" id="account-add-btn">${icon('key', 16)}<span>Añadir cuenta</span></button>
        </form>
        <label class="check u-mt-10"><input type="checkbox" id="account-save-credentials"><span>Renovar automáticamente (guardar credenciales cifradas) <small class="muted">Opcional y desactivado por defecto. Se cifran con AES-256-GCM y la clave maestra vive fuera del repositorio. Riesgo: si alguien accede al servidor y a la clave, podría usarlas.</small></span></label>
        <p class="muted small accounts-advanced u-mt-10">El ID solo admite minúsculas, números, guion y guion bajo (2–32 caracteres). Sin credenciales guardadas, una sesión totalmente caducada exige volver a introducirlas. Si aparece captcha o 2FA no se evade: se ofrece el login asistido.</p>
        </div>
      </details>
      <div id="accounts-list" class="accounts-list">${skeletonCards(2)}</div>`;

    el.querySelector('#add-account-details')?.addEventListener('toggle', (event) => {
      event.currentTarget.dataset.touched = '1';
    });
    el.querySelector('#add-account-details summary')?.addEventListener('click', (event) => {
      // Marca la interacción antes de que el toggle aplique: evita que una actualización la vuelva a plegar.
      event.currentTarget.parentElement.dataset.touched = '1';
    });

    el.addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-toggle-password]');
      if (!toggle) return;
      const input = document.getElementById(toggle.getAttribute('data-toggle-password'));
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      toggle.setAttribute('aria-label', showing ? 'Mostrar contraseña' : 'Ocultar contraseña');
      toggle.setAttribute('aria-pressed', showing ? 'false' : 'true');
    });

    el.querySelector('#account-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const userInput = el.querySelector('#account-username');
      const passInput = el.querySelector('#account-password');
      const labelInput = el.querySelector('#account-label');
      const idInput = el.querySelector('#account-id');
      const saveInput = el.querySelector('#account-save-credentials');
      const button = el.querySelector('#account-add-btn');
      const username = userInput.value.trim();
      const password = passInput.value;
      if (!username || !password) {
        toast('Introduce usuario y contraseña de EternalTwin.', 'warning');
        (username ? passInput : userInput).focus();
        return;
      }
      const body = { username, password, label: labelInput.value.trim() || username, saveCredentials: saveInput.checked === true };
      const id = idInput.value.trim();
      if (id) body.id = id;
      passInput.value = '';
      button.disabled = true;
      const assistant = startAssistant({ title: `Añadiendo la cuenta «${body.label}»`, accountId: id || null });
      try {
        const res = await api('/api/accounts/add', { method: 'POST', body });
        body.password = '';
        assistant.finish(
          true,
          `Cuenta «${res.account?.label || body.label}» añadida con sesión activa${res.sync?.ok ? ' y brutos sincronizados' : ''}.`,
        );
        toast(`Cuenta «${res.account?.label || body.label}» añadida.`, 'success');
        userInput.value = '';
        labelInput.value = '';
        idInput.value = '';
        saveInput.checked = false;
        await refresh(true);
        ctx.refreshOverview();
      } catch (err) {
        body.password = '';
        assistant.finish(false, describeLoginError(err));
      } finally {
        button.disabled = false;
      }
    });

    el.addEventListener('click', onListClick);
    el.addEventListener('change', onListChange);
    el.addEventListener('submit', onListSubmit);
    el.addEventListener('focusout', () => {
      setTimeout(() => {
        if (needsRefresh && !isEditing()) {
          needsRefresh = false;
          refresh(true).catch(() => undefined);
        }
      }, 180);
    });
    initialized = true;
  }

  function isEditing() {
    const active = document.activeElement;
    return Boolean(active && el.contains(active) && active.closest('form[data-account-settings]'));
  }

  function accountById(id) {
    return (data?.accounts || []).find((account) => account.id === id) || null;
  }

  function setBusy(id, value) {
    if (value) busy.add(id);
    else busy.delete(id);
    const button = el.querySelector(`button[data-account-action="sync"][data-account="${CSS.escape(id)}"]`);
    if (button) {
      button.disabled = value || Boolean(overview?.lock?.active) || Boolean(overview?.job?.active);
      if (value) button.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>Sincronizando…</span>`;
    }
  }

  // -------------------------------------------------------------------------
  // Render de la lista de cuentas
  // -------------------------------------------------------------------------

  function render() {
    const list = el.querySelector('#accounts-list');
    if (!list) return;
    if (!data) {
      list.innerHTML = skeletonCards(2);
      return;
    }
    const openDetails = new Set();
    for (const details of list.querySelectorAll('details[data-details]')) {
      if (details.open) openDetails.add(details.getAttribute('data-details'));
    }
    const accounts = data.accounts || [];
    // «Añadir cuenta» queda plegado cuando ya hay una cuenta activa.
    const addDetails = el.querySelector('#add-account-details');
    if (addDetails && !addDetails.dataset.touched) {
      const hasActive = accounts.some((a) => ['active', 'expiring_soon'].includes(a.session?.state));
      addDetails.open = !hasActive;
      const hint = addDetails.querySelector('summary .muted');
      if (hint) hint.textContent = hasActive ? 'Plegado · pulsa para añadir otra' : 'Usuario y contraseña de EternalTwin';
    }
    if (accounts.length === 0) {
      list.innerHTML = `<div class="card"><div class="empty">${icon('accounts', 26)}<p>No hay cuentas configuradas.</p><p class="muted small">Usa «Añadir cuenta del juego» para conectar la primera.</p></div></div>`;
      return;
    }
    const globalStrategy = data.globalStrategy || 'manual';
    const busyBot = Boolean(overview?.lock?.active) || Boolean(overview?.job?.active);
    const activeLogin = ctx.getLogin();
    list.innerHTML = accounts
      .map((account) => {
        const session = account.session || { state: 'unknown' };
        const view = account.sessionView || {};
        const viewState = view.state || session.state;
        const isBusy = busy.has(account.id);
        const loginHere = activeLogin && activeLogin.accountId === account.id;
        const schedule = account.schedule || { enabled: false, time: '00:20', days: [0, 1, 2, 3, 4, 5, 6], jitterMaxSeconds: 300 };
        const limits = account.limits || { maxActionsPerRun: null, maxFightsPerBrutePerDay: null, tournamentsEnabled: null };
        const scheduleSummary = schedule.enabled
          ? `${esc(schedule.time)} UTC · ${(schedule.days || []).map((d) => DAY_NAMES_SHORT[d] || d).join(', ')} · jitter ${esc(schedule.jitterMaxSeconds)} s`
          : 'Sin horario propio (usa el global o no se ejecuta)';
        const days = [1, 2, 3, 4, 5, 6, 0];

        const brutesTableId = `acc-brutes-${account.id}`;
        return `<section class="card account-card" aria-labelledby="account-title-${esc(account.id)}">
          <div class="account-head">
            <div>
              <div class="account-title">
                <h2 id="account-title-${esc(account.id)}">${esc(account.label)}</h2>
                <span class="mono muted small">${esc(account.id)}</span>
                ${account.isDefault ? badge('Principal', 'accent', 'star') : ''}
                ${account.excluded ? badge('Excluida', 'neutral', 'ban') : ''}
                ${sessionBadge({ state: viewState })}
                ${account.credentialsStored ? badge('Credenciales cifradas', 'accent', 'lock') : badge('Sin credenciales guardadas', 'neutral', 'key')}
                ${loginHere ? badge('Login en curso', 'info', 'key') : ''}
              </div>
              <p class="muted small account-meta u-mt-6">
                Usuario: <strong>${esc(account.username || '—')}</strong> · Perfil: <code>${esc(account.profileDir)}</code><br>
                Último login: ${view.lastLoginAt ? `${esc(fmtDate(view.lastLoginAt))} (${esc(fmtRelative(view.lastLoginAt))})` : 'desconocido'} ·
                Próxima comprobación: ${view.nextCheckAt ? `${esc(fmtDate(view.nextCheckAt))} (${esc(fmtRelative(view.nextCheckAt))})` : 'sin programar'}${view.expiresAt ? ` · Caduca: ${esc(fmtDate(view.expiresAt))}` : ''} ·
                Última sincronización: ${account.lastSyncAt ? `${esc(fmtDate(account.lastSyncAt))} (${esc(fmtRelative(account.lastSyncAt))})` : 'nunca'}
              </p>
            </div>
            <div class="account-actions">
              <button type="button" class="btn btn-primary btn-sm" data-account-action="renew" data-account="${esc(account.id)}" ${isBusy || busyBot ? 'disabled' : ''}>${icon('refresh', 15)}<span>Renovar sesión</span></button>
              <button type="button" class="btn btn-secondary btn-sm accounts-advanced" data-account-action="reauth" data-account="${esc(account.id)}" ${isBusy || busyBot ? 'disabled' : ''}>${icon('key', 15)}<span>Reintroducir credenciales</span></button>
              <button type="button" class="btn btn-secondary btn-sm accounts-advanced" data-account-action="sync" data-account="${esc(account.id)}" ${isBusy || busyBot ? 'disabled' : ''}>${icon('refresh', 15)}<span>Sincronizar</span></button>
              <button type="button" class="btn btn-secondary btn-sm accounts-advanced" data-account-action="tournament" data-account="${esc(account.id)}" ${isBusy || busyBot || account.excluded ? 'disabled' : ''}>${icon('trophy', 15)}<span>Inscribir a torneo</span></button>
              <button type="button" class="btn btn-ghost btn-sm accounts-advanced" data-account-action="login" data-account="${esc(account.id)}" ${isBusy || busyBot ? 'disabled' : ''}>${icon('keyboard', 15)}<span>Login asistido</span></button>
              ${account.credentialsStored ? `<button type="button" class="btn btn-ghost btn-sm accounts-advanced" data-account-action="credentials" data-account="${esc(account.id)}" ${isBusy ? 'disabled' : ''}>${icon('lock', 15)}<span>Borrar credenciales</span></button>` : ''}
              ${account.isDefault ? '' : `<button type="button" class="btn btn-ghost btn-sm accounts-advanced" data-account-action="remove" data-account="${esc(account.id)}" ${isBusy ? 'disabled' : ''}>${icon('trash', 15)}<span>Eliminar cuenta</span></button>`}
            </div>
          </div>

          ${
            viewState !== 'active'
              ? `<div class="alert ${['expired', 'error'].includes(viewState) ? 'alert-danger' : 'alert-warning'}">
                  ${icon('alert', 18)}
                  <div class="alert-body">
                    <span class="alert-title">${esc((SESSION_COPY[viewState] || 'Revisa la sesión de esta cuenta.').split('.')[0])}</span>
                    <span class="alert-message">${esc(SESSION_COPY[viewState] || '')}${session.message ? ` ${esc(session.message)}` : ''}${viewState === 'expired' && !account.credentialsStored ? ' Sin credenciales guardadas, una sesión totalmente caducada requiere volver a introducirlas.' : ''}</span>
                  </div>
                </div>`
              : ''
          }
          ${viewState === 'expiring_soon' ? `<div class="alert alert-warning">${icon('clock', 18)}<div class="alert-body"><span class="alert-title">Caduca pronto</span><span class="alert-message">${esc(SESSION_COPY.expiring_soon)}</span></div></div>` : ''}

          <details class="account-details accounts-advanced advanced-only" data-details="${esc(account.id)}" ${openDetails.has(account.id) ? 'open' : ''}>
            <summary>Preferencias, límites, horario y brutos (${(account.brutes || []).length})</summary>
            <div class="account-details-body">
              <form data-account-settings="${esc(account.id)}" class="stack-sm" autocomplete="off">
                <div class="form-grid">
                  <label class="field"><span>Estrategia LEVEL UP de la cuenta</span><select name="levelUpStrategy">${strategiesForForm(account)}</select></label>
                  <label class="field"><span>Acciones en esta cuenta</span>
                    <label class="check"><input type="checkbox" name="excluded" ${account.excluded ? 'checked' : ''}><span>Cuenta excluida <small class="muted">No se ejecuta ni se sincroniza automáticamente.</small></span></label>
                  </label>
                </div>
                <fieldset>
                  <legend>Límites de la cuenta (vacío = heredar global)</legend>
                  <div class="form-grid auto-fit-170">
                    <label class="field"><span>Máx. acciones por ejecución</span><input type="number" name="maxActionsPerRun" min="1" max="500" step="1" placeholder="Heredar" value="${limits.maxActionsPerRun ?? ''}"></label>
                    <label class="field"><span>Máx. combates por bruto y día</span><input type="number" name="maxFightsPerBrutePerDay" min="1" max="50" step="1" placeholder="Heredar" value="${limits.maxFightsPerBrutePerDay ?? ''}"></label>
                    <label class="field"><span>Torneos</span>
                      <select name="tournamentsEnabled">
                        <option value="" ${limits.tournamentsEnabled === null ? 'selected' : ''}>Heredar global</option>
                        <option value="true" ${limits.tournamentsEnabled === true ? 'selected' : ''}>Activados</option>
                        <option value="false" ${limits.tournamentsEnabled === false ? 'selected' : ''}>Desactivados</option>
                      </select>
                    </label>
                  </div>
                </fieldset>
                <fieldset>
                  <legend>Inscripción automática en torneos (hora preferida)</legend>
                  <div class="form-grid auto-fit-170">
                    <label class="field"><span>Hora preferida (zona del juego)</span><input type="time" name="tournamentPreferredTime" value="${esc(account.tournamentPreferredTime || '')}"></label>
                    <label class="field"><span>Jitter máximo (s)</span><input type="number" name="tournamentJitterMaxSeconds" min="0" max="7200" step="1" placeholder="Heredar" value="${account.tournamentJitterMaxSeconds ?? ''}"></label>
                  </div>
                  <p class="muted small u-mt-8">Vacío = heredar el ajuste global. La inscripción automática se controla con el interruptor global, «Torneos» de la cuenta o el ajuste de cada bruto. Última inscripción: ${account.lastTournamentRegistration ? `${esc(account.lastTournamentRegistration.brute)} · ${esc(account.lastTournamentRegistration.type || 'daily')} ${esc(account.lastTournamentRegistration.date || '')}${account.lastTournamentRegistration.registeredAt ? ` (${esc(fmtDate(account.lastTournamentRegistration.registeredAt))})` : ''}` : 'sin inscripciones registradas'}.</p>
                </fieldset>
                <fieldset>
                  <legend>Horario propio de la cuenta (UTC)</legend>
                  <div class="form-grid auto-fit-170">
                    <label class="check u-align-end u-pb-8"><input type="checkbox" name="scheduleEnabled" ${schedule.enabled ? 'checked' : ''}><span>Activar horario propio</span></label>
                    <label class="field"><span>Hora (UTC)</span><input type="time" name="scheduleTime" value="${esc(schedule.time)}" required></label>
                    <label class="field"><span>Jitter máximo (s)</span><input type="number" name="scheduleJitter" min="0" max="7200" step="1" value="${esc(schedule.jitterMaxSeconds)}"></label>
                  </div>
                  <div class="days-row u-mt-10" role="group" aria-label="Días del horario de la cuenta">
                    ${days.map((d) => `<label class="day-chip"><input type="checkbox" name="scheduleDays" value="${d}" ${(schedule.days || []).includes(d) ? 'checked' : ''}>${DAY_NAMES_SHORT[d]}</label>`).join('')}
                  </div>
                  <p class="muted small u-mt-8">Horario actual: ${scheduleSummary}. El scheduler global debe estar activado; cada cuenta habilitada recibe su propio timer de usuario.</p>
                </fieldset>
                <div class="form-actions u-mt-4">
                  <button type="submit" class="btn btn-primary btn-sm" data-account-action="save" data-account="${esc(account.id)}" ${isBusy ? 'disabled' : ''}>${icon('check', 15)}<span>Guardar cambios</span></button>
                  <span class="muted small">Estrategia global: ${esc(STRATEGY_LABELS[globalStrategy] || globalStrategy)}</span>
                </div>
              </form>
              <div>
                <div class="section-title u-mb-8">Brutos de la cuenta</div>
                <div id="${esc(brutesTableId)}"></div>
              </div>
            </div>
          </details>
        </section>`;
      })
      .join('');

    for (const account of accounts) {
      const container = list.querySelector(`#${CSS.escape(`acc-brutes-${account.id}`)}`);
      if (!container) continue;
      createTable(container, {
        rows: account.brutes || [],
        pageSize: 5,
        searchPlaceholder: 'Filtrar brutos…',
        emptyText: 'Esta cuenta aún no tiene brutos sincronizados.',
        emptyHint: 'Pulsa «Sincronizar» para descubrirlos.',
        searchValue: (b) => b.name,
        initialSort: { key: 'bruto', dir: 'asc' },
        columns: [
          {
            key: 'bruto',
            label: 'Bruto',
            sortValue: (b) => b.name,
            render: (b) =>
              `<button type="button" class="link-btn td-strong" data-open-brute="${esc(b.name)}">${esc(b.name)}</button>${b.settings?.primary ? ` ${badge('Principal', 'accent')}` : ''}`,
          },
          {
            key: 'nivel',
            label: 'Nivel',
            align: 'right',
            sortValue: (b) => b.level ?? -1,
            render: (b) => `<span class="mono">${b.level ?? '—'}</span>`,
          },
          {
            key: 'restantes',
            label: 'Restantes',
            align: 'right',
            sortValue: (b) => b.fightsLeft ?? -1,
            render: (b) => `<span class="mono">${b.fightsLeft ?? '—'}</span>`,
          },
          {
            key: 'pendiente',
            label: 'LEVEL UP',
            sortValue: (b) => (b.levelUpPending ? 1 : 0),
            render: (b) => (b.levelUpPending ? badge('Pendiente', 'warning') : badge('No', 'neutral')),
          },
          {
            key: 'estrategia',
            label: 'Estrategia',
            sortValue: (b) => b.settings?.levelUpStrategy || '',
            render: (b) =>
              `<select aria-label="Estrategia de ${esc(b.name)}" data-brute-strategy="${esc(b.name)}">${strategyOptions(b.settings?.levelUpStrategy || 'inherit')}</select>`,
          },
          {
            key: 'excluido',
            label: 'Excluido',
            align: 'center',
            sortValue: (b) => (b.settings?.excluded ? 1 : 0),
            render: (b) =>
              `<input type="checkbox" aria-label="Excluir a ${esc(b.name)}" data-brute-excluded="${esc(b.name)}" ${b.settings?.excluded ? 'checked' : ''}>`,
          },
          {
            key: 'principal',
            label: 'Principal',
            align: 'center',
            sortValue: (b) => (b.settings?.primary ? 1 : 0),
            render: (b) =>
              `<button type="button" class="btn btn-ghost btn-sm" data-brute-primary="${esc(b.name)}" ${b.settings?.primary ? 'disabled' : ''}>${b.settings?.primary ? 'Actual' : 'Usar'}</button>`,
          },
        ],
      });
    }
  }


  // -------------------------------------------------------------------------
  // Acciones de la lista
  // -------------------------------------------------------------------------

  async function onListClick(event) {
    const openBrute = event.target.closest('[data-open-brute]');
    if (openBrute) {
      ctx.openBrute(openBrute.getAttribute('data-open-brute'));
      return;
    }
    const button = event.target.closest('button[data-account-action]');
    if (!button || button.disabled) return;
    const id = button.getAttribute('data-account');
    const action = button.getAttribute('data-account-action');
    if (!id) return;
    if (action === 'sync') return syncAccount(id);
    if (action === 'tournament') return registerAccountTournament(id);
    if (action === 'remove') return removeAccount(id);
    if (action === 'login') return openGuidedLogin(id);
    if (action === 'renew') return runRenew(id);
    if (action === 'reauth') return openReauthModal(id);
    if (action === 'credentials') return clearCredentials(id);
  }

  async function onListChange(event) {
    const strategy = event.target.closest('select[data-brute-strategy]');
    if (strategy) {
      const brute = strategy.getAttribute('data-brute-strategy');
      try {
        await api(`/api/brutes/${encodeURIComponent(brute)}/settings`, { method: 'POST', body: { levelUpStrategy: strategy.value } });
        toast(`Estrategia de ${brute} actualizada.`, 'success');
        await refresh(true);
        ctx.refreshOverview();
      } catch (err) {
        toast(err.message || 'No se pudo guardar la estrategia.', 'error');
        await refresh(true);
      }
      return;
    }
    const excluded = event.target.closest('input[data-brute-excluded]');
    if (excluded) {
      const brute = excluded.getAttribute('data-brute-excluded');
      try {
        await api(`/api/brutes/${encodeURIComponent(brute)}/settings`, { method: 'POST', body: { excluded: excluded.checked } });
        toast(excluded.checked ? `${brute} excluido.` : `${brute} incluido de nuevo.`, 'success');
        await refresh(true);
        ctx.refreshOverview();
      } catch (err) {
        toast(err.message || 'No se pudo actualizar el bruto.', 'error');
        await refresh(true);
      }
    }
  }

  async function onListSubmit(event) {
    const form = event.target.closest('form[data-account-settings]');
    if (!form) return;
    event.preventDefault();
    const id = form.getAttribute('data-account-settings');
    const account = accountById(id);
    if (!account) return;
    const fd = new FormData(form);
    const parseOptionalInt = (name, min, max) => {
      const raw = String(fd.get(name) || '').trim();
      if (raw === '') return null;
      const value = Number(raw);
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name}: valor entre ${min} y ${max}.`);
      return value;
    };
    const tournamentRaw = String(fd.get('tournamentsEnabled') || '');
    const scheduleTime = String(fd.get('scheduleTime') || '').trim();
    const days = fd.getAll('scheduleDays').map((value) => Number(value));
    const jitter = Number(String(fd.get('scheduleJitter') || '0'));
    const tournamentPreferredTime = String(fd.get('tournamentPreferredTime') || '').trim();
    const tournamentJitterRaw = String(fd.get('tournamentJitterMaxSeconds') || '').trim();
    try {
      if (tournamentPreferredTime !== '' && !/^\d{2}:\d{2}$/.test(tournamentPreferredTime)) throw new Error('La hora preferida de torneo debe tener formato HH:MM.');
      if (!/^\d{2}:\d{2}$/.test(scheduleTime)) throw new Error('La hora del horario debe tener formato HH:MM.');
      if (!Number.isInteger(jitter) || jitter < 0 || jitter > 7200) throw new Error('El jitter debe estar entre 0 y 7200 s.');
      if ((fd.get('scheduleEnabled') === 'on' || account.schedule?.enabled) && days.length === 0)
        throw new Error('Selecciona al menos un día para el horario propio.');
      const patch = {
        levelUpStrategy: String(fd.get('levelUpStrategy') || 'inherit'),
        excluded: fd.get('excluded') === 'on',
        limits: {
          maxActionsPerRun: parseOptionalInt('maxActionsPerRun', 1, 500),
          maxFightsPerBrutePerDay: parseOptionalInt('maxFightsPerBrutePerDay', 1, 50),
          tournamentsEnabled: tournamentRaw === '' ? null : tournamentRaw === 'true',
        },
        tournamentPreferredTime: tournamentPreferredTime === '' ? null : tournamentPreferredTime,
        tournamentJitterMaxSeconds: tournamentJitterRaw === '' ? null : parseOptionalInt('tournamentJitterMaxSeconds', 0, 7200),
        schedule: {
          enabled: fd.get('scheduleEnabled') === 'on',
          time: scheduleTime,
          days,
          jitterMaxSeconds: jitter,
        },
      };
      const saveButton = form.querySelector('[data-account-action="save"]');
      if (saveButton) saveButton.disabled = true;
      const res = await api(`/api/accounts/${encodeURIComponent(id)}/settings`, { method: 'POST', body: patch });
      toast(`Cambios guardados en «${account.label}».`, 'success');
      if (res.scheduler && res.scheduler.systemctl && res.scheduler.systemctl.errors && res.scheduler.systemctl.errors.length > 0) {
        toast(`Timer no aplicado: ${res.scheduler.systemctl.errors[0]}`, 'warning');
      }
      await refresh(true);
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudieron guardar los cambios.', 'error');
    }
  }

  async function registerAccountTournament(id) {
    const account = accountById(id);
    if (!account) return;
    const ok = await confirmDialog({
      title: 'Inscribir a torneo',
      message: `Se intentará inscribir en el próximo torneo diario a todos los brutos no excluidos de «${account.label}». Si ya están inscritos se omiten sin error. En modo simulación o recomendación solo se registra lo que se haría.`,
      confirmLabel: 'Inscribir',
      danger: false,
      iconName: 'trophy',
    });
    if (!ok) return;
    try {
      const res = await api(`/api/accounts/${encodeURIComponent(id)}/tournament/register`, { method: 'POST', body: {} });
      const okCount = (res.registered || []).length;
      const plannedCount = (res.planned || []).length;
      const skippedCount = (res.skipped || []).length;
      const failedCount = (res.failed || []).length;
      const parts = [`${okCount} inscritos/omitidos`];
      if (plannedCount) parts.push(`${plannedCount} simulados`);
      if (skippedCount) parts.push(`${skippedCount} omitidos`);
      if (failedCount) parts.push(`${failedCount} fallidos`);
      toast(`Torneo: ${parts.join(', ')}.`, failedCount ? 'warning' : 'success');
      await refresh(true);
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudo inscribir a torneo.', 'error');
    }
  }

  async function syncAccount(id) {
    const account = accountById(id);
    if (!account) return;
    if (remote) {
      toast('Hay un login guiado abierto. Termínalo antes de sincronizar.', 'warning');
      return;
    }
    setBusy(id, true);
    let synced = false;
    try {
      const res = await api(`/api/accounts/${encodeURIComponent(id)}/sync`, { method: 'POST' });
      if (res.ok) {
        synced = true;
        const count = Array.isArray(res.brutes) ? res.brutes.length : null;
        toast(`Cuenta «${account.label}» sincronizada${count === null ? '' : `: ${count} bruto(s)`}.`, 'success');
      } else {
        toast(res.message || `No se pudo sincronizar: ${res.error || 'error'}.`, 'error');
      }
    } catch (err) {
      toast(err.message || 'No se pudo sincronizar la cuenta.', 'error');
    } finally {
      // Se libera el estado ocupado antes de repintar para que el botón vuelva a estar disponible.
      setBusy(id, false);
    }
    if (synced) await refresh(true).catch(() => undefined);
    ctx.refreshOverview();
  }

  async function removeAccount(id) {
    const account = accountById(id);
    if (!account) return;
    const ok = await confirmDialog({
      title: `Quitar la cuenta «${account.label}»`,
      message:
        'Se eliminan la configuración, el perfil de navegador y las credenciales cifradas de esta cuenta. Los datos de brutos ya sincronizados en el estado global no se borran. Esta acción no se puede deshacer.',
      confirmLabel: 'Eliminar cuenta',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast(`Cuenta «${account.label}» eliminada.`, 'success');
      await refresh(true);
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudo quitar la cuenta.', 'error');
    }
  }

  // -------------------------------------------------------------------------
  // Login guiado en navegador remoto
  // -------------------------------------------------------------------------

  function closeRemote({ notifyServer = true } = {}) {
    if (!remote) return;
    const entry = remote;
    remote = null;
    if (entry.pollTimer) clearInterval(entry.pollTimer);
    if (entry.blobUrl) URL.revokeObjectURL(entry.blobUrl);
    entry.modal.remove();
    document.removeEventListener('keydown', entry.onKey, true);
    if (notifyServer && entry.active) {
      api(`/api/accounts/${encodeURIComponent(entry.accountId)}/login/stop`, { method: 'POST' }).catch(() => undefined);
    }
    if (entry.previousFocus && typeof entry.previousFocus.focus === 'function') {
      entry.previousFocus.focus({ preventScroll: true });
    }
  }

  function updateRemoteStatus(login) {
    if (!remote) return;
    const statusText = remote.modal.querySelector('#remote-status');
    const stateEl = remote.modal.querySelector('#remote-state');
    const cancelBtn = remote.modal.querySelector('[data-remote-action="cancel"]');
    const active = login && login.accountId === remote.accountId;
    if (active) {
      remote.active = !['authenticated', 'error', 'timeout', 'closed'].includes(login.state);
      remote.terminal = !remote.active;
      remote.lastState = login.state;
    } else if (ctx.getLogin() === null && remote.terminal) {
      // El servidor liberó la sesión final tras 30 s.
      closeRemote({ notifyServer: false });
      return;
    }
    const label = active
      ? loginStateLabel(login)
      : remote.terminal
        ? LOGIN_STATE_LABEL[remote.lastState] || 'Sesión de login terminada.'
        : 'La sesión de login terminó.';
    if (statusText) {
      const tone = remote.lastState === 'authenticated' ? 'success' : remote.terminal ? 'danger' : 'info';
      statusText.innerHTML = `<span class="status-dot dot-${tone === 'success' ? 'green' : tone === 'danger' ? 'red' : 'blue'}"></span><span>${esc(label)}</span>`;
    }
    if (stateEl) stateEl.textContent = label;
    if (cancelBtn) {
      cancelBtn.textContent = remote.active ? 'Cancelar login' : 'Cerrar';
      cancelBtn.classList.toggle('btn-danger', remote.active);
      cancelBtn.classList.toggle('btn-secondary', !remote.active);
    }
    const disabled = !remote.active;
    for (const control of remote.modal.querySelectorAll('[data-remote-send], [data-remote-key], #remote-text')) control.disabled = disabled;
    if (remote.lastState === 'authenticated' && !remote.accountSynced) {
      remote.accountSynced = true;
      const accountId = remote.accountId;
      toast('Sesión iniciada. Sincronizando la cuenta…', 'success');
      void syncAfterGuidedLogin(accountId);
    }
  }

  /** Sincroniza tras el login guiado reintentando mientras el worker de login libera el lockfile. */
  async function syncAfterGuidedLogin(accountId) {
    const account = accountById(accountId);
    let result = null;
    let failure = null;
    const retryable = new Set(['bot_busy', 'locked', 'login_in_progress']);
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        result = await api(`/api/accounts/${encodeURIComponent(accountId)}/sync`, { method: 'POST' });
        if (result.ok || !retryable.has(result.error)) break;
      } catch (err) {
        if (err.status === 423 || err.status === 409 || err.code === 'bot_busy') {
          result = null;
        } else {
          failure = err;
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    if (result && result.ok) {
      const count = Array.isArray(result.brutes) ? result.brutes.length : null;
      toast(`Cuenta «${account?.label || accountId}» sincronizada${count === null ? '' : `: ${count} bruto(s)`}.`, 'success');
    } else if (failure) {
      toast(failure.message || 'La sesión se inició, pero la sincronización falló.', 'warning');
    } else if (result && !result.ok) {
      toast(result.message || 'La sesión se inició, pero la sincronización falló. Pulsa Sincronizar.', 'warning');
    } else {
      toast('La sesión se inició, pero el bot estaba ocupado. Pulsa «Sincronizar» en unos segundos.', 'warning');
    }
    await refresh(true).catch(() => undefined);
    ctx.refreshOverview();
  }

  async function pollFrame() {
    if (!remote) return;
    const entry = remote;
    if (entry.fetching) return;
    entry.fetching = true;
    try {
      const result = await apiBlob(`/api/accounts/${encodeURIComponent(entry.accountId)}/login/frame`);
      if (!remote || remote !== entry) return;
      if (result && result.blob && result.blob.size > 0 && result.seq !== entry.lastSeq) {
        entry.lastSeq = result.seq;
        const url = URL.createObjectURL(result.blob);
        if (entry.blobUrl) URL.revokeObjectURL(entry.blobUrl);
        entry.blobUrl = url;
        entry.img.src = url;
        entry.img.hidden = false;
        const placeholder = entry.modal.querySelector('#remote-placeholder');
        if (placeholder) placeholder.hidden = true;
      }
    } catch (err) {
      if (!remote || remote !== entry) return;
      if (err.status === 404) {
        // La sesión de login ya no existe en el servidor.
        if (ctx.getLogin() === null && !entry.active) closeRemote({ notifyServer: false });
        else if (ctx.getLogin() === null) {
          entry.active = false;
          entry.terminal = true;
          updateRemoteStatus(null);
        }
      } else if (err.status !== 204 && err.status !== 401) {
        // Errores transitorios: se reintenta en el siguiente ciclo.
      }
    } finally {
      entry.fetching = false;
    }
  }

  async function sendRemote(payload) {
    if (!remote || !remote.active) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(remote.accountId)}/login/action`, { method: 'POST', body: payload });
    } catch (err) {
      if (err.code === 'login_finished' || err.status === 404) {
        toast('La sesión de login ya terminó.', 'warning');
      } else {
        toast(err.message || 'No se pudo enviar la acción al navegador remoto.', 'error');
      }
    }
  }

  function renderRemoteModal(account) {
    const modal = document.createElement('div');
    modal.className = 'modal modal-visible';
    modal.id = 'remote-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'remote-title');
    modal.innerHTML = `<div class="modal-card remote-card" role="document">
      <div class="remote-head">
        <div>
          <h2 id="remote-title">Renovar sesión · ${esc(account.label)}</h2>
          <p class="muted small" id="remote-state" role="status">Iniciando navegador remoto…</p>
        </div>
        <button type="button" class="icon-btn" data-remote-action="close" aria-label="Cerrar ventana de login">${icon('close', 17)}</button>
      </div>
      <div class="remote-screen">
        <div class="empty" id="remote-placeholder">${icon('key', 28)}<p>Preparando la vista remota…</p><p class="muted small">La primera captura puede tardar unos segundos.</p></div>
        <img id="remote-img" alt="Vista remota del navegador de la cuenta ${esc(account.label)}" hidden draggable="false">
      </div>
      <div class="remote-toolbar">
        <input type="text" id="remote-text" placeholder="Texto para la página (usuario, contraseña…)" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="200" aria-label="Texto que se escribirá en la página remota">
        <button type="button" class="btn btn-secondary btn-sm" data-remote-send="type">${icon('keyboard', 15)}<span>Escribir</span></button>
        <div class="remote-keys">
          <button type="button" class="btn btn-secondary btn-sm" data-remote-key="Tab">Tab</button>
          <button type="button" class="btn btn-secondary btn-sm" data-remote-key="Enter">Enter</button>
          <button type="button" class="btn btn-secondary btn-sm" data-remote-key="Backspace">Borrar</button>
        </div>
      </div>
      <p class="muted small">Haz clic sobre la captura para pulsar en esa posición. El navegador se ejecuta en la VM con el perfil de esta cuenta. Lo que escribes viaja directo a la página y <strong>no se guarda ni se registra</strong> en el panel; los campos de contraseña se ven como puntos. El bot no resuelve captchas ni 2FA: complétalos tú aquí.</p>
      <div class="form-actions u-mt-0">
        <span class="remote-status" id="remote-status" aria-live="polite"></span>
        <span class="spacer"></span>
        <button type="button" class="btn btn-danger btn-sm" data-remote-action="cancel">Cancelar login</button>
      </div>
    </div>`;
    return modal;
  }

  let assistant = null;

  function describeLoginError(err, fallback) {
    const outcome = (err && err.data && err.data.outcome) || (err && err.code) || '';
    if (outcome === 'challenge' || (err && err.data && err.data.error === 'paused_challenge')) {
      return 'El sitio pide captcha o verificación en dos pasos (paused_challenge). No se evade. Acción sugerida: pulsa «Login asistido» y complétalo en el navegador remoto.';
    }
    if (outcome === 'invalid_credentials')
      return 'Usuario o contraseña incorrectos. Acción sugerida: revisa los datos y vuelve a intentarlo (máximo 3 intentos fallidos seguidos por usuario).';
    if (outcome === 'blocked')
      return 'El sitio indica que la cuenta está bloqueada o ha recibido demasiados intentos. Acción sugerida: espera antes de reintentar.';
    if (outcome === 'site_unavailable')
      return 'El sitio del juego no está disponible en este momento. Acción sugerida: inténtalo de nuevo más tarde.';
    if (err && err.code === 'too_many_attempts')
      return 'Demasiados intentos fallidos. Acción sugerida: espera unos minutos antes de reintentar.';
    if (err && err.code === 'credential_key_missing') return err.message || 'Falta la clave maestra para cifrar las credenciales.';
    return (err && err.message) || fallback || 'No se pudo completar la operación.';
  }

  function startAssistant({ title, accountId = null }) {
    const modal = document.createElement('div');
    modal.className = 'modal modal-visible';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', title);
    modal.innerHTML = `<div class="modal-card auth-assistant">
      <div class="modal-head"><h2>${esc(title)}</h2></div>
      <div class="auth-steps" id="auth-steps">
        <p class="auth-step" data-stage="connecting">${icon('refresh', 16)}<span>Conectando con EternalTwin…</span></p>
        <p class="auth-step" data-stage="verifying">${icon('shield', 16)}<span>Verificando la sesión…</span></p>
        <p class="auth-step" data-stage="syncing">${icon('accounts', 16)}<span>Sincronizando brutos…</span></p>
      </div>
      <p class="auth-assistant-msg" id="auth-assistant-msg" role="status" aria-live="polite"></p>
      <div class="form-actions"><button type="button" class="btn btn-primary btn-sm" id="auth-assistant-close" hidden>Cerrar</button></div>
    </div>`;
    overlayRoot.appendChild(modal);
    const steps = new Map();
    for (const li of modal.querySelectorAll('[data-stage]')) steps.set(li.getAttribute('data-stage'), li);
    const msg = modal.querySelector('#auth-assistant-msg');
    const closeBtn = modal.querySelector('#auth-assistant-close');
    const update = (stage, text, ok = null) => {
      for (const [name, node] of steps) {
        if (name === 'syncing') continue;
        const order = ['connecting', 'verifying'];
        const currentOrder = stage === 'syncing' || stage === 'done' ? 2 : order.indexOf(stage);
        node.classList.toggle('done', ok !== false && order.indexOf(name) >= 0 && order.indexOf(name) < currentOrder);
        node.classList.toggle('active', name === stage);
      }
      const syncing = steps.get('syncing');
      if (syncing) {
        syncing.classList.toggle('active', stage === 'syncing');
        syncing.classList.toggle('done', ok === true || stage === 'done');
        syncing.hidden = stage === 'connecting';
      }
      if (text) msg.textContent = text;
      if (stage === 'done' || stage === 'error') closeBtn.hidden = false;
    };
    closeBtn.addEventListener('click', () => {
      modal.remove();
      if (assistant && assistant.modal === modal) assistant = null;
    });
    modal.addEventListener('click', (event) => {
      if (event.target === modal && !closeBtn.hidden) closeBtn.click();
    });
    assistant = { accountId, modal, update };
    update('connecting', '');
    return {
      setAccountId(id) {
        if (assistant && assistant.modal === modal) assistant.accountId = id;
      },
      finish(ok, text) {
        update(ok ? 'done' : 'error', text, ok);
        const syncing = steps.get('syncing');
        if (syncing) syncing.hidden = false;
        msg.classList.toggle('auth-error', !ok);
        msg.classList.toggle('auth-ok', ok);
      },
    };
  }

  function onAccountLogin(entry) {
    if (!assistant || !entry || !assistant.modal.isConnected) return;
    if (assistant.accountId && entry.accountId && assistant.accountId !== entry.accountId) return;
    const stage = entry.stage === 'done' ? 'syncing' : entry.stage;
    assistant.update(stage, entry.message || '');
  }

  async function runRenew(id) {
    const account = accountById(id);
    if (!account) return;
    if (remote) {
      toast('Hay un login asistido abierto. Termínalo antes de renovar.', 'warning');
      return;
    }
    const a = startAssistant({ title: `Renovando la sesión de «${account.label}»`, accountId: id });
    try {
      const res = await api(`/api/accounts/${encodeURIComponent(id)}/renew`, { method: 'POST', body: {} });
      a.finish(true, res.message || 'Sesión renovada.');
      toast(`Sesión de «${account.label}» renovada.`, 'success');
    } catch (err) {
      a.finish(false, describeLoginError(err, 'No se pudo renovar la sesión.'));
      if (err && (err.data?.error === 'paused_auth' || err.data?.error === 'paused_challenge')) {
        toast('La sesión requiere atención. Revisa el aviso de la tarjeta.', 'warning');
      }
    }
    await refresh(true).catch(() => undefined);
    ctx.refreshOverview();
  }

  function openReauthModal(id) {
    const account = accountById(id);
    if (!account) return;
    const modal = document.createElement('div');
    modal.className = 'modal modal-visible';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Reintroducir credenciales');
    modal.innerHTML = `<div class="modal-card">
      <div class="modal-head"><h2>Reintroducir credenciales · ${esc(account.label)}</h2></div>
      <form id="reauth-form" class="stack-sm" autocomplete="on">
        <label class="field"><span>Usuario de EternalTwin</span><input type="text" id="reauth-username" autocomplete="username" maxlength="120" value="${esc(account.username || '')}" required spellcheck="false"></label>
        <label class="field"><span>Contraseña</span>
          <span class="password-wrap">
            <input type="password" id="reauth-password" autocomplete="current-password" maxlength="512" required>
            <button type="button" class="btn btn-ghost btn-sm" data-toggle-password="reauth-password" aria-label="Mostrar contraseña" aria-pressed="false">${icon('eye', 15)}</button>
          </span>
        </label>
        <label class="check"><input type="checkbox" id="reauth-save"><span>Guardar credenciales cifradas para renovar automáticamente <small class="muted">AES-256-GCM; la clave maestra vive fuera del repositorio. Riesgo si alguien accede al servidor y a la clave.</small></span></label>
        <p class="muted small">La contraseña solo se envía al servidor por la conexión actual, se usa en memoria y nunca se devuelve ni se registra.</p>
        <p class="auth-assistant-msg auth-error" id="reauth-error" role="alert" hidden></p>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary btn-sm">${icon('key', 15)}<span>Iniciar sesión y sincronizar</span></button>
          <button type="button" class="btn btn-secondary btn-sm" id="reauth-cancel">Cancelar</button>
        </div>
      </form>
    </div>`;
    overlayRoot.appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector('#reauth-cancel').addEventListener('click', close);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) close();
      const toggle = event.target.closest('[data-toggle-password]');
      if (!toggle) return;
      const input = modal.querySelector('#reauth-password');
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      toggle.setAttribute('aria-label', showing ? 'Mostrar contraseña' : 'Ocultar contraseña');
      toggle.setAttribute('aria-pressed', showing ? 'false' : 'true');
    });
    modal.querySelector('#reauth-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const userInput = modal.querySelector('#reauth-username');
      const passInput = modal.querySelector('#reauth-password');
      const saveInput = modal.querySelector('#reauth-save');
      const errBox = modal.querySelector('#reauth-error');
      const username = userInput.value.trim();
      const password = passInput.value;
      if (!username || !password) {
        errBox.textContent = 'Introduce usuario y contraseña.';
        errBox.hidden = false;
        return;
      }
      const bodyToSend = { username, password, saveCredentials: saveInput.checked === true };
      passInput.value = '';
      close();
      const a = startAssistant({ title: `Iniciando sesión en «${account.label}»`, accountId: id });
      try {
        const res = await api(`/api/accounts/${encodeURIComponent(id)}/reauth`, { method: 'POST', body: bodyToSend });
        bodyToSend.password = '';
        a.finish(true, `Sesión iniciada${res.sync?.ok ? ' y brutos sincronizados' : ''}.`);
        toast(`Sesión de «${account.label}» iniciada.`, 'success');
      } catch (err) {
        bodyToSend.password = '';
        a.finish(false, describeLoginError(err, 'No se pudo iniciar sesión.'));
      }
      await refresh(true).catch(() => undefined);
      ctx.refreshOverview();
    });
    modal.querySelector('#reauth-password').focus({ preventScroll: true });
  }

  async function clearCredentials(id) {
    const account = accountById(id);
    if (!account) return;
    const ok = await confirmDialog({
      title: `Borrar credenciales cifradas de «${account.label}»`,
      message:
        'Se borrarán las credenciales cifradas guardadas. La sesión actual seguirá funcionando hasta que caduque; después tendrás que reintroducirlas.',
      confirmLabel: 'Borrar credenciales',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(id)}/credentials`, { method: 'DELETE' });
      toast('Credenciales cifradas borradas.', 'success');
      await refresh(true);
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudieron borrar las credenciales.', 'error');
    }
  }

  async function openGuidedLogin(accountId) {
    const account = accountById(accountId);
    if (!account) return;
    const existing = ctx.getLogin();
    if (remote) {
      remote.modal.querySelector('#remote-text')?.focus();
      toast('Ya hay una ventana de login abierta.', 'info');
      return;
    }
    if (existing && existing.accountId !== accountId && !['authenticated', 'error', 'timeout', 'closed'].includes(existing.state)) {
      toast('Hay un login guiado en curso para otra cuenta. Termínalo o cancélalo primero.', 'warning');
      return;
    }
    const button = el.querySelector(`button[data-account-action="login"][data-account="${CSS.escape(accountId)}"]`);
    if (button) button.disabled = true;
    try {
      const res = await api(`/api/accounts/${encodeURIComponent(accountId)}/login/start`, { method: 'POST' });
      ctx.setLogin(res.login || null);
      const modal = renderRemoteModal(account);
      overlayRoot.appendChild(modal);
      const entry = {
        accountId,
        modal,
        img: modal.querySelector('#remote-img'),
        pollTimer: null,
        blobUrl: '',
        lastSeq: '',
        active: true,
        terminal: false,
        lastState: 'starting',
        accountSynced: false,
        fetching: false,
        previousFocus: document.activeElement,
        onKey: null,
      };
      entry.onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeRemote({ notifyServer: true });
        }
      };
      document.addEventListener('keydown', entry.onKey, true);
      remote = entry;

      modal.addEventListener('click', (event) => {
        if (event.target === modal) {
          closeRemote({ notifyServer: true });
          return;
        }
        const actionBtn = event.target.closest('[data-remote-action]');
        if (actionBtn) {
          const action = actionBtn.getAttribute('data-remote-action');
          if (action === 'close' || action === 'cancel') closeRemote({ notifyServer: true });
          return;
        }
        const sendBtn = event.target.closest('[data-remote-send]');
        if (sendBtn) {
          const input = modal.querySelector('#remote-text');
          const text = input.value;
          if (!text) {
            input.focus();
            return;
          }
          sendRemote({ cmd: 'type', text }).then(() => {
            input.value = '';
            input.focus();
          });
          return;
        }
        const keyBtn = event.target.closest('[data-remote-key]');
        if (keyBtn) {
          sendRemote({ cmd: 'key', key: keyBtn.getAttribute('data-remote-key') });
          return;
        }
      });
      remote.img.addEventListener('click', (event) => {
        if (!remote || !remote.active || remote.img.hidden) return;
        const rect = remote.img.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const x = Math.round(((event.clientX - rect.left) / rect.width) * 1366);
        const y = Math.round(((event.clientY - rect.top) / rect.height) * 900);
        if (x < 0 || y < 0 || x > 1366 || y > 900) return;
        sendRemote({ cmd: 'click', x, y });
      });
      modal.querySelector('#remote-text').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          modal.querySelector('[data-remote-send="type"]')?.click();
        }
      });
      remote.pollTimer = setInterval(() => {
        void pollFrame();
      }, 750);
      updateRemoteStatus(ctx.getLogin());
      void pollFrame();
      modal.querySelector('#remote-text').focus({ preventScroll: true });
    } catch (err) {
      toast(err.message || 'No se pudo iniciar el navegador remoto.', 'error');
      if (err.status === 409) ctx.refreshOverview();
    } finally {
      if (button) button.disabled = Boolean(busy.has(accountId)) || Boolean(overview?.lock?.active) || Boolean(overview?.job?.active);
    }
  }

  // -------------------------------------------------------------------------
  // Carga y eventos
  // -------------------------------------------------------------------------

  async function refresh(showSkeleton = false) {
    if (refreshing) {
      needsRefresh = true;
      return;
    }
    refreshing = true;
    try {
      if (showSkeleton && !data) el.querySelector('#accounts-list').innerHTML = skeletonCards(2);
      const [accountsRes, overviewRes] = await Promise.all([api('/api/accounts'), api('/api/overview')]);
      data = accountsRes;
      overview = overviewRes;
      lastSig = accountSignature(overviewRes);
      render();
    } finally {
      refreshing = false;
      if (needsRefresh && !isEditing()) {
        needsRefresh = false;
        setTimeout(() => {
          refresh(false).catch(() => undefined);
        }, 50);
      }
    }
  }

  function accountSignature(o) {
    if (!o) return '';
    return JSON.stringify([
      (o.accounts || []).map((a) => [a.id, a.label, a.excluded, a.lastSyncAt, a.session?.state, a.session?.checkedAt, a.session?.message]),
      o.lock ? [o.lock.active, o.lock.stale, o.lock.pid] : null,
      o.job && o.job.active ? [o.job.active.id, o.job.active.kind] : null,
      o.settings?.webhooks?.levelUpWebhookConfigured ?? null,
    ]);
  }

  function onOverview(o) {
    if (!o) return;
    overview = o;
    const sig = accountSignature(o);
    if (!initialized || sig === lastSig) return;
    lastSig = sig;
    if (isEditing()) {
      needsRefresh = true;
      return;
    }
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refresh(false).catch(() => undefined);
    }, 250);
  }

  function onLogin(login) {
    const loginState = login ? `${login.accountId}:${login.state}` : '';
    const changed = loginState !== lastLoginKey;
    lastLoginKey = loginState;
    if (remote) updateRemoteStatus(login);
    if (changed && initialized && data && !isEditing()) {
      // El estado «login en curso» se refleja en la tarjeta de la cuenta sin esperar al overview.
      render();
    }
  }

  return {
    skeleton() {
      el.innerHTML = skeletonCards(2);
    },
    show() {
      if (!initialized) init();
      refresh(false).catch((err) => {
        if (err.status !== 401) toast(err.message || 'No se pudieron cargar las cuentas.', 'error');
      });
    },
    onOverview,
    onLogin,
    onAccountLogin,
    openGuidedLogin,
    closeRemote: () => closeRemote({ notifyServer: true }),
  };
}
