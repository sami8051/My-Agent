import React, { useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { Tabs } from 'expo-router';

import { BottomBar } from '../../components/BottomBar';
import { useKeyboardVisible } from '../../components/Keyboard';
import { isViewerOpen, subscribeViewerOpen } from '../../lib/viewer-overlay';
import { menuPlaceForRoute } from '../../lib/menu-places';
import { TABS_BACK_BEHAVIOR } from '../../lib/back-rule';
import { useTheme } from '../../theme/ThemeProvider';

interface TabBarStateProps {
  state: { index: number; routes: Array<{ name: string; params?: object }> };
}

/**
 * The one floating bar for every place of the menu. It lies over the page, so
 * content scrolls under it; pages keep free room at their end. It is hidden
 * while the keyboard is open (TASK-18A 1).
 */
function MenuTabBar({ state }: TabBarStateProps) {
  const keyboardOpen = useKeyboardVisible();
  const viewerOpen = useSyncExternalStore(subscribeViewerOpen, isViewerOpen, isViewerOpen);
  const route = state.routes[state.index];
  const params = route?.params as { id?: unknown } | undefined;
  const active = route ? menuPlaceForRoute(route.name, params?.id) : null;
  if (keyboardOpen) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 20, elevation: 20 }}
      accessibilityElementsHidden={viewerOpen}
      importantForAccessibility={viewerOpen ? 'no-hide-descendants' : 'auto'}
    >
      <BottomBar active={active} />
    </View>
  );
}

export const unstable_settings = {
  anchor: 'index',
};

export default function TabsLayout() {
  const { colors } = useTheme();
  return (
    <Tabs
      // Back from a chat opened from another page returns there; from Chat as
      // the first page it leaves the app (TASK-18B 3).
      backBehavior={TABS_BACK_BEHAVIOR}
      // Keep every place mounted so scroll positions and typed text stay.
      detachInactiveScreens={false}
      tabBar={(props) => <MenuTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        animation: 'none',
        lazy: true,
        sceneStyle: { backgroundColor: colors.background },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Chat' }} />
      <Tabs.Screen name="goals" options={{ title: 'Goals' }} />
      <Tabs.Screen name="library" options={{ title: 'Library' }} />
      <Tabs.Screen name="todo" options={{ title: 'Tasks' }} />
      <Tabs.Screen name="app/[id]" options={{ title: 'App' }} />
    </Tabs>
  );
}
