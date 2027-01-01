// Background task definitions. Imported from the entry path (index.js and
// app/_layout.tsx) at module level so Android can start them without the screens.

import * as TaskManager from 'expo-task-manager';
import * as Notifications from 'expo-notifications';
import { BackgroundTaskResult } from 'expo-background-task';
import {
  BACKGROUND_TASK_NAME,
  REMINDER_ACTIONS_TASK,
  handleMessageOrApprovalNotificationResponse,
  handleReminderNotificationResponse,
  rescheduleNotificationsForTimeChange,
  syncNotifications,
} from './index';
import { isTimeChangeTaskPayload } from '../lib/reminder-sync.ts';

TaskManager.defineTask(BACKGROUND_TASK_NAME, async () => {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      syncNotifications({ fromBackground: true }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 20000);
      }),
    ]);
    return Date.now() - started < 25000 ? BackgroundTaskResult.Success : BackgroundTaskResult.Failed;
  } catch {
    return BackgroundTaskResult.Failed;
  } finally {
    // L1: do not leave the 20 s timer (and its closure) behind after the sync ends.
    if (timer !== null) clearTimeout(timer);
  }
});

// Notification buttons (Done, In 1 hour, Tomorrow) work while the app is closed.
// The native clock / time-zone receiver sends { kind: 'time-change' } on the same task.
TaskManager.defineTask(REMINDER_ACTIONS_TASK, async ({ data, error }) => {
  if (error) return;
  try {
    if (isTimeChangeTaskPayload(data)) {
      await rescheduleNotificationsForTimeChange();
      return;
    }
    const response = data as Notifications.NotificationResponse;
    const handled = await handleMessageOrApprovalNotificationResponse(response);
    if (!handled) await handleReminderNotificationResponse(response);
  } catch {
    // The button press is remembered in the queue before anything else can fail.
  }
});
