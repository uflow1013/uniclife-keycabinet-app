import type { LoanTimeOverlap, SyncLoanRequest, SyncLoanResult } from '@uniclife/shared';
import { and, asc, eq, gt, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';

import { toIsoDate } from '../../common/domain/dates.js';
import { toEvent, toKey } from '../../common/domain/mappers.js';
import { AppError } from '../../common/http/errors.js';
import { claimRequest } from '../../common/http/idempotency.js';
import { ok } from '../../common/http/response.js';
import { createEntityId } from '../../common/security/ids.js';
import type { AppTransaction } from '../../db/client.js';
import { cabinetEvents, cabinets, keys, loans } from '../../db/schema.js';
import { appendAudit } from '../audit/service.js';
import { lockKeyCabinet, requireCabinetMember, touchCabinet } from '../cabinets/service.js';
import type { CabinetRealtimeChange } from '../realtime/hub.js';
import { checkoutReceiptSchema, returnReceiptSchema } from './operation-results.js';

function requestConflict(): never {
  throw new AppError(409, 'REQUEST_ID_CONFLICT', '请求编号与原借用记录不一致');
}

function auditReason(reason: string): string {
  return reason
    .replace(/\S+@\S+/g, '[redacted]')
    .replace(/\+?\d(?:[\s().-]*\d){6,}/g, '[redacted]');
}

async function findCommittedLoan(
  tx: AppTransaction,
  key: typeof keys.$inferSelect,
  actorId: string,
  response: unknown,
) {
  const receipt = checkoutReceiptSchema.safeParse(response);
  if (!receipt.success) requestConflict();
  const { event, key: previous } = receipt.data.data;
  if (previous.id !== key.id || previous.cabinetId !== key.cabinetId ||
      event.keyId !== key.id || event.cabinetId !== key.cabinetId) requestConflict();

  const [loan] = await tx.select().from(loans).where(and(
    eq(loans.id, event.relatedLoanId),
    eq(loans.checkoutEventId, event.id),
    eq(loans.operatorId, actorId),
    eq(loans.cabinetId, key.cabinetId),
    eq(loans.keyId, key.id),
  )).limit(1);
  if (!loan || loan.status === 'cancelled') {
    throw new AppError(409, 'ACTIVE_LOAN_NOT_FOUND', '未找到有效借用记录');
  }
  return loan;
}

async function checkInterval(
  tx: AppTransaction,
  key: typeof keys.$inferSelect,
  start: string,
  end?: string,
) {
  // [start, end) permits an immediate handoff. Check zero-duration loans
  // as points inside other borrowing periods.
  const startsBeforeEnd = end && Date.parse(start) === Date.parse(end) ? lte : lt;
  const [other] = await tx.select({
    checkedOutAt: loans.checkedOutAt,
    returnedAt: loans.returnedAt,
    operatorId: loans.operatorId,
  }).from(loans).where(and(
    eq(loans.cabinetId, key.cabinetId),
    eq(loans.keyId, key.id),
    ne(loans.status, 'cancelled'),
    end ? startsBeforeEnd(loans.checkedOutAt, end) : undefined,
    or(isNull(loans.returnedAt), gt(loans.returnedAt, start)),
  )).orderBy(asc(loans.checkedOutAt)).limit(1);
  if (other) {
    const details: LoanTimeOverlap = {
      checkedOutAt: toIsoDate(other.checkedOutAt),
      ...(other.returnedAt ? { returnedAt: toIsoDate(other.returnedAt) } : {}),
      operatorId: other.operatorId,
    };
    throw new AppError(409, 'LOAN_TIME_OVERLAP', '借用时间与已有记录重叠', details);
  }
}

export async function syncLoan(
  tx: AppTransaction,
  keyId: string,
  actorId: string,
  { checkout, returned, correction }: SyncLoanRequest,
): Promise<SyncLoanResult & { change?: CabinetRealtimeChange }> {
  // Use the original endpoints' receipts. Even if a response was lost or a
  // different client submitted the return, never close a newer active loan.
  const claim = (operation: string, requestId: string) =>
    claimRequest(tx, { actorId, operation, requestId, retainSuccessfulResult: true });
  const checkoutReceipt = await claim('keys.checkout', checkout.requestId);
  const returnReceipt = returned && await claim('keys.return', returned.requestId);
  const current = await lockKeyCabinet(tx, keyId);
  const { cabinetId } = current;
  await requireCabinetMember(tx, cabinetId, actorId);

  const existing = checkoutReceipt.replayed
    ? await findCommittedLoan(tx, current, actorId, checkoutReceipt.response)
    : undefined;
  const loanId = existing?.id ?? createEntityId('loan');
  if (existing && existing.borrowerName !== checkout.borrowerName) requestConflict();
  if (existing && correction && (
    Date.parse(existing.checkedOutAt) !== Date.parse(checkout.checkedOutAt) ||
    (returned && existing.returnedAt && Date.parse(existing.returnedAt) !== Date.parse(returned.returnedAt))
  )) requestConflict();

  if (returnReceipt?.replayed) {
    const receipt = returnReceiptSchema.safeParse(returnReceipt.response);
    if (!existing || !receipt.success || receipt.data.data.key.id !== keyId ||
        receipt.data.data.event.relatedLoanId !== loanId ||
        receipt.data.data.event.id !== existing.returnEventId) requestConflict();
    return { loanId };
  }
  if (existing && !returned) return { loanId };
  if (existing?.status === 'returned' && returnReceipt) {
    const [previous] = await tx.select({ event: cabinetEvents, version: cabinets.version })
      .from(cabinetEvents).innerJoin(cabinets, eq(cabinets.id, cabinetEvents.cabinetId))
      .where(and(
        eq(cabinetEvents.cabinetId, cabinetId),
        eq(cabinetEvents.keyId, keyId),
        eq(cabinetEvents.id, existing.returnEventId ?? ''),
        eq(cabinetEvents.relatedLoanId, loanId),
        eq(cabinetEvents.type, 'return'),
      )).limit(1);
    if (!previous) throw new AppError(409, 'ACTIVE_LOAN_NOT_FOUND', '未找到归还记录');
    await returnReceipt.save(ok({
      key: toKey(current), event: toEvent(previous.event), cabinetVersion: previous.version,
    }, '钥匙已归还'));
    return { loanId };
  }

  const start = existing?.checkedOutAt ?? checkout.checkedOutAt;
  const end = returned?.returnedAt;
  const startTime = Date.parse(start);
  const endTime = end ? Date.parse(end) : undefined;
  if (!Number.isFinite(startTime) || (endTime !== undefined && (!Number.isFinite(endTime) || endTime < startTime))) {
    throw new AppError(409, 'LOAN_TIME_INVALID', '请核实借还时间和先后顺序');
  }
  if (!existing) {
    if (checkout.expectedReturnAt && !(Date.parse(checkout.expectedReturnAt) > startTime)) {
      throw new AppError(400, 'EXPECTED_RETURN_INVALID', '预计归还时间必须晚于领取时间');
    }
    await checkInterval(tx, current, start, end);
    if (!end && current.status !== 'available') {
      throw new AppError(409, 'KEY_NOT_AVAILABLE', '钥匙当前不可领取');
    }
  } else if (current.status !== 'borrowed') {
    throw new AppError(409, 'KEY_NOT_BORROWED', '钥匙当前未被领取');
  }

  const checkoutEventId = existing?.checkoutEventId ?? createEntityId('event');
  const returnEventId = end ? createEntityId('event') : null;
  const closing = { status: 'returned' as const, returnedAt: end, returnOperatorId: actorId, returnEventId };
  if (existing) {
    await tx.update(loans).set(closing).where(eq(loans.id, loanId));
  } else {
    // A historical pair is inserted already closed. It never occupies the
    // one-active-loan slot, even for the duration of this transaction.
    await tx.insert(loans).values({
      id: loanId, cabinetId, keyId, checkoutEventId, operatorId: actorId,
      borrowerName: checkout.borrowerName, borrowerContact: checkout.borrowerContact,
      checkedOutAt: start, expectedReturnAt: checkout.expectedReturnAt,
      ...(end ? closing : {}),
    });
  }

  let key = current;
  if (existing || endTime === undefined || (current.status === 'available' && endTime > Date.parse(current.updatedAt))) {
    const [updated] = await tx.update(keys).set({
      status: end ? 'available' : 'borrowed',
      updatedAt: sql`greatest(${keys.updatedAt}, ${end ?? start}::timestamptz)`,
    }).where(eq(keys.id, keyId)).returning();
    if (!updated) throw new AppError(404, 'KEY_NOT_FOUND', '钥匙不存在');
    key = updated;
  }
  const { version } = await touchCabinet(tx, cabinetId, undefined, !existing && end ? 2 : 1);

  async function record(type: 'checkout' | 'return', eventId: string, occurredAt: string) {
    const [event] = await tx.insert(cabinetEvents).values({
      id: eventId, cabinetId, keyId, actorId, type, occurredAt, relatedLoanId: loanId,
      summaryData: { borrowerName: existing?.borrowerName ?? checkout.borrowerName, keyName: current.name },
    }).returning();
    if (!event) throw new AppError(500, 'EVENT_CREATE_FAILED', '借还记录创建失败');
    await appendAudit(tx, {
      actorId, targetType: 'key', targetId: keyId, result: 'success',
      action: type === 'checkout' ? 'keys.checked_out' : 'keys.returned',
      metadata: {
        cabinetId, loanId, eventId, offlineSync: true, occurredAt,
        ...(correction ? {
          originalCheckedOutAt: correction.originalCheckedOutAt,
          originalReturnedAt: correction.originalReturnedAt ?? null,
          correctionReason: auditReason(correction.reason),
        } : {}),
      },
    });
    return ok({
      key: toKey(key), event: toEvent(event),
      cabinetVersion: type === 'checkout' && end ? version - 1 : version,
    }, type === 'checkout' ? '钥匙已领取' : '钥匙已归还');
  }

  if (!checkoutReceipt.replayed) await checkoutReceipt.save(await record('checkout', checkoutEventId, start));
  if (returnReceipt && end && returnEventId) await returnReceipt.save(await record('return', returnEventId, end));
  return {
    loanId,
    change: { cabinetId, cabinetVersion: version, resources: ['cabinets', 'keys', 'loans', 'events'] },
  };
}
