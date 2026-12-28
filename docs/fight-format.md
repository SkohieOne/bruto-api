# Formato de combate y repeticiones

Verificado el **2026-12-22** contra un combate real de `BrutoSonda1` (EternalTwin My Brute,
cliente v2.104.6) y contra el código de referencia de [Zenoo/labrute](https://github.com/Zenoo/labrute)
(`core/src/types.ts`, `docs/engineering/fights.md`). Los fixtures de ejemplo están
anonimizados: `tests/fixtures/fight-real-anon.json` (combate real anonimizado),
`tests/fixtures/fight-raw-sample.json` (sintético con el mismo formato) y
`tests/fixtures/fight-raw-degraded.json` (sin `steps`).

## 1. Cómo obtiene el bot los datos del combate

1. La arena envía `PATCH /api/fight` (o `POST`) y recibe **solo** el resultado:
   `{ id, xpWon, fightsLeft, victories, losses }`. Ahí no hay pasos ni vidas.
2. El cliente oficial navega a `/:bruto/fight/:id` y pide la repetición por su cuenta a
   **otro origen**: `GET https://brute.eternaltwin.org/api/fight/:id?` (con `?` final).
3. El bot **no replica** esa llamada ni cabeceras anti-bot/CSRF: navega a la página de
   combate y observa de forma pasiva la respuesta que hace su propio navegador
   (`src/pages/fight.ts`, `waitForApiResponse` compara solo el `pathname`). Si la
   primera lectura llega vacía por una carrera con la navegación del cliente, se
   reintenta una vez recargando la página. Un fallo de captura solo deja un
   `logger.warn` y el combate sigue normal.
4. La respuesta se comprime con `compactFightFromRaw` (`src/fights.ts`) y se guarda en
   `data/fights/<id>.json` (`FightStore`).

## 2. Respuesta real de `GET /api/fight/:id`

Claves observadas en la respuesta real (todas presentes en el combate de prueba):

| Campo | Tipo real | Notas |
| --- | --- | --- |
| `id` | UUID string | Igual al `id` devuelto por `PATCH /api/fight`. |
| `date` | ISO string | Fecha del combate (`2026-12-22T00:00:00.000Z`). |
| `brute1Id`, `brute2Id` | UUID string | Lado L y lado R. |
| `winnerId`, `loserId` | UUID string | |
| `winner`, `loser` | UUID string | En la muestra real vienen como **UUID**, no como nombre. |
| `steps` | **JSON en string** | Array de pasos codificados (ver §3). |
| `fighters` | **JSON en string** | Array de luchadores (ver §4). |
| `modifiers` | array | `[]` en la muestra. |
| `background` | string | `"1.jpg"` en la muestra. |
| `tournamentId`, `tournamentStep` | string / número | Presentes; no se usan para reproducir. |
| `clanWarId`, `favoriteCount`, `favoritedBy` | varios | Presentes; no se usan. |
| `seed` | — | **UNKNOWN**: la respuesta real no trae semilla. Se guarda `seed: null`. |

Otros campos de `fighters[]` observados y no usados (se descartan al compactar):
`gender`, `body`, `colors`, `rank`, `pupilsCount`, `agility`, `strength`, `speed`, `shield`.

## 3. Pasos (`steps[]`)

Cada paso es un objeto con `a` (código numérico de acción, `StepType`). Campos que
aparecen en la muestra real: `f` (actor), `t` (objetivo), `d` (daño), `c` (crítico 0/1),
`w` (id de arma), `l` (perdedor en el paso `End`). `h` (curación), `b`, `n` y `s` están
en el tipo de Zenoo/labrute pero **no aparecieron** en este combate real.

**Referencias de luchador (`f`, `t`, `w` de `End`)**: el sitio real usa el `index`
numérico de `fighters[]` (1, 2…), **no** el UUID. El parser resuelve por `rawKey`
(`id`), por `id` y por `index`.

Pasos presentes en el combate real (59 pasos, 0 desconocidos):

| `a` | Nombre | Campos vistos |
| --- | --- | --- |
| 2 | Llega al combate | `f` |
| 9 | Golpea | `f`, `t`, `d`, `c`, `w` (a veces sin `w`) |
| 15 | Se mueve | `f`, `t`, `c` |
| 17 | Retrocede | `f` |
| 18 | Equipa arma | `f`, `w` |
| 19 | Intenta golpear / falla | `f`, `t`, `w` |
| 24 | Cae (K.O.) | `f` |
| 26 | Fin del combate | `w` (ganador), `l` (perdedor) |
| 27 | Contraataca | `f`, `t` |

Tabla completa de códigos `StepType` (0–38) tomada de `Zenoo/labrute`
(`core/src/types.ts`); los códigos distintos de los anteriores **no** están verificados
en vivo y se documentan solo como referencia:

| `a` | Acción | `a` | Acción |
| --- | --- | --- | --- |
| 0 | Sabotea un arma | 19 | Intenta golpear |
| 1 | Abandona el combate | 20 | Bloquea |
| 2 | Llega al combate | 21 | Esquiva |
| 3 | Recoge un arma | 22 | Sabotea |
| 4 | Roba un arma | 23 | Desarma |
| 5 | Coloca una trampa | 24 | Cae (muere) |
| 6 | Curación | 25 | Lanza un arma |
| 7 | Resiste | 26 | Fin |
| 8 | Sobrevive | 27 | Contraataca |
| 9 | Golpea | 28 | Activa habilidad |
| 10 | Golpe de marea | 29 | Termina habilidad |
| 11 | Martillo | 30 | Espía |
| 12 | Veneno | 31 | Vampirismo |
| 13 | Bomba | 32 | Golpe veloz |
| 14 | Hipnotiza | 33 | Cura a un aliado |
| 15 | Se mueve | 34 | Suelta el escudo |
| 16 | Come | 35 | Regeneración |
| 17 | Retrocede | 36 | Imita una habilidad |
| 18 | Equipa arma | 37 | Recarga |
| | | 38 | Rebobina el tiempo |

**Nombre de armas y habilidades**: el sitio manda IDs (p. ej. `weapons: {"8":1}`,
`w: 8`). El catálogo de nombres queda **UNKNOWN** y no se inventa: el paso muestra el
ID (`#8`) y el visor dibuja un arma genérica.

## 4. Luchadores (`fighters[]`)

Campos reales observados en `fighters[]`:

```json
{
  "id": "anon-brute-1",
  "index": 1,
  "team": "L",
  "name": "BrutoAnon",
  "type": "brute",
  "level": 1,
  "maxHp": 70,
  "hp": 70,
  "weapons": { "8": 1 },
  "skills": {},
  "shield": false
}
```

- `team` es `L`/`R`; `index` es la referencia que usan los pasos (1, 2…).
- `weapons` y `skills` pueden ser objeto (`{ "<id>": 1 }`) o array (`["0"]`); se guardan
  como `weaponIds` / `skillIds` (IDs, sin nombre).
- **Mascotas**: `type: "pet"` y `master` existen en el esquema de Zenoo/labrute, pero
  no aparecieron en el combate real. Si llegan, se marcan `isPet` y heredan el lado de
  su maestro; no verificado en vivo.

## 5. Registro compacto guardado (`data/fights/<id>.json`)

Esquema Zod `storedFightSchema` (`version: 1`):

```json
{
  "version": 1,
  "id": "02345ef7-...",
  "brute": "BrutoAnon",
  "opponent": "RivalAnon",
  "date": "2026-12-22T00:00:00.000Z",
  "savedAt": "2026-12-22T09:56:00.000Z",
  "outcome": "win",
  "xpWon": 2,
  "source": "site",
  "seed": null,
  "meta": { "background": "1.jpg", "modifiers": [] },
  "participants": [
    { "index": 0, "id": "anon-brute-1", "name": "BrutoAnon", "side": "L", "type": "brute", "isPet": false, "isMain": true, "level": 1, "maxHp": 70, "hp": 70, "weaponIds": ["8"], "skillIds": [] },
    { "index": 1, "id": "anon-brute-2", "name": "RivalAnon", "side": "R", "type": "brute", "isPet": false, "isMain": true, "level": 1, "maxHp": 70, "hp": 70, "weaponIds": ["15"], "skillIds": [] }
  ],
  "steps": [
    { "t": 3, "a": 19, "kind": "miss", "actor": "RivalAnon", "target": "BrutoAnon", "amount": null, "critical": false, "weapon": null, "text": "Intenta golpear: RivalAnon → BrutoAnon", "known": true }
  ],
  "summary": "BrutoAnon vs RivalAnon · Victoria de BrutoAnon · 59 pasos · 14 golpes · 172 de daño",
  "degraded": false,
  "degradeReason": null
}
```

- `kind` ∈ `hit | heal | move | miss | block | evade | death | end | skill | item | other | unknown`.
- `text` es un texto corto ya saneado (`sanitizeText`: sin etiquetas ni controles).
- Límites: 16 participantes, 5000 pasos, textos acotados, `id` con `^[A-Za-z0-9_-]{1,120}$`.

### Modo degradado (sin inventar datos)

| Situación | Resultado |
| --- | --- |
| Respuesta no reconocida por Zod | `degraded: true`, `participants: []`, `steps: []`, motivo «Respuesta del sitio no reconocida». |
| Sin `steps` utilizables (vacío o ausente) | `degraded: true`, motivo «La respuesta no trae pasos (steps) utilizables», `summary` textual. |
| Sin `fighters` utilizables | `degraded: true`, motivo «La respuesta no trae luchadores (fighters) utilizables». |
| Paso con `a` desconocido | Paso `kind: "unknown"`, `known: false`, texto «Acción desconocida (#n)»; cuenta en `summary` como «acción(es) sin verificar». |

El visor muestra siempre el resumen textual y el motivo; si no hay frames
reproducibles oculta el canvas y los controles.

## 6. Motor de reproducción determinista (`buildReplay`)

- Entrada: registro compacto. Salida: `ReplayView` con `frames[]`, `fighters` (vida
  final tras aplicar los pasos), `winner`, `summary`, `degraded`, `durationMs`.
- Cada frame lleva `hpL`, `hpR` acumulados, `posL`/`posR` (0..1), `actorSide`,
  `targetSide`, `amount`, `critical`, `weapon`, `kind`, `text` y `winner` en el paso `End`.
- El golpe va al lado contrario al actor; la curación, al propio lado y con tope en
  `maxHp`; `death` deja la vida a 0. El ganador sale del paso `End`; si falta, por vida
  solo cuando hubo pasos que la modifiquen y, si no, por `outcome`.
- Es una función pura: los mismos datos producen siempre los mismos frames (test en
  `tests/fights.test.mjs`). El frontend no reimplementa el motor: pinta los frames que
  devuelve `GET /api/fights/:id` y solo interpola posiciones/vida con Canvas 2D.

## 7. Captura pasiva en el bot

- `FightPage.capture(brute, fightId)` en `src/pages/fight.ts`.
- Solo se activa con `FIGHT_REPLAY_ENABLED=true` (por defecto).
- `source` = `site` si `BASE_URL` contiene `eternaltwin`, si no `mock`/`fixture`.
- El `id` guardado es siempre el `fightId` de la confirmación del combate.
- Retención: `FIGHT_REPLAY_RETENTION_DAYS` (0 = sin límite de días) y
  `FIGHT_REPLAY_MAX_MB`; se aplica al guardar y se documenta en `FightStore.prune`.
