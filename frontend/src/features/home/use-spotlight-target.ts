import { useCallback, useLayoutEffect, useRef } from 'react';
import { useWindowDimensions, type ViewInstance } from 'react-native';

import type { SpotlightRect } from './components/home-spotlight-guide';

export type SpotlightTarget = {
  ref: React.RefObject<ViewInstance | null>;
  measure: () => void;
};

export function useSpotlightTarget(onMeasure?: (rect: SpotlightRect) => void): SpotlightTarget | undefined {
  const ref = useRef<ViewInstance>(null);
  const frame = useRef<number>(undefined);
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();

  const measure = useCallback(() => {
    if (!onMeasure) return;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    const target = ref.current;
    if (!target) return;

    // The safe area and the list scroll position can change after the first layout.
    let previous: SpotlightRect | undefined;
    let attempts = 0;
    const read = () => {
      const id = requestAnimationFrame(() => {
        target.measureInWindow((x, y, width, height) => {
          if (frame.current !== id || ref.current !== target) return;
          const visible = width > 0 && height > 0 && x >= 0 && x + width <= screenWidth + 1 && y < screenHeight;
          const stable = previous?.x === x && previous.y === y && previous.width === width && previous.height === height;
          if (visible && stable) {
            onMeasure({ x, y, width, height });
            return;
          }
          previous = { x, y, width, height };
          if (++attempts < 30) read();
        });
      });
      frame.current = id;
    };
    read();
  }, [onMeasure, screenHeight, screenWidth]);

  useLayoutEffect(() => {
    measure();
    return () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
    };
  }, [measure]);

  return onMeasure ? { ref, measure } : undefined;
}
