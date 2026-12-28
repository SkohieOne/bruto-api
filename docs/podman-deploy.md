# Despliegue Podman (rama `deepseek`)

Instancia aislada de La Bruta en un contenedor Podman rootless. No toca `~/mybrute-bot`, `labruta-web.service` ni el puerto `3000`.

- Rama: `deepseek`
- Directorio: `~/elbruto-deepseek`
- Imagen: `localhost/labruta-deepseek:deepseek` (Node 24 + Chromium de Playwright)
- Panel: `127.0.0.1:3100` en la VM, publicado solo en loopback
- Datos: `data/`, `logs/`, `backups/` y `certs/` del repo montados como volúmenes
- Unidad systemd de usuario: `labruta-deepseek.service` (generada por Quadlet desde `config/podman/labruta-deepseek.container`)

## Acceso desde Windows

```bash
ssh -N -L 3100:127.0.0.1:3100 labruta
```

Abre `http://127.0.0.1:3100` y entra con el token de administración:

```bash
grep ^WEB_ADMIN_TOKEN= ~/elbruto-deepseek/.env
```

## Operación diaria

```bash
# Reconstruir tras cambios de código y reiniciar con comprobación de salud
bash ~/elbruto-deepseek/scripts/podman-rebuild.sh

# Estado y logs
systemctl --user status labruta-deepseek.service
journalctl --user -u labruta-deepseek -f

# Salud
curl -fsS http://127.0.0.1:3100/api/health

# Tras cambiar .env (reiniciar para recargar variables)
systemctl --user restart labruta-deepseek.service

# Parar / arrancar
systemctl --user stop labruta-deepseek.service
systemctl --user start labruta-deepseek.service
```

## Bot dentro del contenedor

El panel lanza el bot dentro del mismo contenedor. Para ejecuciones manuales:

```bash
podman exec -it labruta-deepseek node dist/index.js --dry-run
podman exec -it labruta-deepseek node dist/index.js --account <id>
```

## Programación automática (scheduler interno)

Dentro del contenedor no hay systemd de usuario. El panel usa su scheduler interno con `SCHEDULER_MODE=internal` en `.env` y `SCHEDULER_CTL=off` (evita invocar `systemctl`):

- Se activa y configura desde `Automatización → Scheduler` (horario global y horario por cuenta).
- Calcula la próxima ejecución en UTC, la muestra en el panel y encola un trabajo `scheduled` en la cola del propio panel (mismo lockfile y límites que el resto).
- El jitter se aplica dentro de `scripts/run-scheduled.mjs`, igual que con systemd.
- No requiere `loginctl enable-linger` ni cron en el host. El scheduler vive mientras el contenedor esté arrancado; si el contenedor está parado en la hora programada, esa ejecución no se recupera.
- Respeta `DRY_RUN=true`: en simulación el trabajo programado no juega de verdad.

## Actualizar la rama

```bash
cd ~/elbruto-deepseek
git pull --ff-only
bash scripts/podman-rebuild.sh
```

## Alternativa con podman-compose

La unidad Quadlet es la vía principal. Para arrancar sin systemd:

```bash
cd ~/elbruto-deepseek
podman-compose -f compose.yaml up -d --build
podman-compose -f compose.yaml down
```

No mezcles ambas vías a la vez: usan el mismo nombre de contenedor y el mismo puerto `3100`.
