import { type PropsWithChildren, useEffect } from 'react';
import { Keyboard } from 'react-native';
import Animated, {
  KeyboardState, useAnimatedKeyboard, useAnimatedStyle, useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function KeyFormContainer({ children }: PropsWithChildren) {
  const { bottom } = useSafeAreaInsets();
  const { height, state } = useAnimatedKeyboard();
  const target = useSharedValue(0);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', ({ endCoordinates }) => {
      target.value = endCoordinates.height;
    });
    return () => show.remove();
  }, [target]);

  const keyboardInset = useAnimatedStyle(() => {
    // Ignore movement behind the home indicator, including the first
    // frame when iOS can briefly report a nonzero height before opening.
    const current = Math.max(0, height.value - bottom);
    const distance = target.value - bottom;
    // Layout trails the first part of the iOS keyboard animation. Ease the
    // inset forward based on progress so dropped frames cannot reverse it.
    const remaining = state.value === KeyboardState.OPENING && distance > 0
      ? Math.max(0, 1 - current / distance)
      : 0;
    const lead = 0.75 * current * remaining;
    return { paddingBottom: current + lead };
  });

  return (
    <Animated.View className="flex-1" style={keyboardInset} testID="key-form">
      {children}
    </Animated.View>
  );
}
