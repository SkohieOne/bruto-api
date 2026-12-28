// Sincronización REAL de solo lectura de torneos/rango desde el panel local:
// inicia sesión con WEB_ADMIN_TOKEN (se lee de .env, nunca se imprime), llama a
// POST /api/brutes/:name/tournaments/sync (worker Playwright que solo abre la celda
// y /:bruto/tournaments por DOM) y resume el resultado. No inscribe ni combate.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const brute = process.argv[2] || 'sdaadsdasf123';
const envFile = process.env.LABRUTA_ENV_FILE || path.join(process.cwd(), '.env');
const envText = readFileSync(envFile, 'utf8');
const token = (/^WEB_ADMIN_TOKEN\s*=\s*(.+)$/m.exec(envText) || [])[1]?.trim().replace(/^["']|["']$/g, '');
if (!token) throw new Error('WEB_ADMIN_TOKEN no encontrado');

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify({ token, remember: false }),
});
if (!login.ok) throw new Error(`login falló: ${login.status}`);
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const { csrfToken } = await login.json();

const res = await fetch(`${base}/api/brutes/${encodeURIComponent(brute)}/tournaments/sync`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
  body: '{}',
});
const data = await res.json().catch(() => ({}));
console.log(`HTTP ${res.status}`);
console.log(
  JSON.stringify(
    {
      ok: data.ok,
      mode: data.mode,
      brute: data.brute,
      entries: data.entries,
      added: data.added,
      updated: data.updated,
      skipped: data.skipped,
      rows: data.rows,
      rankChange: data.rankChange ?? null,
      error: data.error ?? null,
      reason: data.reason ?? null,
      records: data.records ?? null,
    },
    null,
    2,
  ),
);

// Detalle derivado (solo lectura) para comprobar rango, torneo de hoy e historial.
const detail = await fetch(`${base}/api/brutes/${encodeURIComponent(brute)}`, { headers: { Accept: 'application/json', Cookie: cookie } });
if (detail.ok) {
  const d = await detail.json();
  const b = d.brute || {};
  console.log(
    JSON.stringify(
      {
        rankInfo: b.rankInfo && {
          label: b.rankInfo.label,
          tier: b.rankInfo.tier?.label,
          winsNeeded: b.rankInfo.winsNeeded,
          winsVerified: b.rankInfo.winsVerified,
          winsSince: b.rankInfo.winsSince,
          requirement: b.rankInfo.requirement,
        },
        todayTournament: b.todayTournament && {
          state: b.todayTournament.state,
          label: b.todayTournament.label,
          detail: b.todayTournament.detail,
          canRegister: b.todayTournament.canRegister,
        },
        summary: b.tournamentInsights && {
          played: b.tournamentInsights.played,
          verified: b.tournamentInsights.verified,
          titles: b.tournamentInsights.titles,
          bestRound: b.tournamentInsights.bestRound,
          bestPlace: b.tournamentInsights.bestPlace,
          historyRead: b.tournamentInsights.historyRead,
        },
        results: (b.tournamentResults || []).map((r) => ({
          date: r.date,
          type: r.type,
          outcome: r.outcome,
          place: r.place,
          roundReached: r.roundReached,
          wins: r.wins,
          rewardGold: r.rewardGold,
          rewardXp: r.rewardXp,
          verified: r.verified,
          url: r.url,
          rank: `${r.rankBeforeLabel ?? '?'} -> ${r.rankAfterLabel ?? '?'}`,
        })),
        tournamentsReadAt: b.tournamentsReadAt ?? null,
      },
      null,
      2,
    ),
  );
}
if (!res.ok || data.ok === false) process.exitCode = 1;
