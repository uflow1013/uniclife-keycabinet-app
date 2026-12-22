import 'server-only';

import { apiEnvelopeSchema, type ApiEnvelope } from '@uniclife/shared';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { getAdminServerEnv } from './env';
import { getAdminSession } from './session';

export class AdminApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 500,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

type RequestOptions = {
  method?: 'GET' | 'PATCH' | 'POST';
  body?: unknown;
};

const initialRequestTimeoutMs = 8_000;
const coldStartRetryTimeoutMs = 60_000;

export async function requireAdminPageSession() {
  const session = await getAdminSession();
  if (!session) redirect('/login');
  return session;
}

async function requireAdminApiSession() {
  if (!(await getAdminSession())) {
    throw new AdminApiError('ADMIN_SESSION_REQUIRED', '登录会话已过期', 401);
  }
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function transportError(error: unknown): AdminApiError {
  if (isTimeoutError(error)) {
    return new AdminApiError(
      'ADMIN_API_TIMEOUT',
      '后端服务唤醒或响应超时，请稍后重试',
      504,
    );
  }
  return new AdminApiError('ADMIN_API_UNAVAILABLE', '后端服务暂时无法连接', 503);
}

export async function requestAdminApi<T>(
  path: string,
  dataSchema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  // Server components can run independently of their layout's redirect.
  await requireAdminApiSession();
  let environment;
  try {
    environment = getAdminServerEnv();
  } catch {
    throw new AdminApiError('ADMIN_CONFIGURATION_INVALID', '后台环境变量尚未正确配置', 503);
  }

  const method = options.method ?? 'GET';
  const request = (timeoutMs: number) => fetch(`${environment.apiBaseUrl}/api/v1/admin${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${environment.adminApiToken}`,
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });

  let response: Response;
  try {
    response = await request(initialRequestTimeoutMs);
  } catch (error) {
    if (method !== 'GET') throw transportError(error);

    await requireAdminApiSession();
    console.warn('[admin-api] GET request failed; retrying for a cold backend', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    try {
      response = await request(coldStartRetryTimeoutMs);
    } catch (retryError) {
      console.error('[admin-api] GET request failed after cold-start retry', {
        errorName: retryError instanceof Error ? retryError.name : 'UnknownError',
      });
      throw transportError(retryError);
    }
  }

  let body: ApiEnvelope<unknown>;
  try {
    body = apiEnvelopeSchema(z.unknown()).parse(await response.json()) as ApiEnvelope<unknown>;
  } catch {
    throw new AdminApiError('INVALID_API_RESPONSE', '后端返回了无法识别的数据', 502);
  }
  if (!response.ok || body.code !== 'OK' || body.data === null) {
    throw new AdminApiError(body.code, body.message || '管理请求失败', response.status);
  }
  const parsedData = dataSchema.safeParse(body.data);
  if (!parsedData.success) {
    throw new AdminApiError('INVALID_API_RESPONSE', '后端数据与管理端契约不一致', 502);
  }
  return parsedData.data;
}

export async function safeAdminApi<T>(
  path: string,
  dataSchema: z.ZodType<T>,
): Promise<{ data: T; error: null } | { data: null; error: string }> {
  try {
    return { data: await requestAdminApi(path, dataSchema), error: null };
  } catch (error) {
    if (error instanceof AdminApiError && error.code === 'ADMIN_SESSION_REQUIRED') {
      redirect('/login');
    }
    return {
      data: null,
      error: error instanceof AdminApiError ? error.message : '管理数据加载失败',
    };
  }
}
