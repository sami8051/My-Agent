import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { bottomBarClearance } from '../../lib/bottom-bar';
import {
  Briefcase,
  Check,
  Heart,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  Repeat,
  Sparkles,
  Star,
  Trash2,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react-native';

import { RequireSession, TabScreen } from '../../components/TabScreen';
import { BottomFade } from '../../components/BottomFade';
import { FloatingMenu, type FloatingMenuItem } from '../../components/FloatingMenu';
import { Ring } from '../../components/Ring';
import { Button, ErrorState, MetaLine, Secondary, Sheet, SkeletonRows, Title } from '../../components/ui';
import { useApp } from '../../state/AppProvider';
import { useTheme } from '../../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../../theme/tokens';
import type { Bot, Schedule, Task } from '../../api/types';
import { parseTasksList } from '../../lib/models-manage';
import { formatDateTime, formatRelative, truncate } from '../../lib/format';
import { taskRingState, taskStatusLabel, type RingState } from '../../lib/status';
import { alert } from '../../lib/alert';
import { ownerName } from '../../lib/bidi';
import { toast } from '../../lib/toast';
import { directionStyle, isPersianText } from '../../lib/direction';
import { deleteChatQuestion, CHAT_DELETED_NOTICE } from '../../lib/chat-delete';
import { checkBotName, BOT_NAME_LIMIT } from '../../lib/bot-name';
import { uniqueChatName } from '../../lib/new-chat-name';
import {
  CHECK_IN_OPTIONS,
  GOAL_AREAS,
  goalChatName,
  goalJob,
  goalQuietLines,
  goalStartMessage,
  planGoalList,
  readGoalJob,
  UNDO_BAR_MS,
  undoBarTimeout,
  type GoalArea,
  type GoalCheckIn,
} from '../../lib/goals';

interface GoalRow {
  key: string;
  id: string;
  kind: 'task' | 'schedule';
  title: string;
  subtitle: string;
  subtitleParts: string[];
  ring: RingState;
  label: string;
}

type SectionKey = 'needs_you' | 'running' | 'scheduled' | 'done';

const sectionTitles: Record<SectionKey, string> = {
  needs_you: 'Needs you',
  running: 'Running',
  scheduled: 'Scheduled',
  done: 'Done',
};

const areaIcons: Record<string, LucideIcon> = {
  health: Heart,
  relationships: Users,
  finance: Wallet,
  career: Briefcase,
  interests: Sparkles,
  productivity: Star,
  something: Check,
};

function taskRow(task: Task): GoalRow {
  const label = taskStatusLabel(task.status);
  const parts = [label];
  if (task.status === 'working' && task.now) parts.push(task.now);
  if (task.nextCheck) parts.push(`Next check ${formatDateTime(task.nextCheck)}`);
  if (task.status === 'done' && task.result) parts.push(truncate(task.result, 80));
  parts.push(formatRelative(task.updatedAt));
  const clean = parts.filter(Boolean);
  return {
    key: `task:${task.id}`,
    id: task.id,
    kind: 'task',
    title: task.title,
    subtitle: clean.join(' · '),
    subtitleParts: clean,
    ring: taskRingState(task.status),
    label,
  };
}

function scheduleRow(schedule: Schedule): GoalRow {
  let ring: RingState = 'waiting';
  let label = 'Scheduled';
  if (schedule.activeRun) {
    ring = 'working';
    label = 'Running';
  } else if (!schedule.enabled) {
    ring = 'waiting';
    label = 'Paused';
  } else if (schedule.needsInstruction) {
    ring = 'needs_you';
    label = 'Needs you';
  }
  const parts: string[] = [label];
  if (schedule.activeRun) parts.push('Running now');
  else if (schedule.enabled && !schedule.needsInstruction && schedule.nextRun) {
    parts.push(`Next run ${formatDateTime(schedule.nextRun)}`);
  }
  if (schedule.lastRun) parts.push(`Last run ${formatRelative(schedule.lastRun.createdAt)}`);
  const clean = parts.filter(Boolean);
  return {
    key: `schedule:${schedule.id}`,
    id: schedule.id,
    kind: 'schedule',
    title: schedule.title,
    subtitle: clean.join(' · '),
    subtitleParts: clean,
    ring,
    label,
  };
}

function sectionForTask(task: Task): SectionKey {
  switch (task.status) {
    case 'needs_you':
      return 'needs_you';
    case 'working':
    case 'queued':
      return 'running';
    case 'scheduled':
    case 'waiting':
      return 'scheduled';
    default:
      return 'done';
  }
}

function sectionForSchedule(schedule: Schedule): SectionKey {
  if (schedule.activeRun) return 'running';
  if (schedule.enabled && schedule.needsInstruction) return 'needs_you';
  return 'scheduled';
}

function GoalItem({ row }: { row: GoalRow }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.title}. ${row.subtitle}. Open details.`}
      onPress={() => router.push({ pathname: '/goal/[id]', params: { id: row.id, kind: row.kind } })}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.md,
        minHeight: 64,
        borderTopWidth: hairline,
        borderColor: colors.line,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ring state={row.ring} size={24} label={`Status: ${row.label}`} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
          {row.title}
        </Text>
        <MetaLine parts={row.subtitleParts} numberOfLines={2} />
      </View>
    </Pressable>
  );
}

function GoalsContent() {
  const { api, bots, appState, refreshTick, refreshNow, openChat, updateChatBot, deleteChat, sendText } = useApp();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [serverTasks, setServerTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const [undo, setUndo] = useState<{ text: string; run: () => void } | null>(null);
  const [actionBot, setActionBot] = useState<Bot | null>(null);
  const [renameBot, setRenameBot] = useState<Bot | null>(null);
  const [renameText, setRenameText] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [createArea, setCreateArea] = useState<GoalArea | null>(null);
  const [goalText, setGoalText] = useState('');
  const [byWhen, setByWhen] = useState('');
  const [checkIn, setCheckIn] = useState<GoalCheckIn>('weekly');
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const undoRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoTokenRef = useRef(0);
  const creatingRef = useRef(false);
  const workingRef = useRef(false);
  const lastTapRef = useRef<Record<string, number>>({});
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const createYRef = useRef(0);

  useEffect(
    () => () => {
      if (undoRef.current) clearTimeout(undoRef.current);
    },
    [],
  );

  const load = useCallback(async () => {
    try {
      const list = await api.getSchedules();
      setSchedules(list ?? []);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load goals.');
    }
    // Full task history, closed tasks included. An older PC keeps the state list.
    try {
      const tasks = parseTasksList(await api.getTasks());
      if (tasks) setServerTasks(tasks);
    } catch {
      setServerTasks(null);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const goalBots = useMemo(
    () =>
      bots
        .map((bot) => ({ bot, mark: readGoalJob(bot.job) }))
        .filter((entry): entry is { bot: Bot; mark: NonNullable<ReturnType<typeof readGoalJob>> } => entry.mark !== null),
    [bots],
  );
  const goalIds = useMemo(() => new Set(goalBots.map((entry) => entry.bot.id)), [goalBots]);
  const visibleGoalBots = useMemo(
    () => goalBots.filter((entry) => !hidden.includes(entry.bot.id)),
    [goalBots, hidden],
  );
  const planned = useMemo(() => planGoalList(visibleGoalBots, expanded), [visibleGoalBots, expanded]);

  const schedulesFor = useCallback(
    (botId: string) => (schedules ?? []).filter((schedule) => schedule.botId === botId),
    [schedules],
  );

  const showUndo = useCallback((text: string, run: () => void, expire?: () => void) => {
    if (undoRef.current) clearTimeout(undoRef.current);
    setUndo({ text, run });
    const token = ++undoTokenRef.current;
    const schedule = (ms: number) => {
      if (undoTokenRef.current !== token) return;
      undoRef.current = setTimeout(() => {
        if (undoTokenRef.current !== token) return;
        undoRef.current = null;
        setUndo(null);
        expire?.();
      }, ms);
    };
    // 7 s, longer when the system recommends more time (TalkBack).
    const recommended = AccessibilityInfo.getRecommendedTimeoutMillis(UNDO_BAR_MS);
    if (recommended && typeof recommended.then === 'function') {
      void recommended
        .then((ms) => schedule(undoBarTimeout(ms)))
        .catch(() => schedule(undoBarTimeout()));
    } else {
      schedule(undoBarTimeout(recommended as unknown as number | undefined));
    }
  }, []);

  const reloadAll = useCallback(async () => {
    await Promise.all([load(), refreshNow()]);
  }, [load, refreshNow]);

  const pauseGoalSchedules = useCallback(
    async (botId: string): Promise<Schedule[]> => {
      const paused: Schedule[] = [];
      for (const schedule of schedulesFor(botId).filter((entry) => entry.enabled)) {
        await api.updateSchedule(schedule.id, { enabled: false, expectedRevision: schedule.revision });
        paused.push(schedule);
      }
      await load();
      return paused;
    },
    [api, load, schedulesFor],
  );

  const enableGoalSchedules = useCallback(
    async (botId: string, onlyIds?: string[]): Promise<void> => {
      const fresh = await api.getSchedules();
      const targets = (fresh ?? []).filter(
        (schedule) =>
          schedule.botId === botId && !schedule.enabled && (!onlyIds || onlyIds.includes(schedule.id)),
      );
      for (const schedule of targets) {
        await api.updateSchedule(schedule.id, { enabled: true, expectedRevision: schedule.revision });
      }
      await load();
    },
    [api, load],
  );

  const onTick = useCallback(
    async (bot: Bot) => {
      const mark = readGoalJob(bot.job);
      if (!mark) return;
      const now = Date.now();
      if (workingRef.current) return;
      if (now - (lastTapRef.current[bot.id] ?? 0) < 650) return;
      lastTapRef.current[bot.id] = now;
      workingRef.current = true;
      try {
        if (!mark.done) {
          // First tap: mark done and pause its schedules.
          let paused: Schedule[] = [];
          try {
            paused = await pauseGoalSchedules(bot.id);
          } catch (caught) {
            alert('Could not pause check-ins', caught instanceof Error ? caught.message : 'Try again.');
            await reloadAll();
            return;
          }
          try {
            await updateChatBot(bot.id, { job: goalJob(mark.area, true) });
          } catch (caught) {
            // Put the schedules back to the true state.
            await enableGoalSchedules(bot.id, paused.map((entry) => entry.id)).catch(() => undefined);
            alert('Could not mark the goal done', caught instanceof Error ? caught.message : 'Try again.');
            await reloadAll();
            return;
          }
          showUndo(
            'Goal done',
            () => {
              void (async () => {
                try {
                  await updateChatBot(bot.id, { job: goalJob(mark.area, false) });
                  await enableGoalSchedules(bot.id, paused.map((entry) => entry.id));
                } catch (caught) {
                  alert('Could not bring the goal back', caught instanceof Error ? caught.message : 'Try again.');
                }
                await reloadAll();
              })();
            },
          );
        } else {
          // Second tap on a done goal: it leaves the list; schedules go when the bar is gone.
          setHidden((current) => (current.includes(bot.id) ? current : [...current, bot.id]));
          showUndo(
            'Goal removed',
            () => {
              setHidden((current) => current.filter((id) => id !== bot.id));
            },
            () => {
              void (async () => {
                try {
                  const fresh = await api.getSchedules();
                  for (const schedule of (fresh ?? []).filter((entry) => entry.botId === bot.id)) {
                    await api.deleteSchedule(schedule.id);
                  }
                  await updateChatBot(bot.id, { job: '' });
                } catch (caught) {
                  alert('Could not finish removing the goal', caught instanceof Error ? caught.message : 'Try again.');
                }
                setHidden((current) => current.filter((id) => id !== bot.id));
                await reloadAll();
              })();
            },
          );
        }
      } finally {
        workingRef.current = false;
      }
    },
    [api, enableGoalSchedules, pauseGoalSchedules, reloadAll, showUndo, updateChatBot],
  );

  const openAgain = useCallback(
    async (bot: Bot) => {
      const mark = readGoalJob(bot.job);
      if (!mark) return;
      try {
        await updateChatBot(bot.id, { job: goalJob(mark.area, false) });
        await enableGoalSchedules(bot.id);
        toast('Goal opened again');
      } catch (caught) {
        alert('Could not open the goal again', caught instanceof Error ? caught.message : 'Try again.');
        await reloadAll();
      }
    },
    [enableGoalSchedules, reloadAll, updateChatBot],
  );

  const toggleCheckIns = useCallback(
    async (bot: Bot) => {
      const list = schedulesFor(bot.id);
      if (!list.length) return;
      const anyOn = list.some((entry) => entry.enabled);
      try {
        for (const schedule of list) {
          if (schedule.enabled === !anyOn) continue;
          await api.updateSchedule(schedule.id, { enabled: !anyOn, expectedRevision: schedule.revision });
        }
        toast(anyOn ? 'Check-ins paused' : 'Check-ins resumed');
      } catch (caught) {
        alert('Could not change check-ins', caught instanceof Error ? caught.message : 'Try again.');
      }
      await reloadAll();
    },
    [api, reloadAll, schedulesFor],
  );

  const actionItems = useMemo<FloatingMenuItem[]>(() => {
    if (!actionBot) return [];
    const mark = readGoalJob(actionBot.job);
    const list = schedulesFor(actionBot.id);
    const anyOn = list.some((entry) => entry.enabled);
    const items: FloatingMenuItem[] = [
      {
        key: 'open',
        label: 'Open chat',
        Icon: Play,
        onPress: () => {
          void openChat(actionBot.id).then(() => router.navigate('/'));
        },
      },
    ];
    if (list.length) {
      items.push({
        key: 'check',
        label: 'Check now',
        Icon: Repeat,
        onPress: () => {
          void (async () => {
            try {
              await api.runSchedule(list[0]!.id);
            } catch (caught) {
              alert('Could not start the check', caught instanceof Error ? caught.message : 'Try again.');
            }
            await reloadAll();
          })();
        },
      });
    }
    if (mark?.done) {
      items.push({
        key: 'reopen',
        label: 'Open again',
        Icon: Check,
        onPress: () => void openAgain(actionBot),
      });
    } else if (list.length) {
      items.push({
        key: 'toggle',
        label: anyOn ? 'Pause check-ins' : 'Resume check-ins',
        Icon: Repeat,
        onPress: () => void toggleCheckIns(actionBot),
      });
    }
    items.push(
      {
        key: 'rename',
        label: 'Rename',
        Icon: Pencil,
        onPress: () => {
          setRenameBot(actionBot);
          setRenameText(actionBot.name);
          setRenameError(null);
        },
      },
      {
        key: 'delete',
        label: 'Delete',
        Icon: Trash2,
        destructive: true,
        onPress: () => {
          const q = deleteChatQuestion(actionBot.name, actionBot.status === 'working');
          alert(q.title, q.body, [
            { text: q.cancelLabel, style: 'cancel' },
            {
              text: q.deleteLabel,
              style: 'destructive',
              onPress: () => {
                void (async () => {
                  const result = await deleteChat(actionBot.id);
                  if (result.ok) {
                    toast(CHAT_DELETED_NOTICE);
                    await load();
                  } else {
                    alert('Could not delete the chat', result.message ?? 'Try again.');
                  }
                })();
              },
            },
          ]);
        },
      },
    );
    return items;
  }, [actionBot, api, deleteChat, load, openAgain, openChat, reloadAll, schedulesFor, toggleCheckIns]);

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
    } catch (caught) {
      setRenameError(caught instanceof Error ? caught.message : 'The chat was not renamed. Try again.');
    } finally {
      setRenameBusy(false);
    }
  };

  const closeSheet = () => {
    if (creatingRef.current) return;
    if (goalText.trim()) {
      alert('Close without starting?', 'Your text will be lost.', [
        { text: 'Keep writing', style: 'cancel' },
        {
          text: 'Close',
          style: 'destructive',
          onPress: () => {
            setCreateArea(null);
            setGoalText('');
            setByWhen('');
            setCheckIn('weekly');
            setSheetError(null);
          },
        },
      ]);
      return;
    }
    setCreateArea(null);
    setSheetError(null);
  };

  const startGoal = async () => {
    if (!createArea || creatingRef.current) return;
    const text = goalText.replace(/\s+/gu, ' ').trim();
    if (!text) return;
    creatingRef.current = true;
    setCreating(true);
    setSheetError(null);
    try {
      const existing = bots.map((bot) => bot.name);
      const name = uniqueChatName(goalChatName(createArea.label, text), existing, 24);
      const created = await api.createBot(name, null, goalJob(createArea.label, false));
      await refreshNow();
      await openChat(created.id);
      await sendText({
        text: goalStartMessage({
          text,
          areaLabel: createArea.label,
          byWhen: byWhen.trim() || undefined,
          checkIn,
        }),
      });
      setCreateArea(null);
      setGoalText('');
      setByWhen('');
      setCheckIn('weekly');
      router.navigate('/');
    } catch (caught) {
      setSheetError(caught instanceof Error ? caught.message : 'The goal was not started. Check your connection and try again.');
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const sections = useMemo(() => {
    const buckets: Record<SectionKey, GoalRow[]> = {
      needs_you: [],
      running: [],
      scheduled: [],
      done: [],
    };
    const tasks = serverTasks ?? appState?.tasks ?? [];
    for (const task of tasks) {
      if (task.botId && goalIds.has(task.botId)) continue;
      buckets[sectionForTask(task)].push(taskRow(task));
    }
    for (const schedule of schedules ?? []) {
      if (schedule.botId && goalIds.has(schedule.botId)) continue;
      buckets[sectionForSchedule(schedule)].push(scheduleRow(schedule));
    }
    return (Object.keys(buckets) as SectionKey[])
      .map((key) => ({ key, title: sectionTitles[key], data: buckets[key] }))
      .filter((section) => section.data.length > 0);
  }, [appState?.tasks, serverTasks, schedules, goalIds]);

  if (schedules === null && !error) {
    return (
      <View accessibilityLabel="Loading goals">
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.sm, gap: spacing.xs }}>
          <Title>Goals</Title>
        </View>
        <SkeletonRows rows={5} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={{ paddingBottom: bottomBarClearance(insets.bottom) }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void Promise.all([load(), refreshNow()]).finally(() => setRefreshing(false));
            }}
            colors={[colors.accent]}
            tintColor={colors.accent}
          />
        }
      >
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.sm, gap: spacing.xs }}>
          <Title>Goals</Title>
          <Secondary>Things My Agent is doing, will do, or needs your answer on.</Secondary>
        </View>

        {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

        {/* Tracking */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.md,
            paddingBottom: spacing.xs,
          }}
        >
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent }} accessibilityElementsHidden />
          <Text accessibilityRole="header" style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold, flex: 1 }}>
            Tracking
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Create a goal"
            onPress={() => scrollRef.current?.scrollTo({ y: Math.max(0, createYRef.current - 12), animated: true })}
            style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
          >
            <Plus size={22} color={colors.ink} strokeWidth={1.75} />
          </Pressable>
        </View>
        {visibleGoalBots.length === 0 ? (
          <Secondary style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>
            No goals yet. Start one below.
          </Secondary>
        ) : null}
        {planned.visible.map(({ bot, mark }) => {
          const doing = (serverTasks ?? appState?.tasks ?? []).find(
            (task) => task.botId === bot.id && (task.status === 'working' || task.status === 'queued'),
          );
          const lines = goalQuietLines({
            question: bot.question,
            now: doing?.now ?? '',
            lastAssistant: bot.lastMessage?.from === 'bot' ? bot.lastMessage.text : '',
          });
          const titleDir = directionStyle(bot.name);
          const tickLabel = mark.done ? 'Done. Tap to remove from goals' : 'Mark as done';
          return (
            <View
              key={bot.id}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.sm,
                borderTopWidth: hairline,
                borderColor: colors.line,
                opacity: mark.done ? 0.6 : 1,
              }}
            >
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: mark.done }}
                accessibilityLabel={tickLabel}
                onPress={() => void onTick(bot)}
                style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
              >
                <View
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 6,
                    borderWidth: hairline,
                    borderColor: mark.done ? colors.accent : colors.line,
                    backgroundColor: mark.done ? colors.accent : colors.background,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {mark.done ? <Check size={16} color={colors.onPrimary} strokeWidth={2.5} /> : null}
                </View>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${ownerName(bot.name, 40)}. ${lines.join('. ')}. Open chat.`}
                onPress={() => {
                  void openChat(bot.id).then(() => router.navigate('/'));
                }}
                style={{ flex: 1, paddingVertical: spacing.sm, gap: 2 }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    ...typeScale.message,
                    color: colors.ink,
                    fontFamily: isPersianText(bot.name) ? fonts.persianMedium : fonts.medium,
                    writingDirection: titleDir.writingDirection,
                    textAlign: titleDir.textAlign,
                  }}
                >
                  {ownerName(bot.name, 24)}
                </Text>
                {lines.map((line, index) => {
                  const dir = directionStyle(line);
                  return (
                    <Text
                      key={index}
                      numberOfLines={1}
                      style={{
                        ...typeScale.caption,
                        color: colors.inkMuted,
                        writingDirection: dir.writingDirection,
                        textAlign: dir.textAlign,
                      }}
                    >
                      {line}
                    </Text>
                  );
                })}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Actions for ${ownerName(bot.name, 40)}`}
                onPress={() => setActionBot(bot)}
                style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
              >
                <MoreVertical size={22} color={colors.inkMuted} strokeWidth={1.75} />
              </Pressable>
            </View>
          );
        })}
        {planned.hasMore ? (
          <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>
            <Button label="Show more" variant="ghost" fullWidth={false} onPress={() => setExpanded(true)} />
          </View>
        ) : null}

        {/* Create a goal */}
        <View onLayout={(event) => { createYRef.current = event.nativeEvent.layout.y; }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'baseline',
              gap: spacing.sm,
              paddingHorizontal: spacing.lg,
              paddingTop: spacing.lg,
              paddingBottom: spacing.sm,
            }}
          >
            <Text accessibilityRole="header" style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}>
              Create a goal
            </Text>
          </View>
          {visibleGoalBots.length === 0 ? (
            <Secondary style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>
              Pick an area and tell My Agent what you want to reach.
            </Secondary>
          ) : null}
          {GOAL_AREAS.map((area) => {
            const Icon = areaIcons[area.key] ?? Check;
            return (
              <Pressable
                key={area.key}
                accessibilityRole="button"
                accessibilityLabel={`Create a goal: ${area.label}`}
                onPress={() => {
                  setCreateArea(area);
                  setGoalText('');
                  setByWhen('');
                  setCheckIn('weekly');
                  setSheetError(null);
                }}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  minHeight: 56,
                  paddingHorizontal: spacing.lg,
                  borderTopWidth: hairline,
                  borderColor: colors.line,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Icon size={22} color={colors.ink} strokeWidth={1.75} />
                <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium, flex: 1 }}>{area.label}</Text>
                <Plus size={20} color={colors.inkMuted} strokeWidth={1.75} />
              </Pressable>
            );
          })}
        </View>

        {/* Other tasks and schedules */}
        {sections.map((section) => (
          <View key={section.key}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'baseline',
                gap: spacing.sm,
                paddingHorizontal: spacing.lg,
                paddingTop: spacing.lg,
                paddingBottom: spacing.sm,
              }}
            >
              <Text accessibilityRole="header" style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}>
                {section.title}
              </Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{section.data.length}</Text>
            </View>
            {section.data.map((row) => (
              <GoalItem key={row.key} row={row} />
            ))}
          </View>
        ))}
      </ScrollView>

      <BottomFade />

      {undo ? (
        <View
          accessibilityRole="alert"
          style={{
            position: 'absolute',
            left: spacing.md,
            right: spacing.md,
            bottom: spacing.md,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.md,
            borderRadius: radii.card,
            borderWidth: hairline,
            borderColor: colors.line,
            backgroundColor: colors.surface,
            paddingLeft: spacing.md,
            minHeight: touchTarget,
            elevation: 8,
          }}
        >
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, flex: 1 }}>{undo.text}</Text>
          <Button
            label="Undo"
            variant="ghost"
            fullWidth={false}
            onPress={() => {
              if (undoRef.current) clearTimeout(undoRef.current);
              undoRef.current = null;
              undoTokenRef.current += 1;
              const run = undo.run;
              setUndo(null);
              run();
            }}
          />
        </View>
      ) : null}

      <FloatingMenu
        visible={actionBot !== null}
        onClose={() => setActionBot(null)}
        items={actionItems}
        title={actionBot ? `Actions for ${actionBot.name}` : 'Goal actions'}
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

      <Sheet visible={createArea !== null} onClose={closeSheet} title={createArea ? `Create a goal: ${createArea.label}` : 'Create a goal'} hasField>
        {createArea ? (
          <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.lg, gap: spacing.md }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>What do you want to reach?</Text>
            <TextInput
              value={goalText}
              onChangeText={(text) => {
                setGoalText(text);
                if (sheetError) setSheetError(null);
              }}
              placeholder="Write your goal"
              placeholderTextColor={colors.inkMuted}
              accessibilityLabel="What do you want to reach?"
              multiline
              editable={!creating}
              style={{
                ...typeScale.message,
                color: colors.ink,
                fontFamily: isPersianText(goalText) ? fonts.persian : fonts.body,
                writingDirection: directionStyle(goalText).writingDirection,
                textAlign: directionStyle(goalText).textAlign,
                minHeight: 84,
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.background,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
              }}
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {createArea.examples.map((example) => (
                <Pressable
                  key={example}
                  accessibilityRole="button"
                  accessibilityLabel={`Use example: ${example}`}
                  disabled={creating}
                  onPress={() => {
                    setGoalText(example);
                    if (sheetError) setSheetError(null);
                  }}
                  style={({ pressed }) => ({
                    minHeight: 40,
                    justifyContent: 'center',
                    paddingHorizontal: spacing.md,
                    borderRadius: radii.pill,
                    borderWidth: hairline,
                    borderColor: colors.line,
                    backgroundColor: colors.surfaceSage,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Text style={{ ...typeScale.caption, color: colors.ink }}>{example}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>By when (optional)</Text>
            <TextInput
              value={byWhen}
              onChangeText={setByWhen}
              placeholder="For example 2027-03-31"
              placeholderTextColor={colors.inkMuted}
              accessibilityLabel="By when"
              editable={!creating}
              style={{
                ...typeScale.message,
                color: colors.ink,
                minHeight: touchTarget,
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.background,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
              }}
            />
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>How often should I check in?</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {CHECK_IN_OPTIONS.map((option) => {
                const selected = checkIn === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={option.label}
                    disabled={creating}
                    onPress={() => setCheckIn(option.value)}
                    style={({ pressed }) => ({
                      minHeight: 44,
                      justifyContent: 'center',
                      paddingHorizontal: spacing.md,
                      borderRadius: radii.pill,
                      borderWidth: hairline,
                      borderColor: selected ? colors.primary : colors.line,
                      backgroundColor: selected ? colors.surfaceSage : colors.background,
                      opacity: pressed ? 0.7 : 1,
                    })}
                  >
                    <Text style={{ ...typeScale.caption, color: colors.ink }}>{option.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {sheetError ? (
              <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                {sheetError}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <Button label="Close" variant="outline" fullWidth={false} disabled={creating} onPress={closeSheet} />
              <Button
                label="Start"
                fullWidth={false}
                loading={creating}
                disabled={!goalText.trim() || creating}
                onPress={() => void startGoal()}
              />
            </View>
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

export default function GoalsScreen() {
  return (
    <RequireSession>
      <TabScreen title="Goals">
        <GoalsContent />
      </TabScreen>
    </RequireSession>
  );
}
