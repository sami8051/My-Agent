import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { AppState as RNAppState } from 'react-native';
import * as Network from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import * as Sharing from 'expo-sharing';
import { fetch as expoFetch } from 'expo/fetch';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Directory, File, Paths } from 'expo-file-system';
import type { File as ExpoFile } from 'expo-file-system';

import {
  ApiClient,
  ApiError,
  MyAppsError,
  createClientFor,
  NOT_REACHABLE_MESSAGE,
} from '../api/client';
import type { UploadFile } from '../api/client';
import {
  forgetSession,
  getBaseUrl,
  getSession,
  loadSession,
  saveSession,
  saveStoredServerAddress,
} from '../api/session';
import type {
  Activity,
  AppState,
  Artifact,
  Bot,
  Message,
  ModelSelection,
  Schedule,
  SubmitMessageRequest,
  SubmitMessageResponse,
} from '../api/types';
import {
  activityForChat,
  botSeenKey,
  chatKey,
  chatReducer,
  initialChatState,
  isAgentWorking,
  isCurrentChatTarget,
  mergeServerBots,
  type ChatState,
} from '../lib/chat-state';
import {
  initialNewChatState,
  newChatChatKey,
  reduceNewChat,
  type NewChatEffect,
  type NewChatEvent,
  type NewChatFirstMessage,
  type NewChatState,
} from '../lib/new-chat-flow';
import { createChatDeleter, type ChatDeleteRunner } from '../lib/chat-delete';
import { deleteKnownApps, readKnownApps, rememberKnownApps, type KnownApp } from './known-apps';
import { deleteHtmlStorage } from './html-storage';
import {
  createApprovalOutgoing,
  createChoiceOutgoing,
  createOrderedOutbox,
  createOutboxWriter,
  createOutgoingText,
  currentSessionStamp,
  deliverOutgoing,
  isPermanentFailure,
  LEGACY_QUEUE_KEYS,
  mergeSavedOutbox,
  restoreSavedOutgoing,
  SAVED_OUTBOX_KEY,
  savedOutgoing,
  sessionIsCurrent,
  splitSavedOutbox,
  withoutSavedOutgoing,
  type Outgoing,
  type OutgoingText,
  type PostError,
  type PostMessage,
  type PostOutcome,
  type SavedOutgoing,
  type SessionStamp,
} from '../lib/outbox';
import { draftKey, moveDraft, updateDraft, type DraftMap } from '../lib/drafts';
import { buildAudioMessagePayload } from '../lib/payloads';
import type { DraftInput } from '../lib/payloads';
import { uuidv4 } from '../lib/ids';
import { resolveDownloadRedirect, serverUrlFor } from '../lib/address';
import { renewUploadsBody, shouldRenewUpload } from '../lib/models-manage';
import { MAX_UPLOAD_BYTES, type MediaJob } from '../lib/make';
import { removeMediaFileFromJobs } from '../lib/library';
import { isImageMime } from '../lib/picture';
import { looksLikeVideoBytes } from '../lib/video.ts';
import { clearVideoRows, clearVideoStops } from '../lib/video-row';
import {
  detectImageKind,
  imageCacheFileName,
  imageDimensions,
  MAX_IMAGE_CACHE_BYTES,
  planCacheEviction,
  svgDimensions,
  type ImageKindInfo,
} from '../lib/image-viewer';
import { clearPictureRows } from '../lib/picture-row';
import { appRingState, type RingState } from '../lib/status';
import {
  flushEarlyDeltas,
  initialStreamState,
  persistedStreams,
  streamReducer,
  type StreamAction,
  type StreamDelta,
} from '../lib/streams';
import { reconnectDelay, SseParser, STREAM_STALE_MS, type SseFrame } from '../lib/sse';
import { StreamStore } from './stream-store';
import { DEFAULT_LAYOUT, layoutForServer, sanitizeLayout, type MyAppLayout } from '../lib/my-apps-layout';
import { parseMyAppsLayout, revisionChanged, type MyAppSummary } from '../lib/my-apps-api';
import { toast } from '../lib/toast';
import { cacheWithItems, cacheWithLayout, cacheWithList } from '../lib/my-apps-cache';
import {
  buildMyAppWidgetPayload,
  buildTodayWidgetItems,
  clearChosenWidgetApp,
  consumePendingWidgetTicks,
  loadChosenWidgetApp,
  saveChosenWidgetApp,
  syncMyAppWidget,
  syncTodayWidget,
  type WidgetReminderInput,
} from '../lib/widgets.ts';
import { chatSeenTarget } from '../lib/messages-announce';
import { KEY_REFUSED_MESSAGE } from '../lib/session-refusal';
import { deleteMyAppsCache, readMyAppsCache, updateMyAppsCache } from './my-apps-cache';
import { clearOwnerStorage } from './owner-storage';
import {
  clearSharedSettingsLocal,
  configureSharedSettings,
  refreshSharedSettings,
  useSharedSettingsValues,
  writeSharedSetting,
} from './shared-settings';
import {
  clearAllNotificationState,
  clearChatNotifications,
  configureNotifications,
  ensureBackgroundTask,
  loadNotificationSettings,
  markChatSeenInApp,
  rescheduleNotificationsForTimeChange,
  syncNotifications,
} from '../notifications';
import {
  buildKeepAliveConfig,
  loadAlwaysActivePreference,
  setAlwaysActiveForeground,
  startAlwaysActive,
  stopAlwaysActive,
  updateAlwaysActiveConfig,
} from '../lib/always-active';

/** Clear text for a failed My apps call. */
function myAppsErrorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

const DRAFTS_KEY = 'myagent.drafts';
const SESSION_CHANGED_MESSAGE = 'The connection changed. The message was not sent.';
const CACHE_FILE = 'last-state.json';
const DOWNLOAD_DIR = 'myagent-files';
const LAST_CHAT_KEY = 'myagent.lastChat';
const SEEN_BOTS_KEY = 'myagent.seenBots';

interface CachedEnvelope {
  baseUrl: string;
  state: AppState;
}

export interface ComposerFill {
  nonce: number;
  text: string;
}

export interface ComposerPictureFill {
  nonce: number;
  artifact: Artifact;
}

export interface DownloadedPicture {
  file: ExpoFile;
  kind: ImageKindInfo;
  size: number;
  dimensions: { width: number; height: number } | null;
  svgText: string | null;
}

interface AppContextValue {
  booting: boolean;
  sessionReady: boolean;
  serverUrl: string | null;
  online: boolean;
  refreshTick: number;
  appState: AppState | null;
  /** Engine schedules (fetched for the morning brief card and settings). */
  schedules: Schedule[];
  /** True while the message field has text (suggestion card hides). */
  composerHasText: boolean;
  chat: ChatState;
  bots: Bot[];
  seenReplies: Record<string, string>;
  activeBotId: string | null;
  appStatus: RingState;
  busy: boolean;
  streamStore: StreamStore;
  composerFill: ComposerFill | null;
  composerPictureFill: ComposerPictureFill | null;
  composerFocusNonce: number;
  composerMicNonce: number;
  focusComposer: () => void;
  requestComposerMic: () => void;
  chooseWidgetApp: (appId: string) => void;
  authError: string | null;
  api: ApiClient;
  myApps: MyAppSummary[];
  myAppsLayout: MyAppLayout;
  myAppsRevision: number;
  myAppsLayoutRevision: number;
  /** Time of the last successful list load from this PC, or null before one. */
  myAppsListLoadedAt: number | null;
  /** The last My apps load error, shown in Library with "Try again". */
  myAppsError: string | null;
  refreshMyAppsIndex: () => Promise<void>;
  /** Saves the tab order through /my-apps/api/layout, with feed and ideas at the end. */
  saveMyAppsLayout: (layout: MyAppLayout) => Promise<void>;
  knownApps: Record<string, KnownApp>;
  /** True while the one-tap new chat is empty and nothing is made on the PC yet. */
  composingChat: boolean;
  composingModel: ModelSelection | null;
  /** The first message of the new chat while it is creating or failed. */
  composingOutgoing: OutgoingText | null;
  hiddenGreetingBots: string[];
  startNewChat: () => void;
  chooseComposingModel: (selection: ModelSelection) => void;
  retryNewChat: () => Promise<void>;
  clearNewChatFailed: () => void;
  deleteChat: (botId: string) => Promise<{ ok: boolean; message?: string }>;
  deleteChats: (
    entries: Array<{ id: string; name: string }>,
  ) => Promise<{ deleted: string[]; failed: Array<{ name: string; reason: string }> }>;
  mediaJobs: MediaJob[];
  refreshMediaJobs: () => Promise<void>;
  /** Drops one deleted media file from the media jobs at once. */
  removeMediaFile: (fileId: string) => void;
  sendMainChatMessage: (text: string) => Promise<boolean>;
  /** The chat screen reports when it is open on the screen. */
  setChatOnScreen: (visible: boolean) => void;

  refreshNow: () => Promise<void>;
  loadOlder: () => Promise<void>;
  openChat: (botId: string | null) => Promise<void>;
  updateChatBot: (
    botId: string,
    change: { name?: string; job?: string; instructions?: string; avatar?: string; model?: ModelSelection },
  ) => Promise<Bot>;
  sendText: (input: { text: string; attachmentIds?: string[]; attachments?: Artifact[]; replyToId?: string | null }) => Promise<void>;
  sendVoice: (file: UploadFile, replyToId?: string | null) => Promise<void>;
  retryMessage: (clientMessageId: string) => Promise<void>;
  removeOutgoing: (clientMessageId: string) => void;
  approve: (message: Message, approved: boolean) => void;
  answerQuestion: (message: Message, choiceIds: string[], customText?: string) => void;
  stopWork: () => Promise<void>;
  setDraft: (text: string) => void;
  setReplyTo: (messageId: string | null) => void;
  uploadAttachment: (file: UploadFile) => Promise<Artifact>;
  fillComposer: (text: string) => void;
  fillComposerPicture: (artifact: Artifact) => void;
  clearAuthError: () => void;
  signInWithSession: (baseUrl: string) => void;
  signOut: () => Promise<void>;
  makeImageSource: (pathOrUrl: string) => { uri: string; headers?: Record<string, string> };
  probeArtifactVideo: (artifactId: string) => Promise<boolean>;
  resolveAppLogo: (input: { slug?: string; name?: string; logoUrl?: string }) => string | undefined;
  downloadArtifact: (artifact: Artifact, onProgress?: (doneBytes: number, totalBytes: number | null) => void) => Promise<ExpoFile>;
  downloadPicture: (artifact: Artifact, cacheId?: string) => Promise<DownloadedPicture>;
  readArtifactText: (artifact: Artifact) => Promise<string>;
  openArtifact: (artifact: Artifact) => Promise<void>;
  shareArtifact: (artifact: Artifact) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

async function readCachedState(baseUrl: string): Promise<AppState | null> {
  try {
    const file = new File(Paths.document, CACHE_FILE);
    if (!file.exists) return null;
    const parsed = JSON.parse(await file.text()) as CachedEnvelope;
    if (!parsed || parsed.baseUrl !== baseUrl || !parsed.state) return null;
    return parsed.state;
  } catch {
    return null;
  }
}

async function writeCachedState(
  baseUrl: string,
  state: AppState,
  isCurrent: () => boolean,
): Promise<void> {
  try {
    if (!isCurrent()) return;
    const file = new File(Paths.document, CACHE_FILE);
    const envelope: CachedEnvelope = { baseUrl, state };
    await file.write(JSON.stringify(envelope));
    if (!isCurrent() && file.exists) file.delete();
  } catch {
    // The cache is best effort. The app still works without it.
  }
}

async function deleteCachedState(): Promise<void> {
  try {
    const file = new File(Paths.document, CACHE_FILE);
    if (file.exists) file.delete();
  } catch {
    // Nothing to delete.
  }
}

function safeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'file';
}

function downloadDirectory(): Directory {
  return new Directory(Paths.cache, DOWNLOAD_DIR);
}

/** Keeps the app cache at or under 200 MB, deleting the oldest files first. */
function evictDownloadCache(directory: Directory, keepName?: string): void {
  if (!directory.exists) return;
  const entries = directory.list().filter((entry): entry is File => entry instanceof File);
  const plan = planCacheEviction(
    entries.map((entry) => ({
      key: entry.name,
      size: entry.size ?? 0,
      modified: entry.modificationTime ?? 0,
    })),
    MAX_IMAGE_CACHE_BYTES,
  );
  for (const key of plan.remove) {
    if (keepName && key === keepName) continue;
    try {
      const file = entries.find((entry) => entry.name === key);
      if (file?.exists) file.delete();
    } catch {
      // Best effort; the next download tries again.
    }
  }
}

function deleteDownloadCache(): void {
  try {
    const directory = downloadDirectory();
    if (directory.exists) directory.delete();
  } catch {
    // Nothing to delete.
  }
}

/** Removes the cached and downloaded files of one deleted chat from the phone. */
function deleteChatFiles(messages: Message[]): void {
  const artifacts = new Map<string, string>();
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      if (attachment?.id) artifacts.set(attachment.id, attachment.name ?? '');
    }
  }
  if (!artifacts.size) return;
  try {
    const directory = downloadDirectory();
    if (!directory.exists) return;
    const exact = new Set<string>();
    const prefixes: string[] = [];
    for (const [id, name] of artifacts) {
      if (name) exact.add(safeFileName(name));
      const safeId = id.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'picture';
      prefixes.push(`img-${safeId}.`, `chat-picture-${id}-`);
    }
    for (const entry of directory.list()) {
      if (!(entry instanceof File)) continue;
      const name = entry.name;
      if (exact.has(name) || prefixes.some((prefix) => name.startsWith(prefix))) {
        try {
          if (entry.exists) entry.delete();
        } catch {
          // Best effort.
        }
      }
    }
  } catch {
    // Nothing to delete.
  }
}

interface NewChatInput {
  text: string;
  attachmentIds?: string[];
  attachments?: Artifact[];
  voiceFile?: UploadFile;
  replyToId?: string | null;
  displayItem: OutgoingText;
  stamp: SessionStamp | null;
}

function firstWordsOfResponse(response: SubmitMessageResponse | undefined): string {
  if (!response) return '';
  for (const value of [response.messageText, response.audioCaption, response.displayText]) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (/^(voice message|attachment)$/i.test(trimmed)) continue;
    return trimmed;
  }
  return '';
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  // Set below to refuseSavedKey, so every call of the shared client that meets
  // a refused key (401 or the wrong-key pause 429) opens the refused-key page.
  const onAuthRefusedRef = useRef<() => void>(() => undefined);
  const refusingRef = useRef(false);
  const api = useMemo(
    () => new ApiClient(getSession, null, () => onAuthRefusedRef.current()),
    [],
  );
  const streamStore = useMemo(() => new StreamStore(), []);

  const [booting, setBooting] = useState(true);
  const [sessionReady, setSessionReady] = useState(false);
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [appState, setAppState] = useState<AppState | null>(null);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [composerHasText, setComposerHasText] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [composerFill, setComposerFill] = useState<ComposerFill | null>(null);
  const [composerPictureFill, setComposerPictureFill] = useState<ComposerPictureFill | null>(null);
  const [composerFocusNonce, setComposerFocusNonce] = useState(0);
  const [composerMicNonce, setComposerMicNonce] = useState(0);
  const [widgetChosenAppId, setWidgetChosenAppId] = useState<string | null>(null);
  const widgetChosenAppIdRef = useRef<string | null>(null);
  widgetChosenAppIdRef.current = widgetChosenAppId;
  const uploadChatPicturesRef = useRef<(attachments?: Artifact[]) => Promise<void>>(async () => undefined);
  const deliveryChainsRef = useRef(createOrderedOutbox());
  const outboxRef = useRef<SavedOutgoing[]>([]);
  const outboxLoadedRef = useRef(false);
  /** Saved session address loaded at boot, or null when the app started signed out. */
  const startedServerRef = useRef<string | null>(null);
  const composerPictureNonce = useRef(0);
  const [catalogLogos, setCatalogLogos] = useState<Record<string, string>>({});
  const catalogLoaded = useRef(false);
  const catalogInFlight = useRef(false);
  const sharedSettings = useSharedSettingsValues();
  const lastChatAppliedRef = useRef<string | null>(null);
  const [chat, dispatchChat] = useReducer(chatReducer, initialChatState);
  const [seenReplies, setSeenReplies] = useState<Record<string, string>>({});
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const seenRepliesRef = useRef<Record<string, string>>({});

  const streamRef = useRef(streamReducer(initialStreamState, { type: 'reset' }));
  const lastStateRef = useRef<AppState | null>(null);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const refreshQueued = useRef(false);
  const refreshDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cacheTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cacheWrite = useRef<Promise<void>>(Promise.resolve());
  const draftsRef = useRef<DraftMap>({});
  const draftsLoaded = useRef(false);
  const draftsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftAppliedForKey = useRef<string | null>(null);
  const sessionEpoch = useRef(0);
  const outboxWriter = useMemo(
    () =>
      createOutboxWriter({
        currentEpoch: () => sessionEpoch.current,
        hasSession: () => getSession() !== null,
        write: (snapshot) => SecureStore.setItemAsync(SAVED_OUTBOX_KEY, snapshot),
        remove: () => SecureStore.deleteItemAsync(SAVED_OUTBOX_KEY),
      }),
    [],
  );
  /** The session stamp of the connected PC right now, or null when signed out. */
  const stampNow = useCallback((): SessionStamp | null => {
    const session = getSession();
    return session ? currentSessionStamp(session, sessionEpoch.current) : null;
  }, []);
  /** True only while the same session counter and the same PC stay connected. */
  const sessionStillCurrent = useCallback((stamp: SessionStamp | null): boolean => {
    const session = getSession();
    return sessionIsCurrent(stamp, session ? currentSessionStamp(session, sessionEpoch.current) : null);
  }, []);
  const stateSeqRef = useRef(0);
  const deletedBotsRef = useRef<Array<{ id: string; seq: number }>>([]);
  const abortRef = useRef<AbortController | null>(null);
  const pendingChatRef = useRef<string | null>(null);
  const pendingChatRestored = useRef(false);
  const sendingRef = useRef(0);
  const retryInFlight = useRef<Set<string>>(new Set());
  const decisionsInFlight = useRef<Set<string>>(new Set());
  const [appActive, setAppActive] = useState(true);
  const [networkUp, setNetworkUp] = useState(true);
  const [myApps, setMyApps] = useState<MyAppSummary[]>([]);
  const [myAppsLayout, setMyAppsLayout] = useState<MyAppLayout>({
    tabs: [...DEFAULT_LAYOUT.tabs],
    hidden: [],
  });
  const [myAppsRevision, setMyAppsRevision] = useState(0);
  const [mediaJobs, setMediaJobs] = useState<MediaJob[]>([]);
  const [myAppsLayoutRevision, setMyAppsLayoutRevision] = useState(0);
  const [myAppsListLoadedAt, setMyAppsListLoadedAt] = useState<number | null>(null);
  const [myAppsError, setMyAppsError] = useState<string | null>(null);
  const [knownApps, setKnownApps] = useState<Record<string, KnownApp>>({});
  const [composingChat, setComposingChat] = useState(false);
  const [composingModel, setComposingModel] = useState<ModelSelection | null>(null);
  const [composingOutgoing, setComposingOutgoing] = useState<OutgoingText | null>(null);
  const [hiddenGreetingBots, setHiddenGreetingBots] = useState<string[]>([]);
  const composingRef = useRef(false);
  const composingModelRef = useRef<ModelSelection | null>(null);
  const newChatRef = useRef<NewChatState>(initialNewChatState);
  const newChatOutgoingRef = useRef<OutgoingText | null>(null);
  const newChatPendingRef = useRef<NewChatInput | null>(null);
  const postResponsesRef = useRef(new Map<string, SubmitMessageResponse>());
  const chatDeleterRef = useRef<ChatDeleteRunner | null>(null);
  const [, setNewChatState] = useState<NewChatState>(initialNewChatState);
  const myAppsIndexInFlight = useRef(false);
  const myAppsIndexQueued = useRef(false);
  const myAppsRevisionRef = useRef(0);
  const chatOnScreenRef = useRef(false);

  // --- Streams -------------------------------------------------------------

  const applyStreamAction = useCallback(
    (action: StreamAction) => {
      let next = streamReducer(streamRef.current, action);
      // Deltas kept while the turn/thread was unknown replay in arrival order (TASK-19B 8).
      if (action.type === 'thread' || action.type === 'persisted') next = flushEarlyDeltas(next);
      if (next === streamRef.current) return;
      streamRef.current = next;
      streamStore.apply(next);
    },
    [streamStore],
  );

  const ensureAbort = useCallback((): AbortController => {
    if (!abortRef.current || abortRef.current.signal.aborted) {
      abortRef.current = new AbortController();
    }
    return abortRef.current;
  }, []);

  const clearPersistentData = useCallback(async () => {
    if (cacheTimer.current) {
      clearTimeout(cacheTimer.current);
      cacheTimer.current = null;
    }
    if (draftsTimer.current) {
      clearTimeout(draftsTimer.current);
      draftsTimer.current = null;
    }
    draftsRef.current = {};
    draftAppliedForKey.current = null;
    deletedBotsRef.current = [];
    seenRepliesRef.current = {};
    setSeenReplies({});
    catalogLoaded.current = false;
    catalogInFlight.current = false;
    setCatalogLogos({});
    try {
      await SecureStore.deleteItemAsync(DRAFTS_KEY);
    } catch {
      // Best effort.
    }
    try {
      await SecureStore.deleteItemAsync(SEEN_BOTS_KEY);
    } catch {
      // Best effort.
    }
    await clearOwnerStorage();
    // Sign-out removes every local copy of the shared settings (TASK-19W 2).
    lastChatAppliedRef.current = null;
    await clearSharedSettingsLocal();
    await cacheWrite.current.catch(() => undefined);
    await deleteCachedState();
    await deleteMyAppsCache();
    deleteDownloadCache();
    clearPictureRows();
    clearVideoRows();
    clearVideoStops();
    outboxRef.current = [];
    deliveryChainsRef.current.clear();
    // Empty the list, wait for the running write, then delete (TASK-19V 2).
    await outboxWriter.clear();
    for (const key of LEGACY_QUEUE_KEYS) {
      try {
        await SecureStore.deleteItemAsync(key);
      } catch {
        // Best effort.
      }
    }
    setComposerFill(null);
    setComposerPictureFill(null);
    setComposerFocusNonce(0);
    setComposerMicNonce(0);
    await clearChosenWidgetApp();
    setWidgetChosenAppId(null);
    await clearAllNotificationState();
    setMyApps([]);
    setMyAppsLayout({ tabs: [...DEFAULT_LAYOUT.tabs], hidden: [] });
    myAppsRevisionRef.current = 0;
    setMyAppsRevision(0);
    setMyAppsLayoutRevision(0);
    setMyAppsListLoadedAt(null);
    setMyAppsError(null);
    setKnownApps({});
    composingRef.current = false;
    composingModelRef.current = null;
    setComposingChat(false);
    setComposingModel(null);
    newChatRef.current = initialNewChatState;
    newChatOutgoingRef.current = null;
    newChatPendingRef.current = null;
    setComposingOutgoing(null);
    setHiddenGreetingBots([]);
    await deleteKnownApps();
    await deleteHtmlStorage();
  }, [outboxWriter]);

  const markSeenInApp = useCallback((state: AppState | null, activeBotId: string | null) => {
    if (!state) return;
    const target = chatSeenTarget({
      chatOnScreen: chatOnScreenRef.current,
      appInFront: RNAppState.currentState === 'active',
      activeBotId,
    });
    if (!target) return;
    if (target === 'main') {
      const last = state.messages[state.messages.length - 1];
      if (last) void markChatSeenInApp('main', last.id);
      return;
    }
    const botId = target.slice(4);
    const bot = (state.bots ?? []).find((entry) => entry.id === botId);
    if (bot?.latestReply?.id) void markChatSeenInApp(target, bot.latestReply.id);
  }, []);

  const setChatOnScreen = useCallback(
    (visible: boolean) => {
      chatOnScreenRef.current = visible;
      if (visible) markSeenInApp(lastStateRef.current, chatRef.current.activeBotId);
    },
    [markSeenInApp],
  );

  // A new message, a chat switch or a return to the foreground marks the open chat seen.
  useEffect(() => {
    if (appActive && chatOnScreenRef.current) {
      markSeenInApp(appState ?? lastStateRef.current, chat.activeBotId);
    }
  }, [appActive, appState, chat.activeBotId, markSeenInApp]);

  /** Both My apps loads run on their own: a failure of one never throws away the other. */
  const refreshMyAppsIndex = useCallback(async () => {
    if (myAppsIndexInFlight.current) {
      myAppsIndexQueued.current = true;
      return;
    }
    myAppsIndexInFlight.current = true;
    try {
      do {
        myAppsIndexQueued.current = false;
        const session = getSession();
        if (!session) return;
        const epoch = sessionEpoch.current;
        const stillCurrent = () => epoch === sessionEpoch.current && getSession() !== null;
        const [layoutResult, listResult] = await Promise.allSettled([
          api.getMyAppsLayout(),
          api.getMyApps(),
        ]);
        if (!stillCurrent()) return;
        const errors: string[] = [];
        if (layoutResult.status === 'fulfilled') {
          const layoutAnswer = layoutResult.value;
          setMyAppsLayout(sanitizeLayout(layoutAnswer.layout));
          setMyAppsLayoutRevision(layoutAnswer.revision);
          await updateMyAppsCache(session.baseUrl, stillCurrent, (cached) => cacheWithLayout(cached, layoutAnswer));
        } else {
          const error = layoutResult.reason;
          if (error instanceof MyAppsError && (error.kind === 'not_set_up' || error.kind === 'wrong_key')) {
            setMyAppsLayout({ tabs: [...DEFAULT_LAYOUT.tabs], hidden: [] });
            setMyAppsLayoutRevision(0);
          }
          errors.push(myAppsErrorText(error, 'Could not load the My apps layout.'));
        }
        if (!stillCurrent()) return;
        if (listResult.status === 'fulfilled') {
          const listAnswer = listResult.value;
          setMyApps(listAnswer.apps);
          setMyAppsListLoadedAt(Date.now());
          myAppsRevisionRef.current = listAnswer.revision;
          setMyAppsRevision(listAnswer.revision);
          void rememberKnownApps(session.baseUrl, listAnswer.apps).then((map) => {
            if (epoch === sessionEpoch.current) setKnownApps(map);
          });
          await updateMyAppsCache(session.baseUrl, stillCurrent, (cached) => cacheWithList(cached, listAnswer));
        } else {
          const error = listResult.reason;
          if (error instanceof MyAppsError && (error.kind === 'not_set_up' || error.kind === 'wrong_key')) {
            setMyApps([]);
            setMyAppsListLoadedAt(null);
            myAppsRevisionRef.current = 0;
            setMyAppsRevision(0);
          }
          errors.push(myAppsErrorText(error, 'Could not load the My apps list.'));
        }
        if (!stillCurrent()) return;
        setMyAppsError(errors.length > 0 ? errors.join(' ') : null);
      } while (myAppsIndexQueued.current && getSession() !== null);
    } finally {
      myAppsIndexInFlight.current = false;
    }
  }, [api]);

  const saveMyAppsLayout = useCallback(
    async (next: MyAppLayout) => {
      const clean = sanitizeLayout(next);
      setMyAppsLayout(clean);
      try {
        const answer = await api.putMyAppsLayout(layoutForServer(clean), myAppsLayoutRevision);
        const parsed = parseMyAppsLayout(answer);
        if (parsed) {
          setMyAppsLayout(sanitizeLayout(parsed.layout));
          setMyAppsLayoutRevision(parsed.revision);
        } else {
          setMyAppsLayoutRevision((value) => value + 1);
        }
      } catch (error) {
        toast(error instanceof Error ? error.message : 'The new order was not saved. Try again.');
        await refreshMyAppsIndex();
      }
    },
    [api, myAppsLayoutRevision, refreshMyAppsIndex],
  );

  const markBotSeen = useCallback((botId: string) => {
    const bot = (lastStateRef.current?.bots ?? chatRef.current.bots).find((entry) => entry.id === botId);
    if (!bot) return;
    const key = botSeenKey(bot);
    if (seenRepliesRef.current[botId] === key) return;
    const next = { ...seenRepliesRef.current, [botId]: key };
    seenRepliesRef.current = next;
    setSeenReplies(next);
    void SecureStore.setItemAsync(SEEN_BOTS_KEY, JSON.stringify(next)).catch(() => undefined);
  }, []);

  // --- State refresh (coalesced) ------------------------------------------

  const scheduleCache = useCallback((next: AppState, baseUrl: string) => {
    if (cacheTimer.current) clearTimeout(cacheTimer.current);
    const epoch = sessionEpoch.current;
    cacheTimer.current = setTimeout(() => {
      cacheTimer.current = null;
      const isCurrent = () =>
        epoch === sessionEpoch.current && getSession() !== null && getBaseUrl() === baseUrl;
      const write = writeCachedState(baseUrl, next, isCurrent);
      cacheWrite.current = cacheWrite.current.then(() => write).catch(() => undefined);
    }, 400);
  }, []);

  const persistDrafts = useCallback(() => {
    if (!draftsLoaded.current) return;
    if (draftsTimer.current) clearTimeout(draftsTimer.current);
    draftsTimer.current = setTimeout(() => {
      writeSharedSetting('messageDrafts', draftsRef.current);
    }, 300);
  }, []);

  const commitDrafts = useCallback(
    (next: DraftMap) => {
      if (next === draftsRef.current) return;
      draftsRef.current = next;
      persistDrafts();
    },
    [persistDrafts],
  );

  // A draft changed on the PC (or adopted from the server) shows here at once (TASK-19W 1, 3).
  useEffect(() => {
    if (!draftsLoaded.current) return;
    const remote = sharedSettings.messageDrafts;
    if (remote === draftsRef.current) return;
    if (JSON.stringify(remote) === JSON.stringify(draftsRef.current)) return;
    draftsRef.current = remote;
    if (composingRef.current) return;
    const key = draftKey(chatRef.current.threadId, chatRef.current.activeBotId);
    const saved = remote[key];
    const text = saved?.text ?? '';
    const replyId = saved?.replyToId ?? null;
    if (chatRef.current.draft !== text) dispatchChat({ type: 'draft', text });
    if (chatRef.current.replyToId !== replyId) dispatchChat({ type: 'replyTo', messageId: replyId });
  }, [sharedSettings.messageDrafts]);

  const applyDraftForChat = useCallback((threadId: string, botId: string | null) => {
    if (!threadId) return;
    const key = draftKey(threadId, botId);
    if (draftAppliedForKey.current === key) return;
    draftAppliedForKey.current = key;
    const saved = draftsRef.current[key];
    if (saved) {
      dispatchChat({ type: 'draft', text: saved.text });
      dispatchChat({ type: 'replyTo', messageId: saved.replyToId });
    }
  }, []);

  // A 401 or the wrong-key pause 429 means the PC no longer accepts the saved
  // key: clear the session and let KeyRefused tell the owner and offer "Scan a new code".
  const refuseSavedKey = useCallback(async () => {
    if (refusingRef.current) return;
    refusingRef.current = true;
    setAuthError(KEY_REFUSED_MESSAGE);
    sessionEpoch.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (refreshDebounce.current) {
      clearTimeout(refreshDebounce.current);
      refreshDebounce.current = null;
    }
    await forgetSession();
    await clearPersistentData();
    try {
      await SecureStore.deleteItemAsync(LAST_CHAT_KEY);
    } catch {
      // Best effort.
    }
    pendingChatRef.current = null;
    pendingChatRestored.current = true;
    lastStateRef.current = null;
    setSessionReady(false);
    setAppState(null);
    setServerUrl(null);
    dispatchChat({ type: 'reset', draft: '' });
    streamRef.current = streamReducer(streamRef.current, { type: 'reset' });
    streamStore.clear();
  }, [clearPersistentData, streamStore]);
  onAuthRefusedRef.current = () => {
    void refuseSavedKey();
  };

  const loadBotPage = useCallback(
    async (botId: string, epoch: number, signal: AbortSignal) => {
      try {
        const page = await api.getBotMessages(botId);
        if (epoch !== sessionEpoch.current || getSession() === null || signal.aborted) return;
        dispatchChat({ type: 'botPage', botId, messages: page.messages ?? [], hasMore: Boolean(page.hasMore) });
        markBotSeen(botId);
      } catch (error) {
        if (error instanceof ApiError && error.kind === 'not_reachable') setOnline(false);
      }
    },
    [api, markBotSeen],
  );

  const refreshState = useCallback(async (): Promise<void> => {
    if (refreshInFlight.current) {
      refreshQueued.current = true;
      return refreshInFlight.current;
    }
    const run = (async () => {
      do {
        refreshQueued.current = false;
        const epoch = sessionEpoch.current;
        const session = getSession();
        if (!session) return;
        const controller = ensureAbort();
        try {
          const requestSeq = stateSeqRef.current + 1;
          stateSeqRef.current = requestSeq;
          const next = await api.getState(controller.signal);
          if (epoch !== sessionEpoch.current || getSession() === null || controller.signal.aborted) return;
          let nextState = next;
          if (next.bots) {
            const mergedBots = mergeServerBots(
              next.bots,
              chatRef.current.bots,
              chatRef.current.createdBots,
              requestSeq,
              deletedBotsRef.current,
            );
            deletedBotsRef.current = mergedBots.deleted;
            nextState = { ...next, bots: mergedBots.bots };
          }
          lastStateRef.current = nextState;
          setAppState(nextState);
          setOnline(true);
          setRefreshTick((tick) => tick + 1);
          dispatchChat({ type: 'state', state: next, seq: requestSeq });
          applyStreamAction(persistedStreams(nextState));
          scheduleCache(nextState, session.baseUrl);
          markSeenInApp(nextState, chatRef.current.activeBotId);

          const open = chatRef.current;
          const currentKey = draftKey(next.threadId, open.activeBotId);
          if (!open.threadId && next.threadId) {
            commitDrafts(moveDraft(draftsRef.current, draftKey('', open.activeBotId), currentKey));
          }
          if (open.threadId !== next.threadId) {
            commitDrafts(moveDraft(draftsRef.current, draftKey(open.threadId, open.activeBotId), currentKey));
          }

          let activeBotId = open.activeBotId;
          // Restore the last open chat once, when its bot still exists.
          if (!pendingChatRestored.current && pendingChatRef.current !== null) {
            pendingChatRestored.current = true;
            const wanted = pendingChatRef.current;
            pendingChatRef.current = null;
            if (wanted !== 'main' && (nextState.bots ?? []).some((bot) => bot.id === wanted)) {
              activeBotId = wanted;
              const key = draftKey(next.threadId, wanted);
              commitDrafts(moveDraft(draftsRef.current, draftKey('', wanted), key));
              const saved = draftsRef.current[key];
              draftAppliedForKey.current = key;
              dispatchChat({
                type: 'switchChat',
                botId: wanted,
                draft: saved?.text ?? '',
                replyToId: saved?.replyToId ?? null,
              });
            }
          }

          if (activeBotId) {
            await loadBotPage(activeBotId, epoch, controller.signal);
          } else if (!composingRef.current) {
            // A new chat has its own empty draft and reply target; never put the open chat's draft there.
            applyDraftForChat(next.threadId, null);
          }
        } catch (error) {
          if (epoch !== sessionEpoch.current || controller.signal.aborted) return;
          if (error instanceof ApiError) {
            if (error.kind === 'not_reachable') {
              setOnline(false);
              dispatchChat({ type: 'working/lost' });
            } else if (error.kind === 'auth') {
              await refuseSavedKey();
            }
          }
        }
      } while (refreshQueued.current && getSession() !== null);
    })();
    refreshInFlight.current = run;
    try {
      await run;
    } finally {
      refreshInFlight.current = null;
    }
  }, [
    api,
    applyDraftForChat,
    applyStreamAction,
    commitDrafts,
    ensureAbort,
    loadBotPage,
    markSeenInApp,
    refuseSavedKey,
    scheduleCache,
  ]);

  // --- Boot: fonts, session, drafts ---------------------------------------

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const stored = await SecureStore.getItemAsync(DRAFTS_KEY);
        if (stored) {
          const parsed = JSON.parse(stored) as DraftMap;
          if (parsed && typeof parsed === 'object') draftsRef.current = parsed;
        }
      } catch {
        // Drafts are best effort.
      }
      try {
        const seen = await SecureStore.getItemAsync(SEEN_BOTS_KEY);
        if (seen) {
          const parsed = JSON.parse(seen) as Record<string, string>;
          if (parsed && typeof parsed === 'object') {
            seenRepliesRef.current = parsed;
            if (mounted) setSeenReplies(parsed);
          }
        }
      } catch {
        // Seen state is best effort.
      }
      try {
        pendingChatRef.current = (await SecureStore.getItemAsync(LAST_CHAT_KEY)) || 'main';
      } catch {
        pendingChatRef.current = 'main';
      }
      draftsLoaded.current = true;
      const remembered = await loadSession();
      // The saved session the app starts with; old address-less entries belong to it only.
      startedServerRef.current = remembered ? remembered.baseUrl : null;
      if (!mounted) return;
      if (remembered) {
        setServerUrl(remembered.baseUrl);
        setSessionReady(true);
        void readKnownApps(remembered.baseUrl).then((map) => {
          if (mounted) setKnownApps(map);
        });
      }
      setBooting(false);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Load cached content first, then fresh state.
  useEffect(() => {
    if (!sessionReady) return;
    let cancelled = false;
    (async () => {
      const baseUrl = getBaseUrl();
      if (!lastStateRef.current && baseUrl) {
        const cached = await readCachedState(baseUrl);
        if (!cancelled && cached && !lastStateRef.current) {
          lastStateRef.current = cached;
          setAppState(cached);
          dispatchChat({ type: 'state', state: cached });
          applyStreamAction(persistedStreams(cached));
        }
      }
      if (!cancelled) await refreshState();
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionReady, refreshState, applyStreamAction]);

  // --- Foreground and network ---------------------------------------------

  useEffect(() => {
    configureNotifications();
  }, []);

  // Always Active: start or update the native background connection when signed in.
  useEffect(() => {
    if (!sessionReady || !serverUrl) return undefined;
    let cancelled = false;
    void (async () => {
      const session = getSession();
      if (!session) return;
      const enabled = await loadAlwaysActivePreference();
      if (cancelled) return;
      if (!enabled) {
        await stopAlwaysActive(true);
        return;
      }
      const settings = await loadNotificationSettings();
      if (cancelled) return;
      const config = buildKeepAliveConfig({
        baseUrl: session.baseUrl,
        token: session.token,
        messagesEnabled: settings.messages,
        remindersEnabled: settings.reminders,
      });
      if (!config) return;
      await startAlwaysActive(config);
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionReady, serverUrl]);

  // Keep the native service switches in step with the notification settings,
  // but never store credentials while the owner has Always Active off.
  useEffect(() => {
    if (!sessionReady || !serverUrl) return undefined;
    let cancelled = false;
    void (async () => {
      const enabled = await loadAlwaysActivePreference();
      if (cancelled || !enabled) return;
      const session = getSession();
      if (!session) return;
      const config = buildKeepAliveConfig({
        baseUrl: session.baseUrl,
        token: session.token,
        messagesEnabled: sharedSettings.notificationSettings.messages,
        remindersEnabled: sharedSettings.notificationSettings.reminders,
      });
      if (config) await updateAlwaysActiveConfig(config);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    sessionReady,
    serverUrl,
    sharedSettings.notificationSettings.messages,
    sharedSettings.notificationSettings.reminders,
  ]);

  // Shared settings: read the server copy when the session starts, when the app
  // comes back to the front and whenever /my-apps/api/changes says something changed.
  useEffect(() => {
    if (!sessionReady) return;
    configureSharedSettings(api);
    void refreshSharedSettings(api);
  }, [api, sessionReady]);

  useEffect(() => {
    if (!sessionReady || !appActive) return;
    void refreshSharedSettings(api);
  }, [api, sessionReady, appActive]);

  useEffect(() => {
    if (!sessionReady || myAppsRevision <= 0) return;
    void refreshSharedSettings(api);
  }, [api, sessionReady, myAppsRevision]);

  useEffect(() => {
    if (!sessionReady) return;
    void ensureBackgroundTask();
    void refreshMyAppsIndex();
    void syncNotifications();
  }, [sessionReady, refreshMyAppsIndex]);

  useEffect(() => {
    if (!sessionReady || !appActive) return;
    void refreshMyAppsIndex();
    // H2: re-plan from the stored snapshot first (works with no server), then sync.
    void rescheduleNotificationsForTimeChange();
    void syncNotifications();
  }, [sessionReady, appActive, refreshMyAppsIndex]);

  // Item 2: the My apps long poll watches /changes while the app is in front.
  // A higher revision plans the reminders again, without opening a My apps screen.
  useEffect(() => {
    if (!sessionReady || !appActive) return;
    let stopped = false;
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let mistakes = 0;
    const loop = async () => {
      if (stopped || !getSession()) return;
      controller = new AbortController();
      const since = myAppsRevisionRef.current;
      try {
        const next = await api.getMyAppsChanges(since, controller.signal);
        if (stopped) return;
        mistakes = 0;
        // A higher revision means new work, a lower one a fresh PC: load everything again either way.
        if (revisionChanged(next, since)) {
          myAppsRevisionRef.current = next;
          setMyAppsRevision(next);
          void refreshMyAppsIndex();
        }
        timer = setTimeout(() => void loop(), 100);
      } catch (error) {
        if (stopped) return;
        mistakes = Math.min(mistakes + 1, 6);
        const wait = Math.min(60000, 2000 * 2 ** (mistakes - 1));
        if (!(error instanceof MyAppsError && (error.kind === 'not_set_up' || error.kind === 'wrong_key'))) {
          setMyAppsError(myAppsErrorText(error, 'Could not check for changes in My apps.'));
        }
        timer = setTimeout(() => void loop(), wait);
      }
    };
    void loop();
    return () => {
      stopped = true;
      controller?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [sessionReady, appActive, api, refreshMyAppsIndex]);

  // Plan again whenever the My apps revision grows (long poll or screen load).
  useEffect(() => {
    if (!sessionReady || myAppsRevision <= 0) return;
    void syncNotifications();
  }, [sessionReady, myAppsRevision]);

  useEffect(() => {
    setAlwaysActiveForeground(RNAppState.currentState === 'active');
    const subscription = RNAppState.addEventListener('change', (next) => {
      const active = next === 'active';
      setAppActive(active);
      setAlwaysActiveForeground(active);
      if (active && getSession()) void refreshState();
    });
    return () => subscription.remove();
  }, [refreshState, markSeenInApp]);

  const refreshMediaJobs = useCallback(async (): Promise<void> => {
    if (!sessionReady) {
      setMediaJobs([]);
      return;
    }
    try {
      const jobs = await api.getMediaJobs();
      setMediaJobs(Array.isArray(jobs) ? jobs : []);
    } catch {
      // An older server has no media routes: keep the list empty.
    }
  }, [api, sessionReady]);

  const removeMediaFile = useCallback((fileId: string): void => {
    setMediaJobs((current) => removeMediaFileFromJobs(current, fileId));
  }, []);

  // Jobs come from GET jobs, polled only when the changes feed wakes the app.
  useEffect(() => {
    void refreshMediaJobs();
  }, [refreshTick, refreshMediaJobs]);

  // Engine schedules (README TASK-19B): used by the morning brief card and settings.
  useEffect(() => {
    if (!sessionReady) {
      setSchedules([]);
      return undefined;
    }
    let cancelled = false;
    void api
      .getSchedules()
      .then((list) => {
        if (!cancelled) setSchedules(Array.isArray(list) ? list : []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, sessionReady, refreshTick, online]);

  // The chosen My App for the checklist widget stays across restarts; it is
  // cleared on sign-out with the rest of the widget store.
  useEffect(() => {
    if (!sessionReady) {
      setWidgetChosenAppId(null);
      return undefined;
    }
    let cancelled = false;
    void loadChosenWidgetApp()
      .then((id) => {
        if (!cancelled) setWidgetChosenAppId(id);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [sessionReady]);

  // Flush ticks made on the My App widget to the PC when the app is in front.
  useEffect(() => {
    if (!sessionReady || !serverUrl || !appActive) return undefined;
    let cancelled = false;
    const epoch = sessionEpoch.current;
    const stillCurrent = () =>
      !cancelled && epoch === sessionEpoch.current && getSession() !== null;
    void (async () => {
      const ticks = await consumePendingWidgetTicks();
      if (!ticks.length || !stillCurrent()) return;
      let sentAny = false;
      for (const tick of ticks) {
        if (!stillCurrent()) return;
        try {
          await api.updateMyAppItem(tick.appId, tick.itemId, { done: tick.done });
          sentAny = true;
        } catch {
          // Try the other ticks; the next load brings the PC's truth back.
        }
      }
      const appIds = Array.from(new Set(ticks.map((tick) => tick.appId)));
      for (const appId of appIds) {
        if (!stillCurrent()) return;
        try {
          const answer = await api.getMyAppItems(appId);
          if (!stillCurrent()) return;
          await updateMyAppsCache(serverUrl, stillCurrent, (cached) =>
            cacheWithItems(cached, appId, answer),
          );
        } catch {
          // Offline: the next foreground or sync catches up.
        }
      }
      if (!stillCurrent()) return;
      if (sentAny) void refreshState();
      else setRefreshTick((value) => value + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [api, appActive, refreshState, serverUrl, sessionReady]);

  // Today's reminders and next schedules go to the Today widget whenever they
  // or the schedules change while signed in.
  useEffect(() => {
    if (!sessionReady || !serverUrl) return undefined;
    let cancelled = false;
    const epoch = sessionEpoch.current;
    const stillCurrent = () =>
      !cancelled && epoch === sessionEpoch.current && getSession() !== null;
    const scheduleList = Array.isArray(schedules) ? schedules : [];
    void (async () => {
      let reminders: WidgetReminderInput[] = [];
      try {
        const todosAnswer = await api.getMyAppsTodos().catch(() => null);
        if (!stillCurrent()) return;
        let full: { reminders: unknown[] } | null = null;
        try {
          full = await api.getMyAppsRemindersFull();
        } catch {
          full = null;
        }
        if (!stillCurrent()) return;
        if (full && Array.isArray(full.reminders)) {
          reminders = reminders.concat(full.reminders as WidgetReminderInput[]);
        }
        if (todosAnswer && Array.isArray(todosAnswer.todos)) {
          reminders = reminders.concat(todosAnswer.todos as WidgetReminderInput[]);
        }
        if (reminders.length === 0) {
          const legacy = await api.getMyAppReminders().catch(() => null);
          if (!stillCurrent()) return;
          if (legacy && Array.isArray(legacy.reminders)) {
            reminders = reminders.concat(legacy.reminders as WidgetReminderInput[]);
          }
        }
      } catch {
        reminders = [];
      }
      if (!stillCurrent()) return;
      if (reminders.length === 0) {
        const cached = await readMyAppsCache(serverUrl).catch(() => null);
        if (!stillCurrent()) return;
        if (cached?.reminders?.length) {
          reminders = cached.reminders as WidgetReminderInput[];
        }
      }
      const items = buildTodayWidgetItems({
        reminders,
        schedules: scheduleList,
        now: new Date(),
      });
      await syncTodayWidget(items);
    })();
    return () => {
      cancelled = true;
    };
  }, [api, sessionReady, serverUrl, refreshTick, online, myAppsRevision, schedules]);

  // The chosen My App's open items go to the checklist widget whenever the
  // app, its items or the chosen app change.
  useEffect(() => {
    if (!sessionReady || !serverUrl) return undefined;
    const appId = widgetChosenAppId;
    if (!appId) return undefined;
    let cancelled = false;
    const epoch = sessionEpoch.current;
    const stillCurrent = () =>
      !cancelled && epoch === sessionEpoch.current && getSession() !== null;
    void (async () => {
      const summary = myApps.find((entry) => entry.id === appId) ?? null;
      let app: { id: string; name: string } = { id: appId, name: summary?.name ?? '' };
      let items: unknown[] = [];
      try {
        const answer = await api.getMyAppItems(appId);
        if (!stillCurrent()) return;
        items = answer.items;
        if (!app.name) {
          const cached = await readMyAppsCache(serverUrl).catch(() => null);
          if (!stillCurrent()) return;
          const page = cached?.pages?.[appId];
          const listApp = cached?.apps.find((entry) => entry.id === appId);
          app = { id: appId, name: page?.name ?? listApp?.name ?? '' };
        }
        if (!app.name) {
          const detail = await api.getMyApp(appId).catch(() => null);
          if (!stillCurrent()) return;
          app = { id: appId, name: detail?.app?.name ?? '' };
        }
      } catch {
        const cached = await readMyAppsCache(serverUrl).catch(() => null);
        if (!stillCurrent()) return;
        const page = cached?.pages?.[appId];
        const listApp = cached?.apps.find((entry) => entry.id === appId);
        items = cached?.items?.[appId] ?? [];
        app = { id: appId, name: page?.name ?? listApp?.name ?? '' };
      }
      if (!stillCurrent()) return;
      const payload = buildMyAppWidgetPayload(
        { id: app.id, name: app.name || 'My App' },
        items as Array<{ id?: unknown; text?: unknown; done?: unknown }>,
      );
      await syncMyAppWidget(payload);
    })();
    return () => {
      cancelled = true;
    };
  }, [api, sessionReady, serverUrl, widgetChosenAppId, myApps, myAppsRevision, refreshTick, online]);

  // App catalog logos, once per session, so Ideas and approval cards show real logos.
  // A failed load retries on the next state refresh.
  useEffect(() => {
    if (!sessionReady || catalogLoaded.current || catalogInFlight.current) return;
    const epoch = sessionEpoch.current;
    catalogInFlight.current = true;
    void (async () => {
      try {
        const list = await api.getAppCatalog();
        if (epoch !== sessionEpoch.current || getSession() === null) return;
        const map: Record<string, string> = {};
        for (const app of list ?? []) {
          const logoUrl = app.logoUrl?.trim();
          if (!logoUrl) continue;
          if (app.slug) map[app.slug.trim().toLowerCase()] = logoUrl;
          if (app.name) map[app.name.trim().toLowerCase()] = logoUrl;
        }
        catalogLoaded.current = true;
        setCatalogLogos(map);
      } catch {
        // Retry on the next state refresh.
      } finally {
        if (epoch === sessionEpoch.current) catalogInFlight.current = false;
      }
    })();
  }, [api, sessionReady, refreshTick]);

  useEffect(() => {
    let subscription: { remove: () => void } | null = null;
    try {
      subscription = Network.addNetworkStateListener((state) => {
        if (state.isConnected !== undefined) setNetworkUp(Boolean(state.isConnected));
      });
    } catch {
      subscription = null;
    }
    return () => subscription?.remove();
  }, []);

  // --- Live updates (SSE) -------------------------------------------------

  useEffect(() => {
    if (!sessionReady || !appActive) return;
    let stopped = false;
    let controller: AbortController | null = null;
    let backoffTimer: ReturnType<typeof setTimeout> | null = null;
    let staleTimer: ReturnType<typeof setTimeout> | null = null;

    const handleFrame = (frame: SseFrame) => {
      if (frame.kind !== 'data') return;
      const event = frame.data as { type?: unknown } & Record<string, unknown>;
      if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
      if (event.type === 'delta') {
        const delta = event as unknown as StreamDelta;
        applyStreamAction({ type: 'delta', ...delta } as StreamAction);
      } else if (event.type === 'refresh') {
        if (refreshDebounce.current) clearTimeout(refreshDebounce.current);
        refreshDebounce.current = setTimeout(() => {
          void refreshState();
        }, 100);
      } else if (event.type === 'activity' && Array.isArray(event.items)) {
        const activeBotId = chatRef.current.activeBotId;
        dispatchChat({
          type: 'activity',
          items: activityForChat(event.items as Activity[], activeBotId),
        });
      }
      // trace and chrome are ignored.
    };

    const run = async () => {
      let attempt = 0;
      while (!stopped) {
        controller = new AbortController();
        const activeController = controller;
        const armStale = () => {
          if (staleTimer) clearTimeout(staleTimer);
          staleTimer = setTimeout(() => activeController.abort(), STREAM_STALE_MS);
        };
        armStale();
        try {
          const response = await api.openEvents(activeController.signal);
          if (!response.ok || !response.body) throw new Error('events unavailable');
          if (stopped) break;
          attempt = 0;
          setOnline(true);
          const reader = response.body.getReader();
          const parser = new SseParser();
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            armStale();
            if (value) {
              for (const frame of parser.push(value)) handleFrame(frame);
            }
          }
          for (const frame of parser.end()) handleFrame(frame);
        } catch (error) {
          if (error instanceof ApiError && error.kind === 'auth') {
            // The event stream alone met a refused key: show the refused-key page and stop.
            await refuseSavedKey();
            break;
          }
          // Aborted, stale or offline. The loop reconnects below.
        }
        if (staleTimer) clearTimeout(staleTimer);
        staleTimer = null;
        if (stopped) break;
        void refreshState();
        const delay = reconnectDelay(attempt);
        attempt = Math.min(attempt + 1, 10);
        await new Promise<void>((resolve) => {
          backoffTimer = setTimeout(resolve, delay);
        });
      }
    };
    void run();

    return () => {
      stopped = true;
      controller?.abort();
      if (backoffTimer) clearTimeout(backoffTimer);
      if (staleTimer) clearTimeout(staleTimer);
      if (refreshDebounce.current) {
        clearTimeout(refreshDebounce.current);
        refreshDebounce.current = null;
      }
    };
  }, [sessionReady, appActive, networkUp, api, applyStreamAction, refreshState, refuseSavedKey]);

  // --- Sending -------------------------------------------------------------

  const post: PostMessage = useCallback(
    async (payload: SubmitMessageRequest, audioFile?: { uri: string; name: string; type: string }): Promise<PostOutcome> => {
      // Posts carry the session's abort signal: sign-out cancels a post in flight.
      const sendOnce = async (): Promise<SubmitMessageResponse> => {
        const signal = ensureAbort().signal;
        return audioFile ? api.postAudio(payload, audioFile, signal) : api.postMessage(payload, signal);
      };
      try {
        let response: SubmitMessageResponse;
        try {
          response = await sendOnce();
        } catch (firstError) {
          // An expired pending upload is renewed once, then the same message is sent again.
          if (!audioFile && shouldRenewUpload(firstError, payload.attachmentIds)) {
            try {
              await api.renewUpload(renewUploadsBody(payload.attachmentIds ?? []).ids);
            } catch {
              // Older PC or nothing to renew: keep the first error below.
            }
            response = await sendOnce();
          } else {
            throw firstError;
          }
        }
        postResponsesRef.current.set(payload.clientMessageId, response);
        return { ok: true, response };
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.kind === 'auth') void refuseSavedKey();
          const kind: PostError['kind'] =
            error.kind === 'no_model'
              ? 'no_model'
              : error.kind === 'not_reachable'
                ? 'not_reachable'
                : error.kind === 'auth'
                  ? 'auth'
                  : 'server';
          return { ok: false, kind, message: error.message, status: error.status ?? undefined };
        }
        return { ok: false, kind: 'not_reachable', message: NOT_REACHABLE_MESSAGE };
      }
    },
    [api, ensureAbort, refuseSavedKey],
  );

  const writeOutbox = useCallback(() => outboxWriter.save(outboxRef.current), [outboxWriter]);

  const trackSaved = useCallback(
    (item: Outgoing, stamp: SessionStamp | null) => {
      if (item.kind !== 'text' || item.audioFile) return;
      // Only a message of the connected session and the same PC is saved.
      if (!stamp || !sessionStillCurrent(stamp)) return;
      outboxRef.current = [
        ...outboxRef.current.filter((entry) => entry.clientMessageId !== item.clientMessageId),
        savedOutgoing(item, stamp.serverUrl),
      ];
      void writeOutbox();
    },
    [sessionStillCurrent, writeOutbox],
  );

  const dropSaved = useCallback(
    (clientMessageId: string) => {
      if (getSession() === null) return;
      const next = withoutSavedOutgoing(outboxRef.current, clientMessageId);
      if (next.length === outboxRef.current.length) return;
      outboxRef.current = next;
      void writeOutbox();
    },
    [writeOutbox],
  );

  /** One post at a time per chat, in the order the messages were typed. A failure never blocks the next. */
  const runInOrder = useCallback(
    (chat: string, work: () => Promise<void>): Promise<void> => deliveryChainsRef.current.enqueue(chat, work),
    [],
  );

  const finishDelivery = useCallback(
    async (result: Outgoing, chat: string): Promise<Outgoing> => {
      dispatchChat({ type: 'outgoing/update', item: result, chat });
      dropSaved(result.clientMessageId);
      if (result.kind !== 'text' && result.status === 'failed' && isPermanentFailure(result)) {
        dispatchChat({ type: 'decision/release', messageId: result.replyToId, chat });
      }
      if (result.status === 'accepted') {
        void refreshState();
      }
      return result;
    },
    [dropSaved, refreshState],
  );

  /** A message that lost its session is dropped: removed from the list, never marked failed. */
  const dropDelivery = useCallback(
    (item: Outgoing, chat: string) => {
      dispatchChat({ type: 'outgoing/remove', clientMessageId: item.clientMessageId, chat });
      dropSaved(item.clientMessageId);
    },
    [dropSaved],
  );

  const deliver = useCallback(
    async (item: Outgoing, chat: string, stamp: SessionStamp | null): Promise<Outgoing> => {
      if (!sessionStillCurrent(stamp)) {
        // The session changed or no session is connected: do not post, drop it (TASK-19V 1).
        dropDelivery(item, chat);
        return { ...item, status: 'failed', error: SESSION_CHANGED_MESSAGE };
      }
      const postForStamp: PostMessage = async (payload, audioFile) => {
        // Directly before every post (text, audio, attachments, retry): check both again.
        if (!sessionStillCurrent(stamp)) {
          return { ok: false, kind: 'not_reachable', message: SESSION_CHANGED_MESSAGE };
        }
        return post(payload, audioFile);
      };
      const result = await deliverOutgoing(item, postForStamp);
      if (!sessionStillCurrent(stamp)) {
        // Sign-out or a new PC while the post was in flight: drop the result.
        dropDelivery(item, chat);
        return { ...item, status: 'failed', error: SESSION_CHANGED_MESSAGE };
      }
      return finishDelivery(result, chat);
    },
    [dropDelivery, finishDelivery, post, sessionStillCurrent],
  );

  const busy = isAgentWorking(chat) || chat.outgoing.some((item) => item.status === 'sending');

  // Sync notifications after state refreshes and when the assistant finishes a reply.
  useEffect(() => {
    if (!sessionReady) return;
    const timer = setTimeout(() => {
      void syncNotifications();
    }, 1200);
    return () => clearTimeout(timer);
  }, [sessionReady, refreshTick, busy]);

  const waitForAttachedPictures = async (attachments: Artifact[] | undefined) => {
    if (!attachments?.length) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        uploadChatPicturesRef.current(attachments).catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 5000);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  /** Queues one delivery in typed order and checks the session after every wait. */
  const startDelivery = useCallback(
    (item: Outgoing, chat: string, stamp: SessionStamp | null, attachments?: Artifact[]) => {
      void runInOrder(chat, async () => {
        sendingRef.current += 1;
        try {
          // After the wait in the order chain: the session and the PC must be the same.
          if (!sessionStillCurrent(stamp)) {
            dropDelivery(item, chat);
            return;
          }
          await waitForAttachedPictures(attachments);
          // After the wait for the pictures: check both again before the post.
          if (!sessionStillCurrent(stamp)) {
            dropDelivery(item, chat);
            return;
          }
          await deliver(item, chat, stamp);
        } finally {
          dropSaved(item.clientMessageId);
          sendingRef.current = Math.max(0, sendingRef.current - 1);
        }
      });
    },
    [deliver, dropDelivery, dropSaved, runInOrder, sessionStillCurrent],
  );

  const setComposingOutgoingItem = useCallback((item: OutgoingText | null) => {
    newChatOutgoingRef.current = item;
    setComposingOutgoing(item);
  }, []);

  const runNewChatFlow = useCallback((event: NewChatEvent): NewChatEffect[] => {
    const { state, effects } = reduceNewChat(newChatRef.current, event);
    newChatRef.current = state;
    setNewChatState(state);
    return effects;
  }, []);

  const existingBotNames = useCallback((): string[] => {
    const botsNow = chatRef.current.bots.length ? chatRef.current.bots : lastStateRef.current?.bots ?? [];
    return botsNow.map((bot) => bot.name);
  }, []);

  const renameNewChatFromWords = useCallback(
    async (botId: string, text: string) => {
      const flow = newChatRef.current;
      if (flow.phase !== 'open' || flow.botId !== botId || !flow.awaitingWords || flow.ownerRenamed) return;
      const cleaned = text.trim();
      if (!cleaned || /^(voice message|attachment)$/i.test(cleaned)) return;
      const effects = runNewChatFlow({
        type: 'wordsKnown',
        text: cleaned,
        existingNames: existingBotNames(),
      });
      for (const effect of effects) {
        if (effect.type !== 'rename') continue;
        try {
          const bot = await api.updateBot(effect.botId, { name: effect.name });
          dispatchChat({ type: 'botUpdated', bot });
          const nextState = lastStateRef.current
            ? {
                ...lastStateRef.current,
                bots: (lastStateRef.current.bots ?? []).map((entry) => (entry.id === bot.id ? bot : entry)),
              }
            : lastStateRef.current;
          lastStateRef.current = nextState;
          if (nextState) setAppState(nextState);
        } catch {
          // The name stays; the owner can rename it in Chat settings.
        }
      }
    },
    [api, existingBotNames, runNewChatFlow],
  );

  // Once the first words of a voice-only chat are known, rename it once.
  useEffect(() => {
    const flow = newChatRef.current;
    if (flow.phase !== 'open' || !flow.botId || !flow.awaitingWords || flow.ownerRenamed) return;
    const bot = (appState?.bots ?? chat.bots).find((entry) => entry.id === flow.botId);
    if (bot?.lastMessage?.from === 'owner' && bot.lastMessage.text) {
      void renameNewChatFromWords(bot.id, bot.lastMessage.text);
      return;
    }
    if (chat.activeBotId === flow.botId) {
      const list = [...chat.earlierMessages, ...chat.stateMessages];
      const owner = list.find((message) => message.role === 'user' && (message.text || message.displayText || message.audioCaption));
      const words = owner?.text || owner?.displayText || owner?.audioCaption || '';
      if (words) void renameNewChatFromWords(flow.botId, words);
    }
  }, [appState, chat, renameNewChatFromWords]);

  const buildFirstOutgoing = useCallback(
    (botId: string, input: NewChatInput): OutgoingText => {
      const current = chatRef.current;
      const chat = chatKey(botId);
      if (input.voiceFile) {
        const payload = buildAudioMessagePayload(
          {
            threadId: current.threadId,
            botId,
            text: '',
            replyToMessageId: input.replyToId || undefined,
            chatClearedAt: current.chatClearedAt || undefined,
          },
          input.displayItem.clientMessageId,
        );
        return {
          kind: 'text',
          clientMessageId: input.displayItem.clientMessageId,
          chat,
          status: 'sending',
          payload,
          displayText: 'Voice message',
          replyToId: input.replyToId ?? undefined,
          audioFile: input.voiceFile,
          createdAt: input.displayItem.createdAt,
        };
      }
      const draft: DraftInput = {
        text: input.text.trim(),
        threadId: current.threadId,
        botId,
        attachmentIds: input.attachmentIds,
        replyToMessageId: input.replyToId || undefined,
        chatClearedAt: current.chatClearedAt || undefined,
      };
      return {
        ...createOutgoingText(draft, {
          id: input.displayItem.clientMessageId,
          replyToPreview: undefined,
          attachments: input.attachments?.map((artifact) => ({
            id: artifact.id,
            name: artifact.name,
            mimeType: artifact.mimeType,
          })),
          now: input.displayItem.createdAt,
        }),
        chat,
      };
    },
    [],
  );

  const sendFirstToCreatedBot = useCallback(
    async (botId: string, input: NewChatInput) => {
      const item = buildFirstOutgoing(botId, input);
      const chat = chatKey(botId);
      setComposingOutgoingItem(null);
      newChatPendingRef.current = null;
      dispatchChat({ type: 'outgoing/add', item, chat });
      trackSaved(item, input.stamp);
      sendingRef.current += 1;
      try {
        if (!sessionStillCurrent(input.stamp)) {
          dropDelivery(item, chat);
          return;
        }
        await waitForAttachedPictures(input.attachments);
        if (!sessionStillCurrent(input.stamp)) {
          dropDelivery(item, chat);
          return;
        }
        const result = await deliver(item, chat, input.stamp);
        if (result.status === 'accepted') {
          runNewChatFlow({ type: 'sent' });
          const response = postResponsesRef.current.get(item.clientMessageId);
          postResponsesRef.current.delete(item.clientMessageId);
          const words = firstWordsOfResponse(response);
          if (words) void renameNewChatFromWords(botId, words);
        } else {
          runNewChatFlow({ type: 'sendFailed', message: result.error ?? 'The message was not sent.' });
        }
      } finally {
        dropSaved(item.clientMessageId);
        sendingRef.current = Math.max(0, sendingRef.current - 1);
      }
    },
    [buildFirstOutgoing, deliver, dropDelivery, dropSaved, renameNewChatFromWords, runNewChatFlow, sessionStillCurrent, setComposingOutgoingItem, trackSaved],
  );

  const createNewChatForFlow = useCallback(
    async (name: string, input: NewChatInput) => {
      try {
        const bot = await api.createBot(name, composingModelRef.current ?? null);
        dispatchChat({ type: 'botCreated', bot, seq: stateSeqRef.current });
        const withBot = (existing: AppState | null): AppState | null => {
          if (!existing) return existing;
          const list = existing.bots ?? [];
          const found = list.some((entry) => entry.id === bot.id);
          return {
            ...existing,
            bots: found ? list.map((entry) => (entry.id === bot.id ? bot : entry)) : [...list, bot],
          };
        };
        const nextState = withBot(lastStateRef.current);
        lastStateRef.current = nextState;
        if (nextState) setAppState(nextState);
        setHiddenGreetingBots((ids) => (ids.includes(bot.id) ? ids : [...ids, bot.id]));
        const effects = runNewChatFlow({ type: 'created', botId: bot.id });
        composingRef.current = false;
        setComposingChat(false);
        composingModelRef.current = null;
        setComposingModel(null);
        dispatchChat({ type: 'switchChat', botId: bot.id, draft: '', replyToId: input.replyToId ?? null });
        dispatchChat({ type: 'draft', text: '' });
        writeSharedSetting('lastOpenedChat', bot.id);
        const epoch = sessionEpoch.current;
        const controller = ensureAbort();
        void loadBotPage(bot.id, epoch, controller.signal);
        for (const effect of effects) {
          if (effect.type === 'send') await sendFirstToCreatedBot(effect.botId, input);
        }
      } catch (error) {
        if (error instanceof ApiError && error.kind === 'not_reachable') {
          setOnline(false);
          void refreshState();
        }
        const message = error instanceof Error ? error.message : 'The chat could not be created. Try again.';
        const failedItem: OutgoingText = {
          ...input.displayItem,
          status: 'failed',
          error: message,
          errorKind: error instanceof ApiError ? (error.kind === 'not_reachable' ? 'not_reachable' : 'server') : undefined,
          errorStatus: error instanceof ApiError ? error.status ?? undefined : undefined,
        };
        setComposingOutgoingItem(failedItem);
        runNewChatFlow({ type: 'createFailed', message });
      }
    },
    [api, ensureAbort, loadBotPage, refreshState, runNewChatFlow, sendFirstToCreatedBot, setComposingOutgoingItem],
  );

  const retryNewChat = useCallback(async () => {
    const flow = newChatRef.current;
    const pending = newChatPendingRef.current;
    if (!flow.failed || !pending) return;
    const effects = runNewChatFlow({ type: 'retry', existingNames: existingBotNames() });
    if (flow.botId) {
      // The chat exists: the failed message sits in that chat, where Retry works as usual.
      const chat = chatKey(flow.botId);
      const item = chatRef.current.outgoing.find((entry) => entry.clientMessageId === pending.displayItem.clientMessageId);
      if (item) dispatchChat({ type: 'outgoing/update', item: { ...item, status: 'sending', error: undefined, errorKind: undefined }, chat });
      return;
    }
    for (const effect of effects) {
      if (effect.type !== 'create') continue;
      setComposingOutgoingItem({ ...pending.displayItem, status: 'sending', error: undefined, errorKind: undefined });
      await createNewChatForFlow(effect.name, pending);
    }
  }, [createNewChatForFlow, existingBotNames, runNewChatFlow, setComposingOutgoingItem]);

  const clearNewChatFailed = useCallback(() => {
    newChatPendingRef.current = null;
    setComposingOutgoingItem(null);
    const fresh: NewChatState = { ...initialNewChatState, phase: 'composing' };
    newChatRef.current = fresh;
    setNewChatState(fresh);
  }, [setComposingOutgoingItem]);

  const sendText = useCallback(
    async (input: { text: string; attachmentIds?: string[]; attachments?: Artifact[]; replyToId?: string | null }) => {
      const current = chatRef.current;
      if (!current.threadId) return;
      const text = input.text.trim();
      if (!text && !input.attachmentIds?.length) return;
      const draft: DraftInput = {
        text,
        threadId: current.threadId,
        botId: current.activeBotId ?? undefined,
        attachmentIds: input.attachmentIds,
        replyToMessageId: input.replyToId || undefined,
        chatClearedAt: current.chatClearedAt || undefined,
      };
      let chat = chatKey(current.activeBotId);
      let item: OutgoingText = { ...createOutgoingText(draft, { replyToPreview: undefined }), chat };
      const stamp = stampNow();
      if (composingRef.current) {
        if (newChatRef.current.phase !== 'composing') return;
        const first: NewChatFirstMessage = {
          text,
          hasVoice: false,
          hasPictures: Boolean(input.attachmentIds?.length || input.attachments?.length),
          attachmentIds: input.attachmentIds,
        };
        const pendingInput: NewChatInput = {
          text,
          attachmentIds: input.attachmentIds,
          attachments: input.attachments,
          replyToId: input.replyToId ?? null,
          displayItem: { ...item, chat: newChatChatKey(newChatRef.current), status: 'sending' },
          stamp,
        };
        newChatPendingRef.current = pendingInput;
        setComposingOutgoingItem(pendingInput.displayItem);
        const effects = runNewChatFlow({
          type: 'submit',
          message: first,
          existingNames: existingBotNames(),
        });
        for (const effect of effects) {
          if (effect.type === 'create') await createNewChatForFlow(effect.name, pendingInput);
        }
        return;
      }
      // Post at once, busy or not. Messages typed quickly go one after another in typed order.
      const attachments = input.attachments;
      dispatchChat({ type: 'outgoing/add', item, chat });
      trackSaved(item, stamp);
      startDelivery(item, chat, stamp, attachments);
    },
    [createNewChatForFlow, existingBotNames, runNewChatFlow, setComposingOutgoingItem, startDelivery, stampNow, trackSaved],
  );

  const sendMainChatMessage = useCallback(
    async (text: string): Promise<boolean> => {
      const threadId = lastStateRef.current?.threadId || chatRef.current.threadId;
      const trimmed = text.trim();
      if (!threadId || !trimmed) return false;
      const stamp = stampNow();
      const item: OutgoingText = { ...createOutgoingText({ text: trimmed, threadId }), chat: 'main' };
      dispatchChat({ type: 'outgoing/add', item, chat: 'main' });
      trackSaved(item, stamp);
      startDelivery(item, 'main', stamp);
      return true;
    },
    [startDelivery, stampNow, trackSaved],
  );

  const sendVoice = useCallback(
    async (file: UploadFile, replyToId?: string | null) => {
      const current = chatRef.current;
      if (!current.threadId) return;
      const clientMessageId = uuidv4();
      const chat = chatKey(current.activeBotId);
      const payload = buildAudioMessagePayload(
        {
          threadId: current.threadId,
          botId: current.activeBotId ?? undefined,
          text: '',
          replyToMessageId: replyToId || undefined,
          chatClearedAt: current.chatClearedAt || undefined,
        },
        clientMessageId,
      );
      const item: OutgoingText = {
        kind: 'text',
        clientMessageId,
        chat,
        status: 'sending',
        payload,
        displayText: 'Voice message',
        replyToId: replyToId ?? undefined,
        audioFile: file,
        createdAt: Date.now(),
      };
      const stamp = stampNow();
      if (composingRef.current) {
        if (newChatRef.current.phase !== 'composing') return;
        const first: NewChatFirstMessage = { text: '', hasVoice: true, hasPictures: false };
        const pendingInput: NewChatInput = {
          text: '',
          voiceFile: file,
          replyToId: replyToId ?? null,
          displayItem: { ...item, chat: newChatChatKey(newChatRef.current), status: 'sending' },
          stamp,
        };
        newChatPendingRef.current = pendingInput;
        setComposingOutgoingItem(pendingInput.displayItem);
        const effects = runNewChatFlow({
          type: 'submit',
          message: first,
          existingNames: existingBotNames(),
        });
        for (const effect of effects) {
          if (effect.type === 'create') await createNewChatForFlow(effect.name, pendingInput);
        }
        return;
      }
      dispatchChat({ type: 'outgoing/add', item, chat });
      startDelivery(item, chat, stamp);
    },
    [createNewChatForFlow, existingBotNames, runNewChatFlow, setComposingOutgoingItem, startDelivery, stampNow],
  );

  const retryMessage = useCallback(
    async (clientMessageId: string) => {
      if (retryInFlight.current.has(clientMessageId)) return;
      const current = chatRef.current;
      const chat = chatKey(current.activeBotId);
      const item = current.outgoing.find((entry) => entry.clientMessageId === clientMessageId);
      if (!item || item.status !== 'failed') return;
      const owner = item.chat ?? chat;
      const stamp = stampNow();
      retryInFlight.current.add(clientMessageId);
      const sending: Outgoing = { ...item, chat: owner, status: 'sending', error: undefined, errorKind: undefined };
      dispatchChat({ type: 'outgoing/update', item: sending, chat: owner });
      trackSaved(sending, stamp);
      void runInOrder(owner, async () => {
        sendingRef.current += 1;
        try {
          // After the wait in the order chain: the session and the PC must be the same.
          if (!sessionStillCurrent(stamp)) {
            dropDelivery(sending, owner);
            return;
          }
          // Retry keeps the payload and the same clientMessageId.
          await deliver(sending, owner, stamp);
        } finally {
          dropSaved(clientMessageId);
          sendingRef.current = Math.max(0, sendingRef.current - 1);
          retryInFlight.current.delete(clientMessageId);
        }
      });
    },
    [deliver, dropDelivery, dropSaved, runInOrder, sessionStillCurrent, stampNow, trackSaved],
  );

  // Saved outgoing messages: messages an older version saved as queued are sent
  // once after the update, in order, with their old clientMessageId.
  useEffect(() => {
    if (!sessionReady || outboxLoadedRef.current) return;
    outboxLoadedRef.current = true;
    void (async () => {
      let legacy: Array<string | null> = [];
      try {
        const stored = await SecureStore.getItemAsync(SAVED_OUTBOX_KEY).catch(() => null);
        legacy = await Promise.all(LEGACY_QUEUE_KEYS.map((key) => SecureStore.getItemAsync(key).catch(() => null)));
        const connected = getSession();
        if (!connected) return;
        const merged = mergeSavedOutbox(stored, legacy);
        // Only entries of the connected address are sent; others are deleted.
        // Old entries without an address are sent only on the saved session the app started with.
        const { keep } = splitSavedOutbox(merged, connected.baseUrl, startedServerRef.current);
        outboxRef.current = keep;
        await writeOutbox();
        for (const key of LEGACY_QUEUE_KEYS) {
          if (key !== SAVED_OUTBOX_KEY) void SecureStore.deleteItemAsync(key).catch(() => undefined);
        }
        if (!keep.length) return;
        const stamp = stampNow();
        if (!stamp || !sessionStillCurrent(stamp)) return;
        const activeChat = chatKey(chatRef.current.activeBotId);
        for (const entry of keep) {
          const existing = chatRef.current.outgoing.some((item) => item.clientMessageId === entry.clientMessageId);
          if (existing) continue;
          const chat = entry.chat === activeChat || chatRef.current.buckets[entry.chat ?? ''] ? (entry.chat ?? activeChat) : activeChat;
          const item = restoreSavedOutgoing(entry, chat);
          dispatchChat({ type: 'outgoing/add', item, chat });
          trackSaved(item, stamp);
          startDelivery(item, chat, stamp);
        }
      } catch {
        // Best effort: a broken saved list never blocks the app.
      }
    })();
  }, [sessionReady, startDelivery, stampNow, sessionStillCurrent, trackSaved, writeOutbox]);

  // An unknown working turn id ends after 10 seconds; known finished turns go at once.
  useEffect(() => {
    const activeKey = chatKey(chat.activeBotId);
    const ids = chat.activeBotId === null ? chat.workingTurnIds : chat.buckets[activeKey]?.workingTurnIds ?? chat.workingTurnIds;
    if (!ids.length) return;
    const timer = setInterval(() => {
      dispatchChat({ type: 'working/prune', now: Date.now() });
    }, 1000);
    return () => clearInterval(timer);
  }, [chat.activeBotId, chat.buckets, chat.workingTurnIds]);

  const removeOutgoing = useCallback((clientMessageId: string) => {
    const current = chatRef.current;
    const item = current.outgoing.find((entry) => entry.clientMessageId === clientMessageId);
    const chat = item?.chat ?? chatKey(current.activeBotId);
    dispatchChat({ type: 'outgoing/remove', clientMessageId, chat });
  }, []);

  const approve = useCallback(
    (message: Message, approved: boolean) => {
      const current = chatRef.current;
      if (!current.threadId || !message.approval) return;
      if (current.decisions[message.id] || decisionsInFlight.current.has(message.id)) return;
      decisionsInFlight.current.add(message.id);
      const chat = chatKey(current.activeBotId);
      const item = {
        ...createApprovalOutgoing(
          message,
          approved,
          current.threadId,
          undefined,
          undefined,
          current.activeBotId ?? undefined,
        ),
        chat,
      };
      dispatchChat({
        type: 'decision/start',
        messageId: message.id,
        decision: approved ? 'approved' : 'declined',
        item,
        chat,
      });
      sendingRef.current += 1;
      const stamp = stampNow();
      void deliver(item, chat, stamp)
        .finally(() => {
          sendingRef.current = Math.max(0, sendingRef.current - 1);
          decisionsInFlight.current.delete(message.id);
        });
    },
    [deliver, stampNow],
  );

  const answerQuestion = useCallback(
    (message: Message, choiceIds: string[], customText?: string) => {
      const current = chatRef.current;
      if (!current.threadId) return;
      if (current.decisions[message.id] || decisionsInFlight.current.has(message.id)) return;
      if (!choiceIds.length && !customText?.trim()) return;
      decisionsInFlight.current.add(message.id);
      const chat = chatKey(current.activeBotId);
      const item = {
        ...createChoiceOutgoing(
          message,
          choiceIds,
          current.threadId,
          undefined,
          undefined,
          current.activeBotId ?? undefined,
          customText,
        ),
        chat,
      };
      dispatchChat({
        type: 'decision/start',
        messageId: message.id,
        decision: 'answered',
        item,
        chat,
      });
      sendingRef.current += 1;
      const stamp = stampNow();
      void deliver(item, chat, stamp)
        .finally(() => {
          sendingRef.current = Math.max(0, sendingRef.current - 1);
          decisionsInFlight.current.delete(message.id);
        });
    },
    [deliver, stampNow],
  );

  const stopWork = useCallback(async () => {
    const botId = chatRef.current.activeBotId;
    try {
      await api.stopThread(botId ? { botId } : {});
    } catch {
      // The next refresh shows the real state.
    }
    await refreshState();
  }, [api, refreshState]);

  // --- Drafts and reply target -------------------------------------------

  const setDraft = useCallback(
    (text: string) => {
      setComposerHasText(text.trim().length > 0);
      dispatchChat({ type: 'draft', text });
      // The new chat has its own draft that leaves nothing behind; it never overwrites another chat's draft.
      if (composingRef.current) return;
      const key = draftKey(chatRef.current.threadId, chatRef.current.activeBotId);
      commitDrafts(updateDraft(draftsRef.current, key, { text }));
    },
    [commitDrafts],
  );

  const setReplyTo = useCallback(
    (messageId: string | null) => {
      dispatchChat({ type: 'replyTo', messageId });
      if (composingRef.current) return;
      const key = draftKey(chatRef.current.threadId, chatRef.current.activeBotId);
      commitDrafts(updateDraft(draftsRef.current, key, { replyToId: messageId }));
    },
    [commitDrafts],
  );

  const openChat = useCallback(
    async (botId: string | null) => {
      const current = chatRef.current;
      const leftComposing = composingRef.current;
      if (composingRef.current) {
        composingRef.current = false;
        setComposingChat(false);
        runNewChatFlow({ type: 'leave' });
        newChatPendingRef.current = null;
        setComposingOutgoingItem(null);
        composingModelRef.current = null;
        setComposingModel(null);
      }
      if (botId === current.activeBotId) {
        // Leaving a new chat back to the same chat puts that chat's own draft back.
        if (leftComposing) {
          const key = draftKey(current.threadId, current.activeBotId);
          const saved = draftsRef.current[key];
          dispatchChat({ type: 'switchChat', botId, draft: saved?.text ?? '', replyToId: saved?.replyToId ?? null });
        }
        return;
      }
      if (botId && !current.bots.some((bot) => bot.id === botId) && !(lastStateRef.current?.bots ?? []).some((bot) => bot.id === botId)) {
        return;
      }
      const key = draftKey(current.threadId, botId);
      commitDrafts(moveDraft(draftsRef.current, draftKey('', botId), key));
      const saved = draftsRef.current[key];
      draftAppliedForKey.current = current.threadId ? key : null;
      dispatchChat({
        type: 'switchChat',
        botId,
        draft: saved?.text ?? '',
        replyToId: saved?.replyToId ?? null,
      });
      writeSharedSetting('lastOpenedChat', botId ?? 'main');
      if (botId) {
        const epoch = sessionEpoch.current;
        const controller = ensureAbort();
        await loadBotPage(botId, epoch, controller.signal);
      } else {
        void refreshState();
      }
    },
    [commitDrafts, ensureAbort, loadBotPage, refreshState, runNewChatFlow, setComposingOutgoingItem],
  );

  // The last opened chat changed on the PC shows here at once (TASK-19W 1, 3).
  useEffect(() => {
    if (!sessionReady) return;
    const wanted = sharedSettings.lastOpenedChat;
    if (!wanted) return;
    const currentChat = chatRef.current.activeBotId ?? 'main';
    if (wanted === currentChat) {
      lastChatAppliedRef.current = wanted;
      return;
    }
    if (composingRef.current || lastChatAppliedRef.current === wanted) return;
    if (wanted !== 'main') {
      const known = (lastStateRef.current?.bots ?? chatRef.current.bots ?? []).some((bot) => bot.id === wanted);
      if (!known) return;
    }
    lastChatAppliedRef.current = wanted;
    void openChat(wanted === 'main' ? null : wanted);
  }, [appState, openChat, sessionReady, sharedSettings.lastOpenedChat]);

  const startNewChat = useCallback(() => {
    const flow = newChatRef.current;
    if ((flow.phase === 'composing' || flow.phase === 'creating') && !flow.failed) {
      if (!composingRef.current) {
        composingRef.current = true;
        setComposingChat(true);
      }
      return;
    }
    const { state } = reduceNewChat(flow, { type: 'start' });
    newChatRef.current = state;
    setNewChatState(state);
    newChatPendingRef.current = null;
    setComposingOutgoingItem(null);
    composingRef.current = true;
    setComposingChat(true);
    composingModelRef.current = null;
    setComposingModel(null);
    dispatchChat({ type: 'draft', text: '' });
    dispatchChat({ type: 'replyTo', messageId: null });
    setComposerFocusNonce((value) => value + 1);
  }, [setComposingOutgoingItem]);

  const chooseComposingModel = useCallback((selection: ModelSelection) => {
    composingModelRef.current = selection;
    setComposingModel(selection);
  }, []);

  const chatDeleter = useMemo(
    () =>
      createChatDeleter(async (botId) => {
        try {
          await api.deleteBot(botId);
          return { ok: true };
        } catch (error) {
          if (error instanceof ApiError) {
            if (error.status === 404) return { ok: false, status: 404, message: error.message };
            if (error.kind === 'not_reachable') {
              setOnline(false);
              void refreshState();
              return { ok: false, offline: true, message: error.message };
            }
            return { ok: false, status: error.status ?? undefined, message: error.message };
          }
          return { ok: false, message: error instanceof Error ? error.message : 'Try again.' };
        }
      }),
    [api, refreshState],
  );
  chatDeleterRef.current = chatDeleter;

  const cleanupDeletedChat = useCallback(
    (botId: string) => {
      const active = chatRef.current.activeBotId === botId;
      const bucket = active
        ? {
            outgoing: chatRef.current.outgoing,
            stateMessages: chatRef.current.stateMessages,
            earlierMessages: chatRef.current.earlierMessages,
          }
        : chatRef.current.buckets[chatKey(botId)];
      if (bucket) {
        for (const item of bucket.outgoing ?? []) dropSaved(item.clientMessageId);
        deleteChatFiles([...(bucket.earlierMessages ?? []), ...(bucket.stateMessages ?? [])]);
      }
      const seen = seenRepliesRef.current;
      if (botId in seen) {
        const nextSeen = { ...seen };
        delete nextSeen[botId];
        seenRepliesRef.current = nextSeen;
        setSeenReplies(nextSeen);
        void SecureStore.setItemAsync(SEEN_BOTS_KEY, JSON.stringify(nextSeen)).catch(() => undefined);
      }
      const nextState = lastStateRef.current
        ? { ...lastStateRef.current, bots: (lastStateRef.current.bots ?? []).filter((bot) => bot.id !== botId) }
        : lastStateRef.current;
      lastStateRef.current = nextState;
      if (nextState) setAppState(nextState);
      const cacheBase = serverUrl ?? getBaseUrl();
      if (nextState && cacheBase) scheduleCache(nextState, cacheBase);
      const deletedSeq = stateSeqRef.current;
      deletedBotsRef.current = [
        ...deletedBotsRef.current.filter((entry) => entry.id !== botId),
        { id: botId, seq: deletedSeq },
      ];
      dispatchChat({ type: 'botDeleted', botId, seq: deletedSeq });
      const remaining = Object.fromEntries(
        Object.entries(draftsRef.current).filter(([key]) => !key.includes(botId)),
      );
      if (Object.keys(remaining).length !== Object.keys(draftsRef.current).length) commitDrafts(remaining);
      setHiddenGreetingBots((ids) => ids.filter((id) => id !== botId));
      if (active) void openChat(null);
      if (newChatRef.current.botId === botId) {
        const fresh: NewChatState = { ...initialNewChatState, phase: 'composing' };
        newChatRef.current = fresh;
        setNewChatState(fresh);
        newChatPendingRef.current = null;
        setComposingOutgoingItem(null);
      }
      void clearChatNotifications(botId).catch(() => undefined);
    },
    [commitDrafts, openChat, scheduleCache, serverUrl, setComposingOutgoingItem],
  );

  const deleteChat = useCallback(
    async (botId: string): Promise<{ ok: boolean; message?: string }> => {
      if (!botId || !getSession()) return { ok: false, message: 'Connect to your server first.' };
      const result = await chatDeleter.deleteOne(botId);
      if (!result.ok) return result;
      cleanupDeletedChat(botId);
      void refreshState();
      return { ok: true };
    },
    [chatDeleter, cleanupDeletedChat, refreshState],
  );

  const deleteChats = useCallback(
    async (
      entries: Array<{ id: string; name: string }>,
    ): Promise<{ deleted: string[]; failed: Array<{ name: string; reason: string }> }> => {
      const deleted: string[] = [];
      const failed: Array<{ name: string; reason: string }> = [];
      if (!getSession()) {
        return {
          deleted,
          failed: entries.map((entry) => ({ name: entry.name, reason: 'Connect to your server first.' })),
        };
      }
      for (const entry of entries) {
        const result = await chatDeleter.deleteOne(entry.id);
        if (result.ok) {
          cleanupDeletedChat(entry.id);
          deleted.push(entry.name);
        } else {
          failed.push({ name: entry.name, reason: result.message ?? 'Try again.' });
        }
      }
      if (deleted.length) void refreshState();
      return { deleted, failed };
    },
    [chatDeleter, cleanupDeletedChat, refreshState],
  );

  const updateChatBot = useCallback(
    async (
      botId: string,
      change: { name?: string; job?: string; instructions?: string; avatar?: string; model?: ModelSelection },
    ): Promise<Bot> => {
      const bot = await api.updateBot(botId, change);
      if (change.name !== undefined && newChatRef.current.botId === botId) {
        runNewChatFlow({ type: 'ownerRenamed' });
      }
      dispatchChat({ type: 'botUpdated', bot });
      const nextState = lastStateRef.current
        ? {
            ...lastStateRef.current,
            bots: (lastStateRef.current.bots ?? []).map((entry) => (entry.id === bot.id ? bot : entry)),
          }
        : lastStateRef.current;
      lastStateRef.current = nextState;
      if (nextState) setAppState(nextState);
      return bot;
    },
    [api, runNewChatFlow],
  );

  const loadOlder = useCallback(async () => {
    const current = chatRef.current;
    const chat = chatKey(current.activeBotId);
    const threadId = current.threadId;
    const epoch = sessionEpoch.current;
    const all = [...current.earlierMessages, ...current.stateMessages];
    const oldest = all[0];
    if (!oldest) return;
    try {
      const page = current.activeBotId
        ? await api.getBotMessages(current.activeBotId, { before: oldest.createdAt, beforeId: oldest.id })
        : await api.getMessages({
            before: oldest.createdAt,
            beforeId: oldest.id,
            threadId: current.threadId || undefined,
          });
      const open = chatRef.current;
      if (
        !isCurrentChatTarget(
          { chat, threadId, epoch },
          {
            chat: chatKey(open.activeBotId),
            threadId: open.threadId,
            epoch: sessionEpoch.current,
            hasSession: getSession() !== null,
          },
        )
      ) {
        return;
      }
      dispatchChat({
        type: 'older',
        messages: page.messages ?? [],
        hasMore: Boolean(page.hasMore),
        chat,
        threadId,
      });
      setOnline(true);
    } catch (error) {
      if (epoch === sessionEpoch.current && getSession() !== null && error instanceof ApiError && error.kind === 'not_reachable') {
        setOnline(false);
        dispatchChat({ type: 'working/lost' });
      }
      throw error;
    }
  }, [api]);

  const uploadAttachment = useCallback(
    async (file: UploadFile): Promise<Artifact> => api.uploadFile(file),
    [api],
  );

  const fillComposer = useCallback((text: string) => {
    setComposerFill({ nonce: Date.now(), text });
    setComposerFocusNonce((value) => value + 1);
  }, []);

  const fillComposerPicture = useCallback((artifact: Artifact) => {
    composerPictureNonce.current += 1;
    setComposerPictureFill({ nonce: composerPictureNonce.current, artifact });
    setComposerFocusNonce((value) => value + 1);
  }, []);

  // A widget deep link focuses the message field without sending anything.
  const focusComposer = useCallback(() => {
    setComposerFocusNonce((value) => value + 1);
  }, []);

  // Mic deep link: focus the field and start the hands-free microphone.
  const requestComposerMic = useCallback(() => {
    setComposerMicNonce((value) => value + 1);
    setComposerFocusNonce((value) => value + 1);
  }, []);

  // The last My App opened becomes the widget's chosen app.
  const chooseWidgetApp = useCallback((appId: string) => {
    const id = typeof appId === 'string' ? appId.trim() : '';
    if (!id) return;
    setWidgetChosenAppId(id);
    void saveChosenWidgetApp(id);
  }, []);

  // --- Session ------------------------------------------------------------

  const signInWithSession = useCallback((baseUrl: string) => {
    refusingRef.current = false;
    sessionEpoch.current += 1;
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    pendingChatRestored.current = false;
    setAuthError(null);
    setServerUrl(baseUrl);
    setSessionReady(true);
  }, []);

  const signOut = useCallback(async () => {
    refusingRef.current = false;
    sessionEpoch.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (refreshDebounce.current) {
      clearTimeout(refreshDebounce.current);
      refreshDebounce.current = null;
    }
    await forgetSession();
    await clearPersistentData();
    try {
      await SecureStore.deleteItemAsync(LAST_CHAT_KEY);
    } catch {
      // Best effort.
    }
    draftAppliedForKey.current = null;
    pendingChatRef.current = null;
    pendingChatRestored.current = true;
    lastStateRef.current = null;
    setAppState(null);
    setServerUrl(null);
    setOnline(true);
    setAuthError(null);
    setSessionReady(false);
    dispatchChat({ type: 'reset', draft: '' });
    streamRef.current = streamReducer(streamRef.current, { type: 'reset' });
    streamStore.clear();
  }, [clearPersistentData, streamStore]);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  // --- Server resources ---------------------------------------------------

  const makeImageSource = useCallback((pathOrUrl: string) => {
    const session = getSession();
    const base = getBaseUrl();
    if (!session || !base) return { uri: pathOrUrl };
    const url = serverUrlFor(base, pathOrUrl);
    if (!url) return { uri: pathOrUrl };
    return {
      uri: url,
      headers: { Authorization: `Bearer ${session.token}` },
    };
  }, []);

  // Reads only the first bytes so a card or file with no type or name can be
  // told apart: a video container is not drawn as a broken picture (H5).
  const probeArtifactVideo = useCallback(async (artifactId: string): Promise<boolean> => {
    const session = getSession();
    const base = getBaseUrl();
    if (!session || !base || !artifactId) return false;
    const url = serverUrlFor(base, `/api/artifacts/${encodeURIComponent(artifactId)}/content`);
    if (!url) return false;
    let current = url;
    let sendToken = true;
    try {
      for (let attempt = 0; attempt <= 3; attempt += 1) {
        const response = await expoFetch(current, {
          headers: sendToken
            ? { Authorization: `Bearer ${session.token}`, Range: 'bytes=0-15' }
            : { Range: 'bytes=0-15' },
          redirect: 'manual',
        });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (!location) return false;
          const redirect = resolveDownloadRedirect(base, current, location);
          if (!redirect) return false;
          sendToken = redirect.sendToken;
          current = redirect.url;
          continue;
        }
        if (!response.ok) return false;
        const bytes = await response.bytes();
        return looksLikeVideoBytes(bytes);
      }
      return false;
    } catch {
      return false;
    }
  }, []);

  const resolveAppLogo = useCallback(
    (input: { slug?: string; name?: string; logoUrl?: string }): string | undefined => {
      const direct = input.logoUrl?.trim();
      if (direct) return direct;
      if (input.slug) {
        const bySlug = catalogLogos[input.slug.trim().toLowerCase()]?.trim();
        if (bySlug) return bySlug;
      }
      if (input.name) {
        const byName = catalogLogos[input.name.trim().toLowerCase()]?.trim();
        if (byName) return byName;
      }
      return undefined;
    },
    [catalogLogos],
  );

  const fetchArtifactBytes = useCallback(async (artifact: Artifact, onProgress?: (doneBytes: number, totalBytes: number | null) => void): Promise<{ bytes: Uint8Array; url: string }> => {
    const session = getSession();
    const base = getBaseUrl();
    if (!session || !base) throw new Error('Connect to your server first.');
    const url = serverUrlFor(base, artifact.url);
    if (!url) throw new Error('This file is not on your server, so it was not downloaded.');
    const authHeaders = { Authorization: `Bearer ${session.token}` };
    let current = url;
    let sendToken = true;
    let response: Awaited<ReturnType<typeof expoFetch>> | null = null;
    try {
      for (let attempt = 0; attempt <= 3; attempt += 1) {
        const next = await expoFetch(current, {
          headers: sendToken ? authHeaders : {},
          redirect: 'manual',
        });
        response = next;
        if (next.status < 300 || next.status >= 400) break;
        const location = next.headers.get('location');
        if (!location) break;
        const redirect = resolveDownloadRedirect(base, current, location);
        if (!redirect) throw new Error('The download was redirected to another server, so it was stopped.');
        sendToken = redirect.sendToken;
        current = redirect.url;
        response = null;
      }
      if (!response) throw new Error('The download was redirected too many times.');
      if (!response.ok) throw new Error('The file could not be downloaded.');
      let bytes: Uint8Array;
      if (onProgress && response.body) {
        const rawTotal = Number(response.headers.get('content-length'));
        const total = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : null;
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let doneBytes = 0;
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          if (part.value && part.value.length) {
            chunks.push(part.value);
            doneBytes += part.value.length;
            onProgress(doneBytes, total);
          }
        }
        bytes = new Uint8Array(doneBytes);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
      } else {
        bytes = await response.bytes();
      }
      return { bytes, url };
    } catch (caught) {
      if (
        caught instanceof Error &&
        (caught.message.startsWith('The download was redirected') || caught.message === 'The file could not be downloaded.')
      ) {
        throw caught;
      }
      throw new Error('The file could not be downloaded. Check that your PC is reachable.');
    }
  }, []);

  const writeDownload = useCallback(async (name: string, bytes: Uint8Array): Promise<ExpoFile> => {
    const directory = downloadDirectory();
    try {
      directory.create({ intermediates: true, idempotent: true });
    } catch {
      // Already there.
    }
    const destination = new File(directory, name);
    if (!destination.exists) destination.create({ intermediates: true, overwrite: true });
    await destination.write(bytes);
    evictDownloadCache(directory, destination.name);
    return destination;
  }, []);

  const downloadArtifact = useCallback(
    async (
      artifact: Artifact,
      onProgress?: (doneBytes: number, totalBytes: number | null) => void,
    ): Promise<ExpoFile> => {
      const { bytes } = await fetchArtifactBytes(artifact, onProgress);
      return writeDownload(safeFileName(artifact.name), bytes);
    },
    [fetchArtifactBytes, writeDownload],
  );

  // Attached chat pictures also go to the picture maker when a media key is set.
  // They never block the message for more than 5 seconds and a failure is ignored.
  const uploadChatPictures = useCallback(
    async (attachments?: Artifact[]) => {
      const pictures = (attachments ?? []).filter((artifact) => isImageMime(artifact.mimeType, artifact.name));
      if (!pictures.length) return;
      try {
        const status = await api.getMediaKeyStatus();
        if (!status?.set) return;
      } catch {
        return;
      }
      for (const artifact of pictures) {
        try {
          const mime = (artifact.mimeType ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
          const { bytes } = await fetchArtifactBytes(artifact);
          const direct = (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp') && bytes.length <= MAX_UPLOAD_BYTES;
          if (direct) {
            await api.uploadMediaPicture(bytes, mime, undefined, true);
            continue;
          }
          const temporary = await writeDownload(`chat-picture-${artifact.id}-${Date.now()}`, bytes);
          let currentUri = temporary.uri;
          let converted: Uint8Array | null = null;
          for (const width of [2048, 1280, 800]) {
            const context = ImageManipulator.manipulate(currentUri);
            context.resize({ width });
            const rendered = await context.renderAsync();
            const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.82 });
            const savedBytes = new Uint8Array(await new File(saved.uri).arrayBuffer());
            currentUri = saved.uri;
            if (savedBytes.length <= MAX_UPLOAD_BYTES) {
              converted = savedBytes;
              break;
            }
          }
          if (converted) await api.uploadMediaPicture(converted, 'image/jpeg', undefined, true);
        } catch {
          // A picture that cannot be sent to the picture maker never stops the message.
        }
      }
    },
    [api, fetchArtifactBytes, writeDownload],
  );
  uploadChatPicturesRef.current = uploadChatPictures;

  const downloadPicture = useCallback(
    async (artifact: Artifact, cacheId?: string): Promise<DownloadedPicture> => {
      const { bytes } = await fetchArtifactBytes(artifact);
      const kind = detectImageKind({ bytes, mimeType: artifact.mimeType, name: artifact.name });
      const svgText = kind.kind === 'svg' ? new TextDecoder().decode(bytes) : null;
      const dimensions = svgText ? svgDimensions(svgText) : imageDimensions(bytes);
      const file = await writeDownload(imageCacheFileName(cacheId ?? artifact.id, kind.extension), bytes);
      return { file, kind, size: bytes.length, dimensions, svgText };
    },
    [fetchArtifactBytes, writeDownload],
  );

  const readArtifactText = useCallback(
    async (artifact: Artifact): Promise<string> => {
      const file = await downloadArtifact(artifact);
      return file.text();
    },
    [downloadArtifact],
  );

  const openArtifact = useCallback(
    async (artifact: Artifact): Promise<void> => {
      const file = await downloadArtifact(artifact);
      const canPreview = await file.canPreview();
      if (!canPreview) throw new Error('No app on this phone can preview this file. You can share it instead.');
      await file.preview();
    },
    [downloadArtifact],
  );

  const shareArtifact = useCallback(
    async (artifact: Artifact): Promise<void> => {
      const available = await Sharing.isAvailableAsync();
      if (!available) throw new Error('Sharing is not available on this phone.');
      const file = await downloadArtifact(artifact);
      await Sharing.shareAsync(file.uri, {
        mimeType: artifact.mimeType || undefined,
        dialogTitle: artifact.name,
      });
    },
    [downloadArtifact],
  );

  const bots = appState?.bots ?? chat.bots;
  const appStatus = useMemo(
    () => appRingState({ appState, chat, busy }),
    [appState, chat, busy],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      booting,
      sessionReady,
      serverUrl,
      online,
      refreshTick,
      appState,
      schedules,
      composerHasText,
      chat,
      bots,
      seenReplies,
      activeBotId: chat.activeBotId,
      appStatus,
      busy,
      streamStore,
      composerFill,
      composerPictureFill,
      composerFocusNonce,
      composerMicNonce,
      focusComposer,
      requestComposerMic,
      chooseWidgetApp,
      authError,
      api,
      myApps,
      myAppsLayout,
      myAppsRevision,
      myAppsLayoutRevision,
      myAppsListLoadedAt,
      myAppsError,
      refreshMyAppsIndex,
      saveMyAppsLayout,
      knownApps,
      composingChat,
      composingModel,
      composingOutgoing,
      hiddenGreetingBots,
      startNewChat,
      chooseComposingModel,
      retryNewChat,
      clearNewChatFailed,
      deleteChat,
      deleteChats,
      mediaJobs,
      refreshMediaJobs,
      removeMediaFile,
      sendMainChatMessage,
      setChatOnScreen,
      refreshNow: refreshState,
      loadOlder,
      openChat,
      updateChatBot,
      sendText,
      sendVoice,
      retryMessage,
      removeOutgoing,
      approve,
      answerQuestion,
      stopWork,
      setDraft,
      setReplyTo,
      uploadAttachment,
      fillComposer,
      fillComposerPicture,
      clearAuthError,
      signInWithSession,
      signOut,
      makeImageSource,
      probeArtifactVideo,
      resolveAppLogo,
      downloadArtifact,
      downloadPicture,
      readArtifactText,
      openArtifact,
      shareArtifact,
    }),
    [
      booting,
      sessionReady,
      serverUrl,
      online,
      refreshTick,
      appState,
      schedules,
      composerHasText,
      chat,
      bots,
      seenReplies,
      appStatus,
      busy,
      streamStore,
      composerFill,
      composerPictureFill,
      composerFocusNonce,
      composerMicNonce,
      focusComposer,
      requestComposerMic,
      chooseWidgetApp,
      authError,
      api,
      myApps,
      myAppsLayout,
      myAppsRevision,
      myAppsLayoutRevision,
      myAppsListLoadedAt,
      myAppsError,
      refreshMyAppsIndex,
      saveMyAppsLayout,
      knownApps,
      composingChat,
      composingModel,
      composingOutgoing,
      hiddenGreetingBots,
      startNewChat,
      chooseComposingModel,
      retryNewChat,
      clearNewChatFailed,
      deleteChat,
      deleteChats,
      mediaJobs,
      refreshMediaJobs,
      removeMediaFile,
      sendMainChatMessage,
      setChatOnScreen,
      refreshState,
      loadOlder,
      openChat,
      updateChatBot,
      sendText,
      sendVoice,
      retryMessage,
      removeOutgoing,
      approve,
      answerQuestion,
      stopWork,
      setDraft,
      setReplyTo,
      uploadAttachment,
      fillComposer,
      fillComposerPicture,
      clearAuthError,
      signInWithSession,
      signOut,
      makeImageSource,
      probeArtifactVideo,
      resolveAppLogo,
      downloadArtifact,
      downloadPicture,
      readArtifactText,
      openArtifact,
      shareArtifact,
      mediaJobs,
      refreshMediaJobs,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside AppProvider');
  return value;
}

/** Saves a tested connection and opens the app with it. */
export async function connectWithAddress(baseUrl: string, token: string): Promise<void> {
  await saveSession({ baseUrl, token });
  await saveStoredServerAddress(baseUrl);
}

/** Tests a server address and token with GET /api/state. */
export async function testConnection(baseUrl: string, token: string): Promise<void> {
  const client = createClientFor(baseUrl, token);
  await client.getState();
}
