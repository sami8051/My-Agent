import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import { fonts, hairline, lightPalette } from '../theme/tokens';
import { useApp } from '../state/AppProvider';

const hiddenA11y = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants' as const,
};

/**
 * One app logo: a white disc with a hairline, the real logo when available and
 * the first letter as the fallback. The disc stays white in dark mode so dark
 * logos remain visible.
 */
function AppLogoBase({
  name,
  logoUrl,
  slug,
  size = 40,
}: {
  name: string;
  logoUrl?: string;
  slug?: string;
  /** Diameter of the white disc. */
  size?: number;
}) {
  const { makeImageSource, resolveAppLogo } = useApp();
  const direct = logoUrl?.trim();
  const resolved = direct || resolveAppLogo({ slug, name });
  const source = useMemo(
    () => (resolved ? makeImageSource(resolved) : null),
    [resolved, makeImageSource],
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  const initial = name.trim().charAt(0).toUpperCase() || '?';
  const disc = {
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: '#FFFFFF',
    borderWidth: hairline,
    borderColor: lightPalette.line,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    overflow: 'hidden' as const,
  };

  if (source && !failed) {
    const logoSize = Math.round(size * 0.52);
    return (
      <View style={disc} {...hiddenA11y}>
        <Image
          source={source}
          style={{ width: logoSize, height: logoSize }}
          contentFit="contain"
          onError={() => setFailed(true)}
          accessibilityIgnoresInvertColors
        />
      </View>
    );
  }
  return (
    <View style={disc} {...hiddenA11y}>
      <Text
        style={{
          color: lightPalette.ink,
          fontFamily: fonts.semibold,
          fontSize: Math.max(12, Math.round(size * 0.38)),
          lineHeight: Math.max(16, Math.round(size * 0.46)),
        }}
      >
        {initial}
      </Text>
    </View>
  );
}

export const AppLogo = React.memo(AppLogoBase);
