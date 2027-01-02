import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import { ChevronRight } from 'lucide-react-native';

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
import { ApiError } from '../api/client';
import { useApp } from '../state/AppProvider';
import {
  refreshSharedSettings,
  useSharedSettingsValues,
  writeSharedSetting,
} from '../state/shared-settings';
import { SPOKEN_REPLY_OPTIONS } from '../lib/shared-settings';
import {
  ABOUT_OLDER_SERVER_MESSAGE,
  ABOUT_READ_ERROR,
  aboutFinishLine,
  aboutLastCheckLine,
  aboutProgressLines,
  aboutRestartQuestion,
  aboutUpdateButtonLabel,
  aboutUpdateDisabled,
  aboutUpdateFailed,
  myAgentVersionLine,
  n8nVersionLine,
  nodVersionLine,
  parseMyAgentAbout,
  type MyAgentAbout,
} from '../lib/myagent-about';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, spacing, touchTarget, type as typeScale } from '../theme/tokens';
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
  pauseBackgroundWork,
  readPause,
  resumeBackgroundWork,
} from '../lib/background-work';
import { pauseStore } from '../state/owner-storage';
import {
  THIS_PC_SUBTITLE_DEFAULT,
  parseChromeBrowser,
  parseComputerUse,
  thisPcSubtitle,
} from '../lib/this-pc';
import {
  TRUST_SUBTITLE_DEFAULT,
  parseTrustView,
  trustSubtitle,
} from '../lib/trust';
import { parseSession, profileSummaryLine } from '../lib/account';
import { getSession } from '../api/session';
import {
  DEFAULT_ALWAYS_ACTIVE,
  buildKeepAliveConfig,
  classifyAlwaysActiveStatus,
  getAlwaysActiveStatus,
  loadAlwaysActivePreference,
  requestBatteryUnrestricted,
  saveAlwaysActivePreference,
  startAlwaysActive,
  stopAlwaysActive,
  updateAlwaysActiveConfig,
  type AlwaysActiveStatus,
} from '../lib/always-active';
import { VOICE_SUBTITLE_DEFAULT, parseSpeechSettings, speechSubtitle } from '../lib/voice-settings';
import {
  CHANNELS_SUBTITLE_DEFAULT,
  channelSubtitle,
  parseChannelSettings,
} from '../lib/channels';

const APP_VERSION = Constants.expoConfig?.version ?? '1.4.0';

function SettingsContent() {
  const { colors, preference, setPreference } = useTheme();
  const { serverUrl, online, refreshNow, signOut, sessionReady, api, refreshTick } = useApp();
  const sharedSettings = useSharedSettingsValues();
  const [signingOut, setSigningOut] = useState(false);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [thisPcLine, setThisPcLine] = useState(THIS_PC_SUBTITLE_DEFAULT);
  const [trustLine, setTrustLine] = useState(TRUST_SUBTITLE_DEFAULT);
  const [accountLine, setAccountLine] = useState(profileSummaryLine(null));
  const [voiceLine, setVoiceLine] = useState(VOICE_SUBTITLE_DEFAULT);
  const [channelsLine, setChannelsLine] = useState(CHANNELS_SUBTITLE_DEFAULT);
  const [briefBusy, setBriefBusy] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [pauseNote, setPauseNote] = useState<string | null>(null);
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
  const [alwaysActive, setAlwaysActive] = useState(DEFAULT_ALWAYS_ACTIVE);
  const [alwaysStatus, setAlwaysStatus] = useState<AlwaysActiveStatus | null>(null);
  const [alwaysBusy, setAlwaysBusy] = useState(false);
  const [batteryBusy, setBatteryBusy] = useState(false);
  const [speechLanguage, setSpeechLanguage] = useState<SpeechLanguageChoice>('auto');
  const [about, setAbout] = useState<MyAgentAbout | null>(null);
  const [aboutError, setAboutError] = useState<string | null>(null);
  const [aboutLoading, setAboutLoading] = useState(true);
  const [watchingUpdate, setWatchingUpdate] = useState<{ startedAt: number; sawRunning: boolean } | null>(null);
  const watchingRef = useRef<{ startedAt: number; sawRunning: boolean } | null>(null);
  watchingRef.current = watchingUpdate;
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const [restartBusy, setRestartBusy] = useState(false);
  const [restartNote, setRestartNote] = useState<string | null>(null);

  const loadAbout = useCallback(async () => {
    try {
      const raw = await api.getMyAgentAbout();
      const parsed = parseMyAgentAbout(raw);
      if (!parsed) {
        setAboutError(ABOUT_READ_ERROR);
        return;
      }
      setAbout(parsed);
      setAboutError(null);
      const watching = watchingRef.current;
      if (watching) {
        if (parsed.updateRunning) {
          if (!watching.sawRunning) {
            const next = { ...watching, sawRunning: true };
            watchingRef.current = next;
            setWatchingUpdate(next);
          }
        } else {
          const looked = parsed.lastLook ? Date.parse(parsed.lastLook) : NaN;
          const finished =
            watching.sawRunning ||
            (Number.isFinite(looked) && looked >= watching.startedAt - 5000) ||
            Date.now() - watching.startedAt > 20000;
          if (finished) {
            watchingRef.current = null;
            setWatchingUpdate(null);
          }
        }
      }
    } catch (caught) {
      setAbout(null);
      if (caught instanceof ApiError && (caught.status === 404 || caught.status === 405)) {
        setAboutError(ABOUT_OLDER_SERVER_MESSAGE);
      } else {
        setAboutError(caught instanceof Error && caught.message ? caught.message : ABOUT_READ_ERROR);
      }
    } finally {
      setAboutLoading(false);
    }
  }, [api]);

  useEffect(() => {
    let mounted = true;
    void ensureSpeechLanguageLoaded().then((value) => {
      if (mounted) setSpeechLanguage(value);
    });
    // At once when the screen opens: read the PC copy of About and of the shared settings.
    void loadAbout();
    void refreshSharedSettings(api);
    return () => {
      mounted = false;
    };
  }, [api, loadAbout]);

  useEffect(() => {
    setSpeechLanguage(sharedSettings.voiceLanguage);
  }, [sharedSettings.voiceLanguage]);

  useEffect(() => {
    setNotificationSettings(sharedSettings.notificationSettings);
  }, [sharedSettings.notificationSettings]);

  const updateActive = Boolean(about?.updateRunning || watchingUpdate !== null);
  useEffect(() => {
    if (!updateActive) return undefined;
    // While an update runs, read the progress lines from the PC every 1.5 seconds.
    const timer = setInterval(() => {
      void loadAbout();
    }, 1500);
    return () => clearInterval(timer);
  }, [loadAbout, updateActive]);

  const startUpdate = async () => {
    if (aboutUpdateDisabled(about, watchingUpdate !== null)) return;
    setUpdateNote(null);
    setRestartNote(null);
    const watching = { startedAt: Date.now(), sawRunning: false };
    watchingRef.current = watching;
    setWatchingUpdate(watching);
    try {
      const raw = await api.startMyAgentUpdate();
      const answer = raw && typeof raw === 'object' ? (raw as { ok?: unknown; message?: unknown }) : null;
      if (answer && answer.ok === false) {
        watchingRef.current = null;
        setWatchingUpdate(null);
        setUpdateNote(
          typeof answer.message === 'string' && answer.message.trim()
            ? answer.message.trim()
            : 'The update could not be started.',
        );
        return;
      }
      await loadAbout();
    } catch (caught) {
      watchingRef.current = null;
      setWatchingUpdate(null);
      if (caught instanceof ApiError && (caught.status === 404 || caught.status === 405)) {
        setUpdateNote(ABOUT_OLDER_SERVER_MESSAGE);
      } else {
        setUpdateNote(caught instanceof Error && caught.message ? caught.message : 'The update could not be started.');
      }
    }
  };

  const answerRestart = async (choice: 'now' | 'tonight') => {
    if (restartBusy) return;
    setRestartBusy(true);
    setRestartNote(null);
    try {
      const raw = await api.answerMyAgentRestart(choice);
      const answer = raw && typeof raw === 'object' ? (raw as { ok?: unknown; message?: unknown }) : null;
      if (answer && answer.ok === false) {
        setRestartNote(
          typeof answer.message === 'string' && answer.message.trim()
            ? answer.message.trim()
            : 'The update could not be answered.',
        );
        return;
      }
      setRestartNote(choice === 'now' ? 'My Agent will restart now.' : 'My Agent will restart tonight.');
      await loadAbout();
    } catch (caught) {
      setRestartNote(caught instanceof Error && caught.message ? caught.message : 'The update could not be answered.');
    } finally {
      setRestartBusy(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    void api
      .getSchedules()
      .then((list) => {
        if (mounted) setSchedules(Array.isArray(list) ? list : []);
      })
      .catch(() => undefined);
    void readPause(pauseStore, serverUrl).then((record) => {
      if (mounted) setPaused(record !== null);
    });
    return () => {
      mounted = false;
    };
  }, [api, refreshTick, serverUrl]);

  useEffect(() => {
    let mounted = true;
    void Promise.allSettled([api.getComputerUse(), api.getChromeBrowser()]).then(([computer, chrome]) => {
      if (!mounted) return;
      const computerUse = computer.status === 'fulfilled' ? parseComputerUse(computer.value) : null;
      const chromeState = chrome.status === 'fulfilled' ? parseChromeBrowser(chrome.value) : null;
      setThisPcLine(thisPcSubtitle(computerUse, chromeState));
    });
    return () => {
      mounted = false;
    };
  }, [api, refreshTick]);

  useEffect(() => {
    let mounted = true;
    void api
      .getTrust()
      .then((raw) => {
        if (!mounted) return;
        setTrustLine(trustSubtitle(parseTrustView(raw)));
      })
      .catch(() => {
        // Older servers and offline starts keep the calm default subtitle.
        if (mounted) setTrustLine(TRUST_SUBTITLE_DEFAULT);
      });
    return () => {
      mounted = false;
    };
  }, [api, refreshTick]);

  useEffect(() => {
    let mounted = true;
    void api
      .getSession()
      .then((raw) => {
        if (!mounted) return;
        const session = parseSession(raw);
        setAccountLine(session ? profileSummaryLine(session) : profileSummaryLine(null));
      })
      .catch(() => {
        // Older servers and offline starts keep the calm fallback line.
        if (mounted) setAccountLine(profileSummaryLine(null));
      });
    return () => {
      mounted = false;
    };
  }, [api, refreshTick]);

  useEffect(() => {
    let mounted = true;
    void api
      .getSpeech()
      .then((raw) => {
        if (!mounted) return;
        const speech = parseSpeechSettings(raw);
        setVoiceLine(speech ? speechSubtitle(speech) : VOICE_SUBTITLE_DEFAULT);
      })
      .catch(() => {
        // Older servers and offline starts keep the calm default subtitle.
        if (mounted) setVoiceLine(VOICE_SUBTITLE_DEFAULT);
      });
    return () => {
      mounted = false;
    };
  }, [api, refreshTick]);

  useEffect(() => {
    let mounted = true;
    void api
      .getChannelSettings()
      .then((raw) => {
        if (!mounted) return;
        const channels = parseChannelSettings(raw);
        setChannelsLine(channels ? channelSubtitle(channels) : CHANNELS_SUBTITLE_DEFAULT);
      })
      .catch(() => {
        // Older servers and offline starts keep the calm default subtitle.
        if (mounted) setChannelsLine(CHANNELS_SUBTITLE_DEFAULT);
      });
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
    if (pauseBusy || !serverUrl) return;
    setPauseBusy(true);
    setPauseNote(null);
    try {
      const change = nextPaused ? pauseBackgroundWork : resumeBackgroundWork;
      const { failed } = await change(api, pauseStore, serverUrl);
      if (failed.length) setPauseNote(`${nextPaused ? 'Still on' : 'Still off'}: ${failed.join(', ')}.`);
    } catch (caught) {
      setPauseNote(caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      setPaused((await readPause(pauseStore, serverUrl)) !== null);
      const list = await api.getSchedules().catch(() => null);
      if (Array.isArray(list)) setSchedules(list);
      setPauseBusy(false);
    }
  };

  const changeSpeechLanguage = async (next: SpeechLanguageChoice) => {
    setSpeechLanguage(next);
    setSpeechLanguage(await saveSpeechLanguageChoice(next));
  };

  const restartQuestion = aboutRestartQuestion(about);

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
    const refreshAlways = () => {
      void getAlwaysActiveStatus().then((status) => {
        if (mounted) setAlwaysStatus(status);
      });
    };
    void loadAlwaysActivePreference().then((value) => {
      if (mounted) setAlwaysActive(value);
    });
    refreshAlways();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh();
        refreshAlways();
      }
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
    const session = getSession();
    if (session && alwaysActive) {
      const config = buildKeepAliveConfig({
        baseUrl: session.baseUrl,
        token: session.token,
        messagesEnabled: next.messages,
        remindersEnabled: next.reminders,
      });
      if (config) void updateAlwaysActiveConfig(config);
    }
  };

  const changeAlwaysActive = async (next: boolean) => {
    if (alwaysBusy) return;
    setAlwaysBusy(true);
    try {
      setAlwaysActive(next);
      await saveAlwaysActivePreference(next);
      const session = getSession();
      if (!next || !session) {
        await stopAlwaysActive(true);
      } else {
        const settings = await loadNotificationSettings();
        const config = buildKeepAliveConfig({
          baseUrl: session.baseUrl,
          token: session.token,
          messagesEnabled: settings.messages,
          remindersEnabled: settings.reminders,
        });
        if (config) await startAlwaysActive(config);
      }
      setAlwaysStatus(await getAlwaysActiveStatus());
    } finally {
      setAlwaysBusy(false);
    }
  };

  const allowUnrestrictedBattery = async () => {
    if (batteryBusy) return;
    setBatteryBusy(true);
    try {
      await requestBatteryUnrestricted();
      setAlwaysStatus(await getAlwaysActiveStatus());
    } finally {
      setBatteryBusy(false);
    }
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
  const alwaysLine = alwaysStatus ? classifyAlwaysActiveStatus(alwaysStatus) : null;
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
          <Heading>Account & profile</Heading>
          <Secondary>{accountLine}</Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Account & profile"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/account')}
              accessibilityHint="Opens your profile, setup steps and access key"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Shared spaces</Heading>
          <Secondary>
            Separate spaces per phone and shared spaces with Can View, Can Use or Can Edit Code
          </Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Shared spaces"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/spaces')}
              accessibilityHint="Opens shared spaces and per-phone profiles"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Agent tools</Heading>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Agent Studio"
            accessibilityHint="Opens workflows, 3-layer memory, knowledge search and traces"
            onPress={() => router.push('/agent-studio')}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              minHeight: touchTarget,
              paddingVertical: spacing.xs,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ ...typeScale.message, color: colors.ink }}>Agent Studio</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                Workflows, 3-layer memory, knowledge search and traces
              </Text>
            </View>
            <ChevronRight size={22} color={colors.inkMuted} strokeWidth={1.75} />
          </Pressable>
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
              <Text style={{ ...typeScale.message, color: colors.ink }}>Always active in background</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                Keeps a quiet connection to your PC so replies, approvals and reminders arrive right
                away, even when the app is closed or after a restart.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Always active in background"
              value={alwaysActive}
              disabled={alwaysBusy}
              onValueChange={(value) => void changeAlwaysActive(value)}
              trackColor={{ false: colors.line, true: colors.surfaceSage }}
              thumbColor={alwaysActive ? colors.accent : colors.inkMuted}
            />
          </View>
          {alwaysLine ? (
            <Text
              style={{
                ...typeScale.caption,
                color: alwaysLine.tone === 'attention' ? colors.attention : colors.inkMuted,
              }}
            >
              {alwaysLine.headline}. {alwaysLine.detail}
            </Text>
          ) : null}
          {alwaysActive && alwaysStatus && !alwaysStatus.batteryUnrestricted ? (
            <View style={{ flexDirection: 'row' }}>
              <Button
                label="Allow unrestricted battery"
                variant="outline"
                fullWidth={false}
                loading={batteryBusy}
                onPress={() => void allowUnrestrictedBattery()}
                accessibilityHint="Lets My Agent keep its quiet connection to your PC while the phone saves battery"
              />
            </View>
          ) : null}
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
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Spoken replies</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {SPOKEN_REPLY_OPTIONS.map((option) => (
              <ChoiceChip
                key={option.id}
                label={option.label}
                selected={sharedSettings.spokenReply === option.id}
                onPress={() => writeSharedSetting('spokenReply', option.id)}
                accessibilityHint="Keeps the spoken-reply choice in step with My Agent on your PC"
              />
            ))}
          </View>
          <Secondary>{voiceLine}</Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Voices & audio"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/voice')}
              accessibilityHint="Opens available voices, try-out preview and on-device audio"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Phone tools</Heading>
          <Secondary>Calendar, alarms and Health Connect (off by default)</Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Phone tools"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/phone-tools')}
              accessibilityHint="Opens Calendar, alarms and Health Connect switches and recent activity"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Phone messages</Heading>
          <Secondary>
            Notifications and SMS for chosen apps (codes and bank messages stay on this phone)
          </Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Phone messages"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/phone-messages')}
              accessibilityHint="Opens the Phone messages switches, chosen apps and on-phone filter check"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Tools it added</Heading>
          <Secondary>Tools and skills My Agent added, with approval, removal and unused cleanup</Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Tools it added"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/toolbox')}
              accessibilityHint="Opens installed tools and skills with approval and removal"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Channels</Heading>
          <Secondary>{channelsLine}</Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Channels"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/channels')}
              accessibilityHint="Opens Telegram, WhatsApp and other channel settings"
            />
          </View>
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
          <Heading>This PC</Heading>
          <Secondary>{thisPcLine}</Secondary>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="This PC — live control"
            accessibilityHint="Live screen, Take over and commands (requires screen lock)"
            onPress={() => router.push('/computer-control')}
            style={{ minHeight: 48, justifyContent: 'center', gap: 2, paddingVertical: spacing.xs }}
          >
            <Text style={{ ...typeScale.message, color: colors.ink }}>This PC — live control</Text>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              Live screen, Take over and commands (requires screen lock)
            </Text>
          </Pressable>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="This PC"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/this-pc')}
              accessibilityHint="Opens Computer use, Your Chrome and kept-out folders on your PC"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Activity & trust</Heading>
          <Secondary>{trustLine}</Secondary>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Activity & trust"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/trust')}
              accessibilityHint="Opens spending limits, activity, traces and prepared work"
            />
            <Button
              label="Privacy"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/privacy')}
              accessibilityHint="Opens the privacy notice and phone storage notes"
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Passwords & cards</Heading>
          <Secondary>
            Saved logins and cards on your PC. Opens with fingerprint or screen lock, and nothing
            is kept on this phone.
          </Secondary>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Passwords & cards"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/vault')}
              accessibilityHint="Opens saved logins and cards, locked until you confirm it is you"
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
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs }}>
            <Button
              label="Change access key"
              variant="outline"
              fullWidth={false}
              onPress={() => router.push('/account?tab=key')}
              accessibilityHint="Opens the secure form to change the saved access key"
            />
            {sessionReady ? (
              <Button
                label="Sign out"
                variant="outline"
                fullWidth={false}
                loading={signingOut}
                onPress={confirmSignOut}
                accessibilityHint="Removes the saved address and access key from this phone"
              />
            ) : null}
          </View>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>About</Heading>
          <Secondary>My Agent for Android, version {APP_VERSION}.</Secondary>
          <Secondary>
            Your access key is kept in the phone's secure storage and is never shown on screen.
          </Secondary>
          <View style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Nod on your PC</Text>
            <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
              {aboutLoading ? 'Loading…' : nodVersionLine(about)}
            </Text>
          </View>
          <View style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>n8n on your PC</Text>
            <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
              {aboutLoading ? 'Loading…' : n8nVersionLine(about)}
            </Text>
          </View>
          <View style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>My Agent on your PC</Text>
            <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
              {aboutLoading ? 'Loading…' : myAgentVersionLine(about)}
            </Text>
          </View>
          {aboutError ? <Secondary>{aboutError}</Secondary> : null}
          <View style={{ gap: spacing.xs }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Last update check</Text>
            <Text style={{ ...typeScale.message, color: colors.ink }}>
              {aboutLoading ? 'Loading…' : aboutLastCheckLine(about)}
            </Text>
            <View style={{ flexDirection: 'row' }}>
              <Button
                label={aboutUpdateButtonLabel(about, watchingUpdate !== null)}
                variant="outline"
                fullWidth={false}
                disabled={aboutUpdateDisabled(about, watchingUpdate !== null)}
                onPress={() => void startUpdate()}
                accessibilityHint="Update now starts the update task on your PC"
              />
            </View>
          </View>
          {updateActive ? (
            <View accessibilityLiveRegion="polite" style={{ gap: 2 }}>
              {aboutProgressLines(about).length > 0 ? (
                aboutProgressLines(about).map((line, index) => (
                  <Text key={`${index}:${line}`} style={{ ...typeScale.secondary, color: colors.ink }}>
                    {line}
                  </Text>
                ))
              ) : (
                <Text style={{ ...typeScale.secondary, color: colors.ink }}>Checking…</Text>
              )}
            </View>
          ) : null}
          {updateNote ? <Text style={{ ...typeScale.caption, color: colors.attention }}>{updateNote}</Text> : null}
          {!aboutLoading && !updateActive && about && about.lastResult ? (
            aboutUpdateFailed(about) ? (
              <Text accessibilityRole="alert" style={{ ...typeScale.secondaryMedium, color: colors.attention }}>
                An update failed. {about.lastResult}
              </Text>
            ) : (
              <Secondary>{aboutFinishLine(about)}</Secondary>
            )
          ) : null}
          {restartQuestion ? (
            <View
              style={{
                gap: spacing.sm,
                borderWidth: hairline,
                borderColor: colors.line,
                borderRadius: 12,
                padding: spacing.md,
              }}
            >
              <Text style={{ ...typeScale.message, color: colors.ink }}>{restartQuestion}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Now"
                  fullWidth={false}
                  loading={restartBusy}
                  disabled={restartBusy}
                  onPress={() => void answerRestart('now')}
                  accessibilityHint="Restarts My Agent now"
                />
                <Button
                  label="Tonight"
                  variant="outline"
                  fullWidth={false}
                  disabled={restartBusy}
                  onPress={() => void answerRestart('tonight')}
                  accessibilityHint="Waits and restarts My Agent tonight"
                />
              </View>
            </View>
          ) : null}
          {restartNote ? <Secondary>{restartNote}</Secondary> : null}
          <Secondary>Built on Nod, used under the Apache 2.0 licence.</Secondary>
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
