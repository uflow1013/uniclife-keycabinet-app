import { NextResponse, type NextRequest } from 'next/server';

import { challengeCookie, loginProtection } from '@/lib/login-challenge';
import { authResponse, clientAddress, isSameOriginRequest, limitedResponse } from '@/lib/request-security';

export function GET(request: NextRequest) {
  if (!isSameOriginRequest(request)) return authResponse('请求来源不受信任', 403);
  const wait = loginProtection.limiter.consume('challenge', clientAddress(request));
  if (wait) return limitedResponse(wait);
  const challenge = loginProtection.issue(request.cookies.get(challengeCookie)?.value);
  if (!challenge) return limitedResponse(60);

  const response = NextResponse.json(challenge.publicData, { headers: { 'Cache-Control': 'no-store' } });
  response.cookies.set(challengeCookie, challenge.binding, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 300,
  });
  return response;
}
