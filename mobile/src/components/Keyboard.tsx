import React, { useEffect, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Air between the bottom of the content and the top of the keyboard. */
export const KEYBOARD_AIR = 8;

/** Live keyboard height from the system. Used because edge-to-edge Android does not resize. */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvent, (event) => {
      setHeight(event.endCoordinates?.height ?? 0);
    });
    const hide = Keyboard.addListener(hideEvent, () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

export function useKeyboardVisible(): boolean {
  return useKeyboardHeight() > 0;
}

/**
 * Keeps the content above the keyboard. Android edge-to-edge does not resize
 * the window, so the keyboard height is applied as bottom padding. On Android
 * the reported keyboard height leaves out the navigation bar inset, so that
 * inset is added together with 8 dp of air. iOS uses the native avoiding view.
 * One mechanism only, so padding is never applied twice.
 */
export function KeyboardAvoider({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const height = useKeyboardHeight();
  const insets = useSafeAreaInsets();
  if (Platform.OS === 'ios') {
    return (
      <KeyboardAvoidingView behavior="padding" style={[{ flex: 1 }, style]}>
        {children}
      </KeyboardAvoidingView>
    );
  }
  return (
    <View
      style={[
        { flex: 1 },
        style,
        height > 0 ? { paddingBottom: height + insets.bottom + KEYBOARD_AIR } : null,
      ]}
    >
      {children}
    </View>
  );
}
