import React, { useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';

import {
  Button,
  ChoiceChip,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  ThemeChoice,
  goBackSafe,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { alert } from '../lib/alert';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, spacing, type as typeScale } from '../theme/tokens';
import {
  getNotificationPermissionInfo,
  loadNotificationSettings,
  openNotificationSettings,
  requestNotificationPermission,
  saveNotificationSettings,
  syncNotifications,
  type NotificationPermissionInfo,
  type NotificationSettings,
} from '../notifications';
import { blockedPermissionNotice } from '../lib/reminder-permission';
import {
  SPEECH_LANGUAGE_OPTIONS,
  SPEECH_PRIVACY_LINE,
  type SpeechLanguageChoice,
} from '../lib/local-speech';
import {
  ensureSpeechLanguageLoaded,
  saveSpeechLanguageChoice,
} from '../lib/speech-prefs';
import { TINYASR_NOTICE } from '../lib/licences';
import type { Schedule } from '../api/types';
import {
  BRIEF_DAY_GROUPS,
  BRIEF_TIME_OPTIONS,
  MORNING_BRIEF_COST_LINE,
  MORNING_BRIEF_CRON,
  briefDayGroupId,
  createMorningBriefBody,
  findMorningBriefSchedule,
  parseBriefCron,
  updateMorningBriefBody,
} from '../lib/morning-brief';
import {
  BACKGROUND_KEEPS_TEXT,
  BACKGROUND_STOPS_TEXT,
  pausePatch,
  pausedScheduleIds,
} from '../lib/background-work';

const APP_VERSION = Constants.expoConfig?.version ?? '1.4.0';

function SettingsContent() {
  const { colors, preference, setPreference } = useTheme();
  const { serverUrl, online, refreshNow, signOut, sessionReady, api, refreshTick } = useApp();
  const [signingOut, setSigningOut] = useState(false);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [briefBusy, setBriefBusy] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [pauseNote, setPauseNote] = useState<string | null>(null);
  const [pausedIds, setPausedIds] = useState<string[]>([]);
  const [permission, setPermission] = useState<NotificationPermissionInfo>({
    granted: false,
    canAskAgain: true,
    status: 'undetermined',
  });
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>({
    reminders: true,
    messages: true,
  });
  const [savingNotifications, setSavingNotifications] = useState(false);
  const [speechLanguage, setSpeechLanguage] = useState<SpeechLanguageChoice>('auto');

  useEffect(() => {
    let mounted = true;
    void ensureSpeechLanguageLoaded().then((value) => {
      if (mounted) setSpeechLanguage(value);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    void api
      .getSchedules()
      .then((list) => {
        if (mounted) setSchedules(Array.isArray(list) ? list : []);
      })
      .catch(() => undefined);
    void api
      .getPreferences()
      .then((prefs) => {
        if (mounted) setPaused(Boolean(prefs?.proactivePaused));
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [api, refreshTick]);

  const brief = findMorningBriefSchedule(schedules);
  const briefValues = parseBriefCron(brief?.cron ?? MORNING_BRIEF_CRON);
  const briefOn = Boolean(brief?.enabled);

  const changeBrief = async (next: { enabled?: boolean; time?: string; days?: number[] }) => {
    if (briefBusy) return;
    setBriefBusy(true);
    setBriefError(null);
    try {
      if (!brief) {
        if (next.enabled === false) return;
        const created = await api.createSchedule(
          createMorningBriefBody({ time: next.time ?? briefValues.time, days: next.days ?? briefValues.days }),
        );
        if (created && created.id) {
          setSchedules((current) => [...current.filter((item) => item.id !== created.id), { ...created, enabled: next.enabled ?? created.enabled }]);
        } else {
          await refreshNow();
        }
        return;
      }
      const body = updateMorningBriefBody(brief, next);
      if (next.enabled !== undefined) body.enabled = next.enabled;
      const updated = await api.updateSchedule(brief.id, body);
      setSchedules((current) =>
        current.map((item) => {
          if (item.id !== brief.id) return item;
          if (updated && typeof updated === 'object' && 'id' in updated) return updated as Schedule;
          return {
            ...item,
            enabled: next.enabled ?? item.enabled,
            cron: typeof body.cron === 'string' ? body.cron : item.cron,
            revision: item.revision + 1,
          };
        }),
      );
    } catch (caught) {
      setBriefError(caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      setBriefBusy(false);
    }
  };

  const changePaused = async (nextPaused: boolean) => {
    if (pauseBusy) return;
    setPauseBusy(true);
    setPauseNote(null);
    const failed: string[] = [];
    try {
      await api.patchPreferences(pausePatch(nextPaused));
      if (nextPaused) {
        const ids = pausedScheduleIds(schedules);
        for (const schedule of schedules) {
          if (!schedule.enabled) continue;
          try {
            await api.updateSchedule(schedule.id, { enabled: false, expectedRevision: schedule.revision });
          } catch {
            failed.push(schedule.title);
          }
        }
        setPausedIds(ids.filter((id) => !schedules.some((schedule) => schedule.id === id && failed.includes(schedule.title))));
      } else {
        for (const schedule of schedules) {
          if (!pausedIds.includes(schedule.id)) continue;
          try {
            await api.updateSchedule(schedule.id, { enabled: true, expectedRevision: schedule.revision });
          } catch {
            failed.push(schedule.title);
          }
        }
        setPausedIds([]);
      }
      setPaused(nextPaused);
      if (failed.length) setPauseNote(`Still on: ${failed.join(', ')}.`);
      const list = await api.getSchedules().catch(() => null);
      if (Array.isArray(list)) setSchedules(list);
    } catch (caught) {
      setPauseNote(caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      setPauseBusy(false);
    }
  };

  const changeSpeechLanguage = async (next: SpeechLanguageChoice) => {
    setSpeechLanguage(next);
    setSpeechLanguage(await saveSpeechLanguageChoice(next));
  };

  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      void getNotificationPermissionInfo().then((info) => {
        if (mounted) setPermission(info);
      });
    };
    refresh();
    void loadNotificationSettings().then((settings) => {
      if (mounted) setNotificationSettings(settings);
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  const allowNotifications = async () => {
    setSavingNotifications(true);
    try {
      await requestNotificationPermission();
      setPermission(await getNotificationPermissionInfo());
      void syncNotifications();
    } finally {
      setSavingNotifications(false);
    }
  };

  const changeSetting = async (patch: Partial<NotificationSettings>) => {
    const next = await saveNotificationSettings(patch);
    setNotificationSettings(next);
    void syncNotifications();
  };

  const confirmSignOut = () => {
    if (signingOut) return;
    alert(
      'Sign out of this PC?',
      'The saved address and access key are removed from this phone. Reminders and message notifications on this phone are turned off.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign out',
          style: 'destructive',
          onPress: async () => {
            setSigningOut(true);
            try {
              await signOut();
              router.replace('/connect');
            } catch (caught) {
              alert('Could not sign out', caught instanceof Error ? caught.message : 'Try again.');
            } finally {
              setSigningOut(false);
            }
          },
        },
      ],
    );
  };

  const blockedNotice = blockedPermissionNotice(permission);
  const permissionText = permission.granted
    ? 'Allowed. Reminders and message notifications can show on this phone.'
    : blockedNotice
      ? 'Reminders are still listed in To do, but they cannot ring until notifications are allowed in the phone settings.'
      : 'Not allowed yet. Allow notifications so reminders and messages can show.';

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Settings" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
        <View style={{ gap: spacing.sm }}>
          <Heading>Appearance</Heading>
          <Secondary>Follow your phone, or pick a look for My Agent.</Secondary>
          <ThemeChoice value={preference} onChange={setPreference} />
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Notifications</Heading>
          <Secondary>{permissionText}</Secondary>
          {!permission.granted ? (
            <View style={{ flexDirection: 'row' }}>
              {permission.canAskAgain ? (
                <Button
                  label="Allow notifications"
                  variant="outline"
                  fullWidth={false}
                  loading={savingNotifications}
                  onPress={() => void allowNotifications()}
                  accessibilityHint="Asks the phone for permission to show notifications"
                />
              ) : (
                <Button
                  label="Open notification settings"
                  variant="outline"
                  fullWidth={false}
                  onPress={() => void openNotificationSettings()}
                  accessibilityHint="Opens My Agent's notification settings on this phone"
                />
              )}
            </View>
          ) : null}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.md,
              minHeight: 48,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ ...typeScale.message, color: colors.ink }}>Reminders</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Reminders from apps</Text>
            </View>
            <Switch
              accessibilityLabel="Reminders"
              value={notificationSettings.reminders}
              onValueChange={(value) => void changeSetting({ reminders: value })}
              trackColor={{ false: colors.line, true: colors.surfaceSage }}
              thumbColor={notificationSettings.reminders ? colors.accent : colors.inkMuted}
            />
          </View>
          {blockedNotice ? (
            <View
              accessibilityRole="alert"
              style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}
            >
              <Text style={{ ...typeScale.caption, color: colors.attention, flex: 1 }}>{blockedNotice}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open notification settings"
                onPress={() => void openNotificationSettings()}
                style={{ minHeight: 48, paddingHorizontal: spacing.sm, justifyContent: 'center' }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.attention }}>Open settings</Text>
              </Pressable>
            </View>
          ) : null}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.md,
              minHeight: 48,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ ...typeScale.message, color: colors.ink }}>Messages</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                New replies from My Agent while you are away
              </Text>
            </View>
            <Switch
              accessibilityLabel="Messages"
              value={notificationSettings.messages}
              onValueChange={(value) => void changeSetting({ messages: value })}
              trackColor={{ false: colors.line, true: colors.surfaceSage }}
              thumbColor={notificationSettings.messages ? colors.accent : colors.inkMuted}
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>It comes to you</Heading>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 48 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ ...typeScale.message, color: colors.ink }}>Morning brief</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{MORNING_BRIEF_COST_LINE}</Text>
            </View>
            <Switch
              accessibilityLabel="Morning brief"
              value={briefOn}
              disabled={briefBusy}
              onValueChange={(value) => void changeBrief({ enabled: value })}
              trackColor={{ false: colors.line, true: colors.surfaceSage }}
              thumbColor={briefOn ? colors.accent : colors.inkMuted}
            />
          </View>
          {briefOn ? (
            <>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Time</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {BRIEF_TIME_OPTIONS.map((time) => (
                  <ChoiceChip
                    key={time}
                    label={time}
                    selected={briefValues.time === time}
                    onPress={() => void changeBrief({ time })}
                  />
                ))}
              </View>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Days</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {BRIEF_DAY_GROUPS.map((group) => (
                  <ChoiceChip
                    key={group.id}
                    label={group.label}
                    selected={briefDayGroupId(briefValues.days) === group.id}
                    onPress={() => void changeBrief({ days: group.days })}
                  />
                ))}
              </View>
            </>
          ) : null}
          {briefError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{briefError}</Text> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 48 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ ...typeScale.message, color: colors.ink }}>Pause background work</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {BACKGROUND_STOPS_TEXT} {BACKGROUND_KEEPS_TEXT}
              </Text>
            </View>
            <Switch
              accessibilityLabel="Pause background work"
              value={paused}
              disabled={pauseBusy}
              onValueChange={(value) => void changePaused(value)}
              trackColor={{ false: colors.line, true: colors.surfaceSage }}
              thumbColor={paused ? colors.accent : colors.inkMuted}
            />
          </View>
          {pauseNote ? <Text style={{ ...typeScale.caption, color: colors.attention }}>{pauseNote}</Text> : null}
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Voice</Heading>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Language</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {SPEECH_LANGUAGE_OPTIONS.map((option) => (
              <ChoiceChip
                key={option.id}
                label={option.label}
                selected={speechLanguage === option.id}
                onPress={() => void changeSpeechLanguage(option.id)}
                accessibilityHint={
                  option.id === 'auto'
                    ? 'Finds whether the speech is Persian or English'
                    : `Turns speech in ${option.label} into text`
                }
              />
            ))}
          </View>
          <Secondary>{SPEECH_PRIVACY_LINE}</Secondary>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Pictures and videos</Heading>
          <Secondary>OpenRouter key, models, and daily and monthly limits for making pictures and videos.</Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Pictures and videos"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/media-settings')}
              accessibilityHint="Opens the OpenRouter key, model and limit settings"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Your PC</Heading>
          <View style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Server address</Text>
            <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
              {serverUrl ?? 'Not connected'}
            </Text>
          </View>
          <Secondary>
            {online
              ? 'Connected. My Agent on your PC does the work and keeps your data.'
              : 'Not reachable right now. Saved messages stay readable until your PC is back.'}
          </Secondary>
          {sessionReady ? (
            <View style={{ flexDirection: 'row', marginTop: spacing.xs }}>
              <Button
                label="Sign out"
                variant="outline"
                fullWidth={false}
                loading={signingOut}
                onPress={confirmSignOut}
                accessibilityHint="Removes the saved address and access key from this phone"
              />
            </View>
          ) : null}
        </View>

        <View style={{ gap: spacing.xs, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>About</Heading>
          <Secondary>My Agent for Android, version {APP_VERSION}.</Secondary>
          <Secondary>
            Your access key is kept in the phone's secure storage and is never shown on screen.
          </Secondary>
          <Secondary>Built on Nod v0.11.4, used under the Apache 2.0 licence.</Secondary>
          <Secondary>{TINYASR_NOTICE}</Secondary>
          <Secondary>Silero VAD is used under the MIT License.</Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Licences"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/licences')}
              accessibilityHint="Shows the licence texts of TinyASR and Silero VAD"
            />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export default function SettingsScreen() {
  return (
    <RequireSession>
      <SettingsContent />
    </RequireSession>
  );
}
