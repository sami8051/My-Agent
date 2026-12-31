import React, { useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { Play } from 'lucide-react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { useApp } from '../state/AppProvider';
import { formatBytes } from '../lib/format';
import { directionStyle, isPersianText } from '../lib/direction';
import { formatDuration } from '../lib/video';
import type { VideoDescriptor } from '../lib/video';

/**
 * Video in chat, cards, Library and job results: a still picture if there is
 * one (never made by loading the whole video), the length if known and a play
 * sign; without a still, a quiet tile with name and size.
 */
export function VideoTile({
  video,
  onPress,
  width = 220,
  height = 132,
  compact = false,
}: {
  video: VideoDescriptor;
  onPress: () => void;
  width?: number | `${number}%`;
  height?: number;
  compact?: boolean;
}) {
  const { colors } = useTheme();
  const { makeImageSource } = useApp();
  const [failed, setFailed] = useState(false);
  const seconds = video.durationMs && video.durationMs > 0 ? video.durationMs / 1000 : null;
  const length = formatDuration(seconds);
  const still = video.thumbnailUrl && !failed ? video.thumbnailUrl : null;
  const sizeText = typeof video.size === 'number' && video.size > 0 ? formatBytes(video.size) : '';
  const nameDir = directionStyle(video.name);

  if (still) {
    return (
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={`Video: ${video.name}${length ? `, ${length}` : ''}. Tap to play.`}
        onPress={onPress}
        style={{
          width,
          height,
          borderRadius: radii.card,
          overflow: 'hidden',
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surfaceSage,
        }}
      >
        <Image
          source={makeImageSource(still)}
          style={{ width: '100%', height: '100%' }}
          resizeMode="cover"
          onError={() => setFailed(true)}
          accessibilityIgnoresInvertColors
        />
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
            <Play size={22} color="#FFFFFF" strokeWidth={1.75} fill="#FFFFFF" />
          </View>
        </View>
        {length ? (
          <View style={{ position: 'absolute', right: 8, bottom: 8, backgroundColor: 'rgba(0,0,0,0.65)', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 }}>
            <Text style={{ fontSize: 12, lineHeight: 16, fontFamily: fonts.medium, color: '#FFFFFF' }}>{length}</Text>
          </View>
        ) : null}
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Video: ${video.name}${length ? `, ${length}` : ''}${sizeText ? `, ${sizeText}` : ''}. Tap to play.`}
      onPress={onPress}
      style={({ pressed }) => ({
        width: compact ? undefined : width,
        minHeight: 56,
        borderRadius: radii.card,
        borderWidth: hairline,
        borderColor: colors.line,
        backgroundColor: colors.surface,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surfaceSage, alignItems: 'center', justifyContent: 'center' }}>
        <Play size={22} color={colors.ink} strokeWidth={1.75} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          numberOfLines={compact ? 1 : 2}
          style={{
            ...typeScale.secondaryMedium,
            color: colors.ink,
            fontFamily: isPersianText(video.name) ? fonts.persian : fonts.medium,
            writingDirection: nameDir.writingDirection,
            textAlign: nameDir.textAlign,
          }}
        >
          {video.name}
        </Text>
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{[length, sizeText].filter(Boolean).join(' · ') || 'Video'}</Text>
      </View>
    </Pressable>
  );
}

export { spacing };
