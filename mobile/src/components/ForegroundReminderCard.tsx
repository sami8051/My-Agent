import React, { useCallback, useEffect, useState } from 'react';
import { AppState as RNAppState, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { Bell } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { directionStyle, isPersianText } from '../lib/direction.ts';
import { reminderCardTop } from '../lib/foreground-reminder.ts';
import { ACTION_DONE, ACTION_HOUR, ACTION_TOMORROW } from '../lib/reminder-actions.ts';
import { handleReminderNotificationResponse } from '../notifications';
import { Button } from './ui';

interface ForegroundReminder {
  id: string;
  notification: Notifications.Notification;
}

const MAX_CARDS = 5;

/**
 * While the app is in front, a reminder shows as a card at the top, under the
 * top bar, and never as a system banner (sound and vibration stay). The card
 * has the same three buttons as the notification (Done, In 1 hour, Tomorrow)
 * and calls the same handler, so a button works the same with or without the
 * PC. Several reminders queue one after another.
 */
export function ForegroundReminderCard() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { sessionReady, openChat } = useApp();
  const [cards, setCards] = useState<ForegroundReminder[]>([]);

  useEffect(() => {
    if (!sessionReady) setCards([]);
  }, [sessionReady]);

  useEffect(() => {
    const subscription = RNAppState.addEventListener('change', (state) => {
      if (state !== 'active') setCards([]);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!sessionReady) return;
    let subscription: ReturnType<typeof Notifications.addNotificationReceivedListener> | null = null;
    try {
      subscription = Notifications.addNotificationReceivedListener((notification) => {
        if (RNAppState.currentState !== 'active') return;
        const data = (notification.request.content.data ?? {}) as Record<string, unknown>;
        if (data.kind !== 'reminder') return;
        const id = notification.request.identifier;
        setCards((current) => [...current.filter((card) => card.id !== id), { id, notification }].slice(-MAX_CARDS));
      });
    } catch {
      // Notifications are not available in this runtime.
    }
    return () => {
      subscription?.remove();
    };
  }, [sessionReady]);

  const removeCard = useCallback((id: string) => {
    setCards((current) => current.filter((card) => card.id !== id));
  }, []);

  const respond = useCallback(
    async (actionIdentifier: string) => {
      const card = cards[0];
      if (!card) return;
      // Hide the card at once; the handler queues the change before it sends.
      removeCard(card.id);
      try {
        await handleReminderNotificationResponse({
          notification: card.notification,
          actionIdentifier,
          userText: '',
        } as Notifications.NotificationResponse);
      } catch {
        // The handler keeps the change in the queue.
      }
    },
    [cards, removeCard],
  );

  const open = useCallback(() => {
    const card = cards[0];
    if (!card) return;
    const data = (card.notification.request.content.data ?? {}) as Record<string, unknown>;
    const appId = typeof data.appId === 'string' && data.appId ? data.appId : null;
    const ringKind = typeof data.ringKind === 'string' ? data.ringKind : '';
    removeCard(card.id);
    if (appId) {
      router.push({ pathname: '/my-app/[id]', params: { id: appId } });
    } else if (data.kind === 'todo_daily' || ringKind === 'todo_deadline' || ringKind === 'keep_check') {
      router.push('/todo');
    } else {
      void openChat(null).then(() => router.navigate('/'));
    }
  }, [cards, openChat, removeCard]);

  const card = cards[0];
  if (!card) return null;
  const content = card.notification.request.content;
  const text = content.body || content.title || 'Reminder';
  const dir = directionStyle(text);
  const rtl = isPersianText(text);

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        left: spacing.md,
        right: spacing.md,
        top: reminderCardTop(insets.top),
        zIndex: 1000,
        elevation: 12,
      }}
    >
      <View
        accessibilityRole="alert"
        style={{
          backgroundColor: colors.surface,
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          padding: spacing.md,
          gap: spacing.sm,
          shadowColor: '#000000',
          shadowOpacity: 0.18,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
          <Bell size={22} color={colors.accent} strokeWidth={1.75} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              {cards.length > 1 ? `Reminder · ${cards.length}` : 'Reminder'}
            </Text>
            <Text
              style={{
                ...typeScale.message,
                color: colors.ink,
                fontFamily: rtl ? fonts.persianMedium : fonts.medium,
                writingDirection: dir.writingDirection,
                textAlign: dir.textAlign,
              }}
            >
              {text}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.sm }}>
          <Button
            label="Done"
            variant="outline"
            fullWidth={false}
            onPress={() => void respond(ACTION_DONE)}
            style={{ minHeight: 48 }}
          />
          <Button
            label="In 1 hour"
            variant="outline"
            fullWidth={false}
            onPress={() => void respond(ACTION_HOUR)}
            style={{ minHeight: 48 }}
          />
          <Button
            label="Tomorrow"
            variant="outline"
            fullWidth={false}
            onPress={() => void respond(ACTION_TOMORROW)}
            style={{ minHeight: 48 }}
          />
          <Button label="Open" fullWidth={false} onPress={open} style={{ minHeight: 48 }} />
        </View>
      </View>
    </View>
  );
}
