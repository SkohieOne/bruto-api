// Servidor local que imita el frontend de My Brute (EternalTwin) para tests.
// Renderiza páginas mínimas con los mismos marcadores que usa el bot y expone
// la API que el frontend oficial llama (fight, level-up-choices, level-up, tournament).
// También sirve de webhook (/hooks) y de decisor de level-up (/decision).

import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.resolve(HELPERS_DIR, '..', 'fixtures');

export function loadFixture(name) {
  return readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

export function loadFixtureJson(name) {
  return JSON.parse(loadFixture(name));
}

const SHARED_SCRIPT = `
function showAlert(msg) {
  var el = document.getElementById('alert');
  if (el) { el.textContent = msg; el.style.display = 'block'; }
}
function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
function domLabel(c) {
  if (c.type === 'stats') {
    var t = '+' + c.stat1Value + ' in\\n' + cap(c.stat1);
    if (c.stat2) { t += '\\n+' + c.stat2Value + ' in\\n' + cap(c.stat2); }
    return t;
  }
  if (c.type === 'weapon') { return 'New weapon :\\n' + cap(c.weapon); }
  if (c.type === 'skill') { return 'New skill :\\n' + cap(c.skill); }
  if (c.type === 'pet') { return 'New pet :\\n' + cap(c.pet); }
  return 'Unknown';
}
function openLevelUp(brute) {
  history.pushState({}, '', '/' + brute + '/level-up');
  renderLevelUp(brute);
}
function renderLevelUp(brute) {
  var main = document.getElementById('lu');
  if (!main) {
    document.body.innerHTML = '<header><button><img src="/images/gold.png" alt="gold"></button></header>' +
      '<main id="lu"><h1>New level for ' + brute + ' !</h1>' +
      '<p>' + brute + ' reached level 2 ! Choose one of the following bonuses :</p>' +
      '<div id="options">Cargando...</div></main>' +
      '<div role="alert" id="alert" style="display:none"></div>';
    main = document.getElementById('lu');
  }
  fetch('/api/brute/' + brute + '/level-up-choices').then(function (r) { return r.json(); }).then(function (data) {
    var wrap = document.getElementById('options');
    wrap.innerHTML = '';
    data.choices.forEach(function (c) {
      var opt = document.createElement('div');
      var text = document.createElement('div');
      text.innerText = domLabel(c);
      opt.appendChild(text);
      if (c.valid !== false) { /* el mock conserva valid solo para simular opciones maxeadas */
        var btn = document.createElement('div');
        btn.textContent = 'Validate';
        btn.style.width = '100px';
        btn.style.height = '40px';
        btn.style.cursor = 'pointer';
        btn.style.backgroundImage = "url('/images/level-up/button.png')";
        btn.addEventListener('click', function () { validateChoice(brute, c.id); });
        opt.appendChild(btn);
      }
      wrap.appendChild(opt);
    });
  });
}
function validateChoice(brute, choiceId) {
  fetch('/api/brute/' + brute + '/level-up', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ choiceId: choiceId })
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (data) {
      return { ok: r.ok, status: r.status, data: data };
    });
  }).then(function (res) {
    if (res.ok) {
      history.pushState({}, '', '/' + brute + '/cell');
    } else {
      showAlert((res.data && res.data.message) || ('HTTP ' + res.status));
    }
  }).catch(function (err) { showAlert(String(err)); });
}
function registerTournament(brute) {
  fetch('/api/tournament/' + brute + '/register', { method: 'PATCH' }).then(function (r) {
    if (r.ok) {
      var panel = document.getElementById('tournament');
      if (panel) { panel.innerHTML = '<p>Brute successfully registered.</p>'; }
    }
  });
}
function startFight(brute) {
  fetch('/api/fight', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ brute1: brute, brute2: 'opponent1' })
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (data) {
      return { ok: r.ok, status: r.status, data: data };
    });
  }).then(function (res) {
    if (res.ok && res.data && res.data.id) {
      history.pushState({}, '', '/' + brute + '/fight/' + res.data.id);
    } else if (!res.ok) {
      showAlert((res.data && res.data.message) || ('HTTP ' + res.status));
    }
  }).catch(function (err) { showAlert(String(err)); });
}
`;

function page(title, body, extraScript = '') {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<div role="alert" id="alert" style="display:none"></div><script>${SHARED_SCRIPT}${extraScript}</script></body></html>`;
}

const HEADER_OK = '<header><button><img src="/images/gold.png" alt="gold"></button></header>';

function hasMockSession(req) {
  return /(?:^|;\s*)mock_session=1(?:;|$)/.test(String(req.headers.cookie || ''));
}

/** Portada con botón de login en posición fija (para el login guiado por capturas). */
function loginLanding() {
  return page(
    'login',
    '<header><button style="position:absolute;left:24px;top:18px;width:110px;height:40px;font-size:16px" onclick="window.location.href=\'/login\'">Log in</button></header><main><h1>Welcome</h1></main>',
  );
}

/** Formulario de login con posiciones fijas en un viewport de 1366x900. */
function loginFormPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title><style>body{margin:0;font-family:sans-serif}input,button{position:absolute;box-sizing:border-box}#err{position:absolute;left:60px;top:350px;color:#b00}</style></head><body><main><h1 style="position:absolute;left:40px;top:40px">Sign in</h1><input id="username" autocomplete="username" placeholder="Username" style="left:60px;top:150px;width:320px;height:44px;font-size:18px"><input id="password" type="password" autocomplete="current-password" placeholder="Password" style="left:60px;top:220px;width:320px;height:44px;font-size:18px"><button id="signin" type="button" style="left:60px;top:290px;width:120px;height:40px;font-size:16px">Sign in</button><p id="err"></p></main><script>document.getElementById('signin').addEventListener('click', function () { var u = document.getElementById('username').value; var p = document.getElementById('password').value; if (!u || !p) { document.getElementById('err').textContent = 'Missing credentials'; return; } fetch('/api/mock-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: u, pass: p }) }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; }); }).then(function (res) { if (res.ok && res.data && res.data.ok) { window.location.href = '/'; return; } if (res.data && res.data.challenge === 'captcha') { document.querySelector('main').innerHTML = '<h1>Verificación</h1><iframe title="Captcha" src="/captcha-frame"></iframe>'; return; } if (res.data && res.data.challenge === '2fa') { document.querySelector('main').innerHTML = '<h1>Two-factor verification required</h1><input autocomplete="one-time-code" placeholder="Verification code"><p>Enter the verification code from your authenticator app</p>'; return; } if (res.data && res.data.blocked) { document.getElementById('err').textContent = 'Account blocked'; return; } document.getElementById('err').textContent = 'Invalid credentials'; }); });</script></body></html>`;
}

function authPage(mode) {
  if (mode === 'expired') {
    return page('login', '<header><button>Log in</button></header><main><h1>Welcome</h1></main>');
  }
  if (mode === 'challenge') {
    return page('login', '<header><button>Log in</button></header><div>Captcha verification required</div>');
  }
  return page('home', `${HEADER_OK}<main><h1>My Brute</h1></main>`);
}

/** Portada con sesión: botón de oro con aria-label de coste, nombre y Validate. */
function creationHomePage({ gold, nextSlotCost }) {
  const body =
    `<header><button id="gold-btn" aria-label="You need ${nextSlotCost} Gold to create a new Brute."><img src="/images/gold.png" alt="gold">${gold}</button></header>` +
    '<main><h1>My Brute</h1><p>Choose a name</p>' +
    '<input id="brute-name" type="text" placeholder="Choose a name" autocomplete="off">' +
    '<button type="button" id="lock-appearance" aria-label="Lock appearance">Lock appearance</button>' +
    '<div id="validate-btn" role="button" style="display:inline-block;cursor:pointer;padding:6px 12px" onclick="createBrute()">Validate</div>' +
    '</main>';
  const script = `
function createBrute() {
  var input = document.getElementById('brute-name');
  var name = (input.value || '').trim();
  if (!/^[A-Za-z0-9_-]*$/.test(name) || name.length < 3 || name.length > 16) { showAlert('Invalid name'); return; }
  fetch('/api/brute/' + encodeURIComponent(name) + '/available')
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (ok) {
      if (ok === false) { showAlert('This name is not available'); return; }
      fetch('/api/brute', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name, user: 'mock-user', gender: 'female', body: '0', colors: '0', master: null, eventId: null })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) { return { ok: r.ok, status: r.status, data: data }; });
      }).then(function (res) {
        if (res.ok) { window.location.href = '/' + encodeURIComponent(name) + '/cell'; }
        else { showAlert((res.data && res.data.message) || ('HTTP ' + res.status)); }
      }).catch(function (err) { showAlert(String(err)); });
    })
    .catch(function (err) { showAlert(String(err)); });
}
`;
  return page('home', body, script);
}

function hallPage(names) {
  const cards = names
    .map(
      (name) =>
        `<div class="card" data-name="${name}" style="width:140px;height:100px;cursor:pointer;background-image:url('/images/brute-bg.webp')" onclick="window.location.href='/${name}/cell'">${name}<br>Level 1</div>`,
    )
    .join('\n');
  return page('hall', `${HEADER_OK}<main><h1>Hall</h1>${cards}</main>`);
}

function fightsHtml(brute) {
  if (brute.hideFightsText) return '';
  const left = brute.fightsLeft ?? 0;
  let html = left === 1 ? '<p>You have one fight left today.</p>' : `<p>You have ${left} fights left today.</p>`;
  if (left <= 0) html += '<p>Your Brute is resting. New fights will be available tomorrow.</p>';
  return html;
}

function tournamentHtml(brute) {
  if (brute.tournament === 'registered') {
    return '<div id="tournament"><p>Brute successfully registered.</p></div>';
  }
  if (brute.tournament === 'unavailable') {
    return '<div id="tournament"><p>No tournament available right now.</p></div>';
  }
  return (
    '<div id="tournament"><p>You can register your Brute for the next tournament.</p>' +
    `<div id="tbtn" style="width:60px;height:40px;cursor:pointer;background-image:url('/images/cell/tournament.webp')" onclick="registerTournament('${brute.name}')"></div></div>`
  );
}

function cellPage(name, brute, baseBuild = {}, tournamentPromptDelayMs = 0) {
  const levelUp = brute.levelUpPending ? `<button onclick="openLevelUp('${name}')">Level up!</button>` : fightsHtml(brute);
  const rank = Number.isInteger(brute.rank) ? brute.rank : 11;
  const ascensions = Number.isInteger(brute.ascensions) ? brute.ascensions : 0;
  // El perfil DOM solo se pinta si el test lo declara (brute.profile); así los tests
  // que dependen del build pasivo de for-hook conservan su escenario.
  const profile = brute.profile ?? null;
  const stat = (key, value) => `<span data-stat="${key}" data-value="${value}">${value}</span>`;
  const statsHtml = profile ? ['hp', 'strength', 'agility', 'speed'].map((key) => stat(key, Number(profile[key] ?? 0))).join('') : '';
  const items = (attr, list) => (Array.isArray(list) ? list : []).map((item) => `<span ${attr}="${item}">${item}</span>`).join('');
  const visual = brute.hideVisual
    ? '<div class="no-visual">Visual no disponible</div>'
    : `<div data-mb-brute-visual role="img" aria-label="${name}" style="width:120px;height:120px;border-radius:12px;background:linear-gradient(135deg,#5b7cfa,#34d399)"></div>`;
  const tournament = tournamentHtml({ ...brute, name });
  // Simula la hidratación de la SPA: el aviso y el botón aparecen tras un retardo.
  const tournamentBlock = tournamentPromptDelayMs > 0
    ? `<div id="tournament-slot"></div><script>setTimeout(function(){var s=document.getElementById('tournament-slot');if(s)s.innerHTML=${JSON.stringify(tournament)};},${Number(tournamentPromptDelayMs)});</script>`
    : tournament;
  const body =
    `${HEADER_OK}<main><h1>${name}</h1><p>Level ${brute.level}</p><p>Rank ${rank}</p><span data-ascensions="${ascensions}"></span>${levelUp}` +
    `<a href="/${name}/arena">Arena</a>${tournamentBlock}` +
    `<section class="brute-dom">${visual}${statsHtml}${profile ? items('data-weapon', profile.weapons) + items('data-skill', profile.skills) + items('data-pet', profile.pets) : ''}</section></main>`;
  return page('cell', body, `fetch('/api/brute/${name}/for-hook').catch(function () {});`);
}

function destinyPage(name, brute) {
  const entries = Array.isArray(brute.fate) ? brute.fate : [];
  const body =
    `${HEADER_OK}<main><h1>${name}</h1>` +
    (entries.length > 0
      ? `<ul>${entries.map((entry) => `<li><aside><div><h6>Level ${entry.level}</h6><span>${entry.verb}</span><h6>${entry.name}</h6></div></aside></li>`).join('')}</ul>`
      : '<p>No destiny entries.</p>') +
    `</main>`;
  return page(`destiny-${name}`, body);
}

function tournamentHistoryPage(name, brute) {
  const lines = Array.isArray(brute.history) ? brute.history : [];
  const rows = Array.isArray(brute.historyRows) ? brute.historyRows : null;
  let content;
  if (rows) {
    content =
      rows.length > 0
        ? `<table class="MuiTable-root"><thead><tr><th>Date</th><th>Tournament</th><th>Result</th></tr></thead><tbody>${rows
            .map(
              (row) =>
                `<tr><th scope="row">${row.dateLabel}</th><td><a href="${row.href}">${row.label}</a></td><td>${row.result}</td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<p>No tournaments played yet.</p>';
  } else {
    content =
      lines.length > 0
        ? `<ul class="tournament-history">${lines.map((line) => `<li>${line}</li>`).join('')}</ul>`
        : '<p>No tournaments played yet.</p>';
  }
  const body = `${HEADER_OK}<main><h1>Tournaments</h1>${content}</main>`;
  return page(`tournaments-${name}`, body);
}

function arenaPage(name) {
  const cards = [1, 2]
    .map(
      (n) =>
        `<div class="opp" style="width:140px;height:100px;cursor:pointer;background-image:url('/images/brute-bg.webp')" onclick="startFight('${name}')">opponent${n}<br>Level 1</div>`,
    )
    .join('\n');
  return page('arena', `${HEADER_OK}<main><h1>Arena</h1>${cards}</main>`);
}

function fightPage(idJson, animationMs) {
  const body =
    `${HEADER_OK}<main><h1>Fight</h1><p id="fight-loading">Loading fight…</p>` +
    '<div id="fight-stage" style="width:500px;height:300px;margin:12px auto"><canvas id="fight-canvas" width="500" height="300" style="width:500px;height:300px;display:block;background:#87b5d6"></canvas></div>' +
    '<div id="fight-controls" style="text-align:center"><button id="fight-pause" aria-label="Pause" type="button">Pause</button><button id="fight-speed" aria-label="x1" type="button">x1</button></div>' +
    '</main>';
  const script = `
(function () {
  fetch('/api/fight/' + encodeURIComponent(${idJson})).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
    var p = document.getElementById('fight-loading');
    if (p) p.textContent = data && data.id ? 'Fight loaded' : 'Fight unavailable';
    if (!data || !data.id) return;
    startFightRender(data);
  }).catch(function () {});
  function startFightRender(data) {
    var canvas = document.getElementById('fight-canvas');
    var pauseBtn = document.getElementById('fight-pause');
    if (!canvas || !pauseBtn) return;
    var g = canvas.getContext('2d');
    var steps = [];
    try { steps = JSON.parse(data.steps || '[]'); } catch (e) { steps = []; }
    var durationMs = ${Number(animationMs) || 2200};
    var ended = false;
    var t0 = performance.now();
    var replayTimer = 0;
    function draw(now) {
      var t = Math.min(1, Math.max(0, (now - t0) / durationMs));
      g.fillStyle = '#87b5d6'; g.fillRect(0, 0, 500, 300);
      g.fillStyle = '#6aa84f'; g.fillRect(0, 220, 500, 80);
      g.fillStyle = '#f4d35e'; g.fillRect(20, 20, 180, 16); g.fillRect(300, 20, 180, 16);
      g.fillStyle = '#2f3e9e'; g.fillRect(22, 22, 176 * (1 - t * 0.65), 12);
      g.fillStyle = '#9e2f2f'; g.fillRect(302, 22, 176 * (1 - t * 0.95), 12);
      var lx = 100 + Math.abs(Math.sin(t * Math.PI * 3)) * 70;
      var rx = 400 - Math.abs(Math.cos(t * Math.PI * 3)) * 70;
      g.fillStyle = '#1d4ed8'; g.fillRect(lx - 24, 150, 48, 78); g.beginPath(); g.arc(lx, 138, 24, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#dc2626'; g.fillRect(rx - 24, 150, 48, 78); g.beginPath(); g.arc(rx, 138, 24, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#ffffff'; g.font = 'bold 16px sans-serif';
      g.fillText('Paso ' + Math.floor(t * Math.max(1, steps.length)) + ' / ' + steps.length, 195, 292);
      if (t < 1 && !ended) requestAnimationFrame(draw);
    }
    function run() {
      ended = false;
      t0 = performance.now();
      pauseBtn.setAttribute('aria-label', 'Pause');
      pauseBtn.textContent = 'Pause';
      requestAnimationFrame(draw);
      window.clearTimeout(replayTimer);
      replayTimer = window.setTimeout(function () {
        ended = true;
        pauseBtn.setAttribute('aria-label', 'Replay');
        pauseBtn.textContent = 'Replay';
      }, durationMs + 120);
    }
    pauseBtn.addEventListener('click', function () { if (ended) run(); });
    run();
  }
})();`;
  return page('fight', body, script);
}

function levelUpPage(name) {
  return page(
    'level-up',
    `${HEADER_OK}<main id="lu"><h1>New level for ${name} !</h1><p>${name} reached level 2 ! Choose one of the following bonuses :</p><div id="options">Cargando...</div></main>`,
    `renderLevelUp(${JSON.stringify(name)});`,
  );
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
    req.on('error', () => resolve(undefined));
  });
}

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
  res.end(html);
}

/** Genera una respuesta tipo GET /api/fight/:id con pasos compatibles con el formato Zenoo. */
function buildMockFight(id, bruteName, opponentName, outcome = 'win', date = new Date().toISOString()) {
  const win = outcome !== 'loss';
  const steps = [
    { a: 2, f: 0 },
    { a: 2, f: 1 },
    { a: 15, f: 0 },
    { a: 18, f: 0, w: '0' },
    { a: 9, f: 0, t: 1, d: 12, w: '0', c: 0 },
    { a: 19, f: 1, t: 0, w: '1' },
    { a: 9, f: 1, t: 0, d: 9, w: '1', c: 1 },
    { a: 9, f: 0, t: 1, d: 18, w: '0', c: 1 },
    { a: 6, f: 1, h: 5 },
    { a: 15, f: win ? 0 : 1 },
    win ? { a: 9, f: 0, t: 1, d: 85, w: '0', c: 0 } : { a: 9, f: 1, t: 0, d: 111, w: '1', c: 0 },
    { a: 24, f: win ? 1 : 0 },
    { a: 26, w: win ? 0 : 1 },
  ];
  const fighters = [
    { id: 0, index: 0, team: 'L', name: bruteName, type: 'brute', level: 3, maxHp: 120, hp: 120, weapons: ['0'], skills: ['1'] },
    { id: 1, index: 1, team: 'R', name: opponentName, type: 'brute', level: 3, maxHp: 110, hp: 110, weapons: ['1'], skills: [] },
  ];
  return {
    id,
    date,
    brute1Id: '0',
    brute2Id: '1',
    winnerId: String(win ? 0 : 1),
    loserId: String(win ? 1 : 0),
    winner: String(win ? 0 : 1),
    loser: String(win ? 0 : 1),
    steps: JSON.stringify(steps),
    fighters: JSON.stringify(fighters),
    modifiers: [],
    background: 'plaine',
  };
}

/**
 * startMockSite({ auth, brutes, levelUpChoices, unlockFights, fightResult,
 *   fightResponseShape, levelUpFailStatus, hookFailures, hookStatus, decisionResponder })
 * brutes: { nombre: { level, xp, fightsLeft, levelUpPending, tournament, hideFightsText, promoteAfterFights } }
 */
export async function startMockSite(options = {}) {
  const state = {
    auth: options.auth ?? 'ok',
    brutes: structuredClone(options.brutes ?? {}),
    levelUpChoices: structuredClone(options.levelUpChoices ?? loadFixtureJson('level-up-choices.json').choices),
    bruteBuilds: structuredClone(options.bruteBuilds ?? {}),
    defaultBuild: structuredClone(options.defaultBuild ?? loadFixtureJson('brute-build.json')),
    unlockFights: options.unlockFights ?? 1,
    tournamentPromptDelayMs: options.tournamentPromptDelayMs ?? 0,
    cellLoads: {},
    fightResult: { xpWon: 4, victories: 1, losses: 0, ...(options.fightResult ?? {}) },
    fightResponseShape: options.fightResponseShape ?? 'normal',
    // Repetición simulada: null = generar una por combate; objeto = usarla tal cual
    // (con su id parcheado); 'missing' = GET /api/fight/:id responde 404.
    fightDetail: options.fightDetail ?? null,
    // Render de la pelea simulada para el worker de grabación: duración de la
    // animación en ms y modo roto (sin canvas) para probar el fallo.
    fightAnimationMs: options.fightAnimationMs ?? 2200,
    fightRenderBroken: options.fightRenderBroken ?? false,
    fightDetails: {},
    levelUpFailStatus: options.levelUpFailStatus ?? null,
    hookFailures: options.hookFailures ?? 0,
    hookStatus: options.hookStatus ?? 204,
    decisionResponder:
      options.decisionResponder ?? (() => ({ status: 500, body: { message: 'decision webhook sin configurar en el test' } })),
    // Cuenta del juego: oro, límite de brutos (slots), nombres ocupados y errores simulables.
    user: { gold: options.gold ?? 0, bruteLimit: options.bruteLimit ?? 3 },
    takenNames: [...(options.takenNames ?? [])],
    creationFailStatus: options.creationFailStatus ?? null,
    creationFailMessage: options.creationFailMessage ?? null,
    creationUnauthorized: options.creationUnauthorized ?? false,
    // Login con credenciales: 'any' (cualquier usuario/contraseña no vacíos),
    // 'invalid' | 'challenge' | '2fa' | 'blocked' | 'ok' (exige loginUser/loginPass).
    loginBehavior: options.loginBehavior ?? 'any',
    loginUser: options.loginUser ?? null,
    loginPass: options.loginPass ?? null,
  };
  const recorded = { requests: [], webhooks: [], decisions: [], hookAttempts: 0, fightCount: 0, logins: 0, creations: 0 };

  function slotCost() {
    const count = Object.keys(state.brutes).length;
    if (count < state.user.bruteLimit) return 0;
    return Math.round(500 + Math.max(count - 3, 0) * 500 * (1 / 3));
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
    if (pathname !== '/hooks') recorded.requests.push({ method, path: pathname, body, headers: req.headers });

    // --- Webhook receptor y decisor de level-up ---
    if (pathname === '/hooks' && method === 'POST') {
      recorded.hookAttempts += 1;
      if (state.hookFailures > 0) {
        state.hookFailures -= 1;
        return sendJson(res, 500, { message: 'fallo simulado' });
      }
      recorded.webhooks.push(body);
      if (state.hookStatus === 204) {
        res.writeHead(204);
        return res.end();
      }
      return sendJson(res, state.hookStatus, { ok: true });
    }
    if (pathname === '/decision' && method === 'POST') {
      recorded.decisions.push({ body, headers: req.headers });
      const response = await state.decisionResponder(body, req);
      if (response && typeof response.status === 'number') {
        return sendJson(res, response.status, response.body ?? {});
      }
      return sendJson(res, 200, response ?? {});
    }

    // --- Login simulado (cookie de sesión del sitio) ---
    if (pathname === '/api/mock-login' && method === 'POST') {
      const payload = body ?? {};
      const hasCreds =
        typeof payload.user === 'string' && payload.user.length > 0 && typeof payload.pass === 'string' && payload.pass.length > 0;
      if (hasCreds) recorded.logins += 1;
      const behavior = state.loginBehavior;
      if (behavior === 'challenge') return sendJson(res, 200, { ok: false, challenge: 'captcha' });
      if (behavior === '2fa') return sendJson(res, 200, { ok: false, challenge: '2fa' });
      if (behavior === 'blocked') return sendJson(res, 200, { ok: false, blocked: true });
      const expectedOk =
        hasCreds &&
        behavior !== 'invalid' &&
        (state.loginUser === null || payload.user === state.loginUser) &&
        (state.loginPass === null || payload.pass === state.loginPass);
      if (expectedOk) {
        // Tras un login correcto el sitio vuelve a aceptar la cookie de sesión.
        if (state.auth === 'expired' || state.auth === 'blocked' || state.auth === 'challenge') state.auth = 'login';
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'mock_session=1; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax',
          'Content-Length': Buffer.byteLength('{"ok":true}'),
        });
        return res.end('{"ok":true}');
      }
      return sendJson(res, 401, { message: 'Invalid credentials' });
    }

    // --- API ---
    const fightDetailMatch = /^\/api\/fight\/([^/]+)\/?$/.exec(pathname);
    if (fightDetailMatch && method === 'GET') {
      if (state.fightDetail === 'missing') return sendJson(res, 404, { message: 'Fight not found' });
      const id = fightDetailMatch[1];
      const stored = state.fightDetails[id];
      const detail =
        state.fightDetail && typeof state.fightDetail === 'object'
          ? { ...state.fightDetail, id }
          : (stored ?? buildMockFight(id, state.lastFightActors?.brute1 ?? 'brute', state.lastFightActors?.brute2 ?? 'opponent1', 'win'));
      return sendJson(res, 200, detail);
    }
    if (pathname === '/api/fight' && (method === 'PATCH' || method === 'POST')) {
      const payload = body ?? {};
      const brute = state.brutes[payload.brute1];
      if (!brute) return sendJson(res, 400, { message: 'Unknown brute' });
      brute.fightsLeft = Math.max(0, brute.fightsLeft - 1);
      brute.fightsDone = (brute.fightsDone ?? 0) + 1;
      recorded.fightCount += 1;
      const fightId = `fight-${recorded.fightCount}`;
      const opponent = typeof payload.brute2 === 'string' && payload.brute2.length > 0 ? payload.brute2 : 'opponent1';
      const outcome = (state.fightResult.victories ?? 1) > 0 ? 'win' : 'loss';
      state.lastFightActors = { brute1: String(payload.brute1), brute2: opponent };
      state.fightDetails[fightId] = buildMockFight(fightId, String(payload.brute1), opponent, outcome, new Date().toISOString());
      let response;
      if (state.fightResponseShape === 'unknown') {
        // Respuesta incompleta a propósito: el bot no debe inventar marcador ni fightsLeft.
        response = { id: fightId, xpWon: state.fightResult.xpWon, victories: state.fightResult.victories };
      } else {
        response = { id: fightId, ...state.fightResult, fightsLeft: brute.fightsLeft };
      }
      if (brute.promoteAfterFights !== undefined && brute.fightsDone === brute.promoteAfterFights) {
        brute.levelUpPending = true;
      }
      return sendJson(res, 200, response);
    }

    // Disponibilidad de nombre y creación de bruto (PUT /api/brute).
    const availableMatch = /^\/api\/brute\/([^/]+)\/available\/?$/.exec(pathname);
    if (availableMatch && method === 'GET') {
      const wanted = availableMatch[1].toLowerCase();
      const taken =
        state.takenNames.some((candidate) => candidate.toLowerCase() === wanted) ||
        Object.keys(state.brutes).some((candidate) => candidate.toLowerCase() === wanted);
      return sendJson(res, 200, !taken);
    }

    if (pathname === '/api/brute' && method === 'PUT') {
      if (state.creationUnauthorized) return sendJson(res, 401, { message: 'Unauthorized' });
      const payload = body ?? {};
      const name = typeof payload.name === 'string' ? payload.name : '';
      if (!/^[A-Za-z0-9_-]{3,16}$/.test(name)) {
        return sendJson(res, 501, { message: 'Invalid name' });
      }
      if (state.creationFailStatus) {
        return sendJson(res, state.creationFailStatus, { message: state.creationFailMessage ?? 'Invalid creation parameters' });
      }
      const lower = name.toLowerCase();
      if (
        state.takenNames.some((candidate) => candidate.toLowerCase() === lower) ||
        Object.keys(state.brutes).some((candidate) => candidate.toLowerCase() === lower)
      ) {
        return sendJson(res, 409, { message: 'This name is already taken' });
      }
      const count = Object.keys(state.brutes).length;
      const cost = slotCost();
      if (count >= state.user.bruteLimit && state.user.gold < cost) {
        return sendJson(res, 409, { message: `You need ${cost} gold to create a new brute` });
      }
      let goldLost = 0;
      if (count >= state.user.bruteLimit) {
        goldLost = cost;
        state.user.gold -= cost;
        state.user.bruteLimit += 1;
      }
      state.brutes[name] = { level: 1, xp: 0, fightsLeft: 3, levelUpPending: false, tournament: 'none' };
      recorded.creations += 1;
      return sendJson(res, 200, {
        brute: { id: `brute-${name}`, name, level: 1, xp: 0 },
        goldLost,
        newLimit: state.user.bruteLimit,
      });
    }

    // Build del bruto (la celda real lo pide a brute.eternaltwin.org; aquí mismo origen).
    const forHookMatch = /^\/api\/brute\/([^/]+)\/for-hook\/?$/.exec(pathname);
    if (forHookMatch && method === 'GET') {
      const build = state.bruteBuilds[forHookMatch[1]] ?? state.defaultBuild;
      return sendJson(res, 200, { name: forHookMatch[1], ...build });
    }

    const levelUpChoicesMatch = /^\/api\/brute\/([^/]+)\/level-up-choices\/?$/.exec(pathname);
    if (levelUpChoicesMatch && method === 'GET') {
      return sendJson(res, 200, { choices: state.levelUpChoices });
    }

    const levelUpMatch = /^\/api\/brute\/([^/]+)\/level-up\/?$/.exec(pathname);
    if (levelUpMatch && method === 'PATCH') {
      const name = levelUpMatch[1];
      const brute = state.brutes[name];
      if (state.levelUpFailStatus) {
        return sendJson(res, state.levelUpFailStatus, { message: 'Choice is no longer available' });
      }
      const choice = state.levelUpChoices.find((candidate) => candidate.id === (body ?? {}).choiceId);
      if (!brute) return sendJson(res, 404, { message: 'Unknown brute' });
      if (!choice) return sendJson(res, 400, { message: 'Invalid choice' });
      brute.level += 1;
      brute.xp = (brute.xp ?? 0) + 5;
      brute.levelUpPending = false;
      brute.fightsLeft = (brute.fightsLeft ?? 0) + state.unlockFights;
      return sendJson(res, 200, { id: name, name, level: brute.level, xp: brute.xp, fightsLeft: brute.fightsLeft });
    }

    const tournamentMatch = /^\/api\/tournament\/([^/]+)\/register\/?$/.exec(pathname);
    if (tournamentMatch && method === 'PATCH') {
      const brute = state.brutes[tournamentMatch[1]];
      if (!brute) return sendJson(res, 404, { message: 'Unknown brute' });
      brute.tournament = 'registered';
      return sendJson(res, 200, { ok: true });
    }

    // --- Páginas ---
    if (method === 'GET') {
      if (pathname === '/' && (state.auth === 'login' || state.auth === 'expired')) {
        const authed = state.auth === 'login' && hasMockSession(req);
        return sendHtml(res, 200, authed ? creationHomePage({ gold: state.user.gold, nextSlotCost: slotCost() }) : loginLanding());
      }
      if (pathname === '/login' && ['login', 'expired', 'blocked', 'challenge'].includes(state.auth)) {
        return sendHtml(res, 200, loginFormPage());
      }
      if (pathname === '/') {
        if (state.auth === 'challenge') return sendHtml(res, 200, authPage(state.auth));
        return sendHtml(res, 200, creationHomePage({ gold: state.user.gold, nextSlotCost: slotCost() }));
      }
      if (pathname === '/hall') {
        const authed = state.auth === 'login' && hasMockSession(req);
        if ((state.auth === 'login' || state.auth === 'expired') && !authed) return sendHtml(res, 200, loginLanding());
        return sendHtml(res, 200, hallPage(Object.keys(state.brutes)));
      }
      const cellMatch = /^\/([^/]+)\/cell\/?$/.exec(pathname);
      if (cellMatch) {
        const brute = state.brutes[cellMatch[1]];
        if (!brute) return sendHtml(res, 404, page('404', '<main>Brute not found</main>'));
        state.cellLoads[cellMatch[1]] = (state.cellLoads[cellMatch[1]] ?? 0) + 1;
        // Solo las recargas (p. ej. la vuelta desde /destiny) simulan la demora de la SPA.
        const delay = state.cellLoads[cellMatch[1]] > 1 ? state.tournamentPromptDelayMs : 0;
        return sendHtml(res, 200, cellPage(cellMatch[1], brute, state.bruteBuilds[cellMatch[1]] ?? state.defaultBuild, delay));
      }
      const destinyMatch = /^\/([^/]+)\/destiny\/?$/.exec(pathname);
      if (destinyMatch) {
        const brute = state.brutes[destinyMatch[1]];
        if (!brute) return sendHtml(res, 404, page('404', '<main>Brute not found</main>'));
        return sendHtml(res, 200, destinyPage(destinyMatch[1], brute));
      }
      const historyMatch = /^\/([^/]+)\/tournaments\/?$/.exec(pathname);
      if (historyMatch) {
        const brute = state.brutes[historyMatch[1]];
        if (!brute) return sendHtml(res, 404, page('404', '<main>Brute not found</main>'));
        return sendHtml(res, 200, tournamentHistoryPage(historyMatch[1], brute));
      }
      const arenaMatch = /^\/([^/]+)\/arena\/?$/.exec(pathname);
      if (arenaMatch) {
        const brute = state.brutes[arenaMatch[1]];
        if (!brute) return sendHtml(res, 404, page('404', '<main>Brute not found</main>'));
        if ((brute.fightsLeft ?? 0) <= 0) {
          res.writeHead(302, { Location: `/${arenaMatch[1]}/cell` });
          return res.end();
        }
        return sendHtml(res, 200, arenaPage(arenaMatch[1]));
      }
      const levelUpPageMatch = /^\/([^/]+)\/level-up\/?$/.exec(pathname);
      if (levelUpPageMatch) {
        if (!state.brutes[levelUpPageMatch[1]]) return sendHtml(res, 404, page('404', '<main>Brute not found</main>'));
        return sendHtml(res, 200, levelUpPage(levelUpPageMatch[1]));
      }
      const fightPageMatch = /^\/([^/]+)\/fight\/([^/]+)\/?$/.exec(pathname);
      if (fightPageMatch) {
        const id = JSON.stringify(fightPageMatch[2]);
        if (state.fightRenderBroken) {
          // Página sin canvas ni controles: simula un visor roto para el worker de grabación.
          return sendHtml(
            res,
            200,
            page(
              'fight',
              `${HEADER_OK}<main><h1>Fight</h1><p id="fight-loading">Loading fight…</p></main>`,
              `fetch('/api/fight/' + encodeURIComponent(${id})).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) { var p = document.getElementById('fight-loading'); if (p) p.textContent = data && data.id ? 'Fight loaded' : 'Fight unavailable'; }).catch(function () {});`,
            ),
          );
        }
        return sendHtml(res, 200, fightPage(id, state.fightAnimationMs));
      }
      return sendHtml(res, 404, page('404', '<main>Not found</main>'));
    }

    return sendJson(res, 405, { message: 'Method not allowed' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // El servidor de pruebas nunca debe mantener vivo el proceso del runner.
  server.unref();
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    state,
    recorded,
    async close() {
      // Cierra también sockets keep-alive para que el runner de tests no quede colgado.
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
