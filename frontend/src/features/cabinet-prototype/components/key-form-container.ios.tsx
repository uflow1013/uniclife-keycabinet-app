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
    const current = height.value;
    // Layout trails the first part of the iOS keyboard animation. Ease the
    // inset forward based on progress so dropped frames cannot reverse it.
    const remaining = state.value === KeyboardState.OPENING && target.value > 0
      ? Math.max(0, 1 - current / target.value)
      : 0;
    const lead = current * remaining * remaining;
    // The outer safe area already covers the home indicator.
    return { paddingBottom: Math.max(0, current + lead - bottom) };
  });

  return (
    <Animated.View className="flex-1" style={keyboardInset} testID="key-form">
      {children}
    </Animated.View>
  );
}
