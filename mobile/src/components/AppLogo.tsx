import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import { fonts, hairline, lightPalette } from '../theme/tokens';
import { useApp } from '../state/AppProvider';
import { appIconCandidates } from '../lib/apps-mcp';

const hiddenA11y = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants' as const,
};

/**
 * One app logo: a white disc with a hairline, the real engine logo when
 * available and the first letter as the fallback. The disc stays white in
 * dark mode so dark logos remain visible.
 */
function AppLogoBase({
  name,
  logoUrl,
  slug,
  connectionId,
  size = 40,
}: {
  name: string;
  logoUrl?: string;
  slug?: string;
  connectionId?: string;
  /** Diameter of the white disc. */
  size?: number;
}) {
  const { makeImageSource, resolveAppLogo } = useApp();
  const candidates = useMemo(() => {
    const list = appIconCandidates({ slug, logoUrl, connectionId });
    const resolved = resolveAppLogo({ slug, name });
    if (resolved && !list.includes(resolved)) list.push(resolved);
    return list;
  }, [slug, logoUrl, connectionId, name, resolveAppLogo]);
  const candidateKey = candidates.join('|');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
  }, [candidateKey]);

  const active = candidates[index];
  const source = useMemo(
    () => (active ? makeImageSource(active) : null),
    [active, makeImageSource],
  );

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

  if (source && index < candidates.length) {
    const logoSize = Math.round(size * 0.52);
    return (
      <View style={disc} {...hiddenA11y}>
        <Image
          source={source}
          style={{ width: logoSize, height: logoSize }}
          contentFit="contain"
          onError={() => setIndex((current) => current + 1)}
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
