import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Markdown } from '../../components/Markdown';
import { Ring } from '../../components/Ring';
import { Button, Caption, ChoiceChip, ErrorState, Heading, MetaLine, ScreenHeader, Secondary, SkeletonRows, Title, goBackSafe } from '../../components/ui';
import { RequireSession } from '../../components/TabScreen';
import { useApp } from '../../state/AppProvider';
import { useTheme } from '../../theme/ThemeProvider';
import { hairline, spacing, type as typeScale } from '../../theme/tokens';
import type { ModelsResponse, ModelSelection, Schedule, TaskDetail as TaskDetailType, WorkspaceCommand } from '../../api/types';
import { alert } from '../../lib/alert';
import { formatDateTime, formatRelative } from '../../lib/format';
import { taskRingState, taskStatusLabel, turnRingState, type RingState } from '../../lib/status';
import {
  buildScheduleModelBody,
  buildTaskModelBody,
  commandStateLabel,
  modelsErrorMessage,
  parsePreviewAnswer,
  parseScheduleDraft,
  parseTaskCommands,
  previewScheduleBody,
  previewSentence,
  type ScheduleDraft,
} from '../../lib/models-manage';

function selectionLabel(models: ModelsResponse | null, selection: ModelSelection | null | undefined): string {
  if (!selection) return 'Same as the main chat';
  const connection = models?.connections.find((entry) => entry.id === selection.connectionId);
  const model = connection?.models.find((entry) => entry.id === selection.modelId);
  if (model) return connection ? `${model.name} · ${connection.label}` : model.name;
  return selection.modelId;
}

function ModelChoiceList({
  models,
  selected,
  busy,
  onPick,
}: {
  models: ModelsResponse | null;
  selected: ModelSelection | null | undefined;
  busy: boolean;
  onPick: (selection: ModelSelection | null) => void;
}) {
  const connected = (models?.connections ?? []).filter((connection) => connection.status === 'connected');
  if (!models) return <Caption>Loading models…</Caption>;
  return (
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <ChoiceChip
          label="Use default"
          selected={!selected}
          onPress={() => {
            if (!busy && selected) onPick(null);
          }}
        />
        {connected.flatMap((connection) =>
          connection.models
            .filter((model) => model.efforts.length > 0 && !model.audio)
            .map((model) => {
              const effort = model.efforts.includes('medium') ? 'medium' : model.efforts[0];
              if (!effort) return null;
              const isSelected = selected?.connectionId === connection.id && selected.modelId === model.id;
              return (
                <ChoiceChip
                  key={`${connection.id}:${model.id}`}
                  label={model.name}
                  selected={isSelected}
                  onPress={() => {
                    if (!busy && !isSelected) {
                      onPick({ connectionId: connection.id, modelId: model.id, effort });
                    }
                  }}
                />
              );
            }),
        )}
      </View>
      {connected.length === 0 ? <Caption>Connect a model in Models first.</Caption> : null}
    </View>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 2, paddingVertical: spacing.sm, borderTopWidth: hairline, borderColor: colors.line }}>
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{label}</Text>
      <Text style={{ ...typeScale.message, color: colors.ink }}>{value}</Text>
    </View>
  );
}

function TaskGoal({ id }: { id: string }) {
  const { colors } = useTheme();
  const { api, appState, refreshNow, refreshTick, setReplyTo } = useApp();
  const baseTask = (appState?.tasks ?? []).find((task) => task.id === id);
  const [detail, setDetail] = useState<TaskDetailType | null>(null);
  const [loading, setLoading] = useState(!baseTask);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [modelPicking, setModelPicking] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [commands, setCommands] = useState<WorkspaceCommand[]>([]);
  const [commandsError, setCommandsError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ScheduleDraft | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api.getTask(id);
      setDetail(response);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load this goal.');
    } finally {
      setLoading(false);
    }
    try {
      setCommands(parseTaskCommands(await api.getTaskCommands(id)));
      setCommandsError(null);
    } catch (caught) {
      setCommands([]);
      setCommandsError(modelsErrorMessage(caught, 'Could not load commands.'));
    }
  }, [api, id]);

  useEffect(() => {
    let cancelled = false;
    api
      .getModels()
      .then((response) => {
        if (!cancelled) setModels(response);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);

  const chooseTaskModel = async (selection: ModelSelection | null) => {
    if (modelBusy) return;
    const checked = buildTaskModelBody(selection);
    if (!checked.ok) {
      alert('Could not change the model', checked.error);
      return;
    }
    setModelBusy(true);
    try {
      const updated = await api.setTaskModel(id, checked.value);
      setDetail((previous) => (previous ? { ...previous, task: updated } : previous));
      setModelPicking(false);
      void refreshNow();
    } catch (caught) {
      alert('Could not change the model', modelsErrorMessage(caught, 'Try again.'));
    } finally {
      setModelBusy(false);
    }
  };

  const makeSchedule = async () => {
    if (draftBusy) return;
    setDraftBusy(true);
    setDraftError(null);
    try {
      const response = parseScheduleDraft(await api.getTaskScheduleDraft(id));
      if (!response) {
        setDraftError('My Agent sent a schedule draft the app could not read. Try again.');
      } else {
        setDraft(response);
      }
    } catch (caught) {
      setDraftError(modelsErrorMessage(caught, 'Could not make a schedule draft.'));
    } finally {
      setDraftBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const task = detail?.task ?? baseTask;
  const status = task?.status ?? '';
  const canStop = ['working', 'queued', 'waiting', 'needs_you', 'scheduled'].includes(status);
  const steps = task?.steps ?? [];
  const current = task?.stepIndex ?? 0;

  const stop = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.stopTask(id);
      await Promise.all([load(), refreshNow()]);
    } catch (caught) {
      alert('Could not stop this goal', caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !task) return <SkeletonRows rows={6} />;
  if (!task) {
    return <ErrorState message={error ?? 'This goal was not found.'} onRetry={() => void load()} />;
  }

  const ring: RingState = taskRingState(task.status);

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg }}>
      <View style={{ gap: spacing.xs }}>
        <Title>{task.title}</Title>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Ring state={ring} size={20} label={`Status: ${taskStatusLabel(task.status)}`} />
          <MetaLine parts={[taskStatusLabel(task.status), `Updated ${formatRelative(task.updatedAt)}`]} />
        </View>
      </View>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      {canStop ? (
        <Button label="Stop" variant="outline" fullWidth={false} loading={busy} onPress={() => void stop()} />
      ) : null}

      <View style={{ gap: spacing.sm }}>
        <Heading>Model</Heading>
        <Secondary>{selectionLabel(models, task.model)}</Secondary>
        <Button
          label={modelPicking ? 'Hide models' : 'Choose model'}
          variant="outline"
          fullWidth={false}
          disabled={modelBusy}
          onPress={() => setModelPicking((value) => !value)}
        />
        {modelPicking ? (
          <ModelChoiceList
            models={models}
            selected={task.model ?? null}
            busy={modelBusy}
            onPick={(selection) => void chooseTaskModel(selection)}
          />
        ) : null}
      </View>

      {task.question ? (
        <View style={{ gap: spacing.sm, backgroundColor: colors.attentionSurface, borderRadius: 12, padding: spacing.md }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.attention }}>Needs you</Text>
          <Text style={{ ...typeScale.message, color: colors.ink }}>{task.question}</Text>
          <Button
            label="Answer in Chat"
            variant="outline"
            fullWidth={false}
            onPress={() => {
              if (task.questionMessageId) setReplyTo(null);
              router.navigate('/');
            }}
          />
        </View>
      ) : null}

      <View>
        {task.doneWhen ? <InfoRow label="Done when" value={task.doneWhen} /> : null}
        {task.now ? <InfoRow label="Doing now" value={task.now} /> : null}
        <InfoRow label="Started" value={formatDateTime(task.createdAt)} />
        {task.nextCheck ? <InfoRow label="Next check" value={formatDateTime(task.nextCheck)} /> : null}
        {task.waitingFor.length > 0 ? (
          <InfoRow
            label="Waiting for"
            value={task.waitingFor.map((wait) => `${wait.who} via ${wait.via}`).join(', ')}
          />
        ) : null}
        {task.cancelReason ? <InfoRow label="Stopped because" value={task.cancelReason} /> : null}
      </View>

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
                    ...typeScale.message,
                    flex: 1,
                    color: done || active ? colors.ink : colors.inkMuted,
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

      <View style={{ gap: spacing.sm }}>
        <Heading>Commands</Heading>
        {commandsError ? (
          <Caption>{commandsError}</Caption>
        ) : commands.length === 0 ? (
          <Caption>This task has not run workspace commands.</Caption>
        ) : (
          commands.map((command) => (
            <View
              key={command.id}
              style={{ gap: 2, paddingVertical: spacing.sm, borderTopWidth: hairline, borderColor: colors.line }}
            >
              <Text style={{ ...typeScale.message, color: colors.ink }}>{command.command}</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {[
                  commandStateLabel(command.state),
                  command.exitCode !== null ? `Exit ${command.exitCode}` : null,
                  command.helper ? 'Helper' : null,
                  command.startedAt ? formatRelative(command.startedAt) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              {command.output ? (
                <Text numberOfLines={4} style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  {command.output}
                </Text>
              ) : null}
            </View>
          ))
        )}
      </View>

      {task.status === 'done' ? (
        <View style={{ gap: spacing.sm }}>
          <Heading>Schedule</Heading>
          <Button
            label="Make it a schedule"
            variant="outline"
            fullWidth={false}
            loading={draftBusy}
            disabled={draftBusy}
            onPress={() => void makeSchedule()}
          />
          {draftError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
              {draftError}
            </Text>
          ) : null}
          {draft ? (
            <View style={{ gap: spacing.sm, backgroundColor: colors.surface, borderWidth: hairline, borderColor: colors.line, borderRadius: 12, padding: spacing.md }}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{draft.title}</Text>
              {draft.prompt ? <Markdown text={draft.prompt} /> : <Caption>No request text was kept for this task.</Caption>}
              {draft.omittedSensitive ? (
                <Caption>Some messages with private details were left out.</Caption>
              ) : null}
              {draft.hasAttachments ? (
                <Caption>This task had files. Ask in chat to add them to the schedule.</Caption>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {detail && detail.events.length > 0 ? (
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
    </ScrollView>
  );
}

function ScheduleGoal({ id }: { id: string }) {
  const { colors } = useTheme();
  const { api, refreshNow, refreshTick } = useApp();
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'pause' | 'run' | 'stop' | 'delete' | null>(null);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [modelPicking, setModelPicking] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await api.getSchedules();
      setSchedule((list ?? []).find((entry) => entry.id === id) ?? null);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load this schedule.');
    } finally {
      setLoading(false);
    }
  }, [api, id]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  useEffect(() => {
    let cancelled = false;
    api
      .getModels()
      .then((response) => {
        if (!cancelled) setModels(response);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);

  const chooseScheduleModel = async (selection: ModelSelection | null) => {
    if (modelBusy) return;
    const checked = buildScheduleModelBody(selection);
    if (!checked.ok) {
      alert('Could not change the model', checked.error);
      return;
    }
    setModelBusy(true);
    try {
      const updated = await api.setScheduleModel(id, checked.value);
      setSchedule(updated);
      setModelPicking(false);
      void refreshNow();
    } catch (caught) {
      alert('Could not change the model', modelsErrorMessage(caught, 'Try again.'));
    } finally {
      setModelBusy(false);
    }
  };

  const tryPreview = async () => {
    if (previewBusy || !schedule) return;
    const timing =
      schedule.kind === 'once'
        ? { runAt: schedule.runAt, timeZone: schedule.timeZone }
        : { cron: schedule.cron, timeZone: schedule.timeZone };
    const checked = previewScheduleBody(timing);
    if (!checked.ok) {
      setPreviewText(null);
      setPreviewError(checked.error);
      return;
    }
    setPreviewBusy(true);
    setPreviewError(null);
    try {
      const answer = parsePreviewAnswer(await api.previewSchedule(id, checked.value));
      if (!answer) setPreviewError('My Agent sent a time the app could not read. Try again.');
      else setPreviewText(previewSentence(answer));
    } catch (caught) {
      setPreviewError(modelsErrorMessage(caught, 'Could not preview this schedule.'));
    } finally {
      setPreviewBusy(false);
    }
  };

  const mutate = async (kind: 'pause' | 'run' | 'stop' | 'delete', action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(kind);
    try {
      await action();
      if (kind === 'delete') {
        goBackSafe();
        return;
      }
      await Promise.all([load(), refreshNow()]);
    } catch (caught) {
      alert('Could not finish that', caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const confirmDelete = () => {
    if (!schedule || busy) return;
    alert('Delete this schedule?', `"${schedule.title}" will stop and be removed. This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          void mutate('delete', async () => {
            await api.deleteSchedule(id);
          }),
      },
    ]);
  };

  if (loading) return <SkeletonRows rows={6} />;
  if (!schedule) {
    return <ErrorState message={error ?? 'This schedule was not found.'} onRetry={() => void load()} />;
  }

  const running = Boolean(schedule.activeRun);
  const ring: RingState = running ? 'working' : !schedule.enabled ? 'waiting' : 'waiting';
  const statusText = running ? 'Running now' : schedule.enabled ? 'Scheduled' : 'Paused';

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg }}>
      <View style={{ gap: spacing.xs }}>
        <Title>{schedule.title}</Title>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Ring state={ring} size={20} label={`Status: ${statusText}`} />
          <MetaLine parts={[statusText, schedule.kind === 'once' ? 'Runs once' : 'Repeats']} />
        </View>
      </View>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
        {!running ? (
          <Button
            label="Run now"
            fullWidth={false}
            loading={busy === 'run'}
            disabled={busy !== null}
            onPress={() =>
              void mutate('run', async () => {
                await api.runSchedule(id);
              })
            }
          />
        ) : null}
        {running && schedule.activeRun ? (
          <Button
            label="Stop run"
            variant="outline"
            fullWidth={false}
            loading={busy === 'stop'}
            disabled={busy !== null}
            onPress={() => {
              const activeRun = schedule.activeRun;
              if (!activeRun) return;
              void mutate('stop', async () => {
                await api.stopScheduleRun(id, activeRun.turnId);
              });
            }}
          />
        ) : null}
        <Button
          label={schedule.enabled ? 'Pause' : 'Resume'}
          variant="outline"
          fullWidth={false}
          loading={busy === 'pause'}
          disabled={busy !== null}
          onPress={() =>
            void mutate('pause', async () => {
              await api.updateSchedule(id, {
                enabled: !schedule.enabled,
                expectedRevision: schedule.revision,
              });
            })
          }
        />
      </View>

      <View style={{ gap: spacing.sm }}>
        <Heading>Model</Heading>
        <Secondary>{selectionLabel(models, schedule.model)}</Secondary>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          <Button
            label={modelPicking ? 'Hide models' : 'Choose model'}
            variant="outline"
            fullWidth={false}
            disabled={modelBusy}
            onPress={() => setModelPicking((value) => !value)}
          />
          <Button
            label="Try preview"
            variant="outline"
            fullWidth={false}
            loading={previewBusy}
            disabled={previewBusy}
            onPress={() => void tryPreview()}
          />
        </View>
        {modelPicking ? (
          <ModelChoiceList
            models={models}
            selected={schedule.model ?? null}
            busy={modelBusy}
            onPick={(selection) => void chooseScheduleModel(selection)}
          />
        ) : null}
        {previewText ? <Caption>{previewText}</Caption> : null}
        {previewError ? (
          <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
            {previewError}
          </Text>
        ) : null}
      </View>

      <View>
        {schedule.kind === 'once' && schedule.runAt ? (
          <InfoRow label="Runs at" value={`${formatDateTime(schedule.runAt)} (${schedule.timeZone})`} />
        ) : null}
        {schedule.kind === 'recurring' && schedule.cron ? (
          <InfoRow label="Repeats" value={`${schedule.cron} · ${schedule.timeZone}`} />
        ) : null}
        <InfoRow
          label="Next run"
          value={
            schedule.enabled
              ? schedule.nextRun
                ? formatDateTime(schedule.nextRun)
                : 'Not scheduled yet'
              : 'Paused, so it will not run.'
          }
        />
        {schedule.needsInstruction ? (
          <InfoRow label="Needs you" value="Ask in chat to give this schedule its instruction." />
        ) : null}
        {schedule.lastRun ? (
          <InfoRow
            label="Last run"
            value={`${schedule.lastRun.status === 'succeeded' ? 'Done' : schedule.lastRun.status === 'failed' ? 'Failed' : schedule.lastRun.status === 'cancelled' ? 'Stopped' : 'Waiting'} · ${formatDateTime(schedule.lastRun.createdAt)}${
              schedule.lastRun.error ? ` · ${schedule.lastRun.error}` : ''
            }${schedule.lastRun.messagePreview ? ` · ${schedule.lastRun.messagePreview}` : ''}`}
          />
        ) : null}
      </View>

      <View style={{ gap: spacing.sm }}>
        <Heading>What it does</Heading>
        <View style={{ backgroundColor: colors.surface, borderWidth: hairline, borderColor: colors.line, borderRadius: 12, padding: spacing.md }}>
          <Markdown text={schedule.prompt} />
        </View>
      </View>

      {schedule.lastRun?.observation ? (
        <View>
          <InfoRow
            label="Last check"
            value={`${schedule.lastRun.observation.summary}${schedule.lastRun.observation.value ? ` · ${schedule.lastRun.observation.value}` : ''} (${formatRelative(schedule.lastRun.observation.checkedAt)})`}
          />
        </View>
      ) : null}

      <Button
        label="Delete schedule"
        variant="ghost"
        fullWidth={false}
        loading={busy === 'delete'}
        disabled={busy !== null}
        onPress={confirmDelete}
      />
    </ScrollView>
  );
}

function GoalDetailContent() {
  const params = useLocalSearchParams<{ id?: string; kind?: string }>();
  const { colors } = useTheme();
  const id = typeof params.id === 'string' ? params.id : '';
  const kind = params.kind === 'schedule' ? 'schedule' : 'task';
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title={kind === 'schedule' ? 'Schedule' : 'Goal'} onBack={goBackSafe} />
      {id ? kind === 'schedule' ? <ScheduleGoal id={id} /> : <TaskGoal id={id} /> : (
        <ErrorState message="No goal was chosen." />
      )}
    </SafeAreaView>
  );
}

export default function GoalDetailScreen() {
  return (
    <RequireSession>
      <GoalDetailContent />
    </RequireSession>
  );
}
