// Verificación de solo lectura de las descripciones en español de la ficha real:
// inicia sesión en el panel local con WEB_ADMIN_TOKEN (nunca se imprime), lee
// GET /api/brutes/:name y muestra los elementos con su descripción resuelta.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const brute = process.argv[2] || 'sdaadsdasf123';
const envFile = process.env.LABRUTA_ENV_FILE || path.join(process.cwd(), '.env');
const token = (/^WEB_ADMIN_TOKEN\s*=\s*(.+)$/m.exec(readFileSync(envFile, 'utf8')) || [])[1]?.trim().replace(/^["']|["']$/g, '');
if (!token) throw new Error('WEB_ADMIN_TOKEN no encontrado');
const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify({ token, remember: false }),
});
if (!login.ok) throw new Error(`login falló: ${login.status}`);
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const res = await fetch(`${base}/api/brutes/${encodeURIComponent(brute)}`, { headers: { Accept: 'application/json', Cookie: cookie } });
if (!res.ok) throw new Error(`detalle falló: ${res.status}`);
const d = await res.json();
const items = d.brute?.build?.items ?? [];
console.log(JSON.stringify({
  brute,
  lang: 'DOM del sitio en inglés; textos en español desde catálogo propio',
  items: items.map((item) => ({
    kind: item.kind,
    name: item.name,
    nameEs: item.nameEs,
    available: item.available,
    descriptionEs: item.descriptionEs,
    effectEs: item.effectEs,
    source: item.source,
    unavailableReason: item.unavailableReason,
    hasIcon: Boolean(item.icon),
  })),
  levelUps: (d.brute?.levelUps ?? []).map((h) => ({ choiceLabel: h.choiceLabel, nameEs: h.text?.nameEs, descriptionEs: h.text?.descriptionEs, available: h.text?.available, reason: h.text?.unavailableReason })),
  lastTournamentRegistration: d.brute?.lastTournamentRegistration ?? null,
}, null, 2));
