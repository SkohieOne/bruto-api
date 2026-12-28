# Torneos de My Brute: reglas verificadas y uso en el bot

Fecha de verificación: 2026-12-23. Fuente primaria: repositorio oficial
[`Zenoo/labrute`](https://github.com/Zenoo/labrute) (rama `main`), leído en crudo
(`raw.githubusercontent.com/Zenoo/labrute/main/...`). Los nombres de archivo y
constantes son los del repositorio; no se ha copiado código ni assets. Lo que no
se ha podido verificar en el código o en el DOM del sitio queda marcado como
**unknown** y el bot no lo usa para decidir.

## 1. Tipos de torneo

| Tipo | Qué es | Fuente oficial | Estado en el bot |
| --- | --- | --- | --- |
| **Diario** | Un torneo por día y por bruto; se inscribe en la celda para el siguiente día. | `core/src/brute/tournaments.ts` (constantes y generación del cuadro), job diario del servidor; ruta de historial `/:bruteName/tournaments` | Automatizado: inscripción idempotente + lectura de resultados por DOM. |
| **Global** | Torneo con más participantes que arranca a las 06:00 UTC. | `GLOBAL_TOURNAMENT_START_HOUR = 6`; ruta `/:bruteName/tournament/global/:date` | No automatizado. Solo se documenta; si el historial lo muestra, se registra como `global`. |
| **Otros** (p. ej. Battle Royale, global ilimitado) | Existen tipos en el cliente/rutas (`battle_royale`, `unlimited_global` en el esquema de `state.json`). | Sin flujo verificado de inscripción/resultado para el bot | **unknown**: no se inscriben ni se interpretan; si aparecen en el historial quedan con su tipo y sin inventar recompensas. |

## 2. Reglas del torneo diario (verificadas)

- **Participantes:** 64 brutos por torneo.
- **Formato:** eliminatoria de **6 rondas** (hasta 63 combates; 64 → 1).
- **Puesto oficial:** `puesto = 2^(rondas − victorias)`. Con 6 victorias → puesto 1;
  5 → 2; 0 → 64. Implementado en `computePlace` (`src/tournaments.ts`).
- **Horario:** el job diario del servidor se ejecuta a las **00:00 UTC**.
- **Inscripción:** el sitio guarda `nextTournamentDate` = mañana; la celda muestra
  el aviso de inscripción para el siguiente torneo. El bot solo pulsa ese aviso
  (sin llamadas directas a la API) y registra la inscripción para la fecha
  `hoy + 1 día` en UTC.
- **Recompensas (diario):** **100 de oro + 1 XP** al ganador.
- **Recompensas (global):** **150 de oro + 1 XP** al ganador (constante oficial).
- **Límite por bruto y día:** una inscripción por bruto y día de torneo
  (`brute + fecha + tipo` es la clave idempotente en `state.json`). El puesto y
  las victorias solo se registran si el texto leído del DOM los contiene.
- **Exclusión por bruto:** una cuenta o bruto excluido en el panel no entra en la
  fase de torneos (misma política que combates y subidas).

## 3. Qué hace el bot

1. **Inscripción** (`src/bot.ts`): si la celda muestra el aviso de torneo y el
   bruto no está inscrito hoy (según `state.json`), pulsa el aviso con jitter y
   ritmo; si ya aparece inscrito en el DOM, no repite la acción. Registra el
   evento `tournament_registered` y guarda un registro `status: "registered"`
   para `hoy + 1 día` en `state.tournaments[]`.
2. **Historial** (fase `tournamentResults`): tras el ciclo diario abre
   `/:bruto/tournaments` con Playwright y lee **solo el DOM** (texto visible),
   parsea fechas y resultados con `parseTournamentHistoryText`
   (`src/tournaments.ts`) y hace un **backfill acotado** a los últimos
   `BACKFILL_MAX_ENTRIES = 10` resultados por bruto, con ritmo
   (`tournament_history_read`).
3. **Deduplicación y no degradación:** `upsertTournament` es idempotente por
   `bruto + fecha + tipo`. Un resultado verificado nunca se sustituye por uno
   `unknown`.
4. **Lectura por DOM:** el parser reconoce fechas `YYYY-MM-DD`, tipo
   (`daily`/`global`, o el texto en español), victorias, derrotas, ronda, puesto
   (`#N`), oro y XP. Si una entrada no tiene fecha o datos verificables, no se
   inventa: se omite o queda como `unknown`.

## 4. Panel (pestaña «Torneos», modo Avanzado)

- **Torneo de hoy:** estado por bruto, rango si se conoce, inscripción para el
  siguiente torneo y resultado de hoy; `aria-live="polite"`.
- **Historial:** tabla ordenable, filtrable y paginada (fecha, bruto, resultado,
  puesto, rondas, recompensa, lectura) con exportación CSV/JSON.
- **Tasa de éxito por bruto:** ganados / torneos con resultado verificado; las
  inscripciones sin resultado no cuentan.
- **Gráfico ligero:** SVG propio de barras (torneos con resultado por fecha) y
  línea (torneos ganados); sin librerías nuevas.
- **Eventos en vivo:** `tournament_registered` y `tournament_result` por SSE
  actualizan la vista.

## 5. Lo no verificado (unknown)

- **Selectores exactos** del historial en el sitio en producción: el parser y la
  lectura son tolerantes (texto visible); si el formato cambia, los datos quedan
  como `unknown` y el bot no falla la ejecución.
- **Cuadro y combates del torneo** (`/:bruteName/tournament/:date`): el bot no
  abre el cuadro ni lee combates individuales del torneo.
- **Otros tipos** (Battle Royale, global ilimitado): sin flujo verificado.
- **Duración/cierre exacto** del torneo global más allá de la hora de inicio
  (06:00 UTC) y de su recompensa de ganador.
