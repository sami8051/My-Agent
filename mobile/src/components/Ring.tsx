import React, { useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useTheme } from '../theme/ThemeProvider';
import type { RingState } from '../lib/status';
import { ringLabels } from '../lib/status';

const RADIUS = 15;
const CENTER = 20;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const ARC_FRACTION = 0.62;
const ARC_END_RADIANS = ((-90 + ARC_FRACTION * 360) * Math.PI) / 180;
const ORB_X = CENTER + RADIUS * Math.cos(ARC_END_RADIANS);
const ORB_Y = CENTER + RADIUS * Math.sin(ARC_END_RADIANS);

/**
 * The work-item ring, drawn with the mark's weight: stroke 0.14 of the size,
 * round ends, and an orb as the moving point.
 * working: arc with an orb turning slowly; needs_you: open arc with an amber orb;
 * done: closed ring with a small tick; failed: broken ring; waiting: empty ring.
 */
export function Ring({
  state,
  size = 22,
  decorative,
  label,
  color,
}: {
  state: RingState;
  size?: number;
  decorative?: boolean;
  label?: string;
  color?: string;
}) {
  const { colors, reduceMotion } = useTheme();
  const spin = useRef(new Animated.Value(0)).current;
  const shouldSpin = state === 'working' && !reduceMotion;

  useEffect(() => {
    // Keep the rotate transform always present and stop the loop at 0, so Android
    // never keeps the last native rotation when the state changes.
    spin.stopAnimation();
    spin.setValue(0);
    if (!shouldSpin) return undefined;
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 2400,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      spin.stopAnimation();
      spin.setValue(0);
    };
  }, [shouldSpin, spin]);

  const stroke = Math.max(1.4, size * 0.14);
  const pixelStroke = state === 'waiting' ? Math.max(1, size * 0.07) : stroke;
  const viewStroke = pixelStroke * (40 / size);
  const ringColor =
    color ?? (state === 'failed' ? colors.error : state === 'waiting' ? colors.inkMuted : colors.ink);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  const a11yProps = decorative
    ? {
        accessible: false,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants' as const,
      }
    : {
        accessible: true,
        accessibilityRole: 'image' as const,
        accessibilityLabel: label ?? `Status: ${ringLabels[state]}`,
      };

  return (
    <View style={{ width: size, height: size }} {...a11yProps}>
      <Animated.View
        style={{
          width: size,
          height: size,
          transform: [{ rotate }],
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 40 40">
          {state === 'working' ? (
            <>
              <Circle
                cx={CENTER}
                cy={CENTER}
                r={RADIUS}
                stroke={ringColor}
                strokeWidth={viewStroke}
                strokeLinecap="round"
                fill="none"
                strokeDasharray={`${CIRCUMFERENCE * ARC_FRACTION} ${CIRCUMFERENCE * (1 - ARC_FRACTION)}`}
                transform="rotate(-90 20 20)"
              />
              <Circle cx={ORB_X} cy={ORB_Y} r={4} fill={colors.orb} />
            </>
          ) : null}
          {state === 'needs_you' ? (
            <>
              <Circle
                cx={CENTER}
                cy={CENTER}
                r={RADIUS}
                stroke={ringColor}
                strokeWidth={viewStroke}
                strokeLinecap="round"
                fill="none"
                strokeDasharray={`${CIRCUMFERENCE * 0.78} ${CIRCUMFERENCE * 0.22}`}
                transform="rotate(-120 20 20)"
              />
              <Circle cx={29.6} cy={7.4} r={3.8} fill={colors.attention} />
            </>
          ) : null}
          {state === 'done' ? (
            <>
              <Circle cx={CENTER} cy={CENTER} r={RADIUS} stroke={ringColor} strokeWidth={viewStroke} fill="none" />
              <Path
                d="M12.5 20.6 L17.8 25.6 L27.4 14.8"
                stroke={ringColor}
                strokeWidth={viewStroke}
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </>
          ) : null}
          {state === 'failed' ? (
            <Circle
              cx={CENTER}
              cy={CENTER}
              r={RADIUS}
              stroke={ringColor}
              strokeWidth={viewStroke}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={`${CIRCUMFERENCE * 0.2} ${CIRCUMFERENCE * 0.09}`}
            />
          ) : null}
          {state === 'waiting' ? (
            <Circle
              cx={CENTER}
              cy={CENTER}
              r={RADIUS}
              stroke={ringColor}
              strokeWidth={viewStroke}
              strokeLinecap="round"
              fill="none"
            />
          ) : null}
        </Svg>
      </Animated.View>
    </View>
  );
}

