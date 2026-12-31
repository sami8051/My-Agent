import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { File, Paths } from 'expo-file-system';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';

import {
  Button,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { ApiError } from '../api/client';
import { base64ToBytes } from '../lib/my-apps-api';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as tokenType } from '../theme/tokens';
import { renameEngineText } from '../lib/engine-name';
import {
  VOICE_OLDER_SERVER_MESSAGE,
  VOICE_PREPARE_ERROR,
  VOICE_PREVIEW_ERROR,
  VOICE_READ_ERROR,
  VOICE_REFRESH_ERROR,
  VOICE_SAVE_ERROR,
  isVoiceOlderServer,
  localAudioLine,
  parseSpeechPrepare,
  parseSpeechSettings,
  previewExtension,
  selectedVoiceId,
  speechPrepareBody,
  speechSubtitle,
  speechVoicePatch,
  voiceErrorMessage,
  voiceList,
  voiceMetaLine,
  voiceOptionLabel,
  voicePreviewBody,
} from '../lib/voice-settings';
import type { SpeechSettings, SpeechVoice } from '../api/types';

function deviceLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

function VoiceContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();

  const [settings, setSettings] = useState<SpeechSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [previewVoice, setPreviewVoice] = useState<string | null>(null);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const previewFile = useRef<File | null>(null);

  const player = useAudioPlayer(previewUri ? { uri: previewUri } : undefined, {
    updateInterval: 250,
  });
  const status = useAudioPlayerStatus(player);

  const stopPreview = useCallback(() => {
    try {
      player.pause();
    } catch {
      // The player may already be released.
    }
    if (previewFile.current) {
      try {
        if (previewFile.current.exists) previewFile.current.delete();
      } catch {
        // A cache file that is already gone is fine.
      }
      previewFile.current = null;
    }
    setPreviewUri(null);
    setPreviewVoice(null);
  }, [player]);

  const load = useCallback(async () => {
    try {
      const raw = await api.getSpeech();
      const parsed = parseSpeechSettings(raw);
      if (!parsed) {
        setError(VOICE_READ_ERROR);
        return;
      }
      setSettings(parsed);
      setError(null);
      setOlder(false);
    } catch (caught) {
      if (isVoiceOlderServer(caught)) {
        setOlder(true);
        setError(null);
        setSettings(null);
      } else {
        setError(voiceErrorMessage(caught, VOICE_READ_ERROR));
      }
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(
    () => () => {
      try {
        player.pause();
      } catch {
        // The hook releases the player on unmount.
      }
      if (previewFile.current) {
        try {
          if (previewFile.current.exists) previewFile.current.delete();
        } catch {
          // A cache file that is already gone is fine.
        }
        previewFile.current = null;
      }
    },
    [player],
  );

  useEffect(() => {
    if (!previewUri || !status.isLoaded) return;
    try {
      player.play();
    } catch {
      setError(VOICE_PREVIEW_ERROR);
      stopPreview();
    }
  }, [previewUri, status.isLoaded, player, stopPreview]);

  useEffect(() => {
    if (!previewUri) return;
    if (status.didJustFinish) stopPreview();
  }, [previewUri, status.didJustFinish, stopPreview]);

  const tryVoice = async (voice: SpeechVoice) => {
    if (busy) return;
    if (previewVoice === voice.id && previewUri) {
      stopPreview();
      return;
    }
    stopPreview();
    setError(null);
    setNote(null);
    setBusy(`try:${voice.id}`);
    setPreviewVoice(voice.id);
    try {
      const audio = await api.previewSpeech(voicePreviewBody(voice.id, deviceLocale()));
      const bytes = base64ToBytes(audio.base64);
      const file = new File(Paths.cache, `voice-preview.${previewExtension(audio.mimeType)}`);
      if (file.exists) file.delete();
      await file.write(bytes);
      previewFile.current = file;
      setPreviewUri(file.uri);
    } catch (caught) {
      setPreviewVoice(null);
      setPreviewUri(null);
      setError(voiceErrorMessage(caught, VOICE_PREVIEW_ERROR));
    } finally {
      setBusy(null);
    }
  };

  const selectVoice = async (voice: SpeechVoice) => {
    if (busy || !settings) return;
    if (selectedVoiceId(settings) === voice.id) return;
    stopPreview();
    setError(null);
    setNote(null);
    setBusy(`select:${voice.id}`);
    try {
      await api.patchPreferences(speechVoicePatch(voice.id));
      setSettings((current) => (current ? { ...current, speechVoice: voice.id } : current));
      setNote('Voice saved. Spoken replies will use it.');
    } catch (caught) {
      setError(voiceErrorMessage(caught, VOICE_SAVE_ERROR));
    } finally {
      setBusy(null);
    }
  };

  const refreshVoices = async () => {
    if (busy) return;
    setError(null);
    setNote(null);
    setBusy('refresh');
    try {
      const raw = await api.refreshSpeechVoices();
      const parsed = parseSpeechSettings(raw);
      if (!parsed) {
        setError(VOICE_REFRESH_ERROR);
        return;
      }
      setSettings(parsed);
      setNote('The voice list is up to date.');
    } catch (caught) {
      setError(voiceErrorMessage(caught, VOICE_REFRESH_ERROR));
    } finally {
      setBusy(null);
    }
  };

  const prepareAudio = async (inputOnly: boolean) => {
    if (busy) return;
    stopPreview();
    setError(null);
    setNote(null);
    setBusy(inputOnly ? 'prepare-input' : 'prepare');
    try {
      const raw = await api.prepareSpeech(
        speechPrepareBody({ locale: deviceLocale(), inputOnly }),
      );
      const result = parseSpeechPrepare(raw);
      if (result) {
        setSettings((current) =>
          current
            ? {
                ...current,
                ...(result.local ? { local: result.local } : {}),
                ...(result.localInput ? { localInput: result.localInput } : {}),
                ...(result.transcription !== undefined
                  ? { transcription: result.transcription }
                  : {}),
              }
            : current,
        );
      }
      setNote(inputOnly ? 'Voice input was prepared.' : 'Audio was prepared.');
      const refreshed = await api.getSpeech().catch(() => null);
      const parsed = parseSpeechSettings(refreshed);
      if (parsed) setSettings(parsed);
    } catch (caught) {
      setError(voiceErrorMessage(caught, VOICE_PREPARE_ERROR));
    } finally {
      setBusy(null);
    }
  };

  const voices = voiceList(settings);
  const selected = selectedVoiceId(settings);
  const subtitle = speechSubtitle(settings);
  const local = settings?.local;
  const localInput = settings?.localInput;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Voices & audio" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
        <View style={{ gap: spacing.sm }}>
          <Secondary>{subtitle}</Secondary>
          {settings?.voicesError ? (
            <Secondary>{renameEngineText(settings.voicesError)}</Secondary>
          ) : null}
        </View>

        {loading ? (
          <Secondary>Loading…</Secondary>
        ) : older ? (
          <Secondary>{VOICE_OLDER_SERVER_MESSAGE}</Secondary>
        ) : error && !settings ? (
          <View style={{ gap: spacing.sm }}>
            <Text accessibilityRole="alert" style={{ ...tokenType.secondary, color: colors.attention }}>
              {error}
            </Text>
            <View style={{ flexDirection: 'row' }}>
              <Button
                label="Try again"
                variant="outline"
                fullWidth={false}
                onPress={() => {
                  setLoading(true);
                  void load();
                }}
              />
            </View>
          </View>
        ) : settings ? (
          <>
            <View style={{ gap: spacing.sm }}>
              <Heading>Voices</Heading>
              <Secondary>
                {settings.synthesis
                  ? 'Pick the voice My Agent uses for spoken replies. Try a short sample before you choose.'
                  : 'Connect a voice provider in My Agent on your PC to try and choose voices.'}
              </Secondary>
              {voices.length === 0 ? (
                <Secondary>No voices are available yet.</Secondary>
              ) : (
                voices.map((voice) => {
                  const isSelected = selected === voice.id;
                  const isPlaying = previewVoice === voice.id && previewUri !== null;
                  const isTrying = busy === `try:${voice.id}`;
                  return (
                    <View
                      key={voice.id}
                      style={{
                        gap: spacing.xs,
                        borderWidth: hairline,
                        borderColor: isSelected ? colors.accent : colors.line,
                        borderRadius: radii.card,
                        padding: spacing.md,
                      }}
                    >
                      <Text style={{ ...tokenType.message, color: colors.ink }}>
                        {voiceOptionLabel(voice)}
                      </Text>
                      {voiceMetaLine(voice) ? (
                        <Text style={{ ...tokenType.caption, color: colors.inkMuted }}>
                          {voiceMetaLine(voice)}
                        </Text>
                      ) : null}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                        {!isSelected ? (
                          <Button
                            label="Use this voice"
                            variant="outline"
                            fullWidth={false}
                            loading={busy === `select:${voice.id}`}
                            disabled={busy !== null && busy !== `select:${voice.id}`}
                            onPress={() => void selectVoice(voice)}
                            accessibilityHint="Saves this voice for spoken replies"
                          />
                        ) : (
                          <Text style={{ ...tokenType.caption, color: colors.accent }}>Selected</Text>
                        )}
                        {settings.synthesis ? (
                          <Button
                            label={isPlaying ? 'Stop voice' : 'Try voice'}
                            variant="outline"
                            fullWidth={false}
                            loading={isTrying}
                            disabled={busy !== null && !isTrying}
                            onPress={() => void tryVoice(voice)}
                            accessibilityHint="Plays a short sample of this voice"
                          />
                        ) : null}
                      </View>
                    </View>
                  );
                })
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Refresh voices"
                  variant="outline"
                  fullWidth={false}
                  loading={busy === 'refresh'}
                  disabled={busy !== null}
                  onPress={() => void refreshVoices()}
                  accessibilityHint="Reloads the voice list from your PC"
                />
              </View>
            </View>

            {local || localInput ? (
              <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                <Heading>On-device audio</Heading>
                {local ? <Secondary>{localAudioLine(local, 'On-device audio')}</Secondary> : null}
                {localInput ? (
                  <Secondary>{localAudioLine(localInput, 'Voice input')}</Secondary>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  <Button
                    label="Prepare audio"
                    variant="outline"
                    fullWidth={false}
                    loading={busy === 'prepare'}
                    disabled={busy !== null}
                    onPress={() => void prepareAudio(false)}
                    accessibilityHint="Prepares on-device audio on your PC"
                  />
                  {localInput ? (
                    <Button
                      label="Prepare voice input"
                      variant="outline"
                      fullWidth={false}
                      loading={busy === 'prepare-input'}
                      disabled={busy !== null}
                      onPress={() => void prepareAudio(true)}
                      accessibilityHint="Prepares on-device voice input on your PC"
                    />
                  ) : null}
                </View>
              </View>
            ) : null}

            {error ? (
              <Text accessibilityRole="alert" style={{ ...tokenType.caption, color: colors.attention }}>
                {error}
              </Text>
            ) : null}
            {note ? <Secondary>{note}</Secondary> : null}
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export default function VoiceScreen() {
  return (
    <RequireSession>
      <VoiceContent />
    </RequireSession>
  );
}
