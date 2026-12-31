// One source for picture and video model rows and their chooser (TASK-19U 10).
// Used by the Models page and by Pictures and videos settings, so the two
// places share the same rows, search, prices, abilities, "New" mark and
// one-tap OpenRouter connect.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Check, ChevronRight } from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { useApp } from '../state/AppProvider';
import { MyAppsError } from '../api/client';
import { SearchField, Sheet } from './ui';
import { OLDER_SERVER_MESSAGE } from '../lib/older-server';
import { connectOpenRouterNow } from '../lib/openrouter-connect';
import {
  chosenModelMissing,
  defaultModelId,
  filterModelList,
  modelCapabilities,
  modelPriceText,
  type MediaKeyStatus,
  type MediaKind,
  type MediaModel,
  type MediaSettings,
} from '../lib/make';

export interface MediaModelsState {
  loading: boolean;
  error: string | null;
  keyStatus: MediaKeyStatus | null;
  settings: MediaSettings | null;
  pictureModels: MediaModel[];
  videoModels: MediaModel[];
  connected: boolean;
  connecting: boolean;
  connectError: string | null;
  reload: () => Promise<void>;
  connect: () => Promise<boolean>;
  choose: (kind: MediaKind, modelId: string) => Promise<boolean>;
  chooseError: string | null;
}

function isUnavailable(caught: unknown): boolean {
  return caught instanceof MyAppsError && (caught.kind === 'not_set_up' || caught.status === 404);
}

/** Loads the key, settings and both model lists once, with shared actions. */
export function useMediaModels(): MediaModelsState {
  const { api } = useApp();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<MediaKeyStatus | null>(null);
  const [settings, setSettings] = useState<MediaSettings | null>(null);
  const [pictureModels, setPictureModels] = useState<MediaModel[]>([]);
  const [videoModels, setVideoModels] = useState<MediaModel[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [chooseError, setChooseError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [status, loadedSettings, pictures, videos] = await Promise.all([
        api.getMediaKeyStatus(),
        api.getMediaSettings(),
        api.getMediaModels('picture'),
        api.getMediaModels('video'),
      ]);
      setKeyStatus(status);
      setSettings(loadedSettings as MediaSettings);
      setPictureModels(pictures.models ?? []);
      setVideoModels(videos.models ?? []);
    } catch (caught) {
      if (isUnavailable(caught)) setError(OLDER_SERVER_MESSAGE);
      else setError(caught instanceof Error ? caught.message : 'Could not load the models.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const connect = useCallback(async (): Promise<boolean> => {
    if (connecting) return false;
    setConnecting(true);
    setConnectError(null);
    try {
      const connected = await connectOpenRouterNow(api);
      if (connected) {
        setKeyStatus((current) => ({ ...(current ?? { checkedAt: null, limit: null, remaining: null }), set: true }));
        await reload();
        return true;
      }
      setConnectError('OpenRouter is not connected. Try again.');
      return false;
    } catch (caught) {
      if (isUnavailable(caught)) setConnectError(OLDER_SERVER_MESSAGE);
      else setConnectError(caught instanceof Error ? caught.message : 'Could not open OpenRouter. Try again.');
      return false;
    } finally {
      setConnecting(false);
    }
  }, [api, connecting, reload]);

  const choose = useCallback(
    async (kind: MediaKind, modelId: string): Promise<boolean> => {
      if (!settings) return false;
      setChooseError(null);
      const body = kind === 'picture' ? { defaultPictureModel: modelId } : { defaultVideoModel: modelId };
      try {
        const next = await api.patchMediaSettings(body);
        setSettings(next as MediaSettings);
        return true;
      } catch (caught) {
        setChooseError(caught instanceof Error ? caught.message : 'Could not save the model. Try again.');
        return false;
      }
    },
    [api, settings],
  );

  return {
    loading,
    error,
    keyStatus,
    settings,
    pictureModels,
    videoModels,
    connected: Boolean(keyStatus?.set),
    connecting,
    connectError,
    reload,
    connect,
    choose,
    chooseError,
  };
}

export function modelsForKind(state: Pick<MediaModelsState, 'pictureModels' | 'videoModels'>, kind: MediaKind): MediaModel[] {
  return kind === 'picture' ? state.pictureModels : state.videoModels;
}

/** One row for Pictures or Videos with the chosen model, its price and a chevron. */
export function MediaModelRow({
  kind,
  state,
  onPress,
}: {
  kind: MediaKind;
  state: MediaModelsState;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const title = kind === 'picture' ? 'Pictures' : 'Videos';
  const models = modelsForKind(state, kind);
  const chosenId = state.settings
    ? kind === 'picture'
      ? state.settings.defaultPictureModel
      : state.settings.defaultVideoModel
    : '';
  const model = models.find((entry) => entry.id === chosenId) ?? null;
  const connected = state.connected;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={connected ? `${title}. ${model?.name ?? chosenId}. ${model ? modelPriceText(kind, model) : ''}` : `${title}. Connect OpenRouter to make pictures and videos`}
        onPress={onPress}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          minHeight: 56,
          paddingVertical: spacing.sm,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>{title}</Text>
          {connected ? (
            <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted }}>
              {model ? `${model.name} · ${modelPriceText(kind, model)}` : state.loading ? 'Loading…' : chosenId || 'Choose a model'}
            </Text>
          ) : (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              Connect OpenRouter to make pictures and videos
            </Text>
          )}
        </View>
        <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
      </Pressable>
      {!connected ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Connect OpenRouter"
          disabled={state.connecting}
          onPress={() => void state.connect()}
          style={({ pressed }) => ({
            minHeight: 48,
            alignSelf: 'flex-start',
            paddingHorizontal: spacing.lg,
            borderRadius: radii.card,
            backgroundColor: colors.primary,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: state.connecting ? 0.6 : pressed ? 0.8 : 1,
          })}
        >
          <Text style={{ ...typeScale.secondaryMedium, color: colors.onPrimary, fontFamily: fonts.semibold }}>
            {state.connecting ? 'Connecting…' : 'Connect OpenRouter'}
          </Text>
        </Pressable>
      ) : null}
      {state.connectError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{state.connectError}</Text> : null}
    </View>
  );
}

/** The existing chooser for one kind: search, price, abilities and "New". */
export function MediaModelChooserSheet({
  visible,
  kind,
  state,
  onClose,
  onSelected,
}: {
  visible: boolean;
  kind: MediaKind;
  state: MediaModelsState;
  onClose: () => void;
  onSelected?: (modelId: string) => void;
}) {
  const { colors } = useTheme();
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (visible) setQuery('');
  }, [visible, kind]);
  const models = modelsForKind(state, kind);
  const chosenId = state.settings
    ? kind === 'picture'
      ? state.settings.defaultPictureModel
      : state.settings.defaultVideoModel
    : '';
  const defaultId = defaultModelId(kind);
  const list = useMemo(() => filterModelList(models, query), [models, query]);
  const missing = chosenModelMissing(models, chosenId);
  return (
    <Sheet visible={visible} onClose={onClose} title={kind === 'picture' ? 'Picture model' : 'Video model'} hasField>
        {/* The sheet itself avoids the keyboard; a second flexible wrapper has no height here. */}
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.sm }}>
          <SearchField value={query} onChangeText={setQuery} placeholder="Search models" accessibilityLabel="Search models" />
          {state.error ? <Text style={{ ...typeScale.caption, color: colors.error }}>{state.error}</Text> : null}
          {missing ? (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>The chosen model is no longer offered.</Text>
          ) : null}
          <ScrollView style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing.xs }}>
            {list.map((model) => {
              const chosen = model.id === chosenId;
              const isDefault = model.id === defaultId;
              const needsPicture = kind === 'video' && model.firstFrame;
              return (
                <Pressable
                  key={model.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: chosen }}
                  accessibilityLabel={`${model.name}. ${modelPriceText(kind, model)}${needsPicture ? '. Needs a picture to start' : ''}`}
                  onPress={() => {
                    void state.choose(kind, model.id).then((ok) => {
                      if (!ok) return;
                      onSelected?.(model.id);
                      onClose();
                    });
                  }}
                  style={({ pressed }) => ({
                    paddingVertical: spacing.sm,
                    paddingHorizontal: spacing.sm,
                    borderRadius: radii.card,
                    backgroundColor: chosen ? colors.surfaceSage : 'transparent',
                    opacity: pressed ? 0.7 : 1,
                    gap: 2,
                  })}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, flex: 1 }}>{model.name}</Text>
                    {model.new ? (
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: radii.pill, backgroundColor: colors.surfaceSage }}>
                        <Text style={{ ...typeScale.caption, color: colors.ink, fontFamily: fonts.medium }}>New</Text>
                      </View>
                    ) : null}
                    {chosen ? <Check size={20} color={colors.ink} strokeWidth={2} /> : null}
                  </View>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                    {[modelPriceText(kind, model), isDefault ? 'Default' : '', needsPicture ? 'Needs a picture to start' : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  {modelCapabilities(kind, model).length ? (
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {modelCapabilities(kind, model).join(' · ')}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
            {!list.length && !state.loading ? (
              <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>No model matches your search.</Text>
            ) : null}
          </ScrollView>
          {state.chooseError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{state.chooseError}</Text> : null}
        </View>
    </Sheet>
  );
}

/** Shared one-tap connect button for card and settings places. */
export function ConnectOpenRouterButton({
  state,
  onConnected,
  label = 'Connect OpenRouter',
}: {
  state: Pick<MediaModelsState, 'connecting' | 'connect' | 'connectError'>;
  onConnected?: () => void;
  label?: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={state.connecting}
        onPress={() => {
          void state.connect().then((connected) => {
            if (connected) onConnected?.();
          });
        }}
        style={({ pressed }) => ({
          minHeight: 48,
          alignSelf: 'flex-start',
          paddingHorizontal: spacing.lg,
          borderRadius: radii.card,
          backgroundColor: colors.primary,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: state.connecting ? 0.6 : pressed ? 0.8 : 1,
        })}
      >
        <Text style={{ ...typeScale.secondaryMedium, color: colors.onPrimary, fontFamily: fonts.semibold }}>
          {state.connecting ? 'Connecting…' : label}
        </Text>
      </Pressable>
      {state.connectError ? <Text style={{ ...typeScale.caption, color: colors.error }}>{state.connectError}</Text> : null}
    </View>
  );
}

export const mediaModelHairline = hairline;
