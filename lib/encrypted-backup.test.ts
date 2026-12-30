import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCRYPT_PARAMS,
  MIN_ENCRYPTED_BACKUP_PASSPHRASE,
  decryptBackup,
  deriveBackupKey,
  encryptBackup,
  isEncryptedBackupFile,
  type ScryptParams,
} from "./encrypted-backup";

const PASS = "correct horse battery staple";
const FAST: ScryptParams = { N: 1024, r: 8, p: 1 };
const SALT = new Uint8Array(16).fill(7);
const IV = new Uint8Array(12).fill(9);
const PLAINTEXT = JSON.stringify({
  app: "blink",
  exportedAt: "2026-12-30T12:00:00.000Z",
  wallets: [{ id: "a1", name: "Café wallet", openingBalance: 1234.56 }],
  notes: "ñoño — synthetic",
});

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function makeEnvelope(pass = PASS): Promise<string> {
  return encryptBackup(PLAINTEXT, pass, { kdfParams: FAST, salt: SALT, iv: IV });
}

describe("deriveBackupKey", () => {
  it("matches the RFC 7914 scrypt test vector", async () => {
    const key = await deriveBackupKey(
      "password",
      new TextEncoder().encode("NaCl"),
      { N: 1024, r: 8, p: 16 },
      64,
    );
    expect(hex(key)).toBe(
      "fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640",
    );
  });

  it("uses a memory-hard default work factor", () => {
    expect(DEFAULT_SCRYPT_PARAMS.N).toBeGreaterThanOrEqual(2 ** 16);
    expect(DEFAULT_SCRYPT_PARAMS.r).toBe(8);
  });
});

describe("encryptBackup / decryptBackup", () => {
  it("round-trips a backup with UTF-8 text", async () => {
    const envelope = await makeEnvelope();
    expect(await decryptBackup(envelope, PASS)).toBe(PLAINTEXT);
  });

  it("emits an authenticated envelope without plaintext fields", async () => {
    const envelope = await makeEnvelope();
    const parsed = JSON.parse(envelope) as {
      app: string;
      format: string;
      version: number;
      kdf: { name: string; N: number; r: number; p: number; salt: string };
      cipher: { name: string; iv: string; data: string };
    };
    expect(parsed.app).toBe("blink");
    expect(parsed.format).toBe("blink-encrypted-backup");
    expect(parsed.version).toBe(1);
    expect(parsed.kdf).toMatchObject({ name: "scrypt", N: 1024, r: 8, p: 1 });
    expect(parsed.cipher.name).toBe("AES-256-GCM");
    expect(Buffer.from(parsed.kdf.salt, "base64")).toHaveLength(16);
    expect(Buffer.from(parsed.cipher.iv, "base64")).toHaveLength(12);
    expect(parsed.cipher.data.length).toBeGreaterThan(20);
    expect(envelope).not.toContain("Café wallet");
    expect(envelope).not.toContain("budget");
  });

  it("uses fresh salt, iv, and ciphertext when options are omitted", async () => {
    const a = await encryptBackup(PLAINTEXT, PASS, { kdfParams: FAST });
    const b = await encryptBackup(PLAINTEXT, PASS, { kdfParams: FAST });
    expect(a).not.toBe(b);
    expect(await decryptBackup(a, PASS)).toBe(PLAINTEXT);
    expect(await decryptBackup(b, PASS)).toBe(PLAINTEXT);
  });

  it("rejects a short passphrase on export", async () => {
    await expect(
      encryptBackup(PLAINTEXT, "short", { kdfParams: FAST }),
    ).rejects.toThrow(/at least 10 characters/i);
    expect(MIN_ENCRYPTED_BACKUP_PASSPHRASE).toBe(10);
  });

  it("rejects the wrong passphrase with a friendly error", async () => {
    const envelope = await makeEnvelope();
    await expect(decryptBackup(envelope, "wrong passphrase here")).rejects.toThrow(
      /wrong passphrase or damaged backup/i,
    );
  });

  it("rejects tampered ciphertext without returning plaintext", async () => {
    const envelope = JSON.parse(await makeEnvelope()) as {
      cipher: { data: string };
    };
    const bytes = Buffer.from(envelope.cipher.data, "base64");
    bytes[0] ^= 1;
    envelope.cipher.data = bytes.toString("base64");
    await expect(decryptBackup(JSON.stringify(envelope), PASS)).rejects.toThrow(
      /wrong passphrase or damaged backup/i,
    );
  });

  it("rejects tampered envelope header fields", async () => {
    const original = JSON.parse(await makeEnvelope()) as {
      kdf: { salt: string };
    };
    const changedSalt = Buffer.from(original.kdf.salt, "base64");
    changedSalt[0] ^= 1;
    original.kdf.salt = changedSalt.toString("base64");
    await expect(decryptBackup(JSON.stringify(original), PASS)).rejects.toThrow(
      /wrong passphrase or damaged backup/i,
    );
  });

  it("rejects malformed or unsupported envelopes", async () => {
    await expect(decryptBackup("{not json", PASS)).rejects.toThrow(/backup/i);
    await expect(decryptBackup(JSON.stringify({ app: "blink" }), PASS)).rejects.toThrow(/backup/i);
    const envelope = JSON.parse(await makeEnvelope()) as { version: number };
    envelope.version = 99;
    await expect(decryptBackup(JSON.stringify(envelope), PASS)).rejects.toThrow(/unsupported|backup/i);
    const badParams = JSON.parse(await makeEnvelope()) as { kdf: { N: number } };
    badParams.kdf.N = 12345;
    await expect(decryptBackup(JSON.stringify(badParams), PASS)).rejects.toThrow(/backup/i);
  });
});

describe("isEncryptedBackupFile", () => {
  it("recognises an encrypted envelope", async () => {
    expect(isEncryptedBackupFile(await makeEnvelope())).toBe(true);
  });

  it("does not treat a plaintext JSON backup or garbage as encrypted", () => {
    expect(isEncryptedBackupFile(PLAINTEXT)).toBe(false);
    expect(isEncryptedBackupFile("{not json")).toBe(false);
    expect(isEncryptedBackupFile(JSON.stringify({ format: "other" }))).toBe(false);
  });
});
