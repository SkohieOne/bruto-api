// Resumen de turnos (alternativa textual al antiguo Canvas propio): lista compacta
// de los pasos que trae la repetición. Solo se muestra si hay datos; el visor por
// defecto es el vídeo con el render real de la pelea.

import { esc } from './ui.js';

const KIND_LABEL = {
  hit: 'Golpe',
  heal: 'Curación',
  move: 'Movimiento',
  miss: 'Fallo',
  block: 'Bloqueo',
  evade: 'Esquiva',
  death: 'K.O.',
  end: 'Fin',
  skill: 'Habilidad',
  item: 'Objeto',
  other: 'Acción',
};

export function turnSummaryHtml(replay, fight) {
  const frames = Array.isArray(replay?.frames) ? replay.frames : [];
  if (frames.length === 0) return '';
  const rows = frames
    .map((frame, index) => {
      const kind = KIND_LABEL[frame.kind] || KIND_LABEL.other;
      const who = frame.actor ? `${frame.actor}${frame.target && frame.target !== frame.actor ? ` → ${frame.target}` : ''}` : '';
      const detail = frame.text || '';
      const hp = typeof frame.hpL === 'number' && typeof frame.hpR === 'number' ? `${frame.hpL} / ${frame.hpR}` : '';
      return `<tr><td class="nowrap">${index + 1}</td><td class="nowrap">${esc(kind)}</td><td>${esc(who || '—')}</td><td>${esc(detail)}</td><td class="nowrap">${esc(hp)}</td></tr>`;
    })
    .join('');
  const summary = replay?.summary || fight?.summary || '';
  const degraded = Boolean(replay?.degraded || fight?.degraded);
  return `<details class="rv-turns" data-rp-turns>
    <summary>Resumen de turnos (${frames.length} paso${frames.length === 1 ? '' : 's'})${summary ? ` · ${esc(summary)}` : ''}</summary>
    ${degraded && replay?.degradeReason ? `<p class="muted small">Vista resumida: ${esc(replay.degradeReason)}</p>` : ''}
    <div class="table-wrap">
      <table class="table data-table rv-turns-table">
        <thead><tr><th>#</th><th>Tipo</th><th>Participantes</th><th>Detalle</th><th>Vida L / R</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </details>`;
}
