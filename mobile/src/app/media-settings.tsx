import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Check, ChevronRight, KeyRound } from 'lucide-react-native';

import {
  Button,
  Caption,
  ErrorState,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  SearchField,
  Secondary,
  Sheet,
  goBackSafe,
  openServerLink,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { MyAppsError } from '../api/client';
import { alert } from '../lib/alert';
import { toast } from '../lib/toast';
import { OLDER_SERVER_MESSAGE } from '../lib/older-server';
import {
  OPENROUTER_KEYS_URL,
  PRIVACY_LINE,
  chosenModelMissing,
  defaultModelId,
  filterModelList,
  formatUsd,
  modelCapabilities,
  modelPriceText,
  openRouterAuthUrl,
  usageText,
  type MediaKeyStatus,
  type MediaKind,
  type MediaModel,
  type MediaSettings,
} from '../lib/make';

function isUnavailable(caught: unknown): boolean {
  return caught instanceof MyAppsError && (caught.kind === 'not_set_up' || caught.status === 404);
}

function MediaSettingsContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();
  const params = useLocalSearchParams<{ openrouter?: string; connect?: string }>();
  const openrouterParam = typeof params.openrouter === 'string' ? params.openrouter : '';
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<MediaKeyStatus | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [replaceMode, setReplaceMode] = useState(false);
  const [useKeyInstead, setUseKeyInstead] = useState(false);
  const [keyBusy, setKeyBusy] = useState<'save' | 'check' | 'remove' | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectNotice, setConnectNotice] = useState<'connected' | 'failed' | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const connectPendingRef = useRef(false);
  const mountedRef = useRef(true);
  const [settings, setSettings] = useState<MediaSettings | null>(null);
  const [pictureModels, setPictureModels] = useState<MediaModel[] | null>(null);
  const [videoModels, setVideoModels] = useState<MediaModel[] | null>(null);
  const [pickerKind, setPickerKind] = useState<MediaKind | null>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [modelError, setModelError] = useState<string | null>(null);
  const [dailyText, setDailyText] = useState('');
  const [monthlyText, setMonthlyText] = useState('');
  const [savingLimits, setSavingLimits] = useState(false);
  const [limitsError, setLimitsError] = useState<string | null>(null);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  const applySettings = (next: MediaSettings) => {
    setSettings(next);
    setDailyText(String(next.dailyLimitUsd));
    setMonthlyText(String(next.monthlyLimitUsd));
  };

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [status, loadedSettings, pictures, videos] = await Promise.all([
        api.getMediaKeyStatus(),
        api.getMediaSettings(),
        api.getMediaModels('picture'),
        api.getMediaModels('video'),
      ]);
      setKeyStatus(status);
      applySettings(loadedSettings);
      setPictureModels(pictures.models ?? []);
      setVideoModels(videos.models ?? []);
      setModelError(null);
    } catch (caught) {
      if (isUnavailable(caught)) setLoadError(OLDER_SERVER_MESSAGE);
      else setLoadError(caught instanceof Error ? caught.message : 'Could not load the settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // Load once when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshStatus = async () => {
    try {
      setKeyStatus(await api.getMediaKeyStatus());
      return true;
    } catch (caught) {
      if (isUnavailable(caught)) setKeyError(OLDER_SERVER_MESSAGE);
      else setKeyError(caught instanceof Error ? caught.message : 'Could not check the key.');
      return false;
    }
  };

  const verifyConnectStatus = useCallback(async () => {
    try {
      const status = await api.getMediaKeyStatus();
      if (!mountedRef.current) return;
      setKeyStatus(status);
      if (status.set) {
        setConnectNotice('connected');
        setConnectError(null);
        setKeyError(null);
      } else {
        setConnectNotice('failed');
        setConnectError('OpenRouter is not connected. Try again.');
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      setConnectNotice('failed');
      if (isUnavailable(caught)) setConnectError(OLDER_SERVER_MESSAGE);
      else setConnectError(caught instanceof Error ? caught.message : 'Could not check OpenRouter. Try again.');
    }
  }, [api]);

  // The browser returns to this page with ?openrouter=connected|failed.
  useEffect(() => {
    if (openrouterParam) void verifyConnectStatus();
  }, [openrouterParam, verifyConnectStatus]);

  // A return to the app after the in-app browser also checks the real key status.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && connectPendingRef.current) {
        connectPendingRef.current = false;
        void verifyConnectStatus();
      }
    });
    return () => subscription.remove();
  }, [verifyConnectStatus]);

  const connectOpenRouter = useCallback(async () => {
    if (connectBusy || keyBusy) return;
    setConnectBusy(true);
    setConnectError(null);
    setConnectNotice(null);
    try {
      const answer = await api.connectMediaKey();
      const url = openRouterAuthUrl(answer?.url);
      if (!url) throw new Error('The service did not send a safe OpenRouter address. Try again.');
      connectPendingRef.current = true;
      await WebBrowser.openBrowserAsync(url);
      connectPendingRef.current = false;
      await verifyConnectStatus();
    } catch (caught) {
      connectPendingRef.current = false;
      if (isUnavailable(caught)) setConnectError(OLDER_SERVER_MESSAGE);
      else setConnectError(caught instanceof Error ? caught.message : 'Could not open OpenRouter. Try again.');
      setConnectNotice('failed');
    } finally {
      if (mountedRef.current) setConnectBusy(false);
    }
  }, [api, connectBusy, keyBusy, verifyConnectStatus]);

  const saveKey = async () => {
    const key = keyDraft.trim();
    if (!key || keyBusy) return;
    setKeyBusy('save');
    setKeyError(null);
    // Never keep the key in the field or in state after it is sent.
    setKeyDraft('');
    try {
      const answer = await api.putMediaKey(key);
      const nextStatus =
        answer && typeof answer === 'object' && typeof (answer as MediaKeyStatus).set === 'boolean'
          ? (answer as MediaKeyStatus)
          : null;
      if (nextStatus) setKeyStatus(nextStatus);
      else await refreshStatus();
      setReplaceMode(false);
      toast('A key is saved.');
    } catch (caught) {
      if (isUnavailable(caught)) setKeyError(OLDER_SERVER_MESSAGE);
      else setKeyError(caught instanceof Error ? caught.message : 'The key could not be saved.');
    } finally {
      setKeyDraft('');
      setKeyBusy(null);
    }
  };

  const checkKey = async () => {
    if (keyBusy) return;
    setKeyBusy('check');
    setKeyError(null);
    try {
      const status = await api.getMediaKeyStatus();
      setKeyStatus(status);
      toast(status.set ? 'The key is saved.' : 'No key is saved.');
    } catch (caught) {
      if (isUnavailable(caught)) setKeyError(OLDER_SERVER_MESSAGE);
      else setKeyError(caught instanceof Error ? caught.message : 'Could not check the key.');
    } finally {
      setKeyBusy(null);
    }
  };

  const removeKey = () => {
    if (keyBusy) return;
    alert('Remove the saved key?', 'Pictures and videos cannot be made until you save a key again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          setKeyBusy('remove');
          setKeyError(null);
          setKeyDraft('');
          void api
            .deleteMediaKey()
            .then(async () => {
              await refreshStatus();
              setReplaceMode(false);
              toast('The key is removed.');
            })
            .catch((caught: unknown) => {
              if (isUnavailable(caught)) setKeyError(OLDER_SERVER_MESSAGE);
              else setKeyError(caught instanceof Error ? caught.message : 'The key could not be removed.');
            })
            .finally(() => setKeyBusy(null));
        },
      },
    ]);
  };

  const modelsForPicker = pickerKind === 'picture' ? pictureModels : videoModels;
  const filteredModels = useMemo(() => filterModelList(modelsForPicker ?? [], modelQuery), [modelsForPicker, modelQuery]);

  const chooseModel = async (kind: MediaKind, model: MediaModel) => {
    setPickerKind(null);
    setModelError(null);
    try {
      const answer = await api.patchMediaSettings(
        kind === 'picture' ? { defaultPictureModel: model.id } : { defaultVideoModel: model.id },
      );
      if (answer && typeof answer === 'object' && 'dailyLimitUsd' in (answer as MediaSettings)) {
        applySettings(answer as MediaSettings);
      } else {
        const next = await api.getMediaSettings();
        applySettings(next);
      }
    } catch (caught) {
      if (isUnavailable(caught)) setModelError(OLDER_SERVER_MESSAGE);
      else setModelError(caught instanceof Error ? caught.message : 'Could not save the model.');
    }
  };

  const modelFor = (kind: MediaKind, id: string | undefined) => {
    const list = kind === 'picture' ? pictureModels : videoModels;
    if (!id || !list) return null;
    return list.find((entry) => entry.id === id) ?? null;
  };

  const useDefaultFor = (kind: MediaKind) => {
    const list = kind === 'picture' ? pictureModels : videoModels;
    if (!list || list.length === 0) return;
    const preferred = defaultModelId(kind);
    const fallback = list.find((entry) => entry.id === preferred) ?? list[0];
    if (fallback) void chooseModel(kind, fallback);
  };

  const saveLimits = async () => {
    if (!settings || savingLimits) return;
    const daily = Number(dailyText.replace(',', '.'));
    const monthly = Number(monthlyText.replace(',', '.'));
    if (!Number.isFinite(daily) || daily < 0 || daily > 10000) {
      setLimitsError('The daily limit must be a number from 0 to 10000.');
      return;
    }
    if (!Number.isFinite(monthly) || monthly < 0 || monthly > 100000) {
      setLimitsError('The monthly limit must be a number from 0 to 100000.');
      return;
    }
    setSavingLimits(true);
    setLimitsError(null);
    try {
      const answer = await api.patchMediaSettings({ dailyLimitUsd: daily, monthlyLimitUsd: monthly });
      if (answer && typeof answer === 'object' && 'dailyLimitUsd' in (answer as MediaSettings)) {
        applySettings(answer as MediaSettings);
      } else {
        applySettings(await api.getMediaSettings());
      }
      toast('The limits are saved.');
    } catch (caught) {
      if (isUnavailable(caught)) setLimitsError(OLDER_SERVER_MESSAGE);
      else setLimitsError(caught instanceof Error ? caught.message : 'Could not save the limits.');
    } finally {
      setSavingLimits(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        <ScreenHeader title="Pictures and videos" onBack={goBackSafe} />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm }}>
          <ActivityIndicator color={colors.accent} />
          <Secondary>Loading…</Secondary>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Pictures and videos" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }} keyboardShouldPersistTaps="handled">
          {loadError ? (
            <ErrorState message={loadError} onRetry={() => void load()} retryLabel="Try again" />
          ) : (
            <>
              <View style={{ gap: spacing.sm }}>
                <Heading>OpenRouter key</Heading>
                <Secondary>{PRIVACY_LINE}</Secondary>
                {keyStatus?.connect ? (
                  <>
                    {connectNotice === 'connected' && keyStatus.set ? (
                      <View style={{ gap: 2 }}>
                        <Text accessibilityLiveRegion="polite" style={{ ...typeScale.secondaryMedium, color: colors.accent }}>OpenRouter is connected.</Text>
                        <Caption>
                          {typeof keyStatus.limit === 'number' ? `Limit ${formatUsd(keyStatus.limit)} USD` : ''}
                          {typeof keyStatus.limit === 'number' && typeof keyStatus.remaining === 'number' ? ' · ' : ''}
                          {typeof keyStatus.remaining === 'number' ? `${formatUsd(keyStatus.remaining)} USD left` : ''}
                        </Caption>
                      </View>
                    ) : null}
                    {!keyStatus.set || replaceMode ? (
                      <View style={{ gap: spacing.sm }}>
                        <Button
                          label="Connect OpenRouter"
                          loading={connectBusy}
                          disabled={connectBusy || keyBusy !== null}
                          onPress={() => void connectOpenRouter()}
                        />
                        {connectNotice === 'failed' || connectError ? (
                          <View style={{ gap: spacing.xs }}>
                            <Text style={{ ...typeScale.secondary, color: colors.error }}>
                              {connectError || 'OpenRouter is not connected. Try again.'}
                            </Text>
                            <Button
                              label="Try again"
                              variant="outline"
                              fullWidth={false}
                              disabled={connectBusy || keyBusy !== null}
                              onPress={() => void connectOpenRouter()}
                            />
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </>
                ) : null}
                {keyStatus?.set && !replaceMode ? (
                  <View style={{ gap: spacing.sm }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                      <KeyRound size={20} color={colors.accent} strokeWidth={1.75} />
                      <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.semibold }}>A key is saved.</Text>
                    </View>
                    {keyStatus.checkedAt ? (
                      <Caption>
                        Last checked {keyStatus.checkedAt.slice(0, 16).replace('T', ' ')}
                        {typeof keyStatus.limit === 'number' ? ` · limit ${formatUsd(keyStatus.limit)} USD` : ''}
                        {typeof keyStatus.remaining === 'number' ? ` · ${formatUsd(keyStatus.remaining)} USD left` : ''}
                      </Caption>
                    ) : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      <Button label="Check" variant="outline" fullWidth={false} loading={keyBusy === 'check'} disabled={keyBusy !== null} onPress={() => void checkKey()} />
                      <Button label="Replace" variant="outline" fullWidth={false} disabled={keyBusy !== null} onPress={() => { setKeyError(null); setReplaceMode(true); }} />
                      <Button label="Remove" variant="outline" fullWidth={false} loading={keyBusy === 'remove'} disabled={keyBusy !== null} onPress={removeKey} />
                    </View>
                  </View>
                ) : keyStatus?.connect && !useKeyInstead && !replaceMode ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' }}>
                    <Button label="Use a key instead" variant="outline" fullWidth={false} disabled={connectBusy || keyBusy !== null} onPress={() => { setUseKeyInstead(true); setKeyError(null); }} />
                  </View>
                ) : (
                  <View style={{ gap: spacing.sm }}>
                    {keyStatus?.connect ? (
                      <Caption>Use a key instead</Caption>
                    ) : null}
                    <Field
                      label="OpenRouter key"
                      value={keyDraft}
                      onChangeText={setKeyDraft}
                      placeholder="Paste your key"
                      secureTextEntry
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect={false}
                      spellCheck={false}
                      textContentType="none"
                      importantForAutofill="no"
                      accessibilityHint="The key is hidden. It is sent to your PC and not kept on this phone."
                    />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      <Button label="Save" fullWidth={false} loading={keyBusy === 'save'} disabled={!keyDraft.trim() || keyBusy !== null} onPress={() => void saveKey()} />
                      {replaceMode || keyStatus?.connect ? (
                        <Button label="Cancel" variant="outline" fullWidth={false} disabled={keyBusy !== null} onPress={() => { setKeyDraft(''); setKeyError(null); setReplaceMode(false); setUseKeyInstead(false); }} />
                      ) : null}
                    </View>
                  </View>
                )}
                {keyError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{keyError}</Text> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' }}>
                  <Button label="Get a key" variant="outline" fullWidth={false} onPress={() => void openServerLink(OPENROUTER_KEYS_URL)} />
                  <Caption>Opens OpenRouter in your browser.</Caption>
                </View>
                <Caption>
                  Advice: set a limit on the key at OpenRouter that is no higher than the limits you want. Pictures and
                  videos stop when your daily or monthly limit here is reached.
                </Caption>
              </View>

              <View style={{ gap: spacing.md, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                <Heading>Models</Heading>
                {(['picture', 'video'] as MediaKind[]).map((kind) => {
                  const list = kind === 'picture' ? pictureModels : videoModels;
                  const savedId = settings ? (kind === 'picture' ? settings.defaultPictureModel : settings.defaultVideoModel) : undefined;
                  const chosen = modelFor(kind, savedId);
                  const missing = Boolean(savedId && list && list.length > 0 && !chosen && chosenModelMissing(list, savedId));
                  const priceText = chosen ? modelPriceText(kind, chosen) : '';
                  return (
                    <View key={kind} style={{ gap: spacing.sm }}>
                      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{kind === 'picture' ? 'Picture model' : 'Video model'}</Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${kind === 'picture' ? 'Picture model' : 'Video model'}: ${chosen?.name ?? savedId ?? 'not chosen'}${priceText ? `. ${priceText}` : ''}. Change model`}
                        onPress={() => {
                          setModelQuery('');
                          setPickerKind(kind);
                        }}
                        style={({ pressed }) => ({
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: spacing.sm,
                          borderWidth: hairline,
                          borderColor: colors.line,
                          borderRadius: radii.card,
                          paddingHorizontal: spacing.md,
                          minHeight: touchTarget + 8,
                          opacity: pressed ? 0.75 : 1,
                        })}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{chosen?.name ?? savedId ?? 'Choose a model'}</Text>
                          {chosen ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{modelPriceText(kind, chosen)}</Text> : null}
                        </View>
                        <ChevronRight size={22} color={colors.inkMuted} strokeWidth={1.75} />
                      </Pressable>
                      {missing ? (
                        <View style={{ gap: spacing.sm, borderWidth: hairline, borderColor: colors.attention, backgroundColor: colors.attentionSurface, borderRadius: radii.card, padding: spacing.md }}>
                          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>The model you chose is no longer offered.</Text>
                          <Button label="Use the default" variant="outline" fullWidth={false} onPress={() => useDefaultFor(kind)} />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
                {modelError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{modelError}</Text> : null}
              </View>

              <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                <Heading>Limits</Heading>
                {settings ? <Secondary>{usageText(settings)}</Secondary> : null}
                <Field label="Daily limit in USD" value={dailyText} onChangeText={setDailyText} keyboardType="decimal-pad" autoCapitalize="none" />
                <Field label="Monthly limit in USD" value={monthlyText} onChangeText={setMonthlyText} keyboardType="decimal-pad" autoCapitalize="none" />
                {limitsError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{limitsError}</Text> : null}
                <View style={{ flexDirection: 'row' }}>
                  <Button label="Save limits" variant="outline" fullWidth={false} loading={savingLimits} onPress={() => void saveLimits()} />
                </View>
                {settings ? (
                  <Caption>
                    Spent today: {formatUsd(settings.spentToday)} USD. Spent this month: {formatUsd(settings.spentThisMonth)} USD.
                  </Caption>
                ) : null}
              </View>
            </>
          )}
        </ScrollView>
      </KeyboardAvoider>

      <Sheet visible={pickerKind !== null} onClose={() => setPickerKind(null)} title={pickerKind === 'video' ? 'Choose a video model' : 'Choose a picture model'} hasField>
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.sm, paddingBottom: spacing.md }}>
          <SearchField value={modelQuery} onChangeText={setModelQuery} placeholder="Search models" accessibilityLabel="Search models" />
        </View>
        <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.sm }}>
          {filteredModels.length === 0 ? <Secondary>No model matches.</Secondary> : null}
          {pickerKind
            ? filteredModels.map((entry) => {
                const selectedId = settings ? (pickerKind === 'picture' ? settings.defaultPictureModel : settings.defaultVideoModel) : '';
                const selected = entry.id === selectedId;
                return (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${entry.name}. ${modelPriceText(pickerKind, entry)}. ${modelCapabilities(pickerKind, entry).join('. ')}${entry.new ? '. New.' : ''}`}
                    accessibilityState={{ selected }}
                    onPress={() => void chooseModel(pickerKind, entry)}
                    style={({ pressed }) => ({
                      borderWidth: hairline,
                      borderColor: selected ? colors.primary : colors.line,
                      backgroundColor: selected ? colors.surfaceSage : colors.surface,
                      borderRadius: radii.card,
                      padding: spacing.md,
                      gap: 4,
                      opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, flex: 1 }}>{entry.name}</Text>
                      {entry.new ? (
                        <View style={{ backgroundColor: colors.attentionSurface, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 1 }}>
                          <Text style={{ ...typeScale.caption, color: colors.attention }}>New</Text>
                        </View>
                      ) : null}
                      {selected ? <Check size={20} color={colors.accent} strokeWidth={1.75} /> : null}
                    </View>
                    <Text style={{ ...typeScale.caption, color: colors.ink }}>{modelPriceText(pickerKind, entry)}</Text>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{modelCapabilities(pickerKind, entry).join(' · ')}</Text>
                  </Pressable>
                );
              })
            : null}
        </ScrollView>
      </Sheet>
    </SafeAreaView>
  );
}

export default function MediaSettingsScreen() {
  return (
    <RequireSession>
      <MediaSettingsContent />
    </RequireSession>
  );
}
