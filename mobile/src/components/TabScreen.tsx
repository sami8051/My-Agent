import React, { useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Redirect } from 'expo-router';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { TopBar } from './TopBar';
import { TopFade } from './TopFade';
import { OfflineBar, Skeleton } from './ui';
import { LivingMark } from './LivingMark';
import { isViewerOpen, subscribeViewerOpen } from '../lib/viewer-overlay';

/** Shows the connect screen when there is no saved session. */
export function RequireSession({ children }: { children: React.ReactNode }) {
  const { booting, sessionReady } = useApp();
  const { colors } = useTheme();
  if (booting) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 16,
          backgroundColor: colors.background,
        }}
      >
        <LivingMark size={64} state="working" label="Opening My Agent" />
        <Skeleton width={120} height={14} />
      </View>
    );
  }
  if (!sessionReady) return <Redirect href="/connect" />;
  return <>{children}</>;
}

/**
 * Shared shell for the pages: top bar, offline bar, content. The bottom bar
 * lives in the tabs layout. On a chat the header floats over the messages with
 * a soft fade below it, so messages pass away under the header with no hard
 * edge (TASK-19A 1); it stays below the status bar through the safe area.
 */
export function TabScreen({
  title,
  showChatSwitcher,
  ringState,
  models,
  settingsSignal,
  modelSignal,
  showNewChat,
  statusText,
  onStatusPress,
  menuItems,
  menuTitle,
  headerRight,
  children,
}: {
  title?: string;
  showChatSwitcher?: boolean;
  showNewChat?: boolean;
  ringState?: import('../lib/status').RingState;
  models?: import('../api/types').ModelsResponse | null;
  settingsSignal?: number;
  modelSignal?: number;
  statusText?: string;
  onStatusPress?: () => void;
  menuItems?: import('./FloatingMenu').FloatingMenuItem[];
  menuTitle?: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { online, refreshNow, appStatus } = useApp();
  const { colors } = useTheme();
  const viewerOpen = useSyncExternalStore(subscribeViewerOpen, isViewerOpen, isViewerOpen);
  const topBar = (
    <TopBar
      ringState={ringState ?? appStatus}
      title={title}
      showChatSwitcher={showChatSwitcher}
      models={models}
      settingsSignal={settingsSignal}
      modelSignal={modelSignal}
      showNewChat={showNewChat}
      statusText={statusText}
      onStatusPress={onStatusPress}
      menuItems={menuItems}
      menuTitle={menuTitle}
      headerRight={headerRight}
    />
  );
  return (
    <SafeAreaView
      edges={['top', 'left', 'right']}
      style={{ flex: 1, backgroundColor: colors.background }}
      accessibilityElementsHidden={viewerOpen}
      importantForAccessibility={viewerOpen ? 'no-hide-descendants' : 'auto'}
    >
      {showChatSwitcher ? (
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1 }}>{children}</View>
          <View
            pointerEvents="box-none"
            style={{ position: 'absolute', left: 0, right: 0, top: 0, zIndex: 10, elevation: 10 }}
          >
            <TopFade />
            {topBar}
            {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
          </View>
        </View>
      ) : (
        <>
          {topBar}
          {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
          <View style={{ flex: 1 }}>{children}</View>
        </>
      )}
    </SafeAreaView>
  );
}
