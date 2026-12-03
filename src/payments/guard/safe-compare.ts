import { createHash, timingSafeEqual } from 'crypto';

/**
 * Constant-time comparison. `===` returns as soon as two bytes differ, which
 * leaks how much of the secret a caller has already guessed.
 *
 * Both sides are hashed first because timingSafeEqual throws on a length
 * mismatch: comparing the raw strings would mean an early return that
 * reveals the expected length. SHA-256 digests are always 32 bytes.
 */
export function safeCompare(received: string, expected: string): boolean {
  const digest = (value: string) =>
    createHash('sha256').update(value, 'utf8').digest();

  return timingSafeEqual(digest(received), digest(expected));
}
