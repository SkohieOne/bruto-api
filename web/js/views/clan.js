// Vista Clan: el bot no automatiza funciones sociales (clan, guerras, foro ni
// rankings). Se explica con claridad y se enlaza al sitio oficial; no se simula
// ni se inventa actividad.

import { badge, icon } from '../ui.js';

const OFFICIAL_SITE = 'https://mybrute.eternaltwin.org';

export function createClanView(_ctx) {
  const el = document.getElementById('tab-clan');
  let initialized = false;

  function init() {
    el.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h2>Clan y guerras</h2>
            <p class="muted small">Función del juego no automatizada por La Bruta.</p>
          </div>
          ${badge('No soportada', 'neutral', 'info')}
        </div>
        <div class="empty-state-rich">
          <span class="stat-icon tone-violet">${icon('accounts', 22)}</span>
          <p>El bot no entra en clanes, foros ni guerras de clan.</p>
          <p class="muted small">Estas funciones son sociales y de alto riesgo de moderación: requieren interacción pública entre jugadores y no aportan al progreso automático de tus brutos. Se gestionan en el sitio oficial.</p>
        </div>
        <div class="action-row center-row u-mt-12">
          <a class="btn btn-primary" href="${OFFICIAL_SITE}" target="_blank" rel="noopener noreferrer">${icon('globe', 16)}<span>Abrir el sitio oficial</span></a>
          <button type="button" class="btn btn-secondary" data-goto="brutes">${icon('brute', 16)}<span>Ir a Brutos</span></button>
        </div>
      </div>
      <div class="card">
        <div class="card-head">
          <div><h2>Qué cubre y qué no cubre el bot</h2><p class="muted small">El detalle completo está en <code>docs/game-feature-map.md</code>.</p></div>
        </div>
        <div class="table-wrap">
          <table class="table data-table">
            <thead><tr><th>Función del juego</th><th>Estado</th><th>Motivo</th></tr></thead>
            <tbody>
              <tr><td>Clan, foro y guerras de clan</td><td>${badge('No', 'neutral')}</td><td class="muted small">Función social; alto riesgo de moderación y sin valor para la automatización.</td></tr>
              <tr><td>Ranking del juego</td><td>${badge('No', 'neutral')}</td><td class="muted small">Lectura pública en el sitio; no se raspa para no ampliar la superficie de interacción.</td></tr>
              <tr><td>Logros y eventos temporales</td><td>${badge('No', 'neutral')}</td><td class="muted small">Sin selectores verificados ni efecto directo sobre los combates diarios.</td></tr>
              <tr><td>Torneo diario</td><td>${badge('Parcial', 'warning')}</td><td class="muted small">El bot inscribe en la celda si aparece el aviso; consulta el resumen en <button type="button" class="link-btn" data-goto="tournaments">Torneos</button>.</td></tr>
              <tr><td>Inventario, armería y destino</td><td>${badge('Parcial', 'warning')}</td><td class="muted small">El build (armas, habilidades, mascotas y stats) se lee de la celda y se muestra en la ficha del bruto.</td></tr>
            </tbody>
          </table>
        </div>
      </div>`;

    el.addEventListener('click', (event) => {
      const goto = event.target.closest('[data-goto]');
      if (goto) _ctx.navigate(goto.getAttribute('data-goto'));
    });
    initialized = true;
  }

  return {
    show() {
      if (!initialized) init();
    },
  };
}
