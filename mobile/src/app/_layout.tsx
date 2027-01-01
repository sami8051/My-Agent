import React, { useEffect, useRef } from 'react';
import { Linking, View } from 'react-native';
import { Stack, router, usePathname } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Notifications from 'expo-notifications';
import '../notifications/background';
import {
  claimNotificationResponseToken,
  handleMessageOrApprovalNotificationResponse,
  handleReminderNotificationResponse,
} from '../notifications';
import {
  ACTION_APPROVE,
  ACTION_DENY,
  ACTION_OPEN,
  ACTION_REPLY,
} from '../lib/notif-reply.ts';
import { notificationResponseToken } from '../lib/reminder-press.ts';
import { paymentRequestIdFromLink } from '../lib/payments.ts';
import { parseWidgetDeepLink } from '../lib/widgets.ts';
import {
  consumePendingShare,
  getActiveShare,
  normalizeIncomingShare,
  setActiveShare,
  subscribeShareEvents,
} from '../lib/share-target';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import { useFonts } from 'expo-font';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  Newsreader_400Regular,
  Newsreader_500Medium,
} from '@expo-google-fonts/newsreader';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
} from '@expo-google-fonts/inter';
import { Vazirmatn_400Regular, Vazirmatn_500Medium } from '@expo-google-fonts/vazirmatn';

import { ThemeProvider, useTheme } from '../theme/ThemeProvider';
import { AppProvider, useApp } from '../state/AppProvider';
import { ForegroundReminderCard } from '../components/ForegroundReminderCard';
import { KeyRefused } from '../components/KeyRefused';
import { AppDialog } from '../components/AppDialog';
import { SideMenuProvider } from '../components/SideMenu';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

// A link or notification that opens a place above the menu still has Chat below it,
// so Back leads to Chat instead of leaving the app.
export const unstable_settings = {
  anchor: '(tabs)',
};

export default function RootLayout() {
  const [loaded, error] = useFonts({
    Newsreader_400Regular,
    Newsreader_500Medium,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Vazirmatn_400Regular,
    Vazirmatn_500Medium,
  });

  useEffect(() => {
    if (loaded || error) {
      void SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <AppProvider>
            <NotificationTaps />
            <WidgetLinkIntake />
            <ShareIntake />
            <View style={{ flex: 1 }}>
              <SideMenuProvider>
                <RootNavigator />
              </SideMenuProvider>
              <AppDialog />
              <ForegroundReminderCard />
              <KeyRefused />
            </View>
          </AppProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/** Takes a share from Android and opens the calm share screen (TASK-19-SHARE). */
function ShareIntake() {
  const { sessionReady } = useApp();
  const pathname = usePathname();

  useEffect(() => {
    const handle = (raw: unknown) => {
      const share = normalizeIncomingShare(raw);
      if (!share) return;
      setActiveShare(share);
      router.push('/share');
    };
    return subscribeShareEvents(handle);
  }, []);

  // Read a share that started the app (or arrived before the session was ready).
  useEffect(() => {
    let cancelled = false;
    void consumePendingShare().then((payload) => {
      if (cancelled) return;
      const share = normalizeIncomingShare(payload);
      if (!share) return;
      setActiveShare(share);
      router.push('/share');
    });
    return () => {
      cancelled = true;
    };
  }, [sessionReady]);

  // A share kept while signed out opens as soon as the owner is connected.
  useEffect(() => {
    if (!sessionReady || pathname !== '/') return;
    if (!getActiveShare()) return;
    router.push('/share');
  }, [sessionReady, pathname]);

  return null;
}

/** Widget taps open the chat, Tasks or one My App; the chat is focused, never sent. */
function WidgetLinkIntake() {
  const { focusComposer, requestComposerMic, openChat } = useApp();
  const handledInitial = useRef(false);

  useEffect(() => {
    const handle = (raw: string | null | undefined) => {
      const link = parseWidgetDeepLink(raw);
      if (!link) return;
      if (link.route === '/') {
        void openChat(null)
          .then(() => router.navigate('/'))
          .catch(() => router.navigate('/'));
        focusComposer();
        if (link.startMic) requestComposerMic();
        return;
      }
      if (link.route === '/todo') {
        router.navigate('/todo');
        return;
      }
      router.push({ pathname: '/my-app/[id]', params: { id: link.id } });
    };
    const subscription = Linking.addEventListener('url', (event) => handle(event?.url));
    if (!handledInitial.current) {
      handledInitial.current = true;
      void Linking.getInitialURL()
        .then((url) => {
          if (url) handle(url);
        })
        .catch(() => undefined);
    }
    return () => subscription.remove();
  }, [focusComposer, requestComposerMic, openChat]);

  return null;
}

/** Tapping a reminder opens its app (or the main chat); tapping a message opens that chat. */
function NotificationTaps() {
  const { sessionReady, openChat } = useApp();

  useEffect(() => {
    if (!sessionReady) return;
    const routeTap = (data: Record<string, unknown>) => {
      const directPaymentId =
        typeof data.paymentRequestId === 'string'
          ? data.paymentRequestId
          : typeof data.paymentId === 'string'
            ? data.paymentId
            : '';
      const linkCandidate =
        typeof data.url === 'string'
          ? data.url
          : typeof data.link === 'string'
            ? data.link
            : '';
      const paymentId = directPaymentId
        ? paymentRequestIdFromLink(`myagent://payment/${directPaymentId}`)
        : paymentRequestIdFromLink(linkCandidate);
      if (paymentId) {
        router.push({ pathname: '/payment/[id]', params: { id: paymentId } });
        return;
      }
      if (data.kind === 'job') {
        void openChat(null).then(() => router.navigate('/'));
        return;
      }
      if (data.kind === 'message') {
        const botId = typeof data.botId === 'string' && data.botId ? data.botId : null;
        const messageId = typeof data.messageId === 'string' && data.messageId ? data.messageId : null;
        void openChat(botId).then(() => {
          if (messageId) {
            router.navigate({ pathname: '/(tabs)', params: { messageId, botId: botId ?? '' } });
          } else {
            router.navigate('/');
          }
        });
        return;
      }
      if (data.kind === 'reminder') {
        const appId = typeof data.appId === 'string' && data.appId ? data.appId : null;
        const ringKind = typeof data.ringKind === 'string' ? data.ringKind : '';
        if (appId) {
          router.push({ pathname: '/my-app/[id]', params: { id: appId } });
        } else if (ringKind === 'todo_deadline' || ringKind === 'keep_check') {
          router.push('/todo');
        } else {
          void openChat(null).then(() => router.navigate('/'));
        }
      } else if (data.kind === 'todo_daily') {
        router.push('/todo');
      }
    };
    const handle = (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const request = response.notification.request;
      const data = (request.content.data ?? {}) as Record<string, unknown>;
      const actionIdentifier = response.actionIdentifier;
      if (actionIdentifier && actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) {
        // A notification button (Done, In 1 hour, Tomorrow, Reply, Approve, Don't, Open).
        const token = notificationResponseToken(request.identifier, actionIdentifier, response.notification.date);
        void (async () => {
          if (
            actionIdentifier === ACTION_REPLY ||
            actionIdentifier === ACTION_APPROVE ||
            actionIdentifier === ACTION_DENY
          ) {
            // The reply/approval handler has its own token dedupe.
            await handleMessageOrApprovalNotificationResponse(response).catch(() => undefined);
            await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
            return;
          }
          if (!(await claimNotificationResponseToken(token))) return;
          if (actionIdentifier === ACTION_OPEN) {
            routeTap(data);
          } else {
            await handleReminderNotificationResponse(response).catch(() => undefined);
          }
          await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
        })();
        return;
      }
      // A later ring of the same reminder has a new date, so it is handled again.
      const token = notificationResponseToken(request.identifier, 'tap', response.notification.date);
      void (async () => {
        if (!(await claimNotificationResponseToken(token))) return;
        routeTap(data);
        await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
      })();
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(handle);
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response) handle(response);
      })
      .catch(() => undefined);
    return () => subscription.remove();
  }, [sessionReady, openChat]);

  return null;
}

function RootNavigator() {
  const { colors, scheme, reduceMotion } = useTheme();

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background).catch(() => undefined);
  }, [colors.background]);

  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
          animation: reduceMotion ? 'none' : 'slide_from_right',
        }}
      >
        {/* The places of the menu share one screen with a standing bar. */}
        <Stack.Screen name="(tabs)" options={{ animation: 'none' }} />
      </Stack>
    </>
  );
}
