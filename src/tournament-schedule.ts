// Horarios de inscripción en torneos: ventana global (TIME_WINDOW_*) y hora
// preferida con jitter (bruto → cuenta → global). Todo se evalúa en la zona
// horaria del juego (GAME_TIMEZONE).

/** Convierte "HH:MM" en minutos desde medianoche (0..1439); null si no es válido. */
export function hhmmToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number.parseInt(match[1]!, 10) * 60 + Number.parseInt(match[2]!, 10);
}

/** Minutos desde medianoche de una fecha en una zona IANA (p. ej. Europe/Paris). */
export function minutesInTimezone(date: Date, timezone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
    const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
    return (hour % 24) * 60 + minute;
  } catch {
    // Zona inválida: se usa UTC para no bloquear la ejecución.
    return date.getUTCHours() * 60 + date.getUTCMinutes();
  }
}

/** true si la hora actual cae dentro de la ventana horaria global (admite cruce de medianoche). */
export function isWithinTimeWindow(start: string | null | undefined, end: string | null | undefined, date: Date, timezone: string): boolean {
  const from = hhmmToMinutes(start);
  const to = hhmmToMinutes(end);
  if (from === null || to === null) return true;
  const now = minutesInTimezone(date, timezone);
  if (from <= to) return now >= from && now <= to;
  return now >= from || now <= to;
}

/**
 * true si la hora actual cae dentro de la ventana de inscripción preferida:
 * [preferred, preferred + jitter]. Sin hora preferida no hay restricción.
 */
export function isWithinPreferredTournamentWindow(
  preferredTime: string | null | undefined,
  jitterMaxSeconds: number,
  date: Date,
  timezone: string,
): boolean {
  const start = hhmmToMinutes(preferredTime);
  if (start === null) return true;
  const jitterMinutes = Math.max(0, Math.floor(Math.max(0, jitterMaxSeconds) / 60));
  const now = minutesInTimezone(date, timezone);
  const elapsed = (now - start + 1440) % 1440;
  return elapsed <= jitterMinutes;
}
