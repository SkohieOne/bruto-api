# DOM real de la celda y del destino (My Brute / EternalTwin)

Inspección de solo lectura hecha con Playwright (Chromium headless, perfil de la
cuenta ya autenticada, sin pulsar botones ni enviar formularios) el **2026-12-23**
sobre `https://mybrute.eternaltwin.org/<bruto>/cell` y `/destino` (`/destiny`).
Los scripts usados son `scripts/inspect-cell*.mjs` (diagnóstico, no forman parte
del bot). El sitio es una SPA React + MUI: las clases `css-<hash>` cambian entre
compilaciones y **no** se usan como selectores; se usan etiquetas, textos,
`aria-label`, `alt`, `href` y `src`.

Los selectores viven en `src/selectors.ts` (`SELECTORS.cell.dom`) y los parsers
en `src/cell-dom.ts` (`extractCellRaw`, `extractDestinyRaw`, `buildCellProfile`).
Fixtures anonimizadas: `tests/fixtures/cell-anonymized.html` y
`tests/fixtures/destiny-anonymized.html` (test: `tests/cell-dom.test.mjs`).

## Página `/:bruto/cell`

| Dato | Dónde está en el DOM | Ejemplo real | Notas |
| --- | --- | --- | --- |
| Nivel | `main h3` con texto `Level N` | `<h3>Level 2</h3>` | También aparece en el texto de la página; se prioriza el `h3`. |
| Experiencia (barra) | Hermano del bloque del `h3`: `[aria-label="a / b"]` dentro de la misma tarjeta | `<div aria-label="4 / 6">` | `4` = XP actual, `6` = XP necesaria para el siguiente nivel. Es el único dato de XP de nivel visible. |
| Clase / destino | `<p>` corto en la fila del nivel (`Padawan`) | `<p>Padawan</p>` | Es el **destino** del bruto, no el nivel ni el rango. |
| Vida | Texto `<n> health points` | `90 health points` | El número es el HP máximo actual. |
| Fuerza / Agilidad / Velocidad | `span` con texto `Strength : 3`, `Agility : 2`, `Speed : 2` | `Strength : 3` | Van acompañados de `img[alt="strength"]` (11 px). |
| Rango | `a[href$="/ranking/<n>"]`: el segmento `<n>` es el ranking 11..0 | `<a href="/Brute-2/ranking/11">Ranking: 581763</a>` | `11` → rango 1/12. El texto (`581763`) es el **puesto global** diario, no el rango. La página `/ranking/11` muestra la escalera «PADAWAN RANKINGS» con `img[src="/images/rankings/lvl_11.webp"]`. |
| Ascensiones | No hay texto de ascensiones en la celda | — | Queda `unknown` salvo que el DOM incluya `[data-ascensions]` (mock). |
| Personaje (visual oficial) | `main img[alt="<bruto>"]` con `src="data:image/png;base64,..."`; el de mayor tamaño | `71×170` CSS, PNG nativo `268×638` | Es el render oficial con transparencia y resolución ~2×; se guarda tal cual (sin redibujar). La barra superior tiene `<img alt="<bruto>">` más pequeños (22–32 px) de todos los brutos: se elige el mayor dentro de `main`. |
| Habilidades poseídas | `main img[src*="/images/skills/"]`; `alt` = id camelCase (`treat`, `lightningBolt`). El ítem padre (grid item) tiene `opacity: 1` si se posee y `opacity: 0.4` si no | `img[alt="treat"][src="/images/skills/tier-1/treat.svg"]` | La rejilla muestra **todas** las habilidades; solo las poseídas van a opacidad completa. |
| Descripción de habilidad | Tooltip MUI al pasar el ratón por el icono poseído: `[role="tooltip"]` con título, descripción, efectos y probabilidad | `Lightning Bolt` · «You strike faster than your shadow…» | Se lee con `hover` (solo lectura) y se guarda la primera frase descriptiva. |
| Icono de habilidad | El propio `img[src*="/images/skills/"]` | SVG 34×34 | Se captura con `locator.screenshot({omitBackground:true})` y se guarda como data URL PNG en `state.json` (privado, fuera de git). |
| Armas poseídas | **No hay elemento por arma.** El tablero es un único `<svg viewBox="0 0 310.9 209.9">` con `<use href="#spriteN">` sin nombres | — | Los nombres se leen en `/:bruto/destiny` («New weapon : Knife»). El icono y la descripción por arma no son legibles de forma fiable en el DOM; la ficha muestra el icono de categoría y «Sin descripción en el sitio». |
| Mascotas poseídas | **No hay elemento por mascota** en la celda | — | Los nombres se leen en `/:bruto/destiny` («New pet : …»). |
| Combates recientes | `main a[href*="/fight/<uuid>"]` dentro de una tarjeta `.MuiPaper-root`; icono `img[src*="/images/log/"]` (`win.webp`, `lose.webp`, `up.webp`) y texto hermano `N experience point(s) gained.` | «Brute-2 rang Bananan's bells.» · `win.webp` · `2 experience points gained.` | `up.webp` = subida de nivel. Se guardan los 12 más recientes. |

## Página `/:bruto/destiny`

Lista de mejoras por nivel (una entrada `li > aside > div` con `h6` nivel,
`span` verbo y `h6` nombre):

| Verbo (`span`) | Tipo | Ejemplo real |
| --- | --- | --- |
| `New weapon :` | `weapon` | `Level 1` · `New weapon :` · `Scimitar`; `Level 2` · `New weapon :` · `Knife` |
| `New skill :` | `skill` | `Level 4` · `New skill :` · `Lightning Bolt`; `Level 1` · `New skill :` · `Treat` |
| `New pet :` | `pet` | `New pet :` · `<nombre>` |
| `+N in` + `HP`/`Strength`/`Agility`/`Speed` | `stat` | `Level 2` · `+12 in` · `HP` → «+12 en Vida» |

Las entradas pueden estar anidadas en `ul` dentro de `li`; `main li > aside`
devuelve todas. Se guardan como `build.fate[]` y alimentan la línea de tiempo de
«Evolución de nivel».

## Lo que el sitio no expone (queda como no disponible, nunca se inventa)

- Icono y descripción individuales de **armas** y **mascotas** (solo nombres en `/destiny`).
- XP total acumulada de la cuenta (solo la barra `actual / necesaria` del nivel).
- Ascensiones y nombre textual del rango (el rango sale del `href` `/ranking/N`).
- Habilidades poseídas cuya descripción no aparezca en el tooltip (se muestra sin descripción).

## Estados en la UI

- **Sin leer todavía**: `build` es `null` (nunca se sincronizó). Se muestra una
  etiqueta amarilla y el botón «Sincronizar bruto».
- **No disponible en el sitio**: `build` existe pero el dato concreto es `null`
  (p. ej. XP si la celda no mostró la barra, o un stat ausente). Etiqueta gris.
- **Desconocido en la estrategia**: si la pantalla de LEVEL UP trae una opción
  sin categoría o sin datos verificables, la estrategia `priority` no adivina:
  pausa con `paused_level_up` y notifica (ver `docs/levelup-priority.md`).
