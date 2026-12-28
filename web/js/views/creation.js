// Vista «Crear brutos» por cuenta: oro, coste del siguiente slot, slots
// disponibles, barra de progreso hacia la compra, formulario de creación con
// vista previa de reglas, botón «Comprar slot» con confirmación e historial.

import { api } from '../api.js';
import { badge, confirmDialog, createTable, esc, fmtDate, icon, skeletonCards, toast } from '../ui.js';

const SLOT_LABELS = {
  inherit: 'Heredar global',
  off: 'Desactivada (off)',
  auto: 'Automática (auto)',
  recommend: 'Solo recomendación (recommend)',
};

const STATUS_LABELS = { completed: 'Completada', planned: 'Planificada', failed: 'Fallida' };

function validateNameLocal(name) {
  const issues = [];
  if (!name) issues.push('El nombre es obligatorio.');
  else {
    if (name.length < 3 || name.length > 16) issues.push('Debe tener entre 3 y 16 caracteres.');
    if (!/^[A-Za-z0-9_-]+$/.test(name)) issues.push('Solo letras sin tilde, números, guion y guion bajo.');
  }
  return issues;
}

export function createCreationView(ctx) {
  const el = document.getElementById('tab-creation');
  let initialized = false;
  let accounts = [];
  let selectedId = null;
  let detail = null;
  let busy = false;
  let loading = false;
  let overview = null;
  let lastSig = '';

  function init() {
    el.innerHTML = '<div id="creation-root">' + skeletonCards(4) + '</div>';
    el.addEventListener('click', onClick);
    el.addEventListener('submit', onSubmit);
    el.addEventListener('change', onChange);
    initialized = true;
  }

  function currentAccount() {
    return accounts.find((account) => account.id === selectedId) || accounts[0] || null;
  }

  function effectiveSettings() {
    const s = overview?.settings || {};
    return {
      slotPurchase: s.slotPurchase || 'off',
      slotMinReserve: typeof s.slotMinReserve === 'number' ? s.slotMinReserve : 0,
      slotMaxBrutes: typeof s.slotMaxBrutes === 'number' ? s.slotMaxBrutes : 0,
      slotMaxSpendPerRun: typeof s.slotMaxSpendPerRun === 'number' ? s.slotMaxSpendPerRun : 1000,
      slotAutoConfirm: Boolean(s.slotAutoConfirm),
      createEnabled: Boolean(s.createEnabled),
      createTargetBrutes: typeof s.createTargetBrutes === 'number' ? s.createTargetBrutes : 0,
      createAppearance: s.createAppearance === 'fixed' ? 'fixed' : 'random',
    };
  }

  async function load(force = false) {
    if (loading) return;
    loading = true;
    try {
      if (!accounts.length || force) {
        const data = await api('/api/accounts');
        accounts = data.accounts || [];
        if (!selectedId || !accounts.some((account) => account.id === selectedId)) {
          selectedId = accounts[0]?.id || null;
        }
      }
      if (!selectedId) {
        detail = null;
        render();
        return;
      }
      detail = await api(`/api/accounts/${encodeURIComponent(selectedId)}/creation`);
      const fresh = accounts.find((account) => account.id === selectedId);
      if (fresh && detail?.account) {
        Object.assign(fresh, {
          session: detail.account.session,
          creation: detail.account.creation,
          createTargetBrutes: detail.account.createTargetBrutes,
          slotPurchase: detail.account.slotPurchase,
          slotSpendConfirmedAt: detail.account.slotSpendConfirmedAt,
        });
      }
      render();
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'No se pudo cargar la creación de brutos.', 'error');
    } finally {
      loading = false;
    }
  }

  function progressHtml(creation, reserve) {
    const { gold, nextSlotCost } = creation;
    if (gold === null) {
      return '<p class="muted small">Sin datos de oro todavía. Pulsa «Sincronizar» en Cuentas o ejecuta el bot.</p>';
    }
    if (nextSlotCost === null) {
      return '<p class="muted small">El coste del siguiente slot no se ha podido leer del sitio.</p>';
    }
    if (nextSlotCost === 0) {
      return `<div class="progress tone-green" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100"><span class="progress-full"></span></div>
        <p class="muted small u-mt-6">Slot gratuito disponible: el próximo bruto no cuesta oro.</p>`;
    }
    const need = nextSlotCost + reserve;
    const pct = Math.max(0, Math.min(100, Math.round((gold / Math.max(1, need)) * 100)));
    const missing = Math.max(0, need - gold);
    const label =
      missing === 0
        ? `Saldo suficiente para el próximo slot (${gold} / ${need} de oro${reserve > 0 ? `, reserva ${reserve}` : ''}).`
        : `Faltan ${missing} de oro para el próximo slot (${gold} / ${need}${reserve > 0 ? `, incluye reserva de ${reserve}` : ''}).`;
    return `<div class="progress ${missing === 0 ? 'tone-green' : 'tone-amber'}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Progreso hacia el próximo slot"><span data-width="${pct}%"></span></div>
      <p class="muted small u-mt-6">${esc(label)}</p>`;
  }

  function render() {
    const root = el.querySelector('#creation-root');
    if (!root) return;
    if (!accounts.length) {
      root.innerHTML = `<div class="card"><div class="empty">${icon('accounts', 26)}<p>No hay cuentas configuradas.</p><p class="muted small">Añade una cuenta y renueva su sesión en «Cuentas».</p></div></div>`;
      return;
    }
    const account = currentAccount();
    if (!account) return;
    const settings = effectiveSettings();
    const creation = (detail && detail.account && detail.account.id === account.id ? detail.account.creation : account.creation) || {
      bruteCount: null,
      gold: null,
      nextSlotCost: null,
      slotsAvailable: null,
      freeSlotAvailable: null,
      canCreate: null,
      canBuySlot: null,
      updatedAt: null,
    };
    const rules = detail?.rules || null;
    const sessionState = (detail?.account?.session || account.session || { state: 'unknown' }).state;
    const sessionWarn = sessionState !== 'active';
    const effectiveStrategy = account.slotPurchase === 'inherit' ? settings.slotPurchase : account.slotPurchase;
    const targetBrutes = account.createTargetBrutes ?? settings.createTargetBrutes;
    const reserve = settings.slotMinReserve;
    const cost = creation.nextSlotCost;
    const slotsText = creation.slotsAvailable === 0 ? '0' : creation.freeSlotAvailable === true ? '≥1 (gratis)' : '—';
    const costText = cost === null ? '—' : cost === 0 ? 'Gratis' : `${cost} de oro`;
    const canBuyClickable = !busy && cost !== null && cost > 0;
    const signatures = JSON.stringify({
      selectedId,
      busy,
      creation,
      sessionState,
      effectiveStrategy,
      targetBrutes,
      reserve,
      accounts: accounts.map((a) => [a.id, a.label]),
      history: detail?.history,
    });
    const keepForm = root.querySelector('#creation-form') && lastSig !== '' && root.contains(document.activeElement);
    lastSig = signatures;

    const accountPicker =
      accounts.length > 1
        ? `<label class="field u-max-w-320"><span>Cuenta</span><select id="creation-account">${accounts
            .map((a) => `<option value="${esc(a.id)}" ${a.id === account.id ? 'selected' : ''}>${esc(a.label)} (${esc(a.id)})</option>`)
            .join('')}</select></label>`
        : '';

    const rulesHtml = rules
      ? `<ul class="rules-list">
          <li>Nombre: ${rules.name.minLength}–${rules.name.maxLength} caracteres, patrón <code>${esc(rules.name.pattern)}</code>. Único sin distinguir mayúsculas; el sitio comprueba la disponibilidad antes de crear.</li>
          <li>Palabras prohibidas: ${rules.name.bannedWordsKnown ? 'lista conocida' : 'lista <strong>no verificada</strong> (el sitio puede rechazar un nombre; se reintenta con otro)'}.</li>
          <li>Slot: comprar un slot ocurre al crear el bruto con coste &gt; 0 (${rules.slot.baseCost} de oro el 4.º, +1/3 por cada bruto extra). Tope máximo de brutos: ${rules.slot.maxSlotsKnown ? rules.slot.maxSlots : 'no verificado'}.</li>
          <li>Apariencia: la genera el cliente del sitio; <code>fixed</code> pulsa «Lock appearance» para conservar la mostrada al cargar la página.</li>
          <li>Versión de reglas: <code>${esc(rules.version)}</code> (comprobadas ${esc(rules.checkedAt)}).</li>
        </ul>`
      : '<p class="muted small">Cargando reglas…</p>';

    const history = detail?.history || { creations: [], purchases: [] };
    const historyRows = [
      ...(history.creations || []).map((r) => ({
        at: r.at,
        kind: 'Creación',
        name: r.name,
        cost: r.cost,
        status: r.status,
        confirmedBy: r.confirmedBy,
        reason: r.reason,
      })),
      ...(history.purchases || []).map((r) => ({
        at: r.at,
        kind: 'Compra de slot',
        name: r.name,
        cost: r.cost,
        status: r.status,
        confirmedBy: r.confirmedBy,
        reason: r.reason,
      })),
    ].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

    if (keepForm) {
      // Actualiza solo el estado dinámico sin perder lo que la persona escribe.
      const status = root.querySelector('#creation-dynamic');
      if (status)
        status.innerHTML = dynamicStatusHtml(creation, sessionWarn, effectiveStrategy, targetBrutes, reserve, costText, slotsText);
      const hist = root.querySelector('#creation-history');
      if (hist) renderHistory(hist, historyRows);
    } else {
      root.innerHTML = `
        <div class="stack">
          <div class="card">
            <div class="card-head">
              <div>
                <h2>Crear brutos · ${esc(account.label)}</h2>
                <p class="muted small">${esc(account.id)} · Estrategia de slot: ${esc(SLOT_LABELS[effectiveStrategy] || effectiveStrategy)} · Objetivo de brutos: ${targetBrutes > 0 ? targetBrutes : 'sin objetivo'} · Automatización: ${settings.createEnabled ? 'activada' : 'desactivada'}</p>
              </div>
              <div class="form-actions">${accountPicker}</div>
            </div>
            <div id="creation-dynamic">${dynamicStatusHtml(creation, sessionWarn, effectiveStrategy, targetBrutes, reserve, costText, slotsText)}</div>
          </div>

          <div class="grid-2">
            <div class="card">
              <div class="card-head"><div><h2>Crear un bruto</h2><p class="muted small">El nombre se valida en local y contra el sitio; si está ocupado se reintenta con otro.</p></div></div>
              <form id="creation-form" class="stack-sm" autocomplete="off">
                <label class="check"><input type="checkbox" id="creation-auto-name" checked><span>Generar nombre automáticamente</span></label>
                <label class="field"><span>Nombre ${''}</span><input type="text" id="creation-name" maxlength="16" placeholder="Ej.: Gladiator-1" spellcheck="false" disabled></label>
                <p class="muted small" id="creation-name-hint">Nombre: 3–16 caracteres; letras sin tilde, números, guion y guion bajo.</p>
                <label class="field"><span>Apariencia</span>
                  <select id="creation-appearance">
                    <option value="random" ${settings.createAppearance !== 'fixed' ? 'selected' : ''}>Aleatoria (la genera el sitio)</option>
                    <option value="fixed" ${settings.createAppearance === 'fixed' ? 'selected' : ''}>Fija: bloquear la mostrada al cargar</option>
                  </select>
                </label>
                <div class="form-actions">
                  <button type="submit" class="btn btn-primary" id="creation-submit" ${busy ? 'disabled' : ''}>${icon('plus', 16)}<span>Crear bruto</span></button>
                  <button type="button" class="btn btn-secondary" id="creation-buy-slot" ${canBuyClickable ? '' : 'disabled'}>${icon('star', 16)}<span>Comprar slot</span></button>
                </div>
                <p class="muted small">Comprar un slot crea el bruto en la misma operación (el sitio descuenta el oro y sube el límite de la cuenta).</p>
              </form>
            </div>
            <details class="card rules-card">
              <summary>Reglas verificadas <span class="muted small">Ayuda sobre nombres, slots y apariencia</span></summary>
              <div class="rules-body">${rulesHtml}</div>
            </details>
          </div>

          <div class="card">
            <div class="card-head"><div><h2>Historial de creaciones y compras</h2><p class="muted small">Registrado en <code>state.json</code> (<code>creations[]</code> y <code>slotPurchases[]</code>).</p></div></div>
            <div id="creation-history"></div>
          </div>
        </div>`;
      const historyContainer = root.querySelector('#creation-history');
      if (historyContainer) renderHistory(historyContainer, historyRows);
      const auto = root.querySelector('#creation-auto-name');
      const nameInput = root.querySelector('#creation-name');
      if (auto && nameInput) {
        auto.addEventListener('change', () => {
          nameInput.disabled = auto.checked;
          if (auto.checked) nameInput.value = '';
        });
      }
    }
  }

  function dynamicStatusHtml(creation, sessionWarn, effectiveStrategy, targetBrutes, reserve, costText, slotsText) {
    return `
      ${
        sessionWarn
          ? `<div class="alert alert-warning" id="creation-session-alert">${icon('alert', 18)}<div class="alert-body"><span class="alert-title">Sesión caducada o no activa</span><span class="alert-message">Renueva la sesión en «Cuentas → Renovar sesión» y sincroniza antes de crear brutos. El bot no guarda contraseñas.</span></div></div>`
          : ''
      }
      <div class="stats-grid">
        <div class="stat"><div class="stat-top"><span class="stat-label">Oro disponible</span></div><div class="stat-value" id="creation-status-gold">${creation.gold === null ? '—' : esc(creation.gold)}</div><div class="stat-sub">Saldo de la cuenta</div></div>
        <div class="stat"><div class="stat-top"><span class="stat-label">Brutos</span></div><div class="stat-value" id="creation-status-brutes">${creation.bruteCount === null ? '—' : esc(creation.bruteCount)}</div><div class="stat-sub">Objetivo: ${targetBrutes > 0 ? esc(targetBrutes) : 'sin objetivo'}</div></div>
        <div class="stat"><div class="stat-top"><span class="stat-label">Slots disponibles</span></div><div class="stat-value" id="creation-status-slots">${esc(slotsText)}</div><div class="stat-sub">El límite total no se expone en el sitio</div></div>
        <div class="stat"><div class="stat-top"><span class="stat-label">Próximo slot</span></div><div class="stat-value" id="creation-status-cost">${esc(costText)}</div><div class="stat-sub">Estrategia: ${esc(SLOT_LABELS[effectiveStrategy] || effectiveStrategy)}</div></div>
      </div>
      <div class="u-mt-14" id="creation-progress">${progressHtml(creation, reserve)}</div>
      <p class="muted small u-mt-10">Última lectura: ${creation.updatedAt ? esc(fmtDate(creation.updatedAt)) : 'nunca'} · Coste y oro leídos del botón de oro de la portada.</p>`;
  }

  function renderHistory(container, rows) {
    createTable(container, {
      rows,
      pageSize: 8,
      searchPlaceholder: 'Filtrar historial…',
      emptyText: 'Todavía no hay creaciones ni compras registradas.',
      emptyHint: 'Usa el formulario o el botón «Comprar slot».',
      searchValue: (r) => `${r.kind} ${r.name} ${r.status} ${r.reason || ''}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        {
          key: 'fecha',
          label: 'Fecha',
          sortValue: (r) => r.at || '',
          render: (r) => `<span class="mono small">${esc(fmtDate(r.at))}</span>`,
        },
        { key: 'tipo', label: 'Tipo', sortValue: (r) => r.kind, render: (r) => esc(r.kind) },
        {
          key: 'nombre',
          label: 'Bruto',
          sortValue: (r) => r.name || '',
          render: (r) => `<span class="td-strong">${esc(r.name || '—')}</span>`,
        },
        {
          key: 'coste',
          label: 'Coste',
          align: 'right',
          sortValue: (r) => r.cost ?? 0,
          render: (r) => `<span class="mono">${r.cost === null || r.cost === undefined ? '—' : `${esc(r.cost)} oro`}</span>`,
        },
        {
          key: 'estado',
          label: 'Estado',
          sortValue: (r) => r.status || '',
          render: (r) =>
            badge(STATUS_LABELS[r.status] || r.status || '—', r.status === 'completed' ? 'green' : r.status === 'failed' ? 'red' : 'amber'),
        },
        { key: 'confirmado', label: 'Confirmado por', sortValue: (r) => r.confirmedBy || '', render: (r) => esc(r.confirmedBy || '—') },
        { key: 'motivo', label: 'Motivo', sortValue: (r) => r.reason || '', render: (r) => esc(r.reason || '—') },
      ],
    });
  }

  async function submitCreate(name, appearance, confirmSpend) {
    const account = currentAccount();
    if (!account) return;
    busy = true;
    render();
    try {
      const res = await api(`/api/accounts/${encodeURIComponent(account.id)}/creation/create`, {
        method: 'POST',
        body: { name: name || null, appearance, confirmSpend },
      });
      if (res.ok) {
        const created = res.created || {};
        toast(`Bruto «${created.name}» creado${created.cost ? ` (coste ${created.cost} de oro)` : ''}.`, 'success');
      } else if (res.error === 'auth_required') {
        toast('La sesión del juego caducó. Renueva la sesión en Cuentas.', 'error');
      } else {
        toast(res.message || `No se pudo crear el bruto (${res.error || 'error'}).`, 'error');
      }
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'No se pudo crear el bruto.', 'error');
    } finally {
      busy = false;
      await load(true);
      ctx.refreshOverview();
    }
  }

  async function onClick(event) {
    const submitBuy = event.target.closest('#creation-buy-slot');
    if (submitBuy && !submitBuy.disabled) {
      const account = currentAccount();
      const creation = detail?.account?.creation || account?.creation || {};
      const cost = creation.nextSlotCost;
      const gold = creation.gold;
      if (!account || cost === null || cost <= 0) return;
      const reserve = effectiveSettings().slotMinReserve;
      const ok = await confirmDialog({
        title: 'Comprar un slot con oro',
        message: `Se gastarán ${cost} de oro del saldo actual (${gold ?? '?'}). Reserva configurada: ${reserve}. El sitio creará un bruto nuevo con nombre generado y subirá el límite de la cuenta. Esta acción no se puede deshacer.`,
        confirmLabel: 'Comprar slot',
        danger: cost > 0,
      });
      if (!ok) return;
      busy = true;
      render();
      try {
        const res = await api(`/api/accounts/${encodeURIComponent(account.id)}/creation/buy-slot`, {
          method: 'POST',
          body: { confirm: true, appearance: effectiveSettings().createAppearance },
        });
        if (res.ok) {
          const created = res.created || {};
          toast(`Slot comprado: bruto «${created.name}» creado por ${created.cost ?? cost} de oro.`, 'success');
        } else if (res.error === 'auth_required') {
          toast('La sesión del juego caducó. Renueva la sesión en Cuentas.', 'error');
        } else {
          toast(res.message || `No se pudo comprar el slot (${res.error || 'error'}).`, 'error');
        }
      } catch (err) {
        if (err.status !== 401) toast(err.message || 'No se pudo comprar el slot.', 'error');
      } finally {
        busy = false;
        await load(true);
        ctx.refreshOverview();
      }
    }
  }

  async function onSubmit(event) {
    const form = event.target.closest('#creation-form');
    if (!form) return;
    event.preventDefault();
    if (busy) return;
    const account = currentAccount();
    if (!account) return;
    const auto = form.querySelector('#creation-auto-name')?.checked !== false;
    const name = auto ? '' : String(form.querySelector('#creation-name')?.value || '').trim();
    const appearance = form.querySelector('#creation-appearance')?.value === 'fixed' ? 'fixed' : 'random';
    if (!auto) {
      const issues = validateNameLocal(name);
      if (issues.length > 0) {
        toast(issues.join(' '), 'warning');
        form.querySelector('#creation-name')?.focus();
        return;
      }
    }
    const creation = detail?.account?.creation || account.creation || {};
    const cost = creation.nextSlotCost;
    const confirmSpend = typeof cost === 'number' && cost > 0;
    if (confirmSpend) {
      const reserve = effectiveSettings().slotMinReserve;
      const ok = await confirmDialog({
        title: 'Crear bruto gastando oro',
        message: `${auto ? 'Se generará un nombre automáticamente' : `Se creará el bruto «${name}»`}. El siguiente slot cuesta ${cost} de oro (saldo actual ${creation.gold ?? '?'}, reserva ${reserve}). ¿Confirmas el gasto?`,
        confirmLabel: 'Crear y gastar',
        danger: true,
      });
      if (!ok) return;
    }
    await submitCreate(name, appearance, confirmSpend);
  }

  async function onChange(event) {
    if (event.target.closest('#creation-account')) {
      selectedId = event.target.value;
      accounts = [];
      detail = null;
      await load(true);
    }
  }

  return {
    show() {
      if (!initialized) init();
      void load(true);
    },
    onOverview(o) {
      overview = o;
      if (initialized) render();
    },
  };
}
