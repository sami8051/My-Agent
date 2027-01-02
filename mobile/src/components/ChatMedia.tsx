import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { Play } from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, spacing, type as typeScale } from '../theme/tokens';
import { LivingMark } from './LivingMark';
import { useApp } from '../state/AppProvider';
import {
  MEDIA_GRID_GAP,
  MEDIA_RADIUS,
  mediaFrameSize,
} from '../lib/image-viewer';
import type { PictureDescriptor } from '../lib/picture';
import type { VideoDescriptor } from '../lib/video';

export type ChatMediaItem =
  | { kind: 'picture'; picture: PictureDescriptor }
  | { kind: 'video'; video: VideoDescriptor };

function ratioFromDimensions(source: { width?: number; height?: number } | null | undefined): number | null {
  if (!source || !source.width || !source.height) return null;
  if (!(source.width > 0) || !(source.height > 0)) return null;
  return source.width / source.height;
}

/**
 * One picture or video frame for every chat place (TASK-19U 13). The frame has
 * the exact shape of the media, nothing is cut or empty, no border line, and a
 * quiet placeholder of the same shape shows while it loads. A picture wider or
 * taller than 1:3 is cut to 1:3 and screen readers hear "Open to see all".
 */
export function ChatMedia({
  item,
  onPress,
  onLongPress,
  knownRatio,
  maxWidth,
  fixedSize,
  fadeIn = false,
  showCaption = true,
}: {
  item: ChatMediaItem;
  onPress?: () => void;
  /** Hold on the media, for example to open its actions. */
  onLongPress?: () => void;
  /** Shape from the job or file data when known. */
  knownRatio?: number | null;
  maxWidth?: number;
  /** Fixed frame for small embedded tiles (presentation maps, list rows). */
  fixedSize?: { width: number; height: number };
  fadeIn?: boolean;
  showCaption?: boolean;
}) {
  const { colors, reduceMotion } = useTheme();
  const { makeImageSource } = useApp();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // The frame must not measure itself: a wrapper that shrinks to its content
  // would stay at one pixel. The parent caps the width (maxWidth 100%).
  const chatWidth = windowWidth - 2 * spacing.lg;
  const [loadedRatio, setLoadedRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const fade = useRef(new Animated.Value(fadeIn ? 0 : 1)).current;

  useEffect(() => {
    setLoadedRatio(null);
    setFailed(false);
    setLoaded(false);
    fade.setValue(fadeIn ? 0 : 1);
  }, [item.kind === 'picture' ? item.picture.url : item.video.url, fadeIn, fade]);

  useEffect(() => {
    if (!loaded || !fadeIn || reduceMotion) {
      fade.setValue(1);
      return undefined;
    }
    const animation = Animated.timing(fade, {
      toValue: 1,
      duration: 220,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [loaded, fadeIn, reduceMotion, fade]);

  const ratio = knownRatio ?? loadedRatio;
  const available = maxWidth && maxWidth > 0 ? maxWidth : chatWidth;
  const computed = useMemo(
    () => mediaFrameSize({ ratio, chatWidth: available, windowHeight }),
    [ratio, available, windowHeight],
  );
  const size = fixedSize
    ? { width: fixedSize.width, height: fixedSize.height, clamped: computed.clamped, ratio: computed.ratio }
    : computed;
  const isVideo = item.kind === 'video';
  const label = isVideo ? `Video: ${item.video.name}` : item.picture.name || item.picture.alt || 'Picture';
  const screenLabel = size.clamped
    ? `Open to see all. ${label}`
    : isVideo
      ? `${label}. Tap to play.`
      : `Open picture. ${label}`;
  const source = isVideo
    ? item.video.thumbnailUrl
      ? makeImageSource(item.video.thumbnailUrl)
      : null
    : makeImageSource(item.picture.url);
  const length = isVideo && item.video.durationMs && item.video.durationMs > 0 ? Math.round(item.video.durationMs / 1000) : null;
  const lengthText = length
    ? `${Math.floor(length / 60)}:${String(length % 60).padStart(2, '0')}`
    : null;

  const content = (
    <View
      style={{
        width: size.width,
        maxWidth: '100%',
        ...(fixedSize ? { height: size.height } : { aspectRatio: size.ratio }),
        borderRadius: MEDIA_RADIUS,
        overflow: 'hidden',
        backgroundColor: colors.surfaceSage,
      }}
    >
      {!loaded && !failed ? <View style={{ flex: 1, backgroundColor: colors.surfaceSage }} /> : null}
      {source && !failed ? (
        <Animated.View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: fade }}>
          <Image
            source={source}
            style={{ width: '100%', height: '100%' }}
            contentFit="cover"
            transition={0}
            cachePolicy="memory"
            onLoad={(event) => {
              const next = ratioFromDimensions(event.source);
              if (next) setLoadedRatio(next);
              setLoaded(true);
            }}
            onError={() => setFailed(true)}
            accessibilityIgnoresInvertColors
          />
        </Animated.View>
      ) : null}
      {isVideo ? (
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
            <Play size={22} color="#FFFFFF" strokeWidth={1.75} fill="#FFFFFF" />
          </View>
        </View>
      ) : null}
      {isVideo && lengthText ? (
        <View style={{ position: 'absolute', right: 8, bottom: 8, backgroundColor: 'rgba(0,0,0,0.65)', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 }}>
          <Animated.Text style={{ fontSize: 12, lineHeight: 16, color: '#FFFFFF' }}>{lengthText}</Animated.Text>
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
      {onPress ? (
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={failed ? `${label}. Could not load.` : screenLabel}
          onPress={onPress}
          onLongPress={onLongPress}
          delayLongPress={350}
          style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
        >
          {content}
        </Pressable>
      ) : (
        <View accessible accessibilityRole="image" accessibilityLabel={screenLabel}>
          {content}
        </View>
      )}
      {!showCaption ? null : null}
    </View>
  );
}

/**
 * Two or more pictures in one answer: a grid with equal gaps. Each tile opens
 * the viewer at that picture.
 */
export function ChatMediaGrid({
  pictures,
  onPress,
  knownRatioFor,
}: {
  pictures: PictureDescriptor[];
  onPress: (picture: PictureDescriptor, index: number) => void;
  knownRatioFor?: (picture: PictureDescriptor) => number | null;
}) {
  const { colors } = useTheme();
  const { makeImageSource } = useApp();
  const [gridWidth, setGridWidth] = useState(0);
  const columns = pictures.length === 1 ? 1 : 2;
  const gap = MEDIA_GRID_GAP;
  const tile = gridWidth > 0 ? Math.floor((gridWidth - gap * (columns - 1)) / columns) : 0;
  return (
    <View
      style={{ width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap }}
      onLayout={(event) => {
        const next = event.nativeEvent.layout.width;
        if (next > 0 && Math.abs(next - gridWidth) > 0.5) setGridWidth(next);
      }}
    >
      {pictures.map((picture, index) => {
        const size = tile > 0 ? tile : 160;
        return (
          <Pressable
            key={picture.id}
            accessibilityRole="imagebutton"
            accessibilityLabel={`Open picture ${index + 1} of ${pictures.length}. ${picture.name || picture.alt || 'Picture'}`}
            onPress={() => onPress(picture, index)}
            style={({ pressed }) => ({
              width: size,
              height: size,
              borderRadius: MEDIA_RADIUS,
              overflow: 'hidden',
              backgroundColor: colors.surfaceSage,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Image
              source={makeImageSource(picture.url)}
              style={{ width: '100%', height: '100%' }}
              contentFit="cover"
              transition={120}
              cachePolicy="memory"
              accessibilityIgnoresInvertColors
            />
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * While a picture is being made: a card in the final shape with the living
 * mark, "Making your picture" and the seconds so far. The finished picture
 * fades in at the same place without a jump.
 */
export function MakingPicture({
  knownRatio,
  createdAt,
  now,
}: {
  knownRatio?: number | null;
  createdAt: string;
  now: number;
}) {
  const { colors } = useTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // The frame must not measure itself: a wrapper that shrinks to its content
  // would stay at one pixel. The parent caps the width (maxWidth 100%).
  const chatWidth = windowWidth - 2 * spacing.lg;
  const size = useMemo(
    () => mediaFrameSize({ ratio: knownRatio ?? null, chatWidth, windowHeight }),
    [knownRatio, chatWidth, windowHeight],
  );
  const started = Date.parse(createdAt);
  const seconds = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 1000)) : 0;
  const minutes = Math.floor(seconds / 60);
  const timeText = `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <View
      style={{ width: '100%' }}
    >
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={`Making your picture. ${seconds} seconds.`}
        style={{
          width: size.width,
          maxWidth: '100%',
          aspectRatio: size.ratio,
          borderRadius: MEDIA_RADIUS,
          backgroundColor: colors.surfaceSage,
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.sm,
        }}
      >
        <LivingMark size={44} state="working" decorative />
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.medium }}>
          Making your picture
        </Text>
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{timeText}</Text>
      </View>
    </View>
  );
}

/** Quiet placeholder in the final shape while a picture is being made. */
export function mediaRadius(): number {
  return MEDIA_RADIUS;
}

export const chatMediaGap = spacing.sm;
export const chatMediaHairline = hairline;
