import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Image,
  Linking,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import {
  ArrowUp,
  Camera,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Mic,
  Plus,
  Square,
  Video,
  X,
} from 'lucide-react-native';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { applyAudioMode } from '../lib/audio-mode';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import type { Artifact } from '../api/types';
import { alert } from '../lib/alert';
import { connectOpenRouterNow } from '../lib/openrouter-connect';
import type { Outgoing } from '../lib/outbox';
import { allMessages, isAgentWorking } from '../lib/chat-state';
import { replyAttachment } from '../lib/side-menu';
import { formatTimer, truncate } from '../lib/format';
import { directionStyle, isPersianText } from '../lib/direction';
import { shouldSyncNativeText } from '../lib/composer-input';
import { fitName } from '../lib/bidi';
import { composerPlaceholder } from '../lib/chat-avatar';
import {
  SPEECH_LINE_HEIGHT,
  SPEECH_MAX_LINES,
  speechActionRowLabels,
  speechRowLayout,
} from '../lib/speech-row';
import { EMPTY_CHAT_NOTE, composerChatName } from '../lib/chat-view';
import { MIC_HANDSFREE_DP, micLevelBars, micEventAt } from '../lib/mic-gesture';
import {
  initialMicSession,
  micReducer,
  micShowsRow,
  micShowsSend,
  type MicEffect,
  type MicEvent,
  type MicSessionState,
} from '../lib/mic-session';
import {
  appendSpokenText,
  applySpeechEventForSession,
  emptySpeechText,
  NO_SPEECH_MESSAGE,
  planSpeechFinish,
  speechEventIsCurrent,
  speechFinalText,
  speechParts,
  type SpeechTextState,
} from '../lib/local-speech';
import {
  isLocalSpeechAvailable,
  localSpeechModule,
  type SpeechErrorPayload,
  type SpeechInterruptedPayload,
  type SpeechLevelPayload,
  type SpeechTextPayload,
} from '../lib/local-speech-native';
import { ensureSpeechLanguageLoaded, getSpeechLanguageChoice } from '../lib/speech-prefs';
import { feelHaptic } from '../lib/haptics';
import { noteTyping } from '../lib/living-signal';
import {
  isImageMime,
  pictureFromArtifact,
  type PictureContext,
  type PictureDescriptor,
} from '../lib/picture';
import { registerPictureRow } from '../lib/picture-row';
import { Button, Caption, IconButton } from './ui';
import { FloatingMenu } from './FloatingMenu';
import { useKeyboardVisible } from './Keyboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BAR_HEIGHT, barBottomOffset } from '../lib/bottom-bar';

type PendingAttachment = Artifact;

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_RECORDING_MS = 5 * 60_000;
// The recognised words stand in the row live, up to ten lines, the newest visible (TASK-19 Voice UI).
// The server stores files up to 90 MB (../nod/src/shared/files.ts).
const MAX_FILE_BYTES = 90 * 1024 * 1024;
const MAX_PHOTOS = 20;
const MAX_FILES = 20;
const MAX_VIDEOS = 10;

function latestFailed(outgoing: Outgoing[]): Outgoing | undefined {
  for (let i = outgoing.length - 1; i >= 0; i--) {
    const item = outgoing[i];
    if (item && item.status === 'failed') return item;
  }
  return undefined;
}

export function Composer() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardVisible();
  // The floating bottom bar lies under the message field, so the field keeps above it.
  const bottomPad = keyboardOpen ? spacing.sm : barBottomOffset(insets.bottom) + BAR_HEIGHT + spacing.sm;
  const {
    appState,
    chat,
    serverUrl,
    bots,
    composerPictureFill,
    composerFocusNonce,
    composerMicNonce,
    setDraft,
    setReplyTo,
    sendText,
    sendVoice,
    uploadAttachment,
    retryMessage,
    removeOutgoing,
    api,
    composingChat,
    composingOutgoing,
    retryNewChat,
    clearNewChatFailed,
    stopWork,
    makeImageSource,
  } = useApp();
  const [stopping, setStopping] = useState(false);
  const working = !composingChat && isAgentWorking(chat);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const appliedPictureFill = useRef(0);
  const [pendingUploads, setPendingUploads] = useState<Array<{ key: string; name: string }>>([]);
  const uploading = pendingUploads.length > 0;
  const cancelledUploads = useRef<Set<string>>(new Set());
  const uploadCounter = useRef(0);
  const [attachMenu, setAttachMenu] = useState(false);
  const [attachAnchor, setAttachAnchor] = useState<{ left: number; top: number } | null>(null);
  const composerRowRef = useRef<React.ComponentRef<typeof View>>(null);
  const speechScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectBusy, setConnectBusy] = useState(false);
  const [cameraSettings, setCameraSettings] = useState(false);
  // Microphone session (TASK-19C 1): a state machine keeps the press alive
  // across re-renders, and the view that owns the touch stays mounted for the
  // whole press (the row redraws around it).
  const [mic, setMicState] = useState<MicSessionState>(initialMicSession);
  const micRef = useRef<MicSessionState>(initialMicSession);
  const [levelTick, setLevelTick] = useState(0);
  // On-phone speech to text (TASK-19T). When the native module is on the
  // device, the microphone posts audio straight into a TinyASR session and
  // the old way (sound to the PC) is never used.
  const speechModule = useMemo(() => localSpeechModule(), []);
  const localSpeechAvailable = useMemo(() => isLocalSpeechAvailable(), []);
  const [speechText, setSpeechText] = useState<SpeechTextState>(emptySpeechText);
  const speechTextRef = useRef<SpeechTextState>(emptySpeechText);
  const speechShown = useMemo(() => speechParts(speechText), [speechText]);
  const localSpeechRef = useRef(false);
  const currentSpeechIdRef = useRef(0);
  const startPendingRef = useRef(false);
  const savedFinalRef = useRef<string | null>(null);
  const nativeLevelRef = useRef<number | null>(null);
  const localSpeechMode = localSpeechRef.current;
  const sawRecordingRef = useRef(false);
  const sendingVoiceRef = useRef(false);
  const submittingRef = useRef(false);
  const durationRef = useRef(0);
  const micPanActiveRef = useRef(false);
  // The microphone permission dialog pauses the activity; it must not interrupt our own start.
  const permissionPromptRef = useRef(false);
  const effectHandlersRef = useRef<(effect: MicEffect) => void>(() => undefined);
  const dispatchMic = useCallback((event: MicEvent) => {
    const result = micReducer(micRef.current, event);
    micRef.current = result.state;
    setMicState(result.state);
    for (const effect of result.effects) effectHandlersRef.current(effect);
  }, []);
  const micRowShown = micShowsRow(mic);
  const micSendShown = micShowsSend(mic);
  const micLive = mic.phase === 'starting' || mic.phase === 'holding' || mic.phase === 'handsfree';

  const recorderOptions = useMemo(
    () => ({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true }),
    [],
  );
  const recorder = useAudioRecorder(recorderOptions);
  const recorderState = useAudioRecorderState(recorder, 200);
  if (micLive) durationRef.current = Math.max(durationRef.current, recorderState.durationMillis || 0);
  const speechMissing = appState?.configuration?.speechReady === false;

  useEffect(() => {
    if (!composerPictureFill || composerPictureFill.nonce === appliedPictureFill.current) return;
    appliedPictureFill.current = composerPictureFill.nonce;
    const incoming = composerPictureFill.artifact;
    setAttachments((current) =>
      current.some((entry) => entry.id === incoming.id) ? current : [...current, incoming],
    );
    setError(null);
  }, [composerPictureFill]);

  // "Try again" and "Change with My Agent" focus the message field without sending.
  useEffect(() => {
    if (composerFocusNonce <= 0) return undefined;
    const timer = setTimeout(() => inputRef.current?.focus(), 120);
    return () => clearTimeout(timer);
  }, [composerFocusNonce]);

  // Starting a reply by swipe or menu opens the keyboard (TASK-17C A5).
  const previousReplyId = useRef<string | null>(null);
  useEffect(() => {
    const replyId = chat.replyToId;
    const wasReplying = previousReplyId.current !== null;
    previousReplyId.current = replyId;
    if (!replyId || wasReplying) return undefined;
    const timer = setTimeout(() => inputRef.current?.focus(), 120);
    return () => clearTimeout(timer);
  }, [chat.replyToId]);

  const openComposerPicture = useCallback(
    (artifact: Artifact) => {
      const origin = chat.activeBotId ? bots.find((bot) => bot.id === chat.activeBotId)?.name ?? 'Chat' : 'Chat';
      const context: PictureContext = {
        baseUrl: serverUrl,
        origin,
        botId: chat.activeBotId ?? null,
        createdAt: null,
      };
      const pictures: PictureDescriptor[] = [];
      for (const entry of attachments) {
        if (!isImageMime(entry.mimeType, entry.name)) continue;
        const picture = pictureFromArtifact(entry, context);
        if (picture && !pictures.some((existing) => existing.id === picture.id)) pictures.push(picture);
      }
      let tapped = pictures.find((picture) => picture.artifactId === artifact.id);
      if (!tapped) {
        tapped = pictureFromArtifact(artifact, context) ?? undefined;
        if (tapped) pictures.push(tapped);
      }
      if (!tapped) {
        alert('Could not open the picture', 'This picture is not on your server.');
        return;
      }
      const row = registerPictureRow({ pictures, source: 'composer' });
      router.push({ pathname: '/image', params: { row: row.id, id: tapped.id } });
    },
    [attachments, bots, chat.activeBotId, serverUrl],
  );

  const draft = chat.draft;
  const ready = Boolean(chat.threadId);
  const savedChatName = chat.activeBotId
    ? bots.find((bot) => bot.id === chat.activeBotId)?.name ?? 'Chat'
    : 'My Agent';
  const activeChatName = composerChatName({ composingChat, activeBotName: savedChatName });
  // Its own piece of text: Android cuts a Persian name at the wrong end inside an English line.
  // A widget deep link with mic=1 starts the hands-free microphone; it never sends.
  const appliedMicNonce = useRef(0);
  const micAutoRef = useRef(false);
  useEffect(() => {
    if (composerMicNonce <= 0 || composerMicNonce === appliedMicNonce.current) return;
    if (!ready || uploading) return;
    appliedMicNonce.current = composerMicNonce;
    if (micRef.current.phase !== 'idle') return;
    micAutoRef.current = true;
    const startedAt = Date.now();
    dispatchMic({ type: 'pressIn', at: startedAt });
  }, [composerMicNonce, ready, uploading, dispatchMic]);
  useEffect(() => {
    if (!micAutoRef.current) return;
    if (mic.phase === 'holding') {
      micAutoRef.current = false;
      dispatchMic({ type: 'move', dx: 0, dy: -MIC_HANDSFREE_DP * 2 });
    } else if (mic.phase === 'idle') {
      micAutoRef.current = false;
    }
  }, [mic.phase, dispatchMic]);
  const placeholderName = ready ? (activeChatName ?? '').trim() : '';
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const letterSize = typeScale.message.fontSize * fontScale;
  const messagePlaceholder = ready ? composerPlaceholder(activeChatName) : 'Loading…';

  // A new chat and each chat own their attachments; leaving one drops them.
  const composerChatKey = `${composingChat ? 'new' : chat.activeBotId ?? 'main'}`;
  const lastTypedDraftRef = useRef(draft);
  const lastSyncedDraftRef = useRef(draft);
  const prevExternalDraftRef = useRef(draft);
  const lastInputChatKeyRef = useRef(composerChatKey);
  const [localEmpty, setLocalEmpty] = useState(!draft);
  const [localRtl, setLocalRtl] = useState(isPersianText(draft));
  const [inputSyncNonce, setInputSyncNonce] = useState(0);
  // The field is uncontrolled (TASK-18-POLISH 2): only a real programmatic
  // change (clear after send, fillComposer, voice insert, chat switch) reaches
  // the native EditText. On React Native Fabric, setNativeProps({ text }) is a
  // no-op, so we use clear() for empty drafts and bump inputSyncNonce for
  // programmatic fills without ever touching the native view while typing.
  useEffect(() => {
    const sync = shouldSyncNativeText({
      externalDraft: draft,
      prevExternalDraft: prevExternalDraftRef.current,
      lastTypedDraft: lastTypedDraftRef.current,
      lastSyncedDraft: lastSyncedDraftRef.current,
      chatKey: composerChatKey,
      prevChatKey: lastInputChatKeyRef.current,
    });
    if (sync) {
      if (!draft) {
        inputRef.current?.clear();
      }
      inputRef.current?.setNativeProps({ text: draft });
      setInputSyncNonce((n) => n + 1);
      lastSyncedDraftRef.current = draft;
      lastTypedDraftRef.current = draft;
      setLocalEmpty(!draft);
      setLocalRtl(isPersianText(draft));
    }
    prevExternalDraftRef.current = draft;
    lastInputChatKeyRef.current = composerChatKey;
  }, [draft, composerChatKey]);
  const lastComposerChatKey = useRef(composerChatKey);
  useEffect(() => {
    if (lastComposerChatKey.current === composerChatKey) return;
    lastComposerChatKey.current = composerChatKey;
    setAttachments([]);
    setAttachMenu(false);
    setCameraSettings(false);
    setError(null);
  }, [composerChatKey]);
  const replyTarget = useMemo(() => {
    if (!chat.replyToId) return null;
    const chatName = chat.activeBotId
      ? bots.find((bot) => bot.id === chat.activeBotId)?.name ?? 'Chat'
      : 'My Agent';
    const saved = allMessages(chat).find((message) => message.id === chat.replyToId);
    if (saved) {
      const attachment = replyAttachment(saved);
      return {
        role: saved.role,
        text: saved.displayText || saved.text || attachment?.name || 'Attachment',
        chatName,
        attachment,
      };
    }
    const local = chat.outgoing.find((item) => item.clientMessageId === chat.replyToId);
    if (local) return { role: 'user' as const, text: local.displayText, chatName };
    const outgoingSaved = chat.outgoing.find((item) => item.serverMessageId === chat.replyToId);
    if (outgoingSaved) return { role: 'user' as const, text: outgoingSaved.displayText, chatName };
    return null;
  }, [chat, bots]);

  const failed = useMemo(() => {
    if (composingChat) {
      return composingOutgoing && composingOutgoing.status === 'failed' ? composingOutgoing : undefined;
    }
    return latestFailed(chat.outgoing);
  }, [chat.outgoing, composingChat, composingOutgoing]);
  const canSend = (Boolean(draft.trim()) || attachments.length > 0) && !uploading && mic.phase === 'idle' && ready;

  const resetAudioMode = useCallback(async () => {
    try {
      await applyAudioMode({ allowsRecording: false, playsInSilentMode: true });
    } catch {
      // The audio mode could not be reset; the next recording tries again.
    }
  }, []);

  const stopRecorder = useCallback(async () => {
    try {
      await recorder.stop();
    } catch {
      // The recorder may already be stopped.
    }
  }, [recorder]);

  // Stop the recorder and reset the audio mode when the composer goes away.
  useEffect(
    () => () => {
      if (localSpeechRef.current && speechModule) {
        void speechModule.cancel().catch(() => undefined);
      }
      if (micRef.current.phase !== 'idle') {
        try {
          void Promise.resolve(recorder.stop()).catch(() => undefined);
        } catch {
          // The recorder may already be stopped.
        }
      }
      void applyAudioMode({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    },
    [recorder, speechModule],
  );

  // Touch taken away by the system (call, notification shade, screen off, app
  // in the background) or leaving the chat stops the microphone and keeps what
  // was recorded as hands-free paused with Cancel and Send (TASK-19C 1).
  const interruptMic = useCallback(() => {
    dispatchMic({ type: 'interrupt', durationMs: durationRef.current });
  }, [dispatchMic]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active' && !permissionPromptRef.current) interruptMic();
    });
    return () => subscription.remove();
  }, [interruptMic]);

  useFocusEffect(
    useCallback(
      () => () => {
        interruptMic();
      },
      [interruptMic],
    ),
  );

  // The OS stops the recorder unexpectedly (for example a call takes the
  // microphone): keep the file as hands-free paused, never leave it recording.
  useEffect(() => {
    if (recorderState.isRecording) {
      sawRecordingRef.current = true;
      return;
    }
    if ((mic.phase === 'holding' || mic.phase === 'handsfree') && sawRecordingRef.current) {
      sawRecordingRef.current = false;
      durationRef.current = Math.max(durationRef.current, recorderState.durationMillis || 0);
      dispatchMic({ type: 'terminate', durationMs: durationRef.current });
    }
  }, [recorderState.isRecording, recorderState.durationMillis, mic.phase, dispatchMic]);

  // Events of the on-phone recognizer: level, text (commit, replace, partial,
  // eou words), error and interrupted. Events of an old start are ignored.
  useEffect(() => {
    if (!speechModule || !localSpeechAvailable) return undefined;
    const accept = (id: unknown): boolean => {
      if (typeof id !== 'number' || !Number.isFinite(id) || id <= 0) return false;
      if (id === currentSpeechIdRef.current) return true;
      if (startPendingRef.current && currentSpeechIdRef.current === 0) {
        currentSpeechIdRef.current = id;
        startPendingRef.current = false;
        return true;
      }
      return false;
    };
    const subscriptions = [
      speechModule.addListener('level', (event) => {
        const payload = event as SpeechLevelPayload;
        if (!accept(payload?.id)) return;
        if (typeof payload.level === 'number' && Number.isFinite(payload.level)) {
          nativeLevelRef.current = payload.level;
        }
        if (typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs)) {
          durationRef.current = Math.max(durationRef.current, payload.durationMs);
          if (payload.durationMs >= MAX_RECORDING_MS) {
            const phase = micRef.current.phase;
            if (phase === 'holding' || phase === 'handsfree') {
              dispatchMic({ type: 'maxLength', durationMs: durationRef.current });
            }
          }
        }
      }),
      speechModule.addListener('text', (event) => {
        const payload = event as SpeechTextPayload;
        if (!accept(payload?.id)) return;
        const next = applySpeechEventForSession(speechTextRef.current, currentSpeechIdRef.current, payload);
        if (next === speechTextRef.current) return;
        speechTextRef.current = next;
        setSpeechText(next);
      }),
      speechModule.addListener('error', (event) => {
        const payload = event as SpeechErrorPayload;
        if (!accept(payload?.id)) return;
        const message = payload.message || 'Speech to text stopped. Try again.';
        setError(message);
        // Keep the words so far and free the microphone at once.
        savedFinalRef.current = speechFinalText(speechTextRef.current);
        void speechModule.cancel().catch(() => undefined);
        const phase = micRef.current.phase;
        if (phase === 'starting') {
          startPendingRef.current = false;
          currentSpeechIdRef.current = 0;
          localSpeechRef.current = false;
          dispatchMic({ type: 'startFailed' });
        } else if (phase === 'holding' || phase === 'handsfree') {
          dispatchMic({ type: 'terminate', durationMs: durationRef.current });
        }
      }),
      speechModule.addListener('interrupted', (event) => {
        const payload = event as SpeechInterruptedPayload;
        if (!accept(payload?.id)) return;
        if (typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs)) {
          durationRef.current = Math.max(durationRef.current, payload.durationMs);
        }
        dispatchMic({ type: 'interrupt', durationMs: durationRef.current });
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [speechModule, localSpeechAvailable, dispatchMic]);

  const uploadOne = useCallback(
    async (file: { uri: string; name: string; type: string }) => {
      uploadCounter.current += 1;
      const key = `upload-${uploadCounter.current}`;
      setPendingUploads((current) => [...current, { key, name: file.name }]);
      setError(null);
      try {
        const artifact = await uploadAttachment(file);
        if (!cancelledUploads.current.has(key)) {
          setAttachments((current) =>
            current.some((entry) => entry.id === artifact.id) ? current : [...current, artifact],
          );
        }
      } catch (uploadError) {
        if (!cancelledUploads.current.has(key)) {
          setError(uploadError instanceof Error ? uploadError.message : 'The file could not be uploaded.');
        }
      } finally {
        cancelledUploads.current.delete(key);
        setPendingUploads((current) => current.filter((entry) => entry.key !== key));
      }
    },
    [uploadAttachment],
  );

  const cancelUpload = useCallback((key: string) => {
    cancelledUploads.current.add(key);
    setPendingUploads((current) => current.filter((entry) => entry.key !== key));
  }, []);

  const pickCamera = useCallback(async () => {
    setAttachMenu(false);
    setCameraSettings(false);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setCameraSettings(true);
        setError('Camera access is off. Allow it in Android settings to take a photo.');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      const name = asset.fileName ?? `photo-${Date.now()}.jpg`;
      const type = asset.mimeType ?? (name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
      await uploadOne({ uri: asset.uri, name, type });
    } catch {
      setError('The camera did not open. Try again.');
    }
  }, [uploadOne]);

  // A photo taken by the camera while Android closed the app comes back here.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const pending = await ImagePicker.getPendingResultAsync();
          if (cancelled || !pending || !('canceled' in pending) || pending.canceled) return;
          const asset = pending.assets?.[0];
          if (!asset) return;
          const name = asset.fileName ?? `photo-${Date.now()}.jpg`;
          const type = asset.mimeType ?? (name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
          await uploadOne({ uri: asset.uri, name, type });
        } catch {
          // No pending result.
        }
      })();
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Run once when the composer mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickPhotos = useCallback(async () => {
    setAttachMenu(false);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError('Photo access is off. Allow it in Android settings to attach images.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.8,
        allowsMultipleSelection: true,
        selectionLimit: MAX_PHOTOS,
      });
      if (result.canceled) return;
      const assets = result.assets.slice(0, MAX_PHOTOS);
      for (const asset of assets) {
        const name = asset.fileName ?? `photo-${Date.now()}.jpg`;
        const type = asset.mimeType ?? (name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
        // One photo at a time: never more than one file in memory (TASK-19D 1).
        await uploadOne({ uri: asset.uri, name, type });
      }
    } catch {
      setError('The photo picker did not open. Try again.');
    }
  }, [uploadOne]);

  const pickVideos = useCallback(async () => {
    setAttachMenu(false);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError('Photo and video access is off. Allow it in Android settings to attach videos.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['videos'],
        allowsMultipleSelection: true,
        selectionLimit: MAX_VIDEOS,
      });
      if (result.canceled) return;
      for (const asset of result.assets.slice(0, MAX_VIDEOS)) {
        if (typeof asset.fileSize === 'number' && asset.fileSize > MAX_FILE_BYTES) {
          alert(
            'This video is too large',
            `${asset.fileName ?? 'The video'} is larger than the 90 MB limit for one file and was not attached.`,
          );
          continue;
        }
        const name = asset.fileName ?? `video-${Date.now()}.mp4`;
        const type = asset.mimeType ?? 'video/mp4';
        // One video at a time: never more than one file in memory (TASK-19D 1).
        await uploadOne({ uri: asset.uri, name, type });
      }
    } catch {
      setError('The video picker did not open. Try again.');
    }
  }, [uploadOne]);

  const pickFiles = useCallback(async () => {
    setAttachMenu(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
      if (result.canceled) return;
      for (const asset of result.assets.slice(0, MAX_FILES)) {
        if (typeof asset.size === 'number' && asset.size > MAX_FILE_BYTES) {
          alert(
            'This file is too large',
            `${asset.name} is larger than the 90 MB limit for one file and was not attached.`,
          );
          continue;
        }
        // One file at a time: never more than one file in memory (TASK-19D 1).
        await uploadOne({
          uri: asset.uri,
          name: asset.name,
          type: asset.mimeType ?? 'application/octet-stream',
        });
      }
    } catch {
      setError('The file picker did not open. Try again.');
    }
  }, [uploadOne]);

  const submit = useCallback(async () => {
    if (micRowShown || !ready || submittingRef.current) return;
    const text = draft;
    const ids = attachments.map((artifact) => artifact.id);
    if (!text.trim() && !ids.length) return;
    submittingRef.current = true;
    try {
      feelHaptic('send');
      const replyTo = chat.replyToId;
      inputRef.current?.clear();
      lastTypedDraftRef.current = '';
      lastSyncedDraftRef.current = '';
      setLocalEmpty(true);
      setLocalRtl(false);
      setInputSyncNonce((n) => n + 1);
      setDraft('');
      setAttachments([]);
      setReplyTo(null);
      setError(null);
      await sendText({
        text,
        attachmentIds: ids.length ? ids : undefined,
        attachments: ids.length ? attachments : undefined,
        replyToId: replyTo,
      });
    } finally {
      submittingRef.current = false;
    }
  }, [attachments, chat.replyToId, draft, micRowShown, ready, sendText, setDraft, setReplyTo]);

  // Clears the live words and the session id of an on-phone recording.
  const clearLocalSpeech = useCallback(() => {
    localSpeechRef.current = false;
    currentSpeechIdRef.current = 0;
    startPendingRef.current = false;
    savedFinalRef.current = null;
    nativeLevelRef.current = null;
    durationRef.current = 0;
    speechTextRef.current = emptySpeechText;
    setSpeechText(emptySpeechText);
  }, []);

  // The final words of an on-phone recording; the module's stop() gives them.
  const localFinalText = useCallback(async (): Promise<string> => {
    if (savedFinalRef.current !== null) return savedFinalRef.current;
    let text = '';
    try {
      if (speechModule) text = await speechModule.stop();
    } catch {
      // The session may already be finished; the live words stand in.
    }
    if (!text) text = speechFinalText(speechTextRef.current);
    savedFinalRef.current = text;
    return text;
  }, [speechModule]);

  const beginRecording = useCallback(async () => {
    setError(null);
    // On-phone speech to text (TASK-19T): the module owns the microphone and the session.
    if (localSpeechAvailable && speechModule) {
      try {
        permissionPromptRef.current = true;
        let permission: { granted: boolean };
        try {
          permission = await requestRecordingPermissionsAsync();
        } finally {
          permissionPromptRef.current = false;
        }
        if (micRef.current.phase !== 'starting') return;
        if (!permission.granted) {
          dispatchMic({ type: 'startFailed' });
          setError('Microphone access is off. Allow it in Android settings to record a voice message.');
          return;
        }
        await ensureSpeechLanguageLoaded();
        const language = getSpeechLanguageChoice();
        speechTextRef.current = emptySpeechText;
        setSpeechText(emptySpeechText);
        savedFinalRef.current = null;
        nativeLevelRef.current = null;
        durationRef.current = 0;
        localSpeechRef.current = true;
        currentSpeechIdRef.current = 0;
        startPendingRef.current = true;
        const id = await speechModule.start({ language });
        currentSpeechIdRef.current = id;
        startPendingRef.current = false;
        feelHaptic('start');
        dispatchMic({ type: 'started' });
      } catch (caught) {
        startPendingRef.current = false;
        localSpeechRef.current = false;
        currentSpeechIdRef.current = 0;
        if (micRef.current.phase === 'starting') dispatchMic({ type: 'startFailed' });
        setError(
          caught instanceof Error && caught.message
            ? caught.message
            : 'Could not start speech to text. Check microphone access and try again.',
        );
      }
      return;
    }
    // Old way: sound to the PC (only when the module is not on the device).
    // Say it before recording, not after (TASK-19A 4).
    if (speechMissing) {
      dispatchMic({ type: 'startFailed' });
      setError('Your PC has no speech to text, so voice messages cannot be turned into text yet.');
      return;
    }
    try {
      permissionPromptRef.current = true;
      let permission: { granted: boolean };
      try {
        permission = await requestRecordingPermissionsAsync();
      } finally {
        permissionPromptRef.current = false;
      }
      if (micRef.current.phase !== 'starting') return;
      if (!permission.granted) {
        dispatchMic({ type: 'startFailed' });
        setError('Microphone access is off. Allow it in Android settings to record a voice message.');
        return;
      }
      await applyAudioMode({ allowsRecording: true, playsInSilentMode: true });
      if (micRef.current.phase !== 'starting') {
        void resetAudioMode();
        return;
      }
      await recorder.prepareToRecordAsync();
      if (micRef.current.phase !== 'starting') {
        void resetAudioMode();
        return;
      }
      recorder.record();
      sawRecordingRef.current = false;
      durationRef.current = 0;
      feelHaptic('start');
      dispatchMic({ type: 'started' });
    } catch {
      if (micRef.current.phase === 'starting') dispatchMic({ type: 'startFailed' });
      setError('Could not start recording. Check microphone access and try again.');
      void resetAudioMode();
    }
  }, [dispatchMic, localSpeechAvailable, recorder, resetAudioMode, speechModule, speechMissing]);

  const cancelRecording = useCallback(async () => {
    feelHaptic('cancel');
    if (localSpeechRef.current) {
      if (speechModule) void speechModule.cancel().catch(() => undefined);
      clearLocalSpeech();
      return;
    }
    await stopRecorder();
    await resetAudioMode();
    sawRecordingRef.current = false;
    durationRef.current = 0;
  }, [clearLocalSpeech, resetAudioMode, speechModule, stopRecorder]);

  // Stop the microphone but keep the file: hands-free paused with Cancel and Send.
  const pauseRecording = useCallback(async () => {
    if (localSpeechRef.current) {
      // The microphone is already freed; keep the final words for Done or Send.
      if (savedFinalRef.current === null) {
        savedFinalRef.current = await localFinalText();
      }
      return;
    }
    await stopRecorder();
    await resetAudioMode();
    sawRecordingRef.current = false;
  }, [localFinalText, resetAudioMode, stopRecorder]);

  const sendRecording = useCallback(async () => {
    if (sendingVoiceRef.current) return;
    sendingVoiceRef.current = true;
    feelHaptic('send');
    try {
      if (localSpeechRef.current) {
        // Release of a hold or Send of hands-free: send the words as a normal text message.
        const finalText = await localFinalText();
        clearLocalSpeech();
        const plan = planSpeechFinish({ finalText, draft: chat.draft, button: 'send' });
        if (plan.kind === 'empty') {
          setError(NO_SPEECH_MESSAGE);
          return;
        }
        const replyTo = chat.replyToId;
        setError(null);
        setDraft('');
        setReplyTo(null);
        await sendText({ text: plan.text ?? '', replyToId: replyTo });
        return;
      }
      await stopRecorder();
      const uri = recorder.uri;
      await resetAudioMode();
      sawRecordingRef.current = false;
      durationRef.current = 0;
      if (!uri) {
        setError('The recording was empty. Try again.');
        return;
      }
      try {
        const file = new ExpoFile(uri);
        if (file.exists && file.size > MAX_AUDIO_BYTES) {
          setError('The recording is larger than 25 MB and was not sent. Record a shorter message.');
          return;
        }
      } catch {
        // If the size cannot be read, the server still enforces the limit.
      }
      const replyTo = chat.replyToId;
      setReplyTo(null);
      await sendVoice({ uri, name: `voice-message-${Date.now()}.m4a`, type: 'audio/mp4' }, replyTo);
    } catch {
      setError('The voice message could not be sent. Try again.');
    } finally {
      sendingVoiceRef.current = false;
    }
  }, [
    chat.draft,
    chat.replyToId,
    clearLocalSpeech,
    localFinalText,
    recorder,
    resetAudioMode,
    sendText,
    sendVoice,
    setDraft,
    setReplyTo,
    stopRecorder,
  ]);

  // Done of hands-free speech (TASK-19T): put the words into the field to read and correct.
  const doneRecording = useCallback(async () => {
    if (!localSpeechRef.current) return;
    const finalText = await localFinalText();
    clearLocalSpeech();
    const plan = planSpeechFinish({ finalText, draft: chat.draft, button: 'done' });
    if (plan.kind === 'empty') {
      // Stop with no words returns to idle cleanly; only Send shows the no-speech message.
      setError(null);
      return;
    }
    setError(null);
    setDraft(plan.text ?? '');
    inputRef.current?.focus();
  }, [chat.draft, clearLocalSpeech, localFinalText, setDraft]);

  // Effects the state machine asks for: start, send, done, cancel, or stop and keep paused.
  effectHandlersRef.current = (effect: MicEffect) => {
    if (effect === 'start') void beginRecording();
    else if (effect === 'send') void sendRecording();
    else if (effect === 'cancel') void cancelRecording();
    else if (effect === 'pause') void pauseRecording();
    else if (effect === 'done') void doneRecording();
  };

  // Stop at the longest recording the server allows and wait for Send (TASK-19C 1).
  useEffect(() => {
    if (mic.phase !== 'holding' && mic.phase !== 'handsfree') return;
    if (recorderState.durationMillis < MAX_RECORDING_MS) return;
    durationRef.current = Math.max(durationRef.current, recorderState.durationMillis);
    dispatchMic({ type: 'maxLength', durationMs: durationRef.current });
  }, [recorderState.durationMillis, mic.phase, dispatchMic]);

  // Live level tick while the microphone is on (also keeps the bars alive without a meter).
  const micAudible = mic.phase === 'holding' || mic.phase === 'handsfree';
  useEffect(() => {
    if (!micAudible) return undefined;
    const timer = setInterval(() => setLevelTick((tick) => tick + 1), 110);
    return () => clearInterval(timer);
  }, [micAudible]);

  const micPan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) => {
          const phase = micRef.current.phase;
          const claims = (phase === 'starting' || phase === 'holding') && Math.hypot(gesture.dx, gesture.dy) > 8;
          if (claims) micPanActiveRef.current = true;
          return claims;
        },
        onPanResponderMove: (_event, gesture) => {
          dispatchMic({ type: 'move', dx: gesture.dx, dy: gesture.dy });
        },
        onPanResponderRelease: (event) => {
          micPanActiveRef.current = false;
          // The release time comes from the touch event itself (TASK-19D 2).
          dispatchMic({ type: 'release', at: micEventAt(event?.nativeEvent?.timestamp, Date.now()) });
        },
        // The system took the touch (call, shade, gesture): stop the mic and keep the file paused.
        onPanResponderTerminate: () => {
          micPanActiveRef.current = false;
          dispatchMic({ type: 'terminate', durationMs: durationRef.current });
        },
        onPanResponderTerminationRequest: () => false,
      }),
    [dispatchMic],
  );

  const onMicPressIn = useCallback(
    (event?: GestureResponderEvent) => {
      if (!ready || uploading || micRef.current.phase !== 'idle') return;
      micPanActiveRef.current = false;
      durationRef.current = 0;
      // The press time comes from the touch event, not from when JS runs it (TASK-19D 2).
      dispatchMic({ type: 'pressIn', at: micEventAt(event?.nativeEvent?.timestamp, Date.now()) });
    },
    [ready, uploading, dispatchMic],
  );

  const onMicPressOut = useCallback(
    (event?: GestureResponderEvent) => {
      if (micPanActiveRef.current) return; // the pan responder handles the release after a slide
      dispatchMic({ type: 'release', at: micEventAt(event?.nativeEvent?.timestamp, Date.now()) });
    },
    [dispatchMic],
  );

  // Live words of on-phone speech: direction follows the words, the timer and bars follow the source.
  const speechDraftText = localSpeechMode ? appendSpokenText(draft, speechShown.settled) : '';
  const speechFullText = localSpeechMode ? appendSpokenText(draft, speechShown.full) : '';
  const hasSpeechText = localSpeechMode && speechFullText.trim().length > 0;
  const speechDir = useMemo(() => directionStyle(speechFullText), [speechFullText]);
  const speechLayout = speechRowLayout({ text: speechShown.full, phase: mic.phase === 'idle' ? 'handsfree' : mic.phase });
  const speechActions = speechActionRowLabels({
    phase: mic.phase === 'idle' ? 'handsfree' : mic.phase,
    localSpeechMode,
  });
  const voiceSendEnabled = !localSpeechMode || Boolean(speechShown.full.trim() || draft.trim());
  const localDurationMs = localSpeechMode ? durationRef.current : recorderState.durationMillis;
  const rowDurationMs =
    mic.phase === 'paused' ? (localSpeechMode ? localDurationMs || mic.pausedAtMs : mic.pausedAtMs) : localDurationMs;

  const chatEmpty = composingChat
    ? !composingOutgoing
    : allMessages(chat).length === 0 && chat.outgoing.length === 0;

  return (
    <View
      style={{
        backgroundColor: colors.background,
        paddingHorizontal: spacing.lg,
        paddingTop: spacing.sm,
        paddingBottom: bottomPad,
        gap: spacing.sm,
      }}
    >
      {failed ? (
        <View
          accessibilityRole="alert"
          style={{
            borderRadius: radii.card,
            borderWidth: hairline,
            borderColor: colors.error,
            backgroundColor: colors.errorSurface,
            padding: spacing.md,
            gap: spacing.sm,
          }}
        >
          <Text style={{ ...typeScale.secondaryMedium, color: colors.error, fontFamily: fonts.semibold }}>
            Not sent
          </Text>
          <Text style={{ ...typeScale.secondary, color: colors.error }}>
            {failed.error || 'The message was not sent.'}
          </Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Button
              label="Try again"
              variant="outline"
              fullWidth={false}
              onPress={() => void (composingChat ? retryNewChat() : retryMessage(failed.clientMessageId))}
              style={{ borderColor: colors.error }}
            />
            {failed.errorKind === 'no_model' ? (
              <Button label="Open Model" fullWidth={false} onPress={() => router.push('/model')} />
            ) : null}
            {!failed.errorKind && /openrouter|open.?router|no key|key is not set|add.*key/i.test(failed.error ?? '') ? (
              <Button
                label="Connect OpenRouter"
                fullWidth={false}
                onPress={() => {
                  if (connectBusy) return;
                  setConnectBusy(true);
                  void connectOpenRouterNow(api)
                    .then((connected) => {
                      if (connected) void retryMessage(failed.clientMessageId);
                    })
                    .catch((caught: unknown) => {
                      setError(caught instanceof Error ? caught.message : 'Could not open OpenRouter. Try again.');
                    })
                    .finally(() => setConnectBusy(false));
                }}
              />
            ) : null}
            <Button
              label="Remove"
              variant="ghost"
              fullWidth={false}
              onPress={() => (composingChat ? clearNewChatFailed() : removeOutgoing(failed.clientMessageId))}
            />
          </View>
        </View>
      ) : null}

      {attachments.length || uploading ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {attachments.map((artifact) => (
            <View
              key={artifact.id}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: colors.surfaceSage,
                borderRadius: radii.pill,
                paddingLeft: spacing.md,
                minHeight: touchTarget,
                maxWidth: '100%',
              }}
            >
              {isImageMime(artifact.mimeType, artifact.name) ? (
                <Pressable
                  accessibilityRole="imagebutton"
                  accessibilityLabel={`View ${artifact.name} before sending`}
                  onPress={() => openComposerPicture(artifact)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, maxWidth: 220 }}
                >
                  <ImageIcon size={20} color={colors.ink} strokeWidth={1.75} />
                  <Text numberOfLines={1} style={{ ...typeScale.secondary, color: colors.ink, flexShrink: 1 }}>
                    {artifact.name}
                  </Text>
                </Pressable>
              ) : (
                <Text numberOfLines={1} style={{ ...typeScale.secondary, color: colors.ink, maxWidth: 200 }}>
                  {artifact.name}
                </Text>
              )}
              <IconButton
                label={`Remove ${artifact.name}`}
                onPress={() => setAttachments((current) => current.filter((entry) => entry.id !== artifact.id))}
                icon={<X size={22} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            </View>
          ))}
          {uploading ? <Caption style={{ alignSelf: 'center' }}>Uploading…</Caption> : null}
        </View>
      ) : null}

      {error ? (
        <View style={{ gap: spacing.xs }}>
          <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
            {error}
          </Text>
          {cameraSettings ? (
            <Button
              label="Open settings"
              variant="outline"
              fullWidth={false}
              onPress={() => void Linking.openSettings().catch(() => undefined)}
            />
          ) : null}
        </View>
      ) : null}

      {pendingUploads.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {pendingUploads.map((entry) => (
            <View
              key={entry.key}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: colors.surfaceSage,
                borderRadius: radii.pill,
                paddingLeft: spacing.md,
                minHeight: touchTarget,
                maxWidth: '100%',
              }}
            >
              <Text numberOfLines={1} style={{ ...typeScale.secondary, color: colors.inkMuted, maxWidth: 180 }}>
                Uploading {entry.name}…
              </Text>
              <IconButton
                label={`Remove uploading ${entry.name}`}
                onPress={() => cancelUpload(entry.key)}
                icon={<X size={22} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            </View>
          ))}
        </View>
      ) : null}

      <FloatingMenu
        visible={attachMenu && !micRowShown}
        onClose={() => setAttachMenu(false)}
        title="Add a photo, video or file"
        placement="above-left"
        anchor={attachAnchor}
        dismissKeyboard={false}
        items={[
          { key: 'camera', label: 'Camera', Icon: Camera, onPress: () => void pickCamera() },
          { key: 'photos', label: 'Photos', Icon: ImageIcon, onPress: () => void pickPhotos() },
          { key: 'videos', label: 'Videos', Icon: Video, onPress: () => void pickVideos() },
          { key: 'files', label: 'Files', Icon: FolderOpen, onPress: () => void pickFiles() },
        ]}
      />

      {chatEmpty && !micRowShown ? (
        <Text style={{ ...typeScale.caption, color: colors.inkMuted, textAlign: 'center' }}>
          {EMPTY_CHAT_NOTE}
        </Text>
      ) : null}

      <View
        ref={composerRowRef}
        style={{
          borderRadius: radii.input,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surface,
          overflow: 'hidden',
          opacity: ready ? 1 : 0.6,
        }}
      >
        {micRowShown ? (
          <View
            accessible
            accessibilityLabel={
              mic.phase === 'paused'
                ? `Paused, ${formatTimer(rowDurationMs)}`
                : `Recording ${formatTimer(rowDurationMs)}`
            }
            style={{
              paddingLeft: spacing.md,
              paddingRight: spacing.md,
              paddingTop: spacing.sm,
            }}
          >
            <ScrollView
              ref={speechScrollRef}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => speechScrollRef.current?.scrollToEnd({ animated: false })}
              style={{ maxHeight: SPEECH_MAX_LINES * SPEECH_LINE_HEIGHT }}
            >
              {hasSpeechText ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={{
                    ...typeScale.message,
                    color: colors.ink,
                    fontFamily:
                      Platform.OS === 'android' ? fonts.persian : isPersianText(speechFullText) ? fonts.persian : fonts.body,
                    writingDirection: speechDir.writingDirection,
                    textAlign: speechDir.textAlign,
                  }}
                >
                  {speechDraftText}
                  {speechShown.open ? (
                    <Text style={{ color: colors.ink, opacity: 0.55 }}>
                      {speechDraftText ? ' ' : ''}
                      {speechShown.open}
                    </Text>
                  ) : null}
                </Text>
              ) : (
                <Text style={{ ...typeScale.message, color: colors.inkMuted }}>
                  {mic.phase === 'paused' ? `Paused · ${formatTimer(rowDurationMs)}` : 'Listening…'}
                </Text>
              )}
            </ScrollView>
          </View>
        ) : null}
        <View
          style={
            micRowShown
              ? {
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingHorizontal: spacing.sm,
                  paddingBottom: spacing.xs,
                  gap: spacing.sm,
                }
              : { flexDirection: 'row', alignItems: 'center', gap: 2 }
          }
        >
          {/* Left part changes with the state; the microphone view below stays mounted
              in the same place from press to release (TASK-19C 1). */}
          {micRowShown ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 1 }}>
              <View
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 5,
                  backgroundColor: mic.phase === 'paused' ? colors.attention : colors.error,
                }}
              />
              {speechLayout.holdingOnly ? (
                <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted, flexShrink: 1 }}>
                  {speechActions.hint}
                </Text>
              ) : (
                <>
                  <View
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 22, width: 34 }}
                  >
                    {micLevelBars(localSpeechMode ? nativeLevelRef.current : recorderState.metering, levelTick).map(
                      (value, index) => (
                        <View
                          key={index}
                          style={{ width: 4, height: Math.max(3, Math.round(value * 20)), borderRadius: 2, backgroundColor: colors.accent }}
                        />
                      ),
                    )}
                  </View>
                  <Text
                    numberOfLines={1}
                    accessibilityLiveRegion="polite"
                    style={{ ...typeScale.caption, color: colors.inkMuted, flexShrink: 0 }}
                  >
                    {formatTimer(rowDurationMs)}
                  </Text>
                </>
              )}
            </View>
          ) : (
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 2, minWidth: 0 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={attachMenu ? 'Close menu' : 'Add a photo, video or file'}
            accessibilityState={{ disabled: !ready }}
            disabled={!ready}
            onPress={() => {
              if (attachMenu) {
                setAttachMenu(false);
                return;
              }
              const node = composerRowRef.current;
              if (node && typeof node.measureInWindow === 'function') {
                node.measureInWindow((x, y) => {
                  setAttachAnchor({ left: x, top: y });
                  setAttachMenu(true);
                });
              } else {
                setAttachMenu(true);
              }
            }}
            android_ripple={{ color: 'transparent' }}
            style={({ pressed }) => ({
              width: touchTarget,
              height: touchTarget,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radii.pill,
              backgroundColor: 'transparent',
              opacity: !ready ? 0.4 : pressed ? 0.65 : 1,
            })}
          >
            {attachMenu ? (
              <X size={22} color={colors.ink} strokeWidth={1.75} />
            ) : (
              <Plus size={22} color={colors.ink} strokeWidth={1.75} />
            )}
          </Pressable>
          <View style={{ flex: 1, paddingVertical: 2 }}>
            {replyTarget ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.sm,
                  backgroundColor: colors.surfaceSage,
                  borderBottomWidth: hairline,
                  borderColor: colors.line,
                  paddingLeft: spacing.md,
                  minHeight: 44,
                }}
              >
                {replyTarget.attachment?.isImage ? (
                  <Image
                    source={makeImageSource(replyTarget.attachment.url)}
                    style={{ width: 30, height: 30, borderRadius: 6 }}
                    resizeMode="cover"
                    accessibilityLabel={`Attached image: ${replyTarget.attachment.name}`}
                    accessibilityIgnoresInvertColors
                  />
                ) : replyTarget.attachment ? (
                  <FileText size={20} color={colors.inkMuted} strokeWidth={1.75} />
                ) : null}
                <View style={{ flex: 1, gap: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Replying to</Text>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {replyTarget.role === 'user' ? 'yourself' : replyTarget.chatName}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={{
                      ...typeScale.secondary,
                      color: colors.ink,
                      fontFamily: isPersianText(replyTarget.text) ? fonts.persian : fonts.body,
                      writingDirection: directionStyle(replyTarget.text).writingDirection,
                      textAlign: directionStyle(replyTarget.text).textAlign,
                      flexShrink: 1,
                    }}
                  >
                    {replyTarget.attachment && !replyTarget.attachment.isImage
                      ? truncate(replyTarget.attachment.name, 100)
                      : truncate(replyTarget.text, 100)}
                  </Text>
                </View>
                <IconButton
                  label="Cancel reply"
                  onPress={() => setReplyTo(null)}
                  icon={<X size={20} color={colors.inkMuted} strokeWidth={1.75} />}
                />
              </View>
            ) : null}
            <View style={{ position: 'relative' }}>
              {localEmpty ? (
                <View
                  pointerEvents="none"
                  accessible={false}
                  importantForAccessibility="no-hide-descendants"
                  style={{
                    position: 'absolute',
                    top: spacing.sm,
                    left: spacing.md,
                    right: spacing.md,
                    flexDirection: 'row',
                  }}
                >
                  <Text style={{ ...typeScale.message, color: colors.inkMuted }}>
                    {placeholderName ? 'Message ' : messagePlaceholder}
                  </Text>
                  {placeholderName ? (
                    <Text
                      numberOfLines={1}
                      style={{
                        ...typeScale.message,
                        color: colors.inkMuted,
                        fontFamily: isPersianText(placeholderName) ? fonts.persian : fonts.body,
                        writingDirection: directionStyle(placeholderName).writingDirection,
                        flexShrink: 1,
                      }}
                    >
                      {fitName(placeholderName, windowWidth - 170 - letterSize * 4.5, letterSize)}
                    </Text>
                  ) : null}
                </View>
              ) : null}
              <TextInput
                key={`${composerChatKey}:${inputSyncNonce}`}
                ref={inputRef}
                defaultValue={draft}
                onChangeText={(value) => {
                  lastTypedDraftRef.current = value;
                  lastSyncedDraftRef.current = value;
                  const nowEmpty = !value;
                  const nowRtl = isPersianText(value);
                  setLocalEmpty((current) => (current === nowEmpty ? current : nowEmpty));
                  setLocalRtl((current) => (current === nowRtl ? current : nowRtl));
                  setDraft(value);
                  if (value.trim()) noteTyping();
                }}
                editable={ready}
                accessibilityLabel={messagePlaceholder}
                multiline
                style={{
                  ...typeScale.message,
                  color: colors.ink,
                  // On Android Vazirmatn draws both Latin and Persian letters,
                  // so the Typeface never changes mid-typing.
                  fontFamily:
                    Platform.OS === 'android' ? fonts.persian : localRtl ? fonts.persian : fonts.body,
                  writingDirection: localRtl ? 'rtl' : 'ltr',
                  textAlign: localRtl ? 'right' : 'left',
                  minHeight: touchTarget,
                  maxHeight: 166,
                  paddingHorizontal: spacing.md,
                  paddingTop: spacing.sm,
                  paddingBottom: spacing.sm,
                }}
              />
            </View>
          </View>
            </View>
          )}
          <View
            style={
              micRowShown
                ? { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexShrink: 0 }
                : { flexDirection: 'row', alignItems: 'center', gap: 2 }
            }
          >
            {/* This view owns the touch and never unmounts while recording (TASK-19C 1). */}
            <View {...micPan.panHandlers} style={{ alignItems: 'center', justifyContent: 'center' }}>
              {micRowShown ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Stop recording"
                  onPress={() => {
                    if (localSpeechRef.current) dispatchMic({ type: 'done' });
                    else dispatchMic({ type: 'cancel' });
                  }}
                  android_ripple={{ color: 'transparent' }}
                  style={({ pressed }) => ({
                    width: touchTarget,
                    height: touchTarget,
                    borderRadius: radii.pill,
                    backgroundColor: colors.surfaceSage,
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: pressed ? 0.65 : 1,
                  })}
                >
                  <Square size={16} color={colors.error} fill={colors.error} strokeWidth={2} />
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Voice message"
                  accessibilityHint="Press and hold to record. Release to send. Slide left to cancel. Slide up for hands-free."
                  accessibilityState={{ disabled: uploading || !ready }}
                  disabled={uploading || !ready}
                  onPressIn={onMicPressIn}
                  onPressOut={onMicPressOut}
                  android_ripple={{ color: 'transparent' }}
                  style={({ pressed }) => ({
                    width: touchTarget,
                    height: touchTarget,
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: uploading || !ready ? 0.4 : pressed ? 0.65 : 1,
                  })}
                >
                  <Mic size={22} color={colors.ink} strokeWidth={1.75} />
                </Pressable>
              )}
            </View>
            {micRowShown ? (
              micSendShown ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Send voice message"
                  accessibilityState={{ disabled: !voiceSendEnabled }}
                  disabled={!voiceSendEnabled}
                  onPress={() => dispatchMic({ type: 'send' })}
                  android_ripple={{ color: 'transparent' }}
                  style={({ pressed }) => ({
                    width: touchTarget,
                    height: touchTarget,
                    borderRadius: radii.pill,
                    backgroundColor: colors.primary,
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: !voiceSendEnabled ? 0.4 : pressed ? 0.8 : 1,
                  })}
                >
                  <ArrowUp size={22} color={colors.onPrimary} strokeWidth={1.75} />
                </Pressable>
              ) : null
            ) : canSend ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send message"
              onPress={() => void submit()}
              android_ripple={{ color: 'transparent' }}
              style={({ pressed }) => ({
                width: touchTarget,
                height: touchTarget,
                borderRadius: radii.pill,
                backgroundColor: colors.primary,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <ArrowUp size={22} color={colors.onPrimary} strokeWidth={1.75} />
            </Pressable>
          ) : working ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Stop"
              accessibilityHint="Stops My Agent once"
              accessibilityState={{ disabled: stopping }}
              disabled={stopping}
              onPress={() => {
                if (stopping) return;
                setStopping(true);
                void stopWork().finally(() => setStopping(false));
              }}
              android_ripple={{ color: 'transparent' }}
              style={({ pressed }) => ({
                width: touchTarget,
                height: touchTarget,
                borderRadius: radii.pill,
                backgroundColor: colors.accent,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: stopping ? 0.5 : pressed ? 0.75 : 1,
              })}
            >
              <Square size={18} color={colors.onPrimary} fill={colors.onPrimary} strokeWidth={2} />
            </Pressable>
          ) : null}
          </View>
        </View>
      </View>
    </View>
  );
}

export function showAlert(title: string, message?: string) {
  alert(title, message);
}
