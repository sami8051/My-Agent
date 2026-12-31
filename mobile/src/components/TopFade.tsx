import React, { useId } from 'react';
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useTheme } from '../theme/ThemeProvider';
import {
  CHAT_HEADER_HEIGHT,
  chatHeaderFadeStartOffset,
  chatHeaderTotalHeight,
} from '../lib/chat-header';

/**
 * Soft fade behind the chat header (TASK-19A 1, smooth gradient in TASK-19C 4):
 * solid behind the header row, then one continuous SVG gradient from the page
 * colour to clear, so messages fade out under the header with no stripes in
 * both themes. It takes no touches.
 */
export function TopFade() {
  const { colors } = useTheme();
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gradientId = `top-fade-${rawId}`;
  const solid = chatHeaderFadeStartOffset();
  const height = chatHeaderTotalHeight();
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        height,
      }}
    >
      <Svg width="100%" height={height} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={colors.background} stopOpacity={1} />
            <Stop offset={solid} stopColor={colors.background} stopOpacity={1} />
            <Stop offset={1} stopColor={colors.background} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={height} fill={`url(#${gradientId})`} />
      </Svg>
      {/* Solid behind the header row itself, above the gradient's solid start. */}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 0,
          height: CHAT_HEADER_HEIGHT,
          backgroundColor: colors.background,
        }}
      />
    </View>
  );
}
