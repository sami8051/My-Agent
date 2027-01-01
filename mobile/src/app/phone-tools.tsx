import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Linking,
  PermissionsAndroid,
  Platform,
  ScrollView,
  Switch,
  Text,
  View,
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
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import {
  DEFAULT_PHONE_TOOLS_PREFS,
  HEALTH_PRIVACY_NOTE,
  type PhoneToolKind,
  type PhoneToolLogEntry,
  type PhoneToolMode,
  type PhoneToolsPrefs,
} from '../lib/phone-tools';
import {
  checkHealthConnect,
  getPhoneToolPermissionStatus,
  type PhoneToolPermissionStatus,
} from '../lib/phone-tools-native';
import {
  clearPhoneToolLog,
  loadPhoneToolLog,
  loadPhoneToolsPrefs,
  savePhoneToolsPrefs,
} from '../lib/phone-tools-storage';

const EMPTY_STATUS: PhoneToolPermissionStatus = {
  calendarRead: false,
  calendarWrite: false,
  alarmSupported: false,
  healthConnectAvailable: false,
};

type ToolNotes = Record<PhoneToolKind, string | null>;

const EMPTY_NOTES: ToolNotes = { calendar: null, alarms: null, health: null };

const TOOL_CARDS: Array<{
  kind: PhoneToolKind;
  title: string;
  description: string;
}> = [
  {
    kind: 'calendar',
    title: 'Calendar',
    description: 'Read events in a time range and add one new event.',
  },
  {
    kind: 'alarms',
    title: 'Alarms & timers',
    description: 'Open the clock app with an alarm time or a timer length.',
  },
  {
    kind: 'health',
    title: 'Health Connect',
    description: 'Read steps, sleep and heart rate. Read only. Never stored on your PC.',
  },
];

function formatLogTime(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString();
}

function statusLine(
  kind: PhoneToolKind,
  enabled: boolean,
  status: PhoneToolPermissionStatus,
): string {
  if (kind === 'calendar') {
    if (!enabled) return 'Off.';
    return status.calendarRead && status.calendarWrite
      ? 'Calendar permission is allowed.'
      : 'Calendar permission is needed.';
  }
  if (kind === 'alarms') {
    if (!status.alarmSupported) return 'No clock app is available on this phone.';
    return enabled ? 'Ready to open the clock app.' : 'Off. The clock app is available.';
  }
  const available = status.healthConnectAvailable
    ? 'Health Connect is available.'
    : 'Health Connect is not available on this phone.';
  return enabled ? `${available} Read only; nothing is stored on your PC.` : `Off. ${available}`;
}

function PhoneToolsContent() {
  const { colors } = useTheme();
  const mounted = useRef(true);
  const [prefs, setPrefs] = useState<PhoneToolsPrefs>(DEFAULT_PHONE_TOOLS_PREFS);
  const [log, setLog] = useState<PhoneToolLogEntry[]>([]);
  const [status, setStatus] = useState<PhoneToolPermissionStatus>(EMPTY_STATUS);
  const [notes, setNotes] = useState<ToolNotes>(EMPTY_NOTES);
  const [busyKind, setBusyKind] = useState<PhoneToolKind | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const refreshStatus = useCallback(async (): Promise<PhoneToolPermissionStatus> => {
    const next = await getPhoneToolPermissionStatus();
    if (mounted.current) setStatus(next);
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadPhoneToolsPrefs(), loadPhoneToolLog(), getPhoneToolPermissionStatus()]).then(
      ([savedPrefs, savedLog, nativeStatus]) => {
        if (cancelled) return;
        setPrefs(savedPrefs);
        setLog(savedLog);
        setStatus(nativeStatus);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const setNote = (kind: PhoneToolKind, message: string | null) => {
    setNotes((current) => ({ ...current, [kind]: message }));
  };

  const persistPrefs = async (next: PhoneToolsPrefs) => {
    setPrefs(next);
    await savePhoneToolsPrefs(next);
  };

  const changeEnabled = async (kind: PhoneToolKind, on: boolean) => {
    if (busyKind) return;
    if (!on) {
      setNote(kind, null);
      await persistPrefs({ ...prefs, [kind]: { ...prefs[kind], enabled: false } });
      return;
    }
    setBusyKind(kind);
    setNote(kind, null);
    try {
      if (kind === 'calendar') {
        if (Platform.OS !== 'android') {
          setNote(kind, 'Calendar is not available on this phone.');
          return;
        }
        const result = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.READ_CALENDAR,
          PermissionsAndroid.PERMISSIONS.WRITE_CALENDAR,
        ]);
        const read = result[PermissionsAndroid.PERMISSIONS.READ_CALENDAR];
        const write = result[PermissionsAndroid.PERMISSIONS.WRITE_CALENDAR];
        const granted =
          read === PermissionsAndroid.RESULTS.GRANTED &&
          write === PermissionsAndroid.RESULTS.GRANTED;
        await refreshStatus();
        if (!granted) {
          setNote(
            kind,
            'Calendar permission was not allowed. The switch stays off until you allow it in phone settings.',
          );
          return;
        }
      } else if (kind === 'alarms') {
        const current = await refreshStatus();
        if (!current.alarmSupported) {
          setNote(kind, 'No clock app is available on this phone.');
          return;
        }
      } else if (kind === 'health') {
        const health = await checkHealthConnect();
        await refreshStatus();
        if (!health.available) {
          setNote(kind, health.message);
          return;
        }
      }
      await persistPrefs({ ...prefs, [kind]: { ...prefs[kind], enabled: true } });
    } finally {
      if (mounted.current) setBusyKind(null);
    }
  };

  const changeMode = async (kind: PhoneToolKind, mode: PhoneToolMode) => {
    if (busyKind) return;
    await persistPrefs({ ...prefs, [kind]: { ...prefs[kind], mode } });
  };

  const clearLog = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await clearPhoneToolLog();
      if (mounted.current) setLog([]);
    } finally {
      if (mounted.current) setClearing(false);
    }
  };

  const header = <ScreenHeader title="Phone tools" onBack={goBackSafe} />;

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'left', 'right', 'bottom']}
    >
      {header}
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
      >
        <View
          style={{
            borderWidth: hairline,
            borderColor: colors.line,
            borderRadius: radii.card,
            backgroundColor: colors.surfaceSage,
            padding: spacing.md,
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.ink }}>{HEALTH_PRIVACY_NOTE}</Text>
        </View>

        {TOOL_CARDS.map((card) => {
          const pref = prefs[card.kind];
          const enabled = pref.enabled;
          const note = notes[card.kind];
          return (
            <View
              key={card.kind}
              style={{
                borderWidth: hairline,
                borderColor: colors.line,
                borderRadius: radii.card,
                backgroundColor: colors.surface,
                padding: spacing.md,
                gap: spacing.sm,
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: spacing.md,
                  minHeight: touchTarget,
                }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ ...typeScale.message, color: colors.ink }}>{card.title}</Text>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                    {card.description}
                  </Text>
                </View>
                <Switch
                  accessibilityLabel={card.title}
                  value={enabled}
                  disabled={busyKind !== null}
                  onValueChange={(value) => void changeEnabled(card.kind, value)}
                  trackColor={{ false: colors.line, true: colors.surfaceSage }}
                  thumbColor={enabled ? colors.accent : colors.inkMuted}
                />
              </View>

              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {statusLine(card.kind, enabled, status)}
              </Text>

              {enabled ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  <ChoiceChip
                    label="Ask every time"
                    selected={pref.mode === 'ask'}
                    onPress={() => void changeMode(card.kind, 'ask')}
                  />
                  <ChoiceChip
                    label="Allow"
                    selected={pref.mode === 'allow'}
                    onPress={() => void changeMode(card.kind, 'allow')}
                  />
                </View>
              ) : null}

              {note ? (
                <View style={{ gap: spacing.xs }}>
                  <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                    {note}
                  </Text>
                  {card.kind === 'calendar' ? (
                    <View style={{ flexDirection: 'row' }}>
                      <Button
                        label="Open settings"
                        variant="outline"
                        fullWidth={false}
                        onPress={() => void Linking.openSettings()}
                        accessibilityHint="Opens the phone settings for My Agent"
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}

        <View
          style={{
            gap: spacing.sm,
            borderTopWidth: hairline,
            borderColor: colors.line,
            paddingTop: spacing.lg,
          }}
        >
          <Heading>Recent activity</Heading>
          {log.length === 0 ? (
            <Secondary>No phone tool requests yet.</Secondary>
          ) : (
            <>
              {log.map((entry) => (
                <View
                  key={entry.id}
                  style={{
                    borderWidth: hairline,
                    borderColor: colors.line,
                    borderRadius: radii.card,
                    padding: spacing.md,
                    gap: 2,
                  }}
                >
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                    {entry.action} · {entry.outcome}
                  </Text>
                  <Text style={{ ...typeScale.secondary, color: colors.ink }}>{entry.summary}</Text>
                  {entry.detail ? (
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {entry.detail}
                    </Text>
                  ) : null}
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                    {entry.tool} · {formatLogTime(entry.at)}
                  </Text>
                </View>
              ))}
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label="Clear log"
                  variant="outline"
                  fullWidth={false}
                  loading={clearing}
                  disabled={clearing}
                  onPress={() => void clearLog()}
                  accessibilityHint="Removes every phone tool request from this phone's log"
                />
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export default function PhoneToolsScreen() {
  return (
    <RequireSession>
      <PhoneToolsContent />
    </RequireSession>
  );
}
