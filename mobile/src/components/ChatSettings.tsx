import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { Button, ChoiceChip, Secondary } from './ui';
import {
  CLEAR_CONTEXT_ACTION,
  CLEAR_CONTEXT_BODY,
  CLEAR_CONTEXT_TITLE,
  RESET_CHAT_ACTION,
  RESET_CHAT_BODY,
  RESET_CHAT_TITLE,
  canResetConversation,
  clearContextTurnId,
} from '../lib/fresh';
import { alert } from '../lib/alert';
import { toast } from '../lib/toast';
import { CHAT_DELETED_NOTICE, MAIN_CHAT_DELETE_LINE, deleteChatQuestion } from '../lib/chat-delete';
import { ownerName } from '../lib/bidi';
import { useApp } from '../state/AppProvider';
import { directionStyle, isPersianText } from '../lib/direction';
import type { Bot, ModelsResponse, ModelSelection } from '../api/types';
import { BOT_NAME_LIMIT, checkBotName } from '../lib/bot-name';
import { botChangeBody, isChatModelGone, modelShortName } from '../lib/chat-avatar';
import { createSerialQueue, createValueGuard } from '../lib/serial-queue';
import { ChatAvatar } from './ChatAvatar';
import { effortLabels, ModelPicker } from './ModelPicker';

const BOT_EMOJIS = ['🧾', '🔭', '🍳', '🗓️', '✈️', '🏡', '🎓', '💪', '🧩'];

/** Chat settings for a separate chat: name, purpose, picture, model and effort. Saved at once. */
function StartFreshSection() {
  const { colors } = useTheme();
  const { appState, api, refreshNow } = useApp();
  const [busy, setBusy] = useState(false);
  if (!appState) return null;
  const turnId = clearContextTurnId(appState);
  const run = async (kind: 'clear' | 'reset') => {
    if (busy) return;
    setBusy(true);
    try {
      if (kind === 'clear') {
        if (!turnId) return;
        await api.restartContext(appState.threadId, turnId);
        toast('Context cleared');
      } else {
        await api.resetConversation(appState.threadId);
        toast('A new conversation started');
      }
      await refreshNow();
    } catch (error) {
      alert(kind === 'clear' ? 'Could not clear the context' : 'Could not start over', error instanceof Error ? error.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  };
  const ask = (kind: 'clear' | 'reset') => {
    const title = kind === 'clear' ? CLEAR_CONTEXT_TITLE : RESET_CHAT_TITLE;
    const body = kind === 'clear' ? CLEAR_CONTEXT_BODY : RESET_CHAT_BODY;
    const action = kind === 'clear' ? CLEAR_CONTEXT_ACTION : RESET_CHAT_ACTION;
    alert(title, body, [
      { text: 'Cancel', style: 'cancel' },
      { text: action, onPress: () => void run(kind) },
    ]);
  };
  if (!turnId && !canResetConversation(appState)) return null;
  return (
    <View style={{ gap: spacing.sm }}>
      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Start fresh</Text>
      {turnId ? (
        <Button
          label={CLEAR_CONTEXT_ACTION}
          variant="outline"
          loading={busy}
          onPress={() => ask('clear')}
          accessibilityHint="Forgets the earlier messages in this chat but keeps them"
        />
      ) : null}
      {canResetConversation(appState) ? (
        <Button
          label={RESET_CHAT_ACTION}
          variant="outline"
          loading={busy}
          onPress={() => ask('reset')}
          accessibilityHint="Starts a new empty conversation after you confirm"
        />
      ) : null}
    </View>
  );
}

export function ChatSettingsForm(
  { bot, models, onClose, openModelSignal = 0 }: { bot: Bot; models: ModelsResponse | null; onClose: () => void; openModelSignal?: number },
) {
  const { colors } = useTheme();
  const { updateChatBot, api, uploadAttachment, refreshNow, deleteChat } = useApp();
  const [name, setName] = useState(bot.name);
  const [instructions, setInstructions] = useState(bot.instructions ?? '');
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const busy = pending > 0;
  const [pickingModel, setPickingModel] = useState(openModelSignal > 0);
  useEffect(() => {
    if (openModelSignal > 0) setPickingModel(true);
  }, [openModelSignal]);
  const [uploading, setUploading] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueRef = useRef(createSerialQueue());
  const nameGuardRef = useRef(createValueGuard<string>());
  const mountedRef = useRef(true);

  useEffect(() => {
    if (pending > 0) return;
    setName(bot.name);
    setInstructions(bot.instructions ?? '');
  }, [bot.id, bot.name, bot.instructions, pending]);

  useEffect(() => {
    nameGuardRef.current.reset();
  }, [bot.id]);

  useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    },
    [],
  );

  const flashSaved = () => {
    setSaved('Saved');
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => {
      if (mountedRef.current) setSaved(null);
    }, 2200);
  };
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  // Changes run one after another; a quick second change waits instead of being dropped.
  const apply = (
    change: Parameters<typeof updateChatBot>[1],
    revert?: () => void,
    onFailed?: () => void,
  ) => {
    setPending((count) => count + 1);
    setError(null);
    return queueRef.current
      .run(async () => {
        await updateChatBot(bot.id, change);
        if (mountedRef.current) flashSaved();
      })
      .catch((caught: unknown) => {
        if (!mountedRef.current) return;
        revert?.();
        onFailed?.();
        setError(caught instanceof Error ? caught.message : 'The chat was not changed. Try again.');
      })
      .finally(() => {
        if (mountedRef.current) setPending((count) => Math.max(0, count - 1));
      });
  };

  const saveName = () => {
    const check = checkBotName(name);
    if (!check.ok) {
      setError(check.message);
      setName(bot.name);
      return;
    }
    if (check.name === bot.name) {
      nameGuardRef.current.reset();
      return;
    }
    if (!nameGuardRef.current.accept(check.name)) return;
    const body = botChangeBody(bot, { name: check.name });
    if (!Object.keys(body).length) return;
    void apply(
      body,
      () => setName(bot.name),
      () => nameGuardRef.current.reset(),
    );
  };

  const saveInstructions = () => {
    const next = instructions.trim();
    if (next === (bot.instructions ?? '')) return;
    if (next.length > 2000) {
      setError('Use 2000 characters or fewer.');
      setInstructions(bot.instructions ?? '');
      return;
    }
    const body = botChangeBody(bot, { instructions: next });
    if (!Object.keys(body).length) return;
    void apply(body, () => setInstructions(bot.instructions ?? ''));
  };

  const changeModel = (selection: ModelSelection) => {
    setPickingModel(false);
    const body = botChangeBody(bot, { model: selection });
    if (!Object.keys(body).length) return;
    void apply(body);
  };

  const changeAvatar = (avatar: string) => {
    const body = botChangeBody(bot, { avatar });
    if (!Object.keys(body).length) return;
    void apply(body);
  };

  const pickPicture = async () => {
    if (uploading || busy) return;
    setError(null);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError('Photo access is off. Allow it in Android settings to choose a picture.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      setUploading(true);
      const artifact = await uploadAttachment({
        uri: asset.uri,
        name: asset.fileName || 'avatar.jpg',
        type: asset.mimeType || 'image/jpeg',
      });
      if (!mountedRef.current) return;
      const path = artifact.url.replace(/\/content$/, '');
      changeAvatar(path);
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : 'Could not upload the picture. Try again.');
    } finally {
      if (mountedRef.current) setUploading(false);
    }
  };

  if (pickingModel) {
    if (!models) {
      return (
        <View style={{ padding: spacing.lg, gap: spacing.md }}>
          <Secondary>Models are not loaded right now.</Secondary>
          <Button label="Back" variant="outline" onPress={() => setPickingModel(false)} />
        </View>
      );
    }
    return (
      <View style={{ maxHeight: 520 }}>
        <Button label="Back to chat settings" variant="ghost" fullWidth={false} onPress={() => setPickingModel(false)} />
        <ModelPicker
          models={models}
          selected={bot.model ?? null}
          onSelect={changeModel}
          disabled={busy}
        />
      </View>
    );
  }

  const currentChoice =
    models && bot.model
      ? models.connections.find((c) => c.id === bot.model?.connectionId)?.models.find((m) => m.id === bot.model?.modelId) ?? null
      : null;
  const gone = isChatModelGone(models, bot.model);
  const nameDir = directionStyle(name);
  const instructionsDir = directionStyle(instructions);

  return (
    <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled">
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.lg, gap: spacing.md }}>
        {saved ? (
          <Text accessibilityLiveRegion="polite" style={{ ...typeScale.caption, color: colors.accent }}>
            {saved}
          </Text>
        ) : null}
        {error ? (
          <View accessibilityRole="alert">
            <Text style={{ ...typeScale.secondary, color: colors.error }}>{error}</Text>
          </View>
        ) : null}
        <View style={{ gap: spacing.xs }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Name</Text>
          <TextInput
            value={name}
            onChangeText={(text) => {
              setName(text);
              if (error) setError(null);
            }}
            onEndEditing={saveName}
            accessibilityLabel="Chat name"
            maxLength={BOT_NAME_LIMIT}
            editable={!busy}
            returnKeyType="done"
            style={{
              ...typeScale.message,
              color: colors.ink,
              fontFamily: isPersianText(name) ? fonts.persian : fonts.body,
              writingDirection: nameDir.writingDirection,
              textAlign: nameDir.textAlign,
              minHeight: touchTarget,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              opacity: busy ? 0.6 : 1,
            }}
          />
        </View>
        <View style={{ gap: spacing.xs }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>What this chat is for</Text>
          <TextInput
            value={instructions}
            onChangeText={(text) => {
              setInstructions(text);
              if (error) setError(null);
            }}
            onEndEditing={saveInstructions}
            accessibilityLabel="What this chat is for"
            placeholder="Instructions for this chat"
            placeholderTextColor={colors.inkMuted}
            multiline
            editable={!busy}
            style={{
              ...typeScale.message,
              color: colors.ink,
              fontFamily: isPersianText(instructions) ? fonts.persian : fonts.body,
              writingDirection: instructionsDir.writingDirection,
              textAlign: instructionsDir.textAlign,
              minHeight: 88,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              opacity: busy ? 0.6 : 1,
            }}
          />
        </View>
        <View style={{ gap: spacing.sm }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Picture</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
            <ChatAvatar name={name || bot.name} avatar={bot.avatar} size={44} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, flex: 1 }}>
              {BOT_EMOJIS.map((emoji) => (
                <Pressable
                  key={emoji}
                  accessibilityRole="button"
                  accessibilityLabel={`Use ${emoji} as the picture`}
                  accessibilityState={{ selected: bot.avatar === emoji }}
                  onPress={() => changeAvatar(emoji)}
                  disabled={busy || uploading}
                  style={({ pressed }) => ({
                    width: 40,
                    height: 40,
                    borderRadius: 20,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: bot.avatar === emoji ? colors.surfaceSage : 'transparent',
                    opacity: pressed ? 0.6 : 1,
                  })}
                >
                  <Text style={{ fontSize: 20, lineHeight: 26 }}>{emoji}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label={uploading ? 'Uploading…' : 'Choose a picture'}
              variant="outline"
              fullWidth={false}
              loading={uploading}
              disabled={busy || uploading}
              onPress={() => void pickPicture()}
            />
            <Button
              label="No picture"
              variant="outline"
              fullWidth={false}
              disabled={busy || uploading || !bot.avatar}
              onPress={() => changeAvatar('')}
            />
          </View>
        </View>
        <View style={{ gap: spacing.xs }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Model</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Model: ${modelShortName(models, bot.model) || 'Choose a model'}. Change`}
            onPress={() => setPickingModel(true)}
            disabled={busy}
            style={({ pressed }) => ({
              minHeight: touchTarget,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.sm,
              paddingHorizontal: spacing.md,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: gone ? colors.error : colors.line,
              backgroundColor: colors.surface,
              opacity: busy ? 0.55 : pressed ? 0.7 : 1,
            })}
          >
            <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, flex: 1 }}>
              {modelShortName(models, bot.model) || 'Choose a model'}
            </Text>
            <ChevronRight size={22} color={colors.inkMuted} strokeWidth={1.75} />
          </Pressable>
          {gone ? (
            <Text style={{ ...typeScale.caption, color: colors.error }}>
              This chat&apos;s model is gone. Choose another.
            </Text>
          ) : null}
          {currentChoice && currentChoice.efforts.length > 0 ? (
            <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>How hard it thinks</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {currentChoice.efforts.map((effort) => (
                  <ChoiceChip
                    key={effort}
                    label={effortLabels[effort] ?? effort}
                    selected={bot.model?.effort === effort}
                    onPress={() => {
                      if (!bot.model || bot.model.effort === effort || busy) return;
                      changeModel({ ...bot.model, effort });
                    }}
                  />
                ))}
              </View>
            </View>
          ) : null}
        </View>
        <StartFreshSection />
        <Button label="Close" variant="outline" onPress={onClose} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete chat ${ownerName(bot.name, 40)}`}
          accessibilityHint="Deletes this chat after you confirm"
          disabled={busy}
          onPress={() => {
            const q = deleteChatQuestion(bot.name, bot.status === 'working');
            alert(q.title, q.body, [
              { text: q.cancelLabel, style: 'cancel' },
              {
                text: q.deleteLabel,
                style: 'destructive',
                onPress: () => {
                  void (async () => {
                    const result = await deleteChat(bot.id);
                    if (result.ok) {
                      toast(CHAT_DELETED_NOTICE);
                      onClose();
                      router.navigate('/');
                    } else {
                      alert('Could not delete the chat', result.message ?? 'Try again.');
                    }
                  })();
                },
              },
            ]);
          }}
          style={({ pressed }) => ({
            minHeight: touchTarget,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: radii.card,
            borderWidth: hairline,
            borderColor: colors.error,
            opacity: busy ? 0.4 : pressed ? 0.7 : 1,
          })}
        >
          <Text style={{ ...typeScale.message, color: colors.error, fontFamily: fonts.semibold }}>Delete chat</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

/** Chat settings for the main chat: it keeps the model choice and cannot be deleted. */
export function MainChatSettings({ models, onClose }: { models: ModelsResponse | null; onClose: () => void }) {
  const { colors } = useTheme();
  return (
    <ScrollView style={{ flexGrow: 0, flexShrink: 1 }}>
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.lg, gap: spacing.md }}>
        <View style={{ gap: spacing.xs }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Model</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Model: ${modelShortName(models, models?.selection ?? null) || 'Choose a model'}. Change`}
            onPress={() => {
              onClose();
              router.navigate('/model');
            }}
            style={({ pressed }) => ({
              minHeight: touchTarget,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.sm,
              paddingHorizontal: spacing.md,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, flex: 1 }}>
              {modelShortName(models, models?.selection ?? null) || 'Choose a model'}
            </Text>
            <ChevronRight size={22} color={colors.inkMuted} strokeWidth={1.75} />
          </Pressable>
        </View>
        <StartFreshSection />
        <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>{MAIN_CHAT_DELETE_LINE}</Text>
        <Button label="Close" variant="outline" onPress={onClose} />
      </View>
    </ScrollView>
  );
}
