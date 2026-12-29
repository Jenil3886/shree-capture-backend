import { Algorithm, hash, verify } from '@node-rs/argon2';

export const newPasswordPolicy = {
  minCharacters: 8,
  maxBytes: 256,
} as const;

export const passwordRequirements =
  `Use matching passwords with at least ${newPasswordPolicy.minCharacters} characters ` +
  `and at most ${newPasswordPolicy.maxBytes} UTF-8 bytes.`;

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Existing credentials may predate the current minimum. Always verify their hash.
export function isAcceptablePassword(password: string) {
  return (
    password.length > 0 &&
    Buffer.byteLength(password, 'utf8') <= newPasswordPolicy.maxBytes
  );
}

export function validNewPassword(
  password: unknown,
  confirmation: unknown,
): password is string {
  return (
    typeof password === 'string' &&
    password === confirmation &&
    isAcceptablePassword(password) &&
    [...password].length >= newPasswordPolicy.minCharacters
  );
}

export function hashPassword(password: string) {
  return hash(password, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export function checkPassword(hash: string, password: string) {
  return verify(hash, password);
}
