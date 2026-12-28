#!/usr/bin/env node
// CLI del bot: --dry-run, --headed, --brute=<id>. Cierre limpio en SIGINT/SIGTERM.

import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { MyBruteBot } from './bot.js';
import { loadConfig, type CliOptions } from './config.js';
import { ConfigError, errorMessage } from './errors.js';
import { EventPublisher } from './events.js';
import { Logger } from './logger.js';
import { Notifier } from './notifier.js';
import { StateStore } from './storage.js';
import { deriveBruteStatus, type RunStatus, type RunSummary } from './types.js';

const USAGE = `Uso: mybrute-bot [opciones]

Opciones:
  --dry-run         Simula y registra lo que haría; no envía combates ni inscripciones.
  --headed          Abre Chromium visible (necesario para el login manual asistido).
  --brute=<id>      Procesa solo ese bruto (nombre visible en la URL /:bruto/cell; sin distinguir mayúsculas).
  --account=<id>    Procesa solo los brutos vinculados a esa cuenta del juego (accounts.json).
  --fights-only     Solo combates diarios: omite la inscripción automática en torneos.
  --tournaments-only Solo inscripción en torneos: omite el bucle de combates.
  -h, --help        Muestra esta ayuda.

Variables: copia .env.example a .env y ajusta los valores.

Códigos de salida:
  0   Completado (con o sin errores por bruto), o fuera de ventana horaria.
  1   Fallo inesperado.
  2   Error de configuración o de argumentos.
  3   Sesión requerida/caducada, captcha/2FA, subida de nivel o creación pendiente (pausa).
  4   Pausa por lock, rate limit, HTTP inesperado o selector roto.
  130 Cancelado por SIGINT/SIGTERM.
`;

interface ParsedCli {
  help: boolean;
  options: CliOptions;
}

function parseCli(argv: readonly string[]): ParsedCli {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      'dry-run': { type: 'boolean', default: false },
      headed: { type: 'boolean', default: false },
      brute: { type: 'string' },
      account: { type: 'string' },
      'fights-only': { type: 'boolean', default: false },
      'tournaments-only': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  if (values.help) return { help: true, options: {} };
  return {
    help: false,
    options: {
      dryRun: values['dry-run'] === true,
      headed: values.headed === true,
      brute: values.brute,
      account: values.account,
      fightsOnly: values['fights-only'] === true,
      tournamentsOnly: values['tournaments-only'] === true,
    },
  };
}

function exitCodeForStatus(status: RunStatus): number {
  switch (status) {
    case 'completed':
    case 'completed_with_errors':
    case 'skipped_window':
      return 0;
    case 'paused_auth':
    case 'paused_challenge':
    case 'paused_level_up':
    case 'paused_creation':
      return 3;
    case 'paused_locked':
    case 'paused_rate_limit':
    case 'paused_http':
    case 'paused_selector':
      return 4;
    case 'aborted':
      return 130;
    case 'failed':
    default:
      return 1;
  }
}

function printSummary(summary: RunSummary): void {
  const lines: string[] = [
    '',
    '── Resumen de ejecución ────────────────────────────────────────────',
    `runId: ${summary.runId}`,
    `Estado: ${summary.status}`,
    `Modo: ${summary.mode.dryRun ? 'DRY_RUN' : 'REAL'} · ${summary.mode.headless ? 'headless' : 'headed'} · fecha juego: ${summary.gameDate}`,
    `Brutos: descubiertos=${summary.brutesDiscovered}, seleccionados=${summary.brutesSelected}, procesados=${summary.brutesProcessed}, omitidos=${summary.brutesSkipped}, fallidos=${summary.brutesFailed}`,
    summary.mode.dryRun
      ? `Combates planificados: ${summary.fightsPlanned} (no se envió ninguno)`
      : `Combates: intentados=${summary.fightsAttempted}, completados=${summary.fightsCompleted}, fallidos=${summary.fightsFailed}, omitidos(brutos)=${summary.fightsSkipped}`,
    `Resultados: victorias=${summary.wins}, derrotas=${summary.losses}, xp=${summary.xpGained}`,
    `Torneos: intentados=${summary.tournamentsAttempted}, registrados=${summary.tournamentsRegistered}, omitidos=${summary.tournamentsSkipped}, fallidos=${summary.tournamentsFailed}${summary.mode.dryRun ? `, planificados=${summary.tournamentsPlanned}` : ''}`,
    `Nivel: completados=${summary.levelUpsCompleted}, planificados=${summary.levelUpsPlanned}, pausados=${summary.levelUpsPaused}, fallidos=${summary.levelUpsFailed}`,
    `Creación: brutos=${summary.creationsCompleted ?? 0}, planificados=${summary.creationsPlanned ?? 0}, fallidos=${summary.creationsFailed ?? 0}, slots comprados=${summary.slotPurchasesCompleted ?? 0}, slots planificados=${summary.slotPurchasesPlanned ?? 0}${(summary.creationReasons ?? []).length > 0 ? ` (${summary.creationReasons.join(', ')})` : ''}`,
    `Acciones: ejecutadas=${summary.actionsExecuted}, simuladas=${summary.actionsSimulated}${summary.actionsLimitReached ? ' (límite alcanzado)' : ''}`,
  ];
  if (summary.errors.length > 0) {
    lines.push('Errores:', ...summary.errors.map((entry) => `  - ${entry}`));
  }
  for (const detail of summary.details) {
    const extras: string[] = [];
    if (detail.error) extras.push(detail.error);
    for (const entry of detail.levelUps) {
      if (entry.status === 'completed') {
        extras.push(
          `level-up completado: ${entry.choiceLabel ?? 'mejora'} (nivel ${entry.previousLevel ?? '?'}→${entry.newLevel ?? '?'}, combates desbloqueados=${entry.unlockedFights ?? '?'})`,
        );
      } else if (entry.status === 'planned') {
        extras.push(
          `level-up planificado: ${entry.choiceLabel ?? 'mejora'} (nivel ${entry.previousLevel ?? '?'}→${entry.newLevel ?? '?'})`,
        );
      } else {
        extras.push(`level-up ${entry.status}: ${entry.reason ?? 'sin detalle'}`);
      }
    }
    if (detail.skippedReasons.length > 0) extras.push(detail.skippedReasons.join(', '));
    lines.push(`  · ${detail.brute}: ${deriveBruteStatus(detail)}${extras.length > 0 ? ` — ${extras.join(' | ')}` : ''}`);
  }
  lines.push('────────────────────────────────────────────────────────────────────', '');
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function main(): Promise<number> {
  let cli: ParsedCli;
  try {
    cli = parseCli(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Argumentos inválidos: ${errorMessage(err)}\n\n${USAGE}\n`);
    return 2;
  }
  if (cli.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  let config;
  try {
    config = loadConfig(cli.options);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Error de configuración:\n${err.message}\n`);
      return 2;
    }
    throw err;
  }

  const runId = randomUUID();
  let logger: Logger;
  try {
    logger = new Logger({
      runId,
      level: config.logLevel,
      dir: config.logDir,
      maxBytes: config.logMaxBytes,
      maxFiles: config.logMaxFiles,
    });
  } catch (err) {
    process.stderr.write(`No se pudo inicializar el logger: ${errorMessage(err)}\n`);
    return 2;
  }

  logger.info('cli_started', {
    runId,
    pid: process.pid,
    node: process.version,
    dryRun: config.dryRun,
    headless: config.headless,
    bruteFilter: config.bruteFilter,
    accountFilter: config.accountFilter,
    maxActionsPerRun: config.maxActionsPerRun,
  });

  const store = new StateStore(config.stateFile, logger, config.dryRun);
  const notifier = new Notifier(config, logger, runId);
  const abortController = new AbortController();
  let signalCount = 0;
  const onSignal = (signal: NodeJS.Signals): void => {
    signalCount += 1;
    if (signalCount >= 2) {
      logger.warn('second_signal_force_exit', { signal });
      process.exit(130);
    }
    logger.warn('signal_received', { signal, message: 'Cierre limpio en curso; envía la señal otra vez para forzar.' });
    abortController.abort();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  let summary: RunSummary;
  try {
    const events = new EventPublisher({
      file: config.eventsFile,
      maxBytes: config.eventMaxBytes,
      maxFiles: config.eventMaxFiles,
      runId,
      onError: (message) => logger.warn('events_publish_failed', { message }),
    });
    const bot = new MyBruteBot({
      config,
      logger,
      store,
      notifier,
      runId,
      signal: abortController.signal,
      events,
    });
    summary = await bot.run();
  } catch (err) {
    logger.error('fatal_unhandled', { error: errorMessage(err), stack: err instanceof Error ? err.stack : undefined });
    process.stderr.write(`Error fatal no controlado: ${errorMessage(err)}\n`);
    return 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }

  printSummary(summary);
  const exitCode = exitCodeForStatus(summary.status);
  logger.info('run_finished', { status: summary.status, exitCode });
  return exitCode;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    process.stderr.write(`Error fatal: ${errorMessage(err)}\n`);
    process.exitCode = 1;
  });
