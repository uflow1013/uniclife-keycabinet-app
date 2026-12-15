import { randomUUID } from 'node:crypto';

import type { Cabinet, CabinetDetail, CabinetEvent, Key } from '@uniclife/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildServer } from '../src/app/server.js';
import { requireDatabase } from '../src/db/client.js';
import { idempotencyRecords } from '../src/db/schema.js';

const databaseTest = process.env.RUN_DATABASE_TESTS === 'true' ? describe : describe.skip;

type Authorization = { authorization: string };
type Checkout = { key: Key; event: CabinetEvent; cabinetVersion: number };

databaseTest('offline operation identity', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    app = await buildServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  async function readData<T>(url: string, headers: Authorization): Promise<T> {
    const response = await app.inject({ method: 'GET', url, headers });
    expect(response.statusCode).toBe(200);
    return response.json().data as T;
  }

  async function writeData<T>(
    url: string,
    payload: object,
    headers?: Authorization,
  ): Promise<T> {
    const response = await app.inject({ method: 'POST', url, headers, payload });
    expect(response.statusCode).toBeLessThan(300);
    expect(response.json().code).toBe('OK');
    return response.json().data as T;
  }

  async function createAccount() {
    const { user, session } = await writeData<{ user: { id: string }; session: { token: string } }>(
      '/api/v1/auth/register',
      {
        email: `offline-identity-${randomUUID()}@example.com`,
        password: 'password-123',
        displayName: 'Offline Identity Test',
        locale: 'en-US',
        acceptedTerms: true,
        acceptedPrivacy: true,
      },
    );
    return { userId: user.id, headers: { authorization: `Bearer ${session.token}` } };
  }

  async function createCabinet(headers: Authorization) {
    const { cabinet } = await writeData<{ cabinet: Cabinet }>('/api/v1/cabinets/initialize', {
      productQrCode: 'uniclife://cabinet/v1/init/BG5163-BK/uniclife-bg5163-bk-2026',
      name: 'Offline Identity Cabinet',
    }, headers);
    return readData<CabinetDetail>(`/api/v1/cabinets/${cabinet.id}`, headers);
  }

  async function addKey(detail: CabinetDetail, slotIndex: number, requestId: string, headers: Authorization) {
    return writeData<{ key: Key; cabinetVersion: number }>(
      `/api/v1/cabinets/${detail.cabinet.id}/keys`,
      { slotId: detail.slots[slotIndex]?.id, name: `Key ${slotIndex + 1}`, requestId },
      headers,
    );
  }

  async function checkout(key: Key, requestId: string, headers: Authorization) {
    return writeData<Checkout>(`/api/v1/keys/${key.id}/checkout`, {
      borrowerName: 'Offline Borrower',
      requestId,
    }, headers);
  }

  it('recovers only the original actor’s matching key and loan, including retained expired records', async () => {
    const owner = await createAccount();
    const member = await createAccount();
    const detail = await createCabinet(owner.headers);
    const other = await createCabinet(owner.headers);
    const path = `/api/v1/cabinets/${detail.cabinet.id}`;
    const createRequest = 'offline-key-create';
    const checkoutRequest = 'offline-key-checkout';
    const added = await addKey(detail, 0, createRequest, owner.headers);
    const { key } = added;
    const checkedOut = await checkout(key, checkoutRequest, owner.headers);
    const { event: checkoutEvent } = checkedOut;

    await requireDatabase().update(idempotencyRecords)
      .set({ expiresAt: new Date(Date.now() - 60_000).toISOString() })
      .where(and(
        eq(idempotencyRecords.actorId, owner.userId),
        inArray(idempotencyRecords.requestId, [createRequest, checkoutRequest]),
      ));

    const createdUrl = `${path}/keys/creation-result?requestId=${createRequest}`;
    const checkoutUrl = `${path}/loans/checkout-result?requestId=${checkoutRequest}`;
    const unauthed = await app.inject(createdUrl);
    expect(unauthed.statusCode).toBe(401);
    const invalidQuery = await app.inject({
      url: `${path}/keys/creation-result?requestId=short`, headers: owner.headers,
    });
    expect(invalidQuery.statusCode).toBe(400);
    expect(invalidQuery.json().code).toBe('VALIDATION_ERROR');
    const forbidden = await app.inject({ url: checkoutUrl, headers: member.headers });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().code).toBe('MEMBERSHIP_REQUIRED');
    const wrongCabinet = await app.inject({
      url: createdUrl.replace(detail.cabinet.id, other.cabinet.id),
      headers: owner.headers,
    });
    expect(wrongCabinet.statusCode).toBe(404);
    expect(wrongCabinet.json().code).toBe('KEY_CREATION_RESULT_NOT_FOUND');
    const wrongOperation = await app.inject({
      url: checkoutUrl.replace(checkoutRequest, createRequest),
      headers: owner.headers,
    });
    expect(wrongOperation.statusCode).toBe(404);
    expect(wrongOperation.json().code).toBe('LOAN_CHECKOUT_RESULT_NOT_FOUND');

    const { invitation } = await writeData<{ invitation: { joinQrCode: string } }>(
      `${path}/join-invitations`, {}, owner.headers,
    );
    const { membership } = await writeData<{ membership: { id: string } }>('/api/v1/cabinets/join', {
      joinQrCode: invitation.joinQrCode,
    }, member.headers);
    for (const url of [createdUrl, checkoutUrl]) {
      const otherActor = await app.inject({ url, headers: member.headers });
      expect(otherActor.statusCode).toBe(404);
    }

    expect(await readData(createdUrl, owner.headers)).toEqual({ keyId: key.id });
    expect(await readData(checkoutUrl, owner.headers)).toEqual({
      keyId: key.id,
      loanId: checkoutEvent.relatedLoanId,
    });
    expect(await addKey(detail, 0, createRequest, owner.headers)).toEqual(added);
    const wrongSlot = await app.inject({
      method: 'POST', url: `${path}/keys`, headers: owner.headers,
      payload: { requestId: createRequest, name: 'Wrong Slot', slotId: detail.slots[1]?.id },
    });
    expect(wrongSlot.statusCode).toBe(409);
    expect(wrongSlot.json().code).toBe('REQUEST_ID_CONFLICT');
    await writeData(`/api/v1/keys/${key.id}/return`, {
      loanId: checkoutEvent.relatedLoanId,
      requestId: 'offline-return-once',
    }, owner.headers);
    expect(await readData(checkoutUrl, owner.headers)).toEqual({
      keyId: key.id,
      loanId: checkoutEvent.relatedLoanId,
    });
    expect(await checkout(key, checkoutRequest, owner.headers)).toEqual(checkedOut);
    expect((await readData<CabinetDetail>(path, owner.headers)).activeLoans).toHaveLength(0);

    const memberCreateRequest = 'offline-key-member-create';
    const { key: memberKey } = await addKey(detail, 1, memberCreateRequest, member.headers);
    const differentCheckoutKey = await app.inject({
      method: 'POST', url: `/api/v1/keys/${memberKey.id}/checkout`, headers: owner.headers,
      payload: { requestId: checkoutRequest, borrowerName: 'Wrong Checkout' },
    });
    expect(differentCheckoutKey.statusCode).toBe(409);
    expect(differentCheckoutKey.json().code).toBe('REQUEST_ID_CONFLICT');
    const memberUrl = `${path}/keys/creation-result?requestId=${memberCreateRequest}`;
    expect(await readData(memberUrl, member.headers)).toEqual({ keyId: memberKey.id });
    const remove = await app.inject({
      method: 'DELETE', url: `${path}/members/${membership.id}`, headers: owner.headers,
    });
    expect(remove.statusCode).toBe(200);
    const formerMember = await app.inject({ url: memberUrl, headers: member.headers });
    expect(formerMember.statusCode).toBe(403);
    const formerMemberReplay = await app.inject({
      method: 'POST', url: `${path}/keys`, headers: member.headers,
      payload: { requestId: memberCreateRequest, name: memberKey.name, slotId: memberKey.slotId },
    });
    expect(formerMemberReplay.statusCode).toBe(403);

    const deleted = await app.inject({
      method: 'DELETE', url: `/api/v1/keys/${key.id}`, headers: owner.headers,
    });
    expect(deleted.statusCode).toBe(200);
    for (const url of [createdUrl, checkoutUrl]) {
      const stale = await app.inject({ url, headers: owner.headers });
      expect(stale.statusCode).toBe(404);
    }
  });

  it('returns only the specified loan and does not change a newer or unrelated checkout', async () => {
    const { headers, userId } = await createAccount();
    const detail = await createCabinet(headers);
    const { key } = await addKey(detail, 0, 'offline-add-key-one', headers);
    const { key: otherKey } = await addKey(detail, 1, 'offline-add-key-two', headers);
    const older = await checkout(key, 'offline-old-loan', headers);
    const returned = await writeData<Checkout>(`/api/v1/keys/${key.id}/return`, {
      loanId: older.event.relatedLoanId,
      requestId: 'offline-return-old',
      expectedVersion: older.cabinetVersion,
    }, headers);
    await requireDatabase().update(idempotencyRecords)
      .set({ expiresAt: new Date(Date.now() - 60_000).toISOString() })
      .where(and(
        eq(idempotencyRecords.actorId, userId),
        eq(idempotencyRecords.operation, 'keys.return'),
        eq(idempotencyRecords.requestId, 'offline-return-old'),
      ));
    const newer = await checkout(key, 'offline-new-loan', headers);
    const other = await checkout(otherKey, 'offline-other-loan', headers);

    const [duplicate, unrelated, mismatchedId, mismatchedKey] = await Promise.all([
      app.inject({
        method: 'POST', url: `/api/v1/keys/${key.id}/return`, headers,
        payload: {
          loanId: older.event.relatedLoanId,
          requestId: 'offline-return-old-late',
          expectedVersion: older.cabinetVersion,
        },
      }),
      app.inject({
        method: 'POST', url: `/api/v1/keys/${key.id}/return`, headers,
        payload: { loanId: other.event.relatedLoanId, requestId: 'offline-return-wrong-loan' },
      }),
      app.inject({
        method: 'POST', url: `/api/v1/keys/${key.id}/return`, headers,
        payload: { loanId: newer.event.relatedLoanId, requestId: 'offline-return-old' },
      }),
      app.inject({
        method: 'POST', url: `/api/v1/keys/${otherKey.id}/return`, headers,
        payload: { requestId: 'offline-return-old' },
      }),
    ]);
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().data).toMatchObject({
      key: { id: key.id, status: 'borrowed' },
      event: { id: returned.event.id, relatedLoanId: older.event.relatedLoanId },
      cabinetVersion: other.cabinetVersion,
    });
    expect(unrelated.statusCode).toBe(409);
    expect(unrelated.json().code).toBe('ACTIVE_LOAN_NOT_FOUND');
    expect(mismatchedId.statusCode).toBe(409);
    expect(mismatchedId.json().code).toBe('REQUEST_ID_CONFLICT');
    expect(mismatchedKey.statusCode).toBe(409);
    expect(mismatchedKey.json().code).toBe('REQUEST_ID_CONFLICT');

    const readback = await readData<CabinetDetail>(`/api/v1/cabinets/${detail.cabinet.id}`, headers);
    expect(readback.cabinet.version).toBe(other.cabinetVersion);
    expect(readback.activeLoans.map((loan) => loan.id).sort()).toEqual(
      [newer.event.relatedLoanId, other.event.relatedLoanId].sort(),
    );
    const history = await readData<{ items: CabinetEvent[] }>(
      `/api/v1/records/events?cabinetId=${detail.cabinet.id}&type=return`, headers,
    );
    expect(history.items.map((event) => event.id)).toEqual([returned.event.id]);
  });
});
