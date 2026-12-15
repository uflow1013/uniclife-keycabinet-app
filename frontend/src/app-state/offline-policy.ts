import type { AppState } from './types';

export function isOfflineWriteAllowed(
  state: Pick<AppState, 'memberships'>,
  cabinetId: string,
  userId: string,
  allowShared = false,
): boolean {
  const members = state.memberships.filter(
    (membership) => membership.cabinetId === cabinetId && membership.active,
  );
  return (allowShared || members.length === 1) && members.some((membership) => membership.userId === userId);
}
