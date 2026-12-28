# Auditoría de la interfaz (antes del rediseño por modos)

Fecha: 22/12/2026. Alcance: panel web `mybrute-bot/web` y APIs que consume. Esta
auditoría se hizo antes de introducir el registro `web/ui-registry.js` y los
modos Normal / Avanzado.

## Criterios

- **Esencial**: se usa a diario para saber si el bot funciona y para resolver
  sesión o mejoras. Debe caber en Normal y alcanzarse en 1–2 clics.
- **Ocasional**: se usa al configurar, revisar un problema puntual o cambiar de
  estrategia. Vive en Avanzado.
- **Técnico/riesgo**: afecta a dinero del juego, credenciales, borrado,
  ejecución real, seguridad o infraestructura. Vive en Avanzado, desactivado por
  defecto cuando aplica y con confirmación explícita.

## Pantallas y pestañas

| Pantalla / pestaña | Qué contiene | Clasificación | Motivo |
|---|---|---|---|
| Inicio (`dashboard`) | Estado, alertas, métricas totales, gráficos V/D y XP, últimas ejecuciones, tabla de brutos, botones «Simular» y «Ejecutar real» | Esencial (resumen) + Ocasional/Técnico (gráficos, tablas, simulación) | Es la pantalla diaria, pero la mayoría de tarjetas son de diagnóstico. En Normal queda frase de estado, alertas accionables, resumen de hoy, «Ejecutar ahora» y «Automático». |
| Cuentas (`accounts`) | Añadir cuenta con usuario/contraseña, guardar credenciales cifradas, lista de cuentas, renovar, sincronizar, reintroducir credenciales, login asistido, borrar credenciales, eliminar cuenta, estrategia por cuenta, límites, horario por cuenta, tabla de brutos | Añadir/estado/renovar = Esencial; resto = Técnico/riesgo | Añadir cuenta y renovar sesión son tareas frecuentes. Credenciales cifradas, borrado, login asistido y límites son riesgo/técnicos y quedan en Avanzado con confirmación. |
| Brutos (`brutes`) | Subidas pendientes con opciones, tabla de brutos (cuenta, nivel, restantes, V/D, XP, estrategia), historial de subidas, detalle por bruto, estrategia por bruto, perfil y pesos smart | Tarjetas y «Elegir mejora» = Esencial; tablas, historial y motor smart = Ocasional/Técnico | En Normal solo tarjetas simples (nombre, nivel, combates restantes, aviso de subida y botón «Elegir mejora»). Pesos/perfiles y estrategia por bruto pasan a Avanzado. |
| Peleas (`fights`) | Filtros por bruto/rival, resultado, fechas, tamaño de página, seguimiento en directo, historial con visor, exportar CSV/JSON | Últimas peleas y «Ver» = Esencial; filtros y exportaciones = Ocasional | En Normal se muestran las últimas 5 peleas con resultado y «Ver». Filtros, paginación y exportación quedan en Avanzado. |
| Ajustes (`settings`) | Tema, barra compacta, idioma, reducir animaciones, atajos, exportar preferencias, ayuda, restablecer preferencias | Estrategia y horario simple = Esencial; apariencia y accesibilidad = Ocasional; resto = Técnico | Normal muestra estrategia («Recomendada / Preguntarme / Primera opción») y horario simple («Cada día a las…»). Avanzado conserva todo y añade secciones plegables del registro. |
| Crear brutos (`creation`) | Oro, slots, objetivo de brutos, plantilla de nombres, apariencia, compra de slots, historial | Técnico/riesgo | Gasta oro y crea brutos; desactivado por defecto. Solo Avanzado. |
| Torneos (`tournaments`) | Inscripciones diarias por bruto y fecha | Ocasional | Consulta, no tarea diaria. Solo Avanzado. |
| Clan (`clan`) | Alcance social y alternativas | Ocasional | Informativo. Solo Avanzado. |
| Automatización (`automation`) | Scheduler systemd (hora UTC, días, jitter), estado de timers/linger/cron, notificaciones y eventos, probar webhook, DRY_RUN, estrategia global, configuración de solo lectura | Técnico/riesgo | Afecta a ejecuciones reales, webhooks y horarios. En Normal solo queda el interruptor «Automático» y la hora simple. |
| Ejecuciones (`runs`) | Cola de trabajos, historial, reintentos, logs de trabajos, cola de grabaciones | Técnico | Diagnóstico. Solo Avanzado. |
| En vivo (`live`) | Actividad SSE por bruto | Técnico | Diagnóstico en tiempo real. Solo Avanzado. |
| Registros (`logs`) | Log JSONL con filtros y descarga | Técnico | Diagnóstico. Solo Avanzado. |
| Salud del sistema (`system`) | RAM, disco, lock, backups, auditoría, rotación de token, exportaciones | Técnico/riesgo | Infraestructura y seguridad. Solo Avanzado. |

## Navegación y acciones globales

| Elemento | Clasificación | Motivo / decisión |
|---|---|---|
| Búsqueda rápida (`/`) | Esencial | Se conserva en ambos modos; en Avanzado busca también ajustes. |
| Filtro por cuenta | Ocasional | Se conserva; útil con varias cuentas. |
| Tema claro/oscuro | Ocasional | Se conserva en ambos modos. |
| Selector de modo Normal/Avanzado | Esencial | Nuevo conmutador visible en la barra superior, persistido en servidor y localStorage. |
| Botón «Ejecutar real» / «Ejecutar ahora» | Esencial con riesgo | Queda en Normal, pero mantiene confirmación explícita porque juega combates reales. |
| Botón «Simular» (DRY_RUN) | Ocasional | Solo Avanzado. |
| «Renovar sesión» | Esencial | En Normal y en alertas accionables. |
| «Sincronizar», login asistido, reintroducir credenciales | Técnico | Solo Avanzado. |
| «Eliminar cuenta», «Borrar credenciales» | Técnico/riesgo | Solo Avanzado y con confirmación. |
| «Asistente de inicio» | Esencial la primera vez | Se rehace en 3 pasos: añadir cuenta → estrategia → automático, con opción de omitir. |
| Cerrar sesión / rotar token | Cerrar sesión esencial; rotar token técnico/riesgo | Cerrar sesión queda siempre; rotación en Salud del sistema (Avanzado). |

## Ajustes y variables

| Ajuste | Clasificación | Valor por defecto seguro | Dónde queda |
|---|---|---|---|
| Estrategia de mejora | Esencial | Recomendada (smart + solo recomendación; no gasta) | Ajustes Normal |
| Horario simple | Esencial | Desactivado, 00:20 UTC | Inicio y Ajustes Normal |
| Estrategia por bruto/cuenta | Ocasional | Heredar global | Avanzado (Brutos / Cuentas) |
| Perfiles y pesos de build | Técnico | `balanced` | Avanzado (detalle de bruto) |
| Límites y jitter | Técnico | Límite del servidor, jitter 300 s | Avanzado (Automatización / Cuentas) |
| Ventana horaria | Técnico | 00:00–23:59 UTC | Avanzado (.env / Automatización) |
| DRY_RUN | Técnico/riesgo | Simulación activada al restaurar | Avanzado (Automatización) |
| Creación y compra de slots | Técnico/riesgo | Desactivado, sin compras | Avanzado (Crear brutos) |
| Webhooks y eventos | Ocasional | Sin webhook, todos los eventos | Avanzado (Automatización) |
| Logs y eventos | Técnico | `info`, rotación 5 MB × 5 | Avanzado (Registros) |
| Cola de grabaciones | Técnico | Automática | Avanzado (Ejecuciones) |
| Retención y copias | Técnico | 90 días de estado, copias diarias | Avanzado (Salud) |
| Salud del sistema | Técnico | Solo lectura | Avanzado |
| Auditoría y rotación de token | Técnico/riesgo | Auditada, con confirmación | Avanzado (Salud) |
| Credenciales cifradas | Técnico/riesgo | Sin credenciales guardadas | Avanzado (Cuentas), AES-256-GCM, clave fuera del repo |
| Exportaciones | Ocasional | Bajo demanda | Avanzado (Peleas / Sistema / Ajustes) |
| Configuración `.env` no sensible | Técnico | Solo lectura | Avanzado (Automatización) |

## Actualización 2026-12-23 (rediseño v2)

- **Navegación Avanzado:** 14 entradas; se añaden Torneos (reescrita) y Rangos
  (nueva). Normal sigue con 5 secciones: Inicio, Mis brutos, Cuentas, Peleas,
  Ajustes.
- **Torneos (`tournaments`):** resumen (resultados verificados y tasa global,
  inscritos para el siguiente, última lectura), torneo de hoy, historial con
  búsqueda/orden/paginación y exportación CSV/JSON, tasa de éxito por bruto y
  gráfico SVG ligero. Eventos SSE en vivo.
- **Rangos (`ranks`):** escalera de 12 rangos, progreso por bruto, requisitos
  verificados y línea de tiempo de ascensos/reinicios.
- **Ficha de bruto (`brutes`):** cabecera con retrato oficial o avatar genérico
  con motivo, nombre, rango, nivel, XP; stats con barras; rejillas de armas,
  habilidades y mascotas; botón «Capturar personaje»; historial de mejoras y
  combates. Origen del build visible (`cell_dom`/`cell_data`/`unknown`).
- **Insignia de rango** en las tarjetas de bruto en modo Normal.
- **Ajustes:** nueva opción de estrategia «Máxima prioridad (mascotas ›
  habilidades › armas › stats)» en Normal y ajuste avanzado equivalente.
- Sistema de diseño y crítica formal en `docs/design-critique.md`; capturas
  nuevas en `docs/screenshots/` (`escritorio-*`, `movil-*`).
