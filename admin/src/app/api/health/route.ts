import { getAdminServerEnv } from '@/lib/env';
import { expectedOrigin } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

export function GET() {
  try {
    getAdminServerEnv();
    if (process.env.RENDER && !expectedOrigin()) throw new Error('ADMIN_ORIGIN_REQUIRED');
    return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
