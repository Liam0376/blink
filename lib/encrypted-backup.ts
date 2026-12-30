/**
 * Passphrase-encrypted local backups.
 *
 * The backup JSON is encrypted in the browser with AES-256-GCM. The key is
 * derived from the passphrase with scrypt (memory-hard, 64 MiB by default).
 * Nothing here touches the network; the passphrase never leaves this device.
 */

import { scryptAsync } from "@noble/hashes/scrypt.js";

export const ENCRYPTED_BACKUP_FORMAT = "blink-encrypted-backup";
export const ENCRYPTED_BACKUP_VERSION = 1;
export const MIN_ENCRYPTED_BACKUP_PASSPHRASE = 10;
export const MAX_ENCRYPTED_BACKUP_BYTES = 128 * 1024 * 1024;
export const MAX_ENCRYPTED_BACKUP_FILE_BYTES = Math.ceil((MAX_ENCRYPTED_BACKUP_BYTES / 3) * 4) + 64 * 1024;
export const DEFAULT_SCRYPT_PARAMS: Readonly<ScryptParams> = { N: 2 ** 16, r: 8, p: 1 };

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export interface EncryptedBackupEnvelope {
  app: "blink";
  format: typeof ENCRYPTED_BACKUP_FORMAT;
  version: typeof ENCRYPTED_BACKUP_VERSION;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  cipher: { name: "AES-256-GCM"; iv: string; data: string };
}

interface ParsedEnvelope {
  envelope: EncryptedBackupEnvelope;
  salt: Uint8Array;
  iv: Uint8Array;
  data: Uint8Array;
  params: ScryptParams;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: unknown, label: string, damaged: () => Error): Uint8Array {
  if (
    typeof value !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw damaged();
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw damaged();
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length === 0) throw damaged();
  void label;
  return bytes;
}

function assertParams(params: ScryptParams, strictEnvelope: boolean): void {
  const { N, r, p } = params;
  const minN = strictEnvelope ? 2 ** 10 : 16;
  const maxN = 2 ** 17;
  const maxR = strictEnvelope ? 8 : 16;
  const maxP = strictEnvelope ? 4 : 16;
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < minN ||
    N > maxN ||
    (N & (N - 1)) !== 0 ||
    r < 1 ||
    r > maxR ||
    p < 1 ||
    p > maxP
  ) {
    throw new Error("This encrypted backup is damaged or unsupported.");
  }
}

/** Derive a key from a passphrase. Exported so tests can verify RFC 7914 vectors. */
export async function deriveBackupKey(
  passphrase: string,
  salt: Uint8Array,
  params: ScryptParams,
  dkLen = 32,
): Promise<Uint8Array> {
  assertParams(params, false);
  if (salt.length === 0) throw new Error("Encryption salt cannot be empty.");
  return scryptAsync(encoder.encode(passphrase), salt, {
    N: params.N,
    r: params.r,
    p: params.p,
    dkLen,
    maxmem: 128 * params.r * (params.N + params.p + 1) + 1024 * 1024,
  });
}

function headerAad(kdf: { N: number; r: number; p: number; salt: string }): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      app: "blink",
      format: ENCRYPTED_BACKUP_FORMAT,
      version: ENCRYPTED_BACKUP_VERSION,
      kdf: { name: "scrypt", N: kdf.N, r: kdf.r, p: kdf.p, salt: kdf.salt },
    }),
  );
}

function toBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", toBytes(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export async function encryptBackup(
  plaintext: string,
  passphrase: string,
  options?: { kdfParams?: ScryptParams; salt?: Uint8Array; iv?: Uint8Array },
): Promise<string> {
  if (typeof plaintext !== "string") throw new Error("Backup data must be text.");
  if (typeof passphrase !== "string" || passphrase.length < MIN_ENCRYPTED_BACKUP_PASSPHRASE) {
    throw new Error(`Use a passphrase of at least ${MIN_ENCRYPTED_BACKUP_PASSPHRASE} characters.`);
  }
  const params = options?.kdfParams
    ? { ...options.kdfParams }
    : { ...DEFAULT_SCRYPT_PARAMS };
  assertParams(params, true);
  const salt = options?.salt ? new Uint8Array(options.salt) : randomBytes(16);
  const iv = options?.iv ? new Uint8Array(options.iv) : randomBytes(12);
  if (salt.length < 16 || salt.length > 64) throw new Error("Encryption salt must be 16 to 64 bytes.");
  if (iv.length !== 12) throw new Error("Encryption IV must be 12 bytes.");

  const saltB64 = bytesToBase64(salt);
  const kdf = { name: "scrypt" as const, N: params.N, r: params.r, p: params.p, salt: saltB64 };
  const header = { N: kdf.N, r: kdf.r, p: kdf.p, salt: kdf.salt };
  const keyBytes = await deriveBackupKey(passphrase, salt, params);
  const key = await importAesKey(keyBytes);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBytes(iv), additionalData: toBytes(headerAad(header)) },
      key,
      encoder.encode(plaintext),
    ),
  );

  const envelope: EncryptedBackupEnvelope = {
    app: "blink",
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf,
    cipher: { name: "AES-256-GCM", iv: bytesToBase64(iv), data: bytesToBase64(ciphertext) },
  };
  return JSON.stringify(envelope);
}

function damaged(): Error {
  return new Error("This encrypted backup is damaged or unsupported.");
}

function parseEnvelope(text: string): ParsedEnvelope {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file is not a valid Blink backup.");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw damaged();
  const obj = data as Record<string, unknown>;
  if (obj.app !== "blink" || obj.format !== ENCRYPTED_BACKUP_FORMAT) throw damaged();
  if (obj.version !== ENCRYPTED_BACKUP_VERSION) {
    throw new Error("This encrypted backup version is unsupported.");
  }
  const kdf = obj.kdf as Record<string, unknown> | undefined;
  const cipher = obj.cipher as Record<string, unknown> | undefined;
  if (
    !kdf ||
    typeof kdf !== "object" ||
    Array.isArray(kdf) ||
    kdf.name !== "scrypt" ||
    typeof kdf.N !== "number" ||
    typeof kdf.r !== "number" ||
    typeof kdf.p !== "number" ||
    !cipher ||
    typeof cipher !== "object" ||
    Array.isArray(cipher) ||
    cipher.name !== "AES-256-GCM"
  ) {
    throw damaged();
  }
  const params: ScryptParams = { N: kdf.N, r: kdf.r, p: kdf.p };
  assertParams(params, true);
  if (
    typeof cipher.data !== "string" ||
    cipher.data.length > Math.ceil((MAX_ENCRYPTED_BACKUP_BYTES / 3) * 4) + 4
  ) {
    throw new Error("This encrypted backup is too large.");
  }
  const salt = base64ToBytes(kdf.salt, "salt", damaged);
  const iv = base64ToBytes(cipher.iv, "iv", damaged);
  const dataBytes = base64ToBytes(cipher.data, "data", damaged);
  if (dataBytes.length > MAX_ENCRYPTED_BACKUP_BYTES) {
    throw new Error("This encrypted backup is too large.");
  }
  if (salt.length < 16 || salt.length > 64 || iv.length !== 12) throw damaged();
  return {
    envelope: data as EncryptedBackupEnvelope,
    salt,
    iv,
    data: dataBytes,
    params,
  };
}

export function isEncryptedBackupFile(text: string): boolean {
  try {
    const data = JSON.parse(text) as Record<string, unknown> | null;
    return (
      typeof data === "object" &&
      data !== null &&
      !Array.isArray(data) &&
      data.format === ENCRYPTED_BACKUP_FORMAT
    );
  } catch {
    return false;
  }
}

export async function decryptBackup(envelopeText: string, passphrase: string): Promise<string> {
  const parsed = parseEnvelope(envelopeText);
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Error("Wrong passphrase or damaged backup file.");
  }
  const { envelope, salt, iv, data, params } = parsed;
  try {
    const keyBytes = await deriveBackupKey(passphrase, salt, params);
    const key = await importAesKey(keyBytes);
    const header = {
      N: envelope.kdf.N,
      r: envelope.kdf.r,
      p: envelope.kdf.p,
      salt: envelope.kdf.salt,
    };
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBytes(iv), additionalData: toBytes(headerAad(header)) },
      key,
      toBytes(data),
    );
    return decoder.decode(plaintext);
  } catch {
    throw new Error("Wrong passphrase or damaged backup file.");
  }
}
