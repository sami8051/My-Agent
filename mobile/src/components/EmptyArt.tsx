import React from 'react';
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';
import { useTheme } from '../theme/ThemeProvider';

const WIDTH = 230;
const HEIGHT = 150;
const VIEW_BOX = '0 0 200 130';

const a11y = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants' as const,
};

/**
 * Drawings from brand/empty-*.svg. Every hex is mapped to its light colour
 * role and that role is used in dark mode too.
 */
export function EmptyGoalsArt() {
  const { colors } = useTheme();
  return (
    <Svg width={WIDTH} height={HEIGHT} viewBox={VIEW_BOX} {...a11y}>
      <Path d="M22 104C64 104 58 66 96 66S132 28 176 28" fill="none" stroke={colors.line} strokeWidth={2} />
      <Path d="M22 104C64 104 58 66 96 66" fill="none" stroke={colors.orb} strokeWidth={3} strokeLinecap="round" />
      <Circle cx={22} cy={104} r={11} fill={colors.primary} />
      <Path d="M17 104l3.6 3.8 7-7.6" fill="none" stroke={colors.onPrimary} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
      <Circle cx={96} cy={66} r={17} fill={colors.background} stroke={colors.orb} strokeWidth={3} />
      <Circle cx={96} cy={66} r={8} fill={colors.orb} />
      <Circle cx={176} cy={28} r={11} fill={colors.background} stroke={colors.line} strokeWidth={2} />
      <Path d="M124 78H172A12 12 0 0 1 184 90V96A12 12 0 0 1 172 108H116A4 4 0 0 1 112 104V90A12 12 0 0 1 124 78Z" fill={colors.surfaceSage} />
      <Rect x={124} y={90} width={46} height={6} rx={3} fill={colors.accent} />
    </Svg>
  );
}

export function EmptyLibraryArt() {
  const { colors } = useTheme();
  return (
    <Svg width={WIDTH} height={HEIGHT} viewBox={VIEW_BOX} {...a11y}>
      <G transform="rotate(-9 76 66)">
        <Rect x={46} y={26} width={62} height={80} rx={9} fill={colors.surfaceSage} stroke={colors.line} />
      </G>
      <G transform="rotate(7 128 66)">
        <Rect x={98} y={26} width={62} height={80} rx={9} fill={colors.background} stroke={colors.line} />
      </G>
      <Rect x={66} y={18} width={68} height={92} rx={10} fill={colors.surface} stroke={colors.line} />
      <Rect x={78} y={34} width={30} height={6} rx={3} fill={colors.ink} />
      <Rect x={78} y={47} width={44} height={6} rx={3} fill={colors.line} />
      <Rect x={78} y={58} width={38} height={6} rx={3} fill={colors.line} />
      <Path d="M78 98l12-14 9 9 10-13 13 18z" fill={colors.surfaceSage} />
      <Circle cx={134} cy={24} r={9} fill={colors.orb} />
    </Svg>
  );
}

export function EmptyMyAppsArt() {
  const { colors } = useTheme();
  return (
    <Svg width={WIDTH} height={HEIGHT} viewBox={VIEW_BOX} {...a11y}>
      <Rect x={38} y={22} width={52} height={52} rx={12} fill={colors.surface} stroke={colors.line} />
      <Circle cx={64} cy={48} r={12} fill={colors.surfaceSage} />
      <Rect x={50} y={66} width={28} height={5} rx={2.5} fill={colors.ink} />
      <Rect x={110} y={22} width={52} height={52} rx={12} fill={colors.surface} stroke={colors.line} />
      <Path d="M124 48l7 7 13-14" fill="none" stroke={colors.primary} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      <Rect x={122} y={66} width={28} height={5} rx={2.5} fill={colors.line} />
      <Rect x={38} y={82} width={124} height={30} rx={9} fill={colors.surfaceSage} stroke={colors.line} />
      <Rect x={50} y={94} width={44} height={6} rx={3} fill={colors.accent} />
      <Rect x={102} y={94} width={48} height={6} rx={3} fill={colors.line} />
      <Circle cx={168} cy={28} r={9} fill={colors.orb} />
    </Svg>
  );
}

export function EmptyMemoryArt() {
  const { colors } = useTheme();
  return (
    <Svg width={WIDTH} height={HEIGHT} viewBox={VIEW_BOX} {...a11y}>
      <Path d="M92 10H108A52 52 0 0 1 160 62V66A52 52 0 0 1 108 118H50A10 10 0 0 1 40 108V62A52 52 0 0 1 92 10Z" fill={colors.surfaceSage} />
      <Path d="M96 30H104A36 36 0 0 1 140 66V66A36 36 0 0 1 104 102H68A8 8 0 0 1 60 94V66A36 36 0 0 1 96 30Z" fill={colors.background} stroke={colors.line} />
      <Path d="M99 48H103A20 20 0 0 1 123 68V68A20 20 0 0 1 103 88H84A5 5 0 0 1 79 83V68A20 20 0 0 1 99 48Z" fill={colors.primary} />
      <Circle cx={144} cy={30} r={9} fill={colors.orb} />
      <Circle cx={101} cy={68} r={5} fill={colors.onPrimary} />
    </Svg>
  );
}
