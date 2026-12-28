// Logger estructurado (JSONL) a consola y archivo rotativo por tamaño.
// Incluye timestamp ISO y runId en cada línea. Redacta claves sensibles.

import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SECRET_KEY = /pass(word)?|secret|token|cookie|authorization|webhook/i;

export interface LoggerOptions {
  runId: string;
  level: LogLevel;
  dir: string;
  maxBytes: number;
  maxFiles: number;
  console?: boolean;
}

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 4000 ? `${value.slice(0, 4000)}…[truncado]` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack?.slice(0, 4000) };
  }
  if (depth > 5) return '[profundidad máxima]';
  if (typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactValue(item, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(key)) {
        out[key] = '[redactado]';
      } else {
        const clean = redactValue(entry, depth + 1, seen);
        if (clean !== undefined) out[key] = clean;
      }
    }
    return out;
  }
  return String(value);
}

function redact(fields: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!fields) return undefined;
  return redactValue(fields, 0, new WeakSet<object>()) as Record<string, unknown>;
}

function fileSize(filePath: string): number {
  try {
    return existsSync(filePath) ? statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

export class Logger {
  private readonly runId: string;
  private readonly threshold: number;
  private readonly consoleEnabled: boolean;
  private readonly filePath: string;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private size: number;
  private writeFailed = false;

  constructor(options: LoggerOptions) {
    this.runId = options.runId;
    this.threshold = LEVEL_WEIGHT[options.level];
    this.consoleEnabled = options.console ?? true;
    this.maxBytes = Math.max(1024, options.maxBytes);
    this.maxFiles = Math.max(0, options.maxFiles);
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(options.dir, 'mybrute-bot.log');
    this.size = fileSize(this.filePath);
    this.rotateIfNeeded(0);
  }

  debug(message: string, fields?: Record<string, unknown>): void {
    this.write('debug', message, fields);
  }

  info(message: string, fields?: Record<string, unknown>): void {
    this.write('info', message, fields);
  }

  warn(message: string, fields?: Record<string, unknown>): void {
    this.write('warn', message, fields);
  }

  error(message: string, fields?: Record<string, unknown>): void {
    this.write('error', message, fields);
  }

  private write(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < this.threshold) return;
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      runId: this.runId,
      msg: message,
    };
    const data = redact(fields);
    if (data && Object.keys(data).length > 0) entry.data = data;
    let line: string;
    try {
      line = `${JSON.stringify(entry)}\n`;
    } catch {
      line = `${JSON.stringify({ ts: entry.ts, level, runId: this.runId, msg: message, data: { serializationError: true } })}\n`;
    }
    if (this.consoleEnabled) process.stdout.write(line);
    try {
      const bytes = Buffer.byteLength(line, 'utf8');
      this.rotateIfNeeded(bytes);
      appendFileSync(this.filePath, line, { encoding: 'utf8', mode: 0o600 });
      this.size += bytes;
    } catch (err) {
      // Un fallo de disco no debe tumbar la ejecución; se avisa una sola vez por stderr.
      if (!this.writeFailed) {
        this.writeFailed = true;
        process.stderr.write(`[logger] No se pudo escribir el log: ${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  }

  private rotateIfNeeded(incomingBytes: number): void {
    if (this.size === 0) return;
    if (this.size + incomingBytes <= this.maxBytes) return;
    if (this.maxFiles === 0) {
      rmSync(this.filePath, { force: true });
      this.size = 0;
      return;
    }
    try {
      rmSync(`${this.filePath}.${this.maxFiles}`, { force: true });
      for (let i = this.maxFiles - 1; i >= 1; i -= 1) {
        const from = `${this.filePath}.${i}`;
        if (existsSync(from)) renameSync(from, `${this.filePath}.${i + 1}`);
      }
      if (existsSync(this.filePath)) renameSync(this.filePath, `${this.filePath}.1`);
    } catch {
      // Si la rotación falla, se sigue escribiendo en el archivo actual.
    }
    this.size = 0;
  }
}
