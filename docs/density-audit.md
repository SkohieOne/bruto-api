# Auditoría de densidad — Automatización y Salud del sistema (Avanzado)

Fecha: 2026-12-24
Alcance: solo interfaz `web/` en modo Avanzado. No cambia la lógica de automatización, la API ni los textos de Normal.
Capturas del estado anterior: `before-avanzado-automatizacion-escritorio.png`, `before-avanzado-automatizacion-movil.png`, `before-avanzado-sistema-escritorio.png`, `before-avanzado-sistema-movil.png`.

## 1. Diagnóstico

- **Automatización**: 5 bloques y ~45 controles/datos visibles a la vez. Todo está abierto: pasos, flujo, última actividad, formulario de horario, 6 tarjetas de estado, 3 destinos, 9 eventos, parámetros y 6 filas de solo lectura. En móvil ocupa más de 4 pantallas y media.
- **Salud del sistema**: 5 bloques y ~40 datos/acciones visibles a la vez. La salud ocupa 8 tarjetas seguidas, después cuentas y archivos, seguridad con 8 filas, backups, auditoría de 10 filas y el botón de rotar token al mismo nivel visual que el resto. En móvil supera 5 pantallas.
- **Ruido**: títulos y ayudas repiten lo mismo (por ejemplo «estado de la programación» dentro de la tarjeta de horario, o el texto de `.env` repetido en notificaciones y parámetros). La acción de riesgo de Sistema (rotar token) está dentro de Seguridad, no al final.
- **Lo que no se toca**: los interruptores de Normal, sus textos y el orden del flujo. El modo Normal conserva el DOM y el comportamiento actual.

## 2. Inventario — Automatización (Avanzado)

Frecuencia estimada: **alta** = uso semanal, **media** = ajuste ocasional, **baja** = consulta o configuración puntual.

| Bloque / campo / acción | ID o selector | Qué hace | Frecuencia | Se puede agrupar |
| --- | --- | --- | --- | --- |
| Interruptor Actualizar datos | `#auto-step-sync` | Activa la sincronización automática de datos del sitio | Alta | Sí: «Qué hace el bot» |
| Interruptor Combates diarios | `#auto-step-fights` | Activa los combates diarios | Alta | Sí: «Qué hace el bot» |
| Interruptor Subida de nivel automática | `#auto-step-levelUp` | Resuelve mejoras pendientes | Alta | Sí: «Qué hace el bot» |
| Interruptor Inscripción a torneo | `#auto-step-tournament` | Inscribe en el torneo diario | Alta | Sí: «Qué hace el bot» |
| Estado de guardado de pasos | `#automation-saved` | Mensaje de guardado de interruptores | Alta | Junto a los pasos |
| Orden del flujo (5 pasos) | `#automation-flow` | Muestra el orden real de ejecución | Baja | Sí: «Flujo y última actividad» |
| Última acción por paso (4 filas) | `#automation-last` | Última actividad registrada por paso | Media | Sí: «Flujo y última actividad» |
| Nota de precedencia + enlace Ajustes | `[data-goto-tab="settings"]` | Explica precedencia y lleva a Ajustes | Baja | Sí: «Flujo y última actividad» |
| Recargar estado del scheduler | `#sched-reload` | Relee el scheduler sin guardar | Baja | Sí: «Horario» |
| Activar ejecución programada | `#sched-enabled` | Activa el horario diario (confirma al guardar) | Media | Sí: «Horario» |
| Hora (UTC) | `#sched-time` | Hora de ejecución programada | Media | Sí: «Horario» |
| Jitter máximo | `#sched-jitter` | Espera aleatoria máxima en segundos | Baja | Sí: «Horario» |
| Días de ejecución (7) | `input[name="sched-day"]` | Días activos del horario | Baja | Sí: «Horario» |
| Guardar y aplicar timer | `#sched-save` | Guarda horario y aplica timers | Media | Sí: «Horario» |
| Nota de cambios sin aplicar | `#sched-note` | Avisa de cambios pendientes | Baja | Sí: «Horario» |
| Resultado de aplicar timer | `#sched-result` | Muestra unidades, errores y avisos | Baja | Sí: «Horario» |
| Estado de la programación (6 tarjetas) | `#scheduler-info` | Horario, timer usuario, timer sistema, linger/cron, unidades y horarios por cuenta | Baja | Sí: «Estado y entorno» |
| Webhook principal | `#webhooks-list` | Estado del webhook principal | Baja | Sí: «Notificaciones → Destinos» |
| Telegram | `#webhooks-list` | Estado de Telegram | Baja | Sí: «Notificaciones → Destinos» |
| Webhook de LEVEL UP | `#webhooks-list` | Estado del webhook de subidas | Baja | Sí: «Notificaciones → Destinos» |
| Probar webhook | `#webhook-test-btn` | Envía un evento de prueba | Baja | Sí: «Notificaciones → Destinos» |
| Resultado de prueba | `#webhook-test-result` | Resultado HTTP por canal | Baja | Sí: «Notificaciones → Destinos» |
| Eventos de aviso (9) | `input[name="notify-event"]` | Elige qué eventos generan aviso | Baja | Sí: «Notificaciones → Eventos por tipo» (4 subgrupos) |
| Guardar eventos | `#notify-form button[type="submit"]` | Guarda la selección de eventos | Baja | Sí: «Notificaciones» |
| Modo de ejecución (DRY_RUN) | `#setting-dryrun` | Simulación o combates reales; real pide confirmación | Media | Sí: «Parámetros y modo de ejecución» (riesgo) |
| Estrategia LEVEL UP global | `#setting-strategy` | Estrategia de mejora global | Media | Sí: «Parámetros y modo de ejecución» |
| Guardar parámetros | `#settings-save` | Guarda modo y estrategia | Media | Sí: «Parámetros y modo de ejecución» |
| Configuración de solo lectura (6 filas) | `#settings-readonly` | URL, escucha, TLS, proxy, jitter y eventos | Baja | Sí: «Estado y entorno» |

Total de campos/acciones inventariados: **31** (sin contar los 5 pasos del flujo ni las 6 tarjetas de estado como campos).

## 3. Inventario — Salud del sistema (Avanzado)

| Bloque / campo / acción | ID o selector | Qué hace | Frecuencia | Se puede agrupar |
| --- | --- | --- | --- | --- |
| Actualizar | `#health-refresh` | Recarga salud, backups y auditoría | Media | Sí: resumen superior |
| Servicio | `#health-root` | Versión, PID, Node, plataforma y uptime | Media | Sí: «Salud y servicio → Servicio» |
| Memoria RAM | `#health-root` | Porcentaje, uso y memoria del proceso | Media | Sí: «Salud y servicio → Servicio» |
| Disco | `#health-root` | Porcentaje, libre y ruta | Media | Sí: «Salud y servicio → Servicio» |
| Lock del bot | `#health-root` | Activo, huérfano o libre | Alta | Sí: resumen + «Salud y servicio → Servicio» |
| Trabajo en curso | `#health-root` | Trabajo activo y cola | Media | Sí: «Salud y servicio → Actividad» |
| Sesiones del panel | `#health-root` | Sesiones activas y login guiado | Baja | Sí: «Salud y servicio → Actividad» |
| Scheduler | `#health-root` | Estado de timers de usuario/sistema y linger | Baja | Sí: «Salud y servicio → Actividad» |
| Copias de seguridad (resumen) | `#health-root` | Número de copias y última | Media | Sí: resumen + «Salud y servicio → Actividad» |
| Cuentas del juego | `#health-extra` | Estado de sesión, comprobación y sync por cuenta | Media | Sí: «Cuentas y archivos» |
| Archivos de datos (6) | `#health-extra` | Tamaño y modificación de archivos de estado | Baja | Sí: «Cuentas y archivos» |
| Seguridad de la sesión (8 filas) | `#security-info` | Cookie, expiración, duración, CSRF, conexión, TLS/proxy, bloqueo y actor | Baja | Sí: «Seguridad de la sesión» (2 subgrupos) |
| Abrir asistente | `#open-onboarding` | Reabre el asistente de inicio | Baja | Sí: «Seguridad de la sesión» |
| Copias de seguridad (lista) | `#backups-root` | Lista de backups, tamaño y retención | Baja | Sí: «Copias de seguridad» |
| Crear backup | `#backup-now` | Encola un backup nuevo | Baja | Sí: «Copias de seguridad» |
| Filtrar auditoría por acción | `#audit-action` | Filtra la tabla por tipo de acción | Baja | Sí: «Auditoría de acciones» |
| Tabla de auditoría | `#audit-table` | Búsqueda, orden, paginación y detalle de acciones | Baja | Sí: «Auditoría de acciones» |
| Rotar token de administración | `#rotate-token-btn` | Genera token nuevo, cierra otras sesiones y lo muestra una vez; confirma | Baja | Sí: «Acciones de riesgo» (al final) |

Total de campos/acciones inventariados: **18** (la tabla de auditoría cuenta como un campo compuesto).

## 4. Estructura propuesta antes de implementar

### Automatización (Avanzado)

Orden de lectura: **resumen → qué hace el bot → flujo y última actividad → horario → estado y entorno → notificaciones → parámetros y modo de ejecución**.

1. **Resumen siempre visible** (no plegable): frase de estado («Automatización completa/parcial/desactivada…») y 3 datos clave: pasos activos, horario, avisos.
2. **Qué hace el bot** — abierta por defecto. Solo los 4 interruptores y su estado de guardado.
3. **Flujo y última actividad** — cerrada. Dos subsecciones: orden del flujo y última acción por paso; nota de precedencia al final.
4. **Horario** — cerrada. Formulario (activar, hora, jitter, días), recargar, guardar/aplicar, nota y resultado.
5. **Estado y entorno** — cerrada. Dos subsecciones: estado de la programación (6 tarjetas) y entorno de solo lectura (6 filas).
6. **Notificaciones** — cerrada. Dos subsecciones: destinos + probar webhook, y eventos de aviso agrupados en 4 subgrupos (sesión, mejoras/límites, errores, cierre) + guardar. Ningún subgrupo supera 3 casillas.
7. **Parámetros y modo de ejecución** — cerrada y al final, marcada como riesgo. Agrupa modo simulación/real (confirmación al pasar a real) y estrategia global.

### Salud del sistema (Avanzado)

Orden de lectura: **resumen → salud y servicio → cuentas y archivos → seguridad de la sesión → copias de seguridad → auditoría de acciones → acciones de riesgo**.

1. **Resumen siempre visible** con «Actualizar»: frase de estado y 3 datos clave (RAM, disco, lock).
2. **Salud y servicio** — abierta por defecto. Subsecciones «Servicio» (servicio, RAM, disco, lock) y «Actividad» (trabajo, sesiones, scheduler, copias).
3. **Cuentas y archivos** — cerrada. Cuentas del juego y archivos de datos.
4. **Seguridad de la sesión** — cerrada. Dos subgrupos de filas y «Abrir asistente».
5. **Copias de seguridad** — cerrada. Lista, retención y «Crear backup».
6. **Auditoría de acciones** — cerrada. Filtro y tabla completa.
7. **Acciones de riesgo** — cerrada y al final. Rotar token con su confirmación.

### Componentes y accesibilidad

- Cada sección usa `button` con `aria-expanded` y `aria-controls`, y un panel `role="region"` con `aria-labelledby` y `hidden` cuando está cerrado. Teclado nativo (Tab, Enter, Espacio) y foco visible del sistema.
- Se reutilizan tarjeta, badge, campo, botón, alerta, tabla, `kv-list`, `health-grid`, `scheduler-grid` y los tokens existentes. Solo se añaden clases de sección plegable y resumen con variables CSS.
- `prefers-reduced-motion` mantiene sin animación la rotación del icono.
- Los textos de Normal no cambian: el modo Normal conserva su plantilla y su copy.

## 5. Tabla antes / después

| Pantalla | Antes | Después |
| --- | --- | --- |
| Automatización | 1 card de pasos + flujo + última acción + 2 cards de horario/estado + 2 cards notificaciones + 2 cards parámetros/entorno, todo visible | Resumen + 6 secciones plegables (solo «Qué hace el bot» abierta) |
| Salud del sistema | Texto + botón + 8 tarjetas + 2 cards de datos + 2 cards seguridad/backups + tabla, todo visible | Resumen + 6 secciones plegables (solo «Salud y servicio» abierta) |
| Secciones con más de 6 campos | Horario, notificaciones y parámetros sin subdividir | Notificaciones en 4 subgrupos de eventos; estado/entorno y seguridad en 2 subsecciones |
| Acciones de riesgo | Mezcladas (modo real dentro de parámetros; rotar token dentro de seguridad) | Bloque final propio en ambas pantallas, con confirmación |
| Títulos y ayudas | Repetidos entre cabecera y contenido | Un título por sección y una frase corta de descripción |

## 6. Campos que deben seguir accesibles

La prueba de inventario y los e2e comprueban que siguen existiendo y son accesibles al abrir su sección:

- Automatización: `auto-step-sync`, `auto-step-fights`, `auto-step-levelUp`, `auto-step-tournament`, `automation-flow`, `automation-last`, `sched-reload`, `sched-enabled`, `sched-time`, `sched-jitter`, `sched-days`, `sched-save`, `sched-note`, `sched-result`, `scheduler-info`, `webhooks-list`, `notify-events`, `webhook-test-btn`, `webhook-test-result`, `setting-dryrun`, `setting-strategy`, `settings-save`, `settings-readonly`, `settings-form`, `notify-form`.
- Salud del sistema: `health-refresh`, `health-root`, `health-extra`, `security-info`, `open-onboarding`, `backups-root`, `backup-now`, `audit-action`, `audit-table`, `rotate-token-btn`, `system-summary`.

## 7. Capturas entregadas

- Antes: `before-avanzado-automatizacion-escritorio.png`, `before-avanzado-automatizacion-movil.png`, `before-avanzado-sistema-escritorio.png`, `before-avanzado-sistema-movil.png`.
- Después: `after-avanzado-automatizacion-escritorio.png`, `after-avanzado-automatizacion-movil.png`, `after-avanzado-sistema-escritorio.png`, `after-avanzado-sistema-movil.png`.

## 8. Revisión de capturas y problemas restantes

- **Corregido durante la revisión**: si el modo Avanzado ya estaba guardado al abrir el panel, Automatización montaba la plantilla Normal (se veía en las capturas «antes»). `show()` ahora sincroniza el modo y monta la plantilla Avanzado real; las capturas «después» ya muestran el resumen y las secciones plegables.
- **Texto revisado**: el paso «Actualizar datos» usa la misma etiqueta en Normal y Avanzado; las descripciones técnicas (`TTL`, `DRY_RUN`) quedan solo en Avanzado.
- **Móvil**: los resúmenes apilan sus 3 badges sin desbordes horizontales; las secciones cerradas reducen Automatización de más de 4 pantallas a ~2 y Sistema de más de 5 a ~2,6.
- **Pendiente/preexistente**: la tabla de auditoría mantiene su scroll horizontal interno en móvil cuando se abre la sección; no se corta la pantalla completa, pero las columnas «Acción/Objetivo/Resultado» siguen requiriendo desplazamiento lateral.
- **Pendiente/preexistente**: en Automatización Avanzado, las tarjetas de estado de la programación muestran rutas largas (`~/.config/systemd/user`) que en móvil parten en varias líneas; se conservan íntegras dentro de la sección plegable.
- **Detalle visual**: en la sección «Entorno del servidor» la URL del sitio se sale un poco del flujo en móvil si se abre; el contenedor tiene `overflow-wrap` del panel y no genera scroll horizontal de página.
- **Artefacto de captura**: las capturas temporales de secciones desplegadas a página completa duplican la barra lateral fija por cómo Playwright captura `position: fixed`; no ocurre en el navegador real y no se incluye como entrega.
