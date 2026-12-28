# Sistema de rangos de My Brute: reglas verificadas y uso en el bot

Fecha de verificación: 2026-12-23. Fuente primaria: repositorio oficial
[`Zenoo/labrute`](https://github.com/Zenoo/labrute) (rama `main`), en concreto
`core/src/brute/ranking.ts`, `getWinsNeededToRankUp.ts`, `resetBrute.ts`,
`Brutes.ts` (`rankUp` / `ascend`) y las traducciones `es`/`en` del cliente. No se
ha copiado código ni assets. Lo no verificado queda como **unknown**.

## 1. Escalera de rangos

- `BruteRankings = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]`: **12 rangos**.
- `ranking = 11` es el rango inicial; `ranking = 0` es el rango máximo.
- En el panel se muestra como **`Rango ${12 − ranking}/12`** (posición legible
  1..12): el rango inicial es «Rango 1/12» y el máximo «Rango 12/12». El valor
  oficial `0..11` es el que se guarda en `state.json` (`brute.rank`).

## 2. Cómo se sube de rango

Verificado en `getWinsNeededToRankUp` y `canRankUpSince`:

- Victorias de **torneos diarios** necesarias = **`12 − ranking`**.
  - Rango 11 → 1 victoria; rango 10 → 2; …; rango 1 → 11.
  - En el rango máximo (`ranking = 0`) = **`12 + ascensiones`**.
- La condición se activa al ganar torneos diarios (`tournamentWins`), no por
  combates normales.
- **Con un ascenso pendiente no se puede inscribir** el bruto en el siguiente
  torneo diario (`canRankUpSince` bloquea la inscripción).
- En el rango máximo, `ascend` permite elegir una **mejora permanente** (una de
  las opciones de ascensión que muestra el sitio).

## 3. Qué pasa al subir de rango

`rankUp` llama a `resetBrute`:

- El bruto **vuelve a nivel 1**.
- Se pierden/reinician: nivel, destino, XP y victorias de torneo acumuladas.
- Se conserva: **primer bonus**, equipo básico y las **recompensas de ascensión**
  anteriores (ascensiones).
- Mensaje i18n del sitio: «Tu bruto volverá al nivel 1 con el mismo destino».

Por eso un reinicio de nivel **no es un error**: es la consecuencia esperada de
un ascenso (o de un ascenso en el rango máximo).

## 4. Modelo de datos (`src/storage.ts`)

Por bruto:

| Campo | Contenido |
| --- | --- |
| `rank` | Ranking oficial `0..11` o `null` (unknown). |
| `ascensions` | Ascensiones verificadas en el DOM o `null` (unknown). |
| `rankHistory[]` | `{ at, date, type: 'rank_up' \| 'ascend' \| 'level_reset_unknown', verified, previousLevel, newLevel, previousRank, newRank, previousAscensions, newAscensions, reason }`. |

## 5. Detección automática (`src/ranks.ts` + `src/bot.ts`)

En cada lectura de la celda el bot guarda `level`, `rank` y `ascensions`. En la
siguiente lectura compara con lo guardado con `detectRankReset`:

- Nivel anterior > 1, nivel nuevo = 1 y **rango oficial menor** (p. ej. 11 → 10):
  `type: 'rank_up'`, `verified: true`.
- Rango 0 y **ascensiones mayores**: `type: 'ascend'`, `verified: true`.
- Nivel anterior > 1, nivel nuevo = 1 sin rango verificable:
  `type: 'level_reset_unknown'`, `verified: false` (aviso informativo, no error).
- Si el nivel no baja a 1 (o antes ya era 1), no hay cambio.

Cada cambio registra `recordRankChange`, guarda `state.json`, emite el evento
`rank_changed` (SSE) y registra el log `rank_change_detected`. La ejecución no se
marca como fallida.

## 6. Panel (pestaña «Rangos», modo Avanzado, `GET /api/ranks`)

- **Insignia de rango** en cada bruto (tarjetas Normal, tabla y ficha).
- **Escalera de rangos:** 12 pasos con las victorias necesarias y los brutos en
  cada rango.
- **Progreso por bruto:** rango actual → siguiente, victorias necesarias y
  `remaining` si el sitio expone las victorias de torneo. Si no hay dato
  verificado se muestra **unknown** y no se estima progreso.
- **Requisitos y reglas** verificadas (resumen de este documento).
- **Línea de tiempo de ascensos** con fecha, bruto, tipo, rango, nivel y estado
  de verificación; se actualiza en vivo con `rank_changed`.

## 7. Lo no verificado (unknown)

- **Selectores exactos** de rango/ascensiones en el DOM de producción: se leen de
  texto visible (`Rank N`, `Rango N`) y atributos `data-*`; si no aparecen, el
  rango queda `null` y no se detecta ascenso (se registra `level_reset_unknown`
  si hay reinicio de nivel).
- **Victorias de torneo actuales** mostradas por el sitio: el bot no las
  encuentra de forma fiable en la celda, por lo que el progreso numérico queda
  como unknown salvo que el DOM las exponga.
- **Opciones de la mejora permanente de ascensión** (`ascend`): el bot no pulsa
  ascensiones; solo detecta el cambio y lo muestra.
