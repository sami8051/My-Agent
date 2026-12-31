import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Keyboard,
  Pressable,
  RefreshControl,
  SectionList,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  ArrowUp,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  EyeOff,
  ListTodo,
  MessageCircle,
  Mic,
  MoreVertical,
  Plus,
  Search,
  Square,
  Undo2,
  X,
} from 'lucide-react-native';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RequireSession, TabScreen } from '../../components/TabScreen';
import { Button, Caption, ChoiceChip, EmptyState, ErrorState, Field, IconButton, Secondary, Sheet, SkeletonRows } from '../../components/ui';
import { FloatingMenu, type FloatingMenuItem } from '../../components/FloatingMenu';
import { BottomFade } from '../../components/BottomFade';
import { KEYBOARD_AIR, useKeyboardHeight } from '../../components/Keyboard';
import { Ring } from '../../components/Ring';
import { useApp } from '../../state/AppProvider';
import { useTheme } from '../../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../../theme/tokens';
import { MyAppsError } from '../../api/client';
import { uuidv4 } from '../../lib/ids';
import { ownerName } from '../../lib/bidi';
import { feelHaptic } from '../../lib/haptics';
import { TICK_HOLD_MS } from '../../lib/feel';
import {
  describeAgain,
  describeReminder,
  joinReminderLists,
  localDateKey,
  localTimeKey,
  pad2,
  type FullReminder,
} from '../../lib/reminders-plan';
import { Alert } from 'react-native';
import type { Schedule, ScheduleIdea, Task } from '../../api/types';
import { useSyncExternalStore } from 'react';
import {
  getHiddenSuggestionIds,
  getSuggestionVersion,
  hideSuggestionId,
  subscribeSuggestions,
  unhideSuggestionId,
} from '../../lib/suggestion-sync';
import { BACKGROUND_PAUSED_LINE, readPause, resumeBackgroundWork } from '../../lib/background-work';
import { pauseStore } from '../../state/owner-storage';
import {
  applyKindFilter,
  buildDoneSection,
  buildScheduledSection,
  TASK_KIND_FILTERS,
  taskDetailActions,
  taskStatusLabel,
  type ScheduledRow,
  type TaskActionId,
  type TaskDetailState,
  type TaskKindFilter,
} from '../../lib/tasks';
import {
  ALL_CHATS_FILTER,
  SUGGESTED_START_HEIGHT,
  SUGGESTED_START_HIT_SLOP,
  TODO_SCROLL_RETRIES_MS,
  addChipsVisible,
  applyTaskFilter,
  buildTaskSections,
  chatFilterLabel,
  chatFilterOptions,
  hideSuggestion,
  MAIN_CHAT_FILTER,
  unhideSuggestion,
  type DoneRow,
  type DoneTaskRow,
  type ImportantRow,
  type SuggestedRow,
  type TaskRow,
  type TaskSection,
  type TaskSectionKey,
  type TodoRow,
  type WorkingRow,
} from '../../lib/tasks';
import { CHIPS_FADE_HEIGHT, CHIPS_FADE_STEPS, bottomFadeOpacities, fieldAboveBarBottom } from '../../lib/bottom-bar';
import { useOpenedIds, markTaskOpened, unmarkTaskOpened } from '../../state/tasks-store';
import { taskChatName } from '../../lib/new-chat-name';
import { applyAudioMode } from '../../lib/audio-mode';

type Repeat = 'none' | 'daily' | 'weekly' | 'monthly';
import { completeReminder, queuedReminderIds } from '../../lib/reminder-actions';
import { directionStyle, isPersianText } from '../../lib/direction';
import { readReminderQueue } from '../../notifications/reminder-queue';
import {
  getNotificationPermissionInfo,
  openNotificationSettings,
  requestNotificationPermission,
  syncNotifications,
} from '../../notifications';
import { OLDER_SERVER_MESSAGE } from '../../lib/older-server';
import { formatTimer, formatRelative, truncate } from '../../lib/format';

const AGAIN_CHOICES = [15, 30, 60, 120];
const DAILY_CHOICES: Array<{ label: string; value: string | null }> = [
  { label: 'Off', value: null },
  { label: '08:00', value: '08:00' },
  { label: '09:00', value: '09:00' },
  { label: '12:00', value: '12:00' },
  { label: '18:00', value: '18:00' },
  { label: '20:00', value: '20:00' },
];

type TaskDetailSelection =
  | { kind: 'important'; row: ImportantRow }
  | { kind: 'working'; row: WorkingRow }
  | { kind: 'done-task'; row: DoneTaskRow };

interface Draft {
  id: string | null;
  kind: 'todo' | 'timed';
  text: string;
  note: string;
  date: string;
  time: string;
  repeat: Repeat;
  days: number[];
  againEvery: number | null;
  againUntil: string;
}

function emptyDraft(kind: 'todo' | 'timed' = 'todo'): Draft {
  return {
    id: null,
    kind,
    text: '',
    note: '',
    date: '',
    time: '',
    repeat: 'none',
    days: [],
    againEvery: null,
    againUntil: '21:00',
  };
}

function draftFromReminder(reminder: FullReminder): Draft {
  return {
    id: reminder.id,
    kind: (reminder.kind ?? 'timed') === 'todo' ? 'todo' : 'timed',
    text: reminder.text,
    note: reminder.note ?? '',
    date: ((reminder.kind ?? 'timed') === 'todo' ? reminder.due : reminder.date) ?? '',
    time: reminder.time ?? '',
    repeat: reminder.repeat ?? 'none',
    days: reminder.days ?? [],
    againEvery: reminder.againEvery ?? null,
    againUntil: reminder.againUntil ?? '21:00',
  };
}

function describeRow(reminder: FullReminder): string {
  const parts: string[] = [];
  const kind = reminder.kind ?? 'timed';
  if (kind === 'todo') {
    if (reminder.due) parts.push(`Due ${reminder.due}`);
  } else {
    parts.push(describeReminder(reminder));
  }
  if (kind === 'todo' && reminder.againEvery) parts.push(describeAgain(reminder));
  return parts.filter(Boolean).join(' · ');
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** Direction and Persian font for text written by the owner (M9). */
function ownerTextStyle(text: string, weight: 'regular' | 'medium' = 'regular') {
  const dir = directionStyle(text);
  const rtl = isPersianText(text);
  return {
    fontFamily: rtl
      ? weight === 'medium'
        ? fonts.persianMedium
        : fonts.persian
      : weight === 'medium'
        ? fonts.medium
        : fonts.body,
    writingDirection: dir.writingDirection,
    textAlign: dir.textAlign,
  } as const;
}

function SwipeRow({
  reminder,
  queued,
  onPress,
  onFinish,
  onReopen,
}: {
  reminder: FullReminder;
  queued?: boolean;
  onPress: () => void;
  onFinish: () => void;
  onReopen: () => void;
}) {
  const { colors, reduceMotion } = useTheme();
  const [ticking, setTicking] = useState(false);
  const tickScale = useRef(new Animated.Value(0)).current;
  const tickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (tickTimer.current) clearTimeout(tickTimer.current);
    },
    [],
  );
  const done = reminder.state === 'done';
  const when = describeRow(reminder);
  const owner = ownerTextStyle(reminder.text, 'medium');
  const late = (reminder.kind ?? 'timed') === 'todo' && reminder.state !== 'done' && Boolean(reminder.due) && reminder.due! < localDateKey(new Date());
  // A ticked item draws its tick, waits 600 ms, then moves to Done today, with Undo (TASK-19A 5).
  const startTick = () => {
    if (done || ticking) return;
    feelHaptic('tick');
    setTicking(true);
    if (reduceMotion) {
      tickScale.setValue(1);
    } else {
      tickScale.setValue(0);
      Animated.spring(tickScale, { toValue: 1, useNativeDriver: true, speed: 22, bounciness: 6 }).start();
    }
    tickTimer.current = setTimeout(() => {
      onFinish();
    }, TICK_HOLD_MS);
  };
  return (
    <View style={{ backgroundColor: colors.background }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingLeft: spacing.sm,
          paddingRight: spacing.lg,
          paddingVertical: spacing.xs,
          borderBottomWidth: hairline,
          borderColor: colors.line,
          minHeight: touchTarget + 12,
        }}
      >
        {done ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Reopen ${reminder.text}`}
            accessibilityHint="Marks this as open again."
            onPress={onReopen}
            hitSlop={4}
            style={({ pressed }) => ({
              width: touchTarget,
              height: touchTarget,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <View
              style={{
                width: 24,
                height: 24,
                borderRadius: 12,
                borderWidth: 1.5,
                borderColor: colors.accent,
                backgroundColor: colors.surfaceSage,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Check size={16} color={colors.accent} strokeWidth={2.25} />
            </View>
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Finish ${reminder.text}`}
            accessibilityHint="Marks this as done. You can undo for 6 seconds."
            onPress={startTick}
            disabled={ticking}
            hitSlop={4}
            style={({ pressed }) => ({
              width: touchTarget,
              height: touchTarget,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <View
              style={{
                width: 24,
                height: 24,
                borderRadius: 12,
                borderWidth: 1.5,
                borderColor: ticking ? colors.accent : colors.inkMuted,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {ticking ? (
                <Animated.View style={reduceMotion ? undefined : { transform: [{ scale: tickScale }] }}>
                  <Check size={16} color={colors.accent} strokeWidth={2.25} />
                </Animated.View>
              ) : null}
            </View>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${reminder.text}. ${when || 'No date'}. ${done ? 'Done.' : ''} Opens details.`}
          onPress={onPress}
          style={({ pressed }) => ({
            flex: 1,
            minHeight: touchTarget,
            justifyContent: 'center',
            gap: 2,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Text
            style={{
              ...typeScale.message,
              color: done ? colors.inkMuted : colors.ink,
              fontFamily: owner.fontFamily,
              writingDirection: owner.writingDirection,
              textAlign: owner.textAlign,
              textDecorationLine: done ? 'line-through' : 'none',
            }}
          >
            {reminder.text}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            {late ? (
              <View style={{ backgroundColor: colors.attentionSurface, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 1 }}>
                <Text style={{ ...typeScale.caption, color: colors.attention }}>Late</Text>
              </View>
            ) : null}
            {when ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{when}</Text> : null}
            {done && reminder.doneAt ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                Done {reminder.doneAt.slice(0, 10)}
              </Text>
            ) : null}
          </View>
          {queued ? (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              Will be sent when your PC is reachable
            </Text>
          ) : null}
        </Pressable>
      </View>
    </View>
  );
}

function StateRing({ state }: { state: 'needs' | 'ready' }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 18,
        height: 18,
        borderRadius: 9,
        borderWidth: 2,
        borderColor: state === 'needs' ? colors.attention : colors.accent,
        backgroundColor: state === 'needs' ? colors.attentionSurface : colors.surfaceSage,
      }}
    />
  );
}

function TodoContent() {
  const { api, refreshTick, refreshNow, serverUrl, appState, bots, chat, openChat, startNewChat, sendText, sendVoice } = useApp();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const openedIds = useOpenedIds();
  const [todos, setTodos] = useState<FullReminder[]>([]);
  const [reminders, setReminders] = useState<FullReminder[]>([]);
  const [ideas, setIdeas] = useState<ScheduleIdea[]>([]);
  const [dailyAt, setDailyAt] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [folded, setFolded] = useState<Record<TaskSectionKey, boolean>>({
    important: false,
    working: false,
    suggested: false,
    todo: false,
    done: true,
    scheduled: false,
  });
  const [filterChat, setFilterChat] = useState<string>(ALL_CHATS_FILTER);
  const [filterMenu, setFilterMenu] = useState(false);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [addFocused, setAddFocused] = useState(false);
  const [modeMenu, setModeMenu] = useState(false);
  const [modeAnchor, setModeAnchor] = useState<{ left: number; top: number } | null>(null);
  const modeChipRef = useRef<React.ComponentRef<typeof Pressable>>(null);
  const addInputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const listRef = useRef<
    SectionList<TaskRow, { key: TaskSectionKey; title: string; count: number; data: TaskRow[] }>
  >(null);
  const pendingTodoScroll = useRef<string | null>(null);
  const keyboardHeight = useKeyboardHeight();
  useSyncExternalStore(subscribeSuggestions, getSuggestionVersion);
  const hiddenSuggestions = getHiddenSuggestionIds();
  const [kindFilter, setKindFilter] = useState<TaskKindFilter>('all');
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [backgroundPaused, setBackgroundPaused] = useState(false);
  const [undoSuggestion, setUndoSuggestion] = useState<string | null>(null);
  const suggestionUndoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [suggestionMenu, setSuggestionMenu] = useState<SuggestedRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [olderServer, setOlderServer] = useState(false);
  const [notificationsOn, setNotificationsOn] = useState(true);
  const [addText, setAddText] = useState('');
  const [addMode, setAddMode] = useState<'todo' | 'agent'>('todo');
  const [addDate, setAddDate] = useState('');
  const [addTime, setAddTime] = useState('');
  const [addRepeat, setAddRepeat] = useState<Repeat>('none');
  const [addAgain, setAddAgain] = useState<number | null>(null);
  const [addAgainUntil, setAddAgainUntil] = useState('21:00');
  const [chipSheet, setChipSheet] = useState<'date' | 'time' | 'repeat' | 'keep' | 'daily' | null>(null);
  const [saving, setSaving] = useState(false);
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [undo, setUndo] = useState<{ id: string; text: string; kind: 'todo' | 'timed'; doneDate: string | null; previous: FullReminder[]; previousReminders: FullReminder[] } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [seenUndo, setSeenUndo] = useState<{ messageId: string; label: string } | null>(null);
  const seenUndoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reopenUndo, setReopenUndo] = useState<{ reminder: FullReminder } | null>(null);
  const reopenUndoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [taskDetail, setTaskDetail] = useState<TaskDetailSelection | null>(null);
  const [detailTask, setDetailTask] = useState<Task | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailToken = useRef(0);
  const [suggestionPreview, setSuggestionPreview] = useState<SuggestedRow | null>(null);
  const mounted = useRef(true);

  // Voice field of the add bar.
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder, 200);
  const [recording, setRecording] = useState(false);
  const [sendingVoice, setSendingVoice] = useState(false);
  const recordingRef = useRef(false);

  useEffect(
    () => () => {
      mounted.current = false;
      if (undoTimer.current) clearTimeout(undoTimer.current);
      if (seenUndoTimer.current) clearTimeout(seenUndoTimer.current);
      if (reopenUndoTimer.current) clearTimeout(reopenUndoTimer.current);
      if (suggestionUndoTimer.current) clearTimeout(suggestionUndoTimer.current);
      if (recordingRef.current) {
        try {
          void Promise.resolve(recorder.stop()).catch(() => undefined);
        } catch {
          // The recorder may already be stopped.
        }
      }
      void applyAudioMode({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    },
    [recorder],
  );

  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);

  const load = useCallback(
    async (showSpinner: boolean) => {
      if (showSpinner) setLoading(true);
      try {
        const queue = await readReminderQueue().catch(() => []);
        if (mounted.current && serverUrl) setQueuedIds(queuedReminderIds(queue, serverUrl));
        const answer = await api.getMyAppsTodos();
        if (!mounted.current) return;
        setTodos(answer.todos);
        setDailyAt(answer.dailyAt);
        setOlderServer(false);
        setError(null);
        try {
          const full = await api.getMyAppsRemindersFull();
          if (!mounted.current) return;
          setReminders(full.reminders.filter((item) => (item.kind ?? 'timed') !== 'todo'));
        } catch {
          if (mounted.current) setReminders([]);
        }
        try {
          const ideasAnswer = await api.getScheduleIdeas();
          if (mounted.current) setIdeas(Array.isArray(ideasAnswer?.ideas) ? ideasAnswer.ideas : []);
        } catch {
          if (mounted.current) setIdeas([]);
        }
        try {
          const list = await api.getSchedules();
          if (mounted.current) setSchedules(Array.isArray(list) ? list : []);
        } catch {
          if (mounted.current) setSchedules([]);
        }
        const pause = await readPause(pauseStore, serverUrl);
        if (mounted.current) setBackgroundPaused(pause !== null);
        // Plan the rings again now that this screen has the fresh lists (item 2).
        void syncNotifications();
      } catch (caught) {
        if (!mounted.current) return;
        if (caught instanceof MyAppsError && (caught.kind === 'not_set_up' || caught.status === 404)) {
          setOlderServer(true);
          setError(OLDER_SERVER_MESSAGE);
        } else {
          setError(caught instanceof Error ? caught.message : 'Try again.');
        }
      } finally {
        if (mounted.current) {
          setLoading(false);
          setRefreshing(false);
          setLoaded(true);
        }
      }
    },
    [api, serverUrl],
  );

  const checkPermission = useCallback(async () => {
    const info = await getNotificationPermissionInfo();
    if (mounted.current) setNotificationsOn(info.granted);
    return info;
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load(!loaded);
      void checkPermission();
    }, [load, checkPermission, loaded]),
  );

  useEffect(() => {
    if (refreshTick <= 0) return;
    void load(false);
  }, [refreshTick, load]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void load(false);
    void checkPermission();
  }, [load, checkPermission]);

  const now = new Date();
  const todayKey = localDateKey(now);
  const all = useMemo(() => joinReminderLists(todos, reminders), [todos, reminders]);

  // All task sections from the real sources (TASK-18A 2).
  const allSections = useMemo<TaskSection[]>(() => {
    const sources = {
      messages: appState?.messages ?? [],
      bots,
      tasks: appState?.tasks ?? [],
      ideas,
      todos,
      reminders,
      openedIds,
      now,
    };
    if (kindFilter === 'scheduled') {
      return applyKindFilter(buildScheduledSection(schedules), 'scheduled');
    }
    if (kindFilter === 'done') {
      return applyTaskFilter(buildDoneSection(sources), { chat: filterChat, query });
    }
    const built = buildTaskSections(sources);
    const visible = built
      .map((section) =>
        section.key === 'suggested'
          ? {
              ...section,
              items: section.items.filter((item) => item.kind !== 'suggested' || !hiddenSuggestions.includes(item.id)),
            }
          : section,
      )
      .filter((section) => section.items.length > 0);
    return applyKindFilter(applyTaskFilter(visible, { chat: filterChat, query }), kindFilter);
  }, [appState?.messages, appState?.tasks, bots, ideas, hiddenSuggestions, todos, reminders, openedIds, filterChat, query, todayKey, kindFilter, schedules]);

  const resumeBackground = async () => {
    if (!serverUrl) return;
    try {
      const { failed } = await resumeBackgroundWork(api, pauseStore, serverUrl);
      if (failed.length) setError(`Still off: ${failed.join(', ')}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Try again.');
    }
    await load(false);
  };

  const toggleSchedule = async (row: ScheduledRow) => {
    try {
      await api.updateSchedule(row.scheduleId, { enabled: !row.enabled, expectedRevision: row.revision });
      await load(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Try again.');
    }
  };

  const runScheduleNow = async (row: ScheduledRow) => {
    try {
      await api.runSchedule(row.scheduleId);
      await load(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Try again.');
    }
  };

  const deleteScheduleRow = (row: ScheduledRow) => {
    Alert.alert('Delete this schedule?', `“${row.title}” will not run again.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void api
            .deleteSchedule(row.scheduleId)
            .then(() => load(false))
            .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Try again.'));
        },
      },
    ]);
  };

  // Bring the just-added owner task into view: To do unfolded, scrolled to it (TASK-18B 2).
  // The new row can sit outside the first rendered batch, so the scroll tries a few times
  // and starts again when the list reports that the index was not measured (TASK-18C A3).
  const sectionsRef = useRef(allSections);
  sectionsRef.current = allSections;
  const scrollToTodoItem = useCallback((text: string, animated: boolean): boolean => {
    const sections = sectionsRef.current;
    const sectionIndex = sections.findIndex((section) => section.key === 'todo');
    if (sectionIndex < 0) return false;
    const itemIndex = sections[sectionIndex]!.items.findIndex(
      (item) => item.kind === 'todo' && item.reminder.text === text,
    );
    if (itemIndex < 0) return false;
    try {
      listRef.current?.scrollToLocation({ sectionIndex, itemIndex, animated, viewPosition: 0.5 });
      return true;
    } catch {
      // The list may not be laid out yet; a later try scrolls again.
      return false;
    }
  }, []);
  useEffect(() => {
    const text = pendingTodoScroll.current;
    if (!text) return undefined;
    const hasRow = allSections.some(
      (section) =>
        section.key === 'todo' &&
        section.items.some((item) => item.kind === 'todo' && item.reminder.text === text),
    );
    if (!hasRow) return undefined;
    const timers = TODO_SCROLL_RETRIES_MS.map((ms, index) =>
      setTimeout(() => {
        scrollToTodoItem(text, index === 0);
        if (index === TODO_SCROLL_RETRIES_MS.length - 1 && pendingTodoScroll.current === text) {
          pendingTodoScroll.current = null;
        }
      }, ms),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [allSections, scrollToTodoItem]);

  const askNotifications = async () => {
    const info = await checkPermission();
    if (!info.granted) {
      if (info.canAskAgain) {
        const granted = await requestNotificationPermission();
        if (granted) await syncNotifications();
      } else {
        await openNotificationSettings();
      }
      await checkPermission();
    }
  };

  const clearAdd = () => {
    setAddText('');
    setAddDate('');
    setAddTime('');
    setAddRepeat('none');
    setAddAgain(null);
    setAddAgainUntil('21:00');
  };

  const addItem = async () => {
    const text = addText.trim();
    if (!text || saving) return;
    setFormError(null);
    if (addMode === 'agent') {
      setSaving(true);
      try {
        // The chat name comes from the typed words, at most 24 characters,
        // cut at a word (TASK-18B 5). "Voice task" is only for a voice message.
        const existing = bots.map((bot) => bot.name);
        const name = taskChatName(text, existing, 24);
        const created = await api.createBot(name, null);
        await refreshNow();
        await openChat(created.id);
        await sendText({ text });
        clearAdd();
        addInputRef.current?.blur();
        Keyboard.dismiss();
        setAddFocused(false);
        router.navigate('/');
      } catch (caught) {
        setFormError(caught instanceof Error ? caught.message : 'Try again.');
      } finally {
        if (mounted.current) setSaving(false);
      }
      return;
    }
    const timed = addTime.trim().length > 0 || addRepeat !== 'none';
    if (addDate && !isValidDate(addDate)) {
      setFormError('Give the date as YYYY-MM-DD.');
      return;
    }
    if (addTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(addTime.trim())) {
      setFormError('Give the time as HH:mm, for example 09:30.');
      return;
    }
    if (timed && !addDate) {
      setFormError('Choose a date for a reminder with a time or repeat.');
      return;
    }
    setSaving(true);
    const meta = { clientId: uuidv4(), at: new Date().toISOString() };
    try {
      if (timed) {
        await api.createMyAppReminder(
          {
            text,
            kind: 'timed',
            date: addDate,
            time: addTime.trim() || '09:00',
            repeat: addRepeat,
            ...(addRepeat === 'weekly' ? { days: [new Date().getDay() === 0 ? 7 : new Date().getDay()] } : {}),
            ...(addAgain ? { againEvery: addAgain, againUntil: addAgainUntil } : {}),
          },
          meta,
        );
      } else {
        await api.createMyAppsTodo(
          {
            text,
            ...(addDate ? { due: addDate } : {}),
            ...(addAgain ? { againEvery: addAgain, againUntil: addAgainUntil } : {}),
          },
          meta,
        );
      }
      if (!mounted.current) return;
      clearAdd();
      setChipSheet(null);
      // The gesture is finished: the field loses focus and the chips row goes away (TASK-18C A1).
      addInputRef.current?.blur();
      Keyboard.dismiss();
      setAddFocused(false);
      setFolded((current) => ({ ...current, todo: false }));
      if (filterChat !== ALL_CHATS_FILTER) setFilterChat(ALL_CHATS_FILTER);
      if (query) setQuery('');
      pendingTodoScroll.current = text;
      await load(false);
      void syncNotifications();
    } catch (caught) {
      if (!mounted.current) return;
      if (caught instanceof MyAppsError && (caught.kind === 'not_set_up' || caught.status === 404)) {
        setFormError(OLDER_SERVER_MESSAGE);
      } else {
        setFormError(caught instanceof Error ? caught.message : 'Try again.');
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const startMic = async () => {
    if (!addMode || sendingVoice) return;
    if (addMode === 'todo') {
      setFormError('Voice messages go to a chat. Choose “Let My Agent do it” first.');
      return;
    }
    setFormError(null);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setFormError('Microphone access is off. Allow it in Android settings to record a voice task.');
        return;
      }
      await applyAudioMode({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecording(true);
    } catch {
      setFormError('Could not start recording. Check microphone access and try again.');
      await applyAudioMode({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    }
  };

  const stopAndSendMic = async () => {
    if (sendingVoice || !recording) return;
    setSendingVoice(true);
    try {
      await recorder.stop();
      const uri = recorder.uri;
      setRecording(false);
      await applyAudioMode({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
      if (!uri) {
        setFormError('The recording was empty. Try again.');
        return;
      }
      const existing = bots.map((bot) => bot.name);
      const name = taskChatName('', existing, 24, true);
      const created = await api.createBot(name, null);
      await refreshNow();
      await openChat(created.id);
      await sendVoice({ uri, name: `voice-task-${Date.now()}.m4a`, type: 'audio/mp4' });
      router.navigate('/');
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : 'The voice task was not sent. Try again.');
    } finally {
      if (mounted.current) setSendingVoice(false);
    }
  };

  const finishItem = async (reminder: FullReminder) => {
    const before = todos;
    const beforeReminders = reminders;
    const kind = (reminder.kind ?? 'timed') === 'todo' ? 'todo' : 'timed';
    const at = new Date();
    const completed = completeReminder(reminder, at);
    if (kind === 'todo') {
      setTodos((current) => current.map((item) => (item.id === reminder.id ? completed.next : item)));
    } else {
      setReminders((current) => current.map((item) => (item.id === reminder.id ? completed.next : item)));
    }
    const meta = { clientId: uuidv4(), at: at.toISOString() };
    setFolded((current) => ({ ...current, done: false }));
    setSeenUndo(null);
    setReopenUndo(null);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({
      id: reminder.id,
      text: reminder.text,
      kind,
      doneDate: completed.doneDate,
      previous: before,
      previousReminders: beforeReminders,
    });
    undoTimer.current = setTimeout(() => {
      if (mounted.current) setUndo(null);
    }, 6000);
    try {
      if (kind === 'todo') {
        await api.doneMyAppsTodo(reminder.id, meta);
      } else {
        await api.doneMyAppReminder(reminder.id, {
          ...meta,
          ...(completed.doneDate ? { date: completed.doneDate } : {}),
        });
      }
      await load(false);
    } catch (caught) {
      if (!mounted.current) return;
      setTodos(before);
      setReminders(beforeReminders);
      setError(caught instanceof Error ? caught.message : 'Try again.');
    }
  };

  const undoFinish = async () => {
    if (!undo) return;
    const current = undo;
    setUndo(null);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setTodos(current.previous);
    setReminders(current.previousReminders);
    try {
      const meta = { clientId: uuidv4(), at: new Date().toISOString() };
      if (current.kind === 'todo') {
        await api.doneMyAppsTodo(current.id, meta, true);
      } else {
        await api.doneMyAppReminder(
          current.id,
          { ...meta, ...(current.doneDate ? { date: current.doneDate } : {}) },
          true,
        );
      }
      await load(false);
    } catch (caught) {
      if (mounted.current) setError(caught instanceof Error ? caught.message : 'Try again.');
    }
  };

  const reopenItem = async (reminder: FullReminder) => {
    const kind = (reminder.kind ?? 'timed') === 'todo' ? 'todo' : 'timed';
    const before = todos;
    const beforeReminders = reminders;
    const optimistic: FullReminder = { ...reminder, state: 'open' };
    if (kind === 'todo') {
      setTodos((current) => current.map((item) => (item.id === reminder.id ? optimistic : item)));
    } else {
      setReminders((current) => current.map((item) => (item.id === reminder.id ? optimistic : item)));
    }
    const meta = { clientId: uuidv4(), at: new Date().toISOString() };
    setUndo(null);
    setSeenUndo(null);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    if (reopenUndoTimer.current) clearTimeout(reopenUndoTimer.current);
    setReopenUndo({ reminder });
    reopenUndoTimer.current = setTimeout(() => {
      if (mounted.current) setReopenUndo(null);
    }, 6000);
    try {
      if (kind === 'todo') await api.doneMyAppsTodo(reminder.id, meta, true);
      else await api.doneMyAppReminder(reminder.id, meta, true);
      await load(false);
      void syncNotifications();
    } catch (caught) {
      if (!mounted.current) return;
      setTodos(before);
      setReminders(beforeReminders);
      setError(caught instanceof Error ? caught.message : 'Try again.');
    }
  };

  const undoReopen = () => {
    if (!reopenUndo) return;
    const reminder = reopenUndo.reminder;
    setReopenUndo(null);
    if (reopenUndoTimer.current) clearTimeout(reopenUndoTimer.current);
    void finishItem(reminder);
  };

  const markTaskSeen = (messageId: string | null) => {
    if (!messageId) return;
    markTaskOpened(messageId);
    setFolded((current) => ({ ...current, done: false }));
    closeTaskDetail();
    setUndo(null);
    setReopenUndo(null);
    if (seenUndoTimer.current) clearTimeout(seenUndoTimer.current);
    setSeenUndo({ messageId, label: 'Task marked as seen' });
    seenUndoTimer.current = setTimeout(() => {
      if (mounted.current) setSeenUndo(null);
    }, 6000);
  };

  const undoMarkSeen = () => {
    if (!seenUndo) return;
    const messageId = seenUndo.messageId;
    setSeenUndo(null);
    if (seenUndoTimer.current) clearTimeout(seenUndoTimer.current);
    unmarkTaskOpened(messageId);
  };

  const keepInImportant = (finishMessageId: string | null) => {
    if (!finishMessageId) return;
    unmarkTaskOpened(finishMessageId);
    closeTaskDetail();
  };

  const closeTaskDetail = () => {
    detailToken.current += 1;
    setTaskDetail(null);
    setDetailLoading(false);
    setDetailError(null);
  };

  const openTaskDetail = (selection: TaskDetailSelection) => {
    const taskId = selection.kind === 'done-task' ? selection.row.taskId : selection.row.taskId ?? null;
    setTaskDetail(selection);
    setDetailError(null);
    const live = taskId ? (appState?.tasks ?? []).find((task) => task.id === taskId) ?? null : null;
    setDetailTask(live);
    const token = detailToken.current + 1;
    detailToken.current = token;
    if (!taskId) {
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    void api.getTask(taskId)
      .then((answer) => {
        if (detailToken.current !== token) return;
        if (answer?.task) setDetailTask(answer.task);
      })
      .catch(() => {
        if (detailToken.current !== token) return;
        setDetailError('Could not refresh details. Showing the last known data.');
      })
      .finally(() => {
        if (detailToken.current === token) setDetailLoading(false);
      });
  };

  const openDetailInChat = async (selection: TaskDetailSelection) => {
    const ready = selection.kind === 'important' && selection.row.state === 'ready';
    const chatId =
      selection.kind === 'important'
        ? selection.row.target.chatId
        : selection.kind === 'working'
          ? selection.row.chatId
          : selection.row.chatId;
    const messageId =
      selection.kind === 'important'
        ? selection.row.target.messageId
        : selection.kind === 'done-task'
          ? selection.row.finishMessageId
          : null;
    if (ready) setFolded((current) => ({ ...current, done: false }));
    closeTaskDetail();
    await openTaskTarget(chatId, messageId, ready);
  };

  const confirmStopTask = (taskId: string) => {
    Alert.alert('Stop this task?', 'My Agent will stop working on it.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Stop',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await api.stopTask(taskId);
              await refreshNow();
              await load(false);
              closeTaskDetail();
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'Try again.');
            }
          })();
        },
      },
    ]);
  };

  const saveEdit = async () => {
    if (!editing || saving) return;
    const text = editing.text.trim();
    if (!text) {
      setFormError('Write something first.');
      return;
    }
    if (editing.date && !isValidDate(editing.date)) {
      setFormError('Give the date as YYYY-MM-DD.');
      return;
    }
    if (editing.kind === 'timed') {
      if (!editing.date) {
        setFormError('A reminder needs a date.');
        return;
      }
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(editing.time)) {
        setFormError('Give the time as HH:mm, for example 09:30.');
        return;
      }
    }
    setSaving(true);
    setFormError(null);
    const meta = { clientId: uuidv4(), at: new Date().toISOString() };
    try {
      if (!editing.id) {
        if (editing.kind === 'todo') {
          await api.createMyAppsTodo(
            {
              text,
              ...(editing.date ? { due: editing.date } : {}),
              ...(editing.note ? { note: editing.note } : {}),
              ...(editing.againEvery ? { againEvery: editing.againEvery, againUntil: editing.againUntil } : {}),
            },
            meta,
          );
        } else {
          await api.createMyAppReminder(
            {
              text,
              kind: 'timed',
              date: editing.date,
              time: editing.time,
              repeat: editing.repeat,
              ...(editing.repeat === 'weekly' ? { days: editing.days.length ? editing.days : [new Date().getDay() === 0 ? 7 : new Date().getDay()] } : {}),
              ...(editing.note ? { note: editing.note } : {}),
              ...(editing.againEvery ? { againEvery: editing.againEvery, againUntil: editing.againUntil } : {}),
            },
            meta,
          );
        }
      } else if (editing.kind === 'todo') {
        await api.patchMyAppsTodo(
          editing.id,
          {
            text,
            due: editing.date || null,
            note: editing.note,
            againEvery: editing.againEvery,
            ...(editing.againEvery ? { againUntil: editing.againUntil } : {}),
          },
          meta,
        );
      } else {
        await api.updateMyAppReminderFull(
          editing.id,
          {
            text,
            date: editing.date,
            time: editing.time,
            repeat: editing.repeat,
            ...(editing.repeat === 'weekly' ? { days: editing.days.length ? editing.days : [new Date().getDay() === 0 ? 7 : new Date().getDay()] } : {}),
            note: editing.note,
            againEvery: editing.againEvery,
            ...(editing.againEvery ? { againUntil: editing.againUntil } : {}),
          },
          meta,
        );
      }
      if (!mounted.current) return;
      setEditing(null);
      await load(false);
      void syncNotifications();
    } catch (caught) {
      if (!mounted.current) return;
      if (caught instanceof MyAppsError && (caught.kind === 'not_set_up' || caught.status === 404)) {
        setFormError(OLDER_SERVER_MESSAGE);
      } else {
        setFormError(caught instanceof Error ? caught.message : 'Try again.');
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const deleteEdit = async () => {
    if (!editing || !editing.id || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      if (editing.kind === 'todo') await api.deleteMyAppsTodo(editing.id);
      else await api.deleteMyAppReminder(editing.id);
      if (!mounted.current) return;
      setEditing(null);
      await load(false);
      void syncNotifications();
    } catch (caught) {
      if (!mounted.current) return;
      setFormError(caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const confirmDeleteEdit = () => {
    if (!editing || !editing.id || saving) return;
    Alert.alert('Delete this task?', `“${editing.text}” will be removed. This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => void deleteEdit(),
      },
    ]);
  };

  const stopKeep = async (reminder: FullReminder) => {
    const meta = { clientId: uuidv4(), at: new Date().toISOString() };
    try {
      if ((reminder.kind ?? 'timed') === 'todo') {
        await api.patchMyAppsTodo(reminder.id, { againEvery: null, againUntil: null }, meta);
      } else {
        await api.updateMyAppReminderFull(reminder.id, { againEvery: null, againUntil: null }, meta);
      }
      await load(false);
      void syncNotifications();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Try again.');
    }
  };

  const setDaily = async (value: string | null) => {
    setSaving(true);
    setFormError(null);
    try {
      await api.patchMyAppsTodoSettings({ dailyAt: value });
      if (!mounted.current) return;
      setDailyAt(value);
      setChipSheet(null);
      void syncNotifications();
    } catch (caught) {
      if (mounted.current) setFormError(caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const openReminderSheet = (reminder: FullReminder) => {
    setFormError(null);
    setEditing(draftFromReminder(reminder));
  };

  const openTaskTarget = async (chatId: string | null, messageId: string | null, ready = false) => {
    if (ready && messageId) markTaskOpened(messageId);
    await openChat(chatId);
    if (messageId) {
      router.navigate({
        pathname: '/(tabs)',
        params: { messageId, botId: chatId ?? '' },
      });
    } else {
      router.navigate('/');
    }
  };

  const startSuggestion = async (row: SuggestedRow) => {
    feelHaptic('start');
    const text = `${row.title}, ${row.when}`;
    startNewChat();
    await sendText({ text });
    router.navigate('/');
  };

  const hideSuggested = (row: SuggestedRow) => {
    feelHaptic('longPress');
    hideSuggestionId(row.id);
    setUndoSuggestion(row.id);
    if (suggestionUndoTimer.current) clearTimeout(suggestionUndoTimer.current);
    suggestionUndoTimer.current = setTimeout(() => {
      if (mounted.current) setUndoSuggestion(null);
    }, 6000);
  };

  const undoHideSuggested = () => {
    if (!undoSuggestion) return;
    unhideSuggestionId(undoSuggestion);
    setUndoSuggestion(null);
    if (suggestionUndoTimer.current) clearTimeout(suggestionUndoTimer.current);
  };

  const askKeepList = all.filter(
    (item) => (item.state ?? 'open') !== 'done' && Boolean(item.againEvery) && Boolean(item.createdAt) && now.getTime() - Date.parse(item.createdAt as string) >= 7 * 86_400_000,
  );

  const editingReminder = editing?.id ? all.find((item) => item.id === editing.id) ?? null : null;

  const detailState: TaskDetailState | null = taskDetail
    ? taskDetail.kind === 'important'
      ? taskDetail.row.state
      : taskDetail.kind === 'working'
        ? 'working'
        : 'done-task'
    : null;
  const detailTaskId = taskDetail
    ? taskDetail.kind === 'done-task'
      ? taskDetail.row.taskId
      : taskDetail.row.taskId ?? null
    : null;
  const detailLiveTask = detailTaskId
    ? detailTask ?? (appState?.tasks ?? []).find((task) => task.id === detailTaskId) ?? null
    : null;
  const detailStatus = detailLiveTask?.status ?? (taskDetail?.kind === 'done-task' ? taskDetail.row.status : null);
  const detailCanStop = Boolean(
    detailTaskId && detailStatus && ['working', 'queued', 'waiting', 'needs_you'].includes(detailStatus),
  );
  const detailHasMessageId = taskDetail
    ? taskDetail.kind === 'important'
      ? Boolean(taskDetail.row.target.messageId)
      : taskDetail.kind === 'done-task'
        ? Boolean(taskDetail.row.finishMessageId)
        : false
    : false;
  const detailFinishMessageId = taskDetail?.kind === 'done-task' ? taskDetail.row.finishMessageId : null;
  const detailIsOpened = Boolean(detailFinishMessageId && openedIds.includes(detailFinishMessageId));
  const detailActions: TaskActionId[] =
    detailState !== null
      ? taskDetailActions({
          state: detailState,
          hasMessageId: detailHasMessageId,
          hasFinishMessageId: Boolean(detailFinishMessageId),
          isOpened: detailIsOpened,
          canStop: detailCanStop,
        })
      : [];
  const detailChatId = taskDetail
    ? taskDetail.kind === 'important'
      ? taskDetail.row.target.chatId
      : taskDetail.kind === 'working'
        ? taskDetail.row.chatId
        : taskDetail.row.chatId
    : null;
  const detailChatLabel = detailChatId ? bots.find((bot) => bot.id === detailChatId)?.name ?? 'Chat' : 'My Agent';

  const filterOptions = useMemo(() => chatFilterOptions(bots), [bots]);
  const filterTitle = chatFilterLabel(filterChat, bots);

  const header = (
    <View>
      {!notificationsOn ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.sm,
            backgroundColor: colors.attentionSurface,
          }}
        >
          <BellOff size={20} color={colors.attention} strokeWidth={1.75} />
          <Text style={{ ...typeScale.secondary, color: colors.ink, flex: 1 }}>Reminders cannot ring. Turn on notifications</Text>
          <Button label="Turn on" variant="outline" fullWidth={false} onPress={() => void askNotifications()} />
        </View>
      ) : null}

      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md }}>
        {searchOpen ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.xs,
              borderWidth: hairline,
              borderColor: colors.line,
              borderRadius: radii.input,
              backgroundColor: colors.surface,
              paddingLeft: spacing.md,
              minHeight: touchTarget,
            }}
          >
            <Search size={20} color={colors.inkMuted} strokeWidth={1.75} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search tasks"
              placeholderTextColor={colors.inkMuted}
              accessibilityLabel="Search tasks"
              autoCorrect={false}
              autoFocus
              returnKeyType="search"
              style={{
                flex: 1,
                ...typeScale.message,
                color: colors.ink,
                paddingVertical: spacing.sm,
                paddingHorizontal: spacing.sm,
                minHeight: touchTarget,
              }}
            />
            {query ? (
              <IconButton
                label="Clear search"
                onPress={() => setQuery('')}
                icon={<X size={20} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            ) : null}
            <IconButton
              label="Close search"
              onPress={() => {
                setSearchOpen(false);
                setQuery('');
              }}
              icon={<X size={22} color={colors.ink} strokeWidth={1.75} />}
            />
          </View>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Filter: ${filterTitle}. Change chat filter`}
              onPress={() => setFilterMenu(true)}
              style={({ pressed }) => ({
                minHeight: touchTarget,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: spacing.md,
                borderRadius: radii.pill,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.surface,
                opacity: pressed ? 0.75 : 1,
                maxWidth: '70%',
              })}
            >
              <Text numberOfLines={1} style={{ ...typeScale.secondary, color: colors.ink, fontFamily: fonts.medium, flexShrink: 1 }}>
                {filterTitle}
              </Text>
              <ChevronDown size={16} color={colors.inkMuted} strokeWidth={1.75} />
            </Pressable>
            <View style={{ flex: 1 }} />
            <IconButton
              label="Search tasks"
              onPress={() => setSearchOpen(true)}
              icon={<Search size={22} color={colors.ink} strokeWidth={1.75} />}
            />
          </View>
        )}
      </View>

      <View style={{ flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, flexWrap: 'wrap' }}>
        {TASK_KIND_FILTERS.map((filter) => (
          <Pressable
            key={filter.id}
            accessibilityRole="button"
            accessibilityLabel={filter.label}
            accessibilityState={{ selected: kindFilter === filter.id }}
            onPress={() => setKindFilter(filter.id)}
            style={({ pressed }) => ({
              minHeight: 48,
              paddingHorizontal: spacing.md,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radii.pill,
              borderWidth: hairline,
              borderColor: kindFilter === filter.id ? colors.primary : colors.line,
              backgroundColor: kindFilter === filter.id ? colors.surfaceSage : colors.surface,
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <Text style={{ ...typeScale.secondary, color: colors.ink, fontFamily: kindFilter === filter.id ? fonts.semibold : fonts.medium }}>
              {filter.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {backgroundPaused ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.xs }}>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted, flex: 1 }}>{BACKGROUND_PAUSED_LINE}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Resume background work" onPress={() => void resumeBackground()} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.accent, fontFamily: fonts.semibold }}>Resume</Text>
          </Pressable>
        </View>
      ) : null}

      {askKeepList.map((reminder) => (
        <View
          key={`keep:${reminder.id}`}
          style={{
            marginHorizontal: spacing.lg,
            marginTop: spacing.sm,
            padding: spacing.md,
            borderRadius: radii.card,
            backgroundColor: colors.surfaceSage,
            gap: spacing.sm,
          }}
        >
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Keep reminding?</Text>
          <Secondary style={ownerTextStyle(reminder.text, 'regular')}>{reminder.text}</Secondary>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Button
              label="Yes"
              fullWidth={false}
              onPress={() => {
                void (async () => {
                  const meta = { clientId: uuidv4(), at: new Date().toISOString() };
                  try {
                    if ((reminder.kind ?? 'timed') === 'todo') await api.patchMyAppsTodo(reminder.id, { againEvery: reminder.againEvery ?? 30 }, meta);
                    else await api.updateMyAppReminderFull(reminder.id, { againEvery: reminder.againEvery ?? 30 }, meta);
                    await load(false);
                    void syncNotifications();
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : 'Try again.');
                  }
                })();
              }}
            />
            <Button label="Stop" variant="outline" fullWidth={false} onPress={() => void stopKeep(reminder)} />
          </View>
        </View>
      ))}
    </View>
  );

  if (loading && !loaded) {
    return (
      <TabScreen title="Tasks">
        <View style={{ paddingTop: spacing.lg }}>
          <SkeletonRows rows={6} />
        </View>
      </TabScreen>
    );
  }

  if (olderServer) {
    return (
      <TabScreen title="Tasks">
        <View style={{ flex: 1, padding: spacing.lg }}>
          <View
            style={{
              borderWidth: hairline,
              borderColor: colors.line,
              borderRadius: radii.card,
              backgroundColor: colors.surface,
              padding: spacing.lg,
            }}
          >
            <Text style={{ ...typeScale.secondary, color: colors.ink }}>{OLDER_SERVER_MESSAGE}</Text>
          </View>
        </View>
      </TabScreen>
    );
  }

  const sections = allSections.map((section) => {
    const isFolded = kindFilter === 'done' ? false : folded[section.key];
    return {
      key: section.key,
      title: section.title,
      count: section.items.length,
      data: isFolded ? [] : section.items,
    };
  });

  if (error && !allSections.length) {
    return (
      <TabScreen title="Tasks">
        <View style={{ flex: 1 }}>
          {header}
          <ErrorState
            message={olderServer ? OLDER_SERVER_MESSAGE : error}
            onRetry={olderServer ? undefined : () => void load(true)}
            retryLabel="Retry"
          />
        </View>
      </TabScreen>
    );
  }

  // Lift the add field with the measured keyboard height, as the chat Composer does (TASK-18B 1).
  const keyboardOpen = keyboardHeight > 0;
  const addFieldBottom = keyboardOpen
    ? keyboardHeight + insets.bottom + KEYBOARD_AIR
    : fieldAboveBarBottom(insets.bottom);
  const chipsVisible = addChipsVisible({ mode: addMode, focused: addFocused, text: addText });
  const listBottomPad = addFieldBottom + (chipsVisible ? 112 : 72);
  const dailyMenuItems: FloatingMenuItem[] = [
    {
      key: 'daily',
      label: dailyAt ? `Daily line at ${dailyAt}` : 'Daily line is off',
      Icon: Clock,
      onPress: () => {
        setFormError(null);
        setChipSheet('daily');
      },
    },
  ];

  const renderRow = (row: TaskRow) => {
    if (row.kind === 'scheduled') {
      return (
        <ScheduledRowView
          row={row}
          onToggle={() => void toggleSchedule(row)}
          onRun={() => void runScheduleNow(row)}
          onDelete={() => deleteScheduleRow(row)}
        />
      );
    }
    if (row.kind === 'important') {
      return (
        <View style={row.state === 'needs' ? { borderLeftWidth: 3, borderLeftColor: colors.attention } : undefined}>
          <ImportantRowView row={row} onOpen={() => openTaskDetail({ kind: 'important', row })} />
        </View>
      );
    }
    if (row.kind === 'working') {
      return <WorkingRowView row={row} onOpen={() => openTaskDetail({ kind: 'working', row })} />;
    }
    if (row.kind === 'done-task') {
      return <DoneTaskRowView row={row} onOpen={() => openTaskDetail({ kind: 'done-task', row })} />;
    }
    if (row.kind === 'suggested') {
      return (
        <SuggestedRowView
          row={row}
          onStart={() => void startSuggestion(row)}
          onPreview={() => setSuggestionPreview(row)}
          onMenu={() => setSuggestionMenu(row)}
          onHide={() => hideSuggested(row)}
        />
      );
    }
    if (row.kind === 'todo') {
      const reminder = (row as TodoRow).reminder;
      return (
        <SwipeRow
          reminder={reminder}
          queued={queuedIds.includes(reminder.id)}
          onPress={() => openReminderSheet(reminder)}
          onFinish={() => void finishItem(reminder)}
          onReopen={() => void reopenItem(reminder)}
        />
      );
    }
    const reminder = (row as DoneRow).reminder;
    return (
      <SwipeRow
        reminder={reminder}
        onPress={() => openReminderSheet(reminder)}
        onFinish={() => void finishItem(reminder)}
        onReopen={() => void reopenItem(reminder)}
      />
    );
  };

  return (
    <TabScreen title="Tasks" menuItems={dailyMenuItems} menuTitle="Tasks">
      <View style={{ flex: 1 }}>
      <SectionList
        ref={listRef}
        sections={sections}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <EmptyState
            title={
              kindFilter === 'done' && !query
                ? 'No finished tasks yet'
                : query
                  ? 'Nothing matches'
                  : 'All clear'
            }
            body={
              kindFilter === 'done' && !query
                ? 'Completed to-dos and finished work from My Agent stay here.'
                : query
                  ? 'Try other words or another chat filter.'
                  : 'Add a task below or wait for My Agent. Things that need you appear here.'
            }
          />
        }
        renderSectionHeader={({ section }) => {
          const key = section.key as TaskSectionKey;
          const isFolded = kindFilter === 'done' ? false : folded[key];
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${section.title}, ${section.count} ${section.count === 1 ? 'item' : 'items'}`}
              accessibilityHint={isFolded ? 'Opens the section' : 'Folds the section'}
              accessibilityState={{ expanded: !isFolded }}
              onPress={() => setFolded((current) => ({ ...current, [key]: !current[key] }))}
              style={{
                minHeight: 48,
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.xs,
                paddingHorizontal: spacing.lg,
                paddingTop: spacing.lg,
                paddingBottom: spacing.xs,
                backgroundColor: colors.background,
              }}
            >
              {isFolded ? (
                <ChevronRight size={18} color={colors.inkMuted} strokeWidth={1.75} />
              ) : (
                <ChevronDown size={18} color={colors.inkMuted} strokeWidth={1.75} />
              )}
              <Text style={{ ...typeScale.caption, color: colors.inkMuted, fontFamily: fonts.semibold }}>
                {section.title} ({section.count})
              </Text>
            </Pressable>
          );
        }}
        renderItem={({ item }) => renderRow(item as TaskRow)}
        initialNumToRender={16}
        onScrollToIndexFailed={() => {
          const text = pendingTodoScroll.current;
          if (!text) return;
          setTimeout(() => scrollToTodoItem(text, false), 160);
        }}
        stickySectionHeadersEnabled={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.inkMuted} />}
        contentContainerStyle={{ paddingBottom: listBottomPad }}
        keyboardShouldPersistTaps="handled"
      />

      <BottomFade />

      <FloatingMenu
        visible={filterMenu}
        onClose={() => setFilterMenu(false)}
        title="Filter by chat"
        items={filterOptions.map((option) => ({
          key: option.id,
          label: option.label,
          Icon: option.id === filterChat ? Check : ChevronRight,
          onPress: () => setFilterChat(option.id),
        }))}
      />

      <FloatingMenu
        visible={suggestionMenu !== null}
        onClose={() => setSuggestionMenu(null)}
        title="Suggestion actions"
        items={[
          {
            key: 'hide',
            label: 'Hide',
            Icon: EyeOff,
            onPress: () => {
              if (suggestionMenu) hideSuggested(suggestionMenu);
            },
          },
        ]}
      />

      <FloatingMenu
        visible={modeMenu}
        onClose={() => setModeMenu(false)}
        title="Send task to"
        placement="above-left"
        anchor={modeAnchor}
        dismissKeyboard={false}
        items={[
          {
            key: 'todo',
            label: 'To do: I do it',
            Icon: ListTodo,
            onPress: () => {
              setAddMode('todo');
              setFormError(null);
            },
          },
          {
            key: 'agent',
            label: 'Agent: My Agent does it',
            Icon: MessageCircle,
            onPress: () => {
              setAddMode('agent');
              setFormError(null);
            },
          },
        ]}
      />

      {/* Add a task: above the bar, text goes to To do or to a new chat. */}
      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: addFieldBottom,
          paddingHorizontal: spacing.lg,
          paddingBottom: spacing.xs,
          zIndex: 2,
        }}
      >
        {chipsVisible ? (
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: -CHIPS_FADE_HEIGHT,
              bottom: 0,
            }}
          >
            {bottomFadeOpacities(CHIPS_FADE_STEPS).map((opacity, index) => (
              <View
                key={index}
                style={{
                  height: CHIPS_FADE_HEIGHT / CHIPS_FADE_STEPS,
                  backgroundColor: colors.background,
                  opacity,
                }}
              />
            ))}
            <View style={{ flex: 1, backgroundColor: colors.background }} />
          </View>
        ) : null}
        {chipsVisible ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.xs }}>
            <ChoiceChip label={addDate ? `Date ${addDate}` : 'Date'} selected={Boolean(addDate)} onPress={() => { setFormError(null); setChipSheet('date'); }} />
            <ChoiceChip label={addTime ? `Time ${addTime}` : 'Time'} selected={Boolean(addTime)} onPress={() => { setFormError(null); setChipSheet('time'); }} />
            <ChoiceChip label={addRepeat === 'none' ? 'Repeat' : `Repeat ${addRepeat}`} selected={addRepeat !== 'none'} onPress={() => { setFormError(null); setChipSheet('repeat'); }} />
            <ChoiceChip label={addAgain ? `Keep reminding ${addAgain} min` : 'Keep reminding'} selected={Boolean(addAgain)} onPress={() => { setFormError(null); setChipSheet('keep'); }} />
          </View>
        ) : null}
        <View
          style={{
            borderRadius: radii.input,
            borderWidth: hairline,
            borderColor: colors.line,
            backgroundColor: colors.surface,
            paddingLeft: spacing.xs,
            paddingRight: spacing.xs,
            gap: spacing.xs,
            elevation: 4,
          }}
        >
          {formError && !editing && !chipSheet ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error, paddingHorizontal: spacing.md, paddingTop: spacing.sm }}>
              {formError}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
            <Pressable
              ref={modeChipRef}
              accessibilityRole="button"
              accessibilityLabel={`Send to: ${addMode === 'todo' ? 'To do: I do it' : 'Agent: My Agent does it'}. Change`}
              onPress={() => {
                setFormError(null);
                const node = modeChipRef.current;
                if (node && typeof node.measureInWindow === 'function') {
                  node.measureInWindow((x, y) => {
                    setModeAnchor({ left: x, top: y });
                    setModeMenu(true);
                  });
                } else {
                  setModeMenu(true);
                }
              }}
              style={({ pressed }) => ({
                minHeight: touchTarget,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 2,
                paddingLeft: spacing.sm,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.accent, fontFamily: fonts.semibold }}>
                {addMode === 'todo' ? 'To do' : 'Agent'}
              </Text>
              <ChevronDown size={14} color={colors.accent} strokeWidth={2} />
            </Pressable>
            <TextInput
              ref={addInputRef}
              value={addText}
              onChangeText={setAddText}
              placeholder={recording ? `Recording ${formatTimer(recorderState.durationMillis)}…` : 'Add a task'}
              placeholderTextColor={colors.inkMuted}
              accessibilityLabel="Add a task"
              editable={!recording}
              multiline={false}
              style={{
                flex: 1,
                ...typeScale.message,
                color: colors.ink,
                ...ownerTextStyle(addText, 'regular'),
                paddingVertical: spacing.sm,
                minHeight: 40,
              }}
              returnKeyType="done"
              submitBehavior="submit"
              onFocus={() => setAddFocused(true)}
              onBlur={() => setAddFocused(false)}
              onSubmitEditing={() => void addItem()}
            />
            {recording ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Stop and send voice task"
                onPress={() => void stopAndSendMic()}
                style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
              >
                <Square size={18} color={colors.accent} fill={colors.accent} strokeWidth={2} />
              </Pressable>
            ) : (
              <IconButton
                label="Record a voice task"
                onPress={() => void startMic()}
                disabled={sendingVoice}
                icon={<Mic size={22} color={colors.ink} strokeWidth={1.75} />}
              />
            )}
            {addText.trim() ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={addMode === 'todo' ? 'Add task' : 'Send task to a new chat'}
                onPress={() => void addItem()}
                disabled={saving}
                style={({ pressed }) => ({
                  width: touchTarget,
                  height: touchTarget,
                  borderRadius: radii.pill,
                  backgroundColor: colors.primary,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: saving ? 0.5 : pressed ? 0.8 : 1,
                })}
              >
                <ArrowUp size={22} color={colors.onPrimary} strokeWidth={1.75} />
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>

      {undoSuggestion ? (
        <View
          style={{
            position: 'absolute',
            left: spacing.lg,
            right: spacing.lg,
            bottom: addFieldBottom + 72,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            backgroundColor: colors.ink,
            borderRadius: radii.card,
            paddingLeft: spacing.md,
            paddingRight: spacing.xs,
            minHeight: touchTarget + 8,
          }}
        >
          <Text numberOfLines={1} style={{ ...typeScale.secondary, color: colors.background, flex: 1 }}>
            Suggestion hidden
          </Text>
          <Button label="Undo" variant="ghost" fullWidth={false} onPress={undoHideSuggested} />
        </View>
      ) : null}

      {undo ? (
        <View
          style={{
            position: 'absolute',
            left: spacing.lg,
            right: spacing.lg,
            bottom: addFieldBottom + 72,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            backgroundColor: colors.ink,
            borderRadius: radii.card,
            paddingLeft: spacing.md,
            paddingRight: spacing.xs,
            minHeight: touchTarget + 8,
          }}
        >
          <Undo2 size={20} color={colors.background} strokeWidth={1.75} />
          <Text
            numberOfLines={1}
            style={{
              ...typeScale.secondary,
              color: colors.background,
              flex: 1,
              ...ownerTextStyle(undo.text, 'regular'),
            }}
          >
            Finished: {undo.text}
          </Text>
          <Button label="Undo" variant="ghost" fullWidth={false} onPress={() => void undoFinish()} />
        </View>
      ) : null}

      {seenUndo ? (
        <View
          style={{
            position: 'absolute',
            left: spacing.lg,
            right: spacing.lg,
            bottom: addFieldBottom + 72,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            backgroundColor: colors.ink,
            borderRadius: radii.card,
            paddingLeft: spacing.md,
            paddingRight: spacing.xs,
            minHeight: touchTarget + 8,
          }}
        >
          <Undo2 size={20} color={colors.background} strokeWidth={1.75} />
          <Text numberOfLines={1} style={{ ...typeScale.secondary, color: colors.background, flex: 1 }}>
            {seenUndo.label}
          </Text>
          <Button label="Undo" variant="ghost" fullWidth={false} onPress={undoMarkSeen} />
        </View>
      ) : null}

      {reopenUndo ? (
        <View
          style={{
            position: 'absolute',
            left: spacing.lg,
            right: spacing.lg,
            bottom: addFieldBottom + 72,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            backgroundColor: colors.ink,
            borderRadius: radii.card,
            paddingLeft: spacing.md,
            paddingRight: spacing.xs,
            minHeight: touchTarget + 8,
          }}
        >
          <Undo2 size={20} color={colors.background} strokeWidth={1.75} />
          <Text
            numberOfLines={1}
            style={{ ...typeScale.secondary, color: colors.background, flex: 1, ...ownerTextStyle(reopenUndo.reminder.text, 'regular') }}
          >
            Reopened: {reopenUndo.reminder.text}
          </Text>
          <Button label="Undo" variant="ghost" fullWidth={false} onPress={undoReopen} />
        </View>
      ) : null}

      {/* Add chips: date, time, repeat, keep reminding, daily line */}
      <Sheet
        visible={chipSheet !== null}
        onClose={() => setChipSheet(null)}
        hasField={
          chipSheet === 'date' ||
          chipSheet === 'time' ||
          chipSheet === 'daily' ||
          (chipSheet === 'keep' && addAgain !== null)
        }
        title={
          chipSheet === 'date'
            ? 'Date'
            : chipSheet === 'time'
              ? 'Time'
              : chipSheet === 'repeat'
                ? 'Repeat'
                : chipSheet === 'keep'
                  ? 'Keep reminding'
                  : 'Daily to-do line'
        }
      >
        <View style={{ padding: spacing.lg, gap: spacing.md }}>
          {chipSheet === 'date' ? (
            <>
              <Field
                label="Date (YYYY-MM-DD)"
                value={addDate}
                onChangeText={setAddDate}
                placeholder={`${todayKey}`}
                autoCapitalize="none"
                keyboardType="numbers-and-punctuation"
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <ChoiceChip label="Today" selected={addDate === todayKey} onPress={() => setAddDate(todayKey)} />
                <ChoiceChip
                  label="Tomorrow"
                  selected={false}
                  onPress={() => {
                    const d = new Date();
                    d.setDate(d.getDate() + 1);
                    setAddDate(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`);
                  }}
                />
                <ChoiceChip label="No date" selected={!addDate} onPress={() => setAddDate('')} />
              </View>
              <Button label="Done" onPress={() => setChipSheet(null)} />
            </>
          ) : null}
          {chipSheet === 'time' ? (
            <>
              <Field
                label="Time (HH:mm)"
                value={addTime}
                onChangeText={setAddTime}
                placeholder="09:00"
                autoCapitalize="none"
                keyboardType="numbers-and-punctuation"
              />
              <Caption>A time makes this a reminder that rings at that time. Leave it empty for a to-do.</Caption>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {['09:00', '12:00', '18:00', '20:00'].map((value) => (
                  <ChoiceChip key={value} label={value} selected={addTime === value} onPress={() => setAddTime(value)} />
                ))}
                <ChoiceChip label="No time" selected={!addTime} onPress={() => setAddTime('')} />
              </View>
              <Button label="Done" onPress={() => setChipSheet(null)} />
            </>
          ) : null}
          {chipSheet === 'repeat' ? (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {(['none', 'daily', 'weekly', 'monthly'] as Repeat[]).map((value) => (
                  <ChoiceChip
                    key={value}
                    label={value === 'none' ? 'Does not repeat' : value === 'daily' ? 'Every day' : value === 'weekly' ? 'Every week' : 'Every month'}
                    selected={addRepeat === value}
                    onPress={() => setAddRepeat(value)}
                  />
                ))}
              </View>
              <Caption>A repeat makes this a reminder. Fill the date too.</Caption>
              <Button label="Done" onPress={() => setChipSheet(null)} />
            </>
          ) : null}
          {chipSheet === 'keep' ? (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <ChoiceChip label="Off" selected={addAgain === null} onPress={() => setAddAgain(null)} />
                {AGAIN_CHOICES.map((minutes) => (
                  <ChoiceChip
                    key={minutes}
                    label={`Every ${minutes} min`}
                    selected={addAgain === minutes}
                    onPress={() => setAddAgain(minutes)}
                  />
                ))}
              </View>
              {addAgain ? (
                <Field
                  label="Until (HH:mm)"
                  value={addAgainUntil}
                  onChangeText={setAddAgainUntil}
                  placeholder="21:00"
                  autoCapitalize="none"
                />
              ) : null}
              <Caption>It rings again until Done, at most 12 times a day, with no ring between 22:00 and 08:00 except the time you chose.</Caption>
              <Button label="Done" onPress={() => setChipSheet(null)} />
            </>
          ) : null}
          {chipSheet === 'daily' ? (
            <>
              <Caption>One silent line each day while something is open, for example “3 things are open”.</Caption>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {DAILY_CHOICES.map((choice) => (
                  <ChoiceChip
                    key={choice.label}
                    label={choice.label}
                    selected={(dailyAt ?? null) === choice.value}
                    onPress={() => void setDaily(choice.value)}
                  />
                ))}
              </View>
              {dailyAt ? (
                <Field
                  label="Other time (HH:mm)"
                  value={dailyAt}
                  onChangeText={(value) => setDailyAt(value)}
                  placeholder="09:00"
                  autoCapitalize="none"
                />
              ) : null}
              {dailyAt ? <Button label="Save time" loading={saving} onPress={() => void setDaily(/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyAt) ? dailyAt : '09:00')} /> : null}
              <Button label="Close" variant="ghost" onPress={() => setChipSheet(null)} />
            </>
          ) : null}
          {formError && chipSheet ? <Text style={{ ...typeScale.caption, color: colors.error }}>{formError}</Text> : null}
        </View>
      </Sheet>

      {/* Edit sheet: text, note, date, time, repeat, keep reminding, delete */}
      <Sheet visible={editing !== null} onClose={() => !saving && setEditing(null)} title={editing && !editing.id ? 'New task' : 'Task'} hasField>
        {editing ? (
          <SectionList
            sections={[{ key: 'form', title: '', data: [0] }]}
            keyExtractor={(index) => String(index)}
            keyboardShouldPersistTaps="handled"
            renderItem={() => (
              <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.md }}>
                <Field
                  label="Text"
                  value={editing.text}
                  onChangeText={(text) => setEditing({ ...editing, text })}
                  placeholder="What to do"
                  autoCapitalize="sentences"
                  textStyle={ownerTextStyle(editing.text, 'regular')}
                />
                <Field
                  label="Note"
                  value={editing.note}
                  onChangeText={(note) => setEditing({ ...editing, note })}
                  placeholder="Optional note"
                  autoCapitalize="sentences"
                  multiline
                  textStyle={ownerTextStyle(editing.note, 'regular')}
                />
                <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                  <ChoiceChip label="To do" selected={editing.kind === 'todo'} onPress={() => setEditing({ ...editing, kind: 'todo' })} />
                  <ChoiceChip label="Reminder" selected={editing.kind === 'timed'} onPress={() => setEditing({ ...editing, kind: 'timed', time: editing.time || '09:00', date: editing.date || todayKey })} />
                </View>
                <Field
                  label={editing.kind === 'todo' ? 'Date (due, YYYY-MM-DD)' : 'Date (YYYY-MM-DD)'}
                  value={editing.date}
                  onChangeText={(date) => setEditing({ ...editing, date })}
                  placeholder={todayKey}
                  autoCapitalize="none"
                />
                {editing.kind === 'timed' ? (
                  <>
                    <Field label="Time (HH:mm)" value={editing.time} onChangeText={(time) => setEditing({ ...editing, time })} placeholder="09:00" autoCapitalize="none" />
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Repeat</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      {(['none', 'daily', 'weekly', 'monthly'] as Repeat[]).map((value) => (
                        <ChoiceChip
                          key={value}
                          label={value === 'none' ? 'Never' : value === 'daily' ? 'Every day' : value === 'weekly' ? 'Every week' : 'Every month'}
                          selected={editing.repeat === value}
                          onPress={() => setEditing({ ...editing, repeat: value })}
                        />
                      ))}
                    </View>
                    {editing.repeat === 'weekly' ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                        {[[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']].map(([day, label]) => (
                          <ChoiceChip
                            key={String(day)}
                            label={String(label)}
                            selected={editing.days.includes(Number(day))}
                            onPress={() =>
                              setEditing({
                                ...editing,
                                days: editing.days.includes(Number(day))
                                  ? editing.days.filter((entry) => entry !== day)
                                  : [...editing.days, Number(day)].sort(),
                              })
                            }
                          />
                        ))}
                      </View>
                    ) : null}
                  </>
                ) : (
                  <Caption>A to-do with a date rings the day before and on the day at 09:00.</Caption>
                )}
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Keep reminding</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  <ChoiceChip label="Off" selected={editing.againEvery === null} onPress={() => setEditing({ ...editing, againEvery: null })} />
                  {AGAIN_CHOICES.map((minutes) => (
                    <ChoiceChip
                      key={minutes}
                      label={`Every ${minutes} min`}
                      selected={editing.againEvery === minutes}
                      onPress={() => setEditing({ ...editing, againEvery: minutes })}
                    />
                  ))}
                </View>
                {editing.againEvery ? (
                  <Field label="Until (HH:mm)" value={editing.againUntil} onChangeText={(againUntil) => setEditing({ ...editing, againUntil })} placeholder="21:00" autoCapitalize="none" />
                ) : null}
                {formError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{formError}</Text> : null}
                <Button label={editing.id ? 'Save' : 'Add'} loading={saving} onPress={() => void saveEdit()} />
                {editing.id && editingReminder ? (
                  editingReminder.state === 'done' ? (
                    <Button
                      label="Reopen"
                      variant="outline"
                      disabled={saving}
                      onPress={() => {
                        const reminder = editingReminder;
                        setEditing(null);
                        void reopenItem(reminder);
                      }}
                    />
                  ) : (
                    <Button
                      label="Mark done"
                      variant="outline"
                      disabled={saving}
                      onPress={() => {
                        const reminder = editingReminder;
                        setEditing(null);
                        void finishItem(reminder);
                      }}
                    />
                  )
                ) : null}
                {editing.id ? <Button label="Delete" variant="outline" disabled={saving} onPress={confirmDeleteEdit} /> : null}
                <Button label="Cancel" variant="ghost" disabled={saving} onPress={() => setEditing(null)} />
              </View>
            )}
          />
        ) : null}
      </Sheet>

      {/* Task details: open from any AI task row; actions are explicit buttons (TASK-19X). */}
      <Sheet visible={taskDetail !== null} onClose={closeTaskDetail} title="Task details">
        {taskDetail ? (
          <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
            <TaskDetailBody
              selection={taskDetail}
              task={detailLiveTask}
              chatLabel={detailChatLabel}
              loading={detailLoading}
              error={detailError}
            />
            <View style={{ gap: spacing.sm }}>
              {detailActions.includes('open-chat') ? (
                <Button
                  label={
                    taskDetail.kind === 'important' && taskDetail.row.state === 'needs'
                      ? taskDetail.row.id.startsWith('approval:')
                        ? 'Review in chat'
                        : 'Answer in chat'
                      : 'Open in chat'
                  }
                  onPress={() => void openDetailInChat(taskDetail)}
                />
              ) : null}
              {detailActions.includes('mark-seen') && taskDetail.kind === 'important' ? (
                <Button
                  label="Mark as seen"
                  variant="outline"
                  onPress={() => markTaskSeen(taskDetail.row.target.messageId)}
                />
              ) : null}
              {detailActions.includes('keep-important') && taskDetail.kind === 'done-task' ? (
                <Button
                  label="Keep in Important"
                  variant="outline"
                  onPress={() => keepInImportant(taskDetail.row.finishMessageId)}
                />
              ) : null}
              {detailActions.includes('stop') && detailTaskId ? (
                <Button label="Stop" variant="outline" onPress={() => confirmStopTask(detailTaskId)} />
              ) : null}
              <Button label="Close" variant="ghost" onPress={closeTaskDetail} />
            </View>
          </ScrollView>
        ) : null}
      </Sheet>

      {/* Suggestion preview: a row tap never starts a chat by accident (TASK-19X). */}
      <Sheet visible={suggestionPreview !== null} onClose={() => setSuggestionPreview(null)} title="Suggestion">
        {suggestionPreview ? (
          <View style={{ padding: spacing.lg, gap: spacing.md }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, ...ownerTextStyle(suggestionPreview.title, 'medium') }}>
              {suggestionPreview.title}
            </Text>
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted, ...ownerTextStyle(suggestionPreview.when, 'regular') }}>
              {suggestionPreview.when}
            </Text>
            {suggestionPreview.app ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted, ...ownerTextStyle(suggestionPreview.app, 'regular') }}>
                {suggestionPreview.app}
              </Text>
            ) : null}
            <Button
              label="Start"
              onPress={() => {
                const row = suggestionPreview;
                setSuggestionPreview(null);
                void startSuggestion(row);
              }}
            />
            <Button
              label="Hide"
              variant="outline"
              onPress={() => {
                const row = suggestionPreview;
                setSuggestionPreview(null);
                hideSuggested(row);
              }}
            />
            <Button label="Close" variant="ghost" onPress={() => setSuggestionPreview(null)} />
          </View>
        ) : null}
      </Sheet>
      </View>
    </TabScreen>
  );
}

function TaskDetailBody({
  selection,
  task,
  chatLabel,
  loading,
  error,
}: {
  selection: TaskDetailSelection;
  task: Task | null;
  chatLabel: string;
  loading: boolean;
  error: string | null;
}) {
  const { colors } = useTheme();
  const rowTitle = selection.row.title;
  const rowLine = selection.row.line;
  const rowAt = selection.row.at;
  const stateLabel =
    selection.kind === 'important'
      ? taskStatusLabel(selection.row.state)
      : selection.kind === 'working'
        ? taskStatusLabel('working')
        : taskStatusLabel(selection.row.status);
  const title = task?.title || rowTitle;
  const pill = task ? taskStatusLabel(task.status) : stateLabel;
  const at = task?.closedAt ?? task?.updatedAt ?? rowAt;
  const steps = task?.steps ?? [];
  const currentStep = task?.stepIndex ?? 0;
  const lines: Array<{ label: string; value: string }> = [];
  if (task?.doneWhen) lines.push({ label: 'Done when', value: task.doneWhen });
  if (task?.now) lines.push({ label: 'Now', value: task.now });
  if (task?.question) lines.push({ label: 'Question', value: task.question });
  if (task?.result) lines.push({ label: 'Result', value: task.result });
  if (task?.cancelReason) lines.push({ label: 'Stopped because', value: task.cancelReason });
  return (
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold, flexShrink: 1 }}>
          {ownerName(title, 60)}
        </Text>
        <View style={{ backgroundColor: colors.surfaceSage, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 1 }}>
          <Text style={{ ...typeScale.caption, color: colors.accent, fontFamily: fonts.semibold }}>{pill}</Text>
        </View>
      </View>
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
        {chatLabel}
        {at ? ` · ${formatRelative(at)}` : ''}
      </Text>
      {!task && rowLine ? (
        <Text style={{ ...typeScale.secondary, color: colors.ink, ...ownerTextStyle(rowLine, 'regular') }}>{rowLine}</Text>
      ) : null}
      {lines.map((entry) => (
        <View key={entry.label} style={{ gap: 2 }}>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted, fontFamily: fonts.semibold }}>{entry.label}</Text>
          <Text style={{ ...typeScale.secondary, color: colors.ink, ...ownerTextStyle(entry.value, 'regular') }}>
            {entry.value}
          </Text>
        </View>
      ))}
      {steps.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted, fontFamily: fonts.semibold }}>Steps</Text>
          {steps.map((step, index) => {
            const stepDone = index < currentStep;
            const stepActive = index === currentStep && !stepDone && task?.status === 'working';
            return (
              <View key={`${index}:${step}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: stepDone ? colors.accent : stepActive ? colors.attention : colors.line,
                  }}
                />
                <Text
                  style={{
                    ...typeScale.secondary,
                    color: stepDone ? colors.inkMuted : colors.ink,
                    flex: 1,
                    ...ownerTextStyle(step, 'regular'),
                  }}
                >
                  {step}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {loading ? <Caption>Loading details…</Caption> : null}
      {error ? <Caption>{error}</Caption> : null}
    </View>
  );
}

function DoneTaskRowView({ row, onOpen }: { row: DoneTaskRow; onOpen: () => void }) {
  const { colors } = useTheme();
  const pill = taskStatusLabel(row.status);
  const lineDir = directionStyle(row.line);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${pill}. ${ownerName(row.title, 40)}. ${truncate(row.line, 120)}. ${formatRelative(row.at)}. Opens details.`}
      onPress={onOpen}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: spacing.sm,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        minHeight: 64,
        borderTopWidth: hairline,
        borderColor: colors.line,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View style={{ paddingTop: 3 }}>
        <Check size={18} color={row.status === 'done' ? colors.accent : colors.inkMuted} strokeWidth={2} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          <Text numberOfLines={1} style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold, flexShrink: 1 }}>
            {row.title}
          </Text>
          <Text style={{ ...typeScale.caption, color: row.status === 'done' ? colors.accent : colors.attention }}>{pill}</Text>
          <View style={{ flex: 1 }} />
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{formatRelative(row.at)}</Text>
        </View>
        <Text
          numberOfLines={2}
          style={{
            ...typeScale.secondary,
            color: colors.inkMuted,
            fontFamily: isPersianText(row.line) ? fonts.persian : fonts.body,
            writingDirection: lineDir.writingDirection,
            textAlign: lineDir.textAlign,
          }}
        >
          {row.line}
        </Text>
      </View>
    </Pressable>
  );
}

function ImportantRowView({ row, onOpen }: { row: ImportantRow; onOpen: () => void }) {
  const { colors } = useTheme();
  const stateText = row.state === 'needs' ? 'Needs you' : 'Ready';
  const lineDir = directionStyle(row.line);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${stateText}. ${ownerName(row.title, 40)}. ${truncate(row.line, 120)}. ${formatRelative(row.at)}. Opens details.`}
      onPress={onOpen}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: spacing.sm,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        minHeight: 64,
        borderTopWidth: hairline,
        borderColor: colors.line,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View style={{ paddingTop: 3 }}>
        <StateRing state={row.state} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          <Text numberOfLines={1} style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold, flexShrink: 1 }}>
            {row.title}
          </Text>
          <Text style={{ ...typeScale.caption, color: row.state === 'needs' ? colors.attention : colors.accent }}>
            {stateText}
          </Text>
          <View style={{ flex: 1 }} />
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{formatRelative(row.at)}</Text>
        </View>
        <Text
          numberOfLines={2}
          style={{
            ...typeScale.secondary,
            color: colors.inkMuted,
            fontFamily: isPersianText(row.line) ? fonts.persian : fonts.body,
            writingDirection: lineDir.writingDirection,
            textAlign: lineDir.textAlign,
          }}
        >
          {row.line}
        </Text>
      </View>
    </Pressable>
  );
}

function WorkingRowView({ row, onOpen }: { row: WorkingRow; onOpen: () => void }) {
  const { colors } = useTheme();
  const lineDir = directionStyle(row.line);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${ownerName(row.title, 40)}. Working. ${truncate(row.line, 100)}. Opens details.`}
      onPress={onOpen}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        minHeight: 60,
        borderTopWidth: hairline,
        borderColor: colors.line,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ring state="working" size={18} label={`${ownerName(row.title, 40)} is working`} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
          {ownerName(row.title, 40)}
        </Text>
        <Text
          numberOfLines={1}
          style={{
            ...typeScale.secondary,
            color: colors.inkMuted,
            fontFamily: isPersianText(row.line) ? fonts.persian : fonts.body,
            writingDirection: lineDir.writingDirection,
            textAlign: lineDir.textAlign,
          }}
        >
          {row.line}
        </Text>
      </View>
    </Pressable>
  );
}

function SuggestedRowView({
  row,
  onStart,
  onPreview,
  onMenu,
  onHide,
}: {
  row: SuggestedRow;
  onStart: () => void;
  onPreview: () => void;
  onMenu: () => void;
  onHide: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingLeft: spacing.lg,
        paddingRight: spacing.xs,
        paddingVertical: spacing.xs,
        minHeight: 64,
        borderTopWidth: hairline,
        borderColor: colors.line,
      }}
    >
      {/* The state ring column is kept so every row lines up (TASK-18B 12). */}
      <View style={{ width: 18, height: 18 }} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${ownerName(row.title, 40)}. ${row.when}${row.app ? `, ${ownerName(row.app, 30)}` : ''}`}
        accessibilityHint="Opens the suggestion preview. Hold for Hide."
        onPress={onPreview}
        onLongPress={onHide}
        delayLongPress={400}
        style={({ pressed }) => ({ flex: 1, minHeight: touchTarget, justifyContent: 'center', gap: 2, opacity: pressed ? 0.7 : 1 })}
      >
        <Text numberOfLines={1} style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
          {ownerName(row.title, 40)}
        </Text>
        <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {row.when}
          {row.app ? ` · ${ownerName(row.app, 30)}` : ''}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Start ${ownerName(row.title, 40)}`}
        onPress={onStart}
        hitSlop={SUGGESTED_START_HIT_SLOP}
        style={({ pressed }) => ({
          height: SUGGESTED_START_HEIGHT,
          minWidth: 56,
          paddingHorizontal: spacing.md,
          borderRadius: radii.pill,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surfaceSage,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>Start</Text>
      </Pressable>
      <IconButton
        label={`More actions for ${ownerName(row.title, 40)}`}
        onPress={onMenu}
        icon={<MoreVertical size={20} color={colors.inkMuted} strokeWidth={1.75} />}
      />
    </View>
  );
}

function ScheduledRowView({
  row,
  onToggle,
  onRun,
  onDelete,
}: {
  row: ScheduledRow;
  onToggle: () => void;
  onRun: () => void;
  onDelete: () => void;
}) {
  const { colors } = useTheme();
  const next = row.nextRun ? new Date(row.nextRun) : null;
  const nextText = next && !Number.isNaN(next.getTime()) ? next.toLocaleString() : 'Not scheduled';
  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.xs, borderTopWidth: hairline, borderColor: colors.line }}>
      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }} numberOfLines={1}>
        {row.title}
      </Text>
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }} numberOfLines={1}>
        Next: {nextText}
      </Text>
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }} numberOfLines={1}>
        Last: {row.lastResult}
      </Text>
      <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
        <Button label={row.enabled ? 'Pause' : 'Resume'} variant="outline" fullWidth={false} onPress={onToggle} />
        <Button label="Run now" variant="outline" fullWidth={false} onPress={onRun} />
        <Button label="Delete" variant="ghost" fullWidth={false} onPress={onDelete} />
      </View>
    </View>
  );
}

export default function TodoScreen() {
  return (
    <RequireSession>
      <TodoContent />
    </RequireSession>
  );
}
