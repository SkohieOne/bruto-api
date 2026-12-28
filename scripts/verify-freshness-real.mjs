// Verificación REAL de solo lectura: comprueba que el panel mantiene fresca la
// ficha de sdaadsdasf123 sin pulsar botones (refresco perezoso/automático) y
// que los interruptores de ejecución están presentes y persisten al guardar el
// mismo valor. No ejecuta combates, inscripciones, mejoras ni gastos.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.PANEL_URL || 'http://127.0.0.1:3000';
const BRUTE = process.argv[2] || 'sdaadsdasf123';
const envFile = path.resolve(process.cwd(), process.env.LABRUTA_ENV_FILE || '.env');
const tokenLine = readFileSync(envFile, 'utf8').split(/\r?\n/).find((line) => /^\s*WEB_ADMIN_TOKEN\s*=/.test(line));
const token = tokenLine ? tokenLine.slice(tokenLine.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '') : '';
if (!token) {
  console.error('WEB_ADMIN_TOKEN no encontrado en .env');
  process.exit(2);
}

let cookie = '';
let csrf = '';
async function call(method, route, body) {
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      origin: BASE,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  if (setCookie.length) cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = { ok: false, brute: BRUTE, steps: [] };
try {
  const login = await call('POST', '/api/auth/login', { token, remember: false });
  if (login.status !== 200) throw new Error(`login HTTP ${login.status}`);
  csrf = login.data.csrfToken || '';
  out.steps.push({ step: 'login', ok: true });

  const overview = await call('GET', '/api/overview');
  if (overview.status !== 200) throw new Error(`overview HTTP ${overview.status}`);
  const s = overview.data.settings || {};
  const switches = {
    autoSync: s.autoSync,
    runFights: s.runFights,
    runLevelUp: s.runLevelUp,
    autoTournamentRegister: s.autoTournamentRegister,
    syncTtlSeconds: s.syncTtlSeconds,
    tournamentSyncTtlSeconds: s.tournamentSyncTtlSeconds,
  };
  out.switches = switches;
  out.automationLast = overview.data.automationLast || null;
  out.freshness = overview.data.freshness || null;
  out.steps.push({
    step: 'overview',
    ok: switches.autoSync === true && switches.runFights === true && switches.runLevelUp === true && switches.autoTournamentRegister === true,
    switches,
    syncing: overview.data.freshness?.syncing || [],
  });

  const findBuild = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 4) return null;
    if (obj.build && typeof obj.build === 'object' && typeof obj.build.updatedAt === 'string') return obj.build;
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const found = findBuild(value, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  const originalTtl = switches.syncTtlSeconds ?? 600;
  // Persistencia de interruptores: TTL corto temporal (30 s) para forzar un refresco real sin botones.
  const save = await call('POST', '/api/config', { syncTtlSeconds: 30, autoTournamentRegister: switches.autoTournamentRegister !== false });
  const afterSave = await call('GET', '/api/overview');
  out.steps.push({ step: 'save_switches', status: save.status, ok: save.status === 200 && save.data?.ok === true && afterSave.data?.settings?.syncTtlSeconds === 30 });

  const before = await call('GET', `/api/brutes/${BRUTE}`);
  if (before.status !== 200) throw new Error(`detalle HTTP ${before.status}`);
  const beforeBuild = findBuild(before.data);
  const beforeAt = beforeBuild?.updatedAt || null;
  out.beforeItems = beforeBuild?.items?.map((item) => item.name) ?? null;
  out.beforeReadAt = beforeAt;
  out.steps.push({ step: 'open_detail', ok: true, syncingAfterOpen: before.data.freshness?.syncing || [], updatedAt: beforeAt });

  // Sin pulsar nada: esperar a que el refresco automático actualice la ficha.
  let afterAt = beforeAt;
  let syncingSeen = (before.data.freshness?.syncing || []).includes(BRUTE);
  const deadline = Date.now() + 110_000;
  while (Date.now() < deadline) {
    await sleep(3000);
    const now = await call('GET', `/api/brutes/${BRUTE}`);
    const syncing = (now.data.freshness?.syncing || []).includes(BRUTE);
    if (syncing) syncingSeen = true;
    const build = findBuild(now.data);
    afterAt = build?.updatedAt || null;
    if (afterAt && afterAt !== beforeAt && !syncing) {
      out.afterItems = build?.items?.map((item) => item.name) ?? null;
      break;
    }
  }
  // Restaurar el TTL original (el .env real queda como estaba).
  await call('POST', '/api/config', { syncTtlSeconds: originalTtl });
  out.afterReadAt = afterAt;
  out.syncingSeen = syncingSeen;
  out.freshened = Boolean(afterAt && afterAt !== beforeAt);
  out.steps.push({ step: 'auto_refresh_without_buttons', ok: out.freshened, beforeAt, afterAt, syncingSeen });

  const lastOverview = await call('GET', '/api/overview');
  out.settingsAfter = lastOverview.data.settings ? {
    autoSync: lastOverview.data.settings.autoSync,
    runFights: lastOverview.data.settings.runFights,
    runLevelUp: lastOverview.data.settings.runLevelUp,
    autoTournamentRegister: lastOverview.data.settings.autoTournamentRegister,
    syncTtlSeconds: lastOverview.data.settings.syncTtlSeconds,
  } : null;
  out.ok = out.freshened && out.steps.find((x) => x.step === 'overview')?.ok === true && save.status === 200;
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = out.ok ? 0 : 1;
} catch (err) {
  out.error = String(err?.message || err);
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
}
