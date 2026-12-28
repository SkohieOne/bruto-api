# Crítica de diseño — panel de La Bruta (ronda 2)

Fecha: 2026-12-24
Alcance: solo interfaz `web/` (escritorio 1440×900 y móvil 390×844; modos Normal y Avanzado).
Evidencia: capturas `before-*` en `docs/screenshots/`, tomadas con `scripts/capture-panel-ui.mjs` contra el panel real en modo solo lectura.

## 1. Resumen ejecutivo

El panel ya tiene una base sólida: tokens de color y espaciado, componentes propios, iconos SVG sin dependencias, modos Normal/Avanzado y buen comportamiento de teclado. El problema no es la falta de sistema, sino que la capa visual se quedó a medio camino entre una consola técnica y un producto para el día a día:

- La barra superior no cabe a 1440 px y se rompe en móvil.
- En Normal todavía se cuelan términos técnicos (`TTL`, `DRY_RUN`).
- Inicio ocupa solo el centro-izquierda en escritorio, mientras las tarjetas de bruto anidan bordes y dejan media pantalla vacía.
- El estado global del bot vive en la barra lateral, lejos de la decisión principal, y se duplica con «En vivo» y el título de página.

La dirección propuesta es **consola calmada**: superficies neutras, un solo acento índigo, color reservado para estado, tipografía más contenida, menos cajas dentro de cajas y una barra superior que prioriza estado → acción → filtros.

## 2. Problemas priorizados

### P0 — bloquean el uso diario

1. **Barra superior cortada en escritorio (1440 px).**
   Evidencia: `before-normal-brutos-escritorio.png`, `before-avanzado-automatizacion-escritorio.png`.
   El selector de cuenta se corta («Todas la…») y en Avanzado desaparece. La causa es un `.topbar-actions` sin `flex-shrink` controlado compitiendo con un título/subtítulo largo y el buscador.
   Impacto: el filtro de cuenta deja de ser legible y parece roto.

2. **Cabecera móvil rota.**
   Evidencia: `before-normal-brutos-movil.png`.
   «Mis brutos» se parte en dos líneas, el conmutador Normal/Avanzado y el botón de tema saltan a una segunda fila sin alineación y el botón de tema queda flotando bajo el título.
   Impacto: la primera impresión en móvil es de interfaz sin terminar.

3. **Alerta de Inicio ilegible en móvil.**
   Evidencia: `before-normal-inicio-movil.png`.
   El título «Sesión de “Cuenta principal” sin comprobar desde hace 24 h» se rompe cada dos palabras porque el botón «Renovar sesión» comparte fila y se queda con casi la mitad del ancho.
   Impacto: la acción más importante del día es la más difícil de leer.

4. **Jerga técnica en modo Normal.**
   Evidencia: `before-normal-automatizacion-escritorio.png`.
   «Sincronización de datos» explica el TTL y «Combates diarios» menciona `DRY_RUN`. El usuario de Normal no necesita esos nombres; necesita entender qué hace el bot por él.
   Impacto: rompe la promesa de modo simple.

5. **Inicio Normal desaprovecha el escritorio.**
   Evidencia: `before-normal-inicio-escritorio.png`.
   El bloque está limitado a 980 px y alineado a la izquierda; a la derecha quedan ~40 % de pantalla vacía. El héroe coloca las acciones debajo del texto en lugar de aprovechar el ancho.
   Impacto: poca información por pantalla y sensación de panel inacabado.

### P1 — fricción y ruido

6. **Títulos y estado duplicados.**
   «Mis brutos» aparece como título de página y como `h2` de la única tarjeta; «Automatización» se repite igual. El estado del bot vive en el pie de la barra lateral, mientras la barra superior solo muestra la conexión SSE («En vivo»).
   Impacto: el usuario tiene que buscar dónde está el estado real.

7. **Tarjetas anidadas y jerarquía plana.**
   Evidencia: `before-normal-brutos-escritorio.png`, `before-normal-brutos-movil.png`.
   Tarjeta exterior → tarjeta de bruto → dos cajas de estadísticas. En tema claro casi todo es blanco sobre blanco con bordes tenues; en oscuro los bordes compiten entre sí.
   Impacto: más marcos que información y un ritmo visual monótono.

8. **Panel Avanzado de Inicio con métricas desequilibradas.**
   Evidencia: `before-avanzado-inicio-escritorio.png`.
   Ocho tarjetas de métrica quedan en 6 + 2; el héroe deja un hueco grande arriba a la derecha y los botones caen abajo.
   Impacto: lectura incómoda y mucho desplazamiento vertical.

9. **Toast de cambio de modo tapa contenido.**
   Evidencia: `before-avanzado-inicio-escritorio.png`, `before-avanzado-sistema-escritorio.png`.
   El aviso «Modo Avanzado activado…» aparece encima de gráficos y tarjetas al cargar capturas y en sesiones normales.
   Impacto: tapa justo lo que el usuario acaba de pedir ver.

10. **Etiquetas en mayúsculas y microtipografía uniforme.**
    Casi todas las métricas usan `11.5px` mayúsculas con tracking; los botones mezclan radios de 8, 10 y 14 px; hay decenas de valores de padding sueltos (`10px`, `11px`, `14px`).
    Impacto: no se percibe una escala tipográfica clara y el sistema se vuelve difícil de mantener.

### P2 — pulido

11. **Tema claro plano.** `#f3f6fb` con tarjetas blancas y bordes `#dfe6f1` da poco contraste entre superficie y fondo; el acento índigo se usa a la vez en botones, navegación activa, enlaces e insignias, así que nada destaca.
12. **Iconografía casi coherente.** El sprite usa trazo 1.9 con esquinas redondeadas, pero el logo es relleno y algunos glifos (`play`, `pause`) son macizos. Conviene reservar el relleno para el logo y unificar el resto en trazo 1.75–1.8.
13. **Estados vacíos desiguales.** Algunos (`#brutes-normal`) tienen acción concreta y otros (paneles vacíos de pendientes, historiales) solo muestran texto.
14. **Radios y sombras mezclados.** Convive `--shadow` con `--elev-1..3` y hardcodes como `0 6px 18px rgba(...)` en el botón primario.

## 3. Criterios de rediseño

1. **Una sola barra superior que quepa.** Título a la izquierda con truncado; acciones a la derecha sin encoger el selector de cuenta; en móvil dos filas intencionadas (menú + título + tema / modo + estado).
2. **Estado global primero.** El estado del bot (En reposo, Completado, Sesión caducada…) pasa a la barra superior como chip persistente, junto al estado de conexión.
3. **Menos marcos, más contenido.** Tarjetas planas con sombra de 1 px, sin cajas dentro de cajas; las métricas pasan a una retícula de 4 columnas en escritorio.
4. **Normal habla de resultados.** Cero siglas en Normal: qué hace, cuándo y qué tienes que hacer tú.
5. **Sistema en variables.** Colores, tipografía, espaciado, radios, elevación, foco y movimiento salen de tokens. Los valores nuevos no van sueltos.
6. **Estados completos y accesibles.** Hover, focus visible, disabled, loading y error con contraste AA en claro y oscuro; `prefers-reduced-motion` respetado.

## 4. Plan asociado

- Tokens v3 (paleta neutra + acento + estado, escala tipográfica, espaciado, radios, elevación, foco, movimiento).
- Shell: barra superior con estado global, búsqueda y cuenta; sidebar más estrecha y limpia; cabecera móvil en dos filas; foco y skip link conservados.
- Inicio Normal a ancho completo: héroe horizontal con acciones a la derecha, alertas con acción debajo en móvil, cuatro métricas del día.
- Brutos Normal: tarjetas planas sin anidado, retícula que llena el ancho, sin título duplicado.
- Automatización Normal: descripciones sin siglas; en Avanzado se mantiene el detalle técnico.
- Componentes: botones, badges, campos, alertas, toasts, diálogo, tablas, skeleton y vacíos con tokens y estados.
- Verificación: typecheck, build, test, e2e del panel, capturas `after-*` y revisión visual comparada.

## 5. Resultado tras el rediseño

Capturas finales: `after-*` (tema claro) y `after-dark-*` (tema oscuro) en `docs/screenshots/`, mismas rutas y viewports que las `before-*`.

### Resuelto

- **Barra superior:** título con una línea y acciones sin encogerse; el selector de cuenta mide 150 px y se lee «Todas las cuentas» a 1440 px. En móvil la cabecera se divide en dos filas intencionadas (menú + título + tema / modo + estado) y el toggle de tema queda anclado arriba a la derecha. El subtítulo largo se trunca con puntos suspensivos, nunca rompe la fila.
- **Estado global:** chip `#global-status` en la barra superior (En reposo, Completado, Sesión caducada…). Se quitó el estado duplicado del pie de la barra lateral; allí queda solo la versión y las acciones de sesión.
- **Inicio Normal:** ocupa todo el ancho; el héroe coloca el mensaje a la izquierda y «Ejecutar ahora» + «Automático» a la derecha; las cuatro métricas del día van en una fila a 1440 px. En móvil el botón y el interruptor se apilan a ancho completo.
- **Alertas:** retícula icono + texto + acción; en móvil la acción baja a una fila propia a ancho completo, de modo que el título ya no se parte cada dos palabras.
- **Mis brutos Normal:** sin título duplicado; tarjetas planas, sin cajas dentro de cajas, con retícula que llena el ancho y altura uniforme (la insignia de rango va bajo el nombre).
- **Automatización Normal:** «Actualizar datos», «Combates diarios», «Subida de nivel automática» e «Inscripción a torneo» se explican sin `TTL` ni `DRY_RUN`; el modo Avanzado conserva el detalle técnico y los nombres de configuración.
- **Paneles Avanzados:** héroe en dos columnas, métricas en retícula de 4 columnas (8 → 4 + 4) y estado global fuera del área de contenido.
- **Sistema visual:** tokens v3 para color, tipografía, espaciado, radios, elevación, foco y movimiento; botones, badges, campos, alertas, toasts, skeletons, tablas y estados vacíos heredan los tokens. Iconos con trazo único 1.8 (relleno solo en el logo).
- **Ajustes:** el selector de tema refleja el tema realmente aplicado al cargar (claro u oscuro), no un valor por defecto distinto.
- **Ruido:** se eliminó el toast al cambiar de modo, que tapaba el contenido recién mostrado.

### Problemas que siguen visibles o quedan como deuda

1. **Tablas anchas en Avanzado móvil.** En `after-avanzado-inicio-movil.png`, las tablas de «Últimas ejecuciones» y «Brutos» tienen desplazamiento horizontal interno y cortan columnas en el borde de la tarjeta. No hay desbordamiento de página, pero conviene añadir una pista visual de «desliza» o una vista de tarjetas para móvil en una siguiente iteración.
2. **Densidad de Avanzado.** Automatización y Salud del sistema siguen siendo pantallas largas y muy técnicas; el rediseño ordena la jerarquía y el espaciado, pero no reduce el número de bloques.
3. **Subtítulos largos.** Algunas secciones avanzadas muestran el subtítulo de la barra superior cortado con puntos suspensivos a 1440 px. Es intencionado para no romper la fila, pero se puede acortar el copy en `ui-registry.js`.
4. **Deuda de estilos heredados.** Quedan reglas antiguas con valores en píxeles sueltos en vistas avanzadas (ficha de bruto, torneos, sistema). Los tokens nuevos las cubren visualmente, pero no se reescribieron todas las reglas de 4000 líneas.
5. **Estados vacíos avanzados.** Los vacíos de Normal ya tienen acción concreta; algunos historiales avanzados aún muestran solo texto y podrían enlazar a la acción que los llena.
6. **Alerta móvil.** El arreglo de alerta en móvil está aplicado por CSS; la captura final no tenía alertas activas en el panel real, así que la validación visual de ese estado concreto queda pendiente (las pruebas e2e cubren el flujo con avisos).

### Verificación

- `npm run typecheck`: correcto.
- `npm run build`: correcto.
- `npm test`: 263 pruebas, 263 correctas.
- `panel.e2e.mjs`: 14/14 correctas (incluye comprobación de Automatización Normal sin jerga).
- `modes.e2e.mjs`: 6/6 correctas (incluye estado global, ancho del selector de cuenta, título móvil en una línea, barra superior sin desborde y tema en la primera fila).
- `features.e2e.mjs`: 8/8 correctas.
- Contraste WCAG de tokens principales: texto/superficie 16.23:1 (oscuro) y 17.28:1 (claro); texto secundario 11.74:1 / 10.03:1; muted 6.99:1 / 5.42:1; botón primario 4.62:1 y hover 5.54:1 (oscuro), 7.13:1 y hover 8.44:1 (claro); peligro 5.47:1 y 6.47:1. Todos ≥ 4.5:1.
- Capturas: 11 pares antes/después en claro + 11 en oscuro (`after-dark-*`), revisadas por pantalla.
