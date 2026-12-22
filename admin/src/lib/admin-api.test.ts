import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => { throw new Error(`redirect:${path}`); },
}));
vi.mock('./session', () => ({
  getAdminSession: vi.fn(async () => ({ username: 'admin@example.com' })),
}));
vi.mock('./env', () => ({
  getAdminServerEnv: () => ({
    adminApiToken: 'test-admin-token-that-is-longer-than-32-characters',
    apiBaseUrl: 'https://api.example.com',
  }),
}));

import { AdminApiError, requestAdminApi, requireAdminPageSession, safeAdminApi } from './admin-api';
import { getAdminSession } from './session';

const resultSchema = z.object({ value: z.string() });

function okResponse(): Response {
  return new Response(JSON.stringify({ code: 'OK', message: 'ok', data: { value: 'ready' } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('requestAdminApi', () => {
  it.each(['GET', 'POST', 'PATCH'] as const)('requires a session before %s', async (method) => {
    vi.mocked(getAdminSession).mockResolvedValueOnce(null);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(requestAdminApi('/products', resultSchema, { method })).rejects.toMatchObject({
      code: 'ADMIN_SESSION_REQUIRED',
      status: 401,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('redirects pages without a session, even when the layout does not run', async () => {
    vi.mocked(getAdminSession).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(requireAdminPageSession()).rejects.toThrow('redirect:/login');
    await expect(safeAdminApi('/overview', resultSchema)).rejects.toThrow('redirect:/login');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not repeat a request after session expiry', async () => {
    vi.mocked(getAdminSession)
      .mockResolvedValueOnce({ username: 'admin@example.com' })
      .mockResolvedValueOnce(null);
    const fetchMock = vi.fn().mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(safeAdminApi('/overview', resultSchema)).rejects.toThrow('redirect:/login');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves backend denials for signed-in administrators', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(
      JSON.stringify({ code: 'FORBIDDEN', message: '无权访问', data: null }),
      { status: 403 },
    ));
    vi.stubGlobal('fetch', fetchMock);

    await expect(safeAdminApi('/overview', resultSchema)).resolves.toEqual({
      data: null,
      error: '无权访问',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/v1/admin/overview',
      expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
    );
  });

  it('retries a failed GET once so a sleeping backend can wake up', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
      .mockResolvedValueOnce(okResponse());
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(requestAdminApi('/overview', resultSchema)).resolves.toEqual({ value: 'ready' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry writes that could otherwise be submitted twice', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(requestAdminApi('/products', resultSchema, {
      method: 'POST',
      body: { value: 'new' },
    })).rejects.toMatchObject({
      code: 'ADMIN_API_TIMEOUT',
      status: 504,
    } satisfies Partial<AdminApiError>);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
