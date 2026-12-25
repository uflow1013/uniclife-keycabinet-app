import { useEffect, useState } from 'react';

import { isApiError, isNetworkApiError } from '@/api/client';
import type { TranslationKey } from '@/i18n';

import type { CheckoutInput, PrototypeApp } from './types';

type CheckoutResult =
  | { status: 'success' | 'unavailable' }
  | { status: 'failed'; description: TranslationKey };

function checkoutFailure(error: unknown): CheckoutResult {
  if (isApiError(error)) {
    if (error.code === 'KEY_NOT_AVAILABLE' || error.code === 'KEY_NOT_FOUND') {
      return { status: 'unavailable' };
    }
    if (error.status === 403) return { status: 'failed', description: 'errors.forbidden' };
    if (error.status === 401) return { status: 'failed', description: 'errors.sessionExpired' };
    if (isNetworkApiError(error)) return { status: 'failed', description: 'errors.network' };
  }
  return { status: 'failed', description: 'loan.actionFailedDescription' };
}

// Reopening a key while its write is pending should resume the same request.
const pending = new Map<string, Promise<CheckoutResult>>();

export function useCheckoutSubmission(app: PrototypeApp, cabinetId: string, keyId: string) {
  const id = JSON.stringify([app.currentUserId, cabinetId, keyId]);
  const [request, setRequest] = useState(() => pending.get(id));
  const [result, setResult] = useState<CheckoutResult>();

  useEffect(() => {
    if (!request) return;
    let active = true;
    void request.then((outcome) => {
      if (active) setResult(outcome);
    });
    return () => { active = false; };
  }, [request]);

  const submit = (input: Omit<CheckoutInput, 'cabinetId' | 'keyId'>) => {
    let operation = pending.get(id);
    if (!operation) {
      operation = app.checkoutKey({ cabinetId, keyId, ...input })
        .then(() => ({ status: 'success' as const }), checkoutFailure)
        .finally(() => pending.delete(id));
      pending.set(id, operation);
    }
    setRequest(operation);
  };

  const reset = () => {
    setRequest(undefined);
    setResult(undefined);
  };

  const state: CheckoutResult | { status: 'idle' | 'submitting' } =
    result ?? { status: request ? 'submitting' : 'idle' };
  return { state, submit, reset };
}
