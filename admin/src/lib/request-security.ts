import { isIP } from 'node:net';
import { NextResponse, type NextRequest } from 'next/server';

export function expectedOrigin(): string | null {
  const site = process.env.ADMIN_PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL;
  if (!site) return null;
  try {
    const url = new URL(site);
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isSameOriginRequest(request: NextRequest): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  const origin = request.headers.get('origin');
  const configured = expectedOrigin();
  if (!configured && (process.env.RENDER || process.env.ADMIN_PUBLIC_ORIGIN)) return false;
  // Browsers normally omit Origin on same-origin GET requests.
  if (!origin) return request.method === 'GET';
  if (configured) return origin === configured;
  // next dev may normalize 127.0.0.1 to localhost in nextUrl.
  const host = request.headers.get('host');
  return origin === (host ? request.nextUrl.protocol + '//' + host : request.nextUrl.origin);
}

export function clientAddress(request: NextRequest): string {
  // Only public Render ingress supplies this header. Never trust user-provided
  // X-Real-IP or the first X-Forwarded-For entry. The shared limit always applies.
  const address = process.env.RENDER === 'true' ? request.headers.get('cf-connecting-ip')?.trim() : null;
  if (!address || address.includes('%') || !isIP(address)) return 'unknown';
  if (isIP(address) === 4) return address;
  return new URL('https://[' + address + ']').hostname;
}

export function authResponse(message: string, status: number, retryAfter?: number) {
  return NextResponse.json({ message }, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
    },
  });
}

export function limitedResponse(seconds: number) {
  return authResponse('请求过于频繁，请稍后再试', 429, seconds);
}
