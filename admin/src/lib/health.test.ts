import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('RENDER', 'true');
  vi.stubEnv('RENDER_EXTERNAL_URL', 'https://admin.example.com');
  vi.stubEnv('ADMIN_PUBLIC_ORIGIN', '');
  vi.stubEnv('APP_ENV', 'pro');
  vi.stubEnv('ADMIN_USERNAME', 'test@example.com');
  vi.stubEnv('ADMIN_PASSWORD_HASH', '$2b$12$' + 'x'.repeat(53));
  vi.stubEnv('API_BASE_URL_DEV', undefined);
  vi.stubEnv('API_BASE_URL_PRO', 'https://api.example.com');
  vi.stubEnv('ADMIN_API_TOKEN_PRO', randomBytes(32).toString('hex'));
  vi.stubEnv('ADMIN_SESSION_SECRET', randomBytes(32).toString('hex'));
});

afterEach(() => { vi.unstubAllEnvs(); });

it('can start independently of a local API without contacting the backend', async () => {
  const { GET } = await import('../app/api/health/route');
  const response = GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ status: 'ok' });
});

it.each([
  ['APP_ENV', 'dev'],
  ['API_BASE_URL_PRO', 'http://api.example.com'],
  ['API_BASE_URL_PRO', 'https://api.example.com/api/v1'],
  ['ADMIN_API_TOKEN_PRO', undefined],
  ['RENDER_EXTERNAL_URL', undefined],
  ['ADMIN_PUBLIC_ORIGIN', 'https://admin.example.com/login'],
])('reports unavailable for invalid Render configuration of %s', async (key, value) => {
  vi.stubEnv('ADMIN_API_TOKEN', randomBytes(32).toString('hex'));
  vi.stubEnv(key, value);
  const { GET } = await import('../app/api/health/route');
  const response = GET();
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ status: 'unavailable' });
});
