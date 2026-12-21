import {
  entityIdSchema,
  keyOperationResultQuerySchema,
  type KeyCreationResult,
  type LoanCheckoutResult,
} from '@uniclife/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireAuth } from '../../common/auth/session.js';
import { AppError } from '../../common/http/errors.js';
import { readSuccessfulIdempotencyResult } from '../../common/http/idempotency.js';
import { ok } from '../../common/http/response.js';
import { requireDatabase } from '../../db/client.js';
import { keys, loans } from '../../db/schema.js';
import { requireCabinetMember } from '../cabinets/service.js';

export const cabinetParamsSchema = z.object({ cabinetId: entityIdSchema });

const creationDataSchema = z.object({
  key: z.object({ id: entityIdSchema, cabinetId: entityIdSchema }),
});
const creationReceiptSchema = z.object({
  code: z.literal('OK'),
  data: creationDataSchema,
});
const loanReceiptSchema = <T extends 'checkout' | 'return'>(type: T) => creationReceiptSchema.extend({
  data: creationDataSchema.extend({
    event: z.object({
      id: entityIdSchema,
      cabinetId: entityIdSchema,
      keyId: entityIdSchema,
      type: z.literal(type),
      relatedLoanId: entityIdSchema,
    }),
  }),
});
export const checkoutReceiptSchema = loanReceiptSchema('checkout');
export const returnReceiptSchema = loanReceiptSchema('return');

export function registerKeyOperationResultRoutes(app: FastifyInstance): void {
  app.get('/cabinets/:cabinetId/keys/creation-result', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { cabinetId } = cabinetParamsSchema.parse(request.params);
    const { requestId } = keyOperationResultQuerySchema.parse(request.query);
    const { id: actorId } = await requireAuth(request);
    const database = requireDatabase();
    await requireCabinetMember(database, cabinetId, actorId);

    const receipt = creationReceiptSchema.safeParse(await readSuccessfulIdempotencyResult(
      database,
      { actorId, operation: 'keys.add', requestId },
    ));
    const notFound = new AppError(404, 'KEY_CREATION_RESULT_NOT_FOUND', '未找到已创建的钥匙');
    if (!receipt.success || receipt.data.data.key.cabinetId !== cabinetId) throw notFound;

    const [key] = await database
      .select({ keyId: keys.id })
      .from(keys)
      .where(and(eq(keys.id, receipt.data.data.key.id), eq(keys.cabinetId, cabinetId)))
      .limit(1);
    if (!key) throw notFound;
    return ok<KeyCreationResult>(key);
  });

  app.get('/cabinets/:cabinetId/loans/checkout-result', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { cabinetId } = cabinetParamsSchema.parse(request.params);
    const { requestId } = keyOperationResultQuerySchema.parse(request.query);
    const { id: actorId } = await requireAuth(request);
    const database = requireDatabase();
    await requireCabinetMember(database, cabinetId, actorId);

    const receipt = checkoutReceiptSchema.safeParse(await readSuccessfulIdempotencyResult(
      database,
      { actorId, operation: 'keys.checkout', requestId },
    ));
    const notFound = new AppError(404, 'LOAN_CHECKOUT_RESULT_NOT_FOUND', '未找到已领取的借用记录');
    if (!receipt.success) throw notFound;
    const { key, event } = receipt.data.data;
    if (key.cabinetId !== cabinetId || event.cabinetId !== cabinetId || event.keyId !== key.id) {
      throw notFound;
    }

    const [loan] = await database
      .select({ loanId: loans.id, keyId: loans.keyId })
      .from(loans)
      .innerJoin(keys, and(eq(keys.id, loans.keyId), eq(keys.cabinetId, loans.cabinetId)))
      .where(and(
        eq(loans.id, event.relatedLoanId),
        eq(loans.keyId, key.id),
        eq(loans.cabinetId, cabinetId),
        eq(loans.operatorId, actorId),
        eq(loans.checkoutEventId, event.id),
      ))
      .limit(1);
    if (!loan) throw notFound;
    return ok<LoanCheckoutResult>(loan);
  });
}
