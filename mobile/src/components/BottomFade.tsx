import React from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../theme/ThemeProvider';
import { bottomFadeOpacities, bottomFadeSolidHeight, bottomFadeTotalHeight } from '../lib/bottom-bar';

/**
 * Fade behind the lower area of every page with the bar (TASK-18B 7): clear at
 * the top, the page colour at the bottom, and solid from the middle of the
 * field down to the screen edge. It takes no touches.
 *
 * The main chat passes its own measured `height` and `solidHeight` (TASK-19T),
 * so the fade ends right above the message field with the keyboard open or
 * closed and the last lines of the list stay readable.
 */
export function BottomFade({
  height,
  solidHeight,
}: {
  height?: number;
  solidHeight?: number;
} = {}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const total =
    typeof height === 'number' && Number.isFinite(height) && height > 0
      ? height
      : bottomFadeTotalHeight(insets.bottom);
  const solid =
    typeof solidHeight === 'number' && Number.isFinite(solidHeight)
      ? Math.min(total, Math.max(0, solidHeight))
      : Math.min(total, bottomFadeSolidHeight(insets.bottom));
  const gradientHeight = Math.max(0, total - solid);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: total,
        zIndex: 1,
      }}
    >
      {gradientHeight > 0 ? (
        <View style={{ height: gradientHeight }}>
          {bottomFadeOpacities().map((opacity, index) => (
            <View key={index} style={{ flex: 1, backgroundColor: colors.background, opacity }} />
          ))}
        </View>
      ) : null}
      <View style={{ height: solid, backgroundColor: colors.background }} />
    </View>
  );
}
