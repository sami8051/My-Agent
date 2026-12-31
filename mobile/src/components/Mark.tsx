import React, { useEffect, useId, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';
import Svg, { Circle, Defs, Mask, Path, Rect } from 'react-native-svg';
import { useTheme } from '../theme/ThemeProvider';
import type { RingState } from '../lib/status';

export type MarkState = RingState | 'offline';

const BUBBLE_PATH =
  'M50 11.5A38.5 38.5 0 0 1 88.5 50A38.5 38.5 0 0 1 50 88.5H20.5A9 9 0 0 1 11.5 79.5V50A38.5 38.5 0 0 1 50 11.5Z ' +
  'M50 26.5A23.5 23.5 0 0 1 73.5 50A23.5 23.5 0 0 1 50 73.5H28.0A1.5 1.5 0 0 1 26.5 72.0V50A23.5 23.5 0 0 1 50 26.5Z';

/**
 * The My Agent mark: a speech bubble drawn as a bold ring with a round orb in
 * its open corner. Geometry is copied from brand/mark.svg, never redrawn by eye.
 */
export function Mark({
  size = 32,
  state = 'done',
  label,
  decorative,
}: {
  size?: number;
  state?: MarkState;
  label?: string;
  decorative?: boolean;
}) {
  const { colors, scheme, reduceMotion } = useTheme();
  const rawId = useId();
  const maskId = `mark-gap-${rawId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const travel = useRef(new Animated.Value(0)).current;
  const shouldTravel = state === 'working' && !reduceMotion;

  useEffect(() => {
    // Always keep the rotate transform on the view and return its value to 0.
    // Removing the transform after a native loop leaves Android on its last rotation.
    travel.stopAnimation();
    travel.setValue(0);
    if (!shouldTravel) return undefined;
    const loop = Animated.loop(
      Animated.timing(travel, {
        toValue: 1,
        duration: 2400,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      travel.stopAnimation();
      travel.setValue(0);
    };
  }, [shouldTravel, travel]);

  const bubbleColor = scheme === 'dark' ? colors.ink : colors.primary;
  const hollow = state === 'offline';
  const orbColor =
    state === 'needs_you'
      ? colors.attention
      : state === 'failed'
        ? colors.error
        : colors.orb;
  const rotate = travel.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  const a11yProps = decorative
    ? {
        accessible: false,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants' as const,
      }
    : {
        accessible: true,
        accessibilityRole: 'image' as const,
        accessibilityLabel: label ?? 'My Agent',
      };

  return (
    <View style={{ width: size, height: size }} {...a11yProps}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <Mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={100} height={100}>
            <Rect x={0} y={0} width={100} height={100} fill="#ffffff" />
            <Circle cx={71.92} cy={28.08} r={16.5} fill="#000000" />
          </Mask>
        </Defs>
        <Path
          d={BUBBLE_PATH}
          fill={bubbleColor}
          fillRule="evenodd"
          mask={`url(#${maskId})`}
        />
      </Svg>
      <Animated.View
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: size,
          height: size,
          transform: [{ rotate }],
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 100 100">
          <Circle
            cx={71.92}
            cy={28.08}
            r={hollow ? 8.6 : 10}
            fill={hollow ? 'none' : orbColor}
            stroke={hollow ? colors.orb : 'none'}
            strokeWidth={hollow ? 2.8 : 0}
          />
        </Svg>
      </Animated.View>
    </View>
  );
}
