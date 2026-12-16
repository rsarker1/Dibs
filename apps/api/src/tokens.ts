import { createHash, randomBytes } from "node:crypto";

// Spec §7.1: 128-bit random values in base64url. Only sha256 hashes are stored.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export function newToken(): string {
  return randomBytes(16).toString("base64url");
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/** The token from an `Authorization: Bearer <token>` header, or null if absent or malformed. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer (\S+)$/.exec(header ?? "");
  const token = match?.[1];
  return token !== undefined && TOKEN_PATTERN.test(token) ? token : null;
}
