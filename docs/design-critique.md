# Crítica de diseño formal y rediseño del panel

Fecha: 2026-12-23. Alcance: panel web `mybrute-bot/web` (modos Normal y Avanzado
definidos en `web/ui-registry.js`). Revisión de accesibilidad y microcopy hecha
sobre el código y las capturas de `docs/screenshots/` (escritorio 1440×900 y
móvil 390×844).

## 1. Punto de partida (auditoría)

Problemas concretos detectados antes del rediseño:

| # | Área | Problema | Severidad |
| --- | --- | --- | --- |
| 1 | Jerarquía | Inicio, Brutos y Ajustes mezclaban tareas diarias con diagnóstico (tablas densas, pesos del motor, gráficos) sin separación visual clara. | Alta |
| 2 | Tokens | Colores y espaciados definidos de forma dispersa; elevación y radios inconsistentes entre tarjetas, tablas y diálogos; modo claro con sombras heredadas del oscuro. | Media |
| 3 | Componentes | Badges, estados vacíos, skeletons y tablas replicaban estilos con pequeñas diferencias; contraste de texto atenuado en el límite AA. | Media |
| 4 | Foco por tarea | Torneos tenía solo una tabla de inscripciones; no respondía «¿cómo va hoy?», «¿cómo rinde este bruto?» ni «¿qué pasó ayer?». | Alta |
| 5 | Rangos | Inexistente: el rango se perdía entre los atributos del bruto y un reinicio de nivel parecía un fallo. | Alta |
| 6 | Ficha de bruto | Mostraba datos y tablas, pero no el personaje ni sus armas/habilidades/mascotas de forma legible; los stats eran números sueltos. | Alta |
| 7 | Móvil | Tablas anchas obligaban a desplazamiento horizontal; la navegación en drawer no cerraba siempre al cambiar de sección; secciones nuevas no tenían layout propio. | Media |
| 8 | Micro-interacciones | Transiciones dispares y sin una regla común para `prefers-reduced-motion` en componentes nuevos. | Baja |
| 9 | Microcopy | Mensajes mezclaban inglés y español (`unknown`, nombres de estrategia en crudo) y no explicaban qué significa un dato ausente. | Media |

## 2. Decisiones del rediseño

### 2.1 Tokens

Se consolidaron en `web/styles.css` (`:root` y `[data-theme='light']`):

- **Color:** superficie (`--surface`, `--surface-2`, `--surface-3`), texto
  (`--text`, `--text-2`, `--muted`), borde (`--border`, `--border-soft`),
  acento (`--accent`, `--accent-strong`, `--accent-soft`, `--accent-text`) y
  tonos semánticos (`--success`, `--warning`, `--danger`, `--info`, `--violet`)
  con sus variantes `-soft`/`-text`.
- **Elevación:** `--elev-1`, `--elev-2`, `--elev-3` (valores propios en oscuro y
  más suaves en claro).
- **Radio:** `--r-sm`, `--r-md`, `--r-lg`, `--r-full`, `--radius-card`.
- **Espaciado:** escala `--sp-1..6`.
- **Tipografía:** `--font-sans` para UI y `--font-mono` para cifras/fechas.
- **Movimiento:** `--transition-fast` (140 ms) y `--transition-base` (220 ms),
  desactivados globalmente con `prefers-reduced-motion: reduce` (regla ya
  existente) y en los componentes nuevos.

### 2.2 Componentes reutilizables

Tarjetas (`.card`, `.card-head`), tablas (`.table`, `.data-table`,
`.table-scroll`), badges (`badge()` con icono y tono), pestañas (`.tab`,
`.nav-item`), diálogo (`#modal` con trampa de foco y `aria-modal`), toasts
(`#toast-container`), skeletons (`skeletonCards`, `skeletonTable`), estados
vacíos (`emptyState`), barras (`stat-bar-row`, `rank-progress`), escalera
(`rank-ladder`, `rank-step`), rejillas (`item-groups`, `item-grid`), gráfico SVG
(`chart-svg`, `chart-bar`, `chart-line`, `chart-axis`, `chart-label`) y ficha
(`brute-profile`, `brute-portrait`, `portrait-fallback`). La iconografía es un
sprite SVG propio (`#i-*`), con iconos nuevos `i-crown`, `i-paw`, `i-sword`,
`i-heart`, `i-chart`, `i-image`, `i-medal`.

### 2.3 Jerarquía y modos

- **Normal** mantiene exactamente 5 secciones: Inicio, Mis brutos, Cuentas,
  Peleas, Ajustes. Las tarjetas de bruto muestran ahora la **insignia de rango**
  junto al nivel y los combates restantes.
- **Avanzado** añade Torneos y Rangos (14 entradas en la navegación) con
  subtítulo propio en la barra superior, sin tocar el resto de vistas.
- Cada sección nueva abre con: resumen en tarjetas (3 métricas) → contenido
  principal → detalle histórico. La ficha de bruto coloca el personaje y las
  estadísticas en la primera tarjeta, antes del historial.

### 2.4 Ficha de bruto

- Retrato oficial capturado con Playwright (`data/portraits/<bruto>.png`, uso
  privado del propietario, retención 30 días, máximo 8 MB) o **avatar SVG
  genérico propio** con el motivo legible (`element_not_found`,
  `element_not_visible`, etc.).
- Stats en **barras** con valor numérico y `role="meter"`; `unknown` cuando el
  dato falta.
- Armas, habilidades y mascotas en rejillas de etiquetas con contador; el origen
  del build (`cell_dom`, `cell_data`, `unknown`) se muestra en texto.
- Botón «Capturar personaje» con estado `disabled` durante la captura y toast de
  éxito/fallo.

### 2.5 Responsive y accesibilidad

- Nuevo punto de ruptura a 720 px: la ficha pasa a una columna, el retrato se
  centra a 132 px y las barras reducen la columna de etiqueta.
- Torneos y Rangos usan tablas con `.table-scroll` dentro de tarjetas y
  rejillas `auto-fit`, sin desbordamiento horizontal a 390 px (comprobado en
  `tests/e2e/features.e2e.mjs`).
- En móvil la navegación usa el drawer con `#menu-btn`, `#sidebar-close` y
  `#drawer-backdrop`; al elegir sección se cierra.
- Foco visible, `aria-current` en la navegación, `aria-live` en tablas de
  torneos, `role="progressbar"` con `aria-valuenow` en el progreso de rango,
  `role="list"` en la escalera y textos alternativos en retratos.
- Contraste AA: los textos atenuados usan `--muted` sobre superficies propias y
  los tonos semánticos usan el par `-text` sobre `-soft`.

### 2.6 Microcopy (español)

- «Resultados verificados», «Inscritos para el siguiente», «Última lectura del
  historial»; en el historial, columna «Lectura» distingue `DOM`, «Inscripción»
  y «Backfill».
- Cuando falta un dato se escribe **unknown** de forma explícita y se explica el
  motivo («el sitio no las muestra en la celda»).
- Errores de captura: «No se pudo capturar el personaje: `<motivo>`. Se muestra
  un avatar genérico.»
- Estrategia `priority`: «Máxima prioridad — mascotas › habilidades › armas ›
  stats», con pista «Prioridad fija… Si una opción no se puede validar, se pausa
  y te avisa.»

## 3. Verificación visual

Capturas generadas por `tests/e2e/features.e2e.mjs` (semilla determinista,
nunca contra el sitio real):

- Escritorio: `docs/screenshots/escritorio-torneos.png`,
  `escritorio-rangos.png`, `escritorio-ficha-bruto.png`,
  `escritorio-ficha-bruto-capturada.png`.
- Móvil (390×844): `docs/screenshots/movil-torneos.png`,
  `movil-rangos.png`, `movil-ficha-bruto.png`.

Comparación con la crítica: desaparecen las tablas sin contexto en Torneos
(ahora hay resumen, hoy, historial filtrable, tasa por bruto y gráfico), el
rango deja de ser un número suelto y el reinicio de nivel se explica como parte
del ascenso, y la ficha responde de un vistazo «quién es, cómo va y qué tiene».
