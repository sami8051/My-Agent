import React, { useEffect, useId, useRef, useState } from 'react';
import { Animated, AppState as RNAppState, Easing, View } from 'react-native';
import Svg, { Circle, Defs, Ellipse, LinearGradient, Mask, Path, Rect, Stop } from 'react-native-svg';
import { useIsFocused } from 'expo-router';
import { useTheme } from '../theme/ThemeProvider';
import type { MarkState } from './Mark';
import { subscribeTyping } from '../lib/living-signal';
import { ringShades } from '../lib/mark-shades';
import {
  BLINK_MS,
  DOWN_GLANCE_DP,
  DOWN_GLANCE_MS,
  DOUBLE_BLINK_GAP_MS,
  GLANCE_MS,
  GLANCE_TRAVEL_DP,
  ORB_PULSE_MS,
  nextRestStep,
  showsEyes,
} from '../lib/mark-blink';

// Exact geometry of our mark (brand/mark.svg, same as Mark.tsx), never redrawn by eye.
const BUBBLE_PATH =
  'M50 11.5A38.5 38.5 0 0 1 88.5 50A38.5 38.5 0 0 1 50 88.5H20.5A9 9 0 0 1 11.5 79.5V50A38.5 38.5 0 0 1 50 11.5Z ' +
  'M50 26.5A23.5 23.5 0 0 1 73.5 50A23.5 23.5 0 0 1 50 73.5H28.0A1.5 1.5 0 0 1 26.5 72.0V50A23.5 23.5 0 0 1 50 26.5Z';

const ORB_CX = 71.92;
const ORB_CY = 28.08;
const ORB_R = 10;
const ORB_HOLLOW_R = 8.6;
const ORB_TURN_MS = 2400;
const EYE_SCALE_CLOSED = 0.12;
const EYE_BLINK_CLOSE_MS = 55;

type EyePlan = 'rest' | 'working' | 'offline' | 'paused';

/**
 * Our own mark as a small living character (TASK-19A 2): pale open ring with a
 * slight 3D look (gradient and thin highlight), dark inside, two pale eyes and
 * a green orb in the gap. Used for the main chat in the header, on the empty
 * new chat and on the sign-in page. Animations run on the native driver and
 * stop in the background, when the chat is not visible and with reduced motion.
 */
export function LivingMark({
  size = 44,
  state = 'done',
  active = true,
  label,
  decorative,
}: {
  size?: number;
  state?: MarkState;
  /** False when the place is hidden (for example another page is open). */
  active?: boolean;
  label?: string;
  decorative?: boolean;
}) {
  const { colors, scheme, reduceMotion } = useTheme();
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gradientId = `living-grad-${rawId}`;
  const maskId = `living-gap-${rawId}`;
  const isFocused = useIsFocused();
  const [foreground, setForeground] = useState(() => RNAppState.currentState === 'active');

  useEffect(() => {
    const subscription = RNAppState.addEventListener('change', (next) => {
      setForeground(next === 'active');
    });
    return () => subscription.remove();
  }, []);

  const canAnimate = active && isFocused && foreground && !reduceMotion;
  const eyesShown = showsEyes(size);
  const offline = state === 'offline';

  const eyeScale = useRef(new Animated.Value(offline ? EYE_SCALE_CLOSED : 1)).current;
  const eyeX = useRef(new Animated.Value(0)).current;
  const eyeY = useRef(new Animated.Value(0)).current;
  const orbAngle = useRef(new Animated.Value(0)).current;
  const orbPulse = useRef(new Animated.Value(0)).current;
  const orbAnim = useRef<Animated.CompositeAnimation | null>(null);
  const glanceSide = useRef<1 | -1>(1);
  const previousState = useRef<MarkState>(state);

  const unit = size / 100;
  const glanceDp = GLANCE_TRAVEL_DP * (size / 44);
  const downDp = DOWN_GLANCE_DP * (size / 44);

  const runBlink = (times: number) => {
    const one = () =>
      Animated.sequence([
        Animated.timing(eyeScale, {
          toValue: EYE_SCALE_CLOSED,
          duration: EYE_BLINK_CLOSE_MS,
          useNativeDriver: true,
        }),
        Animated.timing(eyeScale, {
          toValue: 1,
          duration: BLINK_MS - EYE_BLINK_CLOSE_MS,
          useNativeDriver: true,
        }),
      ]);
    const parts: Animated.CompositeAnimation[] = [];
    for (let index = 0; index < times; index += 1) {
      if (index > 0) {
        parts.push(
          Animated.timing(eyeScale, {
            toValue: 1,
            duration: DOUBLE_BLINK_GAP_MS,
            useNativeDriver: true,
          }),
        );
      }
      parts.push(one());
    }
    Animated.sequence(parts).start();
  };

  const runSideGlance = () => {
    const side = glanceSide.current;
    glanceSide.current = side === 1 ? -1 : 1;
    Animated.sequence([
      Animated.timing(eyeX, {
        toValue: side * glanceDp,
        duration: GLANCE_MS / 2,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(eyeX, {
        toValue: 0,
        duration: GLANCE_MS / 2,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start();
  };

  const runDownGlance = () => {
    Animated.sequence([
      Animated.timing(eyeY, {
        toValue: downDp,
        duration: DOWN_GLANCE_MS / 2,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(eyeY, {
        toValue: 0,
        duration: DOWN_GLANCE_MS / 2,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start();
  };

  // Clues about the plan kept in refs so the rest timer reads the latest one.
  const runBlinkRef = useRef(runBlink);
  const runSideGlanceRef = useRef(runSideGlance);
  runBlinkRef.current = runBlink;
  runSideGlanceRef.current = runSideGlance;

  const eyePlan: EyePlan = offline ? 'offline' : !canAnimate ? 'paused' : state === 'working' ? 'working' : 'rest';

  // Offline: eyes closed and no movement. Rest: uneven blink at 4 to 9 s, sometimes twice, now and then a glance.
  useEffect(() => {
    if (eyePlan === 'offline') {
      eyeScale.stopAnimation();
      eyeScale.setValue(EYE_SCALE_CLOSED);
      eyeX.setValue(0);
      eyeY.setValue(0);
      return undefined;
    }
    if (eyePlan !== 'rest' || !eyesShown) {
      eyeScale.stopAnimation();
      eyeScale.setValue(1);
      return undefined;
    }
    eyeX.setValue(0);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      const step = nextRestStep(Math.random);
      timer = setTimeout(() => {
        if (cancelled) return;
        if (step.event === 'glance') runSideGlanceRef.current();
        else runBlinkRef.current(step.event === 'double' ? 2 : 1);
        schedule();
      }, step.delayMs);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [eyePlan, eyesShown, eyeScale, eyeX, eyeY]);

  // When the owner types, it glances down once.
  useEffect(() => {
    if (!eyesShown) return undefined;
    return subscribeTyping(() => {
      if (!canAnimate || offline) return;
      runDownGlance();
    });
  }, [eyesShown, canAnimate, offline]);

  // The orb travels round the ring while it works and returns to its gap when done.
  useEffect(() => {
    orbAnim.current?.stop();
    orbAnim.current = null;
    if (state === 'working') {
      if (!canAnimate) return undefined;
      orbAngle.stopAnimation((value) => {
        const from = ((value % 360) + 360) % 360;
        orbAngle.setValue(from);
        const remaining = 1 - from / 360;
        const first = Animated.timing(orbAngle, {
          toValue: 360,
          duration: Math.max(120, ORB_TURN_MS * remaining),
          easing: Easing.linear,
          useNativeDriver: true,
        });
        orbAnim.current = first;
        first.start(({ finished }) => {
          if (!finished) return;
          orbAngle.setValue(0);
          const loop = Animated.loop(
            Animated.timing(orbAngle, {
              toValue: 360,
              duration: ORB_TURN_MS,
              easing: Easing.linear,
              useNativeDriver: true,
            }),
          );
          orbAnim.current = loop;
          loop.start();
        });
      });
      return () => {
        orbAnim.current?.stop();
      };
    }
    orbAngle.stopAnimation((value) => {
      const mod = ((value % 360) + 360) % 360;
      if (!canAnimate || mod === 0) {
        orbAngle.setValue(0);
        return;
      }
      const target = Math.round(value / 360) * 360;
      if (target === value) {
        orbAngle.setValue(0);
        return;
      }
      const back = Animated.timing(orbAngle, {
        toValue: target,
        duration: Math.max(140, Math.min(420, Math.abs(target - value) * 1.1)),
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      });
      orbAnim.current = back;
      back.start(({ finished }) => {
        if (finished) orbAngle.setValue(0);
      });
    });
    return () => {
      orbAnim.current?.stop();
    };
  }, [state, canAnimate, orbAngle]);

  // Needs the owner: one amber pulse, then it stands still in amber.
  useEffect(() => {
    const was = previousState.current;
    previousState.current = state;
    if (state !== 'needs_you' || was === 'needs_you' || !canAnimate || offline) {
      orbPulse.setValue(0);
      return undefined;
    }
    orbPulse.setValue(0);
    const pulse = Animated.sequence([
      Animated.timing(orbPulse, { toValue: 1, duration: ORB_PULSE_MS / 2, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(orbPulse, { toValue: 0, duration: ORB_PULSE_MS / 2, easing: Easing.in(Easing.quad), useNativeDriver: true }),
    ]);
    pulse.start();
    return () => pulse.stop();
  }, [state, canAnimate, offline, orbPulse]);

  const bubbleColor = scheme === 'dark' ? colors.ink : colors.primary;
  const hollow = offline;
  const orbColor =
    state === 'needs_you' ? colors.attention : state === 'failed' ? colors.error : colors.orb;
  // The ring keeps its own colour (TASK-19C 5): ink #ECEDE5 in the dark theme,
  // primary #29362B in the light theme. Only shades of that colour give the
  // slight 3D look; only the orb is green.
  const shades = ringShades(bubbleColor);
  const ringLight = shades.light;
  const ringMid = shades.mid;
  const ringEdge = shades.dark;
  const highlight = shades.highlight;
  const faceFill = scheme === 'dark' ? '#11130F' : colors.primary;
  const eyeColor = scheme === 'dark' ? '#ECEDE5' : '#F3F5EC';

  const rotate = orbAngle.interpolate({ inputRange: [0, 360], outputRange: ['0deg', '360deg'] });
  const pulseScale = orbPulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.38] });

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

  const eyeLayerHeight = size * 0.28;
  const eyeLayerTop = size * 0.34;

  return (
    <View style={{ width: size, height: size }} {...a11yProps}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <LinearGradient id={gradientId} x1="0.15" y1="0" x2="0.85" y2="1">
            <Stop offset="0" stopColor={ringLight} />
            <Stop offset="0.5" stopColor={ringMid} />
            <Stop offset="1" stopColor={ringEdge} />
          </LinearGradient>
          <Mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={100} height={100}>
            <Rect x={0} y={0} width={100} height={100} fill="#ffffff" />
            <Circle cx={ORB_CX} cy={ORB_CY} r={16.5} fill="#000000" />
          </Mask>
        </Defs>
        <Path d={BUBBLE_PATH} fill={`url(#${gradientId})`} fillRule="evenodd" mask={`url(#${maskId})`} />
        <Path
          d={BUBBLE_PATH}
          fill="none"
          stroke={highlight}
          strokeWidth={1.4}
          fillRule="evenodd"
          mask={`url(#${maskId})`}
          opacity={0.45}
        />
        {/* Dark inside of the open ring, where the eyes live. */}
        <Circle cx={50} cy={50} r={21} fill={faceFill} />
      </Svg>

      {eyesShown ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: 0,
            top: eyeLayerTop,
            width: size,
            height: eyeLayerHeight,
            opacity: 1,
            transform: [{ translateX: eyeX }, { translateY: eyeY }, { scaleY: eyeScale }],
          }}
        >
          <Svg width={size} height={eyeLayerHeight} viewBox="0 34 100 28">
            <Ellipse cx={43.5} cy={46} rx={3.1} ry={4.4} fill={eyeColor} />
            <Ellipse cx={56.5} cy={46} rx={3.1} ry={4.4} fill={eyeColor} />
          </Svg>
        </Animated.View>
      ) : null}

      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: size,
          height: size,
          transform: [{ rotate }],
        }}
      >
        <Animated.View
          style={{
            position: 'absolute',
            left: (ORB_CX - 12) * unit,
            top: (ORB_CY - 12) * unit,
            width: 24 * unit,
            height: 24 * unit,
            alignItems: 'center',
            justifyContent: 'center',
            transform: [{ scale: pulseScale }],
          }}
        >
          <Svg width={24 * unit} height={24 * unit} viewBox="59.92 16.08 24 24">
            <Circle
              cx={ORB_CX}
              cy={ORB_CY}
              r={hollow ? ORB_HOLLOW_R : ORB_R}
              fill={hollow ? 'none' : orbColor}
              stroke={hollow ? colors.orb : 'none'}
              strokeWidth={hollow ? 2.8 : 0}
            />
          </Svg>
        </Animated.View>
      </Animated.View>

      {/* Keeps the mark's dark inside edge soft on very large sizes. */}
      {size >= 72 ? (
        <Svg
          pointerEvents="none"
          style={{ position: 'absolute', left: 0, top: 0 }}
          width={size}
          height={size}
          viewBox="0 0 100 100"
        >
          <Circle cx={50} cy={50} r={21} fill="none" stroke={bubbleColor} strokeWidth={0.6} opacity={0.12} />
        </Svg>
      ) : null}
    </View>
  );
}
