import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '../app/api/auth/challenge/route';
import { POST } from '../app/api/auth/login/route';
import { challengeCookie, LoginProtection, loginProtection } from './login-challenge';
import { LoginLimiter } from './rate-limit';
import { clientAddress, isSameOriginRequest } from './request-security';

const { compare, createAdminSession } = vi.hoisted(() => ({
  compare: vi.fn(), createAdminSession: vi.fn(),
}));
vi.mock('bcryptjs', () => ({ compare }));
vi.mock('server-only', () => ({}));
vi.mock('./session', () => ({ createAdminSession }));
vi.mock('./env', () => ({
  getAdminServerEnv: () => ({ ADMIN_USERNAME: 'admin@example.com', ADMIN_PASSWORD_HASH: 'mock' }),
}));
vi.mock('./challenge-image', () => ({
  createChallengeImage: () => ({ answer: [6, 4, 0, 3], board: 'puzzle', prompt: 'icons' }),
}));

const origin = 'https://test.example.com';
const selection = [6, 4, 0, 3];

function issue() {
  return GET(new NextRequest(origin + '/api/auth/challenge', { headers: { 'sec-fetch-site': 'same-origin' } }));
}

async function submit(id: string, binding: string, changes = {}, source = origin) {
  const request = new NextRequest(origin + '/api/auth/login', {
    method: 'POST',
    headers: { origin: source, 'content-type': 'application/json', cookie: challengeCookie + '=' + binding },
    body: JSON.stringify({ username: 'admin@example.com', password: 'dummy-input-for-tests', challengeId: id, selection, ...changes }),
  });
  return POST(request);
}

beforeEach(() => {
  vi.stubEnv('RENDER', 'true');
  vi.stubEnv('RENDER_EXTERNAL_URL', origin);
  vi.stubEnv('ADMIN_PUBLIC_ORIGIN', '');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 1, 1));
  const limiter = new LoginLimiter();
  vi.spyOn(loginProtection.limiter, 'consume').mockImplementation(limiter.consume.bind(limiter));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('operator sign-in', () => {
  it('only sends the puzzle and a browser-bound HttpOnly cookie, never the solution', async () => {
    const response = issue();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.cookies.get(challengeCookie)).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/' });
    expect(Object.keys(await response.json()).sort()).toEqual(['board', 'expiresAt', 'id', 'prompt']);
  });

  it('requires a matching, unexpired challenge and consumes incorrect answers before password checking', async () => {
    const { publicData: { id }, binding } = loginProtection.issue()!;
    expect((await submit(id, binding, { selection: [] })).status).toBe(400);
    expect((await submit(id, '', {})).status).toBe(400);
    expect((await submit(id, binding, { selection: [0, 1, 2, 3] })).status).toBe(400);
    expect((await submit(id, binding)).status).toBe(400);
    const next = loginProtection.issue()!;
    vi.advanceTimersByTime(120_000);
    expect((await submit(next.publicData.id, next.binding)).status).toBe(400);
    expect(compare).not.toHaveBeenCalled();
    expect(createAdminSession).not.toHaveBeenCalled();
  });

  it('accepts only one concurrent login for the same puzzle', async () => {
    const response = issue();
    const { id } = await response.json();
    const binding = response.cookies.get(challengeCookie)!.value;
    compare.mockResolvedValue(true);
    const results = await Promise.all([submit(id, binding), submit(id, binding)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 400]);
    expect(compare).toHaveBeenCalledTimes(1);
    expect(createAdminSession).toHaveBeenCalledTimes(1);
  });

  it('rejects cross-site requests, missing or mismatched origins, and oversized bodies', async () => {
    const challenge = loginProtection.issue()!;
    const { binding, publicData: { id } } = challenge;
    expect((await submit(id, binding, {}, 'http://test.example.com')).status).toBe(403);
    expect((await submit(id, binding, {}, '')).status).toBe(403);
    expect((await submit(id, binding, { password: 'x'.repeat(5000) })).status).toBe(400);
    expect(GET(new NextRequest(origin, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', 'http://test.example.com');
    expect(isSameOriginRequest(new NextRequest(origin))).toBe(false);
    expect(compare).not.toHaveBeenCalled();
  });

  it('limits password work across usernames and honors the retry window', async () => {
    compare.mockResolvedValue(false);
    for (let i = 0; i < 6; i++) {
      const challenge = loginProtection.issue()!;
      const response = await submit(challenge.publicData.id, challenge.binding, { username: 'test' + i + '@example.com' });
      if (i < 5) expect(response.status).toBe(401);
      else {
        expect(response.status).toBe(429);
        expect(response.headers.get('retry-after')).toBe('900');
      }
    }
    expect(compare).toHaveBeenCalledTimes(5);
    expect(createAdminSession).not.toHaveBeenCalled();
  });

  it('applies independent source and global limits and expires them on a sliding window', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < 20; i++) expect(limiter.consume('password', 'source-' + i, i * 1000)).toBe(0);
    expect(limiter.consume('password', 'other', 899_999)).toBe(1);
    expect(limiter.consume('password', 'other', 900_000)).toBe(0);
    expect(limiter.consume('password', 'other', 900_001)).toBe(1);
    for (let i = 0; i < 10; i++) expect(limiter.consume('submit', 'test', 900_001)).toBe(0);
    expect(limiter.consume('submit', 'test', 900_002)).toBe(60);
    for (let i = 0; i < 12; i++) expect(issue().status).toBe(200);
    expect(issue().status).toBe(429);
  });

  it('ignores client-supplied forwarding chains and falls back to a shared source', () => {
    const headers = { 'x-real-ip': '192.0.2.1', 'x-forwarded-for': '192.0.2.2, 192.0.2.3' };
    expect(clientAddress(new NextRequest(origin, { headers }))).toBe('unknown');
    expect(clientAddress(new NextRequest(origin, { headers: { ...headers, 'cf-connecting-ip': '192.0.2.4' } }))).toBe('192.0.2.4');
    expect(clientAddress(new NextRequest(origin, { headers: { 'cf-connecting-ip': 'fe80::1%en0' } }))).toBe('unknown');
    vi.stubEnv('RENDER', '');
    expect(clientAddress(new NextRequest(origin, { headers: { 'cf-connecting-ip': '192.0.2.4' } }))).toBe('unknown');
  });

  it('fails closed after a process restart', () => {
    const { binding, publicData: { id } } = loginProtection.issue()!;
    expect(new LoginProtection().verify(id, binding, selection)).toBe(false);
  });
});
