import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Ring } from '../components/Ring';
import {
  Button,
  Caption,
  EmptyState,
  ErrorState,
  Heading,
  OfflineBar,
  MetaLine,
  ScreenHeader,
  Secondary,
  SkeletonRows,
  goBackSafe,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type { ScheduleRun, Task, TrustEntry, WorkUsage, WorkUsageResponse } from '../api/types';
import { formatRelative, formatUsd, truncate } from '../lib/format';
import { actionText, becauseText, trustSourceLabel } from '../lib/trust';
import { taskRingState, taskStatusLabel, turnRingState, type RingState } from '../lib/status';

interface FinishedItem {
  key: string;
  title: string;
  preview: string;
  at: string;
  ring: RingState;
  statusLabel: string;
  messageId?: string | null;
  runId?: string;
  taskId?: string;
}

/** Finished tasks and runs of schedules: what the Feed listed before. */
function buildFinished(runs: ScheduleRun[], tasks: Task[]): FinishedItem[] {
  const items: FinishedItem[] = [];
  for (const run of runs) {
    if (!run.messageId && !run.messageText && !run.messagePreview) continue;
    items.push({
      key: `run:${run.id}`,
      title: run.title,
      preview: run.messageText || run.messagePreview || run.error || '',
      at: run.createdAt,
      ring: turnRingState(run.status),
      statusLabel:
        run.status === 'succeeded'
          ? 'Done'
          : run.status === 'failed'
            ? 'Failed'
            : run.status === 'cancelled'
              ? 'Stopped'
              : 'Scheduled',
      messageId: run.messageId,
      runId: run.id,
    });
  }
  for (const task of tasks) {
    if (task.status !== 'done') continue;
    items.push({
      key: `task:${task.id}`,
      title: task.title,
      preview: task.result || task.now || '',
      at: task.closedAt || task.updatedAt,
      ring: taskRingState(task.status),
      statusLabel: taskStatusLabel(task.status),
      taskId: task.id,
    });
  }
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

function FinishedRow({ item }: { item: FinishedItem }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}. ${item.statusLabel}. ${formatRelative(item.at)}. ${truncate(item.preview, 90)}. Open the result.`}
      onPress={() => {
        if (item.taskId) router.push({ pathname: '/message', params: { taskId: item.taskId } });
        else router.push({ pathname: '/message', params: { id: item.messageId ?? '', runId: item.runId ?? '' } });
      }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        minHeight: 56,
        borderTopWidth: hairline,
        borderColor: colors.line,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ring state={item.ring} size={20} label={`Status: ${item.statusLabel}`} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
          {item.title}
        </Text>
        <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {item.preview || 'No text in this result.'}
        </Text>
      </View>
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{formatRelative(item.at)}</Text>
    </Pressable>
  );
}

function laneTotal(lane: WorkUsage | undefined): number {
  if (!lane) return 0;
  return (lane.agentUsd ?? 0) + (lane.otherUsd ?? 0);
}

function ActivityRow({ entry }: { entry: TrustEntry }) {
  const { colors } = useTheme();
  const ring = entry.error ? 'failed' : 'done';
  const label = entry.error ? 'Failed' : 'Done';
  return (
    <View
      style={{
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.md,
        gap: spacing.xs,
        borderTopWidth: hairline,
        borderColor: colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md }}>
        <View style={{ paddingTop: 2 }}>
          <Ring state={ring} size={20} label={`Status: ${label}`} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>{entry.title}</Text>
          <MetaLine
            parts={[trustSourceLabel(entry.source), entry.channel, formatRelative(entry.at)]}
          />
        </View>
        {entry.costUsd !== null && entry.costUsd !== undefined ? (
          <Text style={{ ...typeScale.caption, color: colors.ink }}>{formatUsd(entry.costUsd)}</Text>
        ) : entry.pricing === 'plan' ? (
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Plan</Text>
        ) : null}
      </View>

      {entry.error ? (
        <Text style={{ ...typeScale.secondary, color: colors.error }}>{entry.error}</Text>
      ) : null}

      {entry.actions.length > 0 ? (
        <View style={{ gap: 4, paddingLeft: 32 }}>
          {entry.actions.map((action, index) => (
            <View key={`${index}:${action.label}`} style={{ gap: 1 }}>
              <Text style={{ ...typeScale.secondary, color: colors.ink }}>{actionText(action)}</Text>
              {action.because ? (
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{becauseText(action.because)}</Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {entry.models.length > 0 ? (
        <Caption style={{ color: colors.inkMuted, paddingLeft: 32 }}>
          {entry.models
            .map((model) => `${model.model ?? model.provider ?? 'Model'}${model.billing === 'plan' ? ' (plan)' : ''}`)
            .join(', ')}
        </Caption>
      ) : null}

      {entry.messageId ? (
        <View style={{ paddingLeft: 32, flexDirection: 'row' }}>
          <Button
            label="Open message"
            variant="ghost"
            fullWidth={false}
            onPress={() => router.push({ pathname: '/message', params: { id: entry.messageId ?? '' } })}
          />
        </View>
      ) : null}
    </View>
  );
}

function ActivityContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow, refreshTick, appState } = useApp();
  const [entries, setEntries] = useState<TrustEntry[] | null>(null);
  const [runs, setRuns] = useState<ScheduleRun[]>([]);
  const [usage, setUsage] = useState<WorkUsageResponse | null>(null);
  const [next, setNext] = useState<{ at: string; id: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [trust, work, history] = await Promise.all([
        api.getTrustEntries(),
        api.getWorkUsage(),
        api.getScheduleRuns().catch(() => ({ runs: [], nextCursor: null })),
      ]);
      setRuns(history.runs ?? []);
      setEntries(trust.entries ?? []);
      setNext(trust.next ?? null);
      setUsage(work ?? null);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load activity.');
      setEntries((current) => current ?? []);
    }
  }, [api]);

  const loadMore = useCallback(async () => {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.getTrustEntries(next);
      setEntries((current) => {
        const seen = new Set((current ?? []).map((entry) => entry.id));
        return [...(current ?? []), ...(page.entries ?? []).filter((entry) => !seen.has(entry.id))];
      });
      setNext(page.next ?? null);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load more activity.');
    } finally {
      setLoadingMore(false);
    }
  }, [api, loadingMore, next]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const finished = useMemo(() => buildFinished(runs, appState?.tasks ?? []), [runs, appState?.tasks]);

  const usageRows = useMemo(() => {
    if (!usage?.lanes) return [];
    const chat = laneTotal(usage.lanes.chat);
    const schedule = laneTotal(usage.lanes.schedule);
    const background = laneTotal(usage.lanes.background);
    return [
      { label: 'Chat', value: chat },
      { label: 'Schedules', value: schedule },
      { label: 'Background', value: background },
      { label: 'Total', value: chat + schedule + background },
    ];
  }, [usage]);

  const header = (
    <View style={{ gap: spacing.md, paddingTop: spacing.md, paddingBottom: spacing.sm }}>
      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.xs }}>
        <Secondary>What My Agent did, why it did it, and what it cost.</Secondary>
      </View>

      {usageRows.length > 0 ? (
        <View style={{ marginHorizontal: spacing.lg, borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, backgroundColor: colors.surface, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
          <Caption style={{ paddingBottom: spacing.xs }}>Cost so far</Caption>
          {usageRows.map((row, index) => (
            <View
              key={row.label}
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingVertical: spacing.xs,
                borderTopWidth: index === 0 ? 0 : hairline,
                borderColor: colors.line,
              }}
            >
              <Text style={{ ...typeScale.secondary, color: colors.ink, fontFamily: index === usageRows.length - 1 ? fonts.semibold : fonts.body }}>
                {row.label}
              </Text>
              <Text style={{ ...typeScale.secondary, color: colors.ink, fontFamily: index === usageRows.length - 1 ? fonts.semibold : fonts.medium }}>
                {formatUsd(row.value)}
              </Text>
            </View>
          ))}
          <Caption style={{ paddingTop: spacing.xs }}>Based on your model prices. Small rounding differences can occur.</Caption>
        </View>
      ) : null}

      {finished.length > 0 ? (
        <View style={{ paddingTop: spacing.sm }}>
          <Heading style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.xs }}>Finished work</Heading>
          {finished.map((item) => (
            <FinishedRow key={item.key} item={item} />
          ))}
        </View>
      ) : null}

      {entries && entries.length > 0 ? (
        <Heading style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm }}>Record</Heading>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Activity" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      {entries === null && !error ? (
        <View>
          {header}
          <SkeletonRows rows={6} />
        </View>
      ) : error && (entries?.length ?? 0) === 0 ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <FlatList
          data={entries ?? []}
          keyExtractor={(entry) => entry.id}
          renderItem={({ item }) => <ActivityRow entry={item} />}
          ListHeaderComponent={header}
          ListEmptyComponent={
            <EmptyState
              title="Nothing recorded yet"
              body="When My Agent does something, the record shows here with the reason and the cost."
            />
          }
          ListFooterComponent={
            <View style={{ paddingTop: spacing.md }}>
              {error ? (
                <ErrorState message={error} onRetry={() => void load()} />
              ) : next ? (
                <View style={{ paddingHorizontal: spacing.lg }}>
                  <Button
                    label="Load more"
                    variant="outline"
                    fullWidth={false}
                    loading={loadingMore}
                    onPress={() => void loadMore()}
                  />
                </View>
              ) : (
                <View style={{ height: spacing.xl }} />
              )}
            </View>
          }
          contentContainerStyle={{ paddingBottom: spacing.lg }}
          initialNumToRender={12}
          windowSize={9}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void Promise.all([load(), online ? refreshNow() : Promise.resolve()]).finally(() => setRefreshing(false));
              }}
              colors={[colors.accent]}
              tintColor={colors.accent}
            />
          }
        />
      )}
    </SafeAreaView>
  );
}

export default function ActivityScreen() {
  return (
    <RequireSession>
      <ActivityContent />
    </RequireSession>
  );
}
