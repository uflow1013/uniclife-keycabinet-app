import { compare } from 'bcryptjs';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { getAdminServerEnv } from '@/lib/env';
import { challengeCookie, loginProtection } from '@/lib/login-challenge';
import { authResponse, clientAddress, isSameOriginRequest, limitedResponse } from '@/lib/request-security';
import { createAdminSession } from '@/lib/session';

const loginSchema = z.object({
  username: z.string().trim().email().max(320).transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  challengeId: z.string().uuid(),
  selection: z.array(z.number().int().min(0).max(8)).length(4),
}).strict();

async function readLogin(request: NextRequest) {
  const maximum = 4096;
  if (!request.body || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json' ||
      Number(request.headers.get('content-length')) > maximum) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maximum);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > maximum - size) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, size);
    size += value.length;
  }
  return loginSchema.parse(JSON.parse(new TextDecoder().decode(bytes.subarray(0, size))));
}

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return authResponse('请求来源不受信任', 403);
  const address = clientAddress(request);
  const limit = loginProtection.limiter.consume('submit', address);
  if (limit) return limitedResponse(limit);

  const input = await readLogin(request).catch(() => null);
  if (!input) return authResponse('请填写管理员邮箱、密码并完成验证', 400);
  if (!loginProtection.verify(input.challengeId, request.cookies.get(challengeCookie)?.value, input.selection)) {
    return authResponse('图案顺序有误或验证已过期，请重新验证', 400);
  }

  let environment;
  try {
    environment = getAdminServerEnv();
  } catch {
    return authResponse('管理后台尚未完成安全配置', 503);
  }
  const wait = loginProtection.limiter.consume('password', address);
  if (wait) return limitedResponse(wait);
  const passwordValid = await compare(input.password, environment.ADMIN_PASSWORD_HASH);
  if (input.username !== environment.ADMIN_USERNAME || !passwordValid) {
    return authResponse('账号或密码错误', 401);
  }

  loginProtection.limiter.clearAfterSuccess(address);
  await createAdminSession();
  return authResponse('登录成功', 200);
}
