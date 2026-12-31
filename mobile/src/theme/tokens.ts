// Colour roles and type scale from DESIGN-DIRECTION.md.
// Every text pair in these palettes is at least 4.5:1.

export interface Palette {
  background: string;
  surface: string;
  surfaceSage: string;
  userBubble: string;
  ink: string;
  inkMuted: string;
  line: string;
  primary: string;
  onPrimary: string;
  accent: string;
  attention: string;
  attentionSurface: string;
  error: string;
  errorSurface: string;
  /** Text on the primary colour when a control is disabled. */
  onPrimaryMuted: string;
  /** The mark's orb and the short arcs of the orbit. */
  orb: string;
}

export const lightPalette: Palette = {
  background: '#F7F6F1',
  surface: '#FDFCF8',
  surfaceSage: '#E9ECDF',
  userBubble: '#E3EBE0',
  ink: '#252821',
  inkMuted: '#62665C',
  line: '#DEDFD5',
  primary: '#29362B',
  onPrimary: '#FFFFFF',
  accent: '#566943',
  attention: '#7A4F00',
  attentionSurface: '#F8EBCB',
  error: '#9C3427',
  errorSurface: '#F9E6E1',
  onPrimaryMuted: '#C9CFC5',
  orb: '#7C9A5B',
};

export const darkPalette: Palette = {
  background: '#161713',
  surface: '#1E1F1A',
  surfaceSage: '#2A2D24',
  userBubble: '#2A3530',
  ink: '#ECEDE5',
  inkMuted: '#A8AC9F',
  line: '#34362E',
  primary: '#C3D3B2',
  onPrimary: '#1B2416',
  accent: '#A9C08F',
  attention: '#F0C66B',
  attentionSurface: '#3A2E14',
  error: '#F2A698',
  errorSurface: '#3D211C',
  onPrimaryMuted: '#4B5845',
  orb: '#BFD98F',
};

export const fonts = {
  title: 'Newsreader_400Regular',
  titleMedium: 'Newsreader_500Medium',
  body: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  persian: 'Vazirmatn_400Regular',
  persianMedium: 'Vazirmatn_500Medium',
} as const;

// Type scale: 32/38 greeting, 26/32 title, 18/24 heading, 16/25 message,
// 14/20 secondary, 12/16 caption. Nothing smaller.
export const type = {
  greeting: { fontSize: 32, lineHeight: 38, fontFamily: fonts.title },
  title: { fontSize: 26, lineHeight: 32, fontFamily: fonts.title },
  heading: { fontSize: 18, lineHeight: 24, fontFamily: fonts.semibold },
  message: { fontSize: 16, lineHeight: 25, fontFamily: fonts.body },
  secondary: { fontSize: 14, lineHeight: 20, fontFamily: fonts.body },
  secondaryMedium: { fontSize: 14, lineHeight: 20, fontFamily: fonts.medium },
  caption: { fontSize: 12, lineHeight: 16, fontFamily: fonts.medium },
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radii = {
  card: 12,
  bubble: 20,
  bubbleSmall: 6,
  input: 20,
  pill: 999,
} as const;

export const touchTarget = 48;

export const hairline = 1;
