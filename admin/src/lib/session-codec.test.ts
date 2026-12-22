import { describe, expect, it } from 'vitest';

import { createSignedSession, verifySignedSession } from './session-codec';

describe('admin session codec', () => {
  const secret = 'test-session-secret-that-is-longer-than-32-characters';

  it('accepts a valid signed session before expiry', () => {
    const token = createSignedSession('admin@example.com', secret, 60_000, 1_000);
    expect(verifySignedSession(token, secret, 2_000)).toMatchObject({
      username: 'admin@example.com',
      expiresAt: 61_000,
    });
  });

  it('rejects tampering, a wrong secret, and expired sessions', () => {
    const token = createSignedSession('admin@example.com', secret, 60_000, 1_000);
    expect(verifySignedSession(`${token}x`, secret, 2_000)).toBeNull();
    expect(verifySignedSession(token, `${secret}-wrong`, 2_000)).toBeNull();
    expect(verifySignedSession(token, secret, 61_000)).toBeNull();
  });

  it('requires exactly two non-empty segments even with trailing separators', () => {
    const token = createSignedSession('admin@example.com', secret, 60_000, 1_000);
    const [payload, signature] = token.split('.');
    for (const invalid of [payload, `${payload}.`, `.${signature}`, `${token}.`, `${token}..extra`]) {
      expect(verifySignedSession(invalid, secret, 2_000)).toBeNull();
    }
  });

  it('rejects oversized sessions even when signed', () => {
    const token = createSignedSession('a'.repeat(2048), secret, 60_000, 1_000);
    expect(verifySignedSession(token, secret, 2_000)).toBeNull();
  });
});
