// Cliente SSE basado en fetch (sin dependencias): reconexión con backoff
// exponencial + jitter, Last-Event-ID para reanudar sin perder eventos,
// estado observable y cierre limpio. No guarda tokens: usa la cookie de sesión.

/**
 * @param {{
 *   url: string;
 *   onEvent: (name: string, data: unknown, id: string) => void;
 *   onStatus?: (state: string, info?: { attempt?: number; retryInMs?: number; message?: string }) => void;
 *   onUnauthorized?: () => void;
 * }} options
 */
export function createSseClient({ url, onEvent, onStatus, onUnauthorized }) {
  let controller = null;
  let closed = false;
  let lastEventId = '';
  let attempt = 0;
  let retryTimer = null;
  let serverRetryMs = 2000;
  let currentState = 'connecting';
  let currentInfo = {};

  function setStatus(state, info = {}) {
    currentState = state;
    currentInfo = info;
    try {
      onStatus?.(state, info);
    } catch {
      // Un fallo en la UI no debe tumbar la conexión.
    }
  }

  function handleBlock(block, retry) {
    let eventName = 'message';
    let id = '';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      const sep = line.indexOf(':');
      const field = sep === -1 ? line : line.slice(0, sep);
      let value = sep === -1 ? '' : line.slice(sep + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') eventName = value || 'message';
      else if (field === 'data') dataLines.push(value);
      else if (field === 'id' && !value.includes('\0')) id = value;
      else if (field === 'retry') {
        const ms = Number.parseInt(value, 10);
        if (Number.isFinite(ms) && ms >= 500 && ms <= 60000) retry.ms = ms;
      }
    }
    if (id) lastEventId = id;
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n');
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }
    try {
      onEvent(eventName, data, id || lastEventId);
    } catch {
      // Aislar errores de los consumidores.
    }
  }

  function scheduleReconnect(message) {
    if (closed) return;
    attempt += 1;
    const base = Math.max(500, serverRetryMs);
    const delay = Math.min(20000, base * 2 ** Math.min(attempt - 1, 4)) + Math.round(Math.random() * 300);
    setStatus('error', { attempt, retryInMs: delay, message });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
  }

  async function connect() {
    if (closed) return;
    setStatus(attempt === 0 ? 'connecting' : 'reconnecting', { attempt });
    controller = new AbortController();
    const retry = { ms: serverRetryMs };
    let failure;
    let limited = false;
    try {
      const target = new URL(url, window.location.origin);
      if (lastEventId) target.searchParams.set('lastEventId', lastEventId);
      const headers = { Accept: 'text/event-stream' };
      if (lastEventId) headers['Last-Event-ID'] = lastEventId;
      const res = await fetch(target.toString(), {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        signal: controller.signal,
      });
      if (res.status === 401) {
        closed = true;
        setStatus('unauthorized');
        try {
          onUnauthorized?.();
        } catch {
          // sin manejo
        }
        return;
      }
      if (res.status === 429) {
        limited = true;
        failure = 'Demasiadas conexiones en vivo.';
      } else if (!res.ok || !res.body) {
        failure = `Error HTTP ${res.status}`;
      } else {
        serverRetryMs = 2000;
        attempt = 0;
        setStatus('open', { attempt: 0 });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          buffer = buffer.replace(/\r\n?/g, '\n');
          let index = buffer.indexOf('\n\n');
          while (index !== -1) {
            const block = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            if (block.trim() !== '') handleBlock(block, retry);
            index = buffer.indexOf('\n\n');
          }
        }
        failure = 'La conexión en vivo se cerró.';
      }
      if (retry.ms !== serverRetryMs) serverRetryMs = retry.ms;
    } catch (err) {
      if (closed || (err && err.name === 'AbortError')) return;
      failure = 'Sin conexión con el servidor.';
    }
    if (closed) return;
    if (limited) {
      retryTimer = setTimeout(
        () => {
          retryTimer = null;
          void connect();
        },
        Math.min(30000, 5000 * 2 ** Math.min(attempt, 3)),
      );
      attempt += 1;
      setStatus('limited', { attempt, retryInMs: Math.min(30000, 5000 * 2 ** Math.min(attempt, 3)) });
      return;
    }
    scheduleReconnect(failure);
  }

  function close() {
    closed = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (controller) {
      try {
        controller.abort();
      } catch {
        // ya cerrado
      }
      controller = null;
    }
    setStatus('closed');
  }

  void connect();

  return {
    close,
    get lastEventId() {
      return lastEventId;
    },
    get state() {
      return currentState;
    },
    get info() {
      return currentInfo;
    },
  };
}
