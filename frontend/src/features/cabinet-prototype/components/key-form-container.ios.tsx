import type { PropsWithChildren } from 'react';
import Animated, { useAnimatedKeyboard, useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function KeyFormContainer({ children }: PropsWithChildren) {
  const { bottom } = useSafeAreaInsets();
  // Use the keyboard frames available in the installed iOS runtime. The
  // outer SafeAreaView has already reserved the home indicator inset.
  const { height } = useAnimatedKeyboard();
  const keyboardInset = useAnimatedStyle(() => ({
    paddingBottom: Math.max(0, height.value - bottom),
  }));

  return (
    <Animated.View className="flex-1" style={keyboardInset} testID="key-form">
      {children}
    </Animated.View>
  );
}
