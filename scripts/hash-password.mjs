#!/usr/bin/env node
/**
 * Utility Bills Processing Portal — Standalone PBKDF2-SHA256 Password Hash CLI
 *
 * Generates and verifies password hashes identical to src/utils/crypto.ts:
 *   pbkdf2_sha256$100000$<saltHex>$<hashHex>
 *
 * Usage:
 *   node scripts/hash-password.mjs hash "MyTempPass#2026"
 *   node scripts/hash-password.mjs verify "MyTempPass#2026" "pbkdf2_sha256$100000$..."
 */

import crypto from 'node:crypto';

const PBKDF2_PREFIX = 'pbkdf2_sha256';
const ITERATIONS = 100000;
const KEY_LENGTH_BYTES = 32;

export function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH_BYTES, 'sha256');
  return `${PBKDF2_PREFIX}$${ITERATIONS}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPasswordSync(password, storedHash) {
  const parts = String(storedHash || '').trim().split('$');
  if (parts[0] === PBKDF2_PREFIX && parts.length === 4) {
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 10000 || iterations > 2000000) {
      return false;
    }
    const salt = Buffer.from(parts[2], 'hex');
    const expected = Buffer.from(parts[3], 'hex');
    const derived = crypto.pbkdf2Sync(password, salt, iterations, expected.length, 'sha256');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }
  if (parts[0] === 'sha256' && parts.length === 3) {
    const saltHex = parts[1];
    const expected = Buffer.from(parts[2], 'hex');
    const digest = crypto.createHash('sha256').update(`${saltHex}:${password}`).digest();
    return digest.length === expected.length && crypto.timingSafeEqual(digest, expected);
  }
  return false;
}

const isDirectExecution = process.argv[1] && process.argv[1].endsWith('hash-password.mjs');

if (isDirectExecution) {
  const [command, password, storedHash] = process.argv.slice(2);
  if (command === 'hash' && password) {
    console.log(hashPasswordSync(password));
  } else if (command === 'verify' && password && storedHash) {
    const ok = verifyPasswordSync(password, storedHash);
    console.log(ok ? 'MATCH' : 'MISMATCH');
    process.exit(ok ? 0 : 1);
  } else {
    console.error('Usage:');
    console.error('  node scripts/hash-password.mjs hash "<password>"');
    console.error('  node scripts/hash-password.mjs verify "<password>" "<stored_hash>"');
    process.exit(1);
  }
}
