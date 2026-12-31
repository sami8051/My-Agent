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

const APP_VERSION = Constants.expoConfig?.version ?? '1.4.0';

function SettingsContent() {
  const { colors, preference, setPreference } = useTheme();
  const { serverUrl, online, refreshNow, signOut, sessionReady } = useApp();
  const [signingOut, setSigningOut] = useState(false);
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
