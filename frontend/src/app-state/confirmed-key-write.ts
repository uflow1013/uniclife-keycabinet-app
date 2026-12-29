import type { CabinetEvent, CheckoutKeyRequest, Key, Loan } from '@uniclife/shared';

import { uniqueById } from './collections';
import type { AppState } from './types';

type KeyReceipt = { key: Key; cabinetVersion: number };
type LoanReceipt = KeyReceipt & { event: CabinetEvent };

export type ConfirmedKeyWrite =
  | { type: 'add'; result: KeyReceipt }
  | { type: 'update'; result: KeyReceipt }
  | { type: 'checkout'; result: LoanReceipt; input: CheckoutKeyRequest }
  | { type: 'return'; result: LoanReceipt };

export function applyConfirmedKeyWrite(state: AppState, write: ConfirmedKeyWrite): AppState {
  const { key, cabinetVersion } = write.result;
  const cabinet = state.cabinets.find((item) => item.id === key.cabinetId);
  if (!cabinet) return state;
  const isLatestVersion = cabinet.version <= cabinetVersion;
  const currentKey = state.keys.find((item) => item.id === key.id);
  const keyMatchesReceipt = currentKey?.status === key.status && currentKey.updatedAt === key.updatedAt;

  let loans = state.loans;
  let events = state.events;
  if (write.type === 'checkout' || write.type === 'return') {
    const { event } = write.result;
    const loanId = event.relatedLoanId;
    if (!events.some((item) => item.id === event.id)) events = [event, ...events];
    if (write.type === 'checkout' && loanId && !loans.some((loan) => loan.id === loanId) &&
      (isLatestVersion || (keyMatchesReceipt && !loans.some((loan) => loan.keyId === key.id && loan.status === 'active')))) {
      const { borrowerName } = event.summaryData;
      const loan: Loan = {
        id: loanId,
        cabinetId: key.cabinetId,
        keyId: key.id,
        borrowerName: typeof borrowerName === 'string' ? borrowerName : write.input.borrowerName,
        borrowerContact: write.input.borrowerContact?.trim() || undefined,
        checkedOutAt: event.occurredAt,
        expectedReturnAt: write.input.expectedReturnAt,
        status: 'active',
        operatorId: event.actorId,
        checkoutEventId: event.id,
      };
      loans = [loan, ...loans];
    } else if (write.type === 'return' && loanId) {
      const returned = loans.find((loan) => loan.id === loanId && loan.keyId === key.id);
      if (returned && returned.returnEventId !== event.id) {
        loans = loans.map((loan) => loan === returned ? {
          ...loan,
          status: 'returned',
          returnedAt: event.occurredAt,
          returnOperatorId: event.actorId,
          returnEventId: event.id,
        } : loan);
      }
    }
  }

  const updateKey = isLatestVersion && currentKey !== key;
  const updateVersion = cabinet.version < cabinetVersion;
  if (!updateKey && !updateVersion && loans === state.loans && events === state.events) return state;
  return {
    ...state,
    version: state.version + 1,
    cabinets: updateVersion
      ? state.cabinets.map((item) => item === cabinet ? { ...item, version: cabinetVersion } : item)
      : state.cabinets,
    slots: updateKey ? state.slots.map((slot) => slot.id === key.slotId ? { ...slot, keyId: key.id } : slot) : state.slots,
    keys: updateKey ? uniqueById([key, ...state.keys]) : state.keys,
    loans,
    events,
  };
}

export function replaceCabinetProjection(state: AppState, projected: AppState, cabinetId: string): AppState {
  const replace = <T extends { cabinetId: string }>(items: T[], next: T[]) => [
    ...items.filter((item) => item.cabinetId !== cabinetId),
    ...next.filter((item) => item.cabinetId === cabinetId),
  ];
  return {
    ...state,
    version: state.version + 1,
    cabinets: [
      ...state.cabinets.filter((cabinet) => cabinet.id !== cabinetId),
      ...projected.cabinets.filter((cabinet) => cabinet.id === cabinetId),
    ],
    memberships: replace(state.memberships, projected.memberships),
    slots: replace(state.slots, projected.slots),
    keys: replace(state.keys, projected.keys),
    loans: replace(state.loans, projected.loans),
    events: replace(state.events, projected.events).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
  };
}
