import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState as RNAppState, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Laptop, Library, ListTodo, MessageCircle, type LucideIcon } from 'lucide-react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, type as typeScale } from '../theme/tokens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../state/AppProvider';
import { useOpenedIds } from '../state/tasks-store';
import {
  BUILTIN_HREFS,
  BUILTIN_LABELS,
  isBuiltinEntry,
  resolveLayout,
  type BuiltinEntry,
} from '../lib/my-apps-layout';
import { menuHref, menuPlaceForEntry, type MenuHref, type MenuPlace } from '../lib/menu-places';
import {
  BAR_EDGE,
  BAR_HEIGHT,
  BAR_ROUND_RESERVE,
  barBottomOffset,
  barPillMargins,
  barSlideMs,
} from '../lib/bottom-bar';
import { badgeCount, taskBadgeLabel, tasksTabAccessibility } from '../lib/tasks';
import { badgeShouldPop } from '../lib/feel';
import { browserPresence } from '../lib/browser';
import type { CurrentBrowser } from '../api/types';

const builtinIcons: Record<BuiltinEntry, LucideIcon> = {
  library: Library,
  todo: ListTodo,
};

interface BarEntry {
  id: MenuPlace;
  label: string;
  Icon?: LucideIcon;
  emoji?: string;
  href: MenuHref;
}

/**
 * Floating pill of the bottom menu (TASK-18A 1): Chat, Tasks, Library and the
 * apps the owner put in the bar, at most five entries together. It floats 12
 * dp from the sides and above the system bar, leaves room at the right for one
 * separate round button, and the page scrolls under it.
 */
export function BottomBar({ active }: { active: MenuPlace | null }) {
  const { colors, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const { myAppsLayout, myApps, appState, bots, api, online, refreshTick } = useApp();
  const openedIds = useOpenedIds();
  const [now, setNow] = useState(() => new Date());
  const [pillWidth, setPillWidth] = useState(0);
  const [currentBrowser, setCurrentBrowser] = useState<CurrentBrowser | null>(null);
  const slide = useRef(new Animated.Value(0)).current;

  // The round button shows a dot while My Agent uses the browser or needs the owner (TASK-18C B1).
  useEffect(() => {
    if (!online) return undefined;
    let stopped = false;
    const load = () => {
      void api
        .getCurrentBrowser()
        .then((answer) => {
          if (!stopped) setCurrentBrowser(answer.currentBrowser ?? null);
        })
        .catch(() => {
          if (!stopped) setCurrentBrowser(null);
        });
    };
    load();
    const timer = setInterval(load, 4000);
    const subscription = RNAppState.addEventListener('change', (state) => {
      if (state === 'active') load();
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      subscription.remove();
    };
  }, [api, online, refreshTick]);

  const presence = useMemo(
    () =>
      browserPresence({
        currentBrowser,
        turns: appState?.turns ?? [],
        tasks: appState?.tasks ?? [],
      }),
    [currentBrowser, appState?.turns, appState?.tasks],
  );

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    const subscription = RNAppState.addEventListener('change', (state) => {
      if (state === 'active') setNow(new Date());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);

  const resolved = useMemo(
    () =>
      resolveLayout(
        myAppsLayout,
        myApps.map((app) => ({
          id: app.id,
          name: app.name,
          icon: app.icon,
          appears: app.appears,
        })),
        now,
      ),
    [myAppsLayout, myApps, now],
  );

  const entries = useMemo(() => {
    const list: BarEntry[] = [
      { id: 'chat', label: 'Chat', Icon: MessageCircle, href: menuHref('chat') },
    ];
    for (const entry of resolved.visibleTabs) {
      if (isBuiltinEntry(entry)) {
        list.push({
          id: entry,
          label: BUILTIN_LABELS[entry],
          Icon: builtinIcons[entry],
          href: BUILTIN_HREFS[entry],
        });
      } else {
        const appId = entry.slice(4);
        const app = myApps.find((item) => item.id === appId);
        if (!app) continue;
        const place = menuPlaceForEntry(entry);
        list.push({
          id: place,
          label: app.name,
          emoji: app.icon,
          href: menuHref(place),
        });
      }
    }
    return list;
  }, [resolved.visibleTabs, myApps]);

  const needsYou = useMemo(
    () =>
      badgeCount({
        messages: appState?.messages ?? [],
        bots,
        tasks: appState?.tasks ?? [],
        openedIds,
      }),
    [appState?.messages, appState?.tasks, bots, openedIds],
  );
  const badge = taskBadgeLabel(needsYou);

  // The badge pops once when the number grows (TASK-19A 5).
  const badgeScale = useRef(new Animated.Value(1)).current;
  const previousNeedsYou = useRef<number | null>(null);
  useEffect(() => {
    const previous = previousNeedsYou.current;
    previousNeedsYou.current = needsYou;
    if (reduceMotion || !badgeShouldPop(previous, needsYou)) return undefined;
    badgeScale.setValue(1);
    const pop = Animated.sequence([
      Animated.timing(badgeScale, { toValue: 1.28, duration: 90, useNativeDriver: true }),
      Animated.spring(badgeScale, { toValue: 1, speed: 22, bounciness: 8, useNativeDriver: true }),
    ]);
    pop.start();
    return () => pop.stop();
  }, [needsYou, reduceMotion, badgeScale]);

  const selectedIndex = entries.findIndex((entry) => entry.id === active);
  useEffect(() => {
    Animated.timing(slide, {
      toValue: selectedIndex < 0 ? 0 : selectedIndex,
      duration: barSlideMs(reduceMotion),
      useNativeDriver: true,
    }).start();
  }, [selectedIndex, reduceMotion, slide]);

  const slot = entries.length > 0 ? pillWidth / entries.length : 0;
  const lozengeWidth = Math.max(0, slot - 8);
  const translateX = slide.interpolate({
    inputRange: [0, Math.max(1, entries.length - 1)],
    outputRange: [4, 4 + Math.max(0, entries.length - 1) * slot],
  });

  // One property decides the right place of the pill: full width while there is
  // no round button yet, and room for it once there is one (TASK-18B 9).
  const pillMargins = barPillMargins();
  return (
    <View pointerEvents="box-none" style={{ paddingBottom: barBottomOffset(insets.bottom) }}>
      <View pointerEvents="box-none" style={{ height: BAR_HEIGHT }}>
      <View
        accessibilityRole="tablist"
        pointerEvents="auto"
        onLayout={(event) => setPillWidth(event.nativeEvent.layout.width)}
        style={{
          marginLeft: pillMargins.left,
          marginRight: pillMargins.right,
          height: BAR_HEIGHT,
          flexDirection: 'row',
          alignItems: 'stretch',
          borderRadius: radii.pill,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surface,
          elevation: 8,
          shadowColor: '#000',
          shadowOpacity: 0.12,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 3 },
        }}
      >
        {selectedIndex >= 0 && lozengeWidth > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 4,
              bottom: 4,
              left: 0,
              width: lozengeWidth,
              borderRadius: radii.pill,
              backgroundColor: colors.surfaceSage,
              transform: [{ translateX }],
            }}
          />
        ) : null}
        {entries.map((tab) => {
          const selected = tab.id === active;
          const color = selected ? colors.ink : colors.inkMuted;
          const label = tab.id === 'todo' ? tasksTabAccessibility(needsYou) : tab.label;
          const showBadge = tab.id === 'todo' && badge !== null;
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              onPress={() => {
                if (!selected) router.navigate(tab.href as never);
              }}
              style={({ pressed }) => ({
                flex: 1,
                minWidth: 48,
                minHeight: 48,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 2,
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <View style={{ width: 30, height: 26, alignItems: 'center', justifyContent: 'center' }}>
                {tab.Icon ? (
                  <tab.Icon size={24} color={color} strokeWidth={1.75} />
                ) : (
                  <Text style={{ fontSize: 20, lineHeight: 26 }}>{tab.emoji}</Text>
                )}
                {showBadge ? (
                  <Animated.View
                    pointerEvents="none"
                    style={{
                      position: 'absolute',
                      top: -5,
                      right: -9,
                      minWidth: 18,
                      height: 18,
                      paddingHorizontal: 4,
                      borderRadius: 9,
                      backgroundColor: colors.attention,
                      alignItems: 'center',
                      justifyContent: 'center',
                      transform: [{ scale: badgeScale }],
                    }}
                  >
                    <Text
                      style={{
                        ...typeScale.caption,
                        lineHeight: 16,
                        fontFamily: fonts.semibold,
                        color: colors.onPrimary,
                      }}
                    >
                      {badge}
                    </Text>
                  </Animated.View>
                ) : null}
              </View>
              <Text
                numberOfLines={1}
                style={{
                  ...typeScale.caption,
                  color,
                  fontFamily: selected ? fonts.semibold : fonts.medium,
                  maxWidth: '100%',
                }}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Agent's browser"
        accessibilityHint={
          presence === 'needs'
            ? 'My Agent needs you in the browser'
            : presence === 'using'
              ? 'My Agent is using the browser'
              : undefined
        }
        onPress={() => router.push('/browser')}
        style={({ pressed }) => ({
          position: 'absolute',
          right: BAR_EDGE,
          top: 0,
          width: BAR_ROUND_RESERVE,
          height: BAR_ROUND_RESERVE,
          borderRadius: BAR_ROUND_RESERVE / 2,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surface,
          elevation: 8,
          shadowColor: '#000',
          shadowOpacity: 0.12,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 3 },
          opacity: pressed ? 0.75 : 1,
        })}
      >
        <Laptop size={24} color={colors.ink} strokeWidth={1.75} />
        {presence !== 'none' ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 8,
              right: 8,
              width: 12,
              height: 12,
              borderRadius: 6,
              backgroundColor: presence === 'needs' ? colors.attention : colors.accent,
              borderWidth: 2,
              borderColor: colors.surface,
            }}
          />
        ) : null}
      </Pressable>
      </View>
    </View>
  );
}
