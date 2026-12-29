import type { PropsWithChildren } from 'react';
import { KeyboardAvoidingView } from 'react-native';

export function KeyFormContainer({ children }: PropsWithChildren) {
  return (
    <KeyboardAvoidingView behavior="padding" className="flex-1" testID="key-form">
      {children}
    </KeyboardAvoidingView>
  );
}
