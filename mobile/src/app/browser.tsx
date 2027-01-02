// The agent's browser (TASK-18C B): a full page with a read-only address (host
// in bold), the live picture of the browser, one state line, the round bar
// button target, and the owner's control (tap, drag scroll, two-finger zoom,
// text and keys). Typed text stays in this component only and goes to the page
// input endpoint; it is never written to a draft, a store, the log or the chat.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState as RNAppState,
  Image,
  NativeModules,
  PanResponder,
  Pressable,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Lock, Monitor } from 'lucide-react-native';

import { RequireSession } from '../components/TabScreen';
import { KeyboardAvoider } from '../components/Keyboard';
import { Button, ScreenHeader, goBackSafe } from '../components/ui';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget } from '../theme/tokens';
import * as tokens from '../theme/tokens';
import { ApiError } from '../api/client';
import { bytesToBase64 } from '../lib/my-apps-api';
import { uuidv4 } from '../lib/ids';
import {
  BROWSER_IDLE_POLL_MS,
  BROWSER_INPUT_BATCH,
  BROWSER_TICK_TIMEOUT_MS,
  BrowserFrameParser,
  browserAddress,
  browserDragScroll,
  browserFailureMessage,
  browserFrameMime,
  browserKeyInput,
  browserMoveInput,
  browserPictureRect,
  browserPinchZoom,
  browserPresence,
  browserReconnectDelay,
  browserScreenStep,
  browserScrollInput,
  browserStateLine,
  browserTapInputs,
  browserTextInputs,
  browserUnavailable,
  openBrowserHandoff,
  touchDistance,
  touchToPagePoint,
  type BrowserHandoffInput,
  type BrowserPoint,
  type BrowserScreenEvent,
  type BrowserScreenStepResult,
} from '../lib/browser';
import type { CurrentBrowser } from '../api/types';

const TAP_SLOP = 8;

/** Set FLAG_SECURE while the owner has control, so no screenshot or preview can show the page. */
function setSecureFlag(secure: boolean): void {
  try {
    const module = NativeModules.BrowserSecure as { setSecure?: (value: boolean) => void } | undefined;
    module?.setSecure?.(secure);
  } catch {
    // The secure flag is a best effort; control still works if the module is absent.
  }
}

function failureWords(caught: unknown): string {
  if (caught instanceof ApiError) {
    return browserFailureMessage({
      status: caught.status,
      notReachable: caught.kind === 'not_reachable',
      serverText: caught.message,
    });
  }
  return browserFailureMessage({});
}

export default function BrowserScreen() {
  return (
    <RequireSession>
      <BrowserContent />
    </RequireSession>
  );
}

function BrowserContent() {
  const { colors } = useTheme();
  const { appState, api, online, refreshNow } = useApp();
  const [focused, setFocused] = useState(true);
  const [appActive, setAppActive] = useState(() => RNAppState.currentState === 'active');

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const subscription = RNAppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
    });
    return () => subscription.remove();
  }, []);
  const active = focused && appActive;

  // --- Open handoff and current browser ------------------------------------
  const openHandoff = useMemo(
    () => openBrowserHandoff(appState?.turns ?? []),
    [appState?.turns],
  );
  const [endedTurnId, setEndedTurnId] = useState<string | null>(null);
  const handoff = openHandoff && openHandoff.turnId !== endedTurnId ? openHandoff : null;
  const handoffTurnId = handoff?.turnId ?? null;
  const [currentBrowser, setCurrentBrowser] = useState<CurrentBrowser | null>(null);
  const currentBrowserRef = useRef<CurrentBrowser | null>(null);

  const [live, setLive] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [notShowing, setNotShowing] = useState(false);
  const [screenRetry, setScreenRetry] = useState(0);
  const screenMissesRef = useRef(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [returning, setReturning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [failures, setFailures] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [frameUri, setFrameUri] = useState<string | null>(null);
  const [origin, setOrigin] = useState<string | null>(null);

  const [control, setControl] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [doneTurnId, setDoneTurnId] = useState<string | null>(null);
  const [savableHost, setSavableHost] = useState<string | null>(null);
  const [savedLogin, setSavedLogin] = useState(false);
  const [savingLogin, setSavingLogin] = useState(false);

  // A new handoff after a finished one shows the page again.
  useEffect(() => {
    if (openHandoff && endedTurnId && openHandoff.turnId !== endedTurnId) {
      setEndedTurnId(null);
    }
  }, [openHandoff, endedTurnId]);

  // --- Refs used inside effects and gesture callbacks -----------------------
  const controlRef = useRef(false);
  const liveRef = useRef(false);
  const connectingRef = useRef(false);
  const returningRef = useRef(false);
  const zoomRef = useRef(1);
  const turnIdRef = useRef<string | null>(null);
  const viewSizeRef = useRef({ width: 0, height: 0 });
  const imageSizeRef = useRef({ width: 0, height: 0 });
  const viewOffsetRef = useRef({ x: 0, y: 0 });
  const viewRef = useRef<React.ComponentRef<typeof View>>(null);
  const queueRef = useRef<BrowserHandoffInput[]>([]);
  const flushRef = useRef<Promise<void> | null>(null);
  controlRef.current = control;
  liveRef.current = live;
  connectingRef.current = connecting;
  returningRef.current = returning;
  zoomRef.current = zoom;
  turnIdRef.current = handoffTurnId;

  const measureView = useCallback(() => {
    viewRef.current?.measureInWindow((x, y) => {
      viewOffsetRef.current = { x, y };
    });
  }, []);

  // The picture size for touch mapping: read from the shown frame.
  useEffect(() => {
    if (!frameUri) return undefined;
    let cancelled = false;
    try {
      Image.getSize(
        frameUri,
        (width, height) => {
          if (cancelled || width <= 0 || height <= 0) return;
          imageSizeRef.current = { width, height };
        },
        () => undefined,
      );
    } catch {
      // The load callback of the Image still reports the size.
    }
    return () => {
      cancelled = true;
    };
  }, [frameUri]);

  // --- Input queue ---------------------------------------------------------
  const flushInputs = useCallback((): Promise<void> => {
    if (flushRef.current) return flushRef.current;
    flushRef.current = (async () => {
      while (queueRef.current.length > 0) {
        const turnId = turnIdRef.current;
        if (!turnId) {
          queueRef.current.length = 0;
          return;
        }
        const batch = queueRef.current.splice(0, BROWSER_INPUT_BATCH);
        try {
          await api.browserHandoffInputs(turnId, batch);
        } catch (caught) {
          queueRef.current.length = 0;
          if (caught instanceof ApiError && caught.status === 423) {
            setControl(false);
            setLive(false);
            setFrameUri(null);
            setError(browserFailureMessage({ status: 423 }));
            void refreshNow();
          } else {
            setError(failureWords(caught));
          }
          return;
        }
      }
    })().finally(() => {
      flushRef.current = null;
    });
    return flushRef.current;
  }, [api, refreshNow]);

  const queueInputs = useCallback(
    (inputs: BrowserHandoffInput[]) => {
      if (!controlRef.current || !liveRef.current || returningRef.current || !turnIdRef.current) return;
      queueRef.current.push(...inputs);
      void flushInputs();
    },
    [flushInputs],
  );

  const pointAt = useCallback((pageX: number, pageY: number, clamp: boolean): BrowserPoint | null => {
    const size = viewSizeRef.current;
    const image = imageSizeRef.current;
    const offset = viewOffsetRef.current;
    return touchToPagePoint({
      imageWidth: image.width,
      imageHeight: image.height,
      viewWidth: size.width,
      viewHeight: size.height,
      zoom: zoomRef.current,
      rotation: 0,
      touchX: pageX - offset.x,
      touchY: pageY - offset.y,
      clamp,
    });
  }, []);

  // --- Live stream of an open handoff --------------------------------------
  useEffect(() => {
    if (!handoffTurnId || !active) return undefined;
    let stopped = false;
    let failureCount = failures;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const viewId = uuidv4();
    setConnecting(!live);
    setError(null);
    const retryLater = () => {
      if (stopped) return;
      failureCount += 1;
      setFailures(failureCount);
      setLive(false);
      setConnecting(false);
      setReconnecting(false);
      if (browserUnavailable(failureCount)) return;
      setReconnecting(true);
      retryTimer = setTimeout(() => {
        if (!stopped) setAttempt((value) => value + 1);
      }, browserReconnectDelay(failureCount - 1));
    };
    void (async () => {
      try {
        const response = await api.openBrowserHandoffStream(handoffTurnId, viewId, controller.signal);
        const body = response.body;
        if (!body) throw new ApiError('http', 'The browser view could not connect.');
        const reader = body.getReader();
        const parser = new BrowserFrameParser();
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          if (stopped || controller.signal.aborted) return;
          if (!next.value || next.value.length === 0) continue;
          const frames = parser.push(next.value);
          for (const frame of frames) {
            if (stopped || controller.signal.aborted) return;
            setFrameUri(`data:${browserFrameMime(frame)};base64,${bytesToBase64(frame)}`);
            setLive(true);
            setConnecting(false);
            setReconnecting(false);
            setFailures(0);
            setError(null);
            failureCount = 0;
            void api
              .ackBrowserHandoffFrame(handoffTurnId, viewId, controller.signal)
              .then((answer) => {
                if (!stopped && answer.origin) setOrigin(answer.origin);
              })
              .catch(() => undefined);
          }
        }
        if (stopped) return;
        retryLater();
      } catch (caught) {
        if (stopped || controller.signal.aborted) return;
        if (caught instanceof ApiError && (caught.status === 423 || caught.status === 404)) {
          setLive(false);
          setConnecting(false);
          setReconnecting(false);
          setFrameUri(null);
          if (caught.status === 423) {
            setError(browserFailureMessage({ status: 423 }));
            void refreshNow();
          } else {
            setError(browserFailureMessage({ status: 404 }));
          }
          return;
        }
        if (!(caught instanceof Error && caught.name === 'AbortError')) {
          setError(failureWords(caught));
        }
        retryLater();
      }
    })();
    return () => {
      stopped = true;
      controller.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
    // `failures` is only read at the start of a new try.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, handoffTurnId, active, attempt, refreshNow]);

  // --- The single screen picture when no handoff is open -------------------
  useEffect(() => {
    if (handoffTurnId || !active) return undefined;
    let stopped = false;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unmount = new AbortController();
    screenMissesRef.current = 0;
    setConnecting(true);
    setNotShowing(false);
    setError(null);

    const applyScreen = (event: BrowserScreenEvent, present: boolean): BrowserScreenStepResult => {
      const result = browserScreenStep({
        present,
        connecting: connectingRef.current,
        live: liveRef.current,
        screenMisses: screenMissesRef.current,
        event,
      });
      screenMissesRef.current = result.screenMisses;
      setLive(result.live);
      setConnecting(result.connecting);
      setNotShowing(result.idle);
      return result;
    };

    const tick = async () => {
      if (stopped || busy) return;
      busy = true;
      const tickAbort = new AbortController();
      let timedOut = false;
      const onUnmount = () => tickAbort.abort();
      unmount.signal.addEventListener('abort', onUnmount);
      const timeout = setTimeout(() => {
        timedOut = true;
        tickAbort.abort();
      }, BROWSER_TICK_TIMEOUT_MS);
      let delay = 1000;
      try {
        let present = currentBrowserRef.current !== null;
        try {
          const answer = await api.getCurrentBrowser(tickAbort.signal);
          if (stopped) return;
          present = answer.currentBrowser != null;
          currentBrowserRef.current = answer.currentBrowser ?? null;
          setCurrentBrowser(answer.currentBrowser ?? null);
        } catch (caught) {
          if (stopped) return;
          if (timedOut) {
            // The PC did not answer in time: count it as a screen miss.
            const result = applyScreen('timeout', present);
            delay = result.idle ? BROWSER_IDLE_POLL_MS : 1000;
            if (result.idle) setError(null);
            return;
          }
          if (caught instanceof ApiError && caught.status === 404) {
            present = false;
            currentBrowserRef.current = null;
            setCurrentBrowser(null);
            setLive(false);
            setConnecting(false);
            setNotShowing(false);
            setFrameUri(null);
            screenMissesRef.current = 0;
            setError(browserFailureMessage({ status: 404 }));
            delay = 4000;
            return;
          }
          // Keep the last presence; the screen call below reports the same network fault.
        }
        try {
          const screen = await api.getBrowserScreen(tickAbort.signal);
          if (stopped) return;
          setFrameUri(`data:${screen.type};base64,${screen.base64}`);
          const result = applyScreen('frame', present);
          delay = result.idle ? BROWSER_IDLE_POLL_MS : 1000;
          setReconnecting(false);
          setPaused(false);
          setError(null);
        } catch (caught) {
          if (stopped) return;
          if (timedOut || (caught instanceof ApiError && caught.status === 404)) {
            const result = applyScreen(timedOut ? 'timeout' : 'missing', present);
            setPaused(false);
            setReconnecting(false);
            setFrameUri(null);
            // After the wait, or at once with no browser open, stop saying
            // "Connecting…" and keep polling calmly for a page.
            if (result.idle) setError(null);
            delay = result.idle ? BROWSER_IDLE_POLL_MS : 1000;
          } else if (caught instanceof ApiError && caught.kind === 'not_reachable') {
            applyScreen('error', present);
            setReconnecting(true);
            setError(browserFailureMessage({ notReachable: true }));
          } else if (caught instanceof ApiError && caught.status === 423) {
            applyScreen('error', present);
            setPaused(true);
            setReconnecting(false);
            setFrameUri(null);
            setError(null);
          } else {
            applyScreen('error', present);
            setReconnecting(false);
            setError(failureWords(caught));
          }
        }
      } finally {
        clearTimeout(timeout);
        unmount.signal.removeEventListener('abort', onUnmount);
        if (!stopped) {
          busy = false;
          timer = setTimeout(() => void tick(), delay);
        }
      }
    };
    void tick();
    return () => {
      stopped = true;
      unmount.abort();
      if (timer) clearTimeout(timer);
    };
  }, [api, handoffTurnId, active, screenRetry]);

  // --- Leaving the page or the app closes the stream and clears control ----
  useEffect(() => {
    if (active) return undefined;
    setControl(false);
    setLive(false);
    setConnecting(false);
    setNotShowing(false);
    setReconnecting(false);
    setPaused(false);
    setFrameUri(null);
    setOrigin(null);
    setZoom(1);
    setKeyboardOpen(false);
    setTyped('');
    setSavableHost(null);
    setSavedLogin(false);
    setDoneTurnId(null);
    setFailures(0);
    screenMissesRef.current = 0;
    setError(null);
    queueRef.current.length = 0;
    return undefined;
  }, [active]);

  // --- Leave control: end the handoff, offer to save a login ---------------
  useEffect(() => {
    if (!control) {
      setKeyboardOpen(false);
      setTyped('');
    }
  }, [control]);

  // FLAG_SECURE while the owner has control of the page.
  useEffect(() => {
    const secure = control && active;
    setSecureFlag(secure);
    return () => setSecureFlag(false);
  }, [control, active]);

  // --- Touch gestures: tap = click, drag = scroll, two fingers = zoom ------
  const gesture = useRef({
    mode: 'idle' as 'idle' | 'drag' | 'pinch',
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
    startDistance: 1,
    startZoom: 1,
  });

  // --- Control actions -----------------------------------------------------
  const queueKey = useCallback(
    (key: string) => {
      const input = browserKeyInput(key);
      if (input) queueInputs([input]);
    },
    [queueInputs],
  );

  const sendTyped = useCallback(() => {
    if (!typed) return;
    queueInputs(browserTextInputs(typed));
    setTyped('');
  }, [queueInputs, typed]);

  const takeControl = useCallback(() => {
    if (!handoffTurnId || !liveRef.current) return;
    gesture.current.mode = 'idle';
    gesture.current.moved = false;
    setError(null);
    setControl(true);
    // The touch that takes control is not sent as a click.
  }, [handoffTurnId]);

  const finishControl = useCallback(async () => {
    const turnId = turnIdRef.current;
    if (!turnId || returningRef.current) return;
    returningRef.current = true;
    setReturning(true);
    setKeyboardOpen(false);
    setTyped('');
    setError(null);
    try {
      await flushInputs();
      if (queueRef.current.length > 0) {
        // Wait for the last batch that may have been queued during the flush.
        await flushInputs();
      }
      const answer = await api.finishBrowserHandoff(turnId);
      setEndedTurnId(turnId);
      setDoneTurnId(turnId);
      setSavableHost(answer.savableLogin?.host ?? null);
      setSavedLogin(false);
      setControl(false);
      setLive(false);
      setConnecting(false);
      setReconnecting(false);
      setFrameUri(null);
      setOrigin(null);
      setZoom(1);
      setFailures(0);
      setAttempt(0);
      void refreshNow();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 423) {
        setEndedTurnId(turnId);
        setControl(false);
        setLive(false);
        setFrameUri(null);
        void refreshNow();
      } else {
        setError(failureWords(caught));
      }
    } finally {
      returningRef.current = false;
      setReturning(false);
    }
  }, [api, flushInputs, refreshNow]);

  const saveLogin = useCallback(async () => {
    if (!doneTurnId || savingLogin) return;
    setSavingLogin(true);
    setError(null);
    try {
      await api.saveBrowserHandoffLogin(doneTurnId);
      setSavedLogin(true);
    } catch (caught) {
      setError(failureWords(caught));
    } finally {
      setSavingLogin(false);
    }
  }, [api, doneTurnId, savingLogin]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => controlRef.current,
        onMoveShouldSetPanResponder: () => controlRef.current,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (event: GestureResponderEvent) => {
          const touches = event.nativeEvent.touches;
          const state = gesture.current;
          state.moved = false;
          if (touches.length >= 2) {
            const a = touches[0]!;
            const b = touches[1]!;
            state.mode = 'pinch';
            state.startDistance = touchDistance({ x: a.pageX, y: a.pageY }, { x: b.pageX, y: b.pageY });
            state.startZoom = zoomRef.current;
            return;
          }
          const touch = touches[0];
          const pageX = touch?.pageX ?? event.nativeEvent.pageX;
          const pageY = touch?.pageY ?? event.nativeEvent.pageY;
          state.mode = 'drag';
          state.startX = pageX;
          state.startY = pageY;
          state.lastX = pageX;
          state.lastY = pageY;
        },
        onPanResponderMove: (event: GestureResponderEvent) => {
          const touches = event.nativeEvent.touches;
          const state = gesture.current;
          if (touches.length >= 2) {
            const a = touches[0]!;
            const b = touches[1]!;
            const distance = touchDistance({ x: a.pageX, y: a.pageY }, { x: b.pageX, y: b.pageY });
            if (state.mode !== 'pinch') {
              state.mode = 'pinch';
              state.moved = true;
              state.startDistance = distance;
              state.startZoom = zoomRef.current;
              return;
            }
            const nextZoom = browserPinchZoom({
              startZoom: state.startZoom,
              startDistance: state.startDistance,
              currentDistance: distance,
            });
            zoomRef.current = nextZoom;
            setZoom(nextZoom);
            return;
          }
          if (state.mode !== 'drag') return;
          const touch = touches[0];
          if (!touch) return;
          const totalX = touch.pageX - state.startX;
          const totalY = touch.pageY - state.startY;
          if (!state.moved && Math.hypot(totalX, totalY) > TAP_SLOP) state.moved = true;
          if (!state.moved) return;
          const deltaViewX = state.lastX - touch.pageX;
          const deltaViewY = state.lastY - touch.pageY;
          state.lastX = touch.pageX;
          state.lastY = touch.pageY;
          if (deltaViewX === 0 && deltaViewY === 0) return;
          const image = imageSizeRef.current;
          const size = viewSizeRef.current;
          const rect = browserPictureRect({
            imageWidth: image.width,
            imageHeight: image.height,
            viewWidth: size.width,
            viewHeight: size.height,
            zoom: zoomRef.current,
            rotation: 0,
          });
          if (!rect) return;
          const inputs: BrowserHandoffInput[] = [];
          const at = pointAt(touch.pageX, touch.pageY, false);
          if (at) inputs.push(browserMoveInput(at));
          const wheel = browserScrollInput(
            browserDragScroll({ deltaViewX, deltaViewY, scale: rect.scale, rotation: 0 }),
          );
          if (wheel) inputs.push(wheel);
          if (inputs.length > 0) queueInputs(inputs);
        },
        onPanResponderRelease: (event: GestureResponderEvent) => {
          const state = gesture.current;
          const tapped = state.mode === 'drag' && !state.moved;
          const touch = event.nativeEvent.changedTouches[0] ?? event.nativeEvent.touches[0];
          state.mode = 'idle';
          if (!tapped || !touch) return;
          const at = pointAt(touch.pageX, touch.pageY, false);
          if (!at) return;
          queueInputs(browserTapInputs(at));
        },
        onPanResponderTerminate: () => {
          gesture.current.mode = 'idle';
        },
      }),
    [pointAt, queueInputs],
  );

  // --- Words for the page --------------------------------------------------
  const activitySite = useMemo(() => {
    const items = appState?.activity ?? [];
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const site = items[index]?.site;
      if (site) return site;
    }
    return null;
  }, [appState?.activity]);

  const addressSource = origin ?? (handoffTurnId || currentBrowser ? activitySite : null);
  const address = browserAddress(addressSource);
  const unavailable = Boolean(handoffTurnId) && browserUnavailable(failures);
  const stateLine = browserStateLine({
    open: Boolean(handoffTurnId) || Boolean(currentBrowser) || live,
    control,
    live,
    connecting,
    returning,
    reconnecting,
    unavailable,
    paused,
    notShowing,
  });
  const presence = browserPresence({
    currentBrowser,
    turns: appState?.turns ?? [],
    tasks: appState?.tasks ?? [],
  });

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'left', 'right', 'bottom']}
    >
      <ScreenHeader title="Agent's browser" onBack={goBackSafe} />
      <KeyboardAvoider>
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.sm, gap: spacing.xs }}>
          <View
            accessible
            accessibilityRole="text"
            accessibilityLabel={address ? `Address: ${address.host}${address.rest}` : 'No address yet'}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.xs,
              minHeight: 40,
              paddingHorizontal: spacing.md,
              borderRadius: radii.input,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
            }}
          >
            {address?.secure ? (
              <Lock size={14} color={colors.inkMuted} strokeWidth={1.75} />
            ) : (
              <Monitor size={14} color={colors.inkMuted} strokeWidth={1.75} />
            )}
            {address ? (
              <Text numberOfLines={1} style={[{ ...tokens.type.secondary, color: colors.inkMuted }, { flex: 1 }]}>
                <Text style={{ fontFamily: fonts.semibold, color: colors.ink }}>{address.host}</Text>
                {address.rest}
              </Text>
            ) : (
              <Text numberOfLines={1} style={[{ ...tokens.type.secondary, color: colors.inkMuted }, { flex: 1 }]}>
                No address yet
              </Text>
            )}
          </View>
          <Text
            accessibilityLiveRegion="polite"
            numberOfLines={1}
            style={{
              ...tokens.type.secondary,
              fontFamily: fonts.medium,
              color: colors.ink,
              paddingVertical: spacing.xs,
            }}
          >
            {stateLine}
          </Text>
        </View>

        <View
          ref={viewRef}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            viewSizeRef.current = { width, height };
            measureView();
          }}
          style={{
            flex: 1,
            marginHorizontal: spacing.lg,
            borderRadius: radii.card,
            borderWidth: hairline,
            borderColor: colors.line,
            backgroundColor: '#101210',
            overflow: 'hidden',
          }}
          {...panResponder.panHandlers}
        >
          {frameUri ? (
            <Image
              source={{ uri: frameUri }}
              resizeMode="contain"
              accessibilityLabel="Live picture of the agent's browser"
              onLoad={(event) => {
                const source = event.nativeEvent.source;
                if (source && source.width > 0 && source.height > 0) {
                  imageSizeRef.current = { width: source.width, height: source.height };
                }
              }}
              style={{ width: '100%', height: '100%', transform: [{ scale: zoom }] }}
            />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg, gap: spacing.sm }}>
              <Monitor size={40} color={colors.onPrimaryMuted} strokeWidth={1.5} />
              <Text style={{ ...tokens.type.secondary, color: colors.onPrimaryMuted, textAlign: 'center' }}>
                {error
                  ? error
                  : stateLine === 'Nothing open'
                    ? 'No page is open yet.'
                    : stateLine}
              </Text>
            </View>
          )}
          {control ? (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: spacing.sm,
                left: spacing.sm,
                paddingHorizontal: spacing.sm,
                paddingVertical: 2,
                borderRadius: radii.pill,
                backgroundColor: colors.primary,
              }}
            >
              <Text style={{ ...tokens.type.caption, color: colors.onPrimary }}>You have control</Text>
            </View>
          ) : null}
        </View>

        {error && frameUri ? (
          <Text
            accessibilityRole="alert"
            style={{ ...tokens.type.secondary, color: colors.error, paddingHorizontal: spacing.lg, paddingTop: spacing.sm }}
          >
            {error}
          </Text>
        ) : null}

        {savableHost ? (
          <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm }}>
            {savedLogin ? (
              <Text style={{ ...tokens.type.secondary, color: colors.accent }}>
                Login saved to Vault
              </Text>
            ) : (
              <Button
                label={`Save login for ${savableHost}`}
                variant="outline"
                fullWidth={false}
                loading={savingLogin}
                disabled={savingLogin}
                onPress={() => void saveLogin()}
              />
            )}
          </View>
        ) : null}

        {control && keyboardOpen ? (
          <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.xs }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.xs,
                borderRadius: radii.input,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.surface,
                paddingHorizontal: spacing.md,
              }}
            >
              <TextInput
                value={typed}
                onChangeText={setTyped}
                onSubmitEditing={sendTyped}
                placeholder="Type text for the page"
                placeholderTextColor={colors.inkMuted}
                accessibilityLabel="Type text for the page"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="no"
                textContentType="none"
                style={{ flex: 1, minHeight: touchTarget, ...tokens.type.message, color: colors.ink }}
              />
              {typed ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear typed text"
                  onPress={() => setTyped('')}
                  hitSlop={8}
                >
                  <Text style={{ ...tokens.type.secondary, color: colors.inkMuted }}>Clear</Text>
                </Pressable>
              ) : null}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
              <Button label="Send text" fullWidth={false} disabled={!typed || !live} onPress={sendTyped} />
              <Button label="Enter" variant="outline" fullWidth={false} onPress={() => queueKey('Enter')} />
              <Button label="Tab" variant="outline" fullWidth={false} onPress={() => queueKey('Tab')} />
              <Button label="Backspace" variant="outline" fullWidth={false} onPress={() => queueKey('Backspace')} />
            </View>
            <Text style={{ ...tokens.type.caption, color: colors.inkMuted }}>
              What you type here goes only to the page.
            </Text>
          </View>
        ) : null}

        <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm, paddingBottom: spacing.md }}>
          {control ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <Button
                label="Done"
                loading={returning}
                disabled={returning}
                onPress={() => void finishControl()}
                style={{ flex: 1 }}
              />
              <Button
                label={keyboardOpen ? 'Hide keyboard' : 'Keyboard'}
                variant="outline"
                fullWidth={false}
                disabled={returning}
                onPress={() => setKeyboardOpen((value) => !value)}
              />
            </View>
          ) : handoffTurnId ? (
            unavailable ? (
              <Button
                label="Reconnect view"
                variant="outline"
                onPress={() => {
                  setFailures(0);
                  setError(null);
                  setAttempt((value) => value + 1);
                }}
              />
            ) : (
              <Button label="Take control" disabled={!live || returning} onPress={takeControl} />
            )
          ) : (
            <>
              {notShowing ? (
                <Button
                  label="Try again"
                  variant="outline"
                  onPress={() => {
                    screenMissesRef.current = 0;
                    setConnecting(true);
                    setNotShowing(false);
                    setError(null);
                    setScreenRetry((value) => value + 1);
                  }}
                />
              ) : null}
              <Text style={{ ...tokens.type.caption, color: colors.inkMuted, textAlign: 'center' }}>
                {presence === 'using' || stateLine !== 'Nothing open'
                  ? 'My Agent is using the browser. You can look at the page here.'
                  : 'The browser opens here when My Agent uses it.'}
              </Text>
            </>
          )}
        </View>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}
