import React, { useCallback, useRef, useState } from 'react';
import { Animated, Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { pressDuration, pressScaleValue } from '../lib/feel';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type PressButtonProps = Omit<PressableProps, 'style' | 'onPressIn' | 'onPressOut'> & {
  style?: StyleProp<ViewStyle>;
  /** Extra style while the finger is down (for example a lighter opacity). */
  pressedStyle?: StyleProp<ViewStyle>;
  onPressIn?: PressableProps['onPressIn'];
  onPressOut?: PressableProps['onPressOut'];
};

/**
 * The one pressable of the app that gives way a little while pressed
 * (TASK-19A 5): scale 0.98 in 90 ms, none with reduced motion. Buttons and
 * cards use it so the feeling is the same everywhere.
 */
export function PressButton({ style, pressedStyle, onPressIn, onPressOut, children, ...rest }: PressButtonProps) {
  const { reduceMotion } = useTheme();
  const scale = useRef(new Animated.Value(1)).current;
  const [pressed, setPressed] = useState(false);

  const animate = useCallback(
    (toValue: number) => {
      Animated.timing(scale, {
        toValue,
        duration: pressDuration(reduceMotion),
        useNativeDriver: true,
      }).start();
    },
    [reduceMotion, scale],
  );

  return (
    <AnimatedPressable
      {...rest}
      onPressIn={(event) => {
        setPressed(true);
        animate(pressScaleValue(reduceMotion));
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        setPressed(false);
        animate(1);
        onPressOut?.(event);
      }}
      style={[style, pressed ? pressedStyle : null, { transform: [{ scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}
