import { act, renderHook } from '@testing-library/react-native';
import type { View } from 'react-native';

import { shouldAutomaticallyPromptHomeGuide } from '@/features/home/home-guide';
import { useSpotlightTarget } from '@/features/home/use-spotlight-target';

describe('first-login Home guide', () => {
  const newAccount = {
    id: 'user-new',
    homeGuidePromptedAt: null,
  };

  it('prompts a new account once in the current Home mount', () => {
    expect(shouldAutomaticallyPromptHomeGuide(newAccount)).toBe(true);
    expect(shouldAutomaticallyPromptHomeGuide(newAccount, newAccount.id)).toBe(false);
  });

  it('does not prompt an account that already handled the choice', () => {
    expect(shouldAutomaticallyPromptHomeGuide({
      id: 'user-returning',
      homeGuidePromptedAt: '2026-08-24T08:00:00.000Z',
    })).toBe(false);
  });
});

it('waits for the settings list and safe area to settle before highlighting the button', async () => {
  jest.useFakeTimers();
  try {
    const onMeasure = jest.fn();
    const { result } = await renderHook(() => useSpotlightTarget(onMeasure));
    const target = result.current!;
    const positions = [480, 220, 244, 244];
    target.ref.current = {
      measureInWindow: (report) => report(30, positions.shift()!, 200, 50),
    } as View;

    await act(async () => {
      target.measure();
      jest.runAllTimers();
    });

    expect(onMeasure).toHaveBeenCalledTimes(1);
    expect(onMeasure).toHaveBeenCalledWith({ x: 30, y: 244, width: 200, height: 50 });
  } finally {
    jest.useRealTimers();
  }
});
