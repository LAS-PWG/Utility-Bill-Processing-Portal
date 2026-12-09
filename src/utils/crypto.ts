const PBKDF2_PREFIX = 'pbkdf2_sha256';
const PBKDF2_ITERATIONS = 100000;
const SALT_BYTE_LENGTH = 16;
const DERIVED_BIT_LENGTH = 256;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error('Invalid hex string in password hash');
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const saltBuffer = new Uint8Array(salt).buffer as ArrayBuffer;
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    DERIVED_BIT_LENGTH
  );

  return new Uint8Array(derivedBits);
}

/**
 * Generates a salted PBKDF2-HMAC-SHA256 hash formatted as:
 * pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(SALT_BYTE_LENGTH);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2Bits(password, salt, PBKDF2_ITERATIONS);
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

/**
 * Verifies a plaintext password against a stored PBKDF2-SHA256 hash using
 * constant-time byte comparison. Also supports salted SHA-256 hashes generated
 * by Google Apps Script (`sha256$<saltHex>$<hashHex>`).
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const trimmed = (storedHash || '').trim();
  if (!trimmed || !password) return false;

  const parts = trimmed.split('$');

  if (parts[0] === PBKDF2_PREFIX && parts.length === 4) {
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 10000 || iterations > 2000000) {
      return false;
    }
    try {
      const salt = hexToBytes(parts[2]);
      const expectedHash = hexToBytes(parts[3]);
      const derived = await derivePbkdf2Bits(password, salt, iterations);
      return timingSafeEqual(derived, expectedHash);
    } catch {
      return false;
    }
  }

  // Compatibility with salted SHA-256 hashes produced by lightweight Apps Script helpers
  if (parts[0] === 'sha256' && parts.length === 3) {
    try {
      const saltHex = parts[1];
      const expectedHash = hexToBytes(parts[2]);
      const encoder = new TextEncoder();
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${saltHex}:${password}`));
      return timingSafeEqual(new Uint8Array(digest), expectedHash);
    } catch {
      return false;
    }
  }

  return false;
}

export function isValidStoredHash(value: string): boolean {
  const trimmed = (value || '').trim();
  return (
    /^pbkdf2_sha256\$\d+\$[0-9a-fA-F]{16,}\$[0-9a-fA-F]{64}$/.test(trimmed) ||
    /^sha256\$[0-9a-fA-F]{16,}\$[0-9a-fA-F]{64}$/.test(trimmed)
  );
}

/**
 * TEMPORARY TESTING OVERRIDE:
 * Set to 'testing' (min 4 chars) for faster testing.
 * STANDING REMINDER: Whenever the user says "remove temporary and placeholder",
 * explicitly prompt to switch PASSWORD_POLICY_MODE back to 'strict' (8+ chars,
 * uppercase, lowercase, number, and symbol).
 */
export const PASSWORD_POLICY_MODE: 'testing' | 'strict' = 'testing';

export interface PasswordValidationResult {
  valid: boolean;
  checks: {
    minLength: boolean;
    hasUppercase: boolean;
    hasLowercase: boolean;
    hasNumber: boolean;
    hasSymbol: boolean;
  };
  message: string;
}

export function validatePasswordStrength(password: string): PasswordValidationResult {
  if (PASSWORD_POLICY_MODE === 'testing') {
    const minLength = password.length >= 4;
    const checks = {
      minLength,
      hasUppercase: true,
      hasLowercase: true,
      hasNumber: true,
      hasSymbol: true,
    };
    if (!minLength) {
      return {
        valid: false,
        checks,
        message: 'Testing policy: password must be at least 4 characters long.',
      };
    }
    return {
      valid: true,
      checks,
      message: 'Meets temporary testing password policy (4+ characters).',
    };
  }

  const checks = {
    minLength: password.length >= 8,
    hasUppercase: /[A-Z]/.test(password),
    hasLowercase: /[a-z]/.test(password),
    hasNumber: /\d/.test(password),
    hasSymbol: /[^A-Za-z0-9]/.test(password),
  };

  const valid =
    checks.minLength &&
    checks.hasUppercase &&
    checks.hasLowercase &&
    checks.hasNumber &&
    checks.hasSymbol;

  if (!checks.minLength) {
    return { valid, checks, message: 'Password must be at least 8 characters long.' };
  }
  if (!checks.hasUppercase || !checks.hasLowercase) {
    return { valid, checks, message: 'Include both uppercase and lowercase letters.' };
  }
  if (!checks.hasNumber) {
    return { valid, checks, message: 'Include at least one numeric digit.' };
  }
  if (!checks.hasSymbol) {
    return { valid, checks, message: 'Include at least one special symbol (!@#$%).' };
  }

  return { valid: true, checks, message: 'Meets portal password security policy.' };
}

/**
 * Generates a cryptographically random temporary default password.
 */
export function generateTemporaryPassword(
  length = PASSWORD_POLICY_MODE === 'testing' ? 6 : 12
): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*';
  const all = PASSWORD_POLICY_MODE === 'testing' ? lower + digits : upper + lower + digits + symbols;

  const pick = (charset: string): string => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return charset[buf[0] % charset.length];
  };

  const chars =
    PASSWORD_POLICY_MODE === 'testing'
      ? [pick(lower), pick(digits)]
      : [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) {
    chars.push(pick(all));
  }

  // Fisher-Yates shuffle with Web Crypto randomness
  for (let i = chars.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}
