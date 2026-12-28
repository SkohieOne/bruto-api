// Visor de peleas: reproductor de vídeo propio con la grabación del render real
// del juego (data/fights/<id>/replay.webm). Incluye estados de carga, vacío,
// grabando y error; si no hay vídeo ofrece «Generar grabación» y «Ver en el sitio
// oficial». El resumen de turnos (texto) queda como alternativa plegable.

import { api } from './api.js';
import { turnSummaryHtml } from './turn-summary.js';
import { emptyState, esc, icon } from './ui.js';

const SPEEDS = [0.5, 1, 1.5, 2, 3, 4];
const POLL_MS = 1500;
const POLL_MAX_MS = 240000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function fmtTime(seconds) {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function resultLabel(outcome) {
  if (outcome === 'win') return { label: 'Victoria', tone: 'success' };
  if (outcome === 'loss') return { label: 'Derrota', tone: 'danger' };
  return { label: 'Resultado desconocido', tone: 'neutral' };
}

export function createFightViewer(container) {
  let onClose = null;
  let destroyed = false;
  let fightId = null;
  let data = null;
  let pollTimer = 0;
  let pollStartedAt = 0;
  let requestSeq = 0;
  let dom = null;
  let video = null;
  let scrubbing = false;
  let generating = false;
  let generateError = '';

  function clearPoll() {
    if (pollTimer) {
      window.clearTimeout(pollTimer);
      pollTimer = 0;
    }
  }

  function destroy() {
    destroyed = true;
    clearPoll();
    requestSeq += 1;
    if (video) {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // el elemento ya no existe
      }
    }
    video = null;
    dom = null;
    container.innerHTML = '';
    data = null;
    fightId = null;
  }

  function recordingOf(view) {
    return view?.recording || { status: 'none', error: null, attempts: 0, meta: null, videoUrl: null, posterUrl: null, downloadUrl: null };
  }

  function formatMeta() {
    const fight = data?.fight || {};
    const rec = recordingOf(data);
    const outcome = resultLabel(fight.outcome);
    const xp = typeof fight.xpWon === 'number' ? ` · +${fight.xpWon} XP` : '';
    const date = fight.date ? ` · ${new Date(fight.date).toLocaleString('es-ES')}` : '';
    const parts = [`${outcome.label}${xp}${date}`];
    if (rec.meta) {
      parts.push(
        `vídeo ${rec.meta.width}×${rec.meta.height} · ${fmtTime(rec.meta.durationMs / 1000)} · ${Math.max(1, Math.round(rec.meta.bytes / 1024))} KB`,
      );
    } else if (rec.status === 'pending') {
      parts.push('grabación en cola');
    } else if (rec.status === 'recording') {
      parts.push('grabando la pelea…');
    } else if (rec.status === 'failed') {
      parts.push('grabación fallida');
    } else {
      parts.push('sin grabación');
    }
    return parts.join(' · ');
  }

  function headerHtml() {
    const fight = data?.fight || {};
    const site = typeof data?.siteUrl === 'string' && /^https:\/\//.test(data.siteUrl) ? data.siteUrl : '';
    return `<div class="rv-head">
      <div class="rv-title">
        <h2>${esc(fight.brute || 'Bruto')} vs ${esc(fight.opponent || 'Rival')}</h2>
        <p class="muted small" data-rp-meta>${esc(formatMeta())}</p>
      </div>
      <div class="rv-head-actions">
        <a class="btn btn-secondary btn-sm" data-rp-site target="_blank" rel="noopener noreferrer"${site ? ` href="${esc(site)}"` : ' hidden'}>
          ${icon('globe', 14)}<span>Ver en el sitio oficial</span>
        </a>
        <button type="button" class="icon-btn" data-rp-close aria-label="Cerrar visor" title="Cerrar visor">${icon('close', 16)}</button>
      </div>
    </div>`;
  }

  function turnsHtml() {
    return turnSummaryHtml(data?.replay, data?.fight);
  }

  function generateButtonHtml(label) {
    return `<button type="button" class="btn btn-primary btn-sm" data-rp-generate${generating ? ' disabled' : ''}>${icon('video', 14)}<span>${esc(label)}</span></button>`;
  }

  function renderNoRecording() {
    const rec = recordingOf(data);
    const failed = rec.status === 'failed';
    const errorHtml = failed
      ? `<div class="rv-state rv-state-error" role="alert" data-rp-error>
          <strong>No se pudo generar la grabación.</strong>
          <p class="muted small">${esc(rec.error || 'La grabación falló sin detalle.')}</p>
          <p class="muted small">Puedes reintentarlo o ver la pelea en el sitio oficial.</p>
        </div>`
      : '';
    return `<div class="card rv">
      ${headerHtml()}
      ${errorHtml}
      <div class="rv-state" data-rp-empty>
        <p><strong>Este combate aún no tiene vídeo.</strong></p>
        <p class="muted small">La grabación abre la pelea ya terminada en el sitio oficial y guarda el render real del juego. No lanza combates nuevos ni gasta intentos.</p>
        <p class="muted small">Duración aproximada: la pelea completa (normalmente menos de un minuto).</p>
        ${generateError ? `<p class="rv-inline-error" role="alert">${esc(generateError)}</p>` : ''}
        <div class="action-row center-row">
          ${generateButtonHtml(failed ? 'Reintentar grabación' : 'Generar grabación')}
        </div>
      </div>
      ${turnsHtml()}
    </div>`;
  }

  function renderWorking() {
    const rec = recordingOf(data);
    const title = rec.status === 'pending' ? 'Grabación en cola…' : 'Grabando la pelea en el navegador…';
    const detail =
      rec.status === 'pending'
        ? 'Se grabara en cuanto el bot y otras grabaciones dejen libre el turno.'
        : 'Se está reproduciendo la pelea oficial y capturando su canvas. Suele tardar menos de un minuto.';
    const tookLong = pollStartedAt > 0 && Date.now() - pollStartedAt > POLL_MAX_MS;
    return `<div class="card rv">
      ${headerHtml()}
      <div class="rv-state" data-rp-working role="status" aria-live="polite">
        <span class="rv-spinner" aria-hidden="true"></span>
        <p><strong>${title}</strong></p>
        <p class="muted small">${tookLong ? 'Está tardando más de lo habitual. Puedes cerrar el visor y volver más tarde.' : detail}</p>
        ${generateError ? `<p class="rv-inline-error" role="alert">${esc(generateError)}</p>` : ''}
        ${tookLong ? `<div class="action-row center-row">${generateButtonHtml('Reintentar grabación')}</div>` : ''}
      </div>
      ${turnsHtml()}
    </div>`;
  }

  function renderPlayer() {
    const rec = recordingOf(data);
    const meta = rec.meta || {};
    const videoUrl = rec.videoUrl || `/api/fights/${encodeURIComponent(fightId)}/video`;
    const posterUrl = rec.posterUrl || '';
    const downloadUrl = rec.downloadUrl || `${videoUrl}?download=1`;
    return `<div class="card rv" data-rp>
      ${headerHtml()}
      <div class="rv-stage" data-rp-stage>
        <video class="rv-video" data-rp-video playsinline preload="metadata"${posterUrl ? ` poster="${esc(posterUrl)}"` : ''} aria-label="Vídeo de la pelea ${esc(data?.fight?.brute || '')} contra ${esc(data?.fight?.opponent || 'rival')}">
          <source src="${esc(videoUrl)}" type="video/webm" />
        </video>
        <div class="rv-overlay" data-rp-overlay hidden><span class="rv-spinner" aria-hidden="true"></span><span>Preparando el vídeo…</span></div>
      </div>
      <div class="rv-controls" data-rp-controls>
        <div class="rv-buttons">
          <button type="button" class="icon-btn rv-play" data-rp-play data-state="paused" aria-label="Reproducir vídeo" title="Reproducir">${icon('play', 16)}</button>
          <button type="button" class="icon-btn" data-rp-back aria-label="Fotograma anterior" title="Fotograma anterior">${icon('chevron-left', 16)}</button>
          <button type="button" class="icon-btn" data-rp-forward aria-label="Fotograma siguiente" title="Fotograma siguiente">${icon('chevron-right', 16)}</button>
        </div>
        <label class="rv-speed-wrap">
          <span class="muted small">Velocidad</span>
          <select class="input select rv-speed" data-rp-speed aria-label="Velocidad de reproducción">
            ${SPEEDS.map((value) => `<option value="${value}"${value === 1 ? ' selected' : ''}>${String(value).replace('.', ',')}×</option>`).join('')}
          </select>
        </label>
        <div class="rv-timeline-wrap">
          <span class="muted small rv-time" data-rp-time>0:00 / ${fmtTime((meta.durationMs || 0) / 1000)}</span>
          <input class="rv-timeline" data-rp-timeline type="range" min="0" max="1000" step="1" value="0" aria-label="Progreso del vídeo" />
        </div>
        <div class="rv-buttons">
          <button type="button" class="icon-btn" data-rp-fullscreen aria-label="Pantalla completa" title="Pantalla completa">${icon('maximize', 16)}</button>
          <a class="icon-btn" data-rp-download href="${esc(downloadUrl)}" download aria-label="Descargar grabación" title="Descargar grabación">${icon('download', 16)}</a>
        </div>
      </div>
      <p class="muted small rv-note" data-rp-note role="status" aria-live="polite">Vídeo grabado del render real del juego${meta.fps ? ` · ${meta.fps} fps` : ''}. Reproducción local desde el panel.</p>
      ${turnsHtml()}
    </div>`;
  }

  function render() {
    if (destroyed || !data) return;
    clearPoll();
    const rec = recordingOf(data);
    const prevVideo = video;
    if (prevVideo) {
      try {
        prevVideo.pause();
      } catch {
        // sin vídeo
      }
    }
    if (rec.status === 'ready' && rec.videoUrl) {
      container.innerHTML = renderPlayer();
      bindPlayer();
      return;
    }
    video = null;
    dom = null;
    if (rec.status === 'pending' || rec.status === 'recording') {
      container.innerHTML = renderWorking();
      bindCommon();
      schedulePoll();
      return;
    }
    container.innerHTML = renderNoRecording();
    bindCommon();
  }

  function bindCommon() {
    dom = { ...(dom || {}), ...collectDom() };
    const site = container.querySelector('[data-rp-site]');
    if (site && typeof data?.siteUrl === 'string' && /^https:\/\//.test(data.siteUrl)) site.href = data.siteUrl;
    container.querySelector('[data-rp-close]')?.addEventListener('click', () => onClose?.());
    const gen = container.querySelector('[data-rp-generate]');
    if (gen) gen.addEventListener('click', () => void requestRecording());
  }

  function collectDom() {
    const q = (name) => container.querySelector(`[data-rp-${name}]`);
    return {
      video: q('video'),
      stage: q('stage'),
      overlay: q('overlay'),
      play: q('play'),
      back: q('back'),
      forward: q('forward'),
      speed: q('speed'),
      timeline: q('timeline'),
      time: q('time'),
      fullscreen: q('fullscreen'),
      download: q('download'),
      note: q('note'),
      meta: q('meta'),
    };
  }

  function currentDuration() {
    const rec = recordingOf(data);
    const fromMeta = rec.meta?.durationMs ? rec.meta.durationMs / 1000 : 0;
    if (video && Number.isFinite(video.duration) && video.duration > 0) return video.duration;
    return fromMeta;
  }

  function setPlayState(state) {
    if (!dom?.play) return;
    dom.play.dataset.state = state;
    const label = state === 'playing' ? 'Pausar vídeo' : state === 'ended' ? 'Volver a reproducir' : 'Reproducir vídeo';
    dom.play.setAttribute('aria-label', label);
    dom.play.title = state === 'playing' ? 'Pausar' : state === 'ended' ? 'Volver a reproducir' : 'Reproducir';
    const use = dom.play.querySelector('use');
    if (use) use.setAttribute('href', state === 'playing' ? '#i-pause' : state === 'ended' ? '#i-refresh' : '#i-play');
  }

  function syncProgress() {
    if (!video || !dom?.timeline) return;
    const duration = currentDuration();
    const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    if (!scrubbing) {
      const ratio = duration > 0 ? clamp(current / duration, 0, 1) : 0;
      dom.timeline.value = String(Math.round(ratio * 1000));
      dom.timeline.setAttribute('aria-valuetext', `${fmtTime(current)} de ${fmtTime(duration)}`);
    }
    if (dom.time) dom.time.textContent = `${fmtTime(current)} / ${fmtTime(duration)}`;
  }

  function bindPlayer() {
    bindCommon();
    video = dom.video;
    if (!video) return;
    // Referencias locales: los eventos del vídeo pueden llegar después de destruir el visor.
    const v = video;
    const d = dom;
    const alive = () => !destroyed && dom === d;
    const duration = currentDuration();
    if (d.timeline) d.timeline.disabled = duration <= 0 && !v.src;
    const showOverlay = (hidden) => {
      if (alive() && d.overlay) d.overlay.hidden = hidden;
    };
    v.addEventListener('loadedmetadata', () => {
      if (!alive()) return;
      // MediaRecorder WebM no trae duración en la cabecera: un salto al final la calcula.
      if (!Number.isFinite(v.duration)) {
        const onDuration = () => {
          if (!Number.isFinite(v.duration)) return;
          v.removeEventListener('durationchange', onDuration);
          if (!alive()) return;
          if (v.currentTime > 1) v.currentTime = 0;
          syncProgress();
        };
        v.addEventListener('durationchange', onDuration);
        try {
          v.currentTime = 1e101;
        } catch {
          // sin duración estimable; se usa meta.durationMs
        }
      }
      showOverlay(true);
      syncProgress();
    });
    v.addEventListener('loadstart', () => showOverlay(false));
    v.addEventListener('canplay', () => showOverlay(true));
    v.addEventListener('waiting', () => showOverlay(false));
    v.addEventListener('playing', () => {
      showOverlay(true);
      if (alive()) setPlayState('playing');
    });
    v.addEventListener('play', () => {
      if (alive()) setPlayState('playing');
    });
    v.addEventListener('pause', () => {
      if (alive() && !v.ended) setPlayState('paused');
    });
    v.addEventListener('ended', () => {
      if (!alive()) return;
      setPlayState('ended');
      syncProgress();
    });
    v.addEventListener('timeupdate', () => {
      if (alive()) syncProgress();
    });
    v.addEventListener('seeked', () => {
      if (alive()) syncProgress();
    });
    v.addEventListener('progress', () => {
      if (alive()) syncProgress();
    });
    v.addEventListener('error', () => {
      if (!alive()) return;
      showOverlay(true);
      if (d.note) d.note.textContent = 'No se pudo cargar el vídeo de la grabación. Reintenta recargando la página o pide otra grabación.';
      setPlayState('paused');
    });
    v.addEventListener('click', () => void togglePlay());

    d.play?.addEventListener('click', () => void togglePlay());
    d.back?.addEventListener('click', () => stepFrame(-1));
    d.forward?.addEventListener('click', () => stepFrame(1));
    d.speed?.addEventListener('change', () => {
      if (!alive() || !d.speed) return;
      const value = Number(d.speed.value);
      if (!Number.isFinite(value) || !SPEEDS.includes(value)) return;
      v.playbackRate = value;
      if ('preservesPitch' in v) v.preservesPitch = true;
    });
    d.timeline?.addEventListener('input', () => {
      if (!alive() || !d.timeline) return;
      scrubbing = true;
      const total = currentDuration();
      if (total > 0) {
        const target = (Number(d.timeline.value) / 1000) * total;
        if (Number.isFinite(target)) v.currentTime = clamp(target, 0, total);
      }
    });
    d.timeline?.addEventListener('change', () => {
      if (!alive()) return;
      scrubbing = false;
      syncProgress();
    });
    d.fullscreen?.addEventListener('click', () => void toggleFullscreen());
    syncProgress();
  }

  async function togglePlay() {
    if (!video) return;
    if (video.paused || video.ended) {
      try {
        if (video.ended) {
          video.currentTime = 0;
          setPlayState('paused');
          if (dom?.play) dom.play.dataset.state = 'paused';
        }
        await video.play();
      } catch {
        if (dom?.note) dom.note.textContent = 'El navegador bloqueó la reproducción. Pulsa de nuevo el botón de reproducir.';
      }
    } else {
      video.pause();
    }
  }

  function stepFrame(delta) {
    if (!video) return;
    video.pause();
    const fps = recordingOf(data).meta?.fps || 30;
    const duration = currentDuration();
    const next = clamp((Number.isFinite(video.currentTime) ? video.currentTime : 0) + delta / fps, 0, Math.max(0, duration));
    try {
      video.currentTime = next;
    } catch {
      // sin duración estimable
    }
    syncProgress();
  }

  async function toggleFullscreen() {
    const target = dom?.stage || container;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (target?.requestFullscreen) {
        await target.requestFullscreen();
      } else if (dom?.note) {
        dom.note.textContent = 'Este navegador no permite pantalla completa en el reproductor.';
      }
    } catch {
      if (dom?.note) dom.note.textContent = 'No se pudo activar la pantalla completa.';
    }
  }

  async function requestRecording() {
    if (!fightId || generating) return;
    generating = true;
    generateError = '';
    const seq = requestSeq;
    if (data && recordingOf(data).status !== 'recording' && recordingOf(data).status !== 'ready') {
      render();
    }
    try {
      const res = await api(`/api/fights/${encodeURIComponent(fightId)}/recording`, { method: 'POST', body: {} });
      if (destroyed || seq !== requestSeq) return;
      if (res && res.recording) data = { ...data, recording: res.recording };
      generating = false;
      pollStartedAt = Date.now();
      render();
    } catch (err) {
      if (destroyed || seq !== requestSeq) return;
      generating = false;
      generateError = err?.message || 'No se pudo pedir la grabación.';
      render();
    }
  }

  function schedulePoll() {
    clearPoll();
    pollStartedAt ||= Date.now();
    const id = fightId;
    pollTimer = window.setTimeout(async () => {
      pollTimer = 0;
      if (destroyed || id !== fightId) return;
      try {
        const fresh = await api(`/api/fights/${encodeURIComponent(id)}`);
        if (destroyed || id !== fightId) return;
        data = fresh;
        const status = recordingOf(data).status;
        if (status === 'ready' || status === 'failed' || status === 'none') {
          render();
          return;
        }
      } catch {
        // error de red pasajero: se reintenta en el siguiente ciclo
      }
      if (!destroyed && id === fightId) {
        if (recordingOf(data).status === 'pending' || recordingOf(data).status === 'recording') schedulePoll();
      }
    }, POLL_MS);
  }

  function mount(viewData) {
    destroyed = false;
    clearPoll();
    requestSeq += 1;
    data = viewData || null;
    fightId = data?.fight?.id || null;
    generating = false;
    generateError = '';
    pollStartedAt = 0;
    video = null;
    dom = null;
    if (!fightId) {
      container.innerHTML = `<div class="card">${emptyState('No se pudo abrir la repetición.', 'alert', 'Vuelve a intentarlo desde la lista.')}
        <div class="action-row center-row"><button type="button" class="btn btn-secondary btn-sm" data-rp-close>Cerrar</button></div></div>`;
      container.querySelector('[data-rp-close]')?.addEventListener('click', () => onClose?.());
      return;
    }
    render();
  }

  return {
    mount,
    destroy,
    setOnClose(handler) {
      onClose = typeof handler === 'function' ? handler : null;
    },
    // Utilidades para tests/inspección
    isPlaying: () => Boolean(video && !video.paused && !video.ended),
    getVideo: () => video,
    getSpeed: () => (video ? video.playbackRate : 1),
    getStatus: () => recordingOf(data).status,
  };
}
