import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState as RNAppState,
  DeviceEventEmitter,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { VideoView, isPictureInPictureSupported, useVideoPlayer } from 'expo-video';
import { useEventListener } from 'expo';
import { fetch as expoFetch } from 'expo/fetch';
import { applyAudioMode, currentAudioMode } from '../lib/audio-mode';
import * as MediaLibrary from 'expo-media-library';
import * as ScreenOrientation from 'expo-screen-orientation';
import { Directory, File, Paths } from 'expo-file-system';
import {
  ArrowLeft,
  Download,
  Ellipsis,
  ExternalLink,
  Info,
  Pause,
  Play,
  RotateCcw,
  Share2,
  Volume2,
  VolumeX,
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
import { galleryFileName } from '../lib/image-viewer';
import { getSession } from '../api/session';
import { artifactForMediaFile } from '../lib/make';
import {
  contentTypeForVideo,
  formatMilliseconds,
  nextPlaybackSpeed,
  preflightVideoSource,
  saveProgressText,
  seekBy,
  urlHasKeyInAddress,
  videoErrorKind,
  videoErrorSentence,
  videoMimeFromName,
  type VideoDescriptor,
  type VideoPreflightFailure,
  type VideoPreflightResult,
} from '../lib/video';
import { directionStyle, isPersianText } from '../lib/direction';
import { getResumePosition, getVideoRow, setResumePosition } from '../lib/video-row';
import type { Artifact } from '../api/types';

const BLACK = '#000000';
const WHITE = '#FFFFFF';
const WHITE_SOFT = 'rgba(255,255,255,0.78)';
const CONTROLS = 'rgba(0,0,0,0.55)';

function artifactForVideo(video: VideoDescriptor): Artifact {
  if (video.media) {
    return artifactForMediaFile({
      id: video.media.fileId,
      name: video.name,
      type: video.mimeType ?? 'video/mp4',
      size: video.size ?? 0,
    });
  }
  return {
    id: video.artifactId ?? video.id,
    name: video.name,
    mimeType: video.mimeType ?? videoMimeFromName(video.name) ?? 'video/mp4',
    size: video.size ?? 0,
    url: video.url,
  };
}

function extensionFor(video: VideoDescriptor): string {
  const fromName = /\.([A-Za-z0-9]{2,5})$/.exec(video.name.split(/[?#]/)[0] ?? '');
  if (fromName?.[1]) return fromName[1].toLowerCase();
  const type = contentTypeForVideo(video.mimeType, video.name);
  if (type === 'webm') return 'webm';
  if (type === 'mov') return 'mov';
  if (type === 'mkv') return 'mkv';
  if (type === 'm4v') return 'm4v';
  if (type === '3gp') return '3gp';
  return 'mp4';
}

function formatSeconds(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const total = Math.floor(value);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function BarButton({
  label,
  icon,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minWidth: 56,
        minHeight: 52,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        opacity: disabled ? 0.4 : pressed ? 0.65 : 1,
      })}
    >
      {icon}
      <Text style={{ fontSize: 11, lineHeight: 14, fontFamily: fonts.medium, color: WHITE }}>{label}</Text>
    </Pressable>
  );
}

function VideoPlayer({
  video,
  onClose,
  onFailed,
  retryToken,
}: {
  video: VideoDescriptor;
  onClose: () => void;
  onFailed: (state: 'unplayable' | 'lost' | null) => void;
  retryToken: number;
}) {
  const { api, serverUrl, downloadArtifact, shareArtifact, openArtifact, refreshMediaJobs } = useApp();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const viewRef = useRef<VideoView | null>(null);
  const session = getSession();
  const preflightInput = useMemo(() => {
    if (urlHasKeyInAddress(video.url)) return null;
    return {
      baseUrl: serverUrl,
      token: session?.token ?? null,
      pathOrUrl: video.url,
      mimeType: video.mimeType,
      name: video.name,
    };
  }, [serverUrl, session?.token, video]);
  const [source, setSource] = useState<Extract<VideoPreflightResult, { ok: true }>['source'] | null>(null);
  const [preflightFailure, setPreflightFailure] = useState<VideoPreflightFailure | null>(null);
  const [preflightDone, setPreflightDone] = useState(false);

  // Check every redirect hop before the player sees the address and the key.
  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setPreflightFailure(null);
    setPreflightDone(false);
    if (!preflightInput) {
      setPreflightFailure('address');
      setPreflightDone(true);
      return undefined;
    }
    void preflightVideoSource({
      ...preflightInput,
      fetchImpl: (url, init) => expoFetch(url, init),
    })
      .then((result) => {
        if (cancelled) return;
        setPreflightDone(true);
        if (result.ok) setSource(result.source);
        else setPreflightFailure(result.reason);
      })
      .catch(() => {
        if (cancelled) return;
        setPreflightDone(true);
        setPreflightFailure('network');
      });
    return () => {
      cancelled = true;
    };
  }, [preflightInput]);
  const playerSource = useMemo(
    () => (source ? { uri: source.uri, headers: source.headers, contentType: 'progressive' as const } : null),
    [source],
  );

  const initialStop = useRef(getResumePosition(`${video.id}:${retryToken}`) || getResumePosition(video.id)).current;
  const initialStopRef = useRef(initialStop);
  const [floatToken] = useState(retryToken);
  const resumeKey = floatToken === 0 ? video.id : `${video.id}#${floatToken}`;

  const player = useVideoPlayer(null, (instance) => {
    instance.loop = false;
    instance.staysActiveInBackground = false;
    instance.timeUpdateEventInterval = 0.25;
    instance.muted = false;
  });

  useEffect(() => {
    if (!playerSource) return;
    try {
      player.replace(playerSource);
      const start = initialStopRef.current;
      if (start > 0) player.currentTime = start;
    } catch {
      // The error overlay explains what to do.
    }
  }, [playerSource, player]);

  const [playing, setPlaying] = useState(false);
  const [bars, setBars] = useState(true);
  const [current, setCurrent] = useState(initialStop);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [ended, setEnded] = useState(false);
  const [sheet, setSheet] = useState<'more' | 'details' | null>(null);
  const [busyAction, setBusyAction] = useState<'save' | 'share' | 'open' | null>(null);
  const [seekHint, setSeekHint] = useState<string | null>(null);
  const [barWidth, setBarWidth] = useState(0);
  const [barsNonce, setBarsNonce] = useState(0);
  const [errorSentence, setErrorSentence] = useState<string | null>(null);
  const [saveProgress, setSaveProgress] = useState<{ done: number; total: number | null } | null>(null);
  const everReady = useRef(false);
  const currentRef = useRef(current);
  currentRef.current = current;
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const barWidthRef = useRef(barWidth);
  barWidthRef.current = barWidth;
  const barsRef = useRef(bars);
  barsRef.current = bars;
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTap = useRef<{ at: number; x: number }>({ at: 0, x: 0 });
  const seekHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const preflightText = preflightFailure
    ? preflightFailure === 'address'
      ? 'This video is not on your server.'
      : videoErrorSentence(preflightFailure)
    : null;
  const displayError = errorSentence ?? preflightText;
  const hadError = displayError !== null;

  useEffect(
    () => () => {
      mounted.current = false;
      if (tapTimer.current) clearTimeout(tapTimer.current);
      if (seekHintTimer.current) clearTimeout(seekHintTimer.current);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      try {
        player.pause();
      } catch {
        // The player may already be released.
      }
      setResumePosition(video.id, currentRef.current);
      setResumePosition(resumeKey, currentRef.current);
    },
    [player, video.id, resumeKey],
  );

  // Phone calls and other apps: pause when the app leaves the front.
  useEffect(() => {
    const subscription = RNAppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        try {
          player.pause();
        } catch {
          // Already paused.
        }
        setResumePosition(video.id, currentRef.current);
      }
    });
    return () => subscription.remove();
  }, [player, video.id]);

  // Keep the audio mode for this screen and put it back when the screen closes.
  useEffect(() => {
    const previous = currentAudioMode();
    void applyAudioMode({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: 'doNotMix',
    }).catch(() => undefined);
    const noisy = DeviceEventEmitter.addListener('myagent:audioBecomingNoisy', () => {
      try {
        player.pause();
      } catch {
        // Already paused.
      }
      setResumePosition(video.id, currentRef.current);
    });
    return () => {
      noisy.remove();
      void applyAudioMode(previous).catch(() => undefined);
    };
  }, [player, video.id]);

  useEventListener(player, 'statusChange', ({ status, error }) => {
    if (!mounted.current) return;
    if (status === 'readyToPlay') {
      everReady.current = true;
      setErrorSentence(null);
      setDuration(Number.isFinite(player.duration) ? player.duration : 0);
      onFailed(null);
      return;
    }
    if (status === 'error') {
      const message = (error as { message?: string } | undefined)?.message ?? '';
      const kind = videoErrorKind(message);
      setErrorSentence(videoErrorSentence(kind));
      if (everReady.current) onFailed('lost');
      else onFailed('unplayable');
      setBars(true);
      setPlaying(false);
    }
  });

  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (!mounted.current) return;
    setPlaying(isPlaying);
    if (isPlaying) {
      setEnded(false);
      setBars(true);
    } else {
      setResumePosition(video.id, currentRef.current);
    }
  });

  useEventListener(player, 'timeUpdate', () => {
    if (!mounted.current) return;
    const at = Number.isFinite(player.currentTime) ? player.currentTime : 0;
    setCurrent(at);
    if (Number.isFinite(player.duration) && player.duration > 0) setDuration(player.duration);
    setResumePosition(video.id, at);
    setResumePosition(resumeKey, at);
  });

  useEventListener(player, 'playToEnd', () => {
    if (!mounted.current) return;
    setEnded(true);
    setPlaying(false);
    setBars(true);
    setResumePosition(video.id, 0);
    setResumePosition(resumeKey, 0);
  });

  // Bars go after 3 seconds while playing. Pressing a button keeps them for another 3 seconds.
  useEffect(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (!playing || !bars) return undefined;
    hideTimer.current = setTimeout(() => {
      if (mounted.current && barsRef.current) setBars(false);
    }, 3000);
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [playing, bars, barsNonce]);

  const keepBars = () => {
    setBars(true);
    setBarsNonce((value) => value + 1);
  };

  const showHint = (text: string) => {
    setSeekHint(text);
    if (seekHintTimer.current) clearTimeout(seekHintTimer.current);
    seekHintTimer.current = setTimeout(() => {
      if (mounted.current) setSeekHint(null);
    }, 900);
  };

  const jump = (delta: number) => {
    const next = seekBy(currentRef.current, delta, durationRef.current);
    try {
      player.currentTime = next;
    } catch {
      // Not ready yet.
    }
    setCurrent(next);
    setResumePosition(video.id, next);
    showHint(delta > 0 ? '+10 s' : '−10 s');
  };

  const togglePlay = () => {
    keepBars();
    if (hadError || !source) return;
    try {
      if (ended) {
        player.currentTime = 0;
        setEnded(false);
        player.play();
      } else if (playing) {
        player.pause();
      } else {
        player.play();
      }
    } catch {
      // The player is not ready; the error state shows what to do.
    }
  };

  const handleTap = (x: number, y: number) => {
    void y;
    const now = Date.now();
    const isDouble = now - lastTap.current.at < 320 && Math.abs(x - lastTap.current.x) < 90;
    if (isDouble) {
      if (tapTimer.current) clearTimeout(tapTimer.current);
      lastTap.current = { at: 0, x: 0 };
      jump(x < window.width / 2 ? -10 : 10);
      return;
    }
    lastTap.current = { at: now, x };
    if (tapTimer.current) clearTimeout(tapTimer.current);
    tapTimer.current = setTimeout(() => {
      if (!mounted.current) return;
      setBars((value) => !value);
    }, 280);
  };

  const seekToX = (x: number) => {
    const width = barWidthRef.current;
    const total = durationRef.current;
    if (!(width > 0) || !(total > 0)) return;
    const ratio = Math.min(1, Math.max(0, x / width));
    const next = ratio * total;
    try {
      player.currentTime = next;
    } catch {
      // Not ready.
    }
    setCurrent(next);
    setResumePosition(video.id, next);
  };

  const barPan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (event) => {
        keepBars();
        seekToX(event.nativeEvent.locationX);
      },
      onPanResponderMove: (event) => {
        seekToX(event.nativeEvent.locationX);
      },
    }),
  ).current;

  const handleSave = async () => {
    if (busyAction) return;
    keepBars();
    setBusyAction('save');
    setSaveProgress({ done: 0, total: null });
    try {
      const permission = await MediaLibrary.requestPermissionsAsync(true);
      if (!permission.granted) {
        alert('Could not save the video', 'Allow photos access in Android settings to save videos.');
        return;
      }
      const file = await downloadArtifact(artifactForVideo(video), (doneBytes, totalBytes) => {
        if (mounted.current) setSaveProgress({ done: doneBytes, total: totalBytes });
      });
      const album = await MediaLibrary.Album.get('My Agent');
      const takenNames = new Set<string>();
      if (album) {
        try {
          const assets = await album.getAssets();
          for (const asset of assets) {
            try {
              takenNames.add((await asset.getFilename()).toLowerCase());
            } catch {
              // Ignore one unreadable name.
            }
          }
        } catch {
          // Continue with a clean name.
        }
      }
      const fileName = galleryFileName(video.name, extensionFor(video), (candidate) => takenNames.has(candidate.toLowerCase()));
      const saveDirectory = new Directory(Paths.cache, 'myagent-save');
      saveDirectory.create({ intermediates: true, idempotent: true });
      const temporary = new File(saveDirectory, fileName);
      const original = new File(file.uri);
      await original.copy(temporary, { overwrite: true });
      try {
        if (album) await MediaLibrary.Asset.create(temporary.uri, album);
        else await MediaLibrary.Album.create('My Agent', [temporary.uri]);
      } finally {
        try {
          if (temporary.exists) temporary.delete();
        } catch {
          // Harmless leftover.
        }
      }
      toast('Saved to your gallery.');
    } catch (caught) {
      alert('Could not save the video', caught instanceof Error ? caught.message : 'The video could not be saved. Try again.');
    } finally {
      if (mounted.current) {
        setSaveProgress(null);
        setBusyAction(null);
      }
    }
  };

  const handleShare = async () => {
    if (busyAction) return;
    keepBars();
    setBusyAction('share');
    try {
      await shareArtifact(artifactForVideo(video));
    } catch (caught) {
      alert('Could not share the video', caught instanceof Error ? caught.message : 'The video could not be shared. Try again.');
    } finally {
      if (mounted.current) setBusyAction(null);
    }
  };

  const handleOpenExternal = async () => {
    if (busyAction) return;
    keepBars();
    setSheet(null);
    setBusyAction('open');
    try {
      await openArtifact(artifactForVideo(video));
    } catch (caught) {
      alert('Could not open the video in another app', caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      if (mounted.current) setBusyAction(null);
    }
  };

  const fullscreen = async () => {
    keepBars();
    try {
      await ScreenOrientation.unlockAsync();
    } catch {
      // Orientation stays as it is.
    }
    try {
      await viewRef.current?.enterFullscreen();
    } catch {
      // The phone does not offer fullscreen here.
    }
  };

  const pip = async () => {
    keepBars();
    try {
      await viewRef.current?.startPictureInPicture();
    } catch {
      alert('Picture in picture is not available now', 'This phone cannot show the video in a small window right now.');
    }
  };

  const pipSupported = useMemo(() => {
    try {
      return isPictureInPictureSupported();
    } catch {
      return false;
    }
  }, []);

  const progress = duration > 0 ? Math.min(1, Math.max(0, current / duration)) : 0;
  const topInset = Math.max(insets.top, 8);
  const bottomInset = Math.max(insets.bottom, 8);
  const typeLabel = (video.mimeType ?? videoMimeFromName(video.name) ?? 'video').split(';')[0] ?? 'video';

  if (!preflightDone) {
    return (
      <View style={{ flex: 1, backgroundColor: BLACK, alignItems: 'center', justifyContent: 'center', padding: spacing.lg, gap: spacing.md }}>
        <ActivityIndicator color={WHITE} />
        <Pressable accessibilityRole="button" onPress={onClose} style={{ minHeight: 48, justifyContent: 'center' }}>
          <Text style={{ fontSize: 16, fontFamily: fonts.medium, color: WHITE }}>Close</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: BLACK }}>
      <VideoView
        ref={viewRef}
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        nativeControls={false}
        fullscreenOptions={{ enable: true }}
        allowsPictureInPicture={pipSupported}
        onFullscreenExit={() => {
          void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
        }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={bars ? 'Hide controls' : 'Show controls'}
        onPress={(event) => handleTap(event.nativeEvent.locationX, event.nativeEvent.locationY)}
        style={StyleSheet.absoluteFill}
      />

      {seekHint ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: '48%', alignSelf: 'center', backgroundColor: CONTROLS, borderRadius: radii.pill, paddingHorizontal: spacing.lg, paddingVertical: spacing.xs }}>
          <Text style={{ fontSize: 15, fontFamily: fonts.semibold, color: WHITE }}>{seekHint}</Text>
        </View>
      ) : null}

      {hadError ? (
        <View style={{ position: 'absolute', left: spacing.lg, right: spacing.lg, top: '40%', alignItems: 'center', gap: spacing.md }}>
          <View style={{ backgroundColor: CONTROLS, borderRadius: radii.card, padding: spacing.lg, gap: spacing.md, alignItems: 'center' }}>
            <Text style={{ fontSize: 16, lineHeight: 23, fontFamily: fonts.medium, color: WHITE, textAlign: 'center' }}>
              {displayError}
            </Text>
            {preflightFailure === 'address' ? (
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={{ minHeight: 48, paddingHorizontal: spacing.lg, borderRadius: radii.card, backgroundColor: WHITE, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 15, fontFamily: fonts.semibold, color: BLACK }}>Close</Text>
              </Pressable>
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void handleOpenExternal()}
                  disabled={busyAction !== null}
                  style={{ minHeight: 48, paddingHorizontal: spacing.lg, borderRadius: radii.card, backgroundColor: WHITE, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Text style={{ fontSize: 15, fontFamily: fonts.semibold, color: BLACK }}>Open in another app</Text>
                </Pressable>
                {busyAction === 'open' ? <ActivityIndicator color={WHITE} /> : null}
              </>
            )}
          </View>
        </View>
      ) : null}

      {!playing && !ended && !hadError && source && bars ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Play"
          onPress={togglePlay}
          style={{ position: 'absolute', alignSelf: 'center', top: '44%', width: 72, height: 72, borderRadius: 36, backgroundColor: CONTROLS, alignItems: 'center', justifyContent: 'center' }}
        >
          <Play size={34} color={WHITE} strokeWidth={1.75} fill={WHITE} />
        </Pressable>
      ) : null}

      {bars ? (
        <>
          <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: 0, paddingTop: topInset, backgroundColor: CONTROLS }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.xs, minHeight: 52 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Go back"
                onPress={() => {
                  keepBars();
                  onClose();
                }}
                style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
              >
                <ArrowLeft size={24} color={WHITE} strokeWidth={1.75} />
              </Pressable>
              <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, lineHeight: 22, fontFamily: fonts.medium, color: WHITE }}>
                {video.name}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="More"
                onPress={() => {
                  keepBars();
                  setSheet('more');
                }}
                style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
              >
                <Ellipsis size={24} color={WHITE} strokeWidth={1.75} />
              </Pressable>
            </View>
          </View>

          <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: bottomInset, backgroundColor: CONTROLS }}>
            <View style={{ paddingHorizontal: spacing.lg, gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={playing ? 'Pause' : ended ? 'Play from the start' : 'Play'}
                  onPress={togglePlay}
                  style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
                >
                  {playing ? <Pause size={26} color={WHITE} strokeWidth={1.75} fill={WHITE} /> : <Play size={26} color={WHITE} strokeWidth={1.75} fill={WHITE} />}
                </Pressable>
                <Text style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.medium, color: WHITE }}>
                  {formatMilliseconds(current * 1000)} / {formatMilliseconds(duration * 1000)}
                </Text>
              </View>
              <View
                accessibilityRole="adjustable"
                accessibilityLabel="Time"
                accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(current), text: `${formatSeconds(current)} of ${formatSeconds(duration)}` }}
                onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
                hitSlop={{ top: 14, bottom: 14, left: 8, right: 8 }}
                style={{ height: 28, justifyContent: 'center' }}
                {...barPan.panHandlers}
              >
                <View style={{ height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.3)' }}>
                  <View style={{ height: 4, borderRadius: 2, backgroundColor: WHITE, width: `${progress * 100}%` }} />
                </View>
                <View
                  pointerEvents="none"
                  style={{ position: 'absolute', left: `${progress * 100}%`, width: 14, height: 14, borderRadius: 7, backgroundColor: WHITE, marginLeft: -7 }}
                />
              </View>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 4 }}>
              <BarButton
                label={speed === 1 ? 'Speed' : `${speed}x`}
                icon={<Text style={{ fontSize: 15, fontFamily: fonts.semibold, color: WHITE }}>{speed}x</Text>}
                accessibilityLabel={`Speed ${speed}x. Change speed`}
                onPress={() => {
                  keepBars();
                  const next = nextPlaybackSpeed(speed, 1);
                  try {
                    player.playbackRate = next;
                  } catch {
                    // Keep the shown speed.
                  }
                  setSpeed(next);
                  showHint(`Speed ${next}x`);
                }}
              />
              <BarButton
                label={muted ? 'Sound off' : 'Sound on'}
                icon={muted ? <VolumeX size={22} color={WHITE} strokeWidth={1.75} /> : <Volume2 size={22} color={WHITE} strokeWidth={1.75} />}
                accessibilityLabel={muted ? 'Sound off. Turn sound on' : 'Sound on. Turn sound off'}
                onPress={() => {
                  keepBars();
                  try {
                    player.muted = !muted;
                    setMuted(!muted);
                  } catch {
                    // The player is not ready yet.
                  }
                }}
              />
              <BarButton
                label="Full screen"
                icon={<RotateCcw size={22} color={WHITE} strokeWidth={1.75} />}
                accessibilityLabel="Full screen"
                onPress={() => void fullscreen()}
              />
              {pipSupported ? (
                <BarButton
                  label="Small window"
                  icon={<Info size={22} color={WHITE} strokeWidth={1.75} />}
                  accessibilityLabel="Picture in picture"
                  onPress={() => void pip()}
                />
              ) : null}
              <BarButton label="Save" icon={<Download size={22} color={WHITE} strokeWidth={1.75} />} accessibilityLabel="Save to gallery" disabled={busyAction !== null} onPress={() => void handleSave()} />
              <BarButton label="Share" icon={<Share2 size={22} color={WHITE} strokeWidth={1.75} />} accessibilityLabel="Share video" disabled={busyAction !== null} onPress={() => void handleShare()} />
            </View>
            {busyAction === 'save' ? (
              <View style={{ alignItems: 'center', justifyContent: 'center', gap: spacing.xs, paddingVertical: 4 }}>
                {saveProgress && saveProgress.total ? (
                  <>
                    <Text style={{ fontSize: 12, fontFamily: fonts.medium, color: WHITE }}>
                      Saving the video… {saveProgressText(saveProgress.done, saveProgress.total) ?? ''}
                    </Text>
                    <View style={{ alignSelf: 'stretch', height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.3)' }}>
                      <View
                        style={{
                          height: 4,
                          borderRadius: 2,
                          backgroundColor: WHITE,
                          width: `${Math.min(100, Math.max(0, Math.floor((saveProgress.done / saveProgress.total) * 100)))}%`,
                        }}
                      />
                    </View>
                  </>
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm }}>
                    <ActivityIndicator size="small" color={WHITE} />
                    <Text style={{ fontSize: 12, fontFamily: fonts.medium, color: WHITE }}>Saving the video…</Text>
                  </View>
                )}
              </View>
            ) : null}
          </View>
        </>
      ) : null}

      {sheet ? (
        <View style={StyleSheet.absoluteFill}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={() => setSheet(null)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' }} />
          <View style={{ backgroundColor: '#171916', borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card, borderTopWidth: hairline, borderColor: 'rgba(255,255,255,0.14)', paddingBottom: bottomInset + spacing.md, paddingTop: spacing.sm, paddingHorizontal: spacing.lg, maxHeight: '75%' }}>
            {sheet === 'more' ? (
              <>
                <Text style={{ fontSize: 17, lineHeight: 24, fontFamily: fonts.semibold, color: WHITE, paddingBottom: 6 }}>More</Text>
                <SheetRow label="Open in another app" icon={<ExternalLink size={22} color={WHITE} strokeWidth={1.75} />} onPress={() => void handleOpenExternal()} disabled={busyAction !== null} />
                <SheetRow label="Details" icon={<Info size={22} color={WHITE} strokeWidth={1.75} />} onPress={() => setSheet('details')} />
                {video.media ? (
                  <SheetRow
                    label="Delete"
                    onPress={() => {
                      const media = video.media;
                      if (!media) return;
                      setSheet(null);
                      alert('Delete this video?', 'It is deleted on your PC too.', [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Delete',
                          style: 'destructive',
                          onPress: () => {
                            void api
                              .deleteMediaItem(media.fileId)
                              .then(() => {
                                void refreshMediaJobs();
                                goBackSafe();
                              })
                              .catch((caught: unknown) => {
                                alert('Could not delete the video', caught instanceof Error ? caught.message : 'Try again.');
                              });
                          },
                        },
                      ]);
                    }}
                  />
                ) : null}
                <SheetRow label="Close" onPress={() => setSheet(null)} />
              </>
            ) : (
              <>
                <Text style={{ fontSize: 17, lineHeight: 24, fontFamily: fonts.semibold, color: WHITE, paddingBottom: 6 }}>Details</Text>
                <ScrollView style={{ maxHeight: 400 }}>
                  <DetailRow label="Name" value={video.name} />
                  <DetailRow label="Type" value={typeLabel} />
                  {video.size ? <DetailRow label="File size" value={formatBytes(video.size)} /> : null}
                  {duration > 0 ? <DetailRow label="Length" value={formatSeconds(duration)} /> : null}
                  {video.createdAt ? <DetailRow label="Date" value={formatDateTime(video.createdAt)} /> : null}
                  <DetailRow label="From" value={video.origin} />
                  {video.media ? (
                    <>
                      <DetailRow label="Wish" value={video.media.prompt} />
                      <DetailRow label="Model" value={video.media.model} />
                      {typeof video.media.costUsd === 'number' ? <DetailRow label="Cost" value={`about ${video.media.costUsd.toFixed(2)} USD`} /> : null}
                    </>
                  ) : null}
                </ScrollView>
                <SheetRow label="Close" onPress={() => setSheet(null)} />
              </>
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}


function SheetRow({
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
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        minHeight: 52,
        borderTopWidth: hairline,
        borderColor: 'rgba(255,255,255,0.14)',
        opacity: disabled ? 0.45 : pressed ? 0.65 : 1,
      })}
    >
      {icon}
      <Text style={{ fontSize: 16, lineHeight: 22, fontFamily: fonts.medium, color: WHITE }}>{label}</Text>
    </Pressable>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  const direction = directionStyle(value);
  return (
    <View style={{ flexDirection: 'row', gap: spacing.md, paddingVertical: 6, borderBottomWidth: hairline, borderColor: 'rgba(255,255,255,0.1)' }}>
      <Text style={{ fontSize: 13, lineHeight: 19, fontFamily: fonts.medium, color: WHITE_SOFT, width: 92 }}>{label}</Text>
      <Text
        selectable
        style={{
          fontSize: 14,
          lineHeight: 20,
          fontFamily: isPersianText(value) ? fonts.persian : fonts.body,
          writingDirection: direction.writingDirection,
          textAlign: direction.textAlign,
          color: WHITE,
          flex: 1,
        }}
      >
        {value}
      </Text>
    </View>
  );
}

function VideoScreenContent() {
  const params = useLocalSearchParams<{ row?: string; id?: string }>();
  const rowId = typeof params.row === 'string' ? params.row : null;
  const videoId = typeof params.id === 'string' ? params.id : null;
  const row = useMemo(() => getVideoRow(rowId), [rowId]);
  const videos = row?.videos ?? [];
  const [index, setIndex] = useState(() => Math.max(0, videos.findIndex((entry) => entry.id === videoId)));
  const [retryToken, setRetryToken] = useState(0);
  const [failure, setFailure] = useState<'unplayable' | 'lost' | null>(null);
  const video = videos[index];

  useEffect(() => {
    setViewerOpen(true);
    void ScreenOrientation.unlockAsync().catch(() => undefined);
    return () => {
      setViewerOpen(false);
      void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
    };
  }, []);

  // Leaving the screen stops the video; going back goes to the previous screen.
  const onClose = useCallback(() => {
    goBackSafe();
  }, []);

  if (!video) {
    return (
      <View style={{ flex: 1, backgroundColor: BLACK, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg }}>
        <Text style={{ fontSize: 16, lineHeight: 23, fontFamily: fonts.medium, color: WHITE, textAlign: 'center' }}>
          This video is no longer open. Go back and open it again.
        </Text>
        <Pressable accessibilityRole="button" onPress={onClose} style={{ minHeight: 48, paddingHorizontal: spacing.lg, justifyContent: 'center', borderRadius: radii.card, backgroundColor: WHITE }}>
          <Text style={{ fontSize: 15, fontFamily: fonts.semibold, color: BLACK }}>Go back</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: BLACK }}>
      <Stack.Screen options={{ headerShown: false, animation: 'fade' }} />
      <VideoPlayer
        key={`${video.id}:${retryToken}`}
        video={video}
        onClose={onClose}
        onFailed={setFailure}
        retryToken={retryToken}
      />
      {failure === 'lost' ? (
        <View style={{ position: 'absolute', left: spacing.lg, right: spacing.lg, bottom: 140, alignItems: 'center' }}>
          <View style={{ backgroundColor: CONTROLS, borderRadius: radii.card, padding: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap', justifyContent: 'center' }}>
            <Text style={{ fontSize: 15, fontFamily: fonts.medium, color: WHITE }}>The connection was lost.</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setFailure(null);
                setRetryToken((value) => value + 1);
              }}
              style={{ minHeight: 48, paddingHorizontal: spacing.lg, borderRadius: radii.card, backgroundColor: WHITE, justifyContent: 'center' }}
            >
              <Text style={{ fontSize: 15, fontFamily: fonts.semibold, color: BLACK }}>Try again</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export default function VideoScreen() {
  return (
    <RequireSession>
      <VideoScreenContent />
    </RequireSession>
  );
}
