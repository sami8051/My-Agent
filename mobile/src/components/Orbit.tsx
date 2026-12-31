import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, View, useWindowDimensions } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useIsFocused } from 'expo-router';
import { useTheme } from '../theme/ThemeProvider';
import { orbitLogoSlots } from '../lib/orbit';
import { Mark } from './Mark';
import { LivingMark } from './LivingMark';
import { AppLogo } from './AppLogo';
import { useKeyboardVisible } from './Keyboard';

export interface OrbitApp {
  name: string;
  logoUrl?: string;
}

interface RingSpec {
  radius: number;
  sign: 1 | -1;
  arcDegrees: number;
  startDegrees: number;
}

const TURN_MS = 90_000;

/**
 * The greeting orbit: the mark in the centre of three hairline circles, one
 * short orb arc on each, and the owner's connected apps on the two outer
 * circles. The circles turn slowly in opposite directions; the logos stay
 * upright. It stops where it is when the screen is not in focus, the keyboard
 * is open or motion is reduced, and goes on from there.
 */
export function Orbit({
  scale = 1,
  apps = [],
  animate = true,
  label,
  character = false,
}: {
  scale?: number;
  apps?: OrbitApp[];
  animate?: boolean;
  label?: string;
  /** Our own mark as the living character in the centre (TASK-19A 2). */
  character?: boolean;
}) {
  const { colors, reduceMotion } = useTheme();
  const isFocused = useIsFocused();
  const keyboardOpen = useKeyboardVisible();
  const { width: windowWidth } = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const width = measuredWidth > 0 ? measuredWidth : windowWidth;

  // Shrink the whole orbit when needed so a 46 dp logo disc on the outer
  // circle stays inside the screen at every point of its turn.
  // 190 * s + 23 * s + 2 <= width / 2.
  const fitTight = (width / 2 - 2) / 213;
  const fitScale = fitTight >= 0.783 ? fitTight : Math.max(0.4, (width / 2 - 20) / 190);
  const s = Math.max(0.4, Math.min(scale, fitScale));

  const discSize = Math.max(36, Math.round(46 * s));
  const innerRadius = 78 * s;
  const midRadius = 134 * s;
  const outerRadius = 190 * s;
  const dotRadius = Math.max(2, 4 * s);
  // Each ring's SVG has a pad on every side so the stroke and the end dot are
  // never clipped, and the drawing moves inward by the same pad.
  const pad = dotRadius + 1;
  // Room for the whole outer circle and a logo disc at its top and bottom.
  const height = Math.round(outerRadius * 2 + discSize + 4);
  const centerX = width / 2;
  const centerY = height / 2;
  const margin = discSize / 2 + 2;
  const markSize = Math.round(92 * s);

  const listed = apps.slice(0, 5);
  const slots = useMemo(
    () =>
      orbitLogoSlots({
        count: listed.length,
        width,
        height,
        centerX,
        centerY,
        midRadius,
        outerRadius,
        margin,
      }),
    [listed.length, width, height, centerX, centerY, midRadius, outerRadius, margin],
  );

  const spinning = animate && !reduceMotion;
  const moving = spinning && isFocused && !keyboardOpen;
  const values = [
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
  ];
  const progress = useRef([0, 0, 0]);
  const animations = useRef<Array<Animated.CompositeAnimation | null>>([null, null, null]);

  useEffect(() => {
    if (!moving) {
      // Stop where each ring is and keep that angle.
      animations.current.forEach((animation) => animation?.stop());
      animations.current = [null, null, null];
      values.forEach((value, index) => {
        value.stopAnimation((current) => {
          progress.current[index] = current >= 1 ? 0 : Math.max(0, current);
        });
      });
      return undefined;
    }
    let cancelled = false;
    values.forEach((value, index) => {
      value.stopAnimation((current) => {
        const from = current >= 1 ? 0 : Math.max(0, current);
        progress.current[index] = from;
        if (cancelled) return;
        value.setValue(from);
        const remaining = 1 - from;
        if (remaining <= 0.0001) {
          progress.current[index] = 0;
          value.setValue(0);
          const loop = Animated.loop(
            Animated.timing(value, {
              toValue: 1,
              duration: TURN_MS,
              easing: Easing.linear,
              useNativeDriver: true,
            }),
          );
          animations.current[index] = loop;
          loop.start();
          return;
        }
        const first = Animated.timing(value, {
          toValue: 1,
          duration: TURN_MS * remaining,
          easing: Easing.linear,
          useNativeDriver: true,
        });
        animations.current[index] = first;
        first.start(({ finished }) => {
          if (!finished || cancelled) return;
          progress.current[index] = 0;
          value.setValue(0);
          const loop = Animated.loop(
            Animated.timing(value, {
              toValue: 1,
              duration: TURN_MS,
              easing: Easing.linear,
              useNativeDriver: true,
            }),
          );
          animations.current[index] = loop;
          loop.start();
        });
      });
    });
    return () => {
      cancelled = true;
      animations.current.forEach((animation) => animation?.stop());
      animations.current = [null, null, null];
      values.forEach((value, index) => {
        value.stopAnimation((current) => {
          progress.current[index] = current >= 1 ? 0 : Math.max(0, current);
        });
      });
    };
    // values are created once with useRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moving]);

  const rings: RingSpec[] = [
    { radius: innerRadius, sign: 1, arcDegrees: 80, startDegrees: -100 },
    { radius: midRadius, sign: -1, arcDegrees: 60, startDegrees: -160 },
    { radius: outerRadius, sign: 1, arcDegrees: 48, startDegrees: 150 },
  ];

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label ?? 'My Agent'}
      style={{ width: '100%', height, overflow: 'hidden' }}
      onLayout={(event) => setMeasuredWidth(event.nativeEvent.layout.width)}
    >
      <View
        style={{ flex: 1 }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {rings.map((ring, ringIndex) => {
          const value = values[ringIndex] ?? values[0];
          if (!value) return null;
          const diameter = ring.radius * 2;
          const svgSize = diameter + pad * 2;
          const center = ring.radius + pad;
          const circumference = 2 * Math.PI * ring.radius;
          const arcLength = (circumference * ring.arcDegrees) / 360;
          const endRadians = ((ring.startDegrees + ring.arcDegrees) * Math.PI) / 180;
          const dotX = center + ring.radius * Math.cos(endRadians);
          const dotY = center + ring.radius * Math.sin(endRadians);
          const rotate = value.interpolate({
            inputRange: [0, 1],
            outputRange: ring.sign > 0 ? ['0deg', '360deg'] : ['0deg', '-360deg'],
          });
          const counterRotate = value.interpolate({
            inputRange: [0, 1],
            outputRange: ring.sign > 0 ? ['0deg', '-360deg'] : ['0deg', '360deg'],
          });
          const ringName = ringIndex === 2 ? 'outer' : ringIndex === 1 ? 'mid' : null;
          const ringSlots = ringName ? slots.filter((slot) => slot.ring === ringName) : [];
          return (
            <Animated.View
              key={ringIndex}
              style={{
                position: 'absolute',
                left: centerX - ring.radius - pad,
                top: centerY - ring.radius - pad,
                width: svgSize,
                height: svgSize,
                transform: [{ rotate }],
              }}
            >
              <Svg width={svgSize} height={svgSize} viewBox={`0 0 ${svgSize} ${svgSize}`}>
                <Circle
                  cx={center}
                  cy={center}
                  r={ring.radius}
                  stroke={colors.line}
                  strokeWidth={1}
                  fill="none"
                />
                <Circle
                  cx={center}
                  cy={center}
                  r={ring.radius}
                  stroke={colors.orb}
                  strokeWidth={2}
                  strokeLinecap="round"
                  fill="none"
                  strokeDasharray={`${arcLength} ${circumference - arcLength}`}
                  transform={`rotate(${ring.startDegrees} ${center} ${center})`}
                />
                <Circle
                  cx={dotX}
                  cy={dotY}
                  r={dotRadius}
                  fill={colors.orb}
                />
              </Svg>
              {ringSlots.map((slot) => {
                const app = listed[slot.index];
                if (!app) return null;
                const radians = (slot.theta * Math.PI) / 180;
                const x = ring.radius + ring.radius * Math.sin(radians);
                const y = ring.radius - ring.radius * Math.cos(radians);
                return (
                  <Animated.View
                    key={`${ringIndex}:${slot.index}`}
                    style={{
                      position: 'absolute',
                      left: x - discSize / 2 + pad,
                      top: y - discSize / 2 + pad,
                      width: discSize,
                      height: discSize,
                      transform: [{ rotate: counterRotate }],
                    }}
                  >
                    <AppLogo name={app.name} logoUrl={app.logoUrl} size={discSize} />
                  </Animated.View>
                );
              })}
            </Animated.View>
          );
        })}
        <View
          style={{
            position: 'absolute',
            left: centerX - markSize / 2,
            top: centerY - markSize / 2,
            width: markSize,
            height: markSize,
          }}
        >
          {character ? (
            <LivingMark size={markSize} state="done" active={isFocused && !keyboardOpen} decorative />
          ) : (
            <Mark size={markSize} state="done" decorative />
          )}
        </View>
      </View>
    </View>
  );
}
