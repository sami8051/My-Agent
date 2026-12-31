import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { MessageItem } from '../components/MessageView';
import { Markdown } from '../components/Markdown';
import { Ring } from '../components/Ring';
import { Button, ErrorState, Heading, EmptyState, MetaLine, ScreenHeader, Secondary, SkeletonRows, Title, goBackSafe } from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type { ScheduleRun, TaskDetail as TaskDetailType } from '../api/types';
import { allMessages } from '../lib/chat-state';
import { formatDateTime, formatRelative } from '../lib/format';
import { taskRingState, taskStatusLabel, turnRingState } from '../lib/status';

function TaskDetailBody({ detail }: { detail: TaskDetailType }) {
  const { colors } = useTheme();
  const task = detail.task;
  const steps = task.steps ?? [];
  const current = task.stepIndex ?? 0;
  return (
    <View style={{ gap: spacing.lg }}>
      <View style={{ gap: spacing.xs }}>
        <Title>{task.title}</Title>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Ring state={taskRingState(task.status)} size={20} label={`Status: ${taskStatusLabel(task.status)}`} />
          <MetaLine parts={[taskStatusLabel(task.status), formatRelative(task.updatedAt)]} />
        </View>
      </View>
      {task.doneWhen ? (
        <View style={{ gap: 2 }}>
          <Heading>Done when</Heading>
          <Secondary>{task.doneWhen}</Secondary>
        </View>
      ) : null}
      {task.now ? (
        <View style={{ gap: 2 }}>
          <Heading>Doing now</Heading>
          <Secondary>{task.now}</Secondary>
        </View>
      ) : null}
      {task.question ? (
        <View style={{ backgroundColor: colors.attentionSurface, borderRadius: radii.card, padding: spacing.md, gap: 4 }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.attention }}>Needs you</Text>
          <Text style={{ ...typeScale.message, color: colors.ink }}>{task.question}</Text>
          {task.questionMessageId ? (
            <Button
              label="Answer in Chat"
              variant="outline"
              fullWidth={false}
              onPress={() => router.navigate('/')}
            />
          ) : null}
        </View>
      ) : null}
      {steps.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          <Heading>Steps</Heading>
          {steps.map((step, index) => {
            const done = index < current;
            const active = index === current && !done && task.status === 'working';
            return (
              <View key={`${index}-${step}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                <Ring state={done ? 'done' : active ? 'working' : 'waiting'} size={18} decorative />
                <Text
                  style={{
                    ...typeScale.secondary,
                    flex: 1,
                    color: done || active ? colors.ink : colors.inkMuted,
                    fontFamily: active ? fonts.medium : fonts.body,
                  }}
                >
                  {step}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {task.result ? (
        <View style={{ gap: spacing.sm }}>
          <Heading>Result</Heading>
          <Markdown text={task.result} />
        </View>
      ) : null}
      {detail.events.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          <Heading>Record</Heading>
          {detail.events.map((event) => (
            <View
              key={event.id}
              style={{ gap: 2, paddingVertical: spacing.sm, borderTopWidth: hairline, borderColor: colors.line }}
            >
              <Text style={{ ...typeScale.secondary, color: colors.ink }}>{event.summary}</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {[event.site, formatRelative(event.createdAt)].filter(Boolean).join(' · ')}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function RunResultBody({ run }: { run: ScheduleRun }) {
  const { colors } = useTheme();
  const label =
    run.status === 'succeeded'
      ? 'Done'
      : run.status === 'failed'
        ? 'Failed'
        : run.status === 'cancelled'
          ? 'Stopped'
          : run.status === 'waiting'
            ? 'Needs you'
            : 'Running';
  const text = run.messageText || run.messagePreview || run.error || '';
  return (
    <View style={{ gap: spacing.lg }}>
      <View style={{ gap: spacing.xs }}>
        <Title>{run.title}</Title>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Ring state={turnRingState(run.status)} size={20} label={`Status: ${label}`} />
          <MetaLine parts={[label, formatDateTime(run.createdAt)]} />
        </View>
      </View>
      {text ? (
        <View style={{ gap: spacing.sm }}>
          <Heading>Result</Heading>
          <Markdown text={text} />
        </View>
      ) : (
        <Secondary>This run has no text. The message it made may still be in the chat.</Secondary>
      )}
      {run.observation ? (
        <View style={{ gap: 2, paddingTop: spacing.md, borderTopWidth: hairline, borderColor: colors.line }}>
          <Heading>Check</Heading>
          <Secondary>
            {run.observation.summary}
            {run.observation.value ? ` · ${run.observation.value}` : ''}
          </Secondary>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
            Checked {formatDateTime(run.observation.checkedAt)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function MessageContent() {
  const params = useLocalSearchParams<{ id?: string; runId?: string; taskId?: string }>();
  const { colors } = useTheme();
  const { chat, api, setReplyTo, refreshTick } = useApp();
  const messageId = typeof params.id === 'string' ? params.id : '';
  const runId = typeof params.runId === 'string' ? params.runId : '';
  const taskId = typeof params.taskId === 'string' ? params.taskId : '';

  const messages = useMemo(() => allMessages(chat), [chat.earlierMessages, chat.stateMessages]);
  const message = messageId ? messages.find((item) => item.id === messageId) : undefined;

  const [run, setRun] = useState<ScheduleRun | null>(null);
  const [detail, setDetail] = useState<TaskDetailType | null>(null);
  const [loading, setLoading] = useState(!message && (Boolean(runId) || Boolean(taskId)));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (message) {
      setLoading(false);
      setError(null);
      return;
    }
    if (taskId) {
      setLoading(true);
      try {
        const response = await api.getTask(taskId);
        if (taskId) setDetail(response);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not load this goal.');
      } finally {
        setLoading(false);
      }
      return;
    }
    if (runId) {
      setLoading(true);
      try {
        const history = await api.getScheduleRuns();
        const found = (history.runs ?? []).find((entry) => entry.id === runId) ?? null;
        setRun(found);
        setError(found ? null : 'This result is no longer available.');
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not load this result.');
      } finally {
        setLoading(false);
      }
      return;
    }
    setLoading(false);
  }, [api, message, runId, taskId]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const onReply = useCallback(
    (target: { id: string }) => {
      setReplyTo(target.id);
      router.navigate('/');
    },
    [setReplyTo],
  );

  const title = taskId ? 'Goal' : message ? 'Message' : 'Result';

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title={title} onBack={goBackSafe} />
      {loading ? (
        <SkeletonRows rows={6} />
      ) : error ? (
        <View style={{ paddingTop: spacing.xl }}>
          <ErrorState message={error} onRetry={() => void load()} />
        </View>
      ) : message ? (
        <ScrollView contentContainerStyle={{ paddingVertical: spacing.md, paddingBottom: spacing.xl }}>
          <MessageItem message={message} onReply={onReply} />
        </ScrollView>
      ) : detail ? (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xl }}>
          <TaskDetailBody detail={detail} />
        </ScrollView>
      ) : run ? (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xl }}>
          <RunResultBody run={run} />
          <View style={{ marginTop: spacing.xl }}>
            <Button label="Open Chat" variant="outline" onPress={() => router.navigate('/')} />
          </View>
        </ScrollView>
      ) : (
        <EmptyState
          title="This message is not loaded"
          body="It may be in an older part of the chat. Open Chat and load earlier messages to find it."
          actionLabel="Open Chat"
          onAction={() => router.navigate('/')}
        />
      )}
    </SafeAreaView>
  );
}

export default function MessageScreen() {
  return (
    <RequireSession>
      <MessageContent />
    </RequireSession>
  );
}
