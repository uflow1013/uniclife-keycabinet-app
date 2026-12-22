import { useMemo, useState } from 'react';

import type { AppActions } from './types';

// Actions can outlive their screens (e.g. a checkout finishing after Back).
// Only the restart control subscribes, so ordinary requests don't rerender the app.
function createActionActivity() {
  const listeners = new Set<() => void>();
  let pending = 0;
  const notify = () => listeners.forEach((listener) => listener());
  const settled = () => {
    pending -= 1;
    if (!pending) notify();
  };

  return {
    isBusy: () => pending > 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    track(actions: AppActions): AppActions {
      return Object.fromEntries(Object.entries(actions).map(([key, action]) => {
        const invoke: (...args: never[]) => Promise<unknown> = action;
        return [key, (...args: never[]) => {
          const result = invoke(...args);
          pending += 1;
          if (pending === 1) notify();
          void result.then(settled, settled);
          return result;
        }];
      })) as AppActions;
    },
  };
}

export function useActionActivity(actions: AppActions) {
  const [activity] = useState(createActionActivity);
  const trackedActions = useMemo(() => activity.track(actions), [actions, activity]);
  return { activity, trackedActions };
}
