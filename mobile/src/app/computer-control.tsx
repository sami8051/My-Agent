import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  ChoiceChip,
  Heading,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { alert } from '../lib/alert';
import {
  COMPUTER_CONTROL_PRIVACY_NOTE,
  COMPUTER_IDLE_LOCK_MS,
  MAX_ZOOM,
  MIN_ZOOM,
  clampPan,
  clampZoom,
  evaluateCommandPreview,
  formatComputerGesture,
  mapTouchToMonitor,
  shouldLockComputerSession,
} from '../lib/computer-use-phone';
import { authenticateVault, vaultAuthNotice } from '../lib/vault';
import { parseChromeBrowser, parseComputerUse } from '../lib/this-pc';

type Panel = 'live' | 'commands';

interface Monitor {
  id: string;
  label: string;
  width: number;
  height: number;
}

const MONITORS: Monitor[] = [
  { id: 'ultrawide', label: 'Ultrawide · 3440 × 1440', width: 3440, height: 1440 },
  { id: 'qhd', label: 'QHD · 2560 × 1440', width: 2560, height: 1440 },
  { id: 'fullhd', label: 'Full HD · 1920 × 1080', width: 1920, height: 1080 },
];

const SPECIAL_KEY_BUTTONS = ['Ctrl', 'Alt', 'Esc', 'Win'] as const;
const QUICK_PHRASES = ['سلام', 'Hello'] as const;

const IDLE_MINUTES = Math.round(COMPUTER_IDLE_LOCK_MS / 60_000);

function ComputerControlContent() {
  const { colors } = useTheme();
  const { api, refreshTick } = useApp();
  const mountedRef = useRef(true);
  const unlockedRef = useRef(false);
  const unlockedAtRef = useRef(0);
  const lastActivityRef = useRef(0);
  const authBusyRef = useRef(false);

  const [locked, setLocked] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);

  const [capabilities, setCapabilities] = useState<Record<string, boolean>>({});
  const [youHaveControl, setYouHaveControl] = useState(false);
  const [stoppedNote, setStoppedNote] = useState<string | null>(null);

  const [monitorId, setMonitorId] = useState(MONITORS[0]!.id);
  const [zoom, setZoom] = useState<number>(MIN_ZOOM);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  const [lastPoint, setLastPoint] = useState<{ x: number; y: number } | null>(null);
  const [gestureNote, setGestureNote] = useState<string | null>(null);

  const [quickText, setQuickText] = useState('');
  const [quickNote, setQuickNote] = useState<string | null>(null);

  const [commandText, setCommandText] = useState('');
  const [timeoutText, setTimeoutText] = useState('120');
  const [commandNote, setCommandNote] = useState<string | null>(null);

  const monitor = MONITORS.find((item) => item.id === monitorId) ?? MONITORS[0]!;

  const touchActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  const lockNow = useCallback(() => {
    unlockedRef.current = false;
    setLocked(true);
    setPanel(null);
    setYouHaveControl(false);
    setQuickText('');
    setQuickNote(null);
    setGestureNote(null);
    setCommandText('');
    setCommandNote(null);
    setLastPoint(null);
    setZoom(MIN_ZOOM);
    setPanX(0);
    setPanY(0);
  }, []);

  useEffect(
    () => () => {
      mountedRef.current = false;
      unlockedRef.current = false;
    },
    [],
  );

  // Read the PC capability list when the screen opens.
  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([api.getComputerUse(), api.getChromeBrowser()]).then(([computer, chrome]) => {
      if (cancelled || !mountedRef.current) return;
      const computerUse = computer.status === 'fulfilled' ? parseComputerUse(computer.value) : null;
      const chromeState = chrome.status === 'fulfilled' ? parseChromeBrowser(chrome.value) : null;
      const agentOn = Boolean(computerUse?.available && computerUse.enabled);
      setCapabilities({
        Apps: agentOn,
        Files: agentOn,
        Chrome: Boolean(chromeState?.connected),
        Commands: agentOn,
        'Live screen': agentOn,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [api, refreshTick]);

  // Auto-lock after 10 idle minutes.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!unlockedRef.current) return;
      if (
        shouldLockComputerSession({
          unlockedAtMs: unlockedAtRef.current,
          lastActivityMs: lastActivityRef.current,
          nowMs: Date.now(),
          signedOut: false,
        })
      ) {
        lockNow();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [lockNow]);

  // Lock at once when the app leaves the front.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') lockNow();
    });
    return () => subscription.remove();
  }, [lockNow]);

  /** Biometric or screen-lock gate before Live screen or Commands open. */
  const openPanel = useCallback(
    async (next: Panel) => {
      touchActivity();
      if (unlockedRef.current) {
        setPanel(next);
        return;
      }
      if (authBusyRef.current) return;
      authBusyRef.current = true;
      setAuthBusy(true);
      setAuthError(null);
      try {
        const result = await authenticateVault(
          'Unlock this PC control',
          next === 'live'
            ? 'Use your fingerprint or screen lock to open the live screen.'
            : 'Use your fingerprint or screen lock to open command approval.',
        );
        if (!mountedRef.current) return;
        if (!result.ok) {
          setAuthError(vaultAuthNotice(result));
          return;
        }
        const now = Date.now();
        unlockedAtRef.current = now;
        lastActivityRef.current = now;
        unlockedRef.current = true;
        setLocked(false);
        setStoppedNote(null);
        setPanel(next);
      } finally {
        authBusyRef.current = false;
        if (mountedRef.current) setAuthBusy(false);
      }
    },
    [touchActivity],
  );

  const stopEverything = () => {
    touchActivity();
    unlockedRef.current = false;
    setLocked(true);
    setPanel(null);
    setYouHaveControl(false);
    setQuickText('');
    setQuickNote(null);
    setGestureNote(null);
    setCommandText('');
    setCommandNote(null);
    setLastPoint(null);
    setZoom(MIN_ZOOM);
    setPanX(0);
    setPanY(0);
    setStoppedNote('Everything stopped. Live screen and commands are locked.');
  };

  const changeZoom = (next: number) => {
    if (locked) return;
    touchActivity();
    const value = clampZoom(next);
    setZoom(value);
    setPanX((current) => clampPan(current, previewSize.width || 1, value));
    setPanY((current) => clampPan(current, previewSize.height || 1, value));
  };

  const nudgePan = (dx: number, dy: number) => {
    if (locked) return;
    touchActivity();
    const step = 60;
    setPanX((current) => clampPan(current + dx * step, previewSize.width || 1, zoom));
    setPanY((current) => clampPan(current + dy * step, previewSize.height || 1, zoom));
  };

  const onPreviewLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setPreviewSize({ width, height });
  };

  const mapTouch = (event: GestureResponderEvent) => {
    const { width, height } = previewSize;
    return mapTouchToMonitor({
      viewX: event.nativeEvent.locationX,
      viewY: event.nativeEvent.locationY,
      viewWidth: width,
      viewHeight: height,
      monitorWidth: monitor.width,
      monitorHeight: monitor.height,
      zoom,
      panX,
      panY,
    });
  };

  const tapPreview = (event: GestureResponderEvent) => {
    if (locked || panel !== 'live') return;
    touchActivity();
    const point = mapTouch(event);
    setLastPoint(point);
    setGestureNote(
      formatComputerGesture({ kind: 'tap', x: point.x, y: point.y, locked }).label,
    );
  };

  const longPressPreview = (event: GestureResponderEvent) => {
    if (locked || panel !== 'live') return;
    touchActivity();
    const point = mapTouch(event);
    setLastPoint(point);
    setGestureNote(formatComputerGesture({ kind: 'right_click', locked }).label);
  };

  const sendTypedText = () => {
    touchActivity();
    const formatted = formatComputerGesture({ kind: 'type', text: quickText, locked });
    if (!formatted.allowed) {
      setQuickNote(formatted.reason);
      return;
    }
    setQuickNote(formatted.label);
  };

  const pressSpecialKey = (key: string) => {
    touchActivity();
    const formatted = formatComputerGesture({ kind: 'key', key, locked });
    setQuickNote(formatted.allowed ? formatted.label : formatted.reason);
  };

  const preview = evaluateCommandPreview({ command: commandText, timeoutSec: timeoutText });
  const commandReady = preview.command.length > 0 && preview.command.length <= 2000;

  const approveCommand = () => {
    touchActivity();
    if (!commandReady) return;
    setCommandNote(`Approved · ${preview.command} · timeout ${preview.timeoutSec}s`);
  };

  const requestApprove = () => {
    if (!commandReady || locked) return;
    touchActivity();
    if (preview.highRisk) {
      alert('Run this high-risk command?', `${preview.command}\n\n${preview.warning}`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Run',
          style: 'destructive',
          onPress: approveCommand,
        },
      ]);
      return;
    }
    approveCommand();
  };

  const capabilityRows = ['Apps', 'Files', 'Chrome', 'Commands', 'Live screen'];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="This PC — live control" onBack={goBackSafe} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ gap: spacing.sm }}>
          <Secondary>{COMPUTER_CONTROL_PRIVACY_NOTE}</Secondary>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Live screen"
              variant={panel === 'live' ? 'primary' : 'outline'}
              fullWidth={false}
              loading={authBusy}
              disabled={authBusy}
              onPress={() => void openPanel('live')}
              accessibilityHint="Asks for fingerprint or screen lock, then opens the live screen"
            />
            <Button
              label="Commands"
              variant={panel === 'commands' ? 'primary' : 'outline'}
              fullWidth={false}
              loading={authBusy}
              disabled={authBusy}
              onPress={() => void openPanel('commands')}
              accessibilityHint="Asks for fingerprint or screen lock, then opens command approval"
            />
          </View>
          {authError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
              {authError}
            </Text>
          ) : null}
          {locked ? (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              Locked. Opens only after fingerprint or screen lock. Locks after {IDLE_MINUTES} idle
              minutes.
            </Text>
          ) : (
            <Text style={{ ...typeScale.caption, color: colors.accent }}>
              Unlocked. Locks after {IDLE_MINUTES} idle minutes or when the app leaves the front.
            </Text>
          )}
          {stoppedNote ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
              {stoppedNote}
            </Text>
          ) : null}
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>PC capabilities</Heading>
          <View style={{ gap: spacing.xs }}>
            {capabilityRows.map((label) => {
              const known = Object.prototype.hasOwnProperty.call(capabilities, label);
              const on = capabilities[label] === true;
              return (
                <View
                  key={label}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 32 }}
                >
                  <Text style={{ ...typeScale.message, color: colors.ink }}>{label}</Text>
                  <Text style={{ ...typeScale.caption, color: on ? colors.accent : colors.inkMuted }}>
                    {known ? (on ? 'Ready' : 'Not available') : 'Not checked'}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Control</Heading>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label={youHaveControl ? 'Give back' : 'Take over'}
              variant="outline"
              fullWidth={false}
              disabled={locked}
              onPress={() => {
                touchActivity();
                const next = !youHaveControl;
                setYouHaveControl(next);
                setGestureNote(next ? 'You have control now.' : 'Control given back to My Agent.');
              }}
              accessibilityHint={
                youHaveControl ? 'Gives control back to My Agent' : 'Takes control of your PC'
              }
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Stop everything"
              accessibilityHint="Stops live control and commands at once"
              onPress={stopEverything}
              style={{
                minHeight: 48,
                paddingHorizontal: spacing.lg,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: radii.card,
                backgroundColor: colors.error,
              }}
            >
              <Text style={{ ...typeScale.secondaryMedium, color: colors.onPrimary }}>
                Stop everything
              </Text>
            </Pressable>
          </View>
          <Secondary>
            {youHaveControl
              ? 'You have control. Give back to let My Agent use the mouse and keyboard again.'
              : 'My Agent has control. Take over to use the mouse and keyboard yourself.'}
          </Secondary>
        </View>

        {panel === 'live' && !locked ? (
          <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
            <Heading>Live screen</Heading>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Monitor</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {MONITORS.map((item) => (
                <ChoiceChip
                  key={item.id}
                  label={item.label}
                  selected={item.id === monitor.id}
                  onPress={() => {
                    touchActivity();
                    setMonitorId(item.id);
                    setLastPoint(null);
                    setPanX((current) => clampPan(current, previewSize.width || 1, zoom));
                    setPanY((current) => clampPan(current, previewSize.height || 1, zoom));
                  }}
                />
              ))}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
              <Button
                label="Zoom out"
                variant="outline"
                fullWidth={false}
                disabled={zoom <= MIN_ZOOM}
                onPress={() => changeZoom(zoom - 1)}
                accessibilityHint="Zooms the preview out"
              />
              <Button
                label="Zoom in"
                variant="outline"
                fullWidth={false}
                disabled={zoom >= MAX_ZOOM}
                onPress={() => changeZoom(zoom + 1)}
                accessibilityHint="Zooms the preview in"
              />
              <Button
                label="Reset view"
                variant="ghost"
                fullWidth={false}
                onPress={() => changeZoom(MIN_ZOOM)}
                accessibilityHint="Resets zoom and pan"
              />
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                Zoom {zoom.toFixed(1)}× · {monitor.width} × {monitor.height}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              <Button
                label="Pan left"
                variant="outline"
                fullWidth={false}
                disabled={zoom <= MIN_ZOOM}
                onPress={() => nudgePan(1, 0)}
                accessibilityHint="Pans the preview left"
              />
              <Button
                label="Pan right"
                variant="outline"
                fullWidth={false}
                disabled={zoom <= MIN_ZOOM}
                onPress={() => nudgePan(-1, 0)}
                accessibilityHint="Pans the preview right"
              />
              <Button
                label="Pan up"
                variant="outline"
                fullWidth={false}
                disabled={zoom <= MIN_ZOOM}
                onPress={() => nudgePan(0, 1)}
                accessibilityHint="Pans the preview up"
              />
              <Button
                label="Pan down"
                variant="outline"
                fullWidth={false}
                disabled={zoom <= MIN_ZOOM}
                onPress={() => nudgePan(0, -1)}
                accessibilityHint="Pans the preview down"
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Live screen preview"
              accessibilityHint="Tap to click on your PC, hold for a right-click"
              onLayout={onPreviewLayout}
              onPress={tapPreview}
              onLongPress={longPressPreview}
              style={{
                aspectRatio: 16 / 9,
                width: '100%',
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.surface,
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
              }}
            >
              <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                Live preview · {monitor.width} × {monitor.height}
              </Text>
              {lastPoint ? (
                <Text style={{ ...typeScale.caption, color: colors.accent }}>
                  Last tap: {lastPoint.x}, {lastPoint.y}
                </Text>
              ) : null}
            </Pressable>
            {gestureNote ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{gestureNote}</Text>
            ) : null}

            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Quick type</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {QUICK_PHRASES.map((phrase) => (
                <ChoiceChip
                  key={phrase}
                  label={phrase}
                  selected={quickText === phrase}
                  onPress={() => {
                    touchActivity();
                    setQuickText(phrase);
                    setQuickNote(null);
                  }}
                />
              ))}
            </View>
            <TextInput
              accessibilityLabel="Type text for your PC"
              value={quickText}
              onChangeText={(value) => {
                touchActivity();
                setQuickText(value);
              }}
              placeholder="Type in English or Persian…"
              placeholderTextColor={colors.inkMuted}
              style={{
                minHeight: 48,
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.surface,
                paddingHorizontal: spacing.md,
                color: colors.ink,
                ...typeScale.message,
              }}
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              <Button
                label="Send text"
                fullWidth={false}
                disabled={locked}
                onPress={sendTypedText}
                accessibilityHint="Types this text on your PC"
              />
              {SPECIAL_KEY_BUTTONS.map((key) => (
                <Button
                  key={key}
                  label={key}
                  variant="outline"
                  fullWidth={false}
                  onPress={() => pressSpecialKey(key)}
                  accessibilityHint={`Presses ${key} on your PC`}
                />
              ))}
            </View>
            {quickNote ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{quickNote}</Text>
            ) : null}
          </View>
        ) : null}

        {panel === 'commands' && !locked ? (
          <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
            <Heading>Command approval</Heading>
            <Secondary>
              Check the exact PowerShell command, its timeout and the risk badge before you approve.
            </Secondary>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>PowerShell command</Text>
            <TextInput
              accessibilityLabel="PowerShell command"
              value={commandText}
              onChangeText={(value) => {
                touchActivity();
                setCommandText(value);
                setCommandNote(null);
              }}
              placeholder="Get-ChildItem C:\Users"
              placeholderTextColor={colors.inkMuted}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              style={{
                minHeight: 96,
                textAlignVertical: 'top',
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.surface,
                padding: spacing.md,
                color: colors.ink,
                ...typeScale.message,
              }}
            />
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Timeout (seconds)</Text>
            <TextInput
              accessibilityLabel="Command timeout in seconds"
              value={timeoutText}
              onChangeText={(value) => {
                touchActivity();
                setTimeoutText(value.replace(/[^0-9]/g, ''));
              }}
              keyboardType="number-pad"
              style={{
                minHeight: 48,
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.surface,
                paddingHorizontal: spacing.md,
                color: colors.ink,
                ...typeScale.message,
              }}
            />
            <View
              style={{
                gap: spacing.sm,
                borderWidth: hairline,
                borderColor: preview.highRisk ? colors.error : colors.line,
                borderRadius: radii.card,
                backgroundColor: colors.surface,
                padding: spacing.md,
              }}
            >
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Exact command</Text>
              <Text selectable style={{ ...typeScale.secondary, color: colors.ink }}>
                {preview.command || 'No command yet.'}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  Timeout: {preview.timeoutSec} seconds
                </Text>
                <Text
                  style={{
                    ...typeScale.caption,
                    color: preview.highRisk ? colors.error : colors.accent,
                    borderWidth: hairline,
                    borderColor: preview.highRisk ? colors.error : colors.line,
                    borderRadius: radii.pill,
                    paddingHorizontal: spacing.sm,
                    paddingVertical: 2,
                  }}
                >
                  {preview.highRisk ? 'High risk' : 'Standard risk'}
                </Text>
              </View>
              {preview.warning ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                  {preview.warning}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Approve and run"
                  fullWidth={false}
                  disabled={locked || !commandReady}
                  onPress={requestApprove}
                  accessibilityHint="Approves this command after you check the exact text"
                />
              </View>
            </View>
            {commandNote ? (
              <Text selectable style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {commandNote}
              </Text>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export default function ComputerControlScreen() {
  return (
    <RequireSession>
      <ComputerControlContent />
    </RequireSession>
  );
}
