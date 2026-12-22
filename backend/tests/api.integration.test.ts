import { describe, expect, it } from 'vitest';

import { buildServer } from '../src/app/server.js';

const databaseTest = process.env.RUN_DATABASE_TESTS === 'true' ? describe : describe.skip;

databaseTest('backend API workflow', () => {
  it('supports registration, cabinet initialization, key checkout, return, and activity', async () => {
    const app = await buildServer();
    const email = `api-${Date.now()}@example.com`;
    const registerResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email,
        password: 'password-123',
        displayName: 'API Test',
        locale: 'en-US',
        acceptedTerms: true,
        acceptedPrivacy: true,
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const registerBody = registerResponse.json();
    expect(registerBody.data.user).toMatchObject({
      loginCount: 1,
      homeGuidePromptedAt: null,
    });
    expect(Date.parse(registerBody.data.user.lastLoginAt)).not.toBeNaN();
    const token = registerBody.data.session.token as string;
    const authorization = { authorization: `Bearer ${token}` };
    expect(Date.parse(registerBody.data.session.expiresAt)).not.toBeNaN();

    const sessionResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: authorization,
    });
    expect(sessionResponse.statusCode).toBe(200);
    expect(sessionResponse.json()).toMatchObject({
      code: 'OK',
      message: expect.any(String),
      data: { user: { id: registerBody.data.user.id, email } },
    });

    const guideResponse = await app.inject({
      method: 'PATCH',
      url: '/api/v1/users/me/home-guide',
      headers: authorization,
      payload: {
        prompted: true,
        requestId: 'home-guide-request-0001',
      },
    });
    expect(guideResponse.statusCode).toBe(200);
    expect(Date.parse(guideResponse.json().data.homeGuidePromptedAt)).not.toBeNaN();

    const signInResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-in',
      payload: { email, password: 'password-123' },
    });
    expect(signInResponse.statusCode).toBe(200);
    expect(signInResponse.json()).toMatchObject({
      code: 'OK',
      message: expect.any(String),
      data: {
        user: { id: registerBody.data.user.id, loginCount: 2 },
        session: { token: expect.any(String), expiresAt: expect.any(String) },
      },
    });

    const bindResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/cabinets/initialize',
      headers: authorization,
      payload: {
        productQrCode: 'uniclife://cabinet/v1/init/BG5163-BK/uniclife-bg5163-bk-2026',
        name: 'Integration Cabinet',
        timeZone: 'Asia/Shanghai',
        requestId: 'bind-request-0001',
      },
    });
    expect(bindResponse.statusCode).toBe(200);
    const cabinet = bindResponse.json().data.cabinet;
    expect(cabinet.version).toBe(1);

    const detailResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/cabinets/${cabinet.id}`,
      headers: authorization,
    });
    expect(detailResponse.statusCode).toBe(200);
    const firstSlot = detailResponse.json().data.slots[0];

    const addResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/cabinets/${cabinet.id}/keys`,
      headers: authorization,
      payload: {
        slotId: firstSlot.id,
        name: 'Reception',
        note: 'Front desk',
        expectedVersion: cabinet.version,
        requestId: 'add-key-request-0001',
      },
    });
    expect(addResponse.statusCode).toBe(200);
    const key = addResponse.json().data.key;
    expect(addResponse.json().data.cabinetVersion).toBe(2);

    const replayResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/cabinets/${cabinet.id}/keys`,
      headers: authorization,
      payload: {
        slotId: firstSlot.id,
        name: 'Reception',
        note: 'Front desk',
        expectedVersion: cabinet.version,
        requestId: 'add-key-request-0001',
      },
    });
    expect(replayResponse.json()).toEqual(addResponse.json());

    const checkoutResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/keys/${key.id}/checkout`,
      headers: authorization,
      payload: {
        borrowerName: 'Sample Borrower',
        expectedReturnAt: new Date(Date.now() + 60_000).toISOString(),
        expectedVersion: 2,
        requestId: 'checkout-request-0001',
      },
    });
    expect(checkoutResponse.statusCode).toBe(200);
    expect(checkoutResponse.json().data.key.status).toBe('borrowed');

    const returnResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/keys/${key.id}/return`,
      headers: authorization,
      payload: {
        expectedVersion: 3,
        requestId: 'return-request-0001',
      },
    });
    expect(returnResponse.statusCode).toBe(200);
    expect(returnResponse.json()).toMatchObject({
      code: 'OK',
      message: expect.any(String),
      data: {
        key: { id: key.id, status: 'available' },
        event: {
          type: 'return',
          relatedLoanId: checkoutResponse.json().data.event.relatedLoanId,
        },
        cabinetVersion: 4,
      },
    });

    const secondCheckoutResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/keys/${key.id}/checkout`,
      headers: authorization,
      payload: {
        borrowerName: 'Second Borrower',
        expectedVersion: 4,
        requestId: 'checkout-request-0002',
      },
    });
    expect(secondCheckoutResponse.statusCode).toBe(200);

    const legacyReturnReplay = await app.inject({
      method: 'POST',
      url: `/api/v1/keys/${key.id}/return`,
      headers: authorization,
      payload: { expectedVersion: 3, requestId: 'return-request-0001' },
    });
    expect(legacyReturnReplay.statusCode).toBe(200);
    expect(legacyReturnReplay.json()).toEqual(returnResponse.json());

    const detailAfterReplay = await app.inject({
      method: 'GET',
      url: `/api/v1/cabinets/${cabinet.id}`,
      headers: authorization,
    });
    expect(detailAfterReplay.statusCode).toBe(200);
    expect(detailAfterReplay.json().data.activeLoans).toMatchObject([
      { id: secondCheckoutResponse.json().data.event.relatedLoanId },
    ]);

    const bulkDeleteResponse = await app.inject({
      method: 'DELETE',
      url: `/api/v1/cabinets/${cabinet.id}/keys`,
      headers: authorization,
      payload: {
        expectedVersion: 5,
        requestId: 'delete-keys-request-0001',
      },
    });
    expect(bulkDeleteResponse.statusCode).toBe(200);
    expect(bulkDeleteResponse.json().data).toMatchObject({
      deletedCount: 1,
      cancelledLoanCount: 1,
      cabinetVersion: 6,
    });

    const loansResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/records/loans?status=returned',
      headers: authorization,
    });
    expect(loansResponse.statusCode).toBe(200);
    expect(loansResponse.json().data.items).toHaveLength(1);

    const cancelledLoansResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/records/loans?status=cancelled',
      headers: authorization,
    });
    expect(cancelledLoansResponse.statusCode).toBe(200);
    expect(cancelledLoansResponse.json().data.items).toHaveLength(1);

    const eventsResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/records/events?cabinetId=${cabinet.id}`,
      headers: authorization,
    });
    expect(eventsResponse.statusCode).toBe(200);
    expect(eventsResponse.json().data.items.map((event: { type: string }) => event.type)).toEqual(
      expect.arrayContaining(['cabinet_initialized', 'key_added', 'checkout', 'return', 'keys_deleted']),
    );
    expect(eventsResponse.json().data.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'return',
          summaryData: expect.objectContaining({ borrowerName: 'Sample Borrower' }),
        }),
      ]),
    );

    await app.close();
  });

});
