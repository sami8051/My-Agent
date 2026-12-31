import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { ImageOff } from 'lucide-react-native';
import { useTheme } from '../theme/ThemeProvider';
import { useApp } from '../state/AppProvider';
import { fonts, hairline, radii, type as typeScale } from '../theme/tokens';
import type { PictureDescriptor } from '../lib/picture';
import { fitPictureFrame } from '../lib/image-viewer';

/** A picture drawn in a frame that takes the picture's shape. Tapping opens the viewer. */
export function PictureImage({
  picture,
  height,
  width = '100%',
  radius = radii.card,
  onPress,
}: {
  picture: PictureDescriptor;
  height: number;
  width?: number | `${number}%`;
  radius?: number;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const { makeImageSource } = useApp();
  const [failed, setFailed] = useState(false);
  const [boxWidth, setBoxWidth] = useState(0);
  const [aspect, setAspect] = useState<{ width: number; height: number } | null>(null);
  const label = picture.name || picture.alt || 'Picture';

  useEffect(() => {
    setFailed(false);
    setAspect(null);
  }, [picture.url]);

  const frame =
    boxWidth > 0 && aspect
      ? fitPictureFrame({
          imageWidth: aspect.width,
          imageHeight: aspect.height,
          maxWidth: boxWidth,
          maxHeight: height,
        })
      : null;
  const frameSize = frame && frame.width > 0 && frame.height > 0 ? { width: frame.width, height: frame.height } : { width: '100%' as const, height };
  const boxStyle = failed
    ? {
        alignSelf: 'flex-start' as const,
        maxWidth: '100%' as const,
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 10,
      }
    : frameSize;

  return (
    <View
      style={{ width }}
      onLayout={(event) => {
        const next = event.nativeEvent.layout.width;
        if (next > 0 && Math.abs(next - boxWidth) > 0.5) setBoxWidth(next);
      }}
    >
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={`Open picture. ${picture.alt}`}
        onPress={onPress}
        style={{
          ...boxStyle,
          borderRadius: radius,
          overflow: 'hidden',
          backgroundColor: colors.surface,
          borderWidth: failed ? hairline : 0,
          borderColor: colors.line,
        }}
      >
        {failed ? (
          <>
            <ImageOff size={20} color={colors.inkMuted} strokeWidth={1.75} />
            <Text
              numberOfLines={2}
              style={{ ...typeScale.caption, color: colors.inkMuted, flexShrink: 1 }}
            >
              {label}
            </Text>
          </>
        ) : (
          <Image
            source={makeImageSource(picture.url)}
            style={{ width: '100%', height: '100%' }}
            contentFit="cover"
            transition={120}
            cachePolicy="memory"
            onLoad={(event) => {
              const source = event.source;
              if (source?.width && source?.height) {
                setAspect((previous) =>
                  previous && previous.width === source.width && previous.height === source.height
                    ? previous
                    : { width: source.width, height: source.height },
                );
              }
            }}
            onError={() => setFailed(true)}
            accessibilityIgnoresInvertColors
          />
        )}
        {!failed ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              paddingHorizontal: 6,
              paddingVertical: 3,
              backgroundColor: 'rgba(0,0,0,0.35)',
            }}
          >
            <Text
              numberOfLines={1}
              style={{ fontSize: 11, lineHeight: 14, fontFamily: fonts.medium, color: '#FFFFFF' }}
            >
              {picture.alt}
            </Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}
