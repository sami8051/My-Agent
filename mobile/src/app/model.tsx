import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  Caption,
  ChoiceChip,
  Divider,
  EmptyState,
  ErrorState,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  Sheet,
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
import {
  KEY_INPUT_PLACEHOLDER,
  buildBackupsBody,
  commonKeyProviders,
  buildRouteBody,
  confirmRemoveConnectionCopy,
  connectionStatusLabel,
  keyProviderLabels,
  keyProviders,
  modelsErrorMessage,
  openAIRegions,
  parseAzureModels,
  parsePricingDraft,
  pricingDraftFromChoice,
  routeLabel,
  validateEndpointInput,
  validateModelKeyInput,
  type EndpointProvider,
} from '../lib/models-manage';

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
  const [manageBusy, setManageBusy] = useState<string | null>(null);
  const [manageError, setManageError] = useState<string | null>(null);
  const [keySheet, setKeySheet] = useState(false);
  const [keyProvider, setKeyProvider] = useState('openai');
  const [showAllProviders, setShowAllProviders] = useState(false);
  const [keyValue, setKeyValue] = useState('');
  const [keyRegion, setKeyRegion] = useState('');
  const [keyWorkspace, setKeyWorkspace] = useState('');
  const [keyBedrockRegion, setKeyBedrockRegion] = useState('us-east-1');
  const [keyAccountId, setKeyAccountId] = useState('');
  const [keyGatewayId, setKeyGatewayId] = useState('');
  const [keyAzureUrl, setKeyAzureUrl] = useState('');
  const [keyAzureModel, setKeyAzureModel] = useState('');
  const [keyDeployment, setKeyDeployment] = useState('');
  const [azureModels, setAzureModels] = useState<Array<{ id: string; name: string }>>([]);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [endpointSheet, setEndpointSheet] = useState(false);
  const [endpointUrl, setEndpointUrl] = useState('');
  const [endpointKey, setEndpointKey] = useState('');
  const [endpointProvider, setEndpointProvider] = useState<EndpointProvider>('compatible');
  const [endpointError, setEndpointError] = useState<string | null>(null);
  const [endpointBusy, setEndpointBusy] = useState(false);
  const [pricingConnectionId, setPricingConnectionId] = useState<string | null>(null);
  const [pricingModelId, setPricingModelId] = useState<string | null>(null);
  const [pricingMode, setPricingMode] = useState<'default' | 'free' | 'custom'>('custom');
  const [pricingInput, setPricingInput] = useState('');
  const [pricingOutput, setPricingOutput] = useState('');
  const [pricingCacheRead, setPricingCacheRead] = useState('0');
  const [pricingCacheWrite, setPricingCacheWrite] = useState('0');
  const [pricingError, setPricingError] = useState<string | null>(null);
  const [pricingBusy, setPricingBusy] = useState(false);
  const [backupSheet, setBackupSheet] = useState(false);
  const [backupChoice, setBackupChoice] = useState<ModelSelection[]>([]);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [routeSheet, setRouteSheet] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeBusy, setRouteBusy] = useState(false);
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

  const applyModels = (response: ModelsResponse) => {
    setModels(response);
    setManageError(null);
  };

  const loadAzureModels = useCallback(async () => {
    try {
      setAzureModels(parseAzureModels(await api.getAzureModels()).models);
    } catch {
      setAzureModels([]);
    }
  }, [api]);

  const openKeySheet = () => {
    setKeyProvider('openai');
    setShowAllProviders(false);
    setKeyValue('');
    setKeyRegion('');
    setKeyWorkspace('');
    setKeyBedrockRegion('us-east-1');
    setKeyAccountId('');
    setKeyGatewayId('');
    setKeyAzureUrl('');
    setKeyAzureModel('');
    setKeyDeployment('');
    setKeyError(null);
    setKeySheet(true);
  };

  const chooseKeyProvider = (provider: string) => {
    setKeyProvider(provider);
    setKeyError(null);
    if (provider === 'azure') void loadAzureModels();
  };

  const closeKeySheet = () => {
    setKeyValue('');
    setKeyAzureUrl('');
    setKeyError(null);
    setKeySheet(false);
  };

  const submitKey = async () => {
    if (keyBusy) return;
    const input: {
      provider: string;
      key: string;
      region?: string;
      url?: string;
      model?: string;
      deployment?: string;
      accountId?: string;
      gatewayId?: string;
      workspaceId?: string;
    } = { provider: keyProvider, key: keyValue };
    if (keyProvider === 'openai') input.region = keyRegion.trim() || undefined;
    if (keyProvider === 'anthropic') input.workspaceId = keyWorkspace.trim() || undefined;
    if (keyProvider === 'amazon-bedrock') input.region = keyBedrockRegion.trim();
    if (keyProvider === 'cloudflare-workers-ai' || keyProvider === 'cloudflare-ai-gateway') {
      input.accountId = keyAccountId.trim();
      if (keyProvider === 'cloudflare-ai-gateway') input.gatewayId = keyGatewayId.trim();
    }
    if (keyProvider === 'azure') {
      input.url = keyAzureUrl.trim();
      input.model = keyAzureModel.trim();
      input.deployment = keyDeployment.trim() || input.model;
    }
    const checked = validateModelKeyInput(input);
    if (!checked.ok) {
      setKeyError(checked.error);
      return;
    }
    setKeyBusy(true);
    try {
      const response = await api.addModelKey(checked.value);
      applyModels(response);
      // Secrets are cleared as soon as the key reaches the PC.
      setKeyValue('');
      setKeyAzureUrl('');
      setKeyWorkspace('');
      setKeyAccountId('');
      setKeyGatewayId('');
      setKeySheet(false);
      void refreshNow();
    } catch (caught) {
      setKeyError(modelsErrorMessage(caught, 'Could not add this key.'));
    } finally {
      if (mounted.current) setKeyBusy(false);
    }
  };

  const openEndpointSheet = () => {
    setEndpointUrl('');
    setEndpointKey('');
    setEndpointProvider('compatible');
    setEndpointError(null);
    setEndpointSheet(true);
  };

  const closeEndpointSheet = () => {
    setEndpointUrl('');
    setEndpointKey('');
    setEndpointError(null);
    setEndpointSheet(false);
  };

  const submitEndpoint = async () => {
    if (endpointBusy) return;
    const checked = validateEndpointInput({
      url: endpointUrl,
      key: endpointKey,
      provider: endpointProvider,
    });
    if (!checked.ok) {
      setEndpointError(checked.error);
      return;
    }
    setEndpointBusy(true);
    try {
      const response = await api.addModelEndpoint(checked.value);
      applyModels(response);
      setEndpointUrl('');
      setEndpointKey('');
      setEndpointSheet(false);
      void refreshNow();
    } catch (caught) {
      setEndpointError(modelsErrorMessage(caught, 'Could not add this endpoint.'));
    } finally {
      if (mounted.current) setEndpointBusy(false);
    }
  };

  const refreshConnection = async (id: string) => {
    if (manageBusy) return;
    setManageBusy(`refresh:${id}`);
    setManageError(null);
    try {
      const response = await api.refreshModelConnection(id);
      applyModels(response);
      void refreshNow();
    } catch (caught) {
      setManageError(modelsErrorMessage(caught, 'Could not refresh this connection.'));
    } finally {
      if (mounted.current) setManageBusy(null);
    }
  };

  const removeConnection = async (id: string) => {
    if (manageBusy) return;
    setManageBusy(`remove:${id}`);
    setManageError(null);
    try {
      const response = await api.removeModelConnection(id);
      applyModels(response);
      void refreshNow();
    } catch (caught) {
      alert('Could not remove the connection', modelsErrorMessage(caught, 'Try again.'));
    } finally {
      if (mounted.current) setManageBusy(null);
    }
  };

  const confirmRemoveConnection = (connection: ModelConnection) => {
    if (manageBusy) return;
    const copy = confirmRemoveConnectionCopy(connection.label);
    alert(copy.title, copy.message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void removeConnection(connection.id) },
    ]);
  };

  const openPricing = (connection: ModelConnection) => {
    const chosenHere =
      models?.selection?.connectionId === connection.id
        ? connection.models.find((model) => model.id === models.selection?.modelId)
        : undefined;
    const first =
      chosenHere ??
      connection.models.find((model) => model.ownerPricing || model.pricing) ??
      connection.models[0];
    const draft = pricingDraftFromChoice(
      first
        ? first.ownerPricing ?? (typeof first.pricing === 'object' ? first.pricing : undefined)
        : undefined,
    );
    setPricingConnectionId(connection.id);
    setPricingModelId(first?.id ?? null);
    setPricingMode(draft.mode);
    setPricingInput(draft.input);
    setPricingOutput(draft.output);
    setPricingCacheRead(draft.cacheRead);
    setPricingCacheWrite(draft.cacheWrite);
    setPricingError(null);
  };

  const submitPricing = async () => {
    if (pricingBusy || !pricingConnectionId || !pricingModelId) return;
    const checked = parsePricingDraft({
      modelId: pricingModelId,
      mode: pricingMode,
      input: pricingInput,
      output: pricingOutput,
      cacheRead: pricingCacheRead,
      cacheWrite: pricingCacheWrite,
    });
    if (!checked.ok) {
      setPricingError(checked.error);
      return;
    }
    setPricingBusy(true);
    try {
      const response = await api.setModelPricing(pricingConnectionId, checked.value);
      applyModels(response);
      setPricingConnectionId(null);
      setPricingModelId(null);
      void refreshNow();
    } catch (caught) {
      setPricingError(modelsErrorMessage(caught, 'Could not save the price.'));
    } finally {
      if (mounted.current) setPricingBusy(false);
    }
  };

  const openBackups = () => {
    setBackupChoice((models?.backups ?? []).slice(0, 3));
    setBackupError(null);
    setBackupSheet(true);
  };

  const toggleBackup = (selection: ModelSelection) => {
    setBackupChoice((previous) => {
      const key = `${selection.connectionId}:${selection.modelId}`;
      const exists = previous.some((entry) => `${entry.connectionId}:${entry.modelId}` === key);
      if (exists) {
        return previous.filter((entry) => `${entry.connectionId}:${entry.modelId}` !== key);
      }
      if (previous.length >= 3) return previous;
      return [...previous, selection];
    });
  };

  const submitBackups = async () => {
    if (backupBusy) return;
    const checked = buildBackupsBody(backupChoice);
    if (!checked.ok) {
      setBackupError(checked.error);
      return;
    }
    setBackupBusy(true);
    try {
      const response = await api.setModelBackups(checked.value);
      applyModels(response);
      setBackupSheet(false);
      void refreshNow();
    } catch (caught) {
      setBackupError(modelsErrorMessage(caught, 'Could not save the backup models.'));
    } finally {
      if (mounted.current) setBackupBusy(false);
    }
  };

  const submitRoute = async (route: ModelSelection | 'light' | null) => {
    if (routeBusy) return;
    const checked = buildRouteBody(route);
    if (!checked.ok) {
      setRouteError(checked.error);
      return;
    }
    setRouteBusy(true);
    try {
      const response = await api.setModelRoute('schedule', checked.value.route);
      applyModels(response);
      setRouteSheet(false);
      void refreshNow();
    } catch (caught) {
      setRouteError(modelsErrorMessage(caught, 'Could not save the small-job route.'));
    } finally {
      if (mounted.current) setRouteBusy(false);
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

      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm }}>
        <Heading>Connections</Heading>
        <Secondary>Refresh models, set prices or remove a connection. My Agent asks before removing one.</Secondary>
        {manageError ? (
          <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
            {manageError}
          </Text>
        ) : null}
        {models.connections.length === 0 ? <Caption>No connections yet.</Caption> : null}
        {models.connections.map((connection) => (
          <View
            key={connection.id}
            style={{ borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.sm, gap: spacing.sm }}
          >
            <View style={{ gap: 2 }}>
              <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>{connection.label}</Text>
              <Caption>
                {[
                  keyProviderLabels[connection.provider] ?? titleCase(connection.provider),
                  connectionStatusLabel(connection.status),
                  connection.keyEnding ? `Key ending ${connection.keyEnding}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Caption>
            </View>
            {connection.issue ? (
              <Text style={{ ...typeScale.caption, color: colors.attention }}>{connection.issue.reason}</Text>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              <Button
                label="Refresh"
                variant="outline"
                fullWidth={false}
                loading={manageBusy === `refresh:${connection.id}`}
                disabled={manageBusy !== null}
                onPress={() => void refreshConnection(connection.id)}
              />
              <Button
                label="Pricing"
                variant="outline"
                fullWidth={false}
                disabled={manageBusy !== null || connection.models.length === 0}
                onPress={() => openPricing(connection)}
              />
              <Button
                label="Remove"
                variant="outline"
                fullWidth={false}
                loading={manageBusy === `remove:${connection.id}`}
                disabled={manageBusy !== null}
                onPress={() => confirmRemoveConnection(connection)}
              />
            </View>
          </View>
        ))}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingTop: spacing.xs }}>
          <Button
            label="Add provider key"
            variant="outline"
            fullWidth={false}
            disabled={manageBusy !== null}
            onPress={openKeySheet}
          />
          <Button
            label="Custom endpoint"
            variant="outline"
            fullWidth={false}
            disabled={manageBusy !== null}
            onPress={openEndpointSheet}
          />
        </View>
        <Caption>API keys go only to My Agent on your PC. They are never kept on this phone.</Caption>
      </View>

      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm }}>
        <Heading>Fallbacks and small jobs</Heading>
        <Secondary>Backup models are used when the chosen model is unavailable. Small background jobs can use their own model.</Secondary>
        {models.backups.map((backup) => {
          const found = findSelection(models, backup);
          return (
            <Text key={`${backup.connectionId}:${backup.modelId}`} style={{ ...typeScale.secondary, color: colors.ink }}>
              Backup: {found.model?.name ?? backup.modelId}
              {found.connection ? ` · ${found.connection.label}` : ''} · {effortLabels[backup.effort] ?? backup.effort}
            </Text>
          );
        })}
        {models.backups.length === 0 ? <Caption>No backup models chosen.</Caption> : null}
        {models.light ? (
          <Text style={{ ...typeScale.secondary, color: colors.ink }}>
            Small jobs: {findSelection(models, models.light).model?.name ?? models.light.modelId}
          </Text>
        ) : null}
        <Text style={{ ...typeScale.secondary, color: colors.ink }}>
          Small-job route: {routeLabel(models.routes?.schedule, models)}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          <Button
            label="Choose backups"
            variant="outline"
            fullWidth={false}
            disabled={manageBusy !== null}
            onPress={openBackups}
          />
          <Button
            label="Choose small-job route"
            variant="outline"
            fullWidth={false}
            disabled={manageBusy !== null}
            onPress={() => {
              setRouteError(null);
              setRouteSheet(true);
            }}
          />
        </View>
      </View>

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

      <Sheet
        visible={keySheet}
        onClose={closeKeySheet}
        title="Add provider key"
        closeDisabled={keyBusy}
        hasField
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          <Secondary>
            Choose the provider, then paste its API key. My Agent sends the key to your PC and keeps nothing here.
          </Secondary>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {(showAllProviders ? keyProviders : commonKeyProviders).map((provider) => (
              <ChoiceChip
                key={provider}
                label={keyProviderLabels[provider] ?? provider}
                selected={keyProvider === provider}
                onPress={() => chooseKeyProvider(provider)}
              />
            ))}
          </View>
          <Button
            label={showAllProviders ? 'Show fewer providers' : 'Show all providers'}
            variant="ghost"
            fullWidth={false}
            onPress={() => setShowAllProviders((value) => !value)}
          />
          <Field
            label="API key"
            value={keyValue}
            onChangeText={setKeyValue}
            placeholder={KEY_INPUT_PLACEHOLDER}
            secureTextEntry
            accessibilityLabel={`${keyProviderLabels[keyProvider] ?? keyProvider} API key`}
          />
          {keyProvider === 'openai' ? (
            <Field
              label="Region (optional)"
              value={keyRegion}
              onChangeText={setKeyRegion}
              placeholder={Object.keys(openAIRegions).join(', ')}
            />
          ) : null}
          {keyProvider === 'anthropic' ? (
            <Field
              label="Workspace ID (optional)"
              value={keyWorkspace}
              onChangeText={setKeyWorkspace}
              placeholder="wrkspc_..."
            />
          ) : null}
          {keyProvider === 'amazon-bedrock' ? (
            <Field
              label="AWS Region"
              value={keyBedrockRegion}
              onChangeText={setKeyBedrockRegion}
              placeholder="us-east-1"
            />
          ) : null}
          {keyProvider === 'cloudflare-workers-ai' || keyProvider === 'cloudflare-ai-gateway' ? (
            <>
              <Field
                label="Cloudflare account ID"
                value={keyAccountId}
                onChangeText={setKeyAccountId}
                placeholder="32 characters"
              />
              {keyProvider === 'cloudflare-ai-gateway' ? (
                <Field label="AI Gateway ID" value={keyGatewayId} onChangeText={setKeyGatewayId} />
              ) : null}
            </>
          ) : null}
          {keyProvider === 'azure' ? (
            <>
              <Field
                label="Azure endpoint"
                value={keyAzureUrl}
                onChangeText={setKeyAzureUrl}
                placeholder="https://your-resource.openai.azure.com"
              />
              {azureModels.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {azureModels.map((model) => (
                    <ChoiceChip
                      key={model.id}
                      label={model.name}
                      selected={keyAzureModel === model.id}
                      onPress={() => setKeyAzureModel(model.id)}
                    />
                  ))}
                </View>
              ) : (
                <Field
                  label="Model"
                  value={keyAzureModel}
                  onChangeText={setKeyAzureModel}
                  placeholder="gpt-5-mini"
                />
              )}
              <Field
                label="Deployment name"
                value={keyDeployment}
                onChangeText={setKeyDeployment}
                placeholder={keyAzureModel || 'my-deployment'}
              />
            </>
          ) : null}
          {keyError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
              {keyError}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Save key"
              fullWidth={false}
              loading={keyBusy}
              disabled={keyBusy}
              onPress={() => void submitKey()}
            />
            <Button label="Cancel" variant="outline" fullWidth={false} disabled={keyBusy} onPress={closeKeySheet} />
          </View>
        </ScrollView>
      </Sheet>

      <Sheet
        visible={endpointSheet}
        onClose={closeEndpointSheet}
        title="Custom endpoint"
        closeDisabled={endpointBusy}
        hasField
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          <Secondary>
            Connect an OpenAI-compatible server or Bifrost. Servers outside your own network need https.
          </Secondary>
          <Field
            label="Server address"
            value={endpointUrl}
            onChangeText={setEndpointUrl}
            placeholder="http://localhost:11434/v1"
          />
          <Field
            label="API key (optional)"
            value={endpointKey}
            onChangeText={setEndpointKey}
            placeholder={KEY_INPUT_PLACEHOLDER}
            secureTextEntry
          />
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
            <ChoiceChip
              label="OpenAI-compatible"
              selected={endpointProvider === 'compatible'}
              onPress={() => setEndpointProvider('compatible')}
            />
            <ChoiceChip
              label="Bifrost"
              selected={endpointProvider === 'bifrost'}
              onPress={() => setEndpointProvider('bifrost')}
            />
          </View>
          {endpointError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
              {endpointError}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Save endpoint"
              fullWidth={false}
              loading={endpointBusy}
              disabled={endpointBusy}
              onPress={() => void submitEndpoint()}
            />
            <Button
              label="Cancel"
              variant="outline"
              fullWidth={false}
              disabled={endpointBusy}
              onPress={closeEndpointSheet}
            />
          </View>
        </ScrollView>
      </Sheet>

      <Sheet
        visible={pricingConnectionId !== null}
        onClose={() => {
          setPricingConnectionId(null);
          setPricingModelId(null);
          setPricingError(null);
        }}
        title="Model pricing"
        closeDisabled={pricingBusy}
        hasField
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          {(() => {
            const connection = models.connections.find((entry) => entry.id === pricingConnectionId);
            if (!connection) return <Caption>Choose a connection first.</Caption>;
            return (
              <>
                <Caption>{connection.label}</Caption>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {connection.models.map((model) => (
                    <ChoiceChip
                      key={model.id}
                      label={model.name}
                      selected={pricingModelId === model.id}
                      onPress={() => {
                        setPricingModelId(model.id);
                        const draft = pricingDraftFromChoice(
                          model.ownerPricing ?? (typeof model.pricing === 'object' ? model.pricing : undefined),
                        );
                        setPricingMode(draft.mode);
                        setPricingInput(draft.input);
                        setPricingOutput(draft.output);
                        setPricingCacheRead(draft.cacheRead);
                        setPricingCacheWrite(draft.cacheWrite);
                        setPricingError(null);
                      }}
                    />
                  ))}
                </View>
                <Secondary>Set prices per million tokens for your own OpenAI-compatible server.</Secondary>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  <ChoiceChip
                    label="Default price"
                    selected={pricingMode === 'default'}
                    onPress={() => setPricingMode('default')}
                  />
                  <ChoiceChip
                    label="Free / included"
                    selected={pricingMode === 'free'}
                    onPress={() => setPricingMode('free')}
                  />
                  <ChoiceChip
                    label="Custom price"
                    selected={pricingMode === 'custom'}
                    onPress={() => setPricingMode('custom')}
                  />
                </View>
                {pricingMode === 'custom' ? (
                  <>
                    <Field
                      label="Input per million"
                      value={pricingInput}
                      onChangeText={setPricingInput}
                      placeholder="0"
                      keyboardType="decimal-pad"
                    />
                    <Field
                      label="Output per million"
                      value={pricingOutput}
                      onChangeText={setPricingOutput}
                      placeholder="0"
                      keyboardType="decimal-pad"
                    />
                    <Field
                      label="Cache read per million"
                      value={pricingCacheRead}
                      onChangeText={setPricingCacheRead}
                      placeholder="0"
                      keyboardType="decimal-pad"
                    />
                    <Field
                      label="Cache write per million"
                      value={pricingCacheWrite}
                      onChangeText={setPricingCacheWrite}
                      placeholder="0"
                      keyboardType="decimal-pad"
                    />
                  </>
                ) : null}
                {pricingError ? (
                  <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
                    {pricingError}
                  </Text>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  <Button
                    label="Save price"
                    fullWidth={false}
                    loading={pricingBusy}
                    disabled={pricingBusy || !pricingModelId}
                    onPress={() => void submitPricing()}
                  />
                  <Button
                    label="Cancel"
                    variant="outline"
                    fullWidth={false}
                    disabled={pricingBusy}
                    onPress={() => {
                      setPricingConnectionId(null);
                      setPricingModelId(null);
                      setPricingError(null);
                    }}
                  />
                </View>
              </>
            );
          })()}
        </ScrollView>
      </Sheet>

      <Sheet
        visible={backupSheet}
        onClose={() => setBackupSheet(false)}
        title="Backup models"
        closeDisabled={backupBusy}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          <Secondary>Pick up to three. My Agent uses them when the chosen model is unavailable.</Secondary>
          {models.connections
            .filter((connection) => connection.status === 'connected')
            .map((connection) => (
              <View key={connection.id} style={{ gap: spacing.sm }}>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{connection.label}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {connection.models
                    .filter((model) => model.efforts.length > 0 && !model.audio)
                    .map((model) => {
                      const effort = model.efforts.includes('medium') ? 'medium' : model.efforts[0];
                      if (!effort) return null;
                      const selection: ModelSelection = {
                        connectionId: connection.id,
                        modelId: model.id,
                        effort,
                      };
                      const selected = backupChoice.some(
                        (entry) =>
                          entry.connectionId === selection.connectionId && entry.modelId === selection.modelId,
                      );
                      return (
                        <ChoiceChip
                          key={model.id}
                          label={model.name}
                          selected={selected}
                          onPress={() => toggleBackup(selection)}
                        />
                      );
                    })}
                </View>
              </View>
            ))}
          {backupError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
              {backupError}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Save backups"
              fullWidth={false}
              loading={backupBusy}
              disabled={backupBusy}
              onPress={() => void submitBackups()}
            />
            <Button
              label="Cancel"
              variant="outline"
              fullWidth={false}
              disabled={backupBusy}
              onPress={() => setBackupSheet(false)}
            />
          </View>
        </ScrollView>
      </Sheet>

      <Sheet
        visible={routeSheet}
        onClose={() => setRouteSheet(false)}
        title="Small-job route"
        closeDisabled={routeBusy}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          <Secondary>
            Choose what small background jobs use. The main chat keeps its own model.
          </Secondary>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <ChoiceChip
              label="Same as main chat"
              selected={(models.routes?.schedule ?? null) === null}
              onPress={() => void submitRoute(null)}
            />
            <ChoiceChip
              label="Small background jobs"
              selected={models.routes?.schedule === 'light'}
              onPress={() => void submitRoute('light')}
            />
          </View>
          {models.connections
            .filter((connection) => connection.status === 'connected')
            .map((connection) => (
              <View key={connection.id} style={{ gap: spacing.sm }}>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{connection.label}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {connection.models
                    .filter((model) => model.efforts.length > 0 && !model.audio)
                    .map((model) => {
                      const effort = model.efforts.includes('medium') ? 'medium' : model.efforts[0];
                      if (!effort) return null;
                      const selection: ModelSelection = {
                        connectionId: connection.id,
                        modelId: model.id,
                        effort,
                      };
                      const current = models.routes?.schedule;
                      const selected =
                        Boolean(current) &&
                        typeof current === 'object' &&
                        (current as ModelSelection).connectionId === connection.id &&
                        (current as ModelSelection).modelId === model.id;
                      return (
                        <ChoiceChip
                          key={model.id}
                          label={model.name}
                          selected={selected}
                          onPress={() => void submitRoute(selection)}
                        />
                      );
                    })}
                </View>
              </View>
            ))}
          {routeError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
              {routeError}
            </Text>
          ) : null}
          <Divider />
          <Button
            label="Cancel"
            variant="outline"
            fullWidth={false}
            disabled={routeBusy}
            onPress={() => setRouteSheet(false)}
          />
        </ScrollView>
      </Sheet>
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
