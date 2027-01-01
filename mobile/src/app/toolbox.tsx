import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  ErrorState,
  Heading,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { alert } from '../lib/alert';
import {
  TOOLBOX_OLDER_SERVER_MESSAGE,
  formatAllowedDomains,
  formatToolLastUsed,
  isToolboxOlderServer,
  parseToolboxPrune,
  parseToolboxSettings,
  parseToolboxView,
  toolboxErrorMessage,
  toolboxKindLabel,
  toolboxSourceLine,
  toolboxStatusBadge,
  toolboxVersionLine,
  type ToolboxTool,
  type ToolboxView,
} from '../lib/toolbox-view';

function ToolboxContent() {
  const { colors } = useTheme();
  const { api, refreshTick } = useApp();
  const mounted = useRef(true);
  const [view, setView] = useState<ToolboxView | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingSwitch, setSavingSwitch] = useState(false);
  const [pruning, setPruning] = useState(false);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const raw = await api.getToolbox();
      const parsed = parseToolboxView(raw);
      if (!parsed) {
        setView(null);
        setError('Could not read the tools list from your PC.');
        return;
      }
      setView(parsed);
      setOlder(false);
    } catch (caught) {
      if (isToolboxOlderServer(caught)) {
        setOlder(true);
        setView(null);
        setError(null);
      } else {
        setError(toolboxErrorMessage(caught, 'Could not load the tools from your PC.'));
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const changeAskBeforeAdding = async (value: boolean) => {
    if (savingSwitch || !view) return;
    const previous = view.askBeforeAdding;
    setSavingSwitch(true);
    setNote(null);
    setView({ ...view, askBeforeAdding: value });
    try {
      const raw = await api.setToolboxAskBeforeAdding(value);
      const parsed = parseToolboxSettings(raw);
      if (mounted.current && parsed) setView((current) => (current ? { ...current, askBeforeAdding: parsed.askBeforeAdding } : current));
    } catch (caught) {
      if (mounted.current) {
        setView((current) => (current ? { ...current, askBeforeAdding: previous } : current));
        setNote(toolboxErrorMessage(caught, 'Could not change this setting.'));
      }
    } finally {
      if (mounted.current) setSavingSwitch(false);
    }
  };

  const approve = async (tool: ToolboxTool) => {
    if (busyId) return;
    setBusyId(tool.id);
    setNote(null);
    try {
      await api.approveToolboxTool(tool.id);
      if (mounted.current) setNote(`${tool.name} is approved.`);
      await load();
    } catch (caught) {
      if (mounted.current) setNote(toolboxErrorMessage(caught, 'Could not approve this tool.'));
    } finally {
      if (mounted.current) setBusyId(null);
    }
  };

  const remove = (tool: ToolboxTool) => {
    if (busyId) return;
    alert('Remove this tool?', `${tool.name} is removed from this PC. You can add it again later.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusyId(tool.id);
            setNote(null);
            try {
              await api.removeToolboxTool(tool.id);
              if (mounted.current) setNote(`${tool.name} is removed.`);
              await load();
            } catch (caught) {
              if (mounted.current) setNote(toolboxErrorMessage(caught, 'Could not remove this tool.'));
            } finally {
              if (mounted.current) setBusyId(null);
            }
          })();
        },
      },
    ]);
  };

  const askPrune = () => {
    if (pruning) return;
    alert(
      'Remove unused tools?',
      'Tools unused for 60 days or more are removed from this PC.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove unused',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setPruning(true);
              setNote(null);
              try {
                const raw = await api.pruneToolbox();
                const result = parseToolboxPrune(raw);
                if (mounted.current) {
                  setNote(
                    result.count === 0
                      ? 'No unused tools were removed.'
                      : `${result.count} unused ${result.count === 1 ? 'tool was' : 'tools were'} removed.`,
                  );
                }
                await load();
              } catch (caught) {
                if (mounted.current) setNote(toolboxErrorMessage(caught, 'Could not remove unused tools.'));
              } finally {
                if (mounted.current) setPruning(false);
              }
            })();
          },
        },
      ],
    );
  };

  const header = <ScreenHeader title="Tools it added" onBack={goBackSafe} />;

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'left', 'right', 'bottom']}
    >
      {header}
      {older ? (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
          <Secondary>{TOOLBOX_OLDER_SERVER_MESSAGE}</Secondary>
        </ScrollView>
      ) : loading ? (
        <View style={{ padding: spacing.lg }}>
          <Secondary>Loading tools…</Secondary>
        </View>
      ) : error && !view ? (
        <View style={{ padding: spacing.lg }}>
          <ErrorState message={error} onRetry={() => void load()} />
        </View>
      ) : view ? (
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load().finally(() => {
                  if (mounted.current) setRefreshing(false);
                });
              }}
              colors={[colors.accent]}
              tintColor={colors.accent}
            />
          }
        >
          <View
            style={{
              borderWidth: hairline,
              borderColor: colors.line,
              borderRadius: radii.card,
              backgroundColor: colors.surface,
              padding: spacing.md,
              gap: spacing.sm,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: spacing.md,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ ...typeScale.message, color: colors.ink }}>Ask me before adding</Text>
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  When off, My Agent adds free tools that pass the safety rules without asking.
                </Text>
              </View>
              <Switch
                accessibilityLabel="Ask me before adding"
                value={view.askBeforeAdding}
                disabled={savingSwitch}
                onValueChange={(value) => void changeAskBeforeAdding(value)}
                trackColor={{ false: colors.line, true: colors.surfaceSage }}
                thumbColor={view.askBeforeAdding ? colors.accent : colors.inkMuted}
              />
            </View>
          </View>

          {note ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.ink }}>
              {note}
            </Text>
          ) : null}

          {view.staleCount > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <Secondary>
                {view.staleCount} {view.staleCount === 1 ? 'tool is' : 'tools are'} unused for 60 days or more.
              </Secondary>
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label="Remove unused (60+ days)"
                  variant="outline"
                  fullWidth={false}
                  loading={pruning}
                  disabled={pruning}
                  onPress={askPrune}
                />
              </View>
            </View>
          ) : null}

          <View style={{ gap: spacing.sm }}>
            <Heading>Installed tools</Heading>
            {view.tools.length === 0 ? (
              <Secondary>
                No tools added yet. When My Agent needs a tool or skill for a task, it appears here.
              </Secondary>
            ) : (
              view.tools.map((tool) => {
                const badge = toolboxStatusBadge(tool.status);
                const needsAction = tool.status === 'pending_approval' || tool.status === 'paused_changed';
                return (
                  <View
                    key={tool.id}
                    style={{
                      borderWidth: hairline,
                      borderColor: colors.line,
                      borderRadius: radii.card,
                      backgroundColor: colors.surface,
                      padding: spacing.md,
                      gap: spacing.xs,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: spacing.sm,
                      }}
                    >
                      <Text style={{ ...typeScale.message, color: colors.ink, flex: 1 }}>
                        {tool.name}
                      </Text>
                      <Text
                        style={{
                          ...typeScale.caption,
                          color: colors.inkMuted,
                          borderWidth: hairline,
                          borderColor: colors.line,
                          borderRadius: radii.pill,
                          paddingHorizontal: spacing.sm,
                          paddingVertical: 2,
                        }}
                      >
                        {toolboxKindLabel(tool.kind)}
                      </Text>
                    </View>
                    <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                      {toolboxSourceLine(tool)}
                    </Text>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {toolboxVersionLine(tool)} · Last used: {formatToolLastUsed(tool.lastUsedAt)}
                    </Text>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      Allowed domains: {formatAllowedDomains(tool.allowedDomains)}
                    </Text>
                    <Text
                      style={{
                        ...typeScale.caption,
                        color: tool.status === 'active' ? colors.accent : colors.attention,
                      }}
                    >
                      {badge}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs }}>
                      {needsAction ? (
                        <Button
                          label="Approve"
                          variant="outline"
                          fullWidth={false}
                          loading={busyId === tool.id}
                          disabled={busyId !== null}
                          onPress={() => void approve(tool)}
                          accessibilityHint="Allows this tool to run again on your PC"
                        />
                      ) : null}
                      <Button
                        label="Remove"
                        variant="outline"
                        fullWidth={false}
                        disabled={busyId !== null || pruning}
                        onPress={() => remove(tool)}
                        accessibilityHint="Removes this tool from your PC"
                      />
                    </View>
                  </View>
                );
              })
            )}
          </View>
        </ScrollView>
      ) : null}
    </SafeAreaView>
  );
}

export default function ToolboxScreen() {
  return (
    <RequireSession>
      <ToolboxContent />
    </RequireSession>
  );
}
