# Estrategia LEVEL UP `priority` (mascota › habilidad › arma › estadísticas)

Motor: `src/levelup-priority.ts` (`priority-1.0.0`). Estrategia registrada en la
**única fuente de verdad** `src/levelup-strategies.ts`, de la que salen la
validación Zod (`src/config.ts`), `src/accounts.ts`, el servidor del panel, el
bot, `/strategies.js` (módulo del cliente generado por el servidor) y
`GET /api/meta`. No hay listas duplicadas en `web/`.

## Reglas

1. **Opciones válidas**: tipo conocido (`pet`, `skill`, `weapon`, `stats`) y
   datos verificables (nombre para pet/skill/weapon; valor numérico positivo
   para stats). Una opción sin categoría o sin datos no se elige.
2. **Prioridad de categoría**: se elige la primera categoría con alguna opción
   utilizable en el orden `pet > skill > weapon > stats`.
3. **Desempate determinista** dentro de la categoría:
   1. sinergia con lo ya poseído (la mejora apunta a algo que el bruto tiene);
   2. efecto verificado: mascota con menor `hpMalusPct`; estadística con más
      puntos totales y preferencia fuerza > agilidad > velocidad > vida;
      habilidad/arma con `upgrade`;
   3. no repetir: habilidad/arma con 3 copias (nivel máximo verificado) se
      descarta como «maxed» salvo que no haya otra opción;
   4. orden de pantalla (índice menor).
4. **Sin opción válida**: `status: 'paused'`, motivo `no_valid_option_or_unknown_data`
   (o `no_valid_choice`), `paused_level_up` y notificación; no se pulsa nada.
   Si todas las opciones están maxeadas: `all_options_max_tier`.
5. **Recomendación / simulación**: `LEVEL_UP_RECOMMEND_ONLY=true` o
   `DRY_RUN=true` guardan la recomendación (`status: 'planned'`) sin pulsar
   Validate.

## Auditoría en `levelUps[]`

Cada registro guarda `strategy: 'priority'`, `choiceCategory`, `alternatives[]`
(índice, id, etiqueta, tipo, total, `known`, desglose y notas), `reason`
(p. ej. `priority:pet;tiebreak=owned_synergy,hp_malus_0`), `engineVersion`
(`priority-1.0.0`), `profile: 'priority'`, `confidence` y
`recommendationOnly` cuando aplica.

## Pruebas

- `tests/levelup-priority.test.mjs`: cada rama de prioridad, desempates,
  opciones sin categoría, maxeadas y pausa.
- `tests/features-integration.test.mjs`: ejecución real contra mock (registro
  con categoría/alternativas/motor, pausa con `paused_level_up`, DRY_RUN y
  RECOMMEND_ONLY sin pulsar).
- `tests/panel-api.test.mjs`: `priority` aceptada y persistida en global, cuenta
  y bruto vía API; `/strategies.js` y `/api/meta` con la lista completa.
- `tests/e2e/features.e2e.mjs`: selector de Normal/Avanzado con `priority`.
