// Gráficos SVG ligeros (sin librerías) para victorias/derrotas, XP y evolución de nivel.
// Cada gráfico lleva role="img" y aria-label; los valores exactos están en <title>.

import { esc, fmtShortDate, icon } from './ui.js';

function niceMax(value) {
  if (!Number.isFinite(value) || value <= 0) return 4;
  const raw = value;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const steps = [1, 2, 2.5, 5, 10];
  let best = 10 * pow;
  for (const step of steps) {
    if (step * pow >= raw) {
      best = step * pow;
      break;
    }
  }
  if (raw <= 4) best = 4;
  return Math.ceil(best);
}

function yTicks(max, count = 4) {
  const top = niceMax(max);
  const ticks = [];
  for (let i = 0; i <= count; i += 1) ticks.push(Math.round((top / count) * i * 100) / 100);
  return { ticks, top };
}

function labelEvery(length, maxLabels = 7) {
  return Math.max(1, Math.ceil(length / maxLabels));
}

export function winsLossesChart(series) {
  if (!Array.isArray(series) || series.length === 0) {
    return `<div class="chart-empty">${icon('runs', 26)}<p>Sin combates registrados todavía.</p><p class="muted small">El gráfico se llena con los resultados diarios que guarda el bot.</p></div>`;
  }
  const W = 680;
  const H = 250;
  const padL = 34;
  const padR = 10;
  const padT = 14;
  const padB = 36;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxValue = Math.max(1, ...series.flatMap((s) => [s.wins || 0, s.losses || 0]));
  const { ticks, top } = yTicks(maxValue);
  const groupW = innerW / series.length;
  const barW = Math.max(4, Math.min(18, groupW * 0.26));
  const parts = [];
  for (const tick of ticks) {
    const y = padT + innerH - (tick / top) * innerH;
    parts.push(`<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>`);
    parts.push(`<text class="chart-axis" x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${esc(String(tick))}</text>`);
  }
  const every = labelEvery(series.length);
  series.forEach((point, index) => {
    const cx = padL + groupW * index + groupW / 2;
    const wins = point.wins || 0;
    const losses = point.losses || 0;
    const hWins = (wins / top) * innerH;
    const hLoss = (losses / top) * innerH;
    const xWin = cx - barW - 1.5;
    const xLoss = cx + 1.5;
    const yWin = padT + innerH - hWins;
    const yLoss = padT + innerH - hLoss;
    parts.push(`<g class="chart-bar-group"><title>${esc(point.date)}: ${wins} victoria(s), ${losses} derrota(s)</title>`);
    parts.push(
      `<rect class="bar bar-win" x="${xWin.toFixed(1)}" y="${yWin.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, hWins).toFixed(1)}" rx="3"/>`,
    );
    parts.push(
      `<rect class="bar bar-loss" x="${xLoss.toFixed(1)}" y="${yLoss.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, hLoss).toFixed(1)}" rx="3"/>`,
    );
    parts.push('</g>');
    if (index % every === 0 || index === series.length - 1) {
      parts.push(
        `<text class="chart-axis" x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle">${esc(fmtShortDate(`${point.date}T12:00:00`))}</text>`,
      );
    }
  });
  const totalWins = series.reduce((acc, s) => acc + (s.wins || 0), 0);
  const totalLosses = series.reduce((acc, s) => acc + (s.losses || 0), 0);
  return `<div class="chart-wrap">
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de victorias y derrotas por día: ${totalWins} victorias y ${totalLosses} derrotas en los últimos ${series.length} días con datos.">${parts.join('')}</svg>
    <div class="chart-legend"><span><i class="legend-dot legend-win"></i>Victorias</span><span><i class="legend-dot legend-loss"></i>Derrotas</span></div>
  </div>`;
}

export function xpChart(series) {
  if (!Array.isArray(series) || series.length === 0) {
    return `<div class="chart-empty">${icon('automation', 26)}<p>Sin XP registrada todavía.</p><p class="muted small">Cada combate completado suma XP al día correspondiente.</p></div>`;
  }
  const W = 680;
  const H = 230;
  const padL = 44;
  const padR = 14;
  const padT = 16;
  const padB = 36;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxValue = Math.max(1, ...series.map((s) => s.xp || 0));
  const { ticks, top } = yTicks(maxValue);
  const stepX = series.length > 1 ? innerW / (series.length - 1) : 0;
  const points = series.map((point, index) => {
    const x = series.length > 1 ? padL + stepX * index : padL + innerW / 2;
    const y = padT + innerH - ((point.xp || 0) / top) * innerH;
    return { x, y, xp: point.xp || 0, date: point.date };
  });
  const parts = [];
  for (const tick of ticks) {
    const y = padT + innerH - (tick / top) * innerH;
    parts.push(`<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>`);
    parts.push(`<text class="chart-axis" x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${esc(String(tick))}</text>`);
  }
  const line = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = `${padL},${(padT + innerH).toFixed(1)} ${line} ${(padL + innerW).toFixed(1)},${(padT + innerH).toFixed(1)}`;
  parts.push(`<polygon class="chart-area" points="${area}"/>`);
  parts.push(`<polyline class="chart-line" points="${line}" fill="none"/>`);
  const every = labelEvery(series.length);
  points.forEach((p, index) => {
    parts.push(
      `<g><title>${esc(p.date)}: +${p.xp} XP</title><circle class="chart-dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.4"/></g>`,
    );
    if (index % every === 0 || index === series.length - 1) {
      parts.push(
        `<text class="chart-axis" x="${p.x.toFixed(1)}" y="${H - 12}" text-anchor="middle">${esc(fmtShortDate(`${p.date}T12:00:00`))}</text>`,
      );
    }
  });
  const total = series.reduce((acc, s) => acc + (s.xp || 0), 0);
  return `<div class="chart-wrap">
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de XP por día: ${total} XP en los últimos ${series.length} días con datos.">${parts.join('')}</svg>
    <div class="chart-legend"><span><i class="legend-line"></i>XP ganada por día</span></div>
  </div>`;
}

export function levelChart(history, currentLevel) {
  const points = [];
  // Los hitos se pintan siempre en orden cronológico, aunque la API los entregue en otro orden.
  const ordered = [...(history || [])].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  for (const item of ordered) {
    if (typeof item.newLevel === 'number') {
      points.push({ label: fmtShortDate(item.at), level: item.newLevel });
    }
  }
  if (typeof currentLevel === 'number' && (points.length === 0 || points[points.length - 1].level !== currentLevel)) {
    points.push({ label: 'Actual', level: currentLevel });
  }
  if (points.length === 0) {
    return `<div class="chart-empty chart-empty-sm">${icon('brute', 24)}<p class="muted small">Sin datos de nivel todavía.</p></div>`;
  }
  if (points.length === 1) {
    return `<div class="level-single"><span class="level-big">${esc(String(points[0].level))}</span><span class="muted small">nivel actual</span></div>`;
  }
  const W = 620;
  const H = 170;
  const padL = 34;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const levels = points.map((p) => p.level);
  const minLevel = Math.min(...levels);
  const maxLevel = Math.max(...levels);
  const span = Math.max(1, maxLevel - minLevel);
  const stepX = innerW / (points.length - 1);
  const coords = points.map((p, index) => ({
    x: padL + stepX * index,
    y: padT + innerH - ((p.level - minLevel) / span) * innerH,
    ...p,
  }));
  const line = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const parts = [
    `<line class="chart-grid" x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}"/>`,
    `<text class="chart-axis" x="${padL - 8}" y="${padT + 4}" text-anchor="end">${maxLevel}</text>`,
    `<text class="chart-axis" x="${padL - 8}" y="${padT + innerH + 4}" text-anchor="end">${minLevel}</text>`,
    `<polyline class="chart-line chart-line-violet" points="${line}" fill="none"/>`,
  ];
  coords.forEach((p, index) => {
    parts.push(
      `<g><title>${esc(p.label)}: nivel ${p.level}</title><circle class="chart-dot chart-dot-violet" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4"/></g>`,
    );
    if (index % labelEvery(points.length, 6) === 0 || index === points.length - 1) {
      parts.push(`<text class="chart-axis" x="${p.x.toFixed(1)}" y="${H - 10}" text-anchor="middle">${esc(p.label)}</text>`);
    }
  });
  return `<div class="chart-wrap"><svg class="chart chart-sm" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución de nivel: de ${minLevel} a ${maxLevel} en ${points.length} hitos.">${parts.join('')}</svg></div>`;
}
