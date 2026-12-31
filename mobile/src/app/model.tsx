import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  Caption,
  ChoiceChip,
  EmptyState,
  ErrorState,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  SkeletonRows,
  goBackSafe,
  openServerLink,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type { ModelChoice, ModelConnection, ModelsResponse, ModelSelection } from '../api/types';
import { defaultEffort } from '../api/client';
import { alert } from '../lib/alert';
import { formatModelPrice } from '../lib/format';
import { titleCase } from '../lib/format';
import { ModelPicker } from '../components/ModelPicker';
import { ConnectOpenRouterButton, MediaModelChooserSheet, MediaModelRow, useMediaModels } from '../components/MediaModels';
import { ChevronRight } from 'lucide-react-native';
import type { MediaKind } from '../lib/make';
import { bulkModelReport, bulkModelSentence, chatsNeedingModel, sameModelSelection } from '../lib/chat-avatar';

const methodLabels: Record<string, string> = {
  api_key: 'API key',
  subscription: 'Subscription',
  oauth: 'Sign-in',
};

const effortLabels: Record<string, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

function findSelection(models: ModelsResponse, selection: ModelSelection | null) {
  if (!selection) return { connection: null as ModelConnection | null, model: null as ModelChoice | null };
  const connection = models.connections.find((item) => item.id === selection.connectionId) ?? null;
  const model = connection?.models.find((item) => item.id === selection.modelId) ?? null;
  return { connection, model };
}

function modelPricingAvailable(choice: ModelChoice): boolean {
  return Boolean(choice.pricing || choice.ownerPricing);
}

function ModelScreen() {
  const { colors } = useTheme();
  const { api, online, refreshNow, refreshTick, bots, updateChatBot } = useApp();
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [oauthStarting, setOauthStarting] = useState(false);
  const [attempt, setAttempt] = useState<string | null>(null);
  const [chatPicker, setChatPicker] = useState(false);
  const [mediaKind, setMediaKind] = useState<MediaKind | null>(null);
  const media = useMediaModels();
  const modelListRef = useRef<any>(null);
  const chosenCardY = useRef(0);
  const scrollToChosenModel = () => {
    const chosen = modelListRef.current;
    const responder = chosen?.getScrollResponder?.() as { scrollTo?: (options: { y: number; animated: boolean }) => void } | undefined;
    if (responder?.scrollTo) {
      responder.scrollTo({ y: Math.max(0, chosenCardY.current - 16), animated: true });
      return;
    }
    chosen?.scrollToLocation?.({ sectionIndex: 0, itemIndex: 0, animated: true });
  };
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptRef = useRef<string | null>(null);
  const mounted = useRef(true);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      mounted.current = false;
      stopPolling();
      const pendingAttempt = attemptRef.current;
      if (pendingAttempt) {
        attemptRef.current = null;
        void api.cancelOAuth(pendingAttempt).catch(() => undefined);
      }
    },
    [api, stopPolling],
  );

  const load = useCallback(async () => {
    try {
      const response = await api.getModels();
      setModels(response);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load models.');
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const startPolling = useCallback(
    (current: string) => {
      stopPolling();
      pollTimer.current = setInterval(async () => {
        if (attemptRef.current !== current) return;
        try {
          const status = await api.oauthStatus(current);
          if (attemptRef.current !== current || !mounted.current) return;
          if (status.status === 'finished') {
            stopPolling();
            attemptRef.current = null;
            setAttempt(null);
            await load();
            void refreshNow();
          } else if (status.status === 'failed') {
            stopPolling();
            attemptRef.current = null;
            setAttempt(null);
            alert('Sign-in did not finish', status.error || 'Try again, or finish the sign-in in My Agent on your PC.');
          }
        } catch (caught) {
          if (attemptRef.current !== current || !mounted.current) return;
          stopPolling();
          attemptRef.current = null;
          setAttempt(null);
          alert('Sign-in stopped', caught instanceof Error ? caught.message : 'Start the sign-in again.');
        }
      }, 2000);
    },
    [api, load, refreshNow, stopPolling],
  );

  const startOAuth = async () => {
    if (oauthStarting || attempt) return;
    setOauthStarting(true);
    try {
      const response = await api.startOAuth('openrouter');
      if (!mounted.current) {
        void api.cancelOAuth(response.attempt).catch(() => undefined);
        return;
      }
      attemptRef.current = response.attempt;
      setAttempt(response.attempt);
      const opened = await openServerLink(response.url);
      if (!opened) {
        stopPolling();
        attemptRef.current = null;
        setAttempt(null);
        void api.cancelOAuth(response.attempt).catch(() => undefined);
        return;
      }
      if (attemptRef.current === response.attempt) startPolling(response.attempt);
    } catch (caught) {
      alert('Could not start OpenRouter sign-in', caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      if (mounted.current) setOauthStarting(false);
    }
  };

  const cancelOAuth = async () => {
    const current = attemptRef.current;
    stopPolling();
    attemptRef.current = null;
    setAttempt(null);
    if (current) {
      try {
        await api.cancelOAuth(current);
      } catch {
        // The attempt may already have ended on the server.
      }
    }
  };

  const choose = async (selection: ModelSelection) => {
    const key = `${selection.connectionId}:${selection.modelId}:${selection.effort}`;
    if (savingKey) return;
    setSavingKey(key);
    try {
      await api.selectModel(selection);
      await load();
      void refreshNow();
    } catch (caught) {
      alert('Could not change the model', caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      if (mounted.current) setSavingKey(null);
    }
  };

  const selected = useMemo(
    () => findSelection(models ?? { connections: [], selection: null, routes: {}, backups: [], light: null }, models?.selection ?? null),
    [models],
  );
  const alternative = useMemo(() => (models?.selectionAlternative ? findSelection(models, models.selectionAlternative) : null), [models]);

  const runUseInAll = async (selection: ModelSelection) => {
    if (bulkRunning) return;
    setBulkRunning(true);
    const outcomes: Array<{ bot: (typeof bots)[number]; changed?: boolean; error?: string }> = [];
    for (const bot of bots) {
      if (sameModelSelection(bot.model, selection)) {
        outcomes.push({ bot, changed: false });
        continue;
      }
      try {
        const updated = await updateChatBot(bot.id, { model: selection });
        outcomes.push({ bot: { ...bot, ...updated }, changed: true });
      } catch (caught) {
        outcomes.push({ bot, error: caught instanceof Error ? caught.message : 'The change failed.' });
      }
    }
    setBulkRunning(false);
    const report = bulkModelReport(bots, selection, outcomes);
    alert('Use in all chats', bulkModelSentence(bots.length, report));
    void refreshNow();
  };

  const useInAllChats = () => {
    if (!models?.selection || savingKey || bulkRunning) return;
    const selection = models.selection;
    const count = bots.length;
    if (count === 0) {
      alert('Use in all chats', 'There are no other chats yet.');
      return;
    }
    const modelName = selected.model?.name ?? selection.modelId;
    const toChange = chatsNeedingModel(bots, selection).length;
    alert(
      'Use in all chats',
      `Use ${modelName} in ${count} ${count === 1 ? 'chat' : 'chats'}?` +
        (toChange < count ? ` ${toChange} will change; others already use it.` : ''),
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Use in all', onPress: () => void runUseInAll(selection) },
      ],
    );
  };

  const header = (
    <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm }}>
      <Secondary>The model that answers you and does your work. Pick the model and how hard it should think.</Secondary>
    </View>
  );

  if (models === null && !error) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        <ScreenHeader title="Models" onBack={goBackSafe} />
        {header}
        <SkeletonRows rows={6} />
      </SafeAreaView>
    );
  }

  if (models === null) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        <ScreenHeader title="Models" onBack={goBackSafe} />
        <ErrorState message={error ?? 'Could not load models.'} onRetry={() => void load()} />
      </SafeAreaView>
    );
  }

  const oauthConnections = models.connections.filter((connection) => connection.provider === 'openrouter' && connection.status !== 'connected');
  const reconnectConnections = models.connections.filter(
    (connection) => connection.status === 'reconnect' && connection.provider !== 'openrouter',
  );

  const listHeader = (
    <View style={{ gap: spacing.lg }}>
      {header}

      {models.selectionIssue ? (
        <View style={{ marginHorizontal: spacing.lg, padding: spacing.md, borderRadius: radii.card, backgroundColor: colors.attentionSurface, gap: spacing.sm }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.attention }}>The chosen model has a problem</Text>
          <Text style={{ ...typeScale.message, color: colors.ink }}>{models.selectionIssue.reason}</Text>
        </View>
      ) : null}

      {models.selectionChecking ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg }}>
          <ActivityIndicator color={colors.accent} />
          <Caption>Checking the chosen model…</Caption>
        </View>
      ) : null}

      {models.selectionAlternative ? (
        <View style={{ marginHorizontal: spacing.lg, gap: spacing.sm }}>
          <Button
            label={
              alternative?.model ? `Use ${alternative.model.name} instead` : 'Use the suggested model'
            }
            variant="outline"
            fullWidth={false}
            loading={savingKey === `${models.selectionAlternative.connectionId}:${models.selectionAlternative.modelId}:${models.selectionAlternative.effort}`}
            onPress={() => void choose(models.selectionAlternative as ModelSelection)}
          />
        </View>
      ) : null}

      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm }}>
        {models.selection && selected.model ? (
          <View
            onLayout={(event) => {
              chosenCardY.current = event.nativeEvent.layout.y;
            }}
            style={{ borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, backgroundColor: colors.surface, padding: spacing.lg, gap: spacing.xs }}
          >
            <Caption>Chosen model</Caption>
            <Text style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}>{selected.model.name}</Text>
            <Secondary>
              {[selected.connection?.label, selected.model.ownerPricing === 'free' ? 'Free' : formatModelPrice(selected.model)]
                .filter(Boolean)
                .join(' · ')}
            </Secondary>
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted, marginTop: spacing.xs }}>
              Used by the main chat. Other chats keep their own model.
            </Text>
            <View style={{ marginTop: spacing.sm, alignSelf: 'flex-start' }}>
              <Button
                label="Use in all chats"
                variant="outline"
                fullWidth={false}
                loading={bulkRunning}
                disabled={Boolean(savingKey) || bulkRunning}
                onPress={useInAllChats}
              />
            </View>
            {selected.model.efforts.length > 0 ? (
              <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>How hard it thinks</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {selected.model.efforts.map((effort) => (
                    <ChoiceChip
                      key={effort}
                      label={effortLabels[effort] ?? titleCase(effort)}
                      selected={models.selection?.effort === effort}
                      onPress={() => {
                        if (!models.selection || models.selection.effort === effort) return;
                        void choose({ ...models.selection, effort });
                      }}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        ) : (
          <View style={{ borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, backgroundColor: colors.attentionSurface, padding: spacing.lg, gap: spacing.xs }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.attention }}>No model is chosen</Text>
            <Text style={{ ...typeScale.message, color: colors.ink }}>
              Pick a model below so My Agent can answer and do work.
            </Text>
          </View>
        )}
      </View>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
    </View>
  );

  const listFooter = (
    <View style={{ gap: spacing.lg, paddingTop: spacing.lg }}>
      {reconnectConnections.length > 0 ? (
        <View style={{ marginHorizontal: spacing.lg, padding: spacing.md, borderRadius: radii.card, backgroundColor: colors.attentionSurface, gap: 4 }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.attention }}>Some connections need you</Text>
          <Text style={{ ...typeScale.secondary, color: colors.ink }}>
            {reconnectConnections.map((connection) => connection.label).join(', ')}{' '}
            need sign-in again. Do that in My Agent on your PC, then refresh.
          </Text>
        </View>
      ) : null}

      {models.backups.length > 0 || models.light ? (
        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm }}>
          <Heading>Fallbacks</Heading>
          <Secondary>Used when the chosen model is unavailable or for small background jobs.</Secondary>
          {models.backups.map((backup) => {
            const found = findSelection(models, backup);
            return (
              <Text key={`${backup.connectionId}:${backup.modelId}`} style={{ ...typeScale.secondary, color: colors.ink }}>
                Backup: {found.model?.name ?? backup.modelId}
                {found.connection ? ` · ${found.connection.label}` : ''} · {effortLabels[backup.effort] ?? backup.effort}
              </Text>
            );
          })}
          {models.light ? (
            <Text style={{ ...typeScale.secondary, color: colors.ink }}>
              Small jobs: {findSelection(models, models.light).model?.name ?? models.light.modelId}
            </Text>
          ) : null}
        </View>
      ) : null}

      {oauthConnections.length > 0 && !attempt ? (
        <Caption style={{ paddingHorizontal: spacing.lg }}>
          OpenRouter sign-in opens in your browser. Come back here when you are done; the screen updates by itself.
        </Caption>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Models" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ModelPicker
          listRef={modelListRef}
          models={models}
          selected={models.selection}
          savingKey={savingKey}
          disabled={Boolean(savingKey) || bulkRunning}
          onSelect={(selection) => void choose(selection)}
          listHeader={
            <View style={{ gap: spacing.lg }}>
              <View style={{ marginHorizontal: spacing.lg, borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, backgroundColor: colors.surface, paddingHorizontal: spacing.md }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Chat. ${selected.model?.name ?? 'No model chosen'}${selected.model ? `. ${selected.model.ownerPricing === 'free' ? 'Free' : formatModelPrice(selected.model)}` : ''}`}
                  accessibilityHint="Scrolls to the chosen model card"
                  onPress={scrollToChosenModel}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56, paddingVertical: spacing.sm, opacity: pressed ? 0.7 : 1 })}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>Chat</Text>
                    <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {selected.model
                        ? `${selected.model.name} · ${selected.model.ownerPricing === 'free' ? 'Free' : formatModelPrice(selected.model)}`
                        : 'Choose a model'}
                    </Text>
                  </View>
                  <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
                </Pressable>
                <View style={{ height: hairline, backgroundColor: colors.line }} />
                <MediaModelRow kind="picture" state={media} onPress={() => setMediaKind('picture')} />
                <View style={{ height: hairline, backgroundColor: colors.line }} />
                <MediaModelRow kind="video" state={media} onPress={() => setMediaKind('video')} />
              </View>
              {!media.connected ? (
                <View style={{ marginHorizontal: spacing.lg }}>
                  <ConnectOpenRouterButton state={media} />
                </View>
              ) : null}
              {listHeader}
            </View>
          }
          listFooter={listFooter}
          renderConnectionExtra={(connection) => {
            const connected = connection.status === 'connected';
            if (connection.provider !== 'openrouter' || connected) return null;
            return (
              <View style={{ paddingTop: spacing.sm, gap: spacing.sm }}>
                {attempt ? (
                  <>
                    <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                      <ActivityIndicator color={colors.accent} />
                      <Text style={{ ...typeScale.secondary, color: colors.ink, flex: 1 }}>
                        Waiting for you to finish in the browser…
                      </Text>
                    </View>
                    <Button label="Cancel sign-in" variant="outline" fullWidth={false} onPress={() => void cancelOAuth()} />
                  </>
                ) : (
                  <Button
                    label="Sign in with OpenRouter"
                    variant="outline"
                    fullWidth={false}
                    loading={oauthStarting}
                    onPress={() => void startOAuth()}
                    accessibilityHint="Opens OpenRouter in your browser to sign in"
                  />
                )}
              </View>
            );
          }}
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
      </KeyboardAvoider>
      <Modal visible={chatPicker} animationType="slide" onRequestClose={() => setChatPicker(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
          <ScreenHeader title="Chat model" onBack={() => setChatPicker(false)} />
          <ModelPicker
            models={models}
            selected={models.selection}
            savingKey={savingKey}
            disabled={Boolean(savingKey) || bulkRunning}
            onSelect={(selection) => {
              setChatPicker(false);
              void choose(selection);
            }}
            listHeader={null}
            listFooter={null}
          />
        </SafeAreaView>
      </Modal>
      <MediaModelChooserSheet
        visible={mediaKind !== null}
        kind={mediaKind ?? 'picture'}
        state={media}
        onClose={() => setMediaKind(null)}
      />
    </SafeAreaView>
  );
}

export default function ModelScreenRoute() {
  return (
    <RequireSession>
      <ModelScreen />
    </RequireSession>
  );
}
