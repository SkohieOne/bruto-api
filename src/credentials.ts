// Almacén opcional de credenciales cifradas por cuenta (desactivado por defecto).
// AES-256-GCM; la clave maestra vive fuera del repo (CREDENTIAL_KEY o archivo
// CREDENTIAL_KEY_FILE con permisos 0600). Nunca se devuelve la contraseña en
// claro por la API ni se escribe en logs. El archivo se guarda con modo 0600.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const CREDENTIALS_VERSION = 1 as const;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class CredentialsError extends Error {
  constructor(
    public readonly code: 'missing_key' | 'invalid_key' | 'key_permissions' | 'corrupt_store' | 'not_found' | 'crypto_error',
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'CredentialsError';
  }
}

const recordSchema = z.object({
  iv: z.string().min(1),
  tag: z.string().min(1),
  data: z.string().min(1),
  updatedAt: z.string(),
});

const storeSchema = z.object({
  schemaVersion: z.literal(CREDENTIALS_VERSION),
  updatedAt: z.string(),
  accounts: z.record(z.string(), recordSchema),
});

export type CredentialsFile = z.infer<typeof storeSchema>;
export type CredentialsRecord = z.infer<typeof recordSchema>;

/** Parsea la clave maestra: 64 hex, 32 bytes base64 o 32 bytes base64url. */
export function parseMasterKey(raw: string): Buffer {
  const value = raw.trim();
  if (value.length === 0) throw new CredentialsError('missing_key', 'CREDENTIAL_KEY está vacía.');
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(value)) key = Buffer.from(value, 'hex');
  else if (/^[A-Za-z0-9+/]{43}=?$/.test(value)) key = Buffer.from(value, 'base64');
  else if (/^[A-Za-z0-9_-]{43}=?$/.test(value)) key = Buffer.from(value, 'base64url');
  else throw new CredentialsError('invalid_key', 'La clave debe ser 32 bytes en hex (64) o base64 (43-44).');
  if (key.length !== 32) throw new CredentialsError('invalid_key', 'La clave debe tener exactamente 32 bytes.');
  return key;
}

/** Lee la clave maestra del entorno o de un archivo separado con permisos 0600. */
export function loadMasterKey(options: { key?: string | null; keyFile?: string | null }): Buffer {
  if (options.key && options.key.trim().length > 0) return parseMasterKey(options.key);
  const file = options.keyFile;
  if (!file || !existsSync(file)) throw new CredentialsError('missing_key', 'No hay CREDENTIAL_KEY ni CREDENTIAL_KEY_FILE.');
  try {
    const mode = statSync(file).mode & 0o777;
    if ((mode & 0o077) !== 0) throw new CredentialsError('key_permissions', 'El archivo de clave debe tener permisos 0600.');
  } catch (err) {
    if (err instanceof CredentialsError) throw err;
    throw new CredentialsError('invalid_key', 'No se pudo leer el archivo de clave.');
  }
  const raw = readFileSync(file, 'utf8').trim();
  return parseMasterKey(raw);
}

export function encryptSecret(plaintext: string, key: Buffer): { iv: string; tag: string; data: string } {
  if (key.length !== 32) throw new CredentialsError('invalid_key');
  try {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from('labruta-credentials-v1'));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') };
  } catch {
    throw new CredentialsError('crypto_error', 'No se pudo cifrar la credencial.');
  }
}

export function decryptSecret(record: { iv: string; tag: string; data: string }, key: Buffer): string {
  if (key.length !== 32) throw new CredentialsError('invalid_key');
  try {
    const iv = Buffer.from(record.iv, 'base64');
    const tag = Buffer.from(record.tag, 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('bad iv/tag');
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from('labruta-credentials-v1'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new CredentialsError('crypto_error', 'No se pudo descifrar la credencial.');
  }
}

/** Almacén en disco (data/credentials.json) con escritura atómica y modo 0600. */
export class CredentialStore {
  constructor(private readonly filePath: string) {}

  private read(): CredentialsFile {
    if (!existsSync(this.filePath)) return { schemaVersion: CREDENTIALS_VERSION, updatedAt: new Date(0).toISOString(), accounts: {} };
    try {
      const parsed = storeSchema.safeParse(JSON.parse(readFileSync(this.filePath, 'utf8')));
      if (!parsed.success) throw new Error('schema');
      return parsed.data;
    } catch {
      throw new CredentialsError('corrupt_store', 'El almacén de credenciales está dañado.');
    }
  }

  private write(data: CredentialsFile): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // En sistemas sin chmod (raro) se mantiene el modo de creación.
    }
    renameSync(tmp, this.filePath);
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // Ídem.
    }
  }

  has(accountId: string): boolean {
    try {
      return Boolean(this.read().accounts[accountId]);
    } catch {
      return false;
    }
  }

  ids(): string[] {
    try {
      return Object.keys(this.read().accounts);
    } catch {
      return [];
    }
  }

  /** Guarda una credencial cifrada para la cuenta. */
  save(accountId: string, secret: string, key: Buffer, now: Date = new Date()): void {
    const data = this.read();
    const { iv, tag, data: encrypted } = encryptSecret(secret, key);
    data.accounts[accountId] = { iv, tag, data: encrypted, updatedAt: now.toISOString() };
    data.updatedAt = now.toISOString();
    this.write(data);
  }

  /** Descifra en memoria; lanza CredentialsError si falta la clave/registro. */
  load(accountId: string, key: Buffer | null): string {
    const record = this.read().accounts[accountId];
    if (!record) throw new CredentialsError('not_found', 'La cuenta no tiene credenciales guardadas.');
    if (!key) throw new CredentialsError('missing_key', 'No hay clave maestra configurada.');
    return decryptSecret(record, key);
  }

  remove(accountId: string): boolean {
    const data = this.read();
    if (!data.accounts[accountId]) return false;
    delete data.accounts[accountId];
    data.updatedAt = new Date().toISOString();
    this.write(data);
    return true;
  }

  destroy(): void {
    rmSync(this.filePath, { force: true });
  }
}

/** Elimina un secreto de cualquier cadena (defensa en profundidad para logs/errores). */
export function redactSecretText(text: string, secrets: readonly (string | null | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 3) continue;
    out = out.split(secret).join('[redactado]');
  }
  return out;
}

/** Redacta un objeto completo: cualquier clave sensible o valor igual al secreto. */
export function redactSecretsDeep(value: unknown, secrets: readonly (string | null | undefined)[] = [], depth = 0): unknown {
  if (depth > 6) return '[profundidad máxima]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecretText(value, secrets);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactSecretsDeep(item, secrets, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (/pass(word)?|secret|credential|cookie|authorization|token/i.test(key)) {
      out[key] = '[redactado]';
    } else {
      out[key] = redactSecretsDeep(entry, secrets, depth + 1);
    }
  }
  return out;
}
