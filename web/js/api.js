// Cliente HTTP del panel: cookie de sesión (credentials: same-origin) y token CSRF
// en cabecera X-CSRF-Token para toda petición que modifica estado.

let csrfToken = '';

export function setCsrfToken(token) {
  csrfToken = typeof token === 'string' ? token : '';
}

export function getCsrfToken() {
  return csrfToken;
}

export class ApiError extends Error {
  constructor(message, code, status) {
    super(message || 'Error de comunicación con el panel');
    this.name = 'ApiError';
    this.code = code || null;
    this.status = status || 0;
  }
}

async function parseResponse(res, path = '') {
  let data = null;
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const message = (data && (data.message || data.error)) || `Error HTTP ${res.status}`;
    const err = new ApiError(message, data && data.error, res.status);
    err.data = data;
    err.retryAfter = data && typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : null;
    if (res.status === 401 && !String(path).startsWith('/api/auth/login')) {
      window.dispatchEvent(new CustomEvent('labruta:unauthorized'));
    }
    throw err;
  }
  return data;
}

export async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  let body;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (method !== 'GET' && method !== 'HEAD' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let res;
  try {
    res = await fetch(path, { method, headers, body, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiError('No se pudo conectar con el servidor del panel.', 'network_error', 0);
  }
  return parseResponse(res, path);
}

/** Descarga una imagen autenticada (captura del login remoto) como blob. */
export async function apiBlob(path) {
  let res;
  try {
    res = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiError('No se pudo conectar con el servidor del panel.', 'network_error', 0);
  }
  if (res.status === 204) return null;
  if (!res.ok) {
    await parseResponse(res, path);
    throw new ApiError('No se pudo obtener la imagen.', 'blob_error', res.status);
  }
  return {
    blob: await res.blob(),
    seq: res.headers.get('x-frame-seq') || '',
    state: res.headers.get('x-login-state') || '',
  };
}
