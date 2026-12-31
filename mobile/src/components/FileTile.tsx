import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useTheme } from '../theme/ThemeProvider';
import { hairline } from '../theme/tokens';
import type { ArtifactType } from '../api/types';
import { useApp } from '../state/AppProvider';

const hiddenA11y = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants' as const,
};

/**
 * Library tile: images show a real preview; every other type gets its own
 * drawn tile in the theme palette.
 */
export function FileTile({
  type,
  imageUrl,
}: {
  type: ArtifactType;
  imageUrl?: string | null;
}) {
  const { colors } = useTheme();
  const { makeImageSource } = useApp();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [imageUrl]);

  if (type === 'images' && imageUrl && !failed) {
    return (
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 10,
          overflow: 'hidden',
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surfaceSage,
        }}
        {...hiddenA11y}
      >
        <Image
          source={makeImageSource(imageUrl)}
          style={{ width: '100%', height: '100%' }}
          contentFit="cover"
          onError={() => setFailed(true)}
          accessibilityIgnoresInvertColors
        />
      </View>
    );
  }

  return (
    <Svg width={44} height={44} viewBox="0 0 44 44" {...hiddenA11y}>
      <Rect x={0} y={0} width={44} height={44} rx={10} fill={colors.surfaceSage} />
      <Path d="M15 9H26L32 15V35H15Z" fill={colors.surface} stroke={colors.line} />
      <Path d="M26 9V15H32" fill="none" stroke={colors.line} strokeWidth={1.4} strokeLinejoin="round" />
      {type === 'docs' ? (
        <>
          <Rect x={18} y={19} width={11} height={2} rx={1} fill={colors.ink} />
          <Rect x={18} y={23} width={9} height={2} rx={1} fill={colors.line} />
          <Rect x={18} y={27} width={10} height={2} rx={1} fill={colors.line} />
        </>
      ) : null}
      {type === 'slides' ? (
        <>
          <Rect x={18} y={19} width={11} height={8} rx={1.5} fill="none" stroke={colors.accent} strokeWidth={1.5} />
          <Rect x={20} y={22} width={4} height={2} rx={1} fill={colors.orb} />
        </>
      ) : null}
      {type === 'data' ? (
        <>
          <Rect x={18} y={19} width={4.5} height={4.5} rx={1} fill={colors.accent} />
          <Rect x={24} y={19} width={4.5} height={4.5} rx={1} fill={colors.orb} />
          <Rect x={18} y={25} width={4.5} height={4.5} rx={1} fill={colors.line} />
          <Rect x={24} y={25} width={4.5} height={4.5} rx={1} fill={colors.line} />
        </>
      ) : null}
      {type === 'images' ? (
        <>
          <Path d="M18 30l4-5 3 3 3-4 4 6z" fill={colors.line} />
          <Circle cx={21} cy={21} r={1.6} fill={colors.orb} />
        </>
      ) : null}
      {type === 'files' ? (
        <>
          <Rect x={18} y={19} width={10} height={2} rx={1} fill={colors.ink} />
          <Circle cx={21} cy={26} r={1.8} fill={colors.orb} />
          <Rect x={24} y={25} width={5} height={2} rx={1} fill={colors.line} />
        </>
      ) : null}
    </Svg>
  );
}
