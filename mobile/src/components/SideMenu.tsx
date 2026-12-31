import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Keyboard,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { router, usePathname } from 'expo-router';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import {
  Activity as ActivityIcon,
  Brain,
  ChevronRight,
  Cpu,
  Library,
  ListChecks,
  ListTodo,
  MessageCircle,
  Pencil,
  Plus,
  Replace,
  Search,
  Settings,
  Shapes,
  SquarePen,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { useApp } from '../state/AppProvider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, IconButton, SearchField, Secondary, Sheet } from './ui';
import { Ring } from './Ring';
import { LivingMark } from './LivingMark';
import { ChatSettingsForm, MainChatSettings } from './ChatSettings';
import { FloatingMenu, type FloatingMenuItem } from './FloatingMenu';
import {
  BUILTIN_HREFS,
  BUILTIN_LABELS,
  barOrderTabs,
  isBuiltinEntry,
  resolveLayout,
  sanitizeLayout,
  type BuiltinEntry,
  type LayoutEntry,
} from '../lib/my-apps-layout';
import { menuHref, menuPlaceForEntry } from '../lib/menu-places';
import {
  connectedChannels,
  draggedIndex,
  moveEntry,
  moveLayoutTab,
  moveTabTarget,
  sideMenuAccessibility,
  sideMenuAnimationMs,
  sideMenuPageStyle,
  sortChatsNewestFirst,
  visibleMenuChats,
} from '../lib/side-menu';
import {
  SEARCH_EMPTY_TEXT,
  SEARCH_PLACEHOLDER,
  highlightSnippet,
  searchEverywhere,
  type SearchHit,
} from '../lib/search';
import { BOT_NAME_LIMIT, checkBotName } from '../lib/bot-name';
import {
  CHAT_DELETED_NOTICE,
  bulkDeleteQuestion,
  bulkDeleteSummary,
  deleteChatQuestion,
} from '../lib/chat-delete';
import { ownerName, shortenNameEnd } from '../lib/bidi';
import { toast } from '../lib/toast';
import { alert } from '../lib/alert';
import { botSeenKey, isBotUnread } from '../lib/chat-state';
import { directionStyle, isPersianText } from '../lib/direction';
import { formatRelative } from '../lib/format';
import { chatEntryRingState } from '../lib/status';
import type { Bot, ChannelsAnswer, ModelsResponse } from '../api/types';

// ---------------------------------------------------------------------------
// Context and sliding page
// ---------------------------------------------------------------------------

interface SideMenuContextValue {
  openMenu: () => void;
  closeMenu: () => void;
  isOpen: boolean;
}

const SideMenuContext = createContext<SideMenuContextValue | null>(null);

export function useSideMenu(): SideMenuContextValue {
  const context = useContext(SideMenuContext);
  return context ?? { openMenu: () => undefined, closeMenu: () => undefined, isOpen: false };
}

/**
 * Holds the side menu under the page. The page moves to the right with rounded
 * corners and stays visible as a dimmed strip; the menu lies under it at the
 * left, about three quarters wide. Follows the finger on the UI thread.
 */
export function SideMenuProvider({ children }: { children: React.ReactNode }) {
  const { colors, reduceMotion } = useTheme();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const menuWidth = Math.min(340, Math.round(width * 0.75));
  const progress = useSharedValue(0);
  const start = useSharedValue(0);

  const setOpenFromUI = useCallback((value: boolean) => setOpen(value), []);

  useEffect(() => {
    progress.value = withTiming(open ? 1 : 0, { duration: sideMenuAnimationMs(reduceMotion) });
  }, [open, reduceMotion, progress]);

  // Opening the side menu closes the keyboard so its foot is fully visible.
  useEffect(() => {
    if (open) Keyboard.dismiss();
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [open]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(open && !reduceMotion)
        .onBegin(() => {
          start.value = progress.value;
        })
        .onUpdate((event) => {
          const next = start.value + event.translationX / Math.max(1, menuWidth);
          progress.value = Math.max(0, Math.min(1, next));
        })
        .onEnd((event) => {
          const shouldClose = progress.value < 0.6 || event.velocityX < -600;
          progress.value = withTiming(shouldClose ? 0 : 1, { duration: 180 });
          runOnJS(setOpenFromUI)(!shouldClose);
        }),
    [open, reduceMotion, menuWidth, progress, start, setOpenFromUI],
  );

  const pageStyle = useAnimatedStyle(() => {
    const style = sideMenuPageStyle(progress.value, menuWidth);
    return {
      transform: [{ translateX: style.translateX }],
      borderRadius: style.radius,
      opacity: style.opacity,
    };
  });
  const a11y = sideMenuAccessibility(open);

  const value = useMemo<SideMenuContextValue>(
    () => ({ openMenu: () => setOpen(true), closeMenu: () => setOpen(false), isOpen: open }),
    [open],
  );

  return (
    <SideMenuContext.Provider value={value}>
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <View
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
          accessibilityElementsHidden={!open}
          pointerEvents={open ? 'auto' : 'none'}
          style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: menuWidth }}
        >
          <SideMenuPanel open={open} onClose={() => setOpen(false)} />
        </View>
        <GestureDetector gesture={pan}>
          <Animated.View
            accessibilityElementsHidden={a11y.pageHidden}
            importantForAccessibility={a11y.pageHidden ? 'no-hide-descendants' : 'auto'}
            accessibilityViewIsModal={a11y.pageModal}
            style={[{ flex: 1, overflow: 'hidden', backgroundColor: colors.background }, pageStyle]}
          >
            {children}
            {open ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close menu"
                onPress={() => setOpen(false)}
                style={StyleSheet.absoluteFill}
              >
                <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.22)' }} />
              </Pressable>
            ) : null}
          </Animated.View>
        </GestureDetector>
      </View>
    </SideMenuContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Menu panel
// ---------------------------------------------------------------------------

const builtinIcons: Record<BuiltinEntry, LucideIcon> = {
  library: Library,
  todo: ListTodo,
};

const ROW_HEIGHT = 52;

function SectionHeading({ children }: { children: string }) {
  const { colors } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{
        ...typeScale.caption,
        color: colors.inkMuted,
        fontFamily: fonts.medium,
        paddingHorizontal: spacing.lg,
        paddingTop: spacing.lg,
        paddingBottom: spacing.xs,
      }}
    >
      {children}
    </Text>
  );
}

function SideMenuPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const {
    api,
    bots,
    activeBotId,
    appState,
    chat,
    busy,
    seenReplies,
    openChat,
    myApps,
    myAppsLayout,
    saveMyAppsLayout,
    updateChatBot,
    deleteChat,
    deleteChats,
    startNewChat,
    activeBotId: currentBotId,
  } = useApp();
  void activeBotId;

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [actionBot, setActionBot] = useState<Bot | null>(null);
  const [renameBot, setRenameBot] = useState<Bot | null>(null);
  const [renameText, setRenameText] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<'main' | string | null>(null);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [channels, setChannels] = useState<ChannelsAnswer | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const bulkDeletingRef = useRef(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragDy, setDragDy] = useState(0);
  const [showAllChats, setShowAllChats] = useState(false);
  const menuScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  // The side menu shows the tabs in the same order as the bottom bar (TASK-18B 14).
  const orderedLayout = useMemo(() => {
    const layout = sanitizeLayout(myAppsLayout);
    return { ...layout, tabs: barOrderTabs(layout.tabs) };
  }, [myAppsLayout]);
  const tabs = orderedLayout.tabs;
  const sortedBots = useMemo(() => sortChatsNewestFirst(bots), [bots]);
  const connected = useMemo(() => connectedChannels(channels), [channels]);

  // Load channels each time the menu opens and refresh on app state changes.
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    void api
      .getChannels()
      .then((answer) => {
        if (!cancelled) setChannels(answer);
      })
      .catch(() => {
        if (!cancelled) setChannels(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, api]);

  useEffect(() => {
    if (!open) {
      setSearchOpen(false);
      setQuery('');
      setHits([]);
      setSelecting(false);
      setSelectedIds([]);
      setDragIndex(null);
      setDragDy(0);
      setShowAllChats(false);
      menuScrollRef.current?.scrollTo({ y: 0, animated: false });
    } else {
      // The menu always opens scrolled to the top.
      menuScrollRef.current?.scrollTo({ y: 0, animated: false });
    }
  }, [open]);

  useEffect(() => {
    if (open) requestAnimationFrame(() => menuScrollRef.current?.scrollTo({ y: 0, animated: false }));
  }, [open]);

  useEffect(() => {
    if (!settingsTarget || models) return undefined;
    let cancelled = false;
    void api
      .getModels()
      .then((answer) => {
        if (!cancelled) setModels(answer);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [settingsTarget, models, api]);

  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setHits([]);
      setSearchError(null);
      setSearchBusy(false);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearchBusy(true);
      setSearchError(null);
      void searchEverywhere((value, botId) => api.searchMessages(value, botId), text, bots)
        .then((result) => {
          if (!cancelled) setHits(result);
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setHits([]);
            setSearchError(error instanceof Error ? error.message : 'The search did not finish. Try again.');
          }
        })
        .finally(() => {
          if (!cancelled) setSearchBusy(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, bots, api]);

  const closeAnd = (action: () => void) => {
    onClose();
    action();
  };

  const activeTab = (entry: LayoutEntry): boolean => {
    if (isBuiltinEntry(entry)) return pathname === `/${entry}`;
    return pathname === `/app/${entry.slice(4)}`;
  };

  const openTab = (entry: LayoutEntry) => {
    closeAnd(() => router.navigate(menuHref(menuPlaceForEntry(entry)) as never));
  };

  const openMainChat = () => {
    closeAnd(() => {
      void openChat(null).then(() => router.navigate('/'));
    });
  };

  const openBot = (botId: string) => {
    closeAnd(() => {
      void openChat(botId).then(() => router.navigate('/'));
    });
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  };

  const selectedBots = bots.filter((bot) => selectedIds.includes(bot.id));

  const askBulkDelete = () => {
    if (bulkDeletingRef.current || selectedBots.length === 0) return;
    const entries = selectedBots.map((bot) => ({ id: bot.id, name: bot.name }));
    const q = bulkDeleteQuestion(entries.map((entry) => entry.name));
    alert(q.title, q.body, [
      { text: q.cancelLabel, style: 'cancel' },
      {
        text: q.deleteLabel,
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (bulkDeletingRef.current) return;
            bulkDeletingRef.current = true;
            try {
              const result = await deleteChats(entries);
              const summary = bulkDeleteSummary(result.deleted, result.failed);
              if (result.failed.length) alert('Chats deleted', summary);
              else if (result.deleted.length === 1) toast(CHAT_DELETED_NOTICE);
              else toast(summary);
              setSelectedIds([]);
              setSelecting(false);
            } finally {
              bulkDeletingRef.current = false;
            }
          })();
        },
      },
    ]);
  };

  const askDeleteBot = (bot: Bot) => {
    const q = deleteChatQuestion(bot.name, bot.status === 'working');
    alert(q.title, q.body, [
      { text: q.cancelLabel, style: 'cancel' },
      {
        text: q.deleteLabel,
        style: 'destructive',
        onPress: () => {
          void (async () => {
            const result = await deleteChat(bot.id);
            if (result.ok) toast(CHAT_DELETED_NOTICE);
            else alert('Could not delete the chat', result.message ?? 'Try again.');
          })();
        },
      },
    ]);
  };

  const openRename = (bot: Bot) => {
    setRenameBot(bot);
    setRenameText(bot.name);
    setRenameError(null);
  };

  const saveRename = async () => {
    if (!renameBot || renameBusy) return;
    const check = checkBotName(renameText);
    if (!check.ok) {
      setRenameError(check.message);
      return;
    }
    if (check.name === renameBot.name) {
      setRenameBot(null);
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await updateChatBot(renameBot.id, { name: check.name });
      setRenameBot(null);
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : 'The chat was not renamed. Try again.');
    } finally {
      setRenameBusy(false);
    }
  };

  const actionItems: FloatingMenuItem[] = actionBot
    ? [
        { key: 'rename', label: 'Rename', Icon: Pencil, onPress: () => openRename(actionBot) },
        { key: 'settings', label: 'Chat settings', Icon: Settings, onPress: () => setSettingsTarget(actionBot.id) },
        {
          key: 'select',
          label: 'Select',
          Icon: ListChecks,
          onPress: () => {
            setSelecting(true);
            setSelectedIds([actionBot.id]);
          },
        },
        { key: 'delete', label: 'Delete', Icon: Trash2, destructive: true, onPress: () => askDeleteBot(actionBot) },
      ]
    : [];

  const resolved = useMemo(
    () =>
      resolveLayout(
        myAppsLayout,
        myApps.map((app) => ({ id: app.id, name: app.name, icon: app.icon, appears: app.appears })),
        new Date(),
      ),
    [myAppsLayout, myApps],
  );

  const commitTabOrder = (from: number, to: number) => {
    setDragIndex(null);
    setDragDy(0);
    if (from === to) return;
    void saveMyAppsLayout(moveLayoutTab(orderedLayout, from, to));
  };

  const moveTabByAction = (index: number, direction: -1 | 1) => {
    const target = moveTabTarget(tabs.length, index, direction);
    if (target === null) return;
    void saveMyAppsLayout(moveLayoutTab(orderedLayout, index, target));
  };

  const dragPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => dragIndex !== null,
        onMoveShouldSetPanResponder: () => dragIndex !== null,
        onPanResponderMove: (_, gesture) => setDragDy(gesture.dy),
        onPanResponderRelease: (_, gesture) => {
          if (dragIndex === null) return;
          commitTabOrder(dragIndex, draggedIndex(dragIndex, gesture.dy, ROW_HEIGHT, tabs.length));
        },
        onPanResponderTerminate: () => {
          setDragIndex(null);
          setDragDy(0);
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dragIndex, tabs.length, myAppsLayout],
  );

  const ownApps = resolved.menuApps;
  const menuChats = useMemo(() => visibleMenuChats(sortedBots, currentBotId, 6), [sortedBots, currentBotId]);
  const shownChats = showAllChats ? sortedBots : menuChats.visible;

  return (
    <View
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!open}
      pointerEvents={open ? 'auto' : 'none'}
      style={{ flex: 1, backgroundColor: colors.surface, paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingHorizontal: spacing.lg,
          height: 56,
          borderBottomWidth: hairline,
          borderColor: colors.line,
        }}
      >
        <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
          <LivingMark size={28} state="done" active={false} decorative />
        </View>
        <Text accessibilityRole="header" numberOfLines={1} style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold, flex: 1 }}>
          My Agent
        </Text>
        <IconButton
          label="Close menu"
          onPress={onClose}
          icon={<X size={22} color={colors.inkMuted} strokeWidth={1.75} />}
        />
      </View>

      {searchOpen ? (
        <View style={{ flex: 1 }}>
          <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm }}>
            <SearchField
              value={query}
              onChangeText={setQuery}
              placeholder={SEARCH_PLACEHOLDER}
              accessibilityLabel={SEARCH_PLACEHOLDER}
              autoFocus
            />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: spacing.md }}>
            {searchBusy ? <Secondary style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>Searching…</Secondary> : null}
            {searchError ? (
              <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>
                {searchError}
              </Text>
            ) : null}
            {!searchBusy && !searchError && query.trim() && hits.length === 0 ? (
              <Secondary style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>{SEARCH_EMPTY_TEXT}</Secondary>
            ) : null}
            {hits.map((hit) => (
              <Pressable
                key={`${hit.chatId ?? 'main'}:${hit.message.id}`}
                accessibilityRole="button"
                accessibilityLabel={`${ownerName(hit.chatName, 40)}. ${hit.snippet}. Open message.`}
                onPress={() => {
                  closeAnd(() => {
                    void openChat(hit.chatId);
                    router.push({
                      pathname: '/(tabs)',
                      params: { messageId: hit.message.id, botId: hit.chatId ?? '' },
                    });
                  });
                }}
                style={({ pressed }) => ({
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.sm,
                  borderTopWidth: hairline,
                  borderColor: colors.line,
                  gap: 2,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                  {hit.chatName} · {formatRelative(hit.message.createdAt)}
                </Text>
                <Text numberOfLines={2} style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                  {highlightSnippet(hit.snippet, query).map((part, partIndex) =>
                    part.match ? (
                      <Text
                        key={partIndex}
                        style={{ ...typeScale.secondary, color: colors.ink, backgroundColor: colors.attentionSurface, fontFamily: fonts.semibold }}
                      >
                        {part.text}
                      </Text>
                    ) : (
                      <Text key={partIndex}>{part.text}</Text>
                    ),
                  )}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : selecting ? (
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.xs }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, flex: 1 }}>Select chats to delete</Text>
            <Button
              label="Cancel"
              variant="ghost"
              fullWidth={false}
              onPress={() => {
                setSelecting(false);
                setSelectedIds([]);
              }}
            />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled">
            {sortedBots.map((bot) => {
              const selected = selectedIds.includes(bot.id);
              return (
                <Pressable
                  key={bot.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={`${ownerName(bot.name, 40)}${selected ? '. Selected.' : '. Not selected.'}`}
                  onPress={() => toggleSelected(bot.id)}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.md,
                    minHeight: touchTarget,
                    paddingHorizontal: spacing.lg,
                    borderTopWidth: hairline,
                    borderColor: colors.line,
                    backgroundColor: selected ? colors.surfaceSage : 'transparent',
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <View
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 6,
                      borderWidth: hairline,
                      borderColor: selected ? colors.accent : colors.line,
                      backgroundColor: selected ? colors.accent : colors.surface,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {selected ? <Text style={{ color: colors.onPrimary, fontSize: 16, lineHeight: 20 }}>✓</Text> : null}
                  </View>
                  <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, flex: 1 }}>
                    {bot.name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={{ padding: spacing.lg, borderTopWidth: hairline, borderColor: colors.line }}>
            <Button
              label={`Delete (${selectedIds.length})`}
              variant="outline"
              onPress={askBulkDelete}
              disabled={selectedIds.length === 0}
              style={{ borderColor: colors.error }}
            />
          </View>
        </View>
      ) : (
        <ScrollView ref={menuScrollRef} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: spacing.md }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="My Agent. Main chat"
            accessibilityState={{ selected: pathname === '/' }}
            onPress={openMainChat}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              minHeight: ROW_HEIGHT,
              paddingHorizontal: spacing.lg,
              backgroundColor: pathname === '/' ? colors.surfaceSage : 'transparent',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <View style={{ width: 22, alignItems: 'center', justifyContent: 'center' }}>
              <MessageCircle size={22} color={colors.ink} strokeWidth={1.75} />
            </View>
            <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium, flex: 1 }}>
              My Agent
            </Text>
          </Pressable>

          {sortedBots.length > 0 ? (
            <>
              <SectionHeading>Chats</SectionHeading>
              {shownChats.map((bot) => {
                const ring = chatEntryRingState({ bot, appState, chat, busy: false });
                const unread = isBotUnread(bot, seenReplies[bot.id] ?? (currentBotId === bot.id ? botSeenKey(bot) : undefined));
                const nameDir = directionStyle(bot.name);
                return (
                  <Pressable
                    key={bot.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${ownerName(bot.name, 40)}${unread ? '. Unread.' : ''}${currentBotId === bot.id ? '. Open.' : ''}. Hold for actions.`}
                    accessibilityActions={[{ name: 'openActions', label: 'Chat actions' }]}
                    onAccessibilityAction={(event) => {
                      if (event.nativeEvent.actionName === 'openActions') setActionBot(bot);
                    }}
                    onPress={() => openBot(bot.id)}
                    onLongPress={() => setActionBot(bot)}
                    delayLongPress={350}
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.md,
                      minHeight: 48,
                      paddingHorizontal: spacing.lg,
                      backgroundColor: currentBotId === bot.id ? colors.surfaceSage : 'transparent',
                      opacity: pressed ? 0.7 : 1,
                    })}
                  >
                    <View style={{ width: 22, alignItems: 'center', justifyContent: 'center' }}>
                      {ring === 'working' ? (
                        <Ring state="working" size={20} label={`${ownerName(bot.name, 40)} is working`} />
                      ) : bot.question ? (
                        <Text style={{ fontSize: 18, lineHeight: 22, color: colors.attention }}>?</Text>
                      ) : null}
                    </View>
                    <Text
                      numberOfLines={1}
                      style={{
                        ...typeScale.message,
                        color: colors.ink,
                        fontFamily: isPersianText(bot.name) ? fonts.persian : currentBotId === bot.id ? fonts.semibold : fonts.body,
                        writingDirection: nameDir.writingDirection,
                        textAlign: 'left',
                        flex: 1,
                      }}
                    >
                      {ownerName(bot.name, 24)}
                    </Text>
                    {unread ? (
                      <View
                        accessibilityLabel="Unread"
                        style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent }}
                      />
                    ) : null}
                  </Pressable>
                );
              })}
              {menuChats.all ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={showAllChats ? 'Show fewer chats' : `All chats (${menuChats.total})`}
                  onPress={() => setShowAllChats((value) => !value)}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.md,
                    minHeight: 48,
                    paddingHorizontal: spacing.lg,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <View style={{ width: 22 }} />
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, flex: 1 }}>
                    {showAllChats ? 'Show fewer chats' : `All chats (${menuChats.total})`}
                  </Text>
                  <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
                </Pressable>
              ) : null}
            </>
          ) : null}

          <SectionHeading>Tabs</SectionHeading>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted, paddingHorizontal: spacing.lg, paddingTop: 2, paddingBottom: spacing.xs }}>
            Press and hold to reorder
          </Text>
          <View {...dragPan.panHandlers}>
            {tabs.map((entry, index) => {
              const lifted = dragIndex === index;
              const Icon = isBuiltinEntry(entry) ? builtinIcons[entry] : null;
              const app = !isBuiltinEntry(entry) ? myApps.find((item) => item.id === entry.slice(4)) : undefined;
              const label = isBuiltinEntry(entry) ? BUILTIN_LABELS[entry] : ownerName(app?.name ?? 'App', 24);
              const selected = activeTab(entry);
              const isDragging = dragIndex !== null;
              return (
                <View
                  key={entry}
                  style={{
                    transform: [{ translateY: lifted ? dragDy : 0 }],
                    zIndex: lifted ? 5 : 1,
                    elevation: lifted ? 6 : 0,
                    backgroundColor: lifted ? colors.surface : 'transparent',
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${label}${selected ? '. Open.' : ''}`}
                    accessibilityState={{ selected }}
                    accessibilityHint="Press and hold to reorder. Move up and Move down are actions."
                    accessibilityActions={[
                      ...(index > 0 ? [{ name: 'moveUp', label: 'Move up' }] : []),
                      ...(index < tabs.length - 1 ? [{ name: 'moveDown', label: 'Move down' }] : []),
                    ]}
                    onAccessibilityAction={(event) => {
                      if (event.nativeEvent.actionName === 'moveUp') moveTabByAction(index, -1);
                      else if (event.nativeEvent.actionName === 'moveDown') moveTabByAction(index, 1);
                    }}
                    onPress={() => {
                      if (dragIndex !== null) {
                        setDragIndex(null);
                        setDragDy(0);
                        return;
                      }
                      openTab(entry);
                    }}
                    onLongPress={() => {
                      setDragIndex(index);
                      setDragDy(0);
                    }}
                    delayLongPress={300}
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.md,
                      minHeight: ROW_HEIGHT,
                      paddingHorizontal: spacing.lg,
                      backgroundColor: selected ? colors.surfaceSage : 'transparent',
                      opacity: isDragging && !lifted ? 0.85 : pressed ? 0.7 : 1,
                    })}
                  >
                    {Icon ? (
                      <Icon size={22} color={colors.ink} strokeWidth={1.75} />
                    ) : (
                      <Text style={{ fontSize: 20, width: 22, textAlign: 'center' }}>{app?.icon || '📱'}</Text>
                    )}
                    <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium, flex: 1 }}>
                      {label}
                    </Text>
                    {isDragging && lifted ? (
                      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Moving</Text>
                    ) : null}
                  </Pressable>
                </View>
              );
            })}
          </View>

          <SectionHeading>More</SectionHeading>
          {ownApps.map((app) => (
            <Pressable
              key={app.id}
              accessibilityRole="button"
              accessibilityLabel={`${ownerName(app.name, 40)}. Open app`}
              onPress={() => closeAnd(() => router.navigate({ pathname: '/app/[id]', params: { id: app.id } }))}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.md,
                minHeight: ROW_HEIGHT,
                paddingHorizontal: spacing.lg,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Text style={{ fontSize: 20, width: 22, textAlign: 'center' }}>{app.icon || '📱'}</Text>
              <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium, flex: 1 }}>
                {ownerName(app.name, 24)}
              </Text>
              <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
            </Pressable>
          ))}
          {[
            { key: 'goals', label: 'Goals', Icon: ListChecks, href: '/goals' as const },
            { key: 'connectors', label: 'Connectors', Icon: Shapes, href: '/apps' as const },
            { key: 'memory', label: 'Memory', Icon: Brain, href: '/memory' as const },
            { key: 'model', label: 'Models', Icon: Cpu, href: '/model' as const },
            { key: 'activity', label: 'Activity', Icon: ActivityIcon, href: '/activity' as const },
          ].map((row) => (
            <Pressable
              key={row.key}
              accessibilityRole="button"
              accessibilityLabel={row.label}
              onPress={() => closeAnd(() => router.push(row.href))}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.md,
                minHeight: ROW_HEIGHT,
                paddingHorizontal: spacing.lg,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <row.Icon size={22} color={colors.ink} strokeWidth={1.75} />
              <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium, flex: 1 }}>{row.label}</Text>
              <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
            </Pressable>
          ))}

          {connected.length > 0 ? (
            <>
              <SectionHeading>Channels</SectionHeading>
              {connected.map((channel) => (
                <Pressable
                  key={channel.provider}
                  accessibilityRole="button"
                  accessibilityLabel={`${channel.name}. ${channel.state}. Open connectors`}
                  onPress={() => closeAnd(() => router.push('/apps'))}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.md,
                    minHeight: ROW_HEIGHT,
                    paddingHorizontal: spacing.lg,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <MessageCircle size={22} color={colors.accent} strokeWidth={1.75} />
                  <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                    <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium, flexShrink: 1 }}>
                      {channel.name}
                    </Text>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{channel.state}</Text>
                  </View>
                  <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
                </Pressable>
              ))}
            </>
          ) : null}

        </ScrollView>
      )}

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingHorizontal: spacing.sm,
          paddingVertical: spacing.sm,
          borderTopWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surface,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Settings"
          onPress={() => closeAnd(() => router.push('/settings'))}
          style={({ pressed }) => ({
            width: touchTarget,
            height: touchTarget,
            borderRadius: touchTarget / 2,
            borderWidth: hairline,
            borderColor: colors.line,
            backgroundColor: colors.surfaceSage,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Settings size={20} color={colors.ink} strokeWidth={1.75} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Search all chats"
          accessibilityHint="Opens search in all chats"
          onPress={() => setSearchOpen(true)}
          style={({ pressed }) => ({
            flex: 1,
            minHeight: touchTarget,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.xs,
            paddingHorizontal: spacing.md,
            borderRadius: radii.input,
            borderWidth: hairline,
            borderColor: colors.line,
            backgroundColor: colors.background,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Search size={18} color={colors.inkMuted} strokeWidth={1.75} />
          <Text numberOfLines={1} style={{ ...typeScale.secondary, color: colors.inkMuted, flexShrink: 0 }}>
            Search
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New chat"
          accessibilityHint="Opens an empty new chat"
          onPress={() => closeAnd(() => {
            startNewChat();
            router.navigate('/');
          })}
          style={({ pressed }) => ({
            width: touchTarget,
            height: touchTarget,
            borderRadius: touchTarget / 2,
            backgroundColor: colors.primary,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <SquarePen size={20} color={colors.onPrimary} strokeWidth={1.75} />
        </Pressable>
      </View>

      <FloatingMenu
        visible={actionBot !== null}
        onClose={() => setActionBot(null)}
        items={actionItems}
        title={actionBot ? `Actions for ${actionBot.name}` : 'Chat actions'}
      />

      <Sheet visible={renameBot !== null} onClose={() => setRenameBot(null)} title="Rename chat" hasField>
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.lg, gap: spacing.md }}>
          {renameError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
              {renameError}
            </Text>
          ) : null}
          <TextInput
            value={renameText}
            onChangeText={(text) => {
              setRenameText(text);
              if (renameError) setRenameError(null);
            }}
            onEndEditing={() => void saveRename()}
            accessibilityLabel="Chat name"
            maxLength={BOT_NAME_LIMIT}
            editable={!renameBusy}
            returnKeyType="done"
            style={{
              ...typeScale.message,
              color: colors.ink,
              fontFamily: isPersianText(renameText) ? fonts.persian : fonts.body,
              writingDirection: directionStyle(renameText).writingDirection,
              textAlign: directionStyle(renameText).textAlign,
              minHeight: touchTarget,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.background,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
            }}
          />
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Button label="Cancel" variant="outline" fullWidth={false} onPress={() => setRenameBot(null)} />
            <Button
              label="Save"
              fullWidth={false}
              loading={renameBusy}
              disabled={!renameText.trim()}
              onPress={() => void saveRename()}
            />
          </View>
        </View>
      </Sheet>

      <Sheet visible={settingsTarget !== null} onClose={() => setSettingsTarget(null)} title="Chat settings" hasField>
        {settingsTarget === 'main' ? (
          <MainChatSettings models={models} onClose={() => setSettingsTarget(null)} />
        ) : settingsTarget ? (
          (() => {
            const bot = bots.find((entry) => entry.id === settingsTarget);
            return bot ? (
              <ChatSettingsForm
                key={bot.id}
                bot={bot}
                models={models}
                openModelSignal={0}
                onClose={() => setSettingsTarget(null)}
              />
            ) : null;
          })()
        ) : null}
      </Sheet>
    </View>
  );
}

export { BUILTIN_HREFS, isBuiltinEntry };
