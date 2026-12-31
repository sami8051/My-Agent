import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing } from '../theme/tokens';

/**
 * Three dots that rise and fall one after the other like a wave while the
 * agent answers. Runs on the UI thread. With reduced motion the dots stay
 * still and change brightness slowly. TalkBack hears the label once.
 */
export function AnswerDots() {
  const { colors, reduceMotion } = useTheme();
  const progress = [useSharedValue(0), useSharedValue(0), useSharedValue(0)];

  useEffect(() => {
    progress.forEach((value, index) => {
      if (reduceMotion) {
        value.value = withDelay(
          index * 220,
          withRepeat(
            withSequence(
              withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.ease) }),
              withTiming(0, { duration: 1400, easing: Easing.inOut(Easing.ease) }),
            ),
            -1,
            false,
          ),
        );
      } else {
        value.value = withDelay(
          index * 180,
          withRepeat(
            withSequence(
              withTiming(1, { duration: 350, easing: Easing.out(Easing.quad) }),
              withTiming(0, { duration: 350, easing: Easing.in(Easing.quad) }),
              withTiming(0, { duration: 500 }),
            ),
            -1,
            false,
          ),
        );
      }
    });
    return () => {
      progress.forEach((value) => cancelAnimation(value));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduceMotion]);

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel="My Agent is answering"
      accessibilityLiveRegion="polite"
      style={{ paddingHorizontal: spacing.lg, paddingVertical: 6, alignItems: 'flex-start' }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          paddingHorizontal: spacing.md,
          paddingVertical: 10,
          borderRadius: radii.bubble,
          borderBottomLeftRadius: radii.bubbleSmall,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surface,
        }}
      >
        {progress.map((value, index) => (
          <Dot key={index} value={value} reduceMotion={reduceMotion} color={colors.inkMuted} />
        ))}
      </View>
    </View>
  );
}

function Dot({
  value,
  reduceMotion,
  color,
}: {
  value: ReturnType<typeof useSharedValue<number>>;
  reduceMotion: boolean;
  color: string;
}) {
  const style = useAnimatedStyle(() => {
    if (reduceMotion) {
      return {
        opacity: interpolate(value.value, [0, 1], [0.35, 1]),
        transform: [{ translateY: 0 }],
      };
    }
    return {
      opacity: 1,
      transform: [{ translateY: interpolate(value.value, [0, 1], [0, -5]) }],
    };
  });
  return (
    <Animated.View
      style={[
        { width: 7, height: 7, borderRadius: 4, backgroundColor: color },
        style,
      ]}
    />
  );
}
