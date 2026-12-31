import React from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, type as typeScale } from '../theme/tokens';
import { useApp } from '../state/AppProvider';
import { Mark } from './Mark';
import { Ring } from './Ring';
import type { RingState } from '../lib/status';
import { botAvatarKind } from '../lib/chat-avatar';
import { isPersianText } from '../lib/direction';

/** The 36 dp round place at the left of every chat row, with an optional state badge. */
export function ChatAvatar({
  name,
  avatar,
  main,
  state = 'done',
  size = 36,
  selected = false,
}: {
  name: string;
  avatar?: string;
  main?: boolean;
  state?: RingState;
  size?: number;
  selected?: boolean;
}) {
  const { colors, scheme } = useTheme();
  const { makeImageSource } = useApp();
  const badge = state === 'working' || state === 'needs_you' || state === 'failed' ? state : null;

  let content: React.ReactNode;
  if (main) {
    content = <Mark size={Math.min(28, size - 8)} state="done" decorative />;
  } else {
    const kind = botAvatarKind(avatar, name);
    if (kind.kind === 'upload') {
      content = (
        <Image
          source={makeImageSource(kind.path)}
          style={{ width: size, height: size, borderRadius: size / 2 }}
          contentFit="cover"
          accessibilityIgnoresInvertColors
        />
      );
    } else if (kind.kind === 'emoji') {
      content = (
        <Text style={{ fontSize: Math.round(size * 0.55), lineHeight: Math.round(size * 0.72) }}>{kind.emoji}</Text>
      );
    } else {
      content = (
        <Text
          style={{
            ...typeScale.message,
            color: colors.ink,
            fontFamily: isPersianText(kind.letter) ? fonts.persianMedium : fonts.semibold,
          }}
        >
          {kind.letter}
        </Text>
      );
    }
  }

  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: main ? 'transparent' : selected ? colors.background : colors.surfaceSage,
          borderWidth: selected && !main ? hairline : 0,
          borderColor: selected && scheme === 'dark' ? colors.inkMuted : colors.line,
          overflow: 'hidden',
        }}
      >
        {content}
      </View>
      {badge ? (
        <View
          style={{
            position: 'absolute',
            right: -2,
            bottom: -2,
            width: badge === 'working' ? 18 : 12,
            height: badge === 'working' ? 18 : 12,
            borderRadius: 9,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.background,
          }}
        >
          {badge === 'working' ? (
            <Ring state="working" size={14} decorative />
          ) : (
            <View
              style={{
                width: 10,
                height: 10,
                borderRadius: 5,
                backgroundColor: badge === 'needs_you' ? colors.attention : colors.error,
              }}
            />
          )}
        </View>
      ) : null}
    </View>
  );
}
