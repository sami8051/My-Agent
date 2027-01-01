// One module owns all notification work: channels, permission, reminders,
// message announcements, settings and the background task registration.

import { AppState as RNAppState, Linking, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { createClientFor, MyAppsError } from '../api/client';
import { getSession, loadSession } from '../api/session';
import type { AppState as NodState, Bot, Message, MessageApproval } from '../api/types';
import type { MyAppReminder } from '../lib/my-apps-api';
import {
  chooseReminderDiff,
  diffScheduled,
  isReminderNotificationId,
  MESSAGE_IDENTIFIER_PREFIX,
  reminderNotificationIds,
  shouldFallBackToLegacyReminders,
  shouldRescheduleAllReminders,
  syncStillCurrent,
  type SyncIdentity,
} from '../lib/notifications-diff.ts';
import { chooseAnnouncements, mergeSeenInApp, type AnnounceChat } from '../lib/messages-announce.ts';
import { nextTimesForAll } from '../lib/reminders-schedule.ts';
import { foregroundNotificationOptions } from '../lib/foreground-reminder.ts';
import { askedAfterPermissionQuestion, decideReminderPermission } from '../lib/reminder-permission.ts';
import { isoDayOfWeek } from '../lib/my-apps-layout.ts';
import { pruneRemembered, type RememberedMap } from '../lib/my-apps-actions.ts';
import { cacheWithReminders } from '../lib/my-apps-cache.ts';
import { updateMyAppsCache } from '../state/my-apps-cache';
import { uuidv4 } from '../lib/ids.ts';
import { getAlwaysActiveStatus, markAlwaysActiveSeen, stopAlwaysActive } from '../lib/always-active';
import {
  applyQueueToReminders,
  BUTTON_ACTIONS,
  createPressDeduper,
  REMINDER_CATEGORY,
} from '../lib/reminder-actions.ts';
import { localTimeKey, planAllRings, type FullReminder } from '../lib/reminders-plan.ts';
import { notificationResponseToken, planReminderPress, type PressScheduledEntry } from '../lib/reminder-press.ts';
import {
  ACTION_APPROVE,
  ACTION_DENY,
  ACTION_REPLY,
  APPROVAL_ACTION_CATEGORY,
  APPROVAL_CHANGED_REFUSAL,
  APPROVAL_OPEN_ONLY_CATEGORY,
  MESSAGE_REPLY_CATEGORY,
  classifyApprovalForNotification,
  validateApprovalStillCurrent,
  validateInlineReply,
  type ApprovalClassification,
  type ApprovalNotificationInput,
  type LiveApproval,
} from '../lib/notif-reply.ts';
import { buildApprovalPayload, buildMessagePayload } from '../lib/payloads';
import {
  MESSAGE_CHANNEL,
  REMINDER_CHANNEL,
  parseReminderSnapshot,
  planRingSchedule,
  planSnapshotReschedule,
  serializeReminderSnapshot,
  type ReminderSnapshot,
  type RingSchedulePlan,
  type ScheduledReminderEntry,
} from '../lib/reminder-sync.ts';
import { jobsNeedingNotification } from '../lib/make.ts';
import { buildTodayWidgetItems, clearAllWidgets, syncTodayWidget } from '../lib/widgets.ts';
import { writeSharedSetting } from '../state/shared-settings';
import {
  acceptReminderPress,
  clearReminderQueue,
  enqueueReminderChange,
  flushReminderQueue,
  readReminderQueue,
} from './reminder-queue';

export const CHANNEL_REMINDERS = REMINDER_CHANNEL;
export const CHANNEL_MESSAGES = MESSAGE_CHANNEL;
export const BACKGROUND_TASK_NAME = 'my-agent-my-apps-sync';
export const REMINDER_ACTIONS_TASK = 'my-agent-reminder-actions';
const JOB_NOTIFIED_KEY = 'myagent.media.notifiedJobs';

const SETTINGS_KEY = 'myagent.notifications.settings';
const ASKED_KEY = 'myagent.notifications.asked';
const LAST_LOOK_KEY = 'myagent.notifications.lastLook';
const SEEN_IN_APP_KEY = 'myagent.notifications.seenInApp';
const REMEMBERED_KEY = 'myagent.myApps.rememberedButtons';
const RUN_TIMES_KEY = 'myagent.myApps.buttonRuns';
const REMINDER_FAILURE_KEY = 'myagent.notifications.reminderFailure';
const REMINDER_SNAPSHOT_KEY = 'myagent.notifications.remindersSnapshot.v1';
const LAST_RESPONSE_KEY = 'myagent.notifications.lastResponses.v1';

export interface NotificationSettings {
  reminders: boolean;
  messages: boolean;
}

const DEFAULT_SETTINGS: NotificationSettings = { reminders: true, messages: true };

let configured = false;
let syncChain: Promise<void> = Promise.resolve();
// True after the first sync in this process with the app in front.
let firstForegroundSyncDone = false;
// Incremented on sign-out. A running sync stops when it no longer matches.
let syncGeneration = 0;
// One promise chain for the "seen in app" map, so overlapping writes keep both chats.
let seenWriteChain: Promise<void> = Promise.resolve();
// One promise chain for handled notification response tokens (persisted dedupe).
let responseChain: Promise<unknown> = Promise.resolve();

function safeGet(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key).catch(() => null);
}

function safeSet(key: string, value: string): Promise<void> {
  return SecureStore.setItemAsync(key, value).catch(() => undefined);
}

function safeDelete(key: string): Promise<void> {
  return SecureStore.deleteItemAsync(key).catch(() => undefined);
}

/** Sets the foreground handler and creates the two channels. Safe to call more than once. */
export function configureNotifications(): void {
  if (configured) return;
  configured = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        const data = (notification?.request?.content?.data ?? {}) as Record<string, unknown>;
        return foregroundNotificationOptions({
          kind: typeof data.kind === 'string' ? data.kind : null,
          inFront: RNAppState.currentState === 'active',
        });
      },
    });
  } catch {
    // Notifications unavailable in this runtime.
  }
  void Notifications.setNotificationCategoryAsync(REMINDER_CATEGORY, [
    { identifier: 'done', buttonTitle: 'Done', options: { opensAppToForeground: false } },
    { identifier: 'in-hour', buttonTitle: 'In 1 hour', options: { opensAppToForeground: false } },
    { identifier: 'tomorrow', buttonTitle: 'Tomorrow', options: { opensAppToForeground: false } },
  ]).catch(() => undefined);
  void Notifications.setNotificationCategoryAsync(MESSAGE_REPLY_CATEGORY, [
    {
      identifier: ACTION_REPLY,
      buttonTitle: 'Reply',
      textInput: { submitButtonTitle: 'Send', placeholder: 'Reply…' },
      options: { opensAppToForeground: false },
    },
  ]).catch(() => undefined);
  void Notifications.setNotificationCategoryAsync(APPROVAL_ACTION_CATEGORY, [
    {
      identifier: ACTION_APPROVE,
      buttonTitle: 'Approve',
      options: { opensAppToForeground: false, isAuthenticationRequired: true },
    },
    {
      identifier: ACTION_DENY,
      buttonTitle: "Don't",
      options: { opensAppToForeground: false, isDestructive: true },
    },
  ]).catch(() => undefined);
  void Notifications.setNotificationCategoryAsync(APPROVAL_OPEN_ONLY_CATEGORY, [
    { identifier: 'open', buttonTitle: 'Open', options: { opensAppToForeground: true } },
  ]).catch(() => undefined);
  void Notifications.registerTaskAsync(REMINDER_ACTIONS_TASK).catch(() => undefined);
  if (Platform.OS === 'android') {
    void Notifications.setNotificationChannelAsync(CHANNEL_REMINDERS, {
      name: 'Reminders',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
      vibrationPattern: [0, 250, 250, 250],
    }).catch(() => undefined);
    void Notifications.setNotificationChannelAsync(CHANNEL_MESSAGES, {
      name: 'Messages',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
    }).catch(() => undefined);
  }
}

export async function loadNotificationSettings(): Promise<NotificationSettings> {
  const raw = await safeGet(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<NotificationSettings>;
    return {
      reminders: parsed.reminders !== false,
      messages: parsed.messages !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveNotificationSettings(patch: Partial<NotificationSettings>): Promise<NotificationSettings> {
  const current = await loadNotificationSettings();
  const next = { ...current, ...patch };
  await safeSet(SETTINGS_KEY, JSON.stringify(next));
  // The server keeps the truth (TASK-19W 1); the saved key is the offline copy.
  writeSharedSetting('notificationSettings', next);
  return next;
}

export type NotificationPermissionState = 'granted' | 'denied' | 'undetermined';

export interface NotificationPermissionInfo {
  granted: boolean;
  canAskAgain: boolean;
  status: NotificationPermissionState;
}

export async function getNotificationPermissionInfo(): Promise<NotificationPermissionInfo> {
  try {
    const permissions = await Notifications.getPermissionsAsync();
    const granted = permissions.status === 'granted' || permissions.granted === true;
    const status: NotificationPermissionState = granted
      ? 'granted'
      : permissions.status === 'denied'
        ? 'denied'
        : 'undetermined';
    return { granted, canAskAgain: permissions.canAskAgain !== false, status };
  } catch {
    return { granted: false, canAskAgain: true, status: 'undetermined' };
  }
}

export async function getNotificationPermissionState(): Promise<NotificationPermissionState> {
  return (await getNotificationPermissionInfo()).status;
}

async function askNotificationPermission(): Promise<{ shown: boolean; granted: boolean }> {
  try {
    const permissions = await Notifications.requestPermissionsAsync();
    // One place remembers "asked" for both Settings and the reminder sync,
    // and only after the question was really shown.
    const previous = (await safeGet(ASKED_KEY)) === '1';
    if (askedAfterPermissionQuestion(true, previous)) await safeSet(ASKED_KEY, '1');
    return { shown: true, granted: permissions.status === 'granted' || permissions.granted === true };
  } catch {
    return { shown: false, granted: false };
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  const result = await askNotificationPermission();
  return result.granted;
}

/** Opens this app's notification settings on the phone. */
export async function openNotificationSettings(): Promise<boolean> {
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}

/**
 * Asks for notification permission the first time there is an upcoming
 * reminder, only while the app is in front. Returns true when the question was
 * shown and the owner allowed notifications. "Asked" is remembered only after
 * the question was really shown.
 */
export async function maybeAskReminderPermission(input: {
  hasUpcomingReminder: boolean;
  inFront?: boolean;
  fromBackground?: boolean;
}): Promise<boolean> {
  const inFront = input.inFront ?? RNAppState.currentState === 'active';
  const fromBackground = input.fromBackground === true;
  if (!input.hasUpcomingReminder || !inFront || fromBackground) return false;
  const info = await getNotificationPermissionInfo();
  const asked = (await safeGet(ASKED_KEY)) === '1';
  const decision = decideReminderPermission({
    hasUpcomingReminder: input.hasUpcomingReminder,
    inFront,
    fromBackground,
    granted: info.granted,
    canAskAgain: info.canAskAgain,
    asked,
  });
  if (decision === 'none') return false;
  if (decision === 'mark_asked') {
    await safeSet(ASKED_KEY, '1');
    return false;
  }
  const result = await askNotificationPermission();
  return result.granted;
}

export async function readReminderSyncFailure(): Promise<boolean> {
  return (await safeGet(REMINDER_FAILURE_KEY)) === '1';
}

async function writeReminderSyncFailure(failed: boolean): Promise<void> {
  await safeSet(REMINDER_FAILURE_KEY, failed ? '1' : '0');
}

export async function readSeenInApp(): Promise<Record<string, string>> {
  const raw = await safeGet(SEEN_IN_APP_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** AppProvider marks what it knows is on screen. The background task reads this map. */
export function markChatSeenInApp(chat: string, messageId: string): Promise<void> {
  if (!chat || !messageId) return Promise.resolve();
  const run = seenWriteChain.catch(() => undefined).then(async () => {
    const current = await readSeenInApp();
    const next = mergeSeenInApp(current, chat, messageId);
    if (next !== current) await safeSet(SEEN_IN_APP_KEY, JSON.stringify(next));
    await markAlwaysActiveSeen(chat, messageId);
  });
  seenWriteChain = run;
  return run;
}

async function readLastLook(): Promise<Record<string, string> | null> {
  const raw = await safeGet(LAST_LOOK_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function loadRememberedButtons(): Promise<RememberedMap> {
  const raw = await safeGet(REMEMBERED_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as RememberedMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveRememberedButtons(map: RememberedMap): Promise<void> {
  await safeSet(REMEMBERED_KEY, JSON.stringify(map));
}

export async function pruneRememberedButtonsForApp(
  appId: string,
  actions: Array<{ id: string; prompt: string }>,
): Promise<void> {
  const current = await loadRememberedButtons();
  const next = pruneRemembered(current, appId, actions);
  if (next !== current) await saveRememberedButtons(next);
}

export async function loadButtonRunTimes(): Promise<Record<string, number[]>> {
  const raw = await safeGet(RUN_TIMES_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, number[]>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveButtonRunTimes(map: Record<string, number[]>): Promise<void> {
  await safeSet(RUN_TIMES_KEY, JSON.stringify(map));
}

function reminderInput(reminder: MyAppReminder) {
  return {
    id: reminder.id,
    appId: reminder.appId,
    text: reminder.text,
    date: reminder.date,
    time: reminder.time,
    repeat: reminder.repeat,
    days: reminder.days,
  };
}

async function pushTodayWidget(
  api: ReturnType<typeof createClientFor>,
  reminders: ReadonlyArray<FullReminder | MyAppReminder>,
  stillCurrent: () => boolean,
): Promise<void> {
  try {
    const schedules = await api.getSchedules().catch(() => []);
    if (!stillCurrent()) return;
    const items = buildTodayWidgetItems({
      reminders,
      schedules: Array.isArray(schedules) ? schedules : [],
      now: new Date(),
    });
    await syncTodayWidget(items);
  } catch {
    // The widget is best effort and never fails a notification sync.
  }
}

async function syncReminders(
  reminders: MyAppReminder[],
  enabled: boolean,
  rescheduleAll: boolean,
  server: string,
  stillCurrent: () => boolean,
): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  if (!stillCurrent()) return;
  const scheduledIds = scheduled.map((request) => request.identifier);
  if (!enabled) {
    // Legacy path: cancel every reminder alarm, including any todo: reminder.
    for (const identifier of reminderNotificationIds(scheduledIds)) {
      if (!stillCurrent()) return;
      await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
    }
    if (stillCurrent()) await writeReminderSyncFailure(false);
    return;
  }
  const now = new Date();
  const snapshotReminders: FullReminder[] = reminders.map((reminder) => ({
    id: reminder.id,
    appId: reminder.appId ?? null,
    text: reminder.text,
    date: reminder.date,
    time: reminder.time,
    repeat: reminder.repeat,
    ...(reminder.days ? { days: reminder.days } : {}),
    kind: 'timed' as const,
    state: 'open' as const,
  }));
  if (stillCurrent()) {
    await saveReminderSnapshot({
      server,
      reminders: snapshotReminders,
      todos: [],
      dailyAt: null,
      savedAt: now.toISOString(),
    });
  }
  const wanted = nextTimesForAll(reminders.map(reminderInput), now);
  const diff = chooseReminderDiff(wanted.map((time) => time.identifier), scheduledIds, rescheduleAll);
  for (const identifier of diff.cancel) {
    if (!stillCurrent()) return;
    await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  }
  const wantedById = new Map(wanted.map((time) => [time.identifier, time]));
  const reminderById = new Map(reminders.map((reminder) => [reminder.id, reminder]));
  let failed = false;
  for (const identifier of diff.add) {
    // After sign-out nothing new may be scheduled.
    if (!stillCurrent()) return;
    const time = wantedById.get(identifier);
    if (!time) continue;
    const owner = reminderById.get(time.reminderId);
    try {
      await Notifications.scheduleNotificationAsync({
        identifier,
        content: {
          title: 'Reminder',
          body: time.text,
          sound: 'default',
          data: {
            kind: 'reminder',
            reminderId: time.reminderId,
            appId: time.appId,
            ringKind: 'reminder',
            askKeep: false,
            at: time.at.toISOString(),
            repeat: time.repeat,
            time: owner?.time ?? localTimeKey(time.at),
            targetKind: 'timed',
            server,
          },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: time.at,
          channelId: CHANNEL_REMINDERS,
        },
      });
    } catch {
      // Keep going with the other reminders; remember the failure and try again next sync.
      failed = true;
    }
  }
  await writeReminderSyncFailure(failed);
}

function isReminderId(identifier: string): boolean {
  return isReminderNotificationId(identifier);
}

async function saveReminderSnapshot(snapshot: ReminderSnapshot): Promise<void> {
  await safeSet(REMINDER_SNAPSHOT_KEY, serializeReminderSnapshot(snapshot));
}

async function readReminderSnapshot(): Promise<ReminderSnapshot | null> {
  return parseReminderSnapshot(await safeGet(REMINDER_SNAPSHOT_KEY));
}

async function cancelReminderScheduled(stillCurrent: () => boolean): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  for (const request of scheduled) {
    if (!isReminderId(request.identifier)) continue;
    if (!stillCurrent()) return;
    await Notifications.cancelScheduledNotificationAsync(request.identifier).catch(() => undefined);
  }
  if (stillCurrent()) await writeReminderSyncFailure(false);
}

async function readScheduledEntries(): Promise<{
  requests: Notifications.NotificationRequest[];
  entries: ScheduledReminderEntry[];
}> {
  const requests = await Notifications.getAllScheduledNotificationsAsync().catch(() => []);
  const entries: ScheduledReminderEntry[] = requests.map((request) => {
    const data = (request.content?.data ?? {}) as Record<string, unknown>;
    return {
      identifier: request.identifier,
      at: typeof data.at === 'string' ? data.at : null,
    };
  });
  return { requests, entries };
}

function scheduledPressEntries(requests: Notifications.NotificationRequest[]): PressScheduledEntry[] {
  return requests.map((request) => {
    const data = (request.content?.data ?? {}) as Record<string, unknown>;
    return {
      identifier: request.identifier,
      reminderId: typeof data.reminderId === 'string' && data.reminderId ? data.reminderId : null,
      at: typeof data.at === 'string' ? data.at : null,
    };
  });
}

/** Runs one ring plan: cancels first, then schedules every ring in the plan. */
async function runRingSchedule(plan: RingSchedulePlan, stillCurrent: () => boolean): Promise<boolean> {
  let failed = false;
  for (const identifier of plan.cancel) {
    if (!stillCurrent()) return failed;
    await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  }
  for (const op of plan.schedule) {
    if (!stillCurrent()) return failed;
    try {
      await Notifications.scheduleNotificationAsync({
        identifier: op.identifier,
        content: {
          title: op.title,
          body: op.body,
          sound: op.sound,
          ...(op.categoryIdentifier ? { categoryIdentifier: op.categoryIdentifier } : {}),
          data: op.data,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(op.at),
          channelId: op.channelId,
        },
      });
    } catch {
      failed = true;
    }
  }
  return failed;
}

async function rescheduleFromSnapshotOnce(): Promise<void> {
  let session = getSession();
  if (!session) {
    await loadSession().catch(() => null);
    session = getSession();
  }
  if (!session) return;
  const baseUrl = session.baseUrl;
  const generation = syncGeneration;
  const stillCurrent = () => syncGeneration === generation && getSession()?.baseUrl === baseUrl;
  const snapshot = await readReminderSnapshot();
  if (!snapshot || snapshot.server !== baseUrl) return;
  const settings = await loadNotificationSettings();
  if (!stillCurrent()) return;
  const { entries } = await readScheduledEntries();
  const queue = await readReminderQueue();
  if (!stillCurrent()) return;
  const plan = planSnapshotReschedule({
    snapshot,
    queue,
    scheduled: entries,
    enabled: settings.reminders,
    now: new Date(),
  });
  const failed = await runRingSchedule(plan, stillCurrent);
  if (stillCurrent()) await writeReminderSyncFailure(failed);
}

/** Re-plans all rings from the stored snapshot after a clock or time-zone change (no server call). */
export function rescheduleNotificationsForTimeChange(): Promise<void> {
  const run = syncChain
    .catch(() => undefined)
    .then(() => rescheduleFromSnapshotOnce().catch(() => undefined));
  syncChain = run;
  return run;
}

/** Persisted token dedupe: the same response is handled once; a later ring with the same identifier is accepted. */
export function claimNotificationResponseToken(token: string): Promise<boolean> {
  if (!token) return Promise.resolve(false);
  const run = responseChain.catch(() => undefined).then(async () => {
    const raw = await safeGet(LAST_RESPONSE_KEY);
    let seen: string[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) seen = parsed.filter((value): value is string => typeof value === 'string');
      } catch {
        seen = [];
      }
    }
    const deduper = createPressDeduper(seen, 100);
    if (!deduper.accept(token)) return false;
    const next = [...seen, token].slice(-100);
    await safeSet(LAST_RESPONSE_KEY, JSON.stringify(next));
    return true;
  });
  responseChain = run.catch(() => undefined);
  return run;
}

/**
 * A notification button press: queue the change for this server, remove the shown
 * notification and the rings this press replaces, schedule the new ring for a
 * snooze, then send. The same path serves the background task, an app tap and
 * the foreground reminder card.
 */
export async function handleReminderNotificationResponse(response: Notifications.NotificationResponse): Promise<boolean> {
  const actionIdentifier = response.actionIdentifier;
  if (!(BUTTON_ACTIONS as readonly string[]).includes(actionIdentifier)) return false;
  const request = response.notification.request;
  const identifier = request.identifier;
  const data = (request.content.data ?? {}) as Record<string, unknown>;
  try {
    let session = getSession();
    if (!session) {
      await loadSession().catch(() => null);
      session = getSession();
    }
    if (!session) return true;
    const requests = await Notifications.getAllScheduledNotificationsAsync().catch(() => []);
    const now = new Date();
    const plan = planReminderPress({
      actionIdentifier,
      identifier,
      occurrence: String(response.notification.date ?? data.at ?? ''),
      data,
      server: session.baseUrl,
      now,
      clientId: uuidv4(),
      scheduled: scheduledPressEntries(requests),
      title: typeof request.content.title === 'string' ? request.content.title : undefined,
      body: typeof request.content.body === 'string' ? request.content.body : undefined,
    });
    if (!plan) return true;
    if (!(await acceptReminderPress(plan.key))) return true;
    // Queue first: after this the change cannot be lost, even if the PC is off.
    await enqueueReminderChange(plan.change);
    // Remove the shown notification at once.
    for (const id of plan.dismiss) {
      await Notifications.dismissNotificationAsync(id).catch(() => undefined);
    }
    // Cancel the rings this press replaces.
    for (const id of plan.cancel) {
      await Notifications.cancelScheduledNotificationAsync(id).catch(() => undefined);
    }
    // Set the snooze ring on the phone without the PC.
    for (const ring of plan.schedule) {
      await Notifications.scheduleNotificationAsync({
        identifier: ring.identifier,
        content: {
          title: ring.title,
          body: ring.body,
          sound: 'default',
          categoryIdentifier: REMINDER_CATEGORY,
          data: ring.data,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: ring.at,
          channelId: CHANNEL_REMINDERS,
        },
      }).catch(() => undefined);
    }
    try {
      const api = createClientFor(session.baseUrl, session.token);
      await flushReminderQueue(api, session.baseUrl);
    } catch {
      // Still offline: the change stays in the durable queue for the next sync.
    }
    await syncNotifications();
    return true;
  } finally {
    await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
  }
}

async function postPlainNotification(identifier: string, body: string): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: 'My Agent',
      body,
      sound: 'default',
      data: { kind: 'notice' },
    },
    trigger: null,
  }).catch(() => undefined);
}

/**
 * Reply, Approve or Don't from a message or approval notification.
 * Approve/Don't re-checks the live server state before it submits anything.
 */
export async function handleMessageOrApprovalNotificationResponse(
  response: Notifications.NotificationResponse,
): Promise<boolean> {
  const actionIdentifier = response?.actionIdentifier;
  if (
    actionIdentifier !== ACTION_REPLY &&
    actionIdentifier !== ACTION_APPROVE &&
    actionIdentifier !== ACTION_DENY
  ) {
    return false;
  }
  const request = response.notification?.request;
  if (!request) return false;
  const identifier = request.identifier;
  const data = (request.content?.data ?? {}) as Record<string, unknown>;
  const chat = typeof data.chat === 'string' && data.chat ? data.chat : 'main';
  const botId =
    typeof data.botId === 'string' && data.botId
      ? data.botId
      : chat.startsWith('bot:')
        ? chat.slice(4)
        : null;
  const messageId = typeof data.messageId === 'string' ? data.messageId : '';
  const token = notificationResponseToken(
    identifier,
    actionIdentifier,
    response.notification?.date ?? '',
  );
  if (!(await claimNotificationResponseToken(token))) return true;
  try {
    let session = getSession();
    if (!session) {
      await loadSession().catch(() => null);
      session = getSession();
    }
    if (!session) return true;
    const api = createClientFor(session.baseUrl, session.token);
    if (actionIdentifier === ACTION_REPLY) {
      const reply = validateInlineReply(response.userText);
      if (!reply.ok) return true;
      try {
        const state = await api.getState();
        const payload = buildMessagePayload(
          { text: reply.text, threadId: state.threadId, botId: botId ?? undefined },
          uuidv4(),
        );
        await api.postMessage(payload);
        await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
        if (messageId) await markChatSeenInApp(chat, messageId);
      } catch {
        await postPlainNotification(
          `myagent-reply-error:${chat}`,
          'Could not send reply. Open My Agent to try again.',
        );
      }
      return true;
    }
    const approvalId = typeof data.approvalId === 'string' ? data.approvalId : '';
    const expectedFingerprint =
      typeof data.approvalFingerprint === 'string' ? data.approvalFingerprint : '';
    const refuse = async () => {
      await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
      await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
      await postPlainNotification(`myagent-approval-refused:${chat}`, APPROVAL_CHANGED_REFUSAL);
    };
    try {
      const state = await api.getState();
      let messages: Message[] = Array.isArray(state.messages) ? state.messages : [];
      if (botId) {
        const page = await api.getBotMessages(botId).catch(() => null);
        if (page?.messages?.length) messages = [...messages, ...page.messages];
      }
      const liveApprovals = approvalInputsFromMessages(messages);
      const valid = validateApprovalStillCurrent({
        expectedId: approvalId,
        expectedFingerprint,
        liveApprovals,
      });
      if (!valid.ok) {
        await refuse();
        return true;
      }
      const liveMessage = messages.find((message) => message.approval?.id === approvalId);
      if (!liveMessage) {
        await refuse();
        return true;
      }
      const payload = buildApprovalPayload({
        message: liveMessage,
        approved: actionIdentifier === ACTION_APPROVE,
        threadId: state.threadId,
        clientMessageId: uuidv4(),
        botId: botId ?? undefined,
      });
      await api.postMessage(payload);
      await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
    } catch {
      await postPlainNotification(
        `myagent-approval-error:${chat}`,
        'Could not send your answer. Open My Agent to try again.',
      );
    }
    return true;
  } finally {
    await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
  }
}

/** One notification for a made picture or video that took over 20 seconds, when the app is not in front. */
async function syncJobNotifications(
  api: ReturnType<typeof createClientFor>,
  inFront: boolean,
  stillCurrent: () => boolean,
): Promise<void> {
  const raw = await safeGet(JOB_NOTIFIED_KEY);
  const notified = new Set<string>();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) for (const id of parsed) if (typeof id === 'string') notified.add(id);
    } catch {
      // Start a new set.
    }
  }
  const jobs = await api.getMediaJobs();
  if (!stillCurrent()) return;
  const ready = jobsNeedingNotification(jobs, notified, inFront, Date.now());
  for (const job of ready) {
    if (!stillCurrent()) return;
    try {
      await Notifications.scheduleNotificationAsync({
        identifier: `job:${job.id}`,
        content: {
          title:
            job.status === 'done'
              ? job.kind === 'video'
                ? 'Your video is ready'
                : 'Your picture is ready'
              : job.kind === 'video'
                ? 'Your video did not finish'
                : 'Your picture did not finish',
          body: job.prompt ? job.prompt.slice(0, 180) : '',
          sound: 'default',
          data: { kind: 'job', jobId: job.id },
        },
        trigger: null,
      });
    } catch {
      // A missing notification is not worth failing the sync.
    }
  }
  for (const job of jobs) {
    if (job.status === 'done' || job.status === 'failed' || job.status === 'stopped') notified.add(job.id);
  }
  if (stillCurrent()) await safeSet(JOB_NOTIFIED_KEY, JSON.stringify([...notified].slice(-200)));
}

function approvalFieldsText(approval: MessageApproval): string {
  const pieces: string[] = [];
  const body = typeof approval.body === 'string' ? approval.body.trim() : '';
  if (body) pieces.push(body);
  for (const field of approval.fields ?? []) {
    const label = typeof field?.label === 'string' ? field.label.trim() : '';
    const value = typeof field?.value === 'string' ? field.value.trim() : '';
    if (label || value) pieces.push(label && value ? `${label}: ${value}` : label || value);
  }
  return pieces.join('\n');
}

function approvalToNotificationInput(approval: MessageApproval): ApprovalNotificationInput {
  const revision = (approval as MessageApproval & { revision?: string | number }).revision;
  return {
    id: approval.id,
    title: approval.title,
    summary: approvalFieldsText(approval),
    question: typeof approval.cardQuestion === 'string' ? approval.cardQuestion : '',
    actionLabel: typeof approval.decline === 'string' ? approval.decline : '',
    bodyCut: approval.bodyCut === true,
    revision: revision ?? '',
  };
}

interface PendingApprovalNotice {
  chat: string;
  name: string;
  botId: string | null;
  messageId: string;
  approvalId: string;
  classified: ApprovalClassification;
}

function pendingApprovalNotice(input: {
  chat: string;
  name: string;
  botId: string | null;
  messages: Message[];
}): PendingApprovalNotice | null {
  const messages = Array.isArray(input.messages) ? input.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const approval = message?.approval;
    if (!approval || approval.state !== 'pending') continue;
    return {
      chat: input.chat,
      name: input.name,
      botId: input.botId,
      messageId: message.id,
      approvalId: approval.id,
      classified: classifyApprovalForNotification(approvalToNotificationInput(approval)),
    };
  }
  return null;
}

function approvalInputsFromMessages(messages: Message[]): LiveApproval[] {
  const result: LiveApproval[] = [];
  for (const message of messages) {
    const approval = message?.approval;
    if (!approval) continue;
    result.push({
      ...approvalToNotificationInput(approval),
      state: approval.state,
      answered: approval.state === 'done' || approval.state === 'declined',
      expired: approval.state === 'expired',
    });
  }
  return result;
}

function chatsFromState(state: NodState): AnnounceChat[] {
  const chats: AnnounceChat[] = [];
  const mainMessages: Message[] = Array.isArray(state.messages) ? state.messages : [];
  chats.push({
    chat: 'main',
    name: 'My Agent',
    messages: mainMessages.map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text || message.displayText || '',
      createdAt: message.createdAt,
    })),
  });
  const bots: Bot[] = Array.isArray(state.bots) ? state.bots : [];
  for (const bot of bots) {
    const id = bot.latestReply?.id ?? `${bot.id}:last:${bot.lastMessage?.at ?? ''}`;
    const text = bot.lastMessage?.from === 'bot' ? bot.lastMessage.text : '';
    chats.push({
      chat: `bot:${bot.id}`,
      name: bot.name,
      messages: [{ id, role: 'assistant', text, createdAt: bot.lastMessage?.at }],
    });
  }
  return chats;
}

async function syncMessages(
  api: ReturnType<typeof createClientFor>,
  enabled: boolean,
  stillCurrent: () => boolean,
): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  if (!stillCurrent()) return;
  const scheduledIds = scheduled.map((request) => request.identifier);
  if (!enabled) {
    const diff = diffScheduled([], scheduledIds, MESSAGE_IDENTIFIER_PREFIX);
    for (const identifier of diff.cancel) {
      if (!stillCurrent()) return;
      await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
    }
  }
  const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const state = await api.getState(controller.signal);
    if (!stillCurrent()) return;
    const lastLook = await readLastLook();
    const seenInApp = await readSeenInApp();
    if (!stillCurrent()) return;
    const result = chooseAnnouncements({
      chats: chatsFromState(state),
      lastSeenIds: lastLook,
      seenInApp,
    });
    const approvalNotices: PendingApprovalNotice[] = [];
    const mainNotice = pendingApprovalNotice({
      chat: 'main',
      name: 'My Agent',
      botId: null,
      messages: Array.isArray(state.messages) ? state.messages : [],
    });
    if (mainNotice) approvalNotices.push(mainNotice);
    const bots: Bot[] = Array.isArray(state.bots) ? state.bots : [];
    for (const bot of bots) {
      if (bot.status !== 'needs_you') continue;
      const page = await api.getBotMessages(bot.id).catch(() => null);
      if (!stillCurrent()) return;
      const notice = pendingApprovalNotice({
        chat: `bot:${bot.id}`,
        name: bot.name || 'My Agent',
        botId: bot.id,
        messages: page?.messages ?? [],
      });
      if (notice) approvalNotices.push(notice);
    }
    // The native Always Active service owns message notifications while it runs.
    // Posting here as well would show the same message twice.
    const nativeRunning = (await getAlwaysActiveStatus()).running === true;
    if (!stillCurrent()) return;
    if (lastLook !== null && enabled && !nativeRunning) {
      for (const announcement of result.announcements) {
        // Signed out while this sync was running: nothing is shown and no key is written back.
        if (!stillCurrent()) return;
        if (approvalNotices.some((notice) => notice.chat === announcement.chat)) continue;
        try {
          // One notification per matter (chat): a new one replaces the old one (TASK-19B 5).
          const identifier = messageNotificationIdentifier(announcement.chat);
          await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
          await Notifications.scheduleNotificationAsync({
            identifier,
            content: {
              title: announcement.title,
              body: announcement.body,
              sound: 'default',
              categoryIdentifier: MESSAGE_REPLY_CATEGORY,
              data: {
                kind: 'message',
                chat: announcement.chat,
                botId: announcement.botId,
                messageId: announcement.messageId,
              },
            },
            trigger: { channelId: CHANNEL_MESSAGES },
          });
        } catch {
          // The next message is still announced.
        }
      }
      for (const notice of approvalNotices) {
        if (!stillCurrent()) return;
        try {
          const identifier = messageNotificationIdentifier(notice.chat);
          const fingerprint = notice.classified.mode === 'inline_approve' ? notice.classified.fingerprint : '';
          const existing = scheduled.find((request) => request.identifier === identifier);
          const existingData = existing ? ((existing.content?.data ?? {}) as Record<string, unknown>) : {};
          if (existingData.approvalId === notice.approvalId && existingData.approvalFingerprint === fingerprint) {
            continue;
          }
          await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
          await Notifications.scheduleNotificationAsync({
            identifier,
            content: {
              title: notice.name,
              body: notice.classified.body,
              sound: 'default',
              categoryIdentifier: notice.classified.category,
              data: {
                kind: 'message',
                chat: notice.chat,
                botId: notice.botId,
                messageId: notice.messageId,
                approvalId: notice.approvalId,
                approvalFingerprint: fingerprint,
              },
            },
            trigger: { channelId: CHANNEL_MESSAGES },
          });
        } catch {
          // The next approval is still announced.
        }
      }
    }
    // Keep the JS seen map and the native seen set in step for announced messages.
    if (enabled) {
      for (const announcement of result.announcements) {
        if (!stillCurrent()) return;
        await markChatSeenInApp(announcement.chat, announcement.messageId);
      }
    }
    if (stillCurrent()) await safeSet(LAST_LOOK_KEY, JSON.stringify(result.nextSeenIds));
  } finally {
    clearTimeout(timer);
  }
}

export interface SyncOptions {
  fromBackground?: boolean;
}

/** One identifier per matter (chat): a new reply about the same chat replaces the old notification. */
export function messageNotificationIdentifier(chat: string): string {
  return `${MESSAGE_IDENTIFIER_PREFIX}${chat}`;
}

async function runLegacyReminderSync(input: {
  api: ReturnType<typeof createClientFor>;
  signal: AbortSignal;
  session: { baseUrl: string; token: string };
  settings: NotificationSettings;
  inFront: boolean;
  fromBackground: boolean;
  stillCurrent: () => boolean;
}): Promise<void> {
  const { api, signal, session, settings, inFront, fromBackground, stillCurrent } = input;
  const answer = await api.getMyAppReminders(signal);
  if (!stillCurrent()) return;
  await updateMyAppsCache(session.baseUrl, stillCurrent, (cached) => cacheWithReminders(cached, answer));
  if (!stillCurrent()) return;
  const now = new Date();
  const upcoming = nextTimesForAll(answer.reminders.map(reminderInput), now).length > 0;
  const allowedNow = await maybeAskReminderPermission({
    hasUpcomingReminder: upcoming,
    inFront,
    fromBackground,
  });
  if (!stillCurrent()) return;
  const rescheduleAll =
    shouldRescheduleAllReminders({ firstForegroundSyncDone, inFront, fromBackground }) || allowedNow;
  await syncReminders(answer.reminders, settings.reminders, rescheduleAll, session.baseUrl, stillCurrent);
  if (stillCurrent()) await pushTodayWidget(api, answer.reminders, stillCurrent);
  if (inFront && stillCurrent()) firstForegroundSyncDone = true;
}

async function syncOnce(options: SyncOptions = {}): Promise<void> {
  const existing = getSession();
  if (existing) {
    // Already loaded.
  } else {
    const loaded = await loadSession().catch(() => null);
    if (!loaded) return;
  }
  const session = getSession();
  if (!session) return;
  const startIdentity: SyncIdentity = { generation: syncGeneration, session };
  const stillCurrent = () => {
    const current = getSession();
    return syncStillCurrent(startIdentity, {
      generation: syncGeneration,
      session: current ? { baseUrl: current.baseUrl, token: current.token } : null,
    });
  };
  configureNotifications();
  const settings = await loadNotificationSettings();
  if (!stillCurrent()) return;
  const api = createClientFor(session.baseUrl, session.token);
  const fromBackground = options.fromBackground === true;
  const inFront = !fromBackground && RNAppState.currentState === 'active';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      // Send what notification buttons queued for this signed-in server first.
      await flushReminderQueue(api, session.baseUrl).catch(() => 0);
      if (!stillCurrent()) return;
      let todosAnswer: { revision: number; todos: FullReminder[]; dailyAt: string | null } | null = null;
      try {
        todosAnswer = await api.getMyAppsTodos(controller.signal);
      } catch (error) {
        // An older server has no /todos: reminders work as in 1.4.1.
        if (!(error instanceof MyAppsError) || error.kind !== 'not_set_up') throw error;
        todosAnswer = null;
      }
      if (!stillCurrent()) return;
      let full: { revision: number; reminders: FullReminder[] } | null = null;
      if (todosAnswer) {
        try {
          full = await api.getMyAppsRemindersFull(controller.signal);
        } catch (error) {
          // A missing /reminders?full=1 on a server that has /todos: use the legacy list.
          if (!(error instanceof MyAppsError) || !shouldFallBackToLegacyReminders(error)) throw error;
          full = null;
        }
      }
      if (!stillCurrent()) return;
      if (todosAnswer && full) {
        const queue = await readReminderQueue();
        if (!stillCurrent()) return;
        const timed = applyQueueToReminders(
          full.reminders.filter((reminder) => (reminder.kind ?? 'timed') !== 'todo'),
          queue,
          session.baseUrl,
        );
        const todoById = new Map<string, FullReminder>();
        for (const todo of [...full.reminders.filter((reminder) => reminder.kind === 'todo'), ...todosAnswer.todos]) {
          todoById.set(todo.id, todo);
        }
        const todos = applyQueueToReminders([...todoById.values()], queue, session.baseUrl);
        // Keep the fetched reminders for offline reading of the My apps screen.
        await updateMyAppsCache(session.baseUrl, stillCurrent, (cached) =>
          cacheWithReminders(cached, {
            revision: full.revision,
            reminders: timed
              .filter((reminder) => typeof reminder.date === 'string' && typeof reminder.time === 'string')
              .map((reminder) => ({
                id: reminder.id,
                appId: reminder.appId ?? null,
                text: reminder.text,
                date: reminder.date as string,
                time: reminder.time as string,
                repeat: reminder.repeat ?? 'none',
                ...(reminder.days ? { days: reminder.days } : {}),
              })),
          }),
        );
        if (!stillCurrent()) return;
        const now = new Date();
        // Keep the last known lists for a clock / time-zone re-plan without the server (H2).
        await saveReminderSnapshot({
          server: session.baseUrl,
          reminders: full.reminders,
          todos: todosAnswer.todos,
          dailyAt: todosAnswer.dailyAt,
          savedAt: now.toISOString(),
        });
        if (!stillCurrent()) return;
        await pushTodayWidget(api, [...timed, ...todos], stillCurrent);
        if (!stillCurrent()) return;
        const rings = planAllRings({ reminders: timed, todos, dailyAt: todosAnswer.dailyAt }, now);
        const upcoming = rings.length > 0;
        const allowedNow = await maybeAskReminderPermission({
          hasUpcomingReminder: upcoming,
          inFront,
          fromBackground,
        });
        if (!stillCurrent()) return;
        const rescheduleAll =
          shouldRescheduleAllReminders({ firstForegroundSyncDone, inFront, fromBackground }) || allowedNow;
        const { entries } = await readScheduledEntries();
        if (!stillCurrent()) return;
        const plan = planRingSchedule({
          rings,
          scheduled: entries,
          enabled: settings.reminders,
          rescheduleAll,
          server: session.baseUrl,
          reminders: [...timed, ...todos],
        });
        const failed = await runRingSchedule(plan, stillCurrent);
        if (stillCurrent()) await writeReminderSyncFailure(failed);
        if (inFront && stillCurrent()) firstForegroundSyncDone = true;
      } else {
        await runLegacyReminderSync({
          api,
          signal: controller.signal,
          session,
          settings,
          inFront,
          fromBackground,
          stillCurrent,
        });
      }
    } catch (error) {
      // When the PC cannot be reached, or My apps is not set up, keep the reminders as they are.
      if (error instanceof MyAppsError) {
        if (!settings.reminders && stillCurrent()) await cancelReminderScheduled(stillCurrent);
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Never throw from a sync.
  }

  if (!stillCurrent()) return;
  try {
    await syncMessages(api, settings.messages, stillCurrent);
  } catch {
    // The PC cannot be reached: keep the last look.
  }
  if (!stillCurrent()) return;
  try {
    await syncJobNotifications(api, inFront, stillCurrent);
  } catch {
    // Jobs are optional: an older server or no media setup is not an error.
  }
}

/** Runs one sync at a time. Never throws. */
export function syncNotifications(options: SyncOptions = {}): Promise<void> {
  const run = syncChain
    .catch(() => undefined)
    .then(() => syncOnce(options).catch(() => undefined));
  syncChain = run;
  return run;
}

export async function ensureBackgroundTask(): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_TASK_NAME);
    if (registered) return;
    await BackgroundTask.registerTaskAsync(BACKGROUND_TASK_NAME, { minimumInterval: 15 });
  } catch {
    // Background work is best effort.
  }
}

export async function stopBackgroundTask(): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_TASK_NAME);
    if (registered) await BackgroundTask.unregisterTaskAsync(BACKGROUND_TASK_NAME);
  } catch {
    // Nothing to stop.
  }
}

/** Removes the message notifications and memory of one deleted chat. */
export async function clearChatNotifications(botId: string): Promise<void> {
  if (!botId) return;
  const chat = `bot:${botId}`;
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync().catch(() => []);
    for (const request of scheduled) {
      const data = (request.content?.data ?? {}) as Record<string, unknown>;
      const isMessage =
        (data.kind === 'message' && (data.botId === botId || data.chat === chat)) ||
        request.identifier === messageNotificationIdentifier(chat);
      if (!isMessage) continue;
      await Notifications.cancelScheduledNotificationAsync(request.identifier).catch(() => undefined);
      await Notifications.dismissNotificationAsync(request.identifier).catch(() => undefined);
    }
    const presentedApi = (
      Notifications as unknown as {
        getPresentedNotificationsAsync?: () => Promise<Array<{ request: Notifications.NotificationRequest }>>;
      }
    ).getPresentedNotificationsAsync;
    if (typeof presentedApi === 'function') {
      const presented = await presentedApi().catch(() => []);
      for (const notification of presented) {
        const request = notification.request;
        const data = (request.content?.data ?? {}) as Record<string, unknown>;
        if (data.kind === 'message' && (data.botId === botId || data.chat === chat)) {
          await Notifications.dismissNotificationAsync(request.identifier).catch(() => undefined);
        }
      }
    }
  } catch {
    // Nothing to remove.
  }
  const seen = await readSeenInApp();
  if (chat in seen) {
    const next = { ...seen };
    delete next[chat];
    await safeSet(SEEN_IN_APP_KEY, JSON.stringify(next));
  }
  const lastLook = await readLastLook();
  if (lastLook && chat in lastLook) {
    const next = { ...lastLook };
    delete next[chat];
    await safeSet(LAST_LOOK_KEY, JSON.stringify(next));
  }
}

/** Signing out cancels all notifications, removes shown ones and stops the task. */
export async function clearAllNotificationState(): Promise<void> {
  firstForegroundSyncDone = false;
  // Stop every running sync first: it may not schedule, show or write anything more.
  syncGeneration += 1;
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch {
    // Nothing to cancel.
  }
  try {
    await Notifications.dismissAllNotificationsAsync();
  } catch {
    // Nothing was shown.
  }
  try {
    await Notifications.clearLastNotificationResponseAsync();
  } catch {
    // No pending response.
  }
  await stopBackgroundTask();
  // Sign-out stops the background connection at once and wipes its saved credentials.
  await stopAlwaysActive(true);
  // Let a pending "seen" write finish, then delete the keys so none is written back.
  await seenWriteChain.catch(() => undefined);
  await clearReminderQueue().catch(() => undefined);
  // No private text may stay in the widget store or RemoteViews after sign-out.
  await clearAllWidgets();
  await Promise.all([
    safeDelete(LAST_LOOK_KEY),
    safeDelete(SEEN_IN_APP_KEY),
    safeDelete(REMEMBERED_KEY),
    safeDelete(RUN_TIMES_KEY),
    safeDelete(REMINDER_FAILURE_KEY),
    safeDelete(ASKED_KEY),
    safeDelete(JOB_NOTIFIED_KEY),
    safeDelete(REMINDER_SNAPSHOT_KEY),
    safeDelete(LAST_RESPONSE_KEY),
  ]);
}

export { isoDayOfWeek };
