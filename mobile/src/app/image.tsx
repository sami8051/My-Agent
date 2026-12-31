import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Defs, LinearGradient, Rect, Stop, Svg, SvgXml } from 'react-native-svg';
import * as MediaLibrary from 'expo-media-library';
import { Directory, File, Paths } from 'expo-file-system';
import * as ScreenOrientation from 'expo-screen-orientation';
import { Accelerometer } from 'expo-sensors';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import {
  ArrowLeft,
  Download,
  Ellipsis,
  ExternalLink,
  Info,
  MessageCircle,
  Share2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react-native';

import { RequireSession } from '../components/TabScreen';
import { goBackSafe } from '../components/ui';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing } from '../theme/tokens';
import { alert } from '../lib/alert';
import { toast } from '../lib/toast';
import { setViewerOpen } from '../lib/viewer-overlay';
import { formatBytes, formatDateTime } from '../lib/format';
import { artifactForPicture, type PictureDescriptor } from '../lib/picture';
import { getPictureRow, updatePictureRow } from '../lib/picture-row';
import {
  clampTranslation,
  deviceIsLandscape,
  doubleTapTransform,
  dragLimits,
  galleryFileName,
  limitDisplaySize,
  rowNeighbours,
  singleTapTogglesBars,
  softClamp,
  stepZoom,
  svgIsSelfContained,
  tapHitsPicture,
  TAP_MAX_DISTANCE,
  zoomAroundPoint,
  type ViewportBox,
} from '../lib/image-viewer';
import type { ImageKindInfo } from '../lib/image-viewer';

const BLACK = '#000000';
const SHEET = '#171916';
const SHEET_LINE = 'rgba(255,255,255,0.14)';
const WHITE = '#FFFFFF';
const WHITE_SOFT = 'rgba(255,255,255,0.78)';

interface LoadedPicture {
  pictureId: string;
  originalUri: string;
  displayUri: string;
  kind: ImageKindInfo;
  byteSize: number;
  dimensions: { width: number; height: number } | null;
  svgText: string | null;
  scaledDown: boolean;
}

type SheetName = 'more' | 'details' | null;

function BarButton({
  label,
  icon,
  onPress,
  disabled,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minWidth: 56,
        minHeight: 52,
        paddingHorizontal: 8,
        paddingVertical: 4,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        opacity: disabled ? 0.4 : pressed ? 0.65 : 1,
      })}
    >
      {icon}
      <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, fontFamily: fonts.medium, color: WHITE }}>
        {label}
      </Text>
    </Pressable>
  );
}

function SheetButton({
  label,
  icon,
  onPress,
  disabled,
}: {
  label: string;
  icon?: React.ReactNode;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.sm,
        borderTopWidth: hairline,
        borderColor: SHEET_LINE,
        opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
      })}
    >
      {icon}
      <Text style={{ fontSize: 16, lineHeight: 22, fontFamily: fonts.medium, color: WHITE }}>{label}</Text>
    </Pressable>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: spacing.md, paddingVertical: 6 }}>
      <Text style={{ width: 104, fontSize: 13, lineHeight: 19, fontFamily: fonts.medium, color: WHITE_SOFT }}>
        {label}
      </Text>
      <Text selectable style={{ flex: 1, fontSize: 15, lineHeight: 21, fontFamily: fonts.body, color: WHITE }}>
        {value}
      </Text>
    </View>
  );
}

function Shade({ top }: { top: boolean }) {
  const id = top ? 'viewerTopShade' : 'viewerBottomShade';
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        ...(top ? { top: 0 } : { bottom: 0 }),
        height: 96,
      }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0" y1={top ? '0' : '1'} x2="0" y2={top ? '1' : '0'}>
            <Stop offset="0" stopColor={BLACK} stopOpacity={top ? 0.6 : 0.72} />
            <Stop offset="1" stopColor={BLACK} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

function ImageViewerContent({ rowId, pictureId }: { rowId: string; pictureId: string }) {
  const { reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const {
    api,
    makeImageSource,
    downloadPicture,
    openArtifact,
    shareArtifact,
    openChat,
    fillComposerPicture,
    refreshMediaJobs,
  } = useApp();

  const row = useMemo(() => getPictureRow(rowId), [rowId]);
  const initialPictures = row?.pictures ?? [];
  const initialIndex = initialPictures.findIndex((picture) => picture.id === pictureId);
  const [pictures, setPictures] = useState<PictureDescriptor[]>(initialPictures);
  const [index, setIndex] = useState(initialIndex);
  const [hasMore, setHasMore] = useState(Boolean(row?.hasMore));
  const [barsVisible, setBarsVisible] = useState(true);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [busyAction, setBusyAction] = useState<'save' | 'share' | 'open' | 'ask' | 'delete' | null>(null);
  const [loaded, setLoaded] = useState<Record<string, LoadedPicture>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tiltAngle, setTiltAngle] = useState<0 | 90 | -90>(0);
  const [retryNonce, setRetryNonce] = useState(0);

  const loadedRef = useRef<Record<string, LoadedPicture>>({});
  const errorsRef = useRef<Record<string, string>>({});
  const loadingIdsRef = useRef<Set<string>>(new Set());
  const loadingMoreRef = useRef(false);
  const epochRef = useRef(0);
  const mountedRef = useRef(true);
  const indexRef = useRef(index);
  const picturesLenRef = useRef(pictures.length);
  indexRef.current = index;
  picturesLenRef.current = pictures.length;

  const current = index >= 0 ? pictures[index] : undefined;
  const currentLoaded = current ? loaded[current.id] : undefined;
  const currentError = current ? errors[current.id] : undefined;

  useEffect(
    () => () => {
      mountedRef.current = false;
      epochRef.current += 1;
    },
    [],
  );

  // Unlock rotation while the viewer is open and go back to portrait after.
  useEffect(() => {
    void ScreenOrientation.unlockAsync().catch(() => undefined);
    return () => {
      void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
    };
  }, []);

  // The app stays locked to portrait in its manifest; the sensor tells the
  // viewer that the phone is sideways so the picture still fits again.
  useEffect(() => {
    let cancelled = false;
    let subscription: { remove: () => void } | null = null;
    Accelerometer.isAvailableAsync()
      .then((available) => {
        if (!available || cancelled) return;
        Accelerometer.setUpdateInterval(200);
        subscription = Accelerometer.addListener(({ x, y }) => {
          const next: 0 | 90 | -90 = deviceIsLandscape({ x, y }) ? (x > 0 ? -90 : 90) : 0;
          setTiltAngle((previous) => (previous === next ? previous : next));
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, []);

  const windowLandscape = window.width > window.height;
  const physicalRotation = !windowLandscape && tiltAngle !== 0;
  const stageW = windowLandscape ? window.width : physicalRotation ? window.height : window.width;
  const stageH = windowLandscape ? window.height : physicalRotation ? window.width : window.height;
  const topInset = physicalRotation ? 12 : insets.top;
  const bottomInset = physicalRotation ? 12 : insets.bottom;

  const loadPicture = useCallback(
    async (picture: PictureDescriptor) => {
      if (loadingIdsRef.current.has(picture.id)) return;
      loadingIdsRef.current.add(picture.id);
      if (errorsRef.current[picture.id]) {
        const nextErrors = { ...errorsRef.current };
        delete nextErrors[picture.id];
        errorsRef.current = nextErrors;
        setErrors(nextErrors);
      }
      const epoch = epochRef.current;
      try {
        const downloaded = await downloadPicture(artifactForPicture(picture), picture.id);
        let displayUri = downloaded.file.uri;
        let scaledDown = false;
        if (
          downloaded.kind.kind !== 'svg' &&
          downloaded.kind.kind !== 'unknown' &&
          downloaded.dimensions
        ) {
          const limit = limitDisplaySize(downloaded.dimensions.width, downloaded.dimensions.height);
          if (limit.scaled) {
            try {
              const context = ImageManipulator.manipulate(displayUri);
              context.resize({ width: limit.width });
              const rendered = await context.renderAsync();
              const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
              displayUri = saved.uri;
              scaledDown = true;
            } catch {
              // If the phone cannot make the smaller copy, the original file is still shown.
            }
          }
        }
        if (epoch !== epochRef.current) return;
        const entry: LoadedPicture = {
          pictureId: picture.id,
          originalUri: downloaded.file.uri,
          displayUri,
          kind: downloaded.kind,
          byteSize: downloaded.size,
          dimensions: downloaded.dimensions,
          svgText: downloaded.svgText,
          scaledDown,
        };
        loadedRef.current = { ...loadedRef.current, [picture.id]: entry };
        if (mountedRef.current) setLoaded((previous) => ({ ...previous, [picture.id]: entry }));
      } catch (caught) {
        if (epoch !== epochRef.current) return;
        const message = caught instanceof Error ? caught.message : 'The picture could not be loaded.';
        errorsRef.current = { ...errorsRef.current, [picture.id]: message };
        if (mountedRef.current) setErrors((previous) => ({ ...previous, [picture.id]: message }));
      } finally {
        loadingIdsRef.current.delete(picture.id);
      }
    },
    [downloadPicture],
  );

  // Load the current picture and its neighbours, and let every other picture go.
  useEffect(() => {
    if (index < 0 || pictures.length === 0) return;
    const neighbours = rowNeighbours(index, pictures.length)
      .map((position) => pictures[position])
      .filter((picture): picture is PictureDescriptor => Boolean(picture));
    for (const picture of neighbours) {
      if (
        !loadedRef.current[picture.id] &&
        !errorsRef.current[picture.id] &&
        !loadingIdsRef.current.has(picture.id)
      ) {
        void loadPicture(picture);
      }
    }
    const keep = new Set(neighbours.map((picture) => picture.id));
    setLoaded((previous) => {
      const keys = Object.keys(previous);
      if (keys.every((key) => keep.has(key))) return previous;
      const next: Record<string, LoadedPicture> = {};
      for (const key of keys) {
        if (keep.has(key) && previous[key]) next[key] = previous[key]!;
      }
      loadedRef.current = next;
      return next;
    });
    setErrors((previous) => {
      const keys = Object.keys(previous);
      if (keys.every((key) => keep.has(key))) return previous;
      const next: Record<string, string> = {};
      for (const key of keys) {
        if (keep.has(key) && previous[key]) next[key] = previous[key]!;
      }
      errorsRef.current = next;
      return next;
    });
  }, [index, pictures, loadPicture]);

  // Near the end of a Library row, ask for the next page of the list.
  useEffect(() => {
    if (index < 0 || !row?.loadMore || !hasMore) return;
    if (index < pictures.length - 2) return;
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    row
      .loadMore()
      .then((extra) => {
        if (!mountedRef.current) return;
        if (extra.length) {
          setPictures((previous) => {
            const seen = new Set(previous.map((picture) => picture.id));
            const fresh = extra.filter((picture) => !seen.has(picture.id));
            if (!fresh.length) return previous;
            const next = [...previous, ...fresh];
            updatePictureRow(row.id, next, row.hasMore);
            return next;
          });
        }
        setHasMore(Boolean(row.hasMore));
      })
      .catch(() => undefined)
      .finally(() => {
        loadingMoreRef.current = false;
      });
  }, [index, pictures.length, hasMore, row]);

  // --- Transform and gestures -------------------------------------------------

  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const backdropOpacity = useSharedValue(1);
  const viewW = useSharedValue(stageW);
  const viewH = useSharedValue(stageH);
  const fittedW = useSharedValue(stageW);
  const fittedH = useSharedValue(stageH);
  const startTx = useSharedValue(0);
  const startTy = useSharedValue(0);
  const pinchStartScale = useSharedValue(1);

  const currentDimensions = currentLoaded?.dimensions ?? null;
  const fit = useMemo(() => {
    if (!currentDimensions || currentDimensions.width <= 0 || currentDimensions.height <= 0) {
      return { w: stageW, h: stageH };
    }
    const ratio = Math.min(stageW / currentDimensions.width, stageH / currentDimensions.height);
    return { w: currentDimensions.width * ratio, h: currentDimensions.height * ratio };
  }, [currentDimensions, stageW, stageH]);

  useEffect(() => {
    viewW.value = stageW;
    viewH.value = stageH;
    fittedW.value = fit.w;
    fittedH.value = fit.h;
  }, [stageW, stageH, fit.w, fit.h, viewW, viewH, fittedW, fittedH]);

  // A new picture or a new screen shape keeps the same picture and fits it again.
  useEffect(() => {
    scale.value = 1;
    tx.value = 0;
    ty.value = 0;
    backdropOpacity.value = 1;
  }, [index, stageW, stageH, scale, tx, ty, backdropOpacity]);

  const toggleBars = useCallback(() => setBarsVisible((visible) => !visible), []);
  const lastDoubleTapAt = useRef(0);
  const markDoubleTap = useCallback(() => {
    lastDoubleTapAt.current = Date.now();
  }, []);
  const handleSingleTap = useCallback(() => {
    if (singleTapTogglesBars(lastDoubleTapAt.current, Date.now())) toggleBars();
  }, [toggleBars]);
  const closeViewer = useCallback(() => goBackSafe(), []);
  const goRelative = useCallback((direction: number) => {
    const next = indexRef.current + direction;
    if (next < 0 || next >= picturesLenRef.current) return;
    setIndex(next);
  }, []);

  const isSvg = currentLoaded?.kind.kind === 'svg';
  const svgDrawable = Boolean(
    isSvg && currentLoaded?.svgText && svgIsSelfContained(currentLoaded.svgText),
  );
  const unsupported = Boolean(
    currentLoaded && (currentLoaded.kind.kind === 'unknown' || (isSvg && !svgDrawable)),
  );
  const showError = Boolean(currentError);
  const tapsEnabled = sheet === null && !showError && !unsupported;
  const topBarHeight = topInset + 56;
  const bottomBarHeight = bottomInset + 60;

  const gesture = useMemo(() => {
    const spring = { damping: 20, stiffness: 200, mass: 0.5 };

    const pinch = Gesture.Pinch()
      .onStart(() => {
        pinchStartScale.value = scale.value;
      })
      .onUpdate((event) => {
        const viewport: ViewportBox = {
          viewportWidth: viewW.value,
          viewportHeight: viewH.value,
          fittedWidth: fittedW.value,
          fittedHeight: fittedH.value,
        };
        const focal = {
          x: event.focalX - viewW.value / 2,
          y: event.focalY - viewH.value / 2,
        };
        const next = zoomAroundPoint(
          { scale: scale.value, x: tx.value, y: ty.value },
          pinchStartScale.value * event.scale,
          focal,
          viewport,
        );
        scale.value = next.scale;
        tx.value = next.x;
        ty.value = next.y;
        backdropOpacity.value = 1;
      })
      .onEnd(() => {
        const viewport: ViewportBox = {
          viewportWidth: viewW.value,
          viewportHeight: viewH.value,
          fittedWidth: fittedW.value,
          fittedHeight: fittedH.value,
        };
        if (scale.value <= 1.01) {
          if (reduceMotion) {
            scale.value = 1;
            tx.value = 0;
            ty.value = 0;
          } else {
            scale.value = withSpring(1, spring);
            tx.value = withSpring(0, spring);
            ty.value = withSpring(0, spring);
          }
          return;
        }
        const limits = dragLimits(
          viewport.viewportWidth,
          viewport.viewportHeight,
          viewport.fittedWidth,
          viewport.fittedHeight,
          scale.value,
        );
        const clamped = clampTranslation(tx.value, ty.value, limits);
        if (reduceMotion) {
          tx.value = clamped.x;
          ty.value = clamped.y;
        } else {
          tx.value = withSpring(clamped.x, spring);
          ty.value = withSpring(clamped.y, spring);
        }
      });

    const pan = Gesture.Pan()
      .maxPointers(1)
      .onStart(() => {
        startTx.value = tx.value;
        startTy.value = ty.value;
      })
      .onUpdate((event) => {
        if (scale.value > 1.01) {
          const limits = dragLimits(viewW.value, viewH.value, fittedW.value, fittedH.value, scale.value);
          tx.value = softClamp(startTx.value + event.translationX, limits.maxX);
          ty.value = softClamp(startTy.value + event.translationY, limits.maxY);
          backdropOpacity.value = 1;
          return;
        }
        tx.value = event.translationX;
        ty.value = event.translationY;
        const down = Math.max(0, event.translationY);
        backdropOpacity.value = Math.max(0.2, 1 - down / Math.max(1, viewH.value * 0.75));
      })
      .onEnd((event) => {
        if (scale.value > 1.01) {
          const limits = dragLimits(viewW.value, viewH.value, fittedW.value, fittedH.value, scale.value);
          const clamped = clampTranslation(tx.value, ty.value, limits);
          if (reduceMotion) {
            tx.value = clamped.x;
            ty.value = clamped.y;
          } else {
            tx.value = withSpring(clamped.x, spring);
            ty.value = withSpring(clamped.y, spring);
          }
          return;
        }
        const dx = event.translationX;
        const dy = event.translationY;
        const vertical = dy > 0 && Math.abs(dy) >= Math.abs(dx) * 0.8;
        if (vertical && (dy > 90 || (event.velocityY > 800 && dy > 20))) {
          if (reduceMotion) {
            runOnJS(closeViewer)();
          } else {
            ty.value = withTiming(viewH.value, { duration: 180 }, (finished) => {
              if (finished) runOnJS(closeViewer)();
            });
            backdropOpacity.value = withTiming(0, { duration: 180 });
          }
          return;
        }
        const horizontal = Math.abs(dx) >= Math.abs(dy) * 0.8;
        if (horizontal && (Math.abs(dx) > 60 || Math.abs(event.velocityX) > 500)) {
          const direction = dx < 0 || event.velocityX < -500 ? 1 : -1;
          const canMove = direction === 1 ? index < pictures.length - 1 : index > 0;
          if (canMove) {
            if (reduceMotion) {
              runOnJS(goRelative)(direction);
            } else {
              tx.value = withTiming(direction === 1 ? -viewW.value : viewW.value, { duration: 150 }, (finished) => {
                if (finished) runOnJS(goRelative)(direction);
              });
            }
            backdropOpacity.value = 1;
            return;
          }
        }
        if (reduceMotion) {
          tx.value = 0;
          ty.value = 0;
          backdropOpacity.value = 1;
        } else {
          tx.value = withSpring(0, spring);
          ty.value = withSpring(0, spring);
          backdropOpacity.value = withTiming(1, { duration: 150 });
        }
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDuration(300)
      .maxDistance(TAP_MAX_DISTANCE)
      .enabled(tapsEnabled)
      .onEnd((event, success) => {
        if (!success) return;
        const hits = tapHitsPicture({
          x: event.x,
          y: event.y,
          viewportWidth: viewW.value,
          viewportHeight: viewH.value,
          fittedWidth: fittedW.value,
          fittedHeight: fittedH.value,
          scale: scale.value,
          translateX: tx.value,
          translateY: ty.value,
          barsVisible,
          topBarHeight,
          bottomBarHeight,
        });
        if (!hits) return;
        runOnJS(markDoubleTap)();
        const viewport: ViewportBox = {
          viewportWidth: viewW.value,
          viewportHeight: viewH.value,
          fittedWidth: fittedW.value,
          fittedHeight: fittedH.value,
        };
        const focal = { x: event.x - viewW.value / 2, y: event.y - viewH.value / 2 };
        const next = doubleTapTransform({ scale: scale.value, x: tx.value, y: ty.value }, focal, viewport);
        if (reduceMotion) {
          scale.value = next.scale;
          tx.value = next.x;
          ty.value = next.y;
        } else {
          scale.value = withTiming(next.scale, { duration: 180 });
          tx.value = withTiming(next.x, { duration: 180 });
          ty.value = withTiming(next.y, { duration: 180 });
        }
      });

    const singleTap = Gesture.Tap()
      .numberOfTaps(1)
      .maxDuration(300)
      .maxDistance(TAP_MAX_DISTANCE)
      .enabled(tapsEnabled)
      .onEnd((event, success) => {
        if (!success) return;
        const hits = tapHitsPicture({
          x: event.x,
          y: event.y,
          viewportWidth: viewW.value,
          viewportHeight: viewH.value,
          fittedWidth: fittedW.value,
          fittedHeight: fittedH.value,
          scale: scale.value,
          translateX: tx.value,
          translateY: ty.value,
          barsVisible,
          topBarHeight,
          bottomBarHeight,
        });
        if (hits) runOnJS(handleSingleTap)();
      });

    return Gesture.Simultaneous(pinch, pan, Gesture.Exclusive(doubleTap, singleTap));
  }, [
    backdropOpacity,
    barsVisible,
    bottomBarHeight,
    closeViewer,
    fittedH,
    fittedW,
    goRelative,
    handleSingleTap,
    index,
    markDoubleTap,
    pictures.length,
    pinchStartScale,
    reduceMotion,
    scale,
    startTx,
    startTy,
    tapsEnabled,
    topBarHeight,
    tx,
    ty,
    viewH,
    viewW,
  ]);

  const translateStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }],
  }));
  const scaleStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  // --- Actions -----------------------------------------------------------------

  const retryCurrent = useCallback(() => {
    if (!current) return;
    setRetryNonce((value) => value + 1);
    void loadPicture(current);
  }, [current, loadPicture]);

  const handleImageError = useCallback(() => {
    const picture = current;
    if (!picture) return;
    const message = 'This picture could not be drawn. The file may be damaged or not a picture.';
    if (errorsRef.current[picture.id] === message) return;
    const next = { ...errorsRef.current, [picture.id]: message };
    errorsRef.current = next;
    if (mountedRef.current) setErrors(next);
  }, [current]);

  const handleSave = useCallback(async () => {
    if (!current || busyAction) return;
    if (!currentLoaded) {
      alert('The picture is still loading.', 'Wait until it shows, then try again.');
      return;
    }
    if (currentLoaded.kind.kind === 'svg' || currentLoaded.kind.kind === 'unknown') {
      alert('Could not save the picture', 'This kind of picture cannot be saved to the gallery on this phone.');
      return;
    }
    setBusyAction('save');
    try {
      const permission = await MediaLibrary.requestPermissionsAsync(true);
      if (!permission.granted) {
        alert('Could not save the picture', 'Allow photos access in Android settings to save pictures.');
        return;
      }
      const album = await MediaLibrary.Album.get('My Agent');
      const takenNames = new Set<string>();
      if (album) {
        try {
          const assets = await album.getAssets();
          for (const asset of assets) {
            try {
              takenNames.add((await asset.getFilename()).toLowerCase());
            } catch {
              // One unreadable asset name does not stop the save.
            }
          }
        } catch {
          // If the album cannot be listed, saving still uses the clean name.
        }
      }
      const fileName = galleryFileName(
        current.name,
        currentLoaded.kind.extension,
        (candidate) => takenNames.has(candidate.toLowerCase()),
      );
      const saveDirectory = new Directory(Paths.cache, 'myagent-save');
      saveDirectory.create({ intermediates: true, idempotent: true });
      const temporary = new File(saveDirectory, fileName);
      const original = new File(currentLoaded.originalUri);
      await original.copy(temporary, { overwrite: true });
      try {
        if (album) {
          await MediaLibrary.Asset.create(temporary.uri, album);
        } else {
          await MediaLibrary.Album.create('My Agent', [temporary.uri]);
        }
      } finally {
        try {
          if (temporary.exists) temporary.delete();
        } catch {
          // A leftover file in the app cache is harmless.
        }
      }
      toast('Saved to your gallery.');
    } catch (caught) {
      alert(
        'Could not save the picture',
        caught instanceof Error ? caught.message : 'The picture could not be saved. Try again.',
      );
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, current, currentLoaded]);

  const handleShare = useCallback(async () => {
    if (!current || busyAction) return;
    setBusyAction('share');
    try {
      await shareArtifact(artifactForPicture(current));
    } catch (caught) {
      alert(
        'Could not share the picture',
        caught instanceof Error ? caught.message : 'The picture could not be shared. Try again.',
      );
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, current, shareArtifact]);

  const handleOpenExternal = useCallback(async () => {
    if (!current || busyAction) return;
    setSheet(null);
    setBusyAction('open');
    try {
      await openArtifact(artifactForPicture(current));
    } catch (caught) {
      alert(
        'Could not open the picture in another app',
        caught instanceof Error ? caught.message : 'Try again.',
      );
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, current, openArtifact]);

  const handleAsk = useCallback(async () => {
    if (!current || busyAction) return;
    setSheet(null);
    setBusyAction('ask');
    try {
      const botId = current.showInChat?.botId ?? null;
      fillComposerPicture(artifactForPicture(current));
      await openChat(botId);
      router.navigate('/');
    } catch (caught) {
      alert(
        'Could not attach the picture',
        caught instanceof Error ? caught.message : 'Try again.',
      );
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, current, fillComposerPicture, openChat]);

  const handleShowInChat = useCallback(async () => {
    if (!current) return;
    setSheet(null);
    try {
      await openChat(current.showInChat?.botId ?? null);
      router.navigate('/');
    } catch {
      goBackSafe();
    }
  }, [current, openChat]);

  const handleDeleteMedia = useCallback(() => {
    const media = current?.media;
    if (!current || !media || busyAction) return;
    alert('Delete this picture?', 'It is deleted on your PC too.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setBusyAction('delete');
          void api
            .deleteMediaItem(media.fileId)
            .then(() => {
              void refreshMediaJobs();
              toast('Deleted on your PC too.');
              goBackSafe();
            })
            .catch((caught: unknown) => {
              alert('Could not delete the picture', caught instanceof Error ? caught.message : 'Try again.');
            })
            .finally(() => {
              if (mountedRef.current) setBusyAction(null);
            });
        },
      },
    ]);
  }, [api, busyAction, current, refreshMediaJobs]);

  const zoomStep = useCallback(
    (direction: 1 | -1) => {
      const viewport: ViewportBox = { viewportWidth: stageW, viewportHeight: stageH, fittedWidth: fit.w, fittedHeight: fit.h };
      const next = stepZoom(scale.value, direction);
      const transformed = zoomAroundPoint(
        { scale: scale.value, x: tx.value, y: ty.value },
        next,
        { x: 0, y: 0 },
        viewport,
      );
      if (reduceMotion) {
        scale.value = transformed.scale;
        tx.value = transformed.x;
        ty.value = transformed.y;
      } else {
        scale.value = withTiming(transformed.scale, { duration: 180 });
        tx.value = withTiming(transformed.x, { duration: 180 });
        ty.value = withTiming(transformed.y, { duration: 180 });
      }
    },
    [fit.h, fit.w, reduceMotion, scale, stageH, stageW, tx, ty],
  );

  // Hardware back closes the viewer, or the sheet first when one is open.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sheet) {
        setSheet(null);
        return true;
      }
      closeViewer();
      return true;
    });
    return () => subscription.remove();
  }, [closeViewer, sheet]);

  const onAccessibilityAction = useCallback(
    (event: { nativeEvent: { actionName: string } }) => {
      const action = event.nativeEvent.actionName;
      if (action === 'next') goRelative(1);
      else if (action === 'previous') goRelative(-1);
      else if (action === 'zoomIn') zoomStep(1);
      else if (action === 'zoomOut') zoomStep(-1);
      else if (action === 'toggleControls') toggleBars();
    },
    [goRelative, toggleBars, zoomStep],
  );

  const stackScreen = (
    <Stack.Screen
      options={{
        presentation: 'transparentModal',
        animation: reduceMotion ? 'none' : 'fade',
        contentStyle: { backgroundColor: 'transparent' },
      }}
    />
  );

  if (!row || initialIndex < 0) {
    return (
      <>
        {stackScreen}
        <View style={{ flex: 1, backgroundColor: BLACK, paddingTop: insets.top + 8 }}>
          <View style={{ paddingHorizontal: 8 }}>
            <BarButton
              label="Back"
              icon={<ArrowLeft size={24} color={WHITE} strokeWidth={1.75} />}
              onPress={closeViewer}
            />
          </View>
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl }}>
            <Text style={{ fontSize: 18, lineHeight: 25, fontFamily: fonts.medium, color: WHITE, textAlign: 'center' }}>
              This picture is no longer open.
            </Text>
          </View>
        </View>
      </>
    );
  }

  const showLoading = Boolean(current && !currentLoaded && !currentError);
  const positionLabel = `${index + 1} of ${pictures.length}`;
  const accessibilityLabel = current
    ? current.alt && current.alt !== current.name
      ? `${current.name}. ${positionLabel}. ${current.alt}`
      : `${current.name}. ${positionLabel}`
    : 'Picture';

  const stageStyle: StyleProp<ViewStyle> = physicalRotation
    ? {
        position: 'absolute',
        width: stageW,
        height: stageH,
        left: (window.width - stageW) / 2,
        top: (window.height - stageH) / 2,
        transform: [{ rotate: `${tiltAngle}deg` }],
      }
    : { flex: 1 };

  const pixelText = currentLoaded?.dimensions
    ? `${currentLoaded.dimensions.width} × ${currentLoaded.dimensions.height} pixels`
    : 'Not known';
  const bytesNumber = currentLoaded?.byteSize ?? current?.size ?? null;
  const bytesText =
    bytesNumber !== null && bytesNumber !== undefined
      ? `${formatBytes(bytesNumber)} (${bytesNumber} bytes)`
      : 'Not known';
  const dateText = current?.createdAt ? formatDateTime(current.createdAt) || 'Not known' : 'Not known';
  const typeText = currentLoaded?.kind.label ?? current?.mimeType ?? 'Picture';

  const handleImageLoad = (event: { source?: { width?: number; height?: number } }) => {
    if (!current) return;
    const width = event.source?.width ?? 0;
    const height = event.source?.height ?? 0;
    if (!(width > 0) || !(height > 0)) return;
    const entry = loadedRef.current[current.id];
    if (!entry || entry.dimensions) return;
    const updated = { ...entry, dimensions: { width, height } };
    loadedRef.current = { ...loadedRef.current, [current.id]: updated };
    setLoaded((previous) => (previous[current.id] ? { ...previous, [current.id]: updated } : previous));
  };

  return (
    <>
      {stackScreen}
      <View style={{ flex: 1, backgroundColor: 'transparent' }}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: BLACK }, backdropStyle]} />
        <View style={stageStyle}>
          <GestureDetector gesture={gesture}>
            <Animated.View
              accessible
              accessibilityRole="image"
              accessibilityLabel={accessibilityLabel}
              accessibilityActions={[
                { name: 'next', label: 'Next picture' },
                { name: 'previous', label: 'Previous picture' },
                { name: 'zoomIn', label: 'Zoom in' },
                { name: 'zoomOut', label: 'Zoom out' },
                { name: 'toggleControls', label: 'Show or hide controls' },
              ]}
              onAccessibilityAction={onAccessibilityAction}
              style={StyleSheet.absoluteFill}
            >
              <Animated.View style={[StyleSheet.absoluteFill, translateStyle]}>
                <Animated.View style={[StyleSheet.absoluteFill, scaleStyle]}>
                  {currentLoaded && !unsupported && !isSvg ? (
                    <Image
                      key={`${current?.id ?? 'picture'}:${retryNonce}`}
                      source={{ uri: currentLoaded.displayUri }}
                      style={StyleSheet.absoluteFill}
                      contentFit="contain"
                      cachePolicy="none"
                      recyclingKey={`${current?.id ?? 'picture'}:${currentLoaded.displayUri}`}
                      transition={0}
                      onLoad={handleImageLoad}
                      onError={handleImageError}
                      accessibilityIgnoresInvertColors
                    />
                  ) : currentLoaded && svgDrawable && currentLoaded.svgText ? (
                    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                      <SvgXml xml={currentLoaded.svgText} width={fit.w} height={fit.h} />
                    </View>
                  ) : showLoading && current ? (
                    <Image
                      source={makeImageSource(current.url)}
                      style={StyleSheet.absoluteFill}
                      contentFit="contain"
                      cachePolicy="none"
                      transition={0}
                      accessibilityIgnoresInvertColors
                    />
                  ) : null}
                </Animated.View>
              </Animated.View>
            </Animated.View>
          </GestureDetector>

          {showLoading ? (
            <View
              pointerEvents="none"
              style={{ position: 'absolute', left: 0, right: 0, bottom: bottomInset + 96, alignItems: 'center' }}
            >
              <View style={{ backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 6 }}>
                <Text style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.medium, color: WHITE }}>Loading…</Text>
              </View>
            </View>
          ) : null}

          {showError && current ? (
            <View
              style={{
                position: 'absolute',
                left: 24,
                right: 24,
                top: 0,
                bottom: 0,
                alignItems: 'center',
                justifyContent: 'center',
                gap: spacing.md,
              }}
            >
              <Text style={{ fontSize: 17, lineHeight: 24, fontFamily: fonts.medium, color: WHITE, textAlign: 'center' }}>
                {currentError}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Try again"
                onPress={retryCurrent}
                style={({ pressed }) => ({
                  minHeight: 48,
                  paddingHorizontal: 20,
                  justifyContent: 'center',
                  borderRadius: radii.pill,
                  borderWidth: hairline,
                  borderColor: 'rgba(255,255,255,0.45)',
                  backgroundColor: 'rgba(0,0,0,0.55)',
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ fontSize: 16, lineHeight: 22, fontFamily: fonts.medium, color: WHITE }}>Try again</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open in another app"
                onPress={() => void handleOpenExternal()}
                style={({ pressed }) => ({
                  minHeight: 48,
                  paddingHorizontal: 20,
                  justifyContent: 'center',
                  borderRadius: radii.pill,
                  borderWidth: hairline,
                  borderColor: 'rgba(255,255,255,0.45)',
                  backgroundColor: 'rgba(0,0,0,0.55)',
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ fontSize: 16, lineHeight: 22, fontFamily: fonts.medium, color: WHITE }}>
                  Open in another app
                </Text>
              </Pressable>
            </View>
          ) : null}

          {unsupported && current ? (
            <View
              style={{
                position: 'absolute',
                left: 24,
                right: 24,
                top: 0,
                bottom: 0,
                alignItems: 'center',
                justifyContent: 'center',
                gap: spacing.md,
              }}
            >
              <Text style={{ fontSize: 17, lineHeight: 24, fontFamily: fonts.medium, color: WHITE, textAlign: 'center' }}>
                {isSvg
                  ? 'This picture loads something from outside, so it is not shown here.'
                  : 'This file is not a picture that can be shown here.'}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Try again"
                onPress={retryCurrent}
                style={({ pressed }) => ({
                  minHeight: 48,
                  paddingHorizontal: 20,
                  justifyContent: 'center',
                  borderRadius: radii.pill,
                  borderWidth: hairline,
                  borderColor: 'rgba(255,255,255,0.45)',
                  backgroundColor: 'rgba(0,0,0,0.55)',
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ fontSize: 16, lineHeight: 22, fontFamily: fonts.medium, color: WHITE }}>Try again</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open in another app"
                onPress={() => void handleOpenExternal()}
                style={({ pressed }) => ({
                  minHeight: 48,
                  paddingHorizontal: 20,
                  justifyContent: 'center',
                  borderRadius: radii.pill,
                  borderWidth: hairline,
                  borderColor: 'rgba(255,255,255,0.45)',
                  backgroundColor: 'rgba(0,0,0,0.55)',
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ fontSize: 16, lineHeight: 22, fontFamily: fonts.medium, color: WHITE }}>
                  Open in another app
                </Text>
              </Pressable>
            </View>
          ) : null}

          {barsVisible ? (
            <>
              <View
                pointerEvents="box-none"
                style={{ position: 'absolute', left: 0, right: 0, top: 0, paddingTop: topInset }}
              >
                <Shade top />
                <View
                  style={{
                    minHeight: 56,
                    flexDirection: 'row',
                    alignItems: 'center',
                    paddingHorizontal: 4,
                    gap: 4,
                  }}
                >
                  <BarButton
                    label="Back"
                    icon={<ArrowLeft size={24} color={WHITE} strokeWidth={1.75} />}
                    onPress={closeViewer}
                    accessibilityLabel="Back"
                    accessibilityHint="Closes the picture"
                  />
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: 16,
                      lineHeight: 22,
                      fontFamily: fonts.medium,
                      color: WHITE,
                      textAlign: 'center',
                    }}
                  >
                    {current?.name ?? 'Picture'}
                  </Text>
                  <Text
                    accessibilityLabel={`Picture ${positionLabel}`}
                    style={{
                      fontSize: 14,
                      lineHeight: 20,
                      fontFamily: fonts.medium,
                      color: WHITE,
                      paddingHorizontal: 8,
                      minWidth: 56,
                      textAlign: 'center',
                    }}
                  >
                    {positionLabel}
                  </Text>
                </View>
              </View>
              <View
                pointerEvents="box-none"
                style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: bottomInset }}
              >
                <Shade top={false} />
                <View
                  style={{
                    minHeight: 60,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-around',
                    paddingHorizontal: 4,
                  }}
                >
                  <BarButton
                    label="Save"
                    icon={<Download size={22} color={WHITE} strokeWidth={1.75} />}
                    onPress={() => void handleSave()}
                    disabled={busyAction !== null}
                    accessibilityLabel="Save to gallery"
                  />
                  <BarButton
                    label="Share"
                    icon={<Share2 size={22} color={WHITE} strokeWidth={1.75} />}
                    onPress={() => void handleShare()}
                    disabled={busyAction !== null}
                    accessibilityLabel="Share picture"
                  />
                  <BarButton
                    label="Ask about this"
                    icon={<MessageCircle size={22} color={WHITE} strokeWidth={1.75} />}
                    onPress={() => void handleAsk()}
                    disabled={busyAction !== null}
                    accessibilityLabel="Ask about this"
                    accessibilityHint="Goes back to the chat with the picture in the message box"
                  />
                  <BarButton
                    label="More"
                    icon={<Ellipsis size={22} color={WHITE} strokeWidth={1.75} />}
                    onPress={() => setSheet('more')}
                    accessibilityLabel="More"
                  />
                </View>
              </View>
            </>
          ) : null}

          {sheet ? (
            <View style={StyleSheet.absoluteFill}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close menu"
                onPress={() => setSheet(null)}
                style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' }}
              />
              <View
                style={{
                  backgroundColor: SHEET,
                  borderTopLeftRadius: radii.card,
                  borderTopRightRadius: radii.card,
                  borderTopWidth: hairline,
                  borderColor: SHEET_LINE,
                  paddingBottom: bottomInset + spacing.md,
                  paddingTop: spacing.sm,
                  paddingHorizontal: spacing.lg,
                  maxHeight: '75%',
                }}
              >
                {sheet === 'more' ? (
                  <>
                    <Text style={{ fontSize: 17, lineHeight: 24, fontFamily: fonts.semibold, color: WHITE, paddingBottom: 6 }}>
                      More
                    </Text>
                    <SheetButton
                      label="Change with My Agent"
                      onPress={() => void handleAsk()}
                      disabled={busyAction !== null}
                    />
                    {current?.media ? (
                      <SheetButton
                        label="Delete"
                        onPress={handleDeleteMedia}
                        disabled={busyAction !== null}
                      />
                    ) : null}
                    <SheetButton
                      label="Open in another app"
                      icon={<ExternalLink size={22} color={WHITE} strokeWidth={1.75} />}
                      onPress={() => void handleOpenExternal()}
                      disabled={busyAction !== null}
                    />
                    <SheetButton
                      label="Details"
                      icon={<Info size={22} color={WHITE} strokeWidth={1.75} />}
                      onPress={() => setSheet('details')}
                    />
                    <SheetButton
                      label="Zoom in"
                      icon={<ZoomIn size={22} color={WHITE} strokeWidth={1.75} />}
                      onPress={() => zoomStep(1)}
                    />
                    <SheetButton
                      label="Zoom out"
                      icon={<ZoomOut size={22} color={WHITE} strokeWidth={1.75} />}
                      onPress={() => zoomStep(-1)}
                    />
                    <SheetButton
                      label="Previous picture"
                      onPress={() => goRelative(-1)}
                      disabled={index <= 0}
                    />
                    <SheetButton
                      label="Next picture"
                      onPress={() => goRelative(1)}
                      disabled={index >= pictures.length - 1}
                    />
                    <SheetButton label="Close" onPress={() => setSheet(null)} />
                  </>
                ) : (
                  <>
                    <Text style={{ fontSize: 17, lineHeight: 24, fontFamily: fonts.semibold, color: WHITE, paddingBottom: 6 }}>
                      Details
                    </Text>
                    <ScrollView style={{ maxHeight: 360 }}>
                      <DetailRow label="Name" value={current?.name ?? 'Picture'} />
                      <DetailRow label="Type" value={typeText} />
                      <DetailRow label="Size" value={pixelText} />
                      <DetailRow label="File size" value={bytesText} />
                      <DetailRow label="Date" value={dateText} />
                      <DetailRow label="From" value={current?.origin ?? 'Chat'} />
                      {current?.media ? (
                        <>
                          <DetailRow label="Wish" value={current.media.prompt} />
                          <DetailRow label="Model" value={current.media.model} />
                          {typeof current.media.costUsd === 'number' ? (
                            <DetailRow label="Cost" value={`about ${current.media.costUsd.toFixed(2)} USD`} />
                          ) : null}
                        </>
                      ) : null}
                      {currentLoaded?.scaledDown ? (
                        <Text style={{ fontSize: 13, lineHeight: 19, fontFamily: fonts.body, color: WHITE_SOFT, paddingVertical: 4 }}>
                          Shown smaller: this picture is over 40 megapixels.
                        </Text>
                      ) : null}
                    </ScrollView>
                    <SheetButton
                      label="Show in chat"
                      icon={<MessageCircle size={22} color={WHITE} strokeWidth={1.75} />}
                      onPress={() => void handleShowInChat()}
                      disabled={busyAction !== null}
                    />
                    <SheetButton label="Close" onPress={() => setSheet(null)} />
                  </>
                )}
              </View>
            </View>
          ) : null}
        </View>
      </View>
    </>
  );
}

export default function ImageViewerScreen() {
  const params = useLocalSearchParams<{ row?: string; id?: string }>();
  const rowId = typeof params.row === 'string' ? params.row : '';
  const pictureId = typeof params.id === 'string' ? params.id : '';
  useEffect(() => {
    setViewerOpen(true);
    return () => setViewerOpen(false);
  }, []);
  return (
    <RequireSession>
      <ImageViewerContent rowId={rowId} pictureId={pictureId} />
    </RequireSession>
  );
}
