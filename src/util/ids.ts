import { randomBytes } from "node:crypto";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const ALPHABET_LEN = ALPHABET.length;
/** Largest multiple of ALPHABET_LEN that fits in a byte; used for rejection sampling (no modulo bias). */
const LIMIT = 256 - (256 % ALPHABET_LEN);

/** Cryptographically random 30-char id from [a-z0-9], exactly as required for session ids. */
export function newSessionId(length = 30): string {
  let out = "";
  while (out.length < length) {
    const bytes = randomBytes(length * 2);
    for (let i = 0; i < bytes.length && out.length < length; i++) {
      const b = bytes[i];
      if (b < LIMIT) out += ALPHABET[b % ALPHABET_LEN];
    }
  }
  return out;
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}
