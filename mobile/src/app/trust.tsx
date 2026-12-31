import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import {
  Button,
  Caption,
  ChoiceChip,
  ErrorState,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  SkeletonRows,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { alert } from '../lib/alert';
import { isolateBidi } from '../lib/bidi';
import { toast } from '../lib/toast';
import { formatRelative } from '../lib/format';
import { renameEngineText } from '../lib/engine-name';
import {
  actionText,
  becauseText,
  commandExitText,
  commandStateLabel,
  csvHeaderFilename,
  formatLimitUsd,
  hasMoreSteps,
  isTrustOlderServer,
  limitBody,
  limitChangeBody,
  limitNeedsConfirm,
  limitsFromView,
  parsePreparedIssue,
  parseTraces,
  parseTrustCommandDetails,
  parseTrustStepPage,
  parseTrustView,
  parseTurnTrace,
  preparedStateLabel,
  safeCsvFilename,
  stepKindLabel,
  traceCallSummary,
  traceDuration,
  traceStatusLabel,
  trustErrorMessage,
  trustSourceLabel,
  trustSpendingLine,
  validateLimit,
  type LimitField,
} from '../lib/trust';

type LimitFieldType = LimitField;
import type {
  PreparedIssue,
  TraceTurn,
  TrustCommand,
  TrustEntry,
  TrustStep,
  TrustView,
  TurnTrace,
} from '../api/types';

type Segment = 'activity' | 'traces';

const LIMIT_FIELDS: Array<{ field: LimitFieldType; label: string; hint: string }> = [
  { field: 'monthlyUsd', label: 'Monthly limit', hint: 'The most My Agent may spend in one month.' },
  { field: 'taskUsd', label: 'Task limit', hint: 'The most one task may spend.' },
  { field: 'preparationUsd', label: 'Prepared work limit', hint: 'The most prepared work may spend in one month.' },
];

function SectionNotice({ text }: { text: string }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={{
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        padding: spacing.md,
      }}
    >
      <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>{text}</Text>
    </View>
  );
}

function TrustContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<TrustView | null>(null);

  const [segment, setSegment] = useState<Segment>('activity');

  // Spending limit edit drafts
  const [drafts, setDrafts] = useState<Record<LimitFieldType, string>>({
    monthlyUsd: '',
    taskUsd: '',
    preparationUsd: '',
  });
  const [fieldErrors, setFieldErrors] = useState<Record<LimitFieldType, string | null>>({
    monthlyUsd: null,
    taskUsd: null,
    preparationUsd: null,
  });
  const [limitBusy, setLimitBusy] = useState<LimitFieldType | null>(null);

  // Export CSV
  const [exportBusy, setExportBusy] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);

  // Activity pagination
  const [entries, setEntries] = useState<TrustEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<{ at: string; id: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Expanded entry details
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [steps, setSteps] = useState<TrustStep[]>([]);
  const [stepsTotal, setStepsTotal] = useState(0);
  const [stepsLoading, setStepsLoading] = useState(false);
  const [stepsMoreLoading, setStepsMoreLoading] = useState(false);
  const [stepsError, setStepsError] = useState<string | null>(null);
  const [stepsOlder, setStepsOlder] = useState(false);
  const [command, setCommand] = useState<TrustCommand | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [commandOlder, setCommandOlder] = useState(false);

  // Prepared work detail
  const [preparedId, setPreparedId] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedIssue | null>(null);
  const [preparedLoading, setPreparedLoading] = useState(false);
  const [preparedError, setPreparedError] = useState<string | null>(null);
  const [preparedOlder, setPreparedOlder] = useState(false);

  // Traces
  const [traces, setTraces] = useState<TraceTurn[] | null>(null);
  const [tracesLoading, setTracesLoading] = useState(false);
  const [tracesError, setTracesError] = useState<string | null>(null);
  const [tracesOlder, setTracesOlder] = useState(false);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [turnTrace, setTurnTrace] = useState<TurnTrace | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [traceOlder, setTraceOlder] = useState(false);

  const applyView = useCallback((next: TrustView | null) => {
    if (!mounted.current) return;
    setView(next);
    setEntries(next?.entries ?? []);
    setNextCursor(next?.next ?? null);
    const current = limitsFromView(next);
    setDrafts({
      monthlyUsd: current.monthlyUsd === null ? '' : String(current.monthlyUsd),
      taskUsd: current.taskUsd === null ? '' : String(current.taskUsd),
      preparationUsd: current.preparationUsd === null ? '' : String(current.preparationUsd),
    });
    setFieldErrors({ monthlyUsd: null, taskUsd: null, preparationUsd: null });
  }, []);

  const loadTrust = useCallback(async () => {
    try {
      const parsed = parseTrustView(await api.getTrust());
      if (!mounted.current) return;
      if (!parsed) {
        setError('The server sent a trust answer the app could not read.');
        setOlder(false);
        return;
      }
      applyView(parsed);
      setError(null);
      setOlder(false);
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) {
        setView(null);
        setOlder(true);
        setError(null);
      } else {
        setError(trustErrorMessage(caught, 'Could not load activity and trust from your PC.'));
      }
    }
  }, [api, applyView]);

  const loadTraces = useCallback(async () => {
    setTracesLoading(true);
    setTracesError(null);
    setTracesOlder(false);
    try {
      const parsed = parseTraces(await api.getTraces());
      if (!mounted.current) return;
      setTraces(parsed.turns);
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) {
        setTraces([]);
        setTracesOlder(true);
      } else {
        setTraces([]);
        setTracesError(trustErrorMessage(caught, 'Could not load turn traces from your PC.'));
      }
    } finally {
      if (mounted.current) setTracesLoading(false);
    }
  }, [api]);

  const loadAll = useCallback(async () => {
    await loadTrust();
    if (mounted.current) {
      setLoading(false);
      setTraces(null);
      setTraceId(null);
      setTurnTrace(null);
    }
  }, [loadTrust]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadAll();
    if (segment === 'traces' && !tracesOlder) await loadTraces();
    if (preparedId) await loadPrepared(preparedId, true);
    if (mounted.current) setRefreshing(false);
  };
  // onRefresh uses loadPrepared, declared below; the call happens after render.

  // --- Activity pagination -------------------------------------------------

  const loadMoreEntries = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const raw = await api.getTrustEntries(nextCursor);
      const page = parseTrustView({ entries: raw.entries, next: raw.next });
      if (!mounted.current) return;
      const added = page?.entries ?? [];
      setEntries((current) => {
        const seen = new Set(current.map((entry) => entry.id));
        return [...current, ...added.filter((entry) => !seen.has(entry.id))];
      });
      setNextCursor(page?.next ?? null);
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) setOlder(true);
      else toast(trustErrorMessage(caught, 'Could not load older activity.'));
    } finally {
      if (mounted.current) setLoadingMore(false);
    }
  };

  // --- Entry step details --------------------------------------------------

  const loadCommandDetails = useCallback(
    async (commandId: string) => {
      setCommandError(null);
      setCommandOlder(false);
      try {
        const parsed = parseTrustCommandDetails(await api.getTrustCommand(commandId));
        if (!mounted.current) return;
        if (!parsed) {
          setCommandError('The server sent command details the app could not read.');
          return;
        }
        setCommand(parsed);
      } catch (caught) {
        if (!mounted.current) return;
        setCommand(null);
        if (isTrustOlderServer(caught)) setCommandOlder(true);
        else setCommandError(trustErrorMessage(caught, 'Could not load the command details.'));
      }
    },
    [api],
  );

  const expandEntry = async (entry: TrustEntry) => {
    if (expandedId === entry.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(entry.id);
    setSteps([]);
    setStepsTotal(0);
    setStepsError(null);
    setStepsOlder(false);
    setCommand(null);
    setCommandError(null);
    setCommandOlder(false);
    setStepsLoading(true);
    try {
      const parsed = parseTrustStepPage(await api.getTrustEntrySteps(entry.id, 0));
      if (!mounted.current) return;
      setSteps(parsed.steps);
      setStepsTotal(parsed.total);
      const firstCommand = parsed.steps.find((step) => step.command?.id);
      if (firstCommand?.command?.id) void loadCommandDetails(firstCommand.command.id);
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) setStepsOlder(true);
      else setStepsError(trustErrorMessage(caught, 'Could not load the steps of this entry.'));
    } finally {
      if (mounted.current) setStepsLoading(false);
    }
  };

  const loadMoreSteps = async () => {
    if (!expandedId || stepsMoreLoading || !hasMoreSteps(steps.length, stepsTotal)) return;
    setStepsMoreLoading(true);
    try {
      const parsed = parseTrustStepPage(await api.getTrustEntrySteps(expandedId, steps.length));
      if (!mounted.current) return;
      setSteps((current) => [...current, ...parsed.steps]);
      setStepsTotal(parsed.total);
      const commandStep = parsed.steps.find((step) => step.command?.id);
      if (commandStep?.command?.id && !command) void loadCommandDetails(commandStep.command.id);
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) setStepsOlder(true);
      else setStepsError(trustErrorMessage(caught, 'Could not load more steps.'));
    } finally {
      if (mounted.current) setStepsMoreLoading(false);
    }
  };

  // --- Prepared work -------------------------------------------------------

  const loadPrepared = useCallback(
    async (id: string, quiet = false) => {
      if (!quiet) {
        setPreparedLoading(true);
        setPrepared(null);
      }
      setPreparedError(null);
      setPreparedOlder(false);
      try {
        const parsed = parsePreparedIssue(await api.getPrepared(id));
        if (!mounted.current) return;
        if (!parsed) {
          setPreparedError('The server sent prepared work the app could not read.');
          return;
        }
        setPrepared(parsed);
      } catch (caught) {
        if (!mounted.current) return;
        setPrepared(null);
        if (isTrustOlderServer(caught)) setPreparedOlder(true);
        else setPreparedError(trustErrorMessage(caught, 'Could not load this prepared work.'));
      } finally {
        if (mounted.current) setPreparedLoading(false);
      }
    },
    [api],
  );

  const openPrepared = (id: string) => {
    setPreparedId(id);
    void loadPrepared(id);
  };

  // --- Spending limits -----------------------------------------------------

  const applyLimit = async (field: LimitFieldType, value: number | null) => {
    if (limitBusy) return;
    setLimitBusy(field);
    setFieldErrors((current) => ({ ...current, [field]: null }));
    try {
      await api.setTrustLimit(limitBody(field, value));
      if (!mounted.current) return;
      toast(value === null ? 'The spending limit is removed.' : 'The spending limit is saved.');
      await loadTrust();
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) setOlder(true);
      else {
        const message = trustErrorMessage(caught, 'Could not save the spending limit.');
        setFieldErrors((current) => ({ ...current, [field]: message }));
        toast(message);
      }
    } finally {
      if (mounted.current) setLimitBusy(null);
    }
  };

  const saveLimit = (field: LimitFieldType) => {
    if (limitBusy) return;
    const checked = validateLimit(drafts[field], field);
    if (!checked.ok) {
      setFieldErrors((current) => ({ ...current, [field]: checked.error }));
      return;
    }
    const next = field === 'preparationUsd' && checked.value === null ? null : checked.value;
    const current = limitsFromView(view)[field];
    if (field === 'preparationUsd' && next === null) {
      setFieldErrors((currentErrors) => ({
        ...currentErrors,
        preparationUsd: 'Enter a monthly preparation limit.',
      }));
      return;
    }
    if (next === current) {
      setFieldErrors((currentErrors) => ({ ...currentErrors, [field]: null }));
      return;
    }
    setFieldErrors((currentErrors) => ({ ...currentErrors, [field]: null }));
    if (limitNeedsConfirm(current, next, field)) {
      const removing = next === null;
      const raising = !removing && current !== null;
      alert(
        removing ? 'Remove this spending limit?' : 'Raise this spending limit?',
        limitChangeBody(removing ? 'remove' : raising ? 'raise' : 'set'),
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: removing ? 'Remove limit' : 'Raise limit',
            style: 'destructive',
            onPress: () => void applyLimit(field, next),
          },
        ],
      );
      return;
    }
    void applyLimit(field, next);
  };

  const clearLimit = (field: LimitFieldType) => {
    if (field === 'preparationUsd') return;
    setDrafts((current) => ({ ...current, [field]: '' }));
    const current = limitsFromView(view)[field];
    if (current === null) return;
    alert(
      'Remove this spending limit?',
      limitChangeBody('remove'),
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove limit',
          style: 'destructive',
          onPress: () => void applyLimit(field, null),
        },
      ],
    );
  };

  // --- Export CSV ----------------------------------------------------------

  const exportCsv = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    setExportNote(null);
    try {
      const { text, filename } = await api.getTrustExport();
      const headerName = csvHeaderFilename(filename);
      const name = headerName && headerName.startsWith('my-agent-') ? headerName : safeCsvFilename();
      const file = new File(Paths.cache, name);
      await file.write(text);
      const available = await Sharing.isAvailableAsync().catch(() => false);
      if (!available) {
        setExportNote(`Saved ${name} in the app cache. Sharing is not available on this phone.`);
        return;
      }
      await Sharing.shareAsync(file.uri, {
        mimeType: 'text/csv',
        dialogTitle: name,
        UTI: 'public.comma-separated-values-text',
      });
      if (mounted.current) setExportNote('The activity CSV is ready to share.');
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) setExportNote(trustErrorMessage(caught, ''));
      else setExportNote(trustErrorMessage(caught, 'Could not export the activity log.'));
    } finally {
      if (mounted.current) setExportBusy(false);
    }
  };

  // --- Traces --------------------------------------------------------------

  const openTraces = () => {
    setSegment('traces');
    if (traces === null && !tracesLoading) void loadTraces();
  };

  const selectTrace = async (id: string) => {
    if (traceId === id) {
      setTraceId(null);
      setTurnTrace(null);
      return;
    }
    setTraceId(id);
    setTurnTrace(null);
    setTraceError(null);
    setTraceOlder(false);
    setTraceLoading(true);
    try {
      const parsed = parseTurnTrace(await api.getTurnTrace(id));
      if (!mounted.current) return;
      if (!parsed) {
        setTraceError('The server sent a trace the app could not read.');
        return;
      }
      setTurnTrace(parsed);
    } catch (caught) {
      if (!mounted.current) return;
      if (isTrustOlderServer(caught)) setTraceOlder(true);
      else setTraceError(trustErrorMessage(caught, 'Could not load this trace.'));
    } finally {
      if (mounted.current) setTraceLoading(false);
    }
  };

  const header = <ScreenHeader title="Activity & trust" onBack={goBackSafe} />;

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        {header}
        <SkeletonRows rows={8} />
      </SafeAreaView>
    );
  }

  const limits = limitsFromView(view);
  const spendingLine = view ? trustSpendingLine(view) : '';

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      {header}
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void onRefresh()}
              tintColor={colors.inkMuted}
            />
          }
        >
          {older ? (
            <SectionNotice text="Update My Agent on your PC to see Activity & trust here." />
          ) : error && !view ? (
            <ErrorState message={error} onRetry={() => void loadTrust()} retryLabel="Try again" />
          ) : view ? (
            <>
              {/* ---------------- Spending limits ---------------- */}
              <View style={{ gap: spacing.sm }}>
                <Heading>Spending limits</Heading>
                <Secondary>{spendingLine}</Secondary>
                {view.preparation ? (
                  <Caption>
                    Prepared work spent {formatLimitUsd(view.preparation.spentUsd)} {view.preparation.reached ? '· limit reached' : 'this month'}
                    {view.preparation.exhausted ? ' · budget used up' : ''}.
                  </Caption>
                ) : null}
                {view.limit?.reached ? (
                  <SectionNotice text="This month’s spending limit is reached. My Agent stops until you raise or remove it." />
                ) : null}
                {LIMIT_FIELDS.map(({ field, label, hint }) => (
                  <View
                    key={field}
                    style={{
                      gap: spacing.xs,
                      paddingTop: spacing.sm,
                      borderTopWidth: hairline,
                      borderColor: colors.line,
                    }}
                  >
                    <Caption>
                      {label}: {limits[field] === null ? 'No limit' : formatLimitUsd(limits[field])}
                    </Caption>
                    <Field
                      label={label}
                      value={drafts[field]}
                      onChangeText={(text) => {
                        setDrafts((current) => ({ ...current, [field]: text }));
                        setFieldErrors((current) => ({ ...current, [field]: null }));
                      }}
                      placeholder={field === 'preparationUsd' ? 'e.g. 5' : 'Blank for no limit'}
                      error={fieldErrors[field] ?? undefined}
                      keyboardType="decimal-pad"
                      autoCapitalize="none"
                      accessibilityLabel={`${label} in dollars`}
                    />
                    <Caption>{hint}</Caption>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      <Button
                        label="Save limit"
                        variant="outline"
                        fullWidth={false}
                        loading={limitBusy === field}
                        disabled={limitBusy !== null}
                        onPress={() => saveLimit(field)}
                        accessibilityHint={`Saves the ${label.toLowerCase()} after checks`}
                      />
                      {field !== 'preparationUsd' && limits[field] !== null ? (
                        <Button
                          label="Remove limit"
                          variant="outline"
                          fullWidth={false}
                          disabled={limitBusy !== null}
                          onPress={() => clearLimit(field)}
                          accessibilityHint={`Removes the ${label.toLowerCase()} after you confirm`}
                        />
                      ) : null}
                    </View>
                  </View>
                ))}
              </View>

              {/* ---------------- Export CSV ---------------- */}
              <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                <Heading>Export</Heading>
                <Secondary>
                  Save a CSV copy of the activity log and share it from this phone.
                </Secondary>
                <View style={{ flexDirection: 'row' }}>
                  <Button
                    label="Export CSV"
                    variant="outline"
                    fullWidth={false}
                    loading={exportBusy}
                    disabled={exportBusy}
                    onPress={() => void exportCsv()}
                    accessibilityHint="Downloads the activity CSV and opens the share sheet"
                  />
                </View>
                {exportNote ? <Caption>{exportNote}</Caption> : null}
              </View>

              {/* ---------------- Segments ---------------- */}
              <View style={{ flexDirection: 'row', gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                <ChoiceChip
                  label="Activity"
                  selected={segment === 'activity'}
                  onPress={() => setSegment('activity')}
                />
                <ChoiceChip
                  label="Traces"
                  selected={segment === 'traces'}
                  onPress={openTraces}
                />
              </View>

              {segment === 'activity' ? (
                <View style={{ gap: spacing.sm }}>
                  <Heading>Activity</Heading>
                  {entries.length === 0 ? (
                    <Secondary>No activity yet.</Secondary>
                  ) : (
                    entries.map((entry) => {
                      const open = expandedId === entry.id;
                      return (
                        <View
                          key={entry.id}
                          style={{
                            borderWidth: hairline,
                            borderColor: colors.line,
                            borderRadius: radii.card,
                          }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded: open }}
                            accessibilityLabel={`${entry.title}. ${trustSourceLabel(entry.source)}. ${entry.actions.length} actions. ${open ? 'Hide' : 'Show'} steps.`}
                            onPress={() => void expandEntry(entry)}
                            style={{
                              minHeight: touchTarget,
                              padding: spacing.md,
                              gap: spacing.xs,
                            }}
                          >
                            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                              <Text style={{ ...typeScale.message, color: colors.ink, flex: 1, fontFamily: fonts.medium }}>
                                {renameEngineText(entry.title)}
                              </Text>
                              {entry.costUsd !== null ? (
                                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                                  {formatLimitUsd(entry.costUsd)}
                                </Text>
                              ) : null}
                            </View>
                            <Caption>
                              {[trustSourceLabel(entry.source), entry.channel, formatRelative(entry.at)]
                                .filter(Boolean)
                                .join(' · ')}
                            </Caption>
                            {entry.error ? (
                              <Text style={{ ...typeScale.secondary, color: colors.error }}>
                                {isolateBidi(entry.error)}
                              </Text>
                            ) : null}
                            {entry.actions.length > 0 ? (
                              <View style={{ gap: 2 }}>
                                {entry.actions.map((action, index) => (
                                  <View key={`${index}:${action.label}`} style={{ gap: 1 }}>
                                    <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                                      {actionText(action)}
                                    </Text>
                                    {action.because ? (
                                      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                                        {becauseText(action.because)}
                                      </Text>
                                    ) : null}
                                  </View>
                                ))}
                              </View>
                            ) : null}
                            {entry.models.length > 0 ? (
                              <Caption>
                                {entry.models
                                  .map((model) => `${model.model ?? model.provider ?? 'Model'}${model.billing === 'plan' ? ' (plan)' : ''}`)
                                  .join(', ')}
                              </Caption>
                            ) : null}
                          </Pressable>

                          {entry.messageId ? (
                            <View style={{ paddingHorizontal: spacing.md, paddingBottom: spacing.sm, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                              <Button
                                label="Open message"
                                variant="ghost"
                                fullWidth={false}
                                onPress={() => router.push({ pathname: '/message', params: { id: entry.messageId ?? '' } })}
                              />
                              {entry.preparedId ? (
                                <Button
                                  label="Prepared work"
                                  variant="ghost"
                                  fullWidth={false}
                                  onPress={() => openPrepared(entry.preparedId ?? '')}
                                />
                              ) : null}
                            </View>
                          ) : entry.preparedId ? (
                            <View style={{ paddingHorizontal: spacing.md, paddingBottom: spacing.sm, flexDirection: 'row' }}>
                              <Button
                                label="Prepared work"
                                variant="ghost"
                                fullWidth={false}
                                onPress={() => openPrepared(entry.preparedId ?? '')}
                              />
                            </View>
                          ) : null}

                          {open ? (
                            <View
                              style={{
                                gap: spacing.sm,
                                padding: spacing.md,
                                paddingTop: spacing.sm,
                                borderTopWidth: hairline,
                                borderColor: colors.line,
                              }}
                            >
                              {stepsLoading ? (
                                <Caption>Loading steps…</Caption>
                              ) : stepsOlder ? (
                                <SectionNotice text="Update My Agent on your PC to see step details." />
                              ) : stepsError ? (
                                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                                  {stepsError}
                                </Text>
                              ) : steps.length === 0 ? (
                                <Caption>No steps were recorded for this entry.</Caption>
                              ) : (
                                steps.map((step, index) => (
                                  <View key={`${step.at}:${index}`} style={{ gap: 2 }}>
                                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                                      {stepKindLabel(step.kind)}
                                      {' · '}
                                      {step.title}
                                      {step.failed ? ' (failed)' : ''}
                                    </Text>
                                    {step.detail ? (
                                      <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                                        {step.detail}
                                      </Text>
                                    ) : null}
                                    {step.because ? (
                                      <Caption>{becauseText(step.because)}</Caption>
                                    ) : null}
                                    {step.command ? (
                                      <View
                                        style={{
                                          borderWidth: hairline,
                                          borderColor: colors.line,
                                          borderRadius: radii.card,
                                          padding: spacing.sm,
                                          gap: 4,
                                        }}
                                      >
                                        <Text selectable style={{ ...typeScale.secondary, color: colors.ink, fontFamily: fonts.medium }}>
                                          {isolateBidi(step.command.command)}
                                        </Text>
                                        <Caption>{commandStateLabel(step.command.state)}</Caption>
                                        {step.command.output ? (
                                          <Text selectable style={{ ...typeScale.caption, color: colors.inkMuted }}>
                                            {step.command.output.slice(0, 2000)}
                                          </Text>
                                        ) : null}
                                      </View>
                                    ) : null}
                                    {step.costUsd !== undefined ? (
                                      <Caption>{formatLimitUsd(step.costUsd)}</Caption>
                                    ) : null}
                                  </View>
                                ))
                              )}
                              {!stepsLoading && !stepsOlder && !stepsError && hasMoreSteps(steps.length, stepsTotal) ? (
                                <View style={{ flexDirection: 'row' }}>
                                  <Button
                                    label="Load more steps"
                                    variant="outline"
                                    fullWidth={false}
                                    loading={stepsMoreLoading}
                                    disabled={stepsMoreLoading}
                                    onPress={() => void loadMoreSteps()}
                                    accessibilityHint="Loads the next page of steps for this entry"
                                  />
                                </View>
                              ) : null}
                              {commandOlder ? (
                                <SectionNotice text="Update My Agent on your PC to see command details." />
                              ) : commandError ? (
                                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                                  {commandError}
                                </Text>
                              ) : command ? (
                                <View style={{ gap: 4, paddingTop: spacing.sm, borderTopWidth: hairline, borderColor: colors.line }}>
                                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                                    Workspace command
                                  </Text>
                                  <Text selectable style={{ ...typeScale.secondary, color: colors.ink }}>
                                    {isolateBidi(command.command)}
                                  </Text>
                                  <Caption>{commandExitText(command)}</Caption>
                                  {command.output ? (
                                    <Text selectable style={{ ...typeScale.caption, color: colors.inkMuted }}>
                                      {renameEngineText(command.output.slice(0, 4000))}
                                    </Text>
                                  ) : (
                                    <Caption>No output.</Caption>
                                  )}
                                </View>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      );
                    })
                  )}
                  {nextCursor ? (
                    <View style={{ flexDirection: 'row' }}>
                      <Button
                        label="Load more activity"
                        variant="outline"
                        fullWidth={false}
                        loading={loadingMore}
                        disabled={loadingMore}
                        onPress={() => void loadMoreEntries()}
                        accessibilityHint="Loads older activity entries"
                      />
                    </View>
                  ) : null}
                </View>
              ) : (
                <View style={{ gap: spacing.sm }}>
                  <Heading>Recent traces</Heading>
                  {tracesLoading && traces === null ? (
                    <Caption>Loading traces…</Caption>
                  ) : tracesOlder ? (
                    <SectionNotice text="Update My Agent on your PC to see turn traces." />
                  ) : tracesError ? (
                    <ErrorState message={tracesError} onRetry={() => void loadTraces()} retryLabel="Try again" />
                  ) : traces && traces.length === 0 ? (
                    <Secondary>No traces yet.</Secondary>
                  ) : (
                    (traces ?? []).map((turn) => {
                      const selected = traceId === turn.id;
                      return (
                        <View
                          key={turn.id}
                          style={{
                            borderWidth: hairline,
                            borderColor: colors.line,
                            borderRadius: radii.card,
                          }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded: selected }}
                            accessibilityLabel={`${turn.status} trace from ${turn.source}. ${selected ? 'Hide' : 'Open'} trace.`}
                            onPress={() => void selectTrace(turn.id)}
                            style={{ minHeight: touchTarget, padding: spacing.md, gap: 2 }}
                          >
                            <Text numberOfLines={2} style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                              {renameEngineText(turn.prompt) || 'No prompt'}
                            </Text>
                            <Caption>
                              {[traceStatusLabel(turn.status), turn.source, formatRelative(turn.startedAt || turn.createdAt)]
                                .filter(Boolean)
                                .join(' · ')}
                            </Caption>
                          </Pressable>
                          {selected ? (
                            <View style={{ gap: spacing.sm, padding: spacing.md, paddingTop: 0 }}>
                              {traceLoading ? (
                                <Caption>Loading trace…</Caption>
                              ) : traceOlder ? (
                                <SectionNotice text="Update My Agent on your PC to see this trace." />
                              ) : traceError ? (
                                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                                  {traceError}
                                </Text>
                              ) : turnTrace ? (
                                <>
                                  <View style={{ gap: 2 }}>
                                    <Caption>Status</Caption>
                                    <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                                      {traceStatusLabel(turnTrace.turn.status)}
                                      {traceDuration(turnTrace.turn.startedAt, turnTrace.turn.finishedAt) ? ` · ${traceDuration(turnTrace.turn.startedAt, turnTrace.turn.finishedAt)}` : ''}
                                    </Text>
                                    {turnTrace.turn.prompt ? (
                                      <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                                        Prompt: {isolateBidi(turnTrace.turn.prompt)}
                                      </Text>
                                    ) : null}
                                  </View>
                                  <View style={{ gap: 2 }}>
                                    <Caption>Model calls ({turnTrace.calls.length})</Caption>
                                    {turnTrace.calls.length === 0 ? (
                                      <Caption>No model calls were recorded.</Caption>
                                    ) : (
                                      turnTrace.calls.map((call, index) => (
                                        <View key={call.id || `${index}`} style={{ gap: 1 }}>
                                          <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                                            {traceCallSummary(call)}
                                          </Text>
                                          <Caption>
                                            {[
                                              traceDuration(call.startedAt, call.endedAt),
                                              call.tools.length > 0 ? `tools: ${call.tools.map((tool) => tool.name).join(', ')}` : '',
                                              call.stopReason,
                                              call.error ? `error: ${call.error}` : '',
                                            ]
                                              .filter(Boolean)
                                              .join(' · ')}
                                          </Caption>
                                        </View>
                                      ))
                                    )}
                                  </View>
                                  <View style={{ gap: 2 }}>
                                    <Caption>Steps ({turnTrace.steps.length})</Caption>
                                    {turnTrace.steps.length === 0 ? (
                                      <Caption>No steps were recorded.</Caption>
                                    ) : (
                                      turnTrace.steps.map((step, index) => (
                                        <View key={step.id || `${index}`} style={{ gap: 1 }}>
                                          <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                                            {step.summary || step.type}
                                          </Text>
                                          {step.detail ? (
                                            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                                              {step.detail}
                                            </Text>
                                          ) : null}
                                        </View>
                                      ))
                                    )}
                                  </View>
                                </>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      );
                    })
                  )}
                </View>
              )}

              {/* ---------------- Prepared work ---------------- */}
              {preparedId ? (
                <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                  <Heading>Prepared work</Heading>
                  {preparedLoading ? (
                    <Caption>Loading prepared work…</Caption>
                  ) : preparedOlder ? (
                    <SectionNotice text="Update My Agent on your PC to see prepared work." />
                  ) : preparedError ? (
                    <ErrorState
                      message={preparedError}
                      onRetry={() => void loadPrepared(preparedId)}
                      retryLabel="Try again"
                    />
                  ) : prepared ? (
                    <View style={{ gap: spacing.sm }}>
                      <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                        {renameEngineText(prepared.title)}
                      </Text>
                      <Caption>
                        {[preparedStateLabel(prepared.state), prepared.updatedAt ? formatRelative(prepared.updatedAt) : '']
                          .filter(Boolean)
                          .join(' · ')}
                      </Caption>
                      {prepared.summary ? (
                        <Secondary>{renameEngineText(prepared.summary)}</Secondary>
                      ) : null}
                      {prepared.draft ? (
                        <Text selectable style={{ ...typeScale.secondary, color: colors.ink }}>
                          {renameEngineText(prepared.draft)}
                        </Text>
                      ) : null}
                      {prepared.unknowns.length > 0 ? (
                        <View style={{ gap: 2 }}>
                          <Caption>Needs checking</Caption>
                          {prepared.unknowns.map((unknown, index) => (
                            <Text key={`${index}:${unknown}`} style={{ ...typeScale.secondary, color: colors.ink }}>
                              {renameEngineText(unknown)}
                            </Text>
                          ))}
                        </View>
                      ) : null}
                      {prepared.sources.length > 0 ? (
                        <View style={{ gap: 2 }}>
                          <Caption>Sources</Caption>
                          {prepared.sources.map((source) => (
                            <Text
                              key={`${source.sourceId}:${source.id}`}
                              style={{ ...typeScale.secondary, color: colors.inkMuted }}
                            >
                              {source.label}
                            </Text>
                          ))}
                        </View>
                      ) : null}
                      <View style={{ flexDirection: 'row' }}>
                        <Button
                          label="Open prepared work"
                          variant="outline"
                          fullWidth={false}
                          onPress={() => router.push({ pathname: '/prepared/[id]', params: { id: prepared.id } })}
                          accessibilityHint="Opens the full prepared work screen"
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function TrustScreen() {
  return (
    <RequireSession>
      <TrustContent />
    </RequireSession>
  );
}


