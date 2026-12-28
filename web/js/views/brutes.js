// Vista Brutos: subidas de nivel pendientes (opciones reales o simuladas vía worker),
// listado, historial de mejoras y detalle por bruto (combates, nivel, días, torneos).

import { api } from '../api.js';
import { levelChart } from '../charts.js';
import { STRATEGY_OR_INHERIT, strategyLabel, strategyOptions } from '../../strategies.js';
import {
  badge,
  CHOICE_TYPE_LABEL,
  confirmDialog,
  createTable,
  esc,
  fmtDate,
  fmtRelative,
  icon,
  skeleton,
  skeletonTable,
  toast,
} from '../ui.js';

const LEVELUP_ERRORS = {
  auth_required: 'La sesión ha caducado. Renuévala en «Cuentas → Renovar sesión».',
  challenge_required: 'El sitio pide captcha o 2FA. Completa la verificación en «Cuentas → Renovar sesión».',
  locked: 'El bot está ocupado con otra tarea. Espera a que termine y vuelve a intentarlo.',
  rate_limited: 'El sitio ha limitado las peticiones. Inténtalo más tarde.',
  selector_not_found: 'No se encontró la pantalla LEVEL UP! (posible cambio del sitio).',
  http_error: 'Error HTTP del sitio. Revisa los registros.',
  no_level_up_pending: 'Este bruto ya no tiene subidas de nivel pendientes.',
  invalid_choice: 'La opción ya no es válida. Vuelve a cargar las opciones.',
  bot_busy: 'El bot está en ejecución. Espera a que termine para continuar.',
};

function levelUpError(code, message) {
  return LEVELUP_ERRORS[code] || message || code || 'No se pudo completar la operación.';
}

// Etiquetas derivadas de la única fuente de verdad (/strategies.js).
const STRATEGY_LABELS = Object.fromEntries(STRATEGY_OR_INHERIT.map((id) => [id, strategyLabel(id, { short: true })]));

const SMART_REASON_LABEL = {
  no_valid_choice: 'Sin opciones válidas.',
  unknown_data: 'La mejor opción usa datos no verificados.',
  missing_build_data: 'No se pudo leer el build del bruto (armas, habilidades, mascotas y stats).',
  low_confidence: 'La diferencia entre la mejor y la segunda opción es menor que el umbral configurado.',
};


function bruteRankBadge(rank, ascensions = null, buildRead = false) {
  if (rank === null || rank === undefined) return badge(buildRead ? 'Rango no disponible en el sitio' : 'Rango sin leer todavía', 'neutral', 'crown');
  const position = 12 - rank;
  const asc = typeof ascensions === 'number' && ascensions > 0 ? ` · ${ascensions} asc.` : '';
  return badge(`Rango ${position}/12${asc}`, position >= 10 ? 'violet' : 'info', 'crown');
}

/** Motivos de fallo de captura con su texto legible. */
const PORTRAIT_REASON_TEXT = {
  brute_image_not_found: 'El sitio no mostró la imagen oficial del bruto en la celda.',
  element_not_found: 'El sitio no mostró la imagen oficial del bruto en la celda.',
  element_without_size: 'El elemento visual del personaje no tenía tamaño legible.',
  element_too_large: 'El elemento visual era demasiado grande para ser el personaje.',
  screenshot_not_png: 'El sitio no devolvió una imagen PNG válida del personaje.',
  data_url_invalid_png: 'La imagen oficial del personaje no era un PNG válido.',
  data_url_decode_failed: 'La imagen del bruto no se pudo decodificar.',
  element_not_visible: 'El elemento visual del personaje no era visible.',
  element_too_small: 'El elemento visual era demasiado pequeño.',
  auth_required: 'La sesión de la cuenta no está activa.',
  challenge_required: 'El sitio pide captcha o 2FA.',
  selector_not_found: 'No se encontró la celda del bruto (¿cambió el sitio?).',
  locked: 'El bot está ocupado; inténtalo cuando termine.',
};

function portraitReasonText(reason) {
  if (!reason) return 'Sin captura del personaje todavía.';
  const raw = String(reason);
  if (/^screenshot_failed:/.test(raw)) return 'No se pudo capturar el elemento visual del personaje.';
  return PORTRAIT_REASON_TEXT[raw] || raw.replace(/_/g, ' ');
}

/** Avatar genérico propio (SVG), solo como último recurso cuando la captura falla. */
function portraitFallback(name, reason = '') {
  const initial = esc(String(name || '?').slice(0, 1).toUpperCase());
  return `<div class="portrait-fallback" role="img" aria-label="Avatar genérico de ${esc(name)}">
    <svg viewBox="0 0 120 120" class="portrait-fallback-svg" aria-hidden="true"><circle cx="60" cy="42" r="22" /><path d="M20 108c4-24 20-36 40-36s36 12 40 36z" /></svg>
    <span class="portrait-initial" aria-hidden="true">${initial}</span>
  </div>
  <p class="muted small portrait-note">Avatar genérico (último recurso). ${reason ? `Motivo: ${esc(portraitReasonText(reason))}` : 'Aún no se ha capturado el personaje.'}</p>`;
}

/** Distingue «no leído todavía» de «no disponible en el sitio». */
function valueOrState(value, buildRead, { unit = '' } = {}) {
  if (typeof value === 'number' && Number.isFinite(value)) return `<span class="mono stat-bar-value">${esc(value)}${unit ? `<span class="muted small"> ${esc(unit)}</span>` : ''}</span>`;
  if (!buildRead) return '<span class="state-chip state-unread">Sin leer todavía</span>';
  return '<span class="state-chip state-na">No disponible en el sitio</span>';
}

function statBars(build, buildRead) {
  const stats = [
    ['Vida', build?.hp, 'HP'],
    ['Fuerza', build?.strength],
    ['Agilidad', build?.agility],
    ['Velocidad', build?.speed],
  ];
  const numeric = stats.map(([, v]) => (typeof v === 'number' && Number.isFinite(v) ? v : 0));
  const max = Math.max(1, ...numeric);
  return stats
    .map(([label, value]) => {
      const known = typeof value === 'number' && Number.isFinite(value);
      const pct = known ? Math.max(4, Math.min(100, Math.round((value / max) * 100))) : 0;
      return `<div class="stat-bar-row${known ? '' : ' is-unknown'}">
        <span class="stat-bar-label">${esc(label)}</span>
        <span class="stat-bar" role="meter" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${known ? value : 0}"><svg class="stat-bar-svg" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="stat-bar-fill" x="0" y="0" width="${pct}" height="10" rx="5"></rect></svg></span>
        ${known ? `<span class="mono stat-bar-value">${esc(value)}</span>` : `<span class="stat-bar-state">${valueOrState(null, buildRead)}</span>`}
      </div>`;
    })
    .join('');
}

/** Lista de objetos de la ficha combinando `items` (con icono/descripción) y las listas simples. */
function mergeItems(build) {
  const out = Array.isArray(build?.items) ? [...build.items] : [];
  const norm = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const has = (kind, name) => out.some((item) => item.kind === kind && norm(item.name) === norm(name));
  for (const kind of ['weapon', 'skill', 'pet']) {
    const list = Array.isArray(build?.[`${kind}s`]) ? build[`${kind}s`] : [];
    for (const name of list) {
      if (!has(kind, name)) out.push({ kind, name, label: name, description: null, icon: null });
    }
  }
  return out;
}

function itemIcon(item) {
  if (item.icon && /^data:image\/png;base64,/.test(item.icon)) {
    return `<img class="item-card-img" src="${esc(item.icon)}" alt="" width="34" height="34" loading="lazy">`;
  }
  const fallback = { weapon: 'sword', skill: 'sparkles', pet: 'paw', stat: 'chart' }[item.kind] || 'brute';
  return `<span class="item-card-fallback" aria-hidden="true">${icon(fallback, 18)}</span>`;
}

function itemGrid(title, iconName, items, emptyText, { buildRead = false } = {}) {
  const list = Array.isArray(items) ? items : [];
  return `<section class="item-group" aria-label="${esc(title)}">
    <h3>${icon(iconName, 15)}<span>${esc(title)}</span><span class="count-pill">${list.length}</span></h3>
    ${
      list.length
        ? `<ul class="item-grid">${list
            .map(
              (item) => `<li class="item-card">
                <span class="item-card-icon">${itemIcon(item)}</span>
                <span class="item-card-body">
                  <span class="item-card-name">${esc(item.nameEs || item.label || item.name)}</span>
                  <span class="item-card-desc muted small">${(() => {
                    if (item.descriptionEs) return esc(item.descriptionEs);
                    if (item.available === false) return esc(`Descripción no disponible: ${item.unavailableReason || 'sin texto verificado'}`);
                    if (item.description) return esc(item.description);
                    return buildRead ? 'Descripción no disponible: sin texto en el sitio ni en el catálogo.' : 'Sin leer todavía.';
                  })()}</span>
                  ${item.effectEs ? `<span class="item-card-effect muted small"><strong>Efecto:</strong> ${esc(item.effectEs)}</span>` : ''}
                  ${item.available !== false && item.descriptionEs ? `<span class="item-card-source muted small">Fuente: ${esc(item.source || 'catálogo')}</span>` : ''}
                </span>
              </li>`,
            )
            .join('')}</ul>`
        : `<p class="empty-inline">${buildRead ? esc(emptyText) : 'Sin leer todavía. Pulsa «Sincronizar bruto» para leer la celda.'}</p>`
    }
  </section>`;
}

function siteOutcomeBadge(outcome) {
  if (outcome === 'win') return badge('Victoria', 'success', 'star');
  if (outcome === 'loss') return badge('Derrota', 'danger', 'alert');
  if (outcome === 'levelup') return badge('Subida de nivel', 'info', 'sparkles');
  return badge('Combate', 'neutral');
}

/** Línea de tiempo de la evolución de nivel: hitos reales de /destiny + levelUps[] del bot. */
function levelTimeline(build, levelUps) {
  const fate = Array.isArray(build?.fate) ? build.fate : [];
  const buildItems = Array.isArray(build?.items) ? build.items : [];
  const itemText = (kind, name) => buildItems.find((item) => item.kind === kind && String(item.name || '').toLowerCase() === String(name || '').toLowerCase());
  const milestones = [...fate]
    .sort((a, b) => a.level - b.level)
    .map((entry) => {
      const item = itemText(entry.kind, entry.name);
      const desc = item?.descriptionEs || (item?.available === false ? `Descripción no disponible: ${item.unavailableReason || 'sin texto verificado'}` : '');
      return { level: entry.level, text: entry.label || entry.name, kind: entry.kind, source: 'sitio', desc };
    });
  const botRecords = (Array.isArray(levelUps) ? levelUps : [])
    .filter((h) => h.status === 'completed' || h.status === 'planned')
    .map((h) => ({
      level: h.newLevel,
      text: `${h.choiceLabel || 'Mejora'}${h.choiceCategory ? ` (${h.choiceCategory})` : ''}`,
      kind: h.choiceType || 'unknown',
      source: h.status === 'planned' ? 'recomendación' : 'bot',
      reason: h.reason || null,
      engine: h.engineVersion || null,
      recommendation: Boolean(h.recommendationOnly),
      desc: h.text?.descriptionEs || h.text?.effectEs || (h.text && h.text.available === false ? `Descripción no disponible: ${h.text.unavailableReason || 'sin texto verificado'}` : ''),
    }));
  const rows = [...milestones, ...botRecords].sort((a, b) => (a.level ?? 0) - (b.level ?? 0));
  if (rows.length === 0) {
    return `<div class="empty-inline">${build ? 'El sitio no mostró mejoras en /destiny y el bot aún no registró subidas.' : 'Sin leer todavía. Pulsa «Sincronizar bruto» para leer las mejoras por nivel.'}</div>`;
  }
  return `<ol class="level-timeline">${rows
    .map(
      (row) => `<li class="level-timeline-item level-kind-${esc(row.kind || 'unknown')}">
        <span class="level-timeline-dot" aria-hidden="true"></span>
        <span class="level-timeline-level">Nivel ${esc(row.level ?? '—')}</span>
        <span class="level-timeline-text">${esc(row.text)}</span>
        ${row.desc ? `<span class="level-timeline-desc muted small">${esc(row.desc)}</span>` : ''}
        <span class="level-timeline-source muted small">${esc(row.source)}${row.recommendation ? ' · solo recomendación' : ''}${row.engine ? ` · ${esc(row.engine)}` : ''}${row.reason ? ` · ${esc(row.reason)}` : ''}</span>
      </li>`,
    )
    .join('')}</ol>`;
}

function outcomeBadge(outcome) {
  if (outcome === 'win') return badge('Victoria', 'success', 'star');
  if (outcome === 'loss') return badge('Derrota', 'danger', 'alert');
  return badge('Desconocido', 'neutral');
}

function levelUpTypeLabel(type) {
  return CHOICE_TYPE_LABEL[type] || type || 'Mejora';
}

/** Razonamiento de una decisión smart guardada en el historial (o «—» si no hubo motor smart). */
function reasoningCell(h) {
  if (!h.engineVersion) return `<span class="muted">${esc(h.reason || '—')}</span>`;
  const alts = Array.isArray(h.alternatives)
    ? h.alternatives
        .slice(0, 3)
        .map((alt) => `${esc(alt.label || `opción ${alt.index + 1}`)}${alt.known === false ? ' (sin clasificar)' : ''} ${Number(alt.total).toFixed(1)}${Array.isArray(alt.notes) && alt.notes.length ? ` [${esc(alt.notes.join(', '))}]` : ''}`)
        .join(' · ')
    : '';
  const flags = [h.recommendationOnly ? 'solo recomendación' : '', h.lowConfidence ? 'baja confianza' : '', h.reason || '']
    .filter(Boolean)
    .join(' · ');
  return `<div class="reasoning">${badge(h.profile || 'smart', 'info')}${h.choiceCategory ? ` ${badge(`categoría: ${h.choiceCategory}`, 'accent')}` : ''} <span class="muted small">${esc(h.engineVersion)} · confianza ${esc(h.confidence ?? '—')}${flags ? ` · ${esc(flags)}` : ''}</span>${alts ? `<div class="muted small reasoning-alts">Alternativas: ${alts}</div>` : ''}</div>`;
}

// ---------------------------------------------------------------------------
// Rango y torneos en la ficha (presentación; los datos vienen del servidor)
// ---------------------------------------------------------------------------

const TOURNAMENT_TYPE_TEXT = {
  daily: 'Diario',
  global: 'Global',
  unlimited_global: 'Global ilimitado',
  battle_royale: 'Battle Royale',
  unknown: 'Desconocido',
};

function tournamentTypeText(type) {
  return TOURNAMENT_TYPE_TEXT[type] || type || 'Desconocido';
}

function tournamentOutcomeBadge(outcome, verified = true) {
  if (outcome === 'winner') return badge('Campeón', 'success', 'trophy');
  if (outcome === 'eliminated') return badge('Eliminado', 'neutral', 'sword');
  return badge(verified ? 'Sin resultado' : 'Desconocido', 'warning');
}

function fmtPctValue(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(value * 100)} %`;
}

function fmtHour(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const TOURNAMENT_STATE_ICON = {
  finished: 'trophy',
  in_progress: 'clock',
  registered: 'check',
  not_registered: 'calendar',
  unavailable: 'ban',
  unread: 'eye-off',
};

function todayTournamentBlock(today, name) {
  const t = today || { state: 'unread', label: 'Sin leer todavía', detail: 'Sincroniza el bruto para leer el estado del torneo.', tone: 'neutral', canRegister: false };
  const iconName = TOURNAMENT_STATE_ICON[t.state] || 'calendar';
  return `<div class="tourn-today tourn-${esc(t.state)}" data-tournament-today>
    <span class="tourn-chip tone-${esc(t.tone || 'neutral')}" role="status">${icon(iconName, 14)}<span>${esc(t.label)}</span></span>
    <span class="tourn-today-detail muted small">${esc(t.detail)}</span>
    ${t.canRegister ? `<button type="button" class="btn btn-secondary btn-sm" data-tournament-register="${esc(name)}">${icon('trophy', 14)}<span>Inscribir</span></button>` : ''}
  </div>`;
}

/** Insignia de rango con color propio de categoría, barra de progreso y requisito en una frase. */
function rankHero(rankInfo, rank, buildRead) {
  if (!rankInfo) {
    return `<div class="rank-hero rank-sin-leer">
      <div class="rank-hero-top"><span class="rank-hero-icon">${icon('crown', 20)}</span><div class="rank-hero-info"><span class="rank-hero-name">${buildRead ? 'Rango no disponible en el sitio' : 'Rango sin leer todavía'}</span><span class="rank-hero-tier">${buildRead ? 'La celda no mostró el enlace de ranking' : 'Pulsa «Sincronizar bruto»'}</span></div></div>
    </div>`;
  }
  const tier = rankInfo.tier || { key: 'bronze', label: 'Bronce', icon: 'medal', tone: 'rank-bronze' };
  const known = rankInfo.winsVerified !== null && rankInfo.winsVerified !== undefined;
  const value = rankInfo.barValue;
  const max = Math.max(1, rankInfo.barMax || rankInfo.winsNeeded || 1);
  const pct = known && Number.isFinite(value) ? Math.max(2, Math.min(100, Math.round((value / max) * 100))) : 0;
  const asc = typeof rankInfo.ascensions === 'number' && rankInfo.ascensions > 0 ? ` · ${rankInfo.ascensions} ascensión(es)` : '';
  const progressText = known
    ? `${rankInfo.winsVerified} / ${rankInfo.winsNeeded} victoria(s) de torneo diario verificadas${rankInfo.winsSince ? ` desde el ${esc(rankInfo.winsSince)}` : ''}${rankInfo.winsVerified >= rankInfo.winsNeeded ? ' · listo para subir' : ''}.`
    : 'Sin historial de torneos leído: el progreso queda sin verificar hasta pulsar «Sincronizar torneos».';
  return `<div class="rank-hero ${esc(tier.tone)}" data-rank-hero="${esc(rankInfo.position)}">
    <div class="rank-hero-top">
      <span class="rank-hero-icon">${icon(tier.icon, 20)}</span>
      <div class="rank-hero-info">
        <span class="rank-hero-name">${esc(rankInfo.label)}/12</span>
        <span class="rank-hero-tier">${esc(tier.label)}${esc(asc)}</span>
      </div>
      <span class="rank-hero-count mono" aria-hidden="true">${known ? `${esc(rankInfo.winsVerified)}/${esc(rankInfo.winsNeeded)}` : `—/${esc(rankInfo.winsNeeded)}`}</span>
    </div>
    <span class="rank-bar" role="meter" aria-label="Progreso hacia el siguiente rango" aria-valuemin="0" aria-valuemax="${esc(max)}" aria-valuenow="${known ? esc(value) : 0}"${known ? '' : ' aria-valuetext="Desconocido"'}>
      <svg class="stat-bar-svg" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="rank-bar-fill" x="0" y="0" width="${pct}" height="10" rx="5"></rect></svg>
    </span>
    <p class="rank-line rank-req">${esc(rankInfo.requirement)}</p>
    <p class="muted small rank-progress-note">${progressText}</p>
  </div>`;
}

function rankLadderList(steps, currentRank) {
  const list = Array.isArray(steps) ? steps : [];
  if (!list.length) return '<p class="empty-inline">Sin escalera de rangos disponible.</p>';
  return `<ol class="rank-ladder-v4" aria-label="Escalera de rangos (12 en total)">${list
    .map((step) => {
      const marker = step.state === 'passed' ? icon('check', 13) : step.state === 'current' ? icon('star', 13) : '';
      const stateText = step.state === 'passed' ? 'superado' : step.state === 'current' ? 'actual' : 'futuro';
      return `<li class="rank-step-v4 state-${esc(step.state)} ${esc(step.tier?.tone || 'rank-bronze')}"${step.state === 'current' ? ' aria-current="step"' : ''}>
        <span class="rank-step-v4-pos">${esc(step.position)}${marker ? `<span class="rank-step-v4-marker">${marker}</span>` : ''}</span>
        <span class="rank-step-v4-name">Rango ${esc(step.position)}</span>
        <span class="rank-step-v4-req">${step.isMax ? `${esc(step.winsNeeded)} + asc.` : `${esc(step.winsNeeded)} victoria(s)`}</span>
        <span class="sr-only">${stateText}</span>
      </li>`;
    })
    .join('')}</ol>${
    currentRank === null || currentRank === undefined
      ? '<p class="muted small rank-unknown-note">El rango actual es unknown: la escalera se muestra sin resaltar ninguno.</p>'
      : ''
  }`;
}

function tournamentSummaryCards(insights) {
  const s = insights || {};
  const streak = s.streak || { outcome: null, count: 0 };
  const streakText = streak.outcome ? `${streak.count} ${streak.outcome === 'winner' ? 'victoria(s)' : 'derrota(s)'} seguidas` : 'Sin racha verificada';
  const bestRound = s.bestRound !== null && s.bestRound !== undefined ? `Ronda ${s.bestRound}` : '—';
  const bestPlace = s.bestPlace !== null && s.bestPlace !== undefined ? `#${s.bestPlace}` : '—';
  const rewardText = s.rewardGoldKnown || s.rewardXpKnown ? `${s.rewardGold ?? 0} oro · ${s.rewardXp ?? 0} XP` : '—';
  const cards = [
    { label: 'Torneos jugados', value: s.played ?? 0, sub: `${s.verified ?? 0} verificado(s) · ${s.dailyPlayed ?? 0} diario(s)`, iconName: 'trophy', tone: 'tone-amber' },
    { label: 'Títulos', value: s.titles ?? 0, sub: `Tasa de éxito ${fmtPctValue(s.successRate)}`, iconName: 'crown', tone: 'tone-violet' },
    { label: 'Mejor ronda', value: bestRound, sub: `Mejor puesto ${bestPlace}`, iconName: 'sword', tone: 'tone-blue' },
    { label: 'Racha actual', value: streak.count ? `${streak.count}` : '—', sub: streakText, iconName: 'chart', tone: 'tone-green' },
    { label: 'Recompensas', value: rewardText, sub: s.rewardGoldKnown || s.rewardXpKnown ? 'Solo torneos con recompensa verificada' : 'Sin recompensas verificadas', iconName: 'star', tone: 'tone-amber' },
    { label: 'Victorias diarias verificadas', value: s.dailyWon ?? 0, sub: 'Cuentan para subir de rango', iconName: 'medal', tone: 'tone-violet' },
  ];
  return `<div class="stats-grid tourney-summary-grid">${cards
    .map(
      (c) =>
        `<div class="stat"><div class="stat-top"><span class="stat-label">${esc(c.label)}</span><span class="stat-icon ${c.tone}">${icon(c.iconName, 16)}</span></div><div class="stat-value">${esc(c.value)}</div><div class="stat-sub">${esc(c.sub)}</div></div>`,
    )
    .join('')}</div>`;
}

function roundTable(rounds) {
  const list = Array.isArray(rounds) ? rounds : [];
  const hasData = list.some((r) => r.played > 0);
  if (!hasData) return '<p class="empty-inline">Sin torneos diarios con ronda verificada. El puesto global no permite deducir la ronda sin inventar.</p>';
  return `<div class="table-scroll"><table class="data-table round-table"><thead><tr><th scope="col">Ronda</th><th scope="col" class="align-right">Disputada</th><th scope="col" class="align-right">Ganada</th><th scope="col" class="align-right">Perdida</th></tr></thead><tbody>${list
    .map((r) => `<tr><th scope="row">Ronda ${esc(r.round)}</th><td class="mono align-right">${esc(r.played)}</td><td class="mono align-right">${esc(r.won)}</td><td class="mono align-right">${esc(r.lost)}</td></tr>`)
    .join('')}</tbody></table></div>`;
}

/** Barras por torneo (ronda alcanzada 0..6 en diario; global sin ronda se marca aparte). */
function tournamentPerformanceChart(rows) {
  const list = (Array.isArray(rows) ? rows : []).slice(0, 12).reverse().filter((r) => r.outcome === 'winner' || r.outcome === 'eliminated');
  if (!list.length) return '<p class="empty-inline">Sin torneos con resultado para dibujar.</p>';
  const width = 560;
  const height = 150;
  const pad = { l: 28, r: 12, t: 14, b: 30 };
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const slot = innerW / list.length;
  const barW = Math.max(8, Math.min(30, slot * 0.55));
  const bars = list
    .map((r, i) => {
      const x = pad.l + i * slot + (slot - barW) / 2;
      const value = typeof r.roundReached === 'number' ? Math.max(0, Math.min(6, r.roundReached)) : null;
      const h = value === null ? 4 : Math.max(3, (value / 6) * innerH);
      const y = pad.t + innerH - h;
      const tone = r.outcome === 'winner' ? 'chart-bar chart-bar-win' : value === null ? 'chart-bar chart-bar-unknown' : 'chart-bar chart-bar-loss';
      const tip = `${r.date} · ${tournamentTypeText(r.type)}: ${r.outcome === 'winner' ? 'campeón' : 'eliminado'}${value === null ? ' · ronda no disponible' : ` · ronda ${value}`}${r.place !== null ? ` · puesto #${r.place}` : ''}`;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" class="${tone}"><title>${esc(tip)}</title></rect>`;
    })
    .join('');
  const labels = list
    .map((r, i) => {
      if (list.length > 6 && i % 2 !== 0 && i !== list.length - 1) return '';
      const x = pad.l + i * slot + slot / 2;
      return `<text x="${x.toFixed(1)}" y="${height - 10}" text-anchor="middle" class="chart-label">${esc(String(r.date).slice(5))}</text>`;
    })
    .join('');
  return `<figure class="chart-figure">
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Rendimiento por torneo: altura según ronda alcanzada (0 a 6) en torneos diarios; los globales sin ronda se muestran como barra baja" class="chart-svg">
      <line x1="${pad.l}" y1="${pad.t + innerH}" x2="${width - pad.r}" y2="${pad.t + innerH}" class="chart-axis"></line>
      <text x="4" y="${pad.t + 6}" class="chart-label">6</text>
      <text x="4" y="${pad.t + innerH}" class="chart-label">0</text>
      ${bars}
      ${labels}
    </svg>
    <figcaption class="muted small">Altura: ronda alcanzada en torneos diarios (máximo 6). Verde: campeón. Rojo: eliminado. Gris: torneo global sin ronda verificable. Pasa el puntero para ver el detalle.</figcaption>
  </figure>`;
}

/** Línea de nivel por rango (posición 1..12): nivel máximo verificado en cada rango. */
function levelRankChart(points) {
  const list = Array.isArray(points) ? points : [];
  if (!list.length) return '<p class="empty-inline">Sin datos de nivel por rango todavía. Se rellenan con las subidas de nivel y los ascensos verificados.</p>';
  const width = 560;
  const height = 150;
  const pad = { l: 30, r: 14, t: 14, b: 28 };
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const max = Math.max(1, ...list.map((p) => p.level ?? 1));
  const stepX = list.length === 1 ? 0 : innerW / (list.length - 1);
  const coords = list.map((p, i) => ({
    ...p,
    x: pad.l + (list.length === 1 ? innerW / 2 : i * stepX),
    y: pad.t + innerH - ((Math.max(0, p.level ?? 0) - 1) / Math.max(1, max - 1 || 1)) * innerH,
  }));
  const line = coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const dots = coords
    .map(
      (p) =>
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.current ? 5 : 3.5}" class="chart-dot${p.current ? ' current' : ''}"><title>${esc(p.label)}: nivel máximo ${esc(p.level ?? '—')}</title></circle>`,
    )
    .join('');
  const labels = coords
    .map((p) => `<text x="${p.x.toFixed(1)}" y="${height - 9}" text-anchor="middle" class="chart-label">R${esc(p.position)}</text>`)
    .join('');
  return `<figure class="chart-figure">
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Nivel máximo alcanzado en cada rango (posición 1 a 12)" class="chart-svg">
      <line x1="${pad.l}" y1="${pad.t + innerH}" x2="${width - pad.r}" y2="${pad.t + innerH}" class="chart-axis"></line>
      <text x="4" y="${pad.t + 6}" class="chart-label">${esc(max)}</text>
      <text x="4" y="${pad.t + innerH}" class="chart-label">1</text>
      <path d="${line}" class="chart-line"></path>
      ${dots}
      ${labels}
    </svg>
    <figcaption class="muted small">Nivel máximo verificado en cada rango. El punto grande marca el rango actual. Un ascenso reinicia el nivel a 1; no es un error.</figcaption>
  </figure>`;
}

const JOURNEY_KIND_ICON = {
  rank_up: 'crown',
  ascend: 'star',
  level_reset: 'refresh',
  level_up: 'sparkles',
  tournament: 'trophy',
};

/** Línea de tiempo unificada: ascensos, reinicios de nivel, subidas y torneos. */
function journeyTimeline(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) {
    return '<p class="empty-inline">Sin eventos todavía. Aparecerán al sincronizar el bruto, leer torneos y registrar subidas de nivel.</p>';
  }
  return `<ol class="journey-timeline" aria-label="Línea de tiempo del bruto">${list
    .map(
      (e) =>
        `<li class="journey-item tone-${esc(e.tone || 'neutral')}">
          <span class="journey-icon" aria-hidden="true">${icon(JOURNEY_KIND_ICON[e.kind] || 'info', 15)}</span>
          <div class="journey-body"><span class="journey-date muted small">${esc(e.date || '')}</span><span class="journey-title">${esc(e.title)}</span><span class="journey-detail muted small">${esc(e.detail)}</span></div>
        </li>`,
    )
    .join('')}</ol>`;
}

export function createBrutesView(ctx) {
  const el = document.getElementById('tab-brutes');
  let initialized = false;
  let mode = ctx.getUiMode?.() || 'normal';
  let data = null;
  const pendingOptions = {};
  let detail = null;
  let detailName = null;
  let lastSig = '';
  let refreshTimer = null;
  let refreshing = false;
  let needsRefresh = false;
  let bruteTable = null;
  let historyTable = null;

  function init() {
    el.innerHTML = `
      <div id="brute-detail-root" hidden></div>
      <div id="brutes-normal" class="brutes-normal stack" hidden></div>
      <div id="brutes-main" class="stack">
        <div class="card">
          <div class="card-head">
            <div><h2>Subidas de nivel pendientes</h2><p class="muted small">Carga las opciones reales del sitio y elige la mejora. Nada se envía hasta que confirmes.</p></div>
          </div>
          <div id="pending-panel" class="pending-panel"></div>
        </div>
        <div class="card">
          <div class="card-head">
            <div><h2>Brutos</h2><p class="muted small">Pulsa un nombre para ver su detalle, combates y evolución.</p></div>
            <span class="muted small" id="brutes-count"></span>
          </div>
          <div id="brutes-table">${skeletonTable(5)}</div>
        </div>
        <div class="card">
          <div class="card-head">
            <div><h2>Historial de subidas de nivel</h2><p class="muted small">Mejoras elegidas, estrategia y origen.</p></div>
          </div>
          <div id="history-table">${skeletonTable(4)}</div>
        </div>
      </div>`;

    bruteTable = createTable(el.querySelector('#brutes-table'), {
      rows: [],
      pageSize: 8,
      searchPlaceholder: 'Filtrar por nombre, cuenta, estrategia…',
      emptyText: 'Sin brutos registrados todavía.',
      emptyHint: 'Sincroniza una cuenta desde «Cuentas» para descubrirlos.',
      searchValue: (b) =>
        `${b.name} ${b.settings?.accountId || ''} ${b.settings?.effectiveStrategy || ''} ${b.settings?.excluded ? 'excluido' : ''}`,
      initialSort: { key: 'bruto', dir: 'asc' },
      columns: [
        {
          key: 'bruto',
          label: 'Bruto',
          sortValue: (b) => b.name,
          render: (b) =>
            `<button type="button" class="link-btn td-strong" data-open-brute="${esc(b.name)}">${esc(b.name)}</button>${b.settings?.primary ? ` ${badge('Principal', 'accent', 'star')}` : ''}${b.settings?.excluded ? ` ${badge('Excluido', 'neutral', 'ban')}` : ''}`,
        },
        {
          key: 'cuenta',
          label: 'Cuenta',
          sortValue: (b) => b.settings?.accountId || '',
          render: (b) => `<span class="mono small">${esc(b.settings?.accountId || '—')}</span>`,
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
          key: 'vd',
          label: 'V / D',
          align: 'right',
          sortValue: (b) => (b.wins || 0) - (b.losses || 0),
          render: (b) => `<span class="mono">${esc(b.wins)} / ${esc(b.losses)}</span>`,
        },
        {
          key: 'xp',
          label: 'XP',
          align: 'right',
          sortValue: (b) => b.xpGained || 0,
          render: (b) => `<span class="mono">${esc(b.xpGained)}</span>`,
        },
        {
          key: 'pendiente',
          label: 'LEVEL UP',
          sortValue: (b) => (b.levelUpPending ? 1 : 0),
          render: (b) => (b.levelUpPending ? badge('Pendiente', 'warning', 'sparkles') : badge('No', 'neutral')),
        },
        {
          key: 'estrategia',
          label: 'Estrategia efectiva',
          sortValue: (b) => b.settings?.effectiveStrategy || '',
          render: (b) => badge(STRATEGY_LABELS[b.settings?.effectiveStrategy] || b.settings?.effectiveStrategy || '—', 'neutral'),
        },
      ],
    });

    historyTable = createTable(el.querySelector('#history-table'), {
      rows: [],
      pageSize: 6,
      searchPlaceholder: 'Filtrar por bruto, mejora, estrategia…',
      emptyText: 'Sin subidas de nivel registradas.',
      emptyHint: 'Cuando el bot elija o tú confirmes una mejora, aparecerá aquí.',
      searchValue: (h) => `${h.brute} ${h.choiceLabel || ''} ${h.strategy || ''} ${h.source || ''} ${h.confirmedBy || ''}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        {
          key: 'fecha',
          label: 'Cuándo',
          sortValue: (h) => h.at || '',
          render: (h) => `<span class="nowrap">${esc(fmtDate(h.at))}</span><div class="muted small">${esc(fmtRelative(h.at))}</div>`,
        },
        {
          key: 'brute',
          label: 'Bruto',
          sortValue: (h) => h.brute || '',
          render: (h) =>
            `<button type="button" class="link-btn td-strong" data-open-brute="${esc(h.brute || '')}">${esc(h.brute || '—')}</button>`,
        },
        {
          key: 'mejora',
          label: 'Mejora',
          sortValue: (h) => h.choiceLabel || '',
          render: (h) => `${esc(h.choiceLabel || '—')}${h.choiceType ? ` ${badge(levelUpTypeLabel(h.choiceType), 'neutral')}` : ''}`,
        },
        {
          key: 'nivel',
          label: 'Nivel',
          align: 'right',
          sortable: true,
          sortValue: (h) => h.newLevel ?? -1,
          render: (h) => `<span class="mono nowrap">${h.previousLevel ?? '?'} → ${h.newLevel ?? '?'}</span>`,
        },
        {
          key: 'estrategia',
          label: 'Estrategia',
          sortValue: (h) => h.strategy || '',
          render: (h) =>
            `${badge(STRATEGY_LABELS[h.strategy] || h.strategy || '—', 'neutral')}<div class="muted small">${esc(h.source || '')}${h.confirmedBy ? ` · ${esc(h.confirmedBy)}` : ''}</div>`,
        },
        {
          key: 'razonamiento',
          label: 'Razonamiento',
          sortable: false,
          render: (h) => reasoningCell(h),
        },
        {
          key: 'desbloquea',
          label: 'Desbloquea',
          align: 'right',
          sortValue: (h) => h.unlockedFights ?? -1,
          render: (h) => `<span class="mono">${h.unlockedFights ?? '—'}</span>`,
        },
      ],
    });

    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    initialized = true;
  }

  // -------------------------------------------------------------------------
  // Subidas de nivel pendientes
  // -------------------------------------------------------------------------

  function smartTableHtml(name, dataRes) {
    const rec = dataRes.recommendation;
    if (!rec || !Array.isArray(rec.scores) || rec.scores.length === 0) return '';
    const fmt = (v) => (typeof v === 'number' ? v.toFixed(1) : '—');
    const recIndex = rec.recommended?.index;
    const rows = rec.scores
      .map((score) => {
        const option = (dataRes.options || []).find((item) => item.index === score.index);
        const b = score.breakdown || {};
        const isRec = score.index === recIndex;
        return `<tr${isRec ? ' class="row-recommended"' : ''}>
          <td><span class="td-strong">${esc(option?.label || score.label || `Opción ${score.index + 1}`)}</span>${isRec ? ` ${badge('Recomendada', 'accent', 'sparkles')}` : ''}${score.known ? '' : ` ${badge('Datos desconocidos', 'warning', 'alert')}`}${Array.isArray(score.notes) && score.notes.length ? `<div class="muted small">${esc(score.notes.join(' · '))}</div>` : ''}</td>
          <td>${esc(levelUpTypeLabel(score.type))}</td>
          <td class="mono u-right">${fmt(b.effect)}</td>
          <td class="mono u-right">${fmt(b.synergy)}</td>
          <td class="mono u-right">${fmt(b.diminishing)}</td>
          <td class="mono u-right">${fmt(b.phase)}</td>
          <td class="mono u-right">${fmt(b.risk)}</td>
          <td class="mono td-strong u-right">${fmt(score.total)}</td>
          <td><button type="button" class="btn btn-ghost btn-sm" data-pending-pick="${esc(name)}" data-index="${score.index}">Elegir</button></td>
        </tr>`;
      })
      .join('');
    const warn = rec.lowConfidence
      ? `<div class="alert alert-warning u-mt-10">${icon('alert', 18)}<div class="alert-body"><span class="alert-title">Confianza insuficiente para elegir automáticamente</span><span class="alert-message">${esc(SMART_REASON_LABEL[rec.reason] || rec.reason || 'Revisa la recomendación antes de aceptar.')} El bot pausará este bruto y avisará por webhook.</span></div></div>`
      : '';
    return `<div class="smart-recommendation u-mt-12">
      <div class="row u-row-between-wrap">
        <div><strong>Motor smart</strong> ${badge(rec.profile || 'balanced', 'info')} <span class="muted small">${esc(rec.engineVersion || '')} · confianza ${esc(rec.confidence ?? '—')} / mínimo ${esc(rec.minConfidence ?? '—')}</span></div>
        ${rec.recommended ? `<button type="button" class="btn btn-primary btn-sm" data-pending-accept="${esc(name)}">${icon('sparkles', 15)}<span>Aceptar recomendación</span></button>` : ''}
      </div>
      <p class="muted small u-my-6">${esc(rec.explanation || '')}</p>
      <div class="table-wrap">
        <table class="table smart-table">
          <thead><tr><th>Opción</th><th>Tipo</th><th class="u-right">Efecto</th><th class="u-right">Sinergia</th><th class="u-right">Decrecientes</th><th class="u-right">Fase</th><th class="u-right">Riesgo</th><th class="u-right">Total</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${warn}
      <p class="muted small u-mt-6">Puntuación = efecto + sinergia + rendimientos decrecientes + fase + riesgo, con los pesos del perfil. «Elegir» o «Aceptar recomendación» envían la mejora al sitio real (irreversible).</p>
    </div>`;
  }

  function pendingCardHtml(name) {
    const st = pendingOptions[name] || {};
    const dataRes = st.data;
    const rec = dataRes?.recommendation;
    const scoreByIndex = new Map((Array.isArray(rec?.scores) ? rec.scores : []).map((score) => [score.index, score]));
    let body;
    if (st.loading) {
      body = `<div class="row muted small"><span class="spinner spinner-accent"></span><span>Abriendo la pantalla LEVEL UP! en el navegador… puede tardar unos segundos.</span></div>`;
    } else if (st.error) {
      body = `<div class="alert alert-danger">${icon('alert', 18)}<div class="alert-body"><span class="alert-message">${esc(st.error)}</span></div></div>`;
    } else if (dataRes && Array.isArray(dataRes.options)) {
      const selected = st.selected;
      body = `<div class="option-list" role="radiogroup" aria-label="Opciones de mejora para ${esc(name)}">
          ${dataRes.options
            .map((option) => {
              const score = scoreByIndex.get(option.index);
              const info = option.info || null;
              return `<label class="option ${selected === option.index ? 'selected' : ''}">
                <input type="radio" name="lu-${esc(name)}" value="${option.index}" data-pending-option="${esc(name)}" ${selected === option.index ? 'checked' : ''}>
                <span class="option-index" aria-hidden="true">${option.index + 1}</span>
                <span class="option-label">${esc(option.label)}${option.upgrade ? ` <span class="muted small">(${esc(option.upgrade)})</span>` : ''}${typeof option.hpMalusPct === 'number' && option.hpMalusPct !== 0 ? ` <span class="muted small">· ${esc(option.hpMalusPct)} % de vida</span>` : ''}
                  ${info ? `<span class="option-desc muted small">${esc(info.descriptionEs || `Descripción no disponible: ${info.unavailableReason || 'sin texto verificado'}`)}</span>${info.effectEs ? `<span class="option-effect muted small"><strong>Efecto:</strong> ${esc(info.effectEs)}</span>` : ''}` : ''}
                </span>
                ${rec?.recommended?.index === option.index ? badge('Recomendada', 'accent', 'sparkles') : ''}
                ${badge(levelUpTypeLabel(option.type), 'neutral')}
                ${score ? `<span class="mono muted small">${Number(score.total).toFixed(1)} pts</span>` : ''}
              </label>`;
            })
            .join('')}
        </div>
        ${smartTableHtml(name, dataRes)}
        <div class="pending-actions">
          <button type="button" class="btn btn-primary btn-sm" data-pending-confirm="${esc(name)}" ${selected === null || selected === undefined ? 'disabled' : ''}>${icon('check', 15)}<span>Confirmar mejora seleccionada</span></button>
          <span class="muted small">Nivel ${esc(dataRes.previousLevel ?? '?')} → ${esc(dataRes.nextLevel ?? '?')}. La elección se envía al sitio real y es irreversible.</span>
        </div>`;
    } else {
      body = `<div class="pending-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-pending-load="${esc(name)}">${icon('sparkles', 15)}<span>Cargar opciones LEVEL UP</span></button>
          <span class="muted small">Se abre la pantalla de mejora del sitio sin elegir nada y se calcula la recomendación.</span>
        </div>`;
    }
    return `<div class="pending-card">
        <div class="pending-head">
          <div class="row"><strong>${esc(name)}</strong>${badge('LEVEL UP pendiente', 'warning', 'sparkles')}</div>
          ${dataRes ? `<button type="button" class="btn btn-ghost btn-sm" data-pending-load="${esc(name)}" ${st.loading ? 'disabled' : ''}>${icon('refresh', 14)}<span>Recargar opciones</span></button>` : ''}
        </div>
        ${body}
      </div>`;
  }

  function renderPendingInto(container, names) {
    if (!container) return;
    if (!names || names.length === 0) {
      container.innerHTML = `<div class="empty">${icon('check', 26)}<p>No hay subidas de nivel pendientes.</p><p class="muted small">Cuando un bruto suba de nivel, aparecerá aquí para elegir la mejora (si la estrategia es manual).</p></div>`;
      return;
    }
    container.innerHTML = names.map((name) => pendingCardHtml(name)).join('');
  }

  async function loadOptions(name, { silent = false } = {}) {
    const current = pendingOptions[name] || {};
    if (current.loading) return;
    pendingOptions[name] = { ...current, loading: true, error: null };
    renderPendingAreas();
    try {
      const res = await api(`/api/brutes/${encodeURIComponent(name)}/levelup-options`);
      if (!res.ok) {
        const message = levelUpError(res.error, res.message);
        pendingOptions[name] = { loading: false, data: null, error: message };
        if (!silent) toast(message, 'error');
      } else {
        const keep = pendingOptions[name]?.selected;
        const validKeep = res.options?.some((option) => option.index === keep) ? keep : null;
        pendingOptions[name] = { loading: false, data: res, error: null, selected: validKeep };
      }
    } catch (err) {
      const message = err.message || 'No se pudieron cargar las opciones LEVEL UP.';
      pendingOptions[name] = { loading: false, data: null, error: message };
      if (!silent) toast(message, 'error');
    }
    renderPendingAreas();
  }

  async function confirmChoice(name, explicitIndex = null) {
    const st = pendingOptions[name];
    const index = explicitIndex !== null && explicitIndex !== undefined ? explicitIndex : st?.selected;
    if (index === null || index === undefined) {
      toast('Selecciona una opción primero.', 'warning');
      return;
    }
    const option = st?.data?.options?.find((item) => item.index === index);
    const ok = await confirmDialog({
      title: `Confirmar mejora para ${name}`,
      message: `¿Elegir «${option?.label || `opción ${index + 1}`}»? Se enviará al sitio real y no se puede deshacer.`,
      confirmLabel: 'Elegir esta mejora',
      danger: true,
      iconName: 'sparkles',
    });
    if (!ok) return;
    try {
      const res = await api(`/api/brutes/${encodeURIComponent(name)}/levelup-choose`, { method: 'POST', body: { index } });
      if (!res.ok) {
        toast(levelUpError(res.error, res.message), 'error');
        if (res.error === 'invalid_choice') await loadOptions(name, { silent: true });
        return;
      }
      toast(
        `Mejora aplicada a ${name}: ${res.choiceLabel || `opción ${index + 1}`}. Nivel ${res.previousLevel ?? '?'} → ${res.newLevel ?? '?'}.`,
        'success',
      );
      delete pendingOptions[name];
      await refresh(true);
      if (detailName === name) await loadDetail(name, { silent: true });
      ctx.refreshOverview();
    } catch (err) {
      toast(err.message || 'No se pudo confirmar la mejora.', 'error');
    }
  }

  function renderPendingAreas() {
    const names = data?.pendingBrutes || [];
    renderPendingInto(el.querySelector('#pending-panel'), names);
    const detailContainer = el.querySelector('#detail-pending');
    if (detailContainer && detail?.brute) {
      renderPendingInto(detailContainer, detail.brute.levelUpPending ? [detail.brute.name] : []);
    }
  }

  // -------------------------------------------------------------------------
  // Lista principal
  // -------------------------------------------------------------------------

  function renderMain() {
    if (!data) return;
    const accountFilter = ctx.getAccountFilter ? ctx.getAccountFilter() : '';
    const brutes = (data.brutes || []).filter((b) => !accountFilter || (b.settings && b.settings.accountId === accountFilter));
    const count = el.querySelector('#brutes-count');
    if (count) count.textContent = `${brutes.length} bruto(s)${accountFilter ? ' en la cuenta seleccionada' : ''}`;
    renderPendingAreas();
    if (bruteTable) bruteTable.update(brutes);
    if (historyTable) historyTable.update(data.history || []);
    renderNormalCards(brutes);
  }

  function renderNormalCards(brutes) {
    const normal = el.querySelector('#brutes-normal');
    const main = el.querySelector('#brutes-main');
    if (!normal || !main) return;
    const normalMode = mode === 'normal';
    normal.hidden = !normalMode || Boolean(detailName);
    main.hidden = normalMode || Boolean(detailName);
    if (!normalMode) return;
    if (!brutes || brutes.length === 0) {
      normal.innerHTML = `<div class="card"><div class="empty">${icon('brute', 26)}<p>Todavía no tienes brutos.</p><p class="muted small">Añade tu cuenta en «Cuentas» y pulsa «Renovar sesión» para descubrirlos.</p><button type="button" class="btn btn-primary btn-sm" data-goto="accounts">${icon('accounts', 15)}<span>Ir a Cuentas</span></button></div></div>`;
      return;
    }
    normal.innerHTML = `<div class="card"><div class="card-head normal-list-head"><div><h2 class="sr-only">Lista de brutos</h2><p class="muted small">Toca un bruto para ver su detalle o elegir una mejora.</p></div><span class="muted small">${brutes.length} bruto(s)</span></div>
      <div class="brute-cards">${brutes
        .map(
          (b) => `<article class="brute-card">
            <div class="brute-card-head">
              <h3>${esc(b.name)}</h3>
              ${b.rank !== null && b.rank !== undefined ? bruteRankBadge(b.rank, b.ascensions) : badge(`Nivel ${b.level ?? '—'}`, 'neutral')}
              ${b.levelUpPending ? badge('Subida pendiente', 'warning', 'sparkles') : ''}
            </div>
            <dl class="brute-card-stats">
              <div><dt>Nivel</dt><dd>${esc(b.level ?? '—')}</dd></div>
              <div><dt>Combates restantes</dt><dd>${b.fightsLeft === null || b.fightsLeft === undefined ? '—' : esc(b.fightsLeft)}</dd></div>
            </dl>
            ${b.levelUpPending ? `<p class="form-warning">¡Ha subido de nivel! Elige la mejora para que pueda seguir.</p>` : ''}
            <div class="action-row">
              ${b.levelUpPending ? `<button type="button" class="btn btn-primary btn-sm" data-open-brute="${esc(b.name)}">${icon('sparkles', 14)}<span>Elegir mejora</span></button>` : `<button type="button" class="btn btn-secondary btn-sm" data-open-brute="${esc(b.name)}">${icon('eye', 14)}<span>Ver</span></button>`}
            </div>
          </article>`,
        )
        .join('')}</div>
    </div>`;
  }

  async function refresh(showToastOnError = false) {
    if (refreshing) {
      needsRefresh = true;
      return;
    }
    refreshing = true;
    try {
      data = await api('/api/brutes');
      lastSig = listSignature(ctx.getOverview());
      renderMain();
    } catch (err) {
      if (showToastOnError && err.status !== 401) toast(err.message || 'No se pudieron cargar los brutos.', 'error');
      if (!data && err.status !== 401) {
        el.querySelector('#brutes-table').innerHTML =
          `<div class="empty">${icon('alert', 26)}<p>${esc(err.message || 'No se pudieron cargar los brutos.')}</p></div>`;
      }
    } finally {
      refreshing = false;
      if (needsRefresh) {
        needsRefresh = false;
        setTimeout(() => {
          void refresh(false);
        }, 60);
      }
    }
  }

  function listSignature(o) {
    if (!o) return '';
    return JSON.stringify([
      (o.pendingBrutes || []).join(','),
      (o.brutes || []).map((b) => [b.name, b.level, b.fightsLeft, b.levelUpPending, b.tournamentRegisteredToday, b.lastKnownUpdatedAt || null, (o.freshness?.syncing || []).includes(b.name)]),
      (o.freshness?.syncing || []).join(','),
      ctx.getAccountFilter ? ctx.getAccountFilter() : '',
    ]);
  }

  // -------------------------------------------------------------------------
  // Detalle por bruto
  // -------------------------------------------------------------------------

  async function openDetail(name) {
    if (!initialized) init();
    const main = el.querySelector('#brutes-main');
    const normal = el.querySelector('#brutes-normal');
    const root = el.querySelector('#brute-detail-root');
    detailName = name;
    detail = null;
    main.hidden = true;
    if (normal) normal.hidden = true;
    root.hidden = false;
    root.innerHTML = `<div class="card">${skeleton(6)}</div><div class="card">${skeletonTable(5)}</div>`;
    el.querySelectorAll('.nav-item').forEach((item) => item.classList.remove('active'));
    window.scrollTo({ top: 0, behavior: 'auto' });
    await loadDetail(name, {});
  }

  async function loadDetail(name, { silent = false } = {}) {
    try {
      const res = await api(`/api/brutes/${encodeURIComponent(name)}`);
      if (detailName !== name) return;
      detail = res;
      renderDetail(res);
    } catch (err) {
      if (!silent) {
        el.querySelector('#brute-detail-root').innerHTML =
          `<div class="card"><div class="empty">${icon('alert', 26)}<p>${esc(err.message || 'No se pudo cargar el bruto.')}</p><button type="button" class="btn btn-secondary btn-sm" data-detail-back>${icon('chevron-left', 15)}<span>Volver</span></button></div></div>`;
      }
    }
  }

  function closeDetail() {
    detail = null;
    detailName = null;
    el.querySelector('#brute-detail-root').hidden = true;
    el.querySelector('#brute-detail-root').innerHTML = '';
    const normal = el.querySelector('#brutes-normal');
    const main = el.querySelector('#brutes-main');
    if (normal) normal.hidden = mode !== 'normal';
    if (main) main.hidden = mode === 'normal';
    renderMain();
    void refresh(false);
  }

  function renderDetail(res) {
    const root = el.querySelector('#brute-detail-root');
    const b = res.brute;
    const settings = res.settings || {};
    const account = res.account;
    const levelUps = b.levelUps || [];
    const siteFights = Array.isArray(b.siteFights) ? b.siteFights : [];
    const buildRead = Boolean(b.build);
    const tomorrowTournament = b.todayTournament || { state: 'unread', label: 'Sin leer todavía', detail: 'Sincroniza el bruto para leer el estado del torneo.', tone: 'neutral', canRegister: false };
    const tournamentInsights = b.tournamentInsights || { played: 0, verified: 0, dailyPlayed: 0, dailyWon: 0, titles: 0, losses: 0, successRate: null, bestPlace: null, bestRound: null, rewardGold: 0, rewardXp: 0, rewardGoldKnown: false, rewardXpKnown: false, streak: { outcome: null, count: 0 }, rounds: [], lastReadAt: null, historyRead: false };
    const historyRows = (Array.isArray(b.tournamentResults) ? b.tournamentResults : []).filter(
      (row) => row.status === 'completed' || row.outcome === 'winner' || row.outcome === 'eliminated',
    );
    const allItems = mergeItems(b.build);
    const items = {
      weapon: allItems.filter((item) => item.kind === 'weapon'),
      skill: allItems.filter((item) => item.kind === 'skill'),
      pet: allItems.filter((item) => item.kind === 'pet'),
      stat: allItems.filter((item) => item.kind === 'stat'),
    };
    const xp =
      b.build && Number.isFinite(b.build.xpCurrent) && Number.isFinite(b.build.xpNeeded) && b.build.xpNeeded > 0
        ? { current: b.build.xpCurrent, needed: b.build.xpNeeded }
        : null;
    const smartInfo = res.smart || {};
    const profiles = Array.isArray(smartInfo.profiles) ? smartInfo.profiles : [];
    const profileName = settings.buildProfile || 'balanced';
    const profileDef = profiles.find((p) => p.name === profileName);
    const effectiveWeights = settings.buildWeights ||
      profileDef?.weights || {
        effect: 1,
        synergy: 1,
        diminishing: 1,
        phase: 1,
        risk: 1,
        statWeights: { strength: 1, agility: 1, speed: 1, hp: 1 },
        targetLevel: null,
      };
    const sw = effectiveWeights.statWeights || {};
    const weightInput = (key, label) =>
      `<label class="field"><span>${esc(label)}</span><input type="number" min="0" max="5" step="0.05" data-smart-weight="${key}" value="${esc(effectiveWeights[key] ?? 1)}"></label>`;
    const statInput = (key, label) =>
      `<label class="field"><span>${esc(label)}</span><input type="number" min="0" max="5" step="0.05" data-smart-stat="${key}" value="${esc(sw[key] ?? 1)}"></label>`;
    const profileOptions = profiles
      .map((p) => `<option value="${esc(p.name)}" ${p.name === profileName ? 'selected' : ''}>${esc(p.label)}</option>`)
      .join('');
    const freshMeta = res.freshness || {};
    const freshTtl = Number(freshMeta.ttlSeconds || 600);
    const freshAt = b.build?.updatedAt || b.lastKnownUpdatedAt || '';
    const freshSyncing = Array.isArray(freshMeta.syncing) && freshMeta.syncing.includes(b.name);
    root.innerHTML = `
      <div class="stack">
        <div class="card">
          <div class="detail-top">
            <div class="detail-title">
              <button type="button" class="btn btn-ghost btn-sm" data-detail-back>${icon('chevron-left', 16)}<span>Volver</span></button>
              <h2>${esc(b.name)}</h2>
              ${b.levelUpPending ? badge('LEVEL UP pendiente', 'warning', 'sparkles') : ''}
              ${settings.primary ? badge('Principal', 'accent', 'star') : ''}
              ${settings.excluded ? badge('Excluido', 'neutral', 'ban') : ''}
              ${account ? badge(`Cuenta: ${account.label}`, 'neutral', 'accounts') : ''}
            </div>
            <div class="row detail-actions">
              ${b.tournamentRegisteredToday ? badge('Torneo de hoy inscrito', 'success', 'calendar') : badge('Torneo de hoy no inscrito', 'neutral', 'calendar')}
              <button type="button" class="btn btn-primary btn-sm advanced-only" data-brute-sync="${esc(b.name)}">${icon('refresh', 15)}<span>Sincronizar bruto</span></button>
            </div>
          </div>
          <div id="detail-pending" class="pending-panel"></div>
          <p class="fresh-row" id="brute-fresh">
            ${freshSyncing
              ? `<span class="fresh-badge" data-fresh-state="syncing" data-fresh-syncing="1">${icon('refresh', 14)}<span>Sincronizando…</span></span>`
              : `<span class="fresh-badge" data-fresh-ts="${esc(freshAt)}" data-fresh-ttl="${freshTtl}" data-fresh-prefix="Leído" data-fresh-state="unknown">${freshAt ? 'Leído hace un momento' : 'Sin leer todavía'}</span>`}
            <span class="muted small">La ficha se actualiza sola cuando el dato envejece; «Sincronizar bruto» solo aparece en modo Avanzado como emergencia.</span>
          </p>
          <p class="muted small detail-meta-line">Última vez visto: ${b.lastSeenAt ? `${esc(fmtDate(b.lastSeenAt))} (${esc(fmtRelative(b.lastSeenAt))})` : 'Sin sincronizar todavía'} · Estrategia efectiva: ${esc(STRATEGY_LABELS[settings.effectiveStrategy] || settings.effectiveStrategy || '—')} · Última lectura de la celda: ${b.build?.updatedAt ? esc(fmtDate(b.build.updatedAt)) : 'pendiente'}</p>
        </div>

        <div class="card brute-profile-card">
          <div class="brute-hero">
            <div class="brute-portrait" data-portrait>
              ${
                b.portraitUrl
                  ? `<img class="brute-portrait-img" src="${esc(b.portraitUrl)}" alt="Personaje oficial de ${esc(b.name)} capturado del juego" width="168" height="196" loading="lazy" />
                     <p class="muted small portrait-note">Captura oficial del juego${b.portrait?.capturedAt ? ` · ${esc(fmtDate(b.portrait.capturedAt))}` : ''}${b.portrait?.width ? ` · ${esc(b.portrait.width)}×${esc(b.portrait.height)} px` : ''}</p>`
                  : portraitFallback(b.name, b.portrait?.reason || '')
              }
            </div>
            <div class="brute-hero-main">
              <div class="brute-hero-head">
                <div class="brute-hero-id">
                  <p class="eyebrow">Ficha del bruto</p>
                  <h2 class="brute-profile-name">${esc(b.name)}</h2>
                  <div class="chip-row">
                    ${bruteRankBadge(b.rank, b.ascensions, buildRead)}
                    ${badge(b.level != null ? `Nivel ${b.level}` : buildRead ? 'Nivel no disponible' : 'Nivel sin leer', 'accent', 'brute')}
                    ${b.build?.destiny ? badge(`Clase: ${b.build.destiny}`, 'info', 'medal') : ''}
                    ${b.levelUpPending ? badge('LEVEL UP pendiente', 'warning', 'sparkles') : ''}
                  </div>
                </div>
                <div class="brute-hero-actions">
                  <button type="button" class="btn btn-primary btn-sm advanced-only" data-brute-sync="${esc(b.name)}">${icon('refresh', 15)}<span>Sincronizar bruto</span></button>
                  <button type="button" class="btn btn-secondary btn-sm" data-portrait-capture="${esc(b.name)}">${icon('image', 15)}<span>${b.portraitUrl ? 'Recapturar personaje' : 'Capturar personaje'}</span></button>
                </div>
              </div>
              <div class="xp-block" aria-label="Experiencia de nivel">
                <div class="xp-head">
                  <span class="xp-title">Experiencia de nivel</span>
                  ${
                    xp
                      ? `<span class="xp-value mono">${esc(xp.current)} / ${esc(xp.needed)} XP</span>`
                      : buildRead
                        ? '<span class="state-chip state-na">No disponible en el sitio</span>'
                        : '<span class="state-chip state-unread">Sin leer todavía</span>'
                  }
                </div>
                <span class="xp-bar" role="meter" aria-label="Experiencia de nivel" aria-valuemin="0" aria-valuemax="${xp ? esc(xp.needed) : 0}" aria-valuenow="${xp ? esc(xp.current) : 0}"><svg class="stat-bar-svg" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="xp-bar-fill" x="0" y="0" width="${xp ? Math.max(3, Math.min(100, Math.round((xp.current / xp.needed) * 100))) : 0}" height="10" rx="5"></rect></svg></span>
                <p class="muted small xp-note">${
                  xp
                    ? `Progreso al siguiente nivel leído de la celda. XP ganada por el bot en combates registrados: ${esc(b.xpGained ?? 0)}.`
                    : buildRead
                      ? `La celda no mostró la barra de experiencia. XP ganada por el bot en combates registrados: ${esc(b.xpGained ?? 0)}.`
                      : 'Sincroniza el bruto para leer nivel, experiencia y estadísticas de la celda.'
                }</p>
              </div>
              ${rankHero(b.rankInfo, b.rank, buildRead)}
              ${todayTournamentBlock(tomorrowTournament, b.name)}
            </div>
          </div>

          <div class="brute-profile-body">
            <section class="stat-panel" aria-label="Estadísticas del bruto">
              <div class="section-head"><h3>Estadísticas</h3><span class="muted small">${buildRead ? 'Leídas de la celda' : 'Sin leer todavía'}</span></div>
              <div class="stat-bars">${statBars(b.build, buildRead)}</div>
            </section>
            <div class="item-groups">
              ${itemGrid('Armas', 'sword', items.weapon, 'Sin armas en la celda.', { buildRead })}
              ${itemGrid('Habilidades', 'sparkles', items.skill, 'Sin habilidades en la celda.', { buildRead })}
              ${itemGrid('Mascotas', 'paw', items.pet, 'Sin mascotas en la celda.', { buildRead })}
              ${items.stat.length ? itemGrid('Subidas de estadística', 'chart', items.stat, '', { buildRead }) : ''}
            </div>
          </div>
          <p class="muted small brute-profile-source">Origen: ${b.build ? (b.build.source === 'cell_dom' ? 'DOM de la celda y /destiny (lectura real)' : b.build.source === 'cell_data' ? 'datos pasivos de la celda' : 'desconocido') : 'sin lectura todavía'}${b.build?.updatedAt ? ` · última lectura ${esc(fmtDate(b.build.updatedAt))}` : ''}.</p>
        </div>

        <div class="card tourney-card" id="detail-tournaments-range">
          <div class="card-head">
            <div>
              <h2>Torneos y rango</h2>
              <p class="muted small">Torneo de hoy, escalera de rangos, resumen, historial y evolución del bruto</p>
            </div>
            <div class="action-row">
              ${tomorrowTournament.canRegister ? `<button type="button" class="btn btn-primary btn-sm" data-tournament-register="${esc(b.name)}">${icon('trophy', 15)}<span>Inscribir</span></button>` : ''}
              <button type="button" class="btn btn-secondary btn-sm advanced-only" data-tournament-sync="${esc(b.name)}">${icon('refresh', 15)}<span>Sincronizar torneos</span></button>
            </div>
          </div>
          ${b.build?.rankingPosition ? `<p class="muted small tourney-ranking-pos">Puesto global en el ranking del sitio: #${esc(b.build.rankingPosition)}</p>` : ''}
          <p class="notice-inline" role="note">${icon('info', 16)}<span><strong>Al ascender de rango</strong> el bruto vuelve al nivel 1 y conserva el primer bonus y las recompensas de ascensión. Es el comportamiento oficial del juego, no un error.</span></p>
          <div class="advanced-only tourney-block">
            <div class="section-head"><h3>Escalera de rangos</h3><span class="muted small">Rango actual resaltado · superados marcados · futuros atenuados</span></div>
            ${rankLadderList(b.rankSteps, b.rank)}
            <p class="muted small">Al ascender se reinicia el nivel, la XP y las victorias de torneo acumuladas; se conservan el primer bonus y las recompensas de ascensión. En el rango máximo se gana una ascensión cada 12 victorias más las ya obtenidas.</p>
          </div>
          <div class="tourney-block">
            <div class="section-head"><h3>Resumen</h3><span class="muted small">${tournamentInsights.historyRead ? (tournamentInsights.lastReadAt ? `Historial leído el ${esc(fmtDate(tournamentInsights.lastReadAt))}` : 'Historial leído') : 'Historial sin leer todavía'}</span></div>
            ${tournamentSummaryCards(tournamentInsights)}
          </div>
          <div class="advanced-only tourney-block tourney-charts">
            <div><h3>Rendimiento por torneo</h3>${tournamentPerformanceChart(historyRows)}</div>
            <div><h3>Nivel a lo largo de los rangos</h3>${levelRankChart(b.levelByRank || [])}</div>
          </div>
          <div class="advanced-only tourney-block">
            <h3>Victorias y derrotas por ronda (diario)</h3>
            ${roundTable(tournamentInsights.rounds)}
          </div>
          <div class="tourney-block">
            <div class="section-head"><h3>Historial de torneos</h3><span class="muted small">Resultados leídos por DOM en /:bruto/tournaments; lo no verificado queda como unknown</span></div>
            ${
              historyRows.length
                ? `<div class="tourney-filters" role="group" aria-label="Filtros del historial de torneos">
                    <label class="field"><span>Resultado</span><select id="tourney-filter-outcome"><option value="">Todos</option><option value="winner">Campeón</option><option value="eliminated">Eliminado</option></select></label>
                    <label class="field"><span>Desde</span><input type="date" id="tourney-filter-from"></label>
                    <label class="field"><span>Hasta</span><input type="date" id="tourney-filter-to"></label>
                  </div>
                  <div id="detail-tournament-history"></div>`
                : `<div class="empty-inline tourney-empty">
                    <p>${tournamentInsights.historyRead ? 'El sitio no mostró torneos jugados para este bruto.' : 'Sin leer todavía: el historial se sincronizará automáticamente en la próxima ejecución o al superar su antigüedad máxima.'}</p>
                    <button type="button" class="btn btn-secondary btn-sm advanced-only" data-tournament-sync="${esc(b.name)}">${icon('refresh', 15)}<span>Sincronizar torneos</span></button>
                  </div>`
            }
          </div>
          <div class="advanced-only tourney-block">
            <div class="section-head"><h3>Línea de tiempo del bruto</h3><span class="muted small">Ascensos de rango, reinicios de nivel, subidas de nivel y torneos en orden</span></div>
            ${journeyTimeline(b.journey || [])}
          </div>
        </div>

        <div class="detail-meta">
          <div class="stat"><span class="stat-label">Nivel</span><span class="stat-value">${b.level ?? '—'}</span><span class="stat-sub">Combates restantes hoy: ${b.fightsLeft ?? '—'}</span></div>
          <div class="stat"><span class="stat-label">Combates</span><span class="stat-value">${esc(b.totalFights)}</span><span class="stat-sub">${esc(b.wins)} V · ${esc(b.losses)} D</span></div>
          <div class="stat"><span class="stat-label">XP ganada</span><span class="stat-value">${esc(b.xpGained)}</span><span class="stat-sub">Suma de días registrados</span></div>
          <div class="stat"><span class="stat-label">Subidas de nivel</span><span class="stat-value">${esc(b.levelUpsCompleted)}</span><span class="stat-sub">${levelUps.length} registro(s) con detalle</span></div>
          <div class="stat"><span class="stat-label">Torneos</span><span class="stat-value">${esc(b.tournamentRegistrations)}</span><span class="stat-sub">Inscripciones acumuladas</span></div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-head"><div><h2>Evolución de nivel</h2><p class="muted small">Mejora elegida por nivel: hitos de <code>/destiny</code> y subidas registradas por el bot</p></div></div>
            <div class="level-evolution">
              <div class="level-chart-wrap">${levelChart(b.levelHistory || [], b.level)}</div>
              ${levelTimeline(b.build, levelUps)}
            </div>
          </div>
          <div class="card">
            <div class="card-head"><div><h2>Preferencias del bruto</h2><p class="muted small">Se aplican en la próxima ejecución. Cuenta: ${account ? esc(account.label) : 'sin asignar'}${account?.session ? ` · sesión ${esc(account.session.state)}` : ''}.</p></div></div>
            <div class="row u-gap-12 u-row-end">
              <label class="field grow u-min-w-200"><span>Estrategia LEVEL UP</span><select data-detail-strategy>${strategyOptions(settings.levelUpStrategy || 'inherit')}</select></label>
              <button type="button" class="btn btn-secondary btn-sm" data-brute-primary ${settings.primary ? 'disabled' : ''}>${icon('star', 15)}<span>${settings.primary ? 'Bruto principal' : 'Marcar principal'}</span></button>
              <button type="button" class="btn ${settings.excluded ? 'btn-secondary' : 'btn-ghost'} btn-sm" data-brute-excluded-toggle>${icon('ban', 15)}<span>${settings.excluded ? 'Incluir de nuevo' : 'Excluir bruto'}</span></button>
            </div>
            ${settings.excluded ? '<p class="muted small u-mt-10">Este bruto está excluido: el bot no lo procesa en ejecuciones automáticas.</p>' : ''}
            <div class="advanced-only u-mt-12">
              <div class="row u-gap-12 u-row-end-wrap">
                <label class="field"><span>Inscripción automática en torneos</span>
                  <select data-detail-tournament-auto>
                    <option value="inherit" ${(settings.tournamentAuto || 'inherit') === 'inherit' ? 'selected' : ''}>Heredar de la cuenta</option>
                    <option value="on" ${settings.tournamentAuto === 'on' ? 'selected' : ''}>Activada</option>
                    <option value="off" ${settings.tournamentAuto === 'off' ? 'selected' : ''}>Desactivada</option>
                  </select>
                </label>
                <label class="field"><span>Hora preferida (zona del juego)</span><input type="time" data-detail-tournament-time value="${esc(settings.tournamentPreferredTime || '')}"></label>
                <label class="field"><span>Jitter máximo (s)</span><input type="number" min="0" max="7200" step="1" placeholder="Heredar" data-detail-tournament-jitter value="${settings.tournamentJitterMaxSeconds ?? ''}"></label>
                <button type="button" class="btn btn-secondary btn-sm" data-save-tournament>${icon('check', 15)}<span>Guardar torneo</span></button>
              </div>
              <p class="muted small u-mt-8">Precedencia: bruto → cuenta → global. Última inscripción: ${b.lastTournamentRegistration ? `${esc(b.lastTournamentRegistration.date || '')} · ${esc(b.lastTournamentRegistration.type || 'daily')}${b.lastTournamentRegistration.registeredAt ? ` (${esc(fmtDate(b.lastTournamentRegistration.registeredAt))})` : ''}` : 'sin inscripciones registradas'}.</p>
            </div>
            <details class="smart-config u-mt-12" ${settings.buildProfile && settings.buildProfile !== 'balanced' ? 'open' : ''}>
              <summary>Motor smart: perfil de build y pesos${settings.buildWeights ? ' (personalizados)' : ''}</summary>
              <div class="form-grid auto-fit-140 u-mt-10">
                <label class="field"><span>Perfil de build</span><select data-detail-profile>${profileOptions}</select></label>
                ${weightInput('effect', 'Peso efecto')}
                ${weightInput('synergy', 'Peso sinergia')}
                ${weightInput('diminishing', 'Peso decrecientes')}
                ${weightInput('phase', 'Peso fase')}
                ${weightInput('risk', 'Peso riesgo')}
              </div>
              <div class="form-grid auto-fit-140 u-mt-10">
                ${statInput('strength', 'Valor fuerza')}
                ${statInput('agility', 'Valor agilidad')}
                ${statInput('speed', 'Valor velocidad')}
                ${statInput('hp', 'Valor vida')}
                <label class="field"><span>Nivel objetivo (opcional)</span><input type="number" min="1" max="1000" step="1" data-smart-target value="${esc(effectiveWeights.targetLevel ?? '')}" placeholder="Sin objetivo"></label>
              </div>
              <p class="muted small u-mt-8">${esc(profileDef?.description || '')} Fórmula: total = efecto·peso + sinergia·peso + decrecientes·peso + fase·peso + riesgo·peso. Motor ${esc(smartInfo.engineVersion || 'smart')} · datos ${esc(smartInfo.dataVersion || '')}.${smartInfo.simulationSupported === false ? ' Simulación Monte Carlo desactivada (motor de combate no verificable).' : ''}</p>
              <div class="form-actions u-mt-8">
                <button type="button" class="btn btn-primary btn-sm" data-save-smart>${icon('check', 15)}<span>Guardar perfil y pesos</span></button>
              </div>
            </details>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h2>Historial de combates</h2><p class="muted small">Últimos combates visibles en la celda del sitio y combates registrados por el bot</p></div></div>
          ${siteFights.length ? `<ul class="site-fights" aria-label="Últimos combates en el sitio">${siteFights.map((f) => `<li class="site-fight"><span class="site-fight-main">${esc(f.text || 'Combate')}</span>${siteOutcomeBadge(f.outcome)}${typeof f.xp === 'number' ? `<span class="mono small">+${esc(f.xp)} XP</span>` : ''}${f.fightId ? `<a class="site-fight-link small" href="https://mybrute.eternaltwin.org/${encodeURIComponent(b.name)}/fight/${encodeURIComponent(f.fightId)}" target="_blank" rel="noopener noreferrer">Ver combate</a>` : ''}</li>`).join('')}</ul>` : `<p class="empty-inline">${buildRead ? 'La celda no mostró combates recientes.' : 'Sin leer todavía. Sincroniza el bruto para ver los últimos combates del sitio.'}</p>`}
          <div id="detail-fights"></div>
        </div>

        <div class="card">
          <div class="card-head"><div><h2>Mejoras elegidas</h2><p class="muted small">Subidas de nivel de este bruto</p></div></div>
          <div id="detail-levelups"></div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-head"><div><h2>Actividad diaria</h2><p class="muted small">Resumen por día de juego</p></div></div>
            <div id="detail-days"></div>
          </div>
          <div class="card">
            <div class="card-head"><div><h2>Torneos</h2><p class="muted small">Días con intento o inscripción</p></div></div>
            <div id="detail-tournaments"></div>
          </div>
        </div>
      </div>`;

    const portraitBox = root.querySelector('[data-portrait]');
    const portraitImg = portraitBox?.querySelector('img');
    if (portraitBox && portraitImg) {
      portraitImg.addEventListener('error', () => {
        portraitBox.innerHTML = portraitFallback(b.name, b.portrait?.reason || 'captura_no_disponible');
      });
    }

    if (historyRows.length) {
      const tourneyTable = createTable(root.querySelector('#detail-tournament-history'), {
        rows: historyRows,
        pageSize: 6,
        searchPlaceholder: 'Filtrar por fecha, tipo o resultado…',
        emptyText: 'Ningún torneo coincide con los filtros.',
        emptyHint: 'Limpia los filtros para ver todo el historial.',
        searchValue: (r) => `${r.date || ''} ${tournamentTypeText(r.type)} ${r.outcome} ${r.place ?? ''}`,
        initialSort: { key: 'fecha', dir: 'desc' },
        columns: [
          { key: 'fecha', label: 'Fecha', sortValue: (r) => r.date || '', render: (r) => `<span class="mono nowrap">${esc(r.date || '—')}</span>` },
          { key: 'tipo', label: 'Tipo', sortValue: (r) => r.type || '', render: (r) => `${esc(tournamentTypeText(r.type))}${r.verified ? '' : ' <span class="muted small">unknown</span>'}` },
          {
            key: 'ronda',
            label: 'Ronda alcanzada',
            align: 'right',
            sortValue: (r) => r.roundReached ?? -1,
            render: (r) =>
              `${r.roundReached === null || r.roundReached === undefined ? '<span class="muted">—</span>' : `<span class="mono">${esc(r.roundReached)}</span>`}${r.place !== null && r.place !== undefined ? `<div class="muted small mono">Puesto #${esc(r.place)}</div>` : ''}`,
          },
          { key: 'resultado', label: 'Resultado', sortValue: (r) => r.outcome || '', render: (r) => tournamentOutcomeBadge(r.outcome, r.verified) },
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
            key: 'rango',
            label: 'Rango antes → después',
            sortable: false,
            render: (r) => {
              if (r.rankBeforeLabel && r.rankAfterLabel) {
                if (r.rankBefore === r.rankAfter) return `<span class="small nowrap">${esc(r.rankBeforeLabel)}</span>`;
                return `<span class="small nowrap">${esc(r.rankBeforeLabel)} → <strong>${esc(r.rankAfterLabel)}</strong></span>`;
              }
              return '<span class="muted small">unknown</span>';
            },
          },
          {
            key: 'enlace',
            label: 'Sitio oficial',
            sortable: false,
            render: (r) =>
              r.url
                ? `<a class="btn btn-ghost btn-sm" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${icon('globe', 14)}<span>Ver en el sitio</span></a>`
                : '<span class="muted small">Sin enlace</span>',
          },
        ],
      });
      const applyTourneyFilters = () => {
        const outcome = root.querySelector('#tourney-filter-outcome')?.value || '';
        const from = root.querySelector('#tourney-filter-from')?.value || '';
        const to = root.querySelector('#tourney-filter-to')?.value || '';
        tourneyTable.update(
          historyRows.filter((r) => (!outcome || r.outcome === outcome) && (!from || (r.date || '') >= from) && (!to || (r.date || '') <= to)),
        );
      };
      for (const id of ['#tourney-filter-outcome', '#tourney-filter-from', '#tourney-filter-to']) {
        root.querySelector(id)?.addEventListener('change', applyTourneyFilters);
      }
    }

    createTable(root.querySelector('#detail-fights'), {
      rows: b.fights || [],
      pageSize: 8,
      searchPlaceholder: 'Filtrar por rival, resultado, fecha…',
      emptyText: 'Sin combates registrados con detalle.',
      emptyHint: 'Los combates nuevos se guardarán aquí automáticamente en la próxima ejecución.',
      searchValue: (f) => `${f.opponent || ''} ${f.outcome} ${f.date || ''}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        {
          key: 'fecha',
          label: 'Cuándo',
          sortValue: (f) => f.at || '',
          render: (f) => `<span class="nowrap">${esc(fmtDate(f.at))}</span><div class="muted small">${esc(f.date || '')}</div>`,
        },
        {
          key: 'rival',
          label: 'Rival',
          sortValue: (f) => f.opponent || '',
          render: (f) => (f.opponent ? `<span class="td-strong">${esc(f.opponent)}</span>` : '<span class="muted">—</span>'),
        },
        { key: 'resultado', label: 'Resultado', sortValue: (f) => f.outcome || '', render: (f) => outcomeBadge(f.outcome) },
        {
          key: 'xp',
          label: 'XP',
          align: 'right',
          sortValue: (f) => f.xpWon ?? -1,
          render: (f) => `<span class="mono">${typeof f.xpWon === 'number' ? `+${esc(f.xpWon)}` : '—'}</span>`,
        },
        {
          key: 'id',
          label: 'ID combate',
          sortable: false,
          render: (f) => (f.fightId ? `<span class="mono muted small">${esc(f.fightId)}</span>` : '<span class="muted">—</span>'),
        },
      ],
    });

    createTable(root.querySelector('#detail-levelups'), {
      rows: levelUps,
      pageSize: 5,
      searchPlaceholder: 'Filtrar mejoras…',
      emptyText: 'Sin subidas de nivel registradas.',
      searchValue: (h) => `${h.choiceLabel || ''} ${h.text?.nameEs || ''} ${h.text?.descriptionEs || ''} ${h.strategy || ''} ${h.source || ''}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        { key: 'fecha', label: 'Cuándo', sortValue: (h) => h.at || '', render: (h) => `<span class="nowrap">${esc(fmtDate(h.at))}</span>` },
        {
          key: 'mejora',
          label: 'Mejora',
          sortValue: (h) => h.choiceLabel || '',
          render: (h) => `${esc(h.choiceLabel || '—')}${h.choiceType ? ` ${badge(levelUpTypeLabel(h.choiceType), 'neutral')}` : ''}`,
        },
        {
          key: 'descripcion',
          label: 'Descripción',
          sortable: false,
          render: (h) => {
            const info = h.text;
            if (!info) return '<span class="muted">—</span>';
            const desc = info.descriptionEs || `Descripción no disponible: ${info.unavailableReason || 'sin texto verificado'}`;
            return `<span class="small">${esc(desc)}</span>${info.effectEs ? `<div class="muted small"><strong>Efecto:</strong> ${esc(info.effectEs)}</div>` : ''}${info.available !== false ? `<div class="muted small">${esc(info.nameEs || '')}</div>` : ''}`;
          },
        },
        {
          key: 'nivel',
          label: 'Nivel',
          align: 'right',
          sortable: true,
          sortValue: (h) => h.newLevel ?? -1,
          render: (h) => `<span class="mono nowrap">${h.previousLevel ?? '?'} → ${h.newLevel ?? '?'}</span>`,
        },
        {
          key: 'estrategia',
          label: 'Estrategia',
          sortValue: (h) => h.strategy || '',
          render: (h) => badge(STRATEGY_LABELS[h.strategy] || h.strategy || '—', 'neutral'),
        },
        {
          key: 'origen',
          label: 'Origen',
          sortable: false,
          render: (h) => `<span class="muted small">${esc(h.source || '—')}${h.confirmedBy ? ` · ${esc(h.confirmedBy)}` : ''}</span>`,
        },
        {
          key: 'razonamiento',
          label: 'Razonamiento',
          sortable: false,
          render: (h) => reasoningCell(h),
        },
        {
          key: 'desbloquea',
          label: 'Desbloquea',
          align: 'right',
          sortValue: (h) => h.unlockedFights ?? -1,
          render: (h) => `<span class="mono">${h.unlockedFights ?? '—'}</span>`,
        },
      ],
    });

    createTable(root.querySelector('#detail-days'), {
      rows: b.days || [],
      pageSize: 6,
      searchPlaceholder: 'Filtrar días…',
      emptyText: 'Sin actividad diaria registrada.',
      searchValue: (d) => `${d.date || ''} ${d.tournamentRegistered ? 'torneo' : ''} ${d.levelUpPending ? 'levelup' : ''}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        {
          key: 'fecha',
          label: 'Día',
          sortValue: (d) => d.date || '',
          render: (d) => `<span class="nowrap td-strong">${esc(d.date || '—')}</span>`,
        },
        {
          key: 'combates',
          label: 'Combates',
          align: 'right',
          sortValue: (d) => d.fightsCompleted ?? 0,
          render: (d) =>
            `<span class="mono">${esc(d.fightsCompleted ?? 0)}/${esc(d.fightsAttempted ?? 0)}</span>${d.fightsFailed ? ` ${badge(`${d.fightsFailed} fallo(s)`, 'danger')}` : ''}`,
        },
        {
          key: 'vd',
          label: 'V / D',
          align: 'right',
          sortValue: (d) => (d.wins || 0) - (d.losses || 0),
          render: (d) => `<span class="mono">${esc(d.wins ?? 0)} / ${esc(d.losses ?? 0)}</span>`,
        },
        {
          key: 'xp',
          label: 'XP',
          align: 'right',
          sortValue: (d) => d.xpGained ?? 0,
          render: (d) => `<span class="mono">+${esc(d.xpGained ?? 0)}</span>`,
        },
        {
          key: 'torneo',
          label: 'Torneo',
          sortValue: (d) => (d.tournamentRegistered ? 1 : 0),
          render: (d) =>
            d.tournamentRegistered
              ? badge('Inscrito', 'success')
              : d.tournamentAttempted
                ? badge('Intentado', 'warning')
                : badge('No', 'neutral'),
        },
        {
          key: 'levelup',
          label: 'LEVEL UP',
          sortValue: (d) => (d.levelUpPending ? 1 : 0),
          render: (d) => (d.levelUpPending ? badge('Pendiente', 'warning') : '<span class="muted">—</span>'),
        },
      ],
    });

    createTable(root.querySelector('#detail-tournaments'), {
      rows: b.tournaments || [],
      pageSize: 5,
      searchPlaceholder: 'Filtrar torneos…',
      emptyText: 'Sin intentos de torneo registrados.',
      emptyHint: 'Aparecerán los días en que el bot intentó inscribirse.',
      searchValue: (t) => `${t.date || ''} ${t.registered ? 'inscrito' : 'no inscrito'}`,
      initialSort: { key: 'fecha', dir: 'desc' },
      columns: [
        {
          key: 'fecha',
          label: 'Día',
          sortValue: (t) => t.date || '',
          render: (t) => `<span class="nowrap td-strong">${esc(t.date || '—')}</span>`,
        },
        {
          key: 'estado',
          label: 'Estado',
          sortValue: (t) => (t.registered ? 1 : 0),
          render: (t) => (t.registered ? badge('Inscrito', 'success', 'check') : badge('No inscrito', 'warning')),
        },
        {
          key: 'inscrito',
          label: 'Inscripción',
          sortable: false,
          render: (t) =>
            t.registeredAt ? `<span class="muted small">${esc(fmtDate(t.registeredAt))}</span>` : '<span class="muted">—</span>',
        },
        {
          key: 'intentos',
          label: 'Intentos',
          align: 'right',
          sortValue: (t) => t.attempted ?? 0,
          render: (t) => `<span class="mono">${esc(t.attempted ?? 0)}</span>`,
        },
        {
          key: 'fallos',
          label: 'Fallos',
          align: 'right',
          sortValue: (t) => t.failed ?? 0,
          render: (t) => `<span class="mono">${esc(t.failed ?? 0)}</span>`,
        },
      ],
    });

    renderPendingAreas();
  }

  // -------------------------------------------------------------------------
  // Eventos
  // -------------------------------------------------------------------------

  async function onClick(event) {
    const target = event.target.closest('button, [data-open-brute], [data-portrait-capture], [data-brute-sync], [data-tournament-sync], [data-tournament-register]');
    if (!target) return;
    const syncTournaments = target.getAttribute('data-tournament-sync');
    if (syncTournaments) {
      target.disabled = true;
      const original = target.innerHTML;
      target.innerHTML = `${icon('refresh', 15)}<span>Sincronizando torneos…</span>`;
      try {
        const res = await api(`/api/brutes/${encodeURIComponent(syncTournaments)}/tournaments/sync`, { method: 'POST', body: {} });
        if (res.ok === false) {
          toast(`No se pudo leer el historial de torneos de «${syncTournaments}»: ${res.reason || res.error || 'motivo desconocido'}. Revisa la sesión de la cuenta en «Cuentas» y reintenta.`, 'error');
        } else {
          const added = Number(res.added ?? 0);
          const updated = Number(res.updated ?? 0);
          toast(
            `Historial de «${syncTournaments}» leído: ${Number(res.entries ?? 0)} torneo(s), ${added} nuevo(s), ${updated} actualizado(s).`,
            'success',
          );
        }
      } catch (err) {
        toast(err?.message || `No se pudo sincronizar «${syncTournaments}». Reintenta en unos segundos.`, 'error');
      } finally {
        target.disabled = false;
        target.innerHTML = original;
        if (detailName === syncTournaments) await loadDetail(syncTournaments, { silent: true });
        void refresh(false);
      }
      return;
    }
    const registerBrute = target.getAttribute('data-tournament-register');
    if (registerBrute) {
      const ok = await confirmDialog({
        title: `Inscribir a ${registerBrute} en el próximo torneo diario`,
        message:
          'Se abrirá la celda real con Playwright y se pulsará el aviso de inscripción solo si el sitio lo muestra. La inscripción es para el próximo torneo diario y no se puede deshacer desde el panel.',
        confirmLabel: 'Inscribir en el torneo',
        iconName: 'trophy',
        danger: false,
      });
      if (!ok) return;
      target.disabled = true;
      const original = target.innerHTML;
      target.innerHTML = `${icon('refresh', 15)}<span>Inscribiendo…</span>`;
      try {
        const res = await api(`/api/brutes/${encodeURIComponent(registerBrute)}/tournament/register`, { method: 'POST', body: {} });
        if (res.ok === false) {
          toast(`No se pudo inscribir a «${registerBrute}»: ${res.reason || res.message || res.error || 'motivo desconocido'}. Revisa la celda del bruto y reintenta.`, 'warning');
        } else if (res.outcome === 'already') {
          toast(`«${registerBrute}» ya estaba inscrito en el próximo torneo (omitido sin error).`, 'info');
        } else if (res.outcome === 'planned' || res.planned) {
          toast(`Simulación: «${registerBrute}» se inscribiría en el torneo del ${res.nextDate || 'próximo día'} (no se pulsó nada).`, 'info');
        } else {
          toast(`«${registerBrute}» inscrito en el torneo del ${res.nextDate || 'próximo día'}.`, 'success');
        }
      } catch (err) {
        toast(err?.message || `No se pudo inscribir a «${registerBrute}». Reintenta en unos segundos.`, 'error');
      } finally {
        target.disabled = false;
        target.innerHTML = original;
        if (detailName === registerBrute) await loadDetail(registerBrute, { silent: true });
        void refresh(false);
      }
      return;
    }
    const syncBrute = target.getAttribute('data-brute-sync');
    if (syncBrute) {
      target.disabled = true;
      const original = target.innerHTML;
      target.innerHTML = `${icon('refresh', 15)}<span>Sincronizando…</span>`;
      try {
        const res = await api(`/api/brutes/${encodeURIComponent(syncBrute)}/sync`, { method: 'POST', body: {} });
        if (res.ok === false) {
          toast(`No se pudo sincronizar «${syncBrute}»: ${res.message || res.reason || res.error || 'motivo desconocido'}. Revisa la sesión de la cuenta en «Cuentas» y reintenta.`, 'error');
        } else {
          const captured = res.captured ? 'personaje capturado' : `sin captura (${portraitReasonText(res.reason)})`;
          toast(`«${syncBrute}» sincronizado: celda leída y ${captured}.`, res.captured ? 'success' : 'warning');
        }
      } catch (err) {
        toast(err?.message || `No se pudo sincronizar «${syncBrute}». Reintenta en unos segundos.`, 'error');
      } finally {
        target.disabled = false;
        target.innerHTML = original;
        if (detailName === syncBrute) await loadDetail(syncBrute, { silent: true });
        void refresh(false);
      }
      return;
    }
    const captureBrute = target.getAttribute('data-portrait-capture');
    if (captureBrute) {
      target.disabled = true;
      try {
        const res = await api(`/api/brutes/${encodeURIComponent(captureBrute)}/portrait`, { method: 'POST', body: {} });
        if (res.captured) toast(`Personaje de ${captureBrute} capturado.`, 'success');
        else toast(`No se pudo capturar el personaje: ${portraitReasonText(res.reason || res.error)}. Pulsa «Recapturar personaje» para reintentar.`, 'warning');
      } catch (err) {
        toast(err?.message || 'No se pudo capturar el personaje. Reintenta con «Capturar personaje».', 'error');
      } finally {
        target.disabled = false;
        if (detailName === captureBrute) await loadDetail(captureBrute, { silent: true });
      }
      return;
    }
    if (target.disabled) return;
    if (target.hasAttribute('data-goto')) {
      ctx.navigate(target.getAttribute('data-goto'));
      return;
    }
    const openBruteName = target.getAttribute('data-open-brute');
    if (openBruteName) {
      void openDetail(openBruteName);
      return;
    }
    if (target.hasAttribute('data-detail-back')) {
      closeDetail();
      return;
    }
    const loadName = target.getAttribute('data-pending-load');
    if (loadName) {
      void loadOptions(loadName);
      return;
    }
    const confirmName = target.getAttribute('data-pending-confirm');
    if (confirmName) {
      void confirmChoice(confirmName);
      return;
    }
    const acceptName = target.getAttribute('data-pending-accept');
    if (acceptName) {
      const recommended = pendingOptions[acceptName]?.data?.recommendation?.recommended;
      if (recommended) void confirmChoice(acceptName, recommended.index);
      return;
    }
    const pickName = target.getAttribute('data-pending-pick');
    if (pickName) {
      void confirmChoice(pickName, Number(target.getAttribute('data-index')));
      return;
    }
    if (target.hasAttribute('data-save-smart') && detail?.brute) {
      const root = el.querySelector('#brute-detail-root');
      const profileSel = root.querySelector('[data-detail-profile]');
      const readNum = (selector) => {
        const input = root.querySelector(selector);
        const raw = input ? String(input.value).trim() : '';
        return raw === '' ? NaN : Number(raw);
      };
      const weights = {
        effect: readNum('[data-smart-weight="effect"]'),
        synergy: readNum('[data-smart-weight="synergy"]'),
        diminishing: readNum('[data-smart-weight="diminishing"]'),
        phase: readNum('[data-smart-weight="phase"]'),
        risk: readNum('[data-smart-weight="risk"]'),
        statWeights: {
          strength: readNum('[data-smart-stat="strength"]'),
          agility: readNum('[data-smart-stat="agility"]'),
          speed: readNum('[data-smart-stat="speed"]'),
          hp: readNum('[data-smart-stat="hp"]'),
        },
        targetLevel: null,
      };
      const targetRaw = String(root.querySelector('[data-smart-target]')?.value ?? '').trim();
      if (targetRaw !== '') weights.targetLevel = Number(targetRaw);
      const allNumbers = [
        weights.effect,
        weights.synergy,
        weights.diminishing,
        weights.phase,
        weights.risk,
        ...Object.values(weights.statWeights),
      ];
      if (allNumbers.some((value) => !Number.isFinite(value) || value < 0 || value > 5)) {
        toast('Cada peso debe ser un número entre 0 y 5.', 'error');
        return;
      }
      if (
        weights.targetLevel !== null &&
        (!Number.isInteger(weights.targetLevel) || weights.targetLevel < 1 || weights.targetLevel > 1000)
      ) {
        toast('El nivel objetivo debe ser un entero entre 1 y 1000 o quedar vacío.', 'error');
        return;
      }
      try {
        await api(`/api/brutes/${encodeURIComponent(detail.brute.name)}/settings`, {
          method: 'POST',
          body: { buildProfile: profileSel?.value || 'balanced', buildWeights: weights },
        });
        toast('Perfil y pesos smart guardados.', 'success');
        await loadDetail(detail.brute.name, { silent: true });
      } catch (err) {
        toast(err.message || 'No se pudieron guardar los pesos smart.', 'error');
      }
      return;
    }
    if (target.hasAttribute('data-brute-primary') && detail?.brute) {
      try {
        await api(`/api/brutes/${encodeURIComponent(detail.brute.name)}/settings`, { method: 'POST', body: { primary: true } });
        toast(`${detail.brute.name} marcado como principal de su cuenta.`, 'success');
        await loadDetail(detail.brute.name, { silent: true });
        await refresh(false);
        ctx.refreshOverview();
      } catch (err) {
        toast(err.message || 'No se pudo marcar como principal.', 'error');
      }
      return;
    }
    if (target.hasAttribute('data-save-tournament') && detail?.brute) {
      const rootNode = el.querySelector('#brute-detail-root') || el;
      const autoSel = rootNode.querySelector('[data-detail-tournament-auto]');
      const timeInput = rootNode.querySelector('[data-detail-tournament-time]');
      const jitterInput = rootNode.querySelector('[data-detail-tournament-jitter]');
      const preferred = String(timeInput?.value || '').trim();
      const jitterRaw = String(jitterInput?.value || '').trim();
      if (preferred !== '' && !/^\d{2}:\d{2}$/.test(preferred)) {
        toast('La hora preferida debe tener formato HH:MM.', 'warning');
        return;
      }
      const jitter = jitterRaw === '' ? null : Number(jitterRaw);
      if (jitter !== null && (!Number.isInteger(jitter) || jitter < 0 || jitter > 7200)) {
        toast('El jitter debe estar entre 0 y 7200 s.', 'warning');
        return;
      }
      try {
        await api(`/api/brutes/${encodeURIComponent(detail.brute.name)}/settings`, {
          method: 'POST',
          body: {
            tournamentAuto: autoSel?.value || 'inherit',
            tournamentPreferredTime: preferred === '' ? null : preferred,
            tournamentJitterMaxSeconds: jitter,
          },
        });
        toast(`Torneo de ${detail.brute.name}: preferencias guardadas.`, 'success');
        await loadDetail(detail.brute.name, { silent: true });
      } catch (err) {
        toast(err.message || 'No se pudo guardar la preferencia de torneo.', 'error');
      }
      return;
    }
    if (target.hasAttribute('data-brute-excluded-toggle') && detail?.brute) {
      const next = !detail.settings.excluded;
      if (next) {
        const ok = await confirmDialog({
          title: `Excluir a ${detail.brute.name}`,
          message:
            'El bot dejará de procesar este bruto en las ejecuciones (incluidas las programadas). Puedes incluirlo de nuevo cuando quieras.',
          confirmLabel: 'Excluir bruto',
          danger: true,
        });
        if (!ok) return;
      }
      try {
        await api(`/api/brutes/${encodeURIComponent(detail.brute.name)}/settings`, { method: 'POST', body: { excluded: next } });
        toast(next ? `${detail.brute.name} excluido.` : `${detail.brute.name} incluido de nuevo.`, 'success');
        await loadDetail(detail.brute.name, { silent: true });
        await refresh(false);
        ctx.refreshOverview();
      } catch (err) {
        toast(err.message || 'No se pudo actualizar el bruto.', 'error');
      }
    }
  }

  async function onChange(event) {
    const radio = event.target.closest('input[data-pending-option]');
    if (radio) {
      const name = radio.getAttribute('data-pending-option');
      const st = pendingOptions[name];
      if (!st) return;
      st.selected = Number(radio.value);
      // Actualiza estilos y botón de confirmación sin re-renderizar (conserva el foco).
      for (const card of el.querySelectorAll('.pending-card')) {
        if (!card.querySelector(`input[data-pending-option="${CSS.escape(name)}"]`)) continue;
        for (const option of card.querySelectorAll('label.option')) {
          const input = option.querySelector('input');
          option.classList.toggle('selected', Boolean(input && input.checked));
        }
        const confirmBtn = card.querySelector(`[data-pending-confirm="${CSS.escape(name)}"]`);
        if (confirmBtn) confirmBtn.disabled = false;
      }
      return;
    }
    const profileSel = event.target.closest('select[data-detail-profile]');
    if (profileSel && detail?.brute) {
      const previous = detail.settings.buildProfile || 'balanced';
      try {
        // Al cambiar de perfil se descartan pesos personalizados para usar los del perfil nuevo.
        await api(`/api/brutes/${encodeURIComponent(detail.brute.name)}/settings`, {
          method: 'POST',
          body: { buildProfile: profileSel.value, buildWeights: null },
        });
        toast('Perfil de build actualizado.', 'success');
        await loadDetail(detail.brute.name, { silent: true });
      } catch (err) {
        toast(err.message || 'No se pudo guardar el perfil.', 'error');
        profileSel.value = previous;
      }
      return;
    }
    const strategy = event.target.closest('select[data-detail-strategy]');
    if (strategy && detail?.brute) {
      const previous = detail.settings.levelUpStrategy;
      try {
        await api(`/api/brutes/${encodeURIComponent(detail.brute.name)}/settings`, {
          method: 'POST',
          body: { levelUpStrategy: strategy.value },
        });
        toast('Estrategia del bruto actualizada.', 'success');
        await loadDetail(detail.brute.name, { silent: true });
        await refresh(false);
        ctx.refreshOverview();
      } catch (err) {
        toast(err.message || 'No se pudo guardar la estrategia.', 'error');
        strategy.value = previous || 'inherit';
      }
    }
  }

  // -------------------------------------------------------------------------
  // Ciclo de vida
  // -------------------------------------------------------------------------

  function onOverview(o) {
    if (!o) return;
    const sig = listSignature(o);
    if (!initialized || sig === lastSig) return;
    lastSig = sig;
    const active = document.activeElement;
    if (active && el.contains(active) && active.matches('select, input, textarea')) {
      needsRefresh = true;
      return;
    }
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refresh(false);
      if (detailName) void loadDetail(detailName, { silent: true });
    }, 300);
  }

  return {
    setMode(next) {
      const value = next === 'advanced' ? 'advanced' : 'normal';
      if (value === mode) return;
      mode = value;
      if (detailName) {
        closeDetail();
      } else {
        renderMain();
      }
    },
    skeleton() {
      el.innerHTML = mode === 'normal' ? skeletonCards(3) : `${skeletonTable(2)}${skeletonTable(6)}`;
    },
    show() {
      if (!initialized) init();
      if (detailName) {
        void loadDetail(detailName, { silent: true });
      } else {
        void refresh(false);
      }
    },
    refresh() {
      return refresh(false);
    },
    onOverview,
    onLive(event) {
      if (!event || !initialized) return;
      const type = event.type;
      if (!['tournament_result', 'tournament_registered', 'rank_changed', 'brute_synced'].includes(type)) return;
      if (type === 'rank_changed' && event.brute && detailName === event.brute) {
        const d = event.data || {};
        const detailText =
          d.change === 'rank_up'
            ? `ascenso de rango verificado (nivel ${d.previousLevel ?? '?'} → 1; no es un error)`
            : d.change === 'ascend'
              ? 'ascensión en el rango máximo (vuelve al nivel 1)'
              : 'reinicio de nivel a 1 (rango sin verificar)';
        toast(`${event.brute}: ${detailText}.`, d.change === 'level_reset_unknown' ? 'warning' : 'success', 'Rango');
      }
      if (type === 'tournament_result' && event.brute && detailName === event.brute) {
        const d = event.data || {};
        toast(`${event.brute}: resultado de torneo del ${d.date || '—'} (${d.outcome === 'winner' ? 'campeón' : d.outcome === 'eliminated' ? 'eliminado' : 'desconocido'}).`, 'info', 'Torneo');
      }
      if (detailName && (!event.brute || event.brute === detailName)) {
        void loadDetail(detailName, { silent: true });
      }
      void refresh(false);
    },
    openDetail,
  };
}
