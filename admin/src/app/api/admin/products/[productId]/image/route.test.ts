import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getAdminSession } from '@/lib/session';

import { GET } from './route';

vi.mock('@/lib/env', () => ({
  getAdminServerEnv: () => ({ apiBaseUrl: 'https://api.example.com' }),
}));
vi.mock('@/lib/session', () => ({
  getAdminSession: vi.fn(async () => ({ username: 'admin@example.com' })),
}));

function getImage() {
  return GET(new NextRequest('https://admin.example.com/api/admin/products/demo/image'), {
    params: Promise.resolve({ productId: 'demo' }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('product image route', () => {
  it('rejects anonymous requests before fetching an image', async () => {
    vi.mocked(getAdminSession).mockResolvedValueOnce(null);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect((await getImage()).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([200, 304])('does not forward public cache directives on %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, {
      status,
      headers: { 'Cache-Control': 'public, max-age=3600' },
    })));

    const response = await getImage();
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
});
