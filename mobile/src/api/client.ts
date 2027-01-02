// HTTP client for the Nod v0.11.4 API (see API.md).
// Uses expo/fetch and always sends Authorization: Bearer <token>.
// Never sends cookies or Origin, and never puts the token in a URL.

import type { FullReminder } from '../lib/reminders-plan.ts';
import {
  parseSharedSettings,
  sharedPatchBody,
  type SharedSettingsSnapshot,
  type SharedSettingsValues,
} from '../lib/shared-settings.ts';
import type {
  MediaJob,
  MediaKeyStatus,
  MediaKind,
  MediaModel,
  MediaSettings,
} from '../lib/make.ts';
import type {
  AppState,
  Artifact,
  ArtifactEntry,
  ArtifactSort,
  ArtifactType,
  Bot,
  CatalogApp,
  Connection,
  ConnectResponse,
  McpServerAnswer,
  McpServerInput,
  McpRenameAnswer,
  DiscoveryAnswer,
  DiscoveryActionAnswer,
  AppSetupStatus,
  AppIconAnswer,
  ArtifactVersion,
  AddedSkillPreview,
  LocalSkill,
  MemoryArea,
  MemoryUpdate,
  MemoryView,
  SkillHistory,
  Message,
  MessageHistoryPage,
  ModelSelection,
  ModelsResponse,
  AzureModelsAnswer,
  OAuthStartResponse,
  OAuthStatusResponse,
  ScheduleIdea,
  Schedule,
  ScheduleHistory,
  Preferences,
  ChannelsAnswer,
  ChromeBrowserState,
  ChromeConnectAnswer,
  ComputerUseState,
  CurrentBrowser,
  LocalFilesKeepOut,
  SubmitMessageRequest,
  SubmitMessageResponse,
  Task,
  TaskDetail,
  TaskScheduleDraft,
  WorkspaceCommand,
  TrustCommand,
  TrustEntriesResponse,
  TrustLimitPatch,
  TrustStepPage,
  TrustView,
  TracesResponse,
  TurnTrace,
  PrivacyNoticeResponse,
  PublicConfiguration,
  PreparedIssue,
  WorkUsageResponse,
  AccountSettings,
  AccountUpdate,
  OnboardingProfile,
  SessionResponse,
  SpeechPrepareResult,
  SpeechPreviewAudio,
  SpeechSettings,
  ChannelChangeResponse,
  ChannelLinkStatus,
  ChannelProvider,
  ChannelSettings,
  PaymentRequest,
  PaymentRequestStatus,
  VaultActivity,
  VaultCardInput,
  VaultCardNumber,
  VaultCardUpdate,
  VaultEntry,
  VaultEntryDetails,
  VaultEntryPassword,
  VaultImportItem,
  VaultImportResult,
  VaultListEntry,
  VaultLoginInput,
  VaultLoginUpdate,
  LcEvalChecks,
  LcEvalRun,
  LcMemoryInput,
  LcMemoryItem,
  LcMemoryLayer,
  LcMiddlewareRule,
  LcRagDoc,
  LcRagDocInput,
  LcRagHit,
  LcResumeInput,
  LcTrace,
  LcTraceWithSpans,
  LcWorkflow,
  LcWorkflowRun,
} from './types';
import { serverUrlFor } from '../lib/address.ts';
import type { BrowserHandoffInput } from '../lib/browser.ts';
import type { SharedSpaceRole } from '../lib/shared-spaces-view.ts';
import { newChatBody } from '../lib/chat-avatar.ts';
import { renameEngineText, renameServerAnswer } from '../lib/engine-name.ts';
import { uuidv4 } from '../lib/ids.ts';
import {
  MY_APPS_API,
  MY_APPS_PREFIX,
  APP_DELETED_MESSAGE,
  NOT_SET_UP_MESSAGE,
  WRONG_MY_APPS_KEY_MESSAGE,
  bytesToBase64,
  classifyMyAppsFailure,
  parseMyAppDetail,
  parseMyAppItems,
  parseMyAppReminders,
  parseMyAppsChanges,
  parseMyAppsLayout,
  parseMyAppsList,
  type MyAppDetailAnswer,
  type MyAppItemsAnswer,
  type MyAppLayoutAnswer,
  type MyAppLayoutRecord,
  type MyAppRemindersAnswer,
  type MyAppsListAnswer,
} from '../lib/my-apps-api.ts';
import {
  FILE_READ_ERROR_MESSAGE,
  FORM_PREPARE_ERROR_MESSAGE,
  buildAudioForm,
  buildUploadForm,
  hasInvalidFormPart,
  isFileReadError,
  isPreRequestFailure,
  makeFilePart,
  type FilePart,
  type ReadableSource,
} from '../lib/upload-part.ts';

export type ApiErrorKind = 'auth' | 'forbidden' | 'not_reachable' | 'http' | 'no_model' | 'file';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  /** Engine error code such as interaction_closed or question_not_found. */
  readonly code: string | null;
  constructor(kind: ApiErrorKind, message: string, status: number | null = null, code: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export type MyAppsErrorKind = 'not_set_up' | 'wrong_key' | 'not_reachable' | 'timeout' | 'http' | 'conflict' | 'deleted';

/** My apps failure that never signs the owner out of My Agent. */
export class MyAppsError extends Error {
  readonly kind: MyAppsErrorKind;
  readonly status: number | null;
  constructor(kind: MyAppsErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'MyAppsError';
    this.kind = kind;
    this.status = status;
  }
}

export const MY_APPS_TIMEOUT_MESSAGE = 'My apps took too long to answer. Try again.';
export const MY_APPS_BAD_ANSWER_MESSAGE = 'My apps sent an answer the app could not read. Try again.';

export const NOT_REACHABLE_MESSAGE =
  'Your PC is not reachable. Check that My Agent is running, this phone is on the same network, and the address is correct.';
export const WRONG_TOKEN_MESSAGE = 'Wrong access key. Check the access key in My Agent and try again.';
export const HOST_NOT_PERMITTED_MESSAGE = 'This host is not permitted.';
export const NO_MODEL_MESSAGE = 'No model is connected. Open Model to sign in or add a key.';

export interface SessionSource {
  baseUrl: string;
  token: string;
}

export interface UploadFile {
  uri: string;
  name: string;
  type: string;
}

export interface ArtifactQuery {
  before?: string;
  q?: string;
  type?: ArtifactType | '';
  sort?: ArtifactSort | '';
}

/** The PC answers 429 with this text when the saved key is wrong and its wrong-key pause is active. */
export const WRONG_KEYS_PAUSED_TEXT = 'Too many wrong keys';

/** A 429 whose text is the wrong-key pause is a refused key, like 401. Other 429 answers stay as they are. */
export function isPausedWrongKeyAnswer(status: number, serverText: string | undefined): boolean {
  if (status !== 429) return false;
  const text = serverText?.trim() ?? '';
  return text.toLowerCase().includes(WRONG_KEYS_PAUSED_TEXT.toLowerCase());
}

export function mapStatusError(
  status: number,
  serverText: string | undefined,
  code: string | null = null,
): ApiError {
  const text = serverText?.trim();
  if (status === 401) return new ApiError('auth', text || WRONG_TOKEN_MESSAGE, status, code);
  if (isPausedWrongKeyAnswer(status, text)) {
    return new ApiError('auth', text || WRONG_TOKEN_MESSAGE, status, code);
  }
  if (status === 403) return new ApiError('forbidden', text || HOST_NOT_PERMITTED_MESSAGE, status, code);
  if (status === 503) return new ApiError('no_model', text || NO_MODEL_MESSAGE, status, code);
  return new ApiError('http', text || `The server answered with ${status}. Try again.`, status, code);
}

interface ErrorInfo {
  text?: string;
  code: string | null;
}

async function readErrorInfo(response: Response): Promise<ErrorInfo> {
  try {
    const text = await response.text();
    if (!text) return { code: null };
    try {
      const payload = JSON.parse(text) as { error?: unknown; code?: unknown };
      const code = typeof payload.code === 'string' && payload.code.trim() ? payload.code.trim() : null;
      if (typeof payload.error === 'string' && payload.error.trim()) {
        return { text: renameEngineText(payload.error.trim()), code };
      }
      return { code };
    } catch {
      // Not JSON: fall back to plain text when it looks short.
    }
    return { text: text.length < 300 ? renameEngineText(text.trim()) : undefined, code: null };
  } catch {
    return { code: null };
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

let sharedExpoFetch: FetchLike | null = null;

async function loadExpoFetch(): Promise<FetchLike> {
  if (!sharedExpoFetch) {
    const module = await import('expo/fetch');
    sharedExpoFetch = module.fetch as unknown as FetchLike;
  }
  return sharedExpoFetch;
}

/** One place owns the `/my-apps/api` prefix of every My apps call. */
export function myAppsPath(path: string): string {
  return `${MY_APPS_API}${path}`;
}

/** The health check is outside `/my-apps/api`: `GET /my-apps/health`. */
export function myAppsHealthPath(): string {
  return `${MY_APPS_PREFIX}/health`;
}

/** Paths of the My apps service. Its errors keep their own rule and never sign My Agent out. */
function isMyAppsPath(path: string): boolean {
  return path === MY_APPS_PREFIX || path.startsWith(`${MY_APPS_PREFIX}/`);
}

export class ApiClient {
  private readonly session: () => SessionSource | null;
  private readonly fetchImpl: FetchLike | null;
  private readonly onAuthRefused: (() => void) | null;

  constructor(
    session: () => SessionSource | null,
    fetchImpl: FetchLike | null = null,
    onAuthRefused: (() => void) | null = null,
  ) {
    this.session = session;
    this.fetchImpl = fetchImpl;
    this.onAuthRefused = onAuthRefused;
  }

  /** One place turns a failed response into an error and reports a refused key of My Agent. */
  private responseError(status: number, info: ErrorInfo, myApps: boolean): ApiError {
    const error = mapStatusError(status, info.text, info.code);
    if (!myApps && error.kind === 'auth' && this.onAuthRefused) {
      try {
        this.onAuthRefused();
      } catch {
        // The caller still gets the auth error even if the listener fails.
      }
    }
    return error;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    const impl = this.fetchImpl ?? (await loadExpoFetch());
    return impl(url, init);
  }

  private requireSession(): SessionSource {
    const session = this.session();
    if (!session) throw new ApiError('auth', WRONG_TOKEN_MESSAGE, 401);
    return session;
  }

  private authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const session = this.requireSession();
    return { Authorization: `Bearer ${session.token}`, ...extra };
  }

  /** Full URL for a server path. Only the connected server's origin is allowed. */
  url(path: string): string {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, path);
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    return url;
  }

  async request<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      form?: FormData;
      signal?: AbortSignal;
      allowNoModel?: boolean;
    } = {},
  ): Promise<T> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, path);
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    const method = options.method ?? (options.body !== undefined || options.form ? 'POST' : 'GET');
    const headers = this.authHeaders({ Accept: 'application/json' });
    let body: string | FormData | undefined;
    if (options.form) {
      body = options.form;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    let response: Response;
    try {
      if (options.form && hasInvalidFormPart(options.form)) {
        // A part expo/fetch cannot turn into bytes never leaves the phone.
        throw new ApiError('http', FORM_PREPARE_ERROR_MESSAGE);
      }
      response = await this.send(url, {
        method,
        headers,
        body: body as BodyInit | undefined,
        signal: options.signal,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (options.signal?.aborted) throw error;
      // A file that could not be read from the phone is not an unreachable PC.
      if (isFileReadError(error)) throw new ApiError('file', FILE_READ_ERROR_MESSAGE);
      // Any error thrown while the body was being prepared (before the request
      // went out) is also not an unreachable PC.
      if (isPreRequestFailure(error)) {
        const text = error instanceof Error && error.message ? error.message : FORM_PREPARE_ERROR_MESSAGE;
        throw new ApiError('http', text);
      }
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, isMyAppsPath(path));
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    if (!text) return undefined as T;
    try {
      return renameServerAnswer(JSON.parse(text) as T);
    } catch {
      throw new ApiError('http', 'The server sent a reply the app could not read. Try again.', response.status);
    }
  }

  // Connection test
  getState(signal?: AbortSignal): Promise<AppState> {
    return this.request<AppState>('/api/state', { signal });
  }

  // --- The agent's browser (TASK-18C B) -----------------------------------

  /** GET /api/browser: the turn that uses the browser now, or null. */
  getCurrentBrowser(signal?: AbortSignal): Promise<{ currentBrowser: CurrentBrowser | null }> {
    return this.request<{ currentBrowser: CurrentBrowser | null }>('/api/browser', { signal });
  }

  /** GET /api/browser/screen: one PNG picture of the browser, with its captured time. */
  async getBrowserScreen(signal?: AbortSignal): Promise<{
    base64: string;
    type: string;
    capturedAt: string | null;
    screenState: string | null;
  }> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, '/api/browser/screen');
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'image/png,image/jpeg,image/*' }),
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, false);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      base64: bytesToBase64(bytes),
      type: response.headers.get('content-type') || 'image/png',
      capturedAt: response.headers.get('X-Screen-Captured-At'),
      screenState: response.headers.get('X-Screen-State'),
    };
  }

  /** GET /api/browser-handoff/stream: the live picture of an open handoff (length-prefixed frames). */
  async openBrowserHandoffStream(turnId: string, view: string, signal: AbortSignal): Promise<Response> {
    const session = this.requireSession();
    const query = new URLSearchParams({ turnId, view });
    const url = serverUrlFor(session.baseUrl, `/api/browser-handoff/stream?${query.toString()}`);
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'application/octet-stream', 'Cache-Control': 'no-store' }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, false);
    }
    return response;
  }

  /** POST /api/browser-handoff: pointer, wheel, key or text input while the owner has control. */
  browserHandoffInputs(
    turnId: string,
    inputs: BrowserHandoffInput[],
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; copiedText?: string }> {
    return this.request<{ ok: boolean; copiedText?: string }>('/api/browser-handoff', {
      method: 'POST',
      body: { turnId, inputs },
      signal,
    });
  }

  /** POST /api/browser-handoff/frame-ack: confirms a shown frame and returns the page origin. */
  ackBrowserHandoffFrame(
    turnId: string,
    view: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; origin?: string }> {
    return this.request<{ ok: boolean; origin?: string }>('/api/browser-handoff/frame-ack', {
      method: 'POST',
      body: { turnId, view },
      signal,
    });
  }

  /** POST /api/browser-handoff/done: gives control back to My Agent. */
  finishBrowserHandoff(turnId: string): Promise<{ ok: boolean; savableLogin?: { host: string } }> {
    return this.request<{ ok: boolean; savableLogin?: { host: string } }>('/api/browser-handoff/done', {
      method: 'POST',
      body: { turnId },
    });
  }

  /** POST /api/browser-handoff/save-login: keeps the typed login in the Vault when the server allows it. */
  saveBrowserHandoffLogin(turnId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/browser-handoff/save-login', {
      method: 'POST',
      body: { turnId },
    });
  }

  /** POST /api/browser-handoff/navigate: back or reload of the page. */
  navigateBrowserHandoff(turnId: string, action: 'back' | 'reload'): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/browser-handoff/navigate', {
      method: 'POST',
      body: { turnId, action },
    });
  }

  // Live updates
  async openEvents(signal: AbortSignal): Promise<Response> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, '/api/events');
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    const response = await this.send(url, {
      method: 'GET',
      headers: this.authHeaders({ Accept: 'text/event-stream', 'Cache-Control': 'no-cache' }),
      signal,
    });
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, false);
    }
    return response;
  }

  // Chat
  getMessages(params: { before?: string; beforeId?: string; threadId?: string }): Promise<MessageHistoryPage> {
    const query = new URLSearchParams();
    if (params.before) query.set('before', params.before);
    if (params.beforeId) query.set('beforeId', params.beforeId);
    if (params.threadId) query.set('threadId', params.threadId);
    const suffix = query.toString();
    return this.request<MessageHistoryPage>(`/api/messages${suffix ? `?${suffix}` : ''}`);
  }

  getBotMessages(botId: string, params: { before?: string; beforeId?: string } = {}): Promise<MessageHistoryPage> {
    const query = new URLSearchParams();
    if (params.before) query.set('before', params.before);
    if (params.beforeId) query.set('beforeId', params.beforeId);
    const suffix = query.toString();
    return this.request<MessageHistoryPage>(
      `/api/bots/${encodeURIComponent(botId)}/messages${suffix ? `?${suffix}` : ''}`,
    );
  }

  createBot(name: string, model?: ModelSelection | null, job?: string): Promise<Bot> {
    const body: { name: string; model?: ModelSelection; job?: string } = newChatBody(name, model ?? null);
    if (job !== undefined) body.job = job;
    return this.request<Bot>('/api/bots', { method: 'POST', body });
  }

  updateBot(
    id: string,
    change: { name?: string; job?: string; instructions?: string; avatar?: string; model?: ModelSelection },
  ): Promise<Bot> {
    return this.request<Bot>(`/api/bots/${encodeURIComponent(id)}`, { method: 'PATCH', body: change });
  }

  deleteBot(id: string): Promise<{ ok?: boolean }> {
    return this.request<{ ok?: boolean }>(`/api/bots/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  postMessage(payload: SubmitMessageRequest, signal?: AbortSignal): Promise<SubmitMessageResponse> {
    return this.request<SubmitMessageResponse>('/api/messages', { method: 'POST', body: payload, signal });
  }

  // Search and jump to a message (TASK-17A items 2 and 3)
  searchMessages(q: string, botId?: string): Promise<Array<Message & { snippet?: string }>> {
    const query = new URLSearchParams();
    query.set('q', q);
    if (botId) query.set('botId', botId);
    return this.request<Array<Message & { snippet?: string }>>(`/api/messages/search?${query.toString()}`);
  }

  getMessagesAround(id: string, params: { botId?: string; limit?: number } = {}): Promise<Message[]> {
    const query = new URLSearchParams();
    if (params.botId) query.set('botId', params.botId);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    const suffix = query.toString();
    return this.request<Message[]>(
      `/api/messages/around/${encodeURIComponent(id)}${suffix ? `?${suffix}` : ''}`,
    );
  }

  // Interactions, dismiss, pass and reactions
  selectInteraction(
    interactionId: string,
    optionIds: string[],
  ): Promise<{
    interactionId: string;
    status: string;
    selectedOptionIds: string[];
    alreadySelected: boolean;
    submitted?: SubmitMessageResponse;
  }> {
    return this.request(`/api/interactions/${encodeURIComponent(interactionId)}/select`, {
      method: 'POST',
      body: { optionIds },
    });
  }

  dismissInteraction(interactionId: string): Promise<{
    interactionId: string;
    status: string;
    alreadyCancelled: boolean;
  }> {
    return this.request(`/api/interactions/${encodeURIComponent(interactionId)}/dismiss`, {
      method: 'POST',
      body: {},
    });
  }

  dismissQuestion(messageId: string): Promise<{ messageId: string; status: string }> {
    return this.request(`/api/messages/${encodeURIComponent(messageId)}/dismiss`, {
      method: 'POST',
      body: {},
    });
  }

  reactToMessage(
    messageId: string,
    reaction: string | null,
  ): Promise<{ ok: boolean; reaction: string | null }> {
    return this.request(`/api/messages/${encodeURIComponent(messageId)}/reaction`, {
      method: 'POST',
      body: { reaction },
    });
  }

  passMessage(messageId: string): Promise<{
    botId: string;
    alreadySent: boolean;
    submitted: SubmitMessageResponse;
  }> {
    return this.request(`/api/messages/${encodeURIComponent(messageId)}/pass`, {
      method: 'POST',
      body: {},
    });
  }

  // Start fresh (TASK-17A item 4)
  restartContext(threadId: string, turnId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/conversation/restart-context', {
      method: 'POST',
      body: { threadId, turnId },
    });
  }

  resetConversation(
    threadId: string,
    forget = false,
  ): Promise<{ ok: boolean; threadId: string; previousThreadId: string }> {
    return this.request<{ ok: boolean; threadId: string; previousThreadId: string }>(
      '/api/conversation/reset',
      { method: 'POST', body: forget ? { threadId, forget: true } : { threadId } },
    );
  }

  // Link previews (TASK-17A item 6)
  linkPreviewOpened(
    url: string,
    source: 'text' | 'preview' | 'tooltip' | 'player',
  ): Promise<void> {
    return this.request<void>('/api/link-preview/opened', { method: 'POST', body: { url, source } });
  }

  /**
   * One file part expo/fetch accepts: an expo-file-system File (it has bytes(),
   * for file:// and content:// addresses) with our file name and type in the
   * part header (TASK-19D 1). A file that cannot be read throws ApiError 'file'
   * with "This file could not be read".
   */
  private async filePart(file: UploadFile): Promise<FilePart> {
    let source: ReadableSource;
    try {
      const module = await import('expo-file-system');
      source = new module.File(file.uri) as unknown as ReadableSource;
    } catch {
      throw new ApiError('file', FILE_READ_ERROR_MESSAGE);
    }
    return makeFilePart(source, { name: file.name, type: file.type });
  }

  async postAudio(
    messageJson: SubmitMessageRequest,
    file: UploadFile,
    signal?: AbortSignal,
  ): Promise<SubmitMessageResponse> {
    // Exactly two parts, in this order: message, then file.
    const part = await this.filePart(file);
    const form = buildAudioForm(messageJson, part);
    return this.request<SubmitMessageResponse>('/api/messages/audio', { method: 'POST', form, signal });
  }

  stopThread(body: { botId?: string; all?: boolean } = {}): Promise<unknown> {
    return this.request('/api/thread/stop', { method: 'POST', body });
  }

  async uploadFile(file: UploadFile): Promise<Artifact> {
    const part = await this.filePart(file);
    const form = buildUploadForm(part);
    return this.request<Artifact>('/api/uploads', { method: 'POST', form });
  }

  // Files: metadata, versions, save and delete (TASK-17A item 7)
  getArtifactMetadata(id: string): Promise<Artifact> {
    return this.request<Artifact>(`/api/artifacts/${encodeURIComponent(id)}/metadata`);
  }

  getArtifactVersions(id: string): Promise<{ versions: ArtifactVersion[] }> {
    return this.request<{ versions: ArtifactVersion[] }>(
      `/api/artifacts/${encodeURIComponent(id)}/versions`,
    );
  }

  /** Saves a new version (PUT /api/artifacts/:id). A stale version answers 409. */
  saveArtifactVersion(
    id: string,
    file: { name: string; type: string; bytes: Uint8Array },
  ): Promise<Artifact> {
    const form = new FormData();
    form.append('file', new Blob([file.bytes as unknown as BlobPart], { type: file.type }), file.name);
    return this.request<Artifact>(`/api/artifacts/${encodeURIComponent(id)}`, { method: 'PUT', form });
  }

  deleteArtifact(id: string): Promise<{ ok?: boolean }> {
    return this.request<{ ok?: boolean }>(`/api/artifacts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  // Work (goals)
  getTask(id: string): Promise<TaskDetail> {
    return this.request<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}`);
  }

  stopTask(id: string): Promise<unknown> {
    return this.request(`/api/tasks/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} });
  }

  getSchedules(): Promise<Schedule[]> {
    return this.request<Schedule[]>('/api/schedules');
  }

  /** Schedule ideas the server already gives, for the Suggested section of Tasks. */
  getScheduleIdeas(): Promise<{ ideas: ScheduleIdea[] }> {
    return this.request<{ ideas: ScheduleIdea[] }>('/api/schedules/ideas');
  }

  createSchedule(body: Record<string, unknown>): Promise<Schedule> {
    return this.request<Schedule>('/api/schedules', { method: 'POST', body });
  }

  updateSchedule(
    id: string,
    body: { enabled?: boolean; expectedRevision?: number } & Record<string, unknown>,
  ): Promise<Schedule | unknown> {
    return this.request(`/api/schedules/${encodeURIComponent(id)}`, { method: 'PATCH', body });
  }

  // Preferences (proactivePaused)
  getPreferences(): Promise<Preferences> {
    return this.request<Preferences>('/api/preferences');
  }

  patchPreferences(patch: Record<string, unknown>): Promise<Preferences> {
    return this.request<Preferences>('/api/preferences', { method: 'PATCH', body: patch });
  }

  runSchedule(id: string): Promise<unknown> {
    return this.request(`/api/schedules/${encodeURIComponent(id)}/run`, { method: 'POST', body: {} });
  }

  deleteSchedule(id: string): Promise<unknown> {
    return this.request(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  // Schedule runs and channels
  getScheduleRuns(): Promise<ScheduleHistory> {
    return this.request<ScheduleHistory>('/api/schedule-runs');
  }

  getChannels(): Promise<ChannelsAnswer> {
    return this.request<ChannelsAnswer>('/api/channels');
  }

  // Library
  getArtifacts(query: ArtifactQuery): Promise<{ artifacts: ArtifactEntry[] }> {
    const params = new URLSearchParams();
    if (query.before) params.set('before', query.before);
    if (query.q) params.set('q', query.q);
    if (query.type) params.set('type', query.type);
    if (query.sort) params.set('sort', query.sort);
    const suffix = params.toString();
    return this.request<{ artifacts: ArtifactEntry[] }>(`/api/artifacts${suffix ? `?${suffix}` : ''}`);
  }

  // Apps
  getApps(): Promise<Connection[]> {
    return this.request<Connection[]>('/api/apps');
  }

  getAppCatalog(): Promise<CatalogApp[]> {
    return this.request<CatalogApp[]>('/api/apps/catalog');
  }

  connectApp(slug: string): Promise<ConnectResponse> {
    return this.request<ConnectResponse>(`/api/apps/${encodeURIComponent(slug)}/connect`, {
      method: 'POST',
      body: { returnTo: 'window' },
    });
  }

  disconnectApp(slug: string, connectionId: string): Promise<unknown> {
    return this.request(
      `/api/apps/${encodeURIComponent(slug)}/accounts/${encodeURIComponent(connectionId)}/disconnect`,
      { method: 'POST', body: {} },
    );
  }

  /**
   * One binary icon fetch from the owner's server. The access key goes only in
   * the Authorization header, and the address must stay on the server origin.
   */
  private async appIcon(path: string, signal?: AbortSignal): Promise<AppIconAnswer> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, path);
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'image/png,image/svg+xml,image/*' }),
        signal,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, false);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      bytes,
      base64: bytesToBase64(bytes),
      type: response.headers.get('content-type') || 'image/png',
      cacheControl: response.headers.get('Cache-Control'),
    };
  }

  /** GET /api/apps/:id/icon: real icon of a connected app, with header auth only. */
  getAppIcon(id: string, signal?: AbortSignal): Promise<AppIconAnswer> {
    return this.appIcon(`/api/apps/${encodeURIComponent(id)}/icon`, signal);
  }

  /** GET /api/apps/catalog/:slug/icon: real icon of a catalog app, with header auth only. */
  getCatalogIcon(slug: string, signal?: AbortSignal): Promise<AppIconAnswer> {
    return this.appIcon(`/api/apps/catalog/${encodeURIComponent(slug)}/icon`, signal);
  }

  /** POST /api/apps/mcp: adds a custom MCP server and returns its discovery id. */
  addMcpServer(input: McpServerInput): Promise<McpServerAnswer> {
    return this.request<McpServerAnswer>('/api/apps/mcp', { method: 'POST', body: input });
  }

  /** PATCH /api/apps/mcp/:service: renames an existing custom MCP server. */
  updateMcpServer(service: string, change: { name: string }): Promise<McpRenameAnswer> {
    return this.request<McpRenameAnswer>(`/api/apps/mcp/${encodeURIComponent(service)}`, {
      method: 'PATCH',
      body: change,
    });
  }

  /** GET /api/apps/discovery/:id: discovery, sign-in and completion state. */
  getDiscovery(id: string, signal?: AbortSignal): Promise<DiscoveryAnswer> {
    return this.request<DiscoveryAnswer>(`/api/apps/discovery/${encodeURIComponent(id)}`, {
      signal,
    });
  }

  /** POST /api/apps/discovery/:id/instance: submits an instance address or token. */
  submitDiscoveryInstance(
    id: string,
    body: { instanceUrl: string; clientId?: string; token?: string; returnTo?: 'window' },
  ): Promise<DiscoveryActionAnswer> {
    return this.request<DiscoveryActionAnswer>(
      `/api/apps/discovery/${encodeURIComponent(id)}/instance`,
      { method: 'POST', body },
    );
  }

  /** POST /api/apps/discovery/:id/authorize: starts browser sign-in for discovery. */
  authorizeDiscovery(
    id: string,
    body: {
      clientId?: string;
      returnTo?: 'window';
      restart?: boolean;
      restartAttempt?: string | null;
    } = {},
  ): Promise<DiscoveryActionAnswer> {
    return this.request<DiscoveryActionAnswer>(
      `/api/apps/discovery/${encodeURIComponent(id)}/authorize`,
      { method: 'POST', body },
    );
  }

  /** POST /api/apps/discovery/:id/complete: finishes discovery with a token. */
  completeDiscovery(
    id: string,
    body: { token: string | Record<string, string>; accountName: string },
  ): Promise<DiscoveryActionAnswer> {
    return this.request<DiscoveryActionAnswer>(
      `/api/apps/discovery/${encodeURIComponent(id)}/complete`,
      { method: 'POST', body },
    );
  }

  /** POST /api/apps/setup-status: checks in-progress app setup links. */
  getSetupStatus(body: {
    hashes: string[];
    connectionIds?: string[];
    pairingUrl?: string;
  }): Promise<AppSetupStatus> {
    return this.request<AppSetupStatus>('/api/apps/setup-status', { method: 'POST', body });
  }

  /** POST /api/apps/setup-return: tells the engine the owner came back from the browser. */
  setupReturn(body: { hash: string; returnTo?: 'desktop' }): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/apps/setup-return', {
      method: 'POST',
      body: { hash: body.hash, returnTo: body.returnTo ?? 'desktop' },
    });
  }

  /** POST /api/apps/setup-cancel: cancels an in-progress setup cleanly. */
  setupCancel(hash: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/apps/setup-cancel', {
      method: 'POST',
      body: { hash },
    });
  }

  // Memory
  getMemory(): Promise<MemoryView> {
    return this.request<MemoryView>('/api/memory');
  }

  editNote(area: MemoryArea, slug: string, text: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>(
      `/api/memory/notes/${encodeURIComponent(area)}/${encodeURIComponent(slug)}`,
      { method: 'PATCH', body: { text } },
    );
  }

  forgetNote(area: MemoryArea, slug: string): Promise<MemoryUpdate | unknown> {
    return this.request(
      `/api/memory/notes/${encodeURIComponent(area)}/${encodeURIComponent(slug)}`,
      { method: 'DELETE' },
    );
  }

  addNote(area: MemoryArea, text: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/notes', { method: 'POST', body: { area, text } });
  }

  /**
   * GET /api/memory/export: Markdown backup of memory. The access key goes only
   * in the Authorization header to the owner's server origin, never in the URL.
   */
  async getMemoryExport(signal?: AbortSignal): Promise<{ text: string; filename: string | null }> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, '/api/memory/export');
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'text/markdown' }),
        signal,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, false);
    }
    const text = await response.text();
    return { text, filename: response.headers.get('Content-Disposition') };
  }

  /** POST /api/memory/import: imports checked notes into memory. */
  importMemory(notes: Array<{ area: MemoryArea; text: string }>): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/import', { method: 'POST', body: { notes } });
  }

  /** POST /api/memory/notes/:area/:slug/archive: moves a note to the archive. */
  archiveNote(area: MemoryArea, slug: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>(
      `/api/memory/notes/${encodeURIComponent(area)}/${encodeURIComponent(slug)}/archive`,
      { method: 'POST', body: {} },
    );
  }

  /** POST /api/memory/archive/restore: brings an archived note back. */
  restoreArchivedNote(path: string, archived: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/archive/restore', {
      method: 'POST',
      body: { path, archived },
    });
  }

  /** POST /api/memory/archive/forget: permanently removes one archived note. */
  forgetArchivedNote(path: string, archived: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/archive/forget', {
      method: 'POST',
      body: { path, archived },
    });
  }

  /** POST /api/memory/skills: creates a learned skill from owner input. */
  createSkill(input: { title: string; description: string; body: string }): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/skills', { method: 'POST', body: input });
  }

  /** PATCH /api/memory/skills/:name: edits the description or body of a skill. */
  editSkill(name: string, change: { description?: string; body?: string }): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>(`/api/memory/skills/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      body: change,
    });
  }

  /** DELETE /api/memory/skills/:name: removes a learned skill. */
  deleteSkill(name: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>(`/api/memory/skills/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
  }

  /** GET /api/memory/skills/:name/history: older versions of one skill. */
  getSkillHistory(name: string): Promise<SkillHistory> {
    return this.request<SkillHistory>(`/api/memory/skills/${encodeURIComponent(name)}/history`);
  }

  /** POST /api/memory/skills/:name/restore: brings back an older version of a skill. */
  restoreSkillVersion(name: string, version: number): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>(`/api/memory/skills/${encodeURIComponent(name)}/restore`, {
      method: 'POST',
      body: { version },
    });
  }

  /** POST /api/memory/skill-archive/restore: brings back an archived learned skill. */
  restoreArchivedSkill(name: string, archived: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/skill-archive/restore', {
      method: 'POST',
      body: { name, archived },
    });
  }

  /** POST /api/memory/skill-archive/forget: permanently removes an archived skill. */
  forgetArchivedSkill(name: string, archived: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/skill-archive/forget', {
      method: 'POST',
      body: { name, archived },
    });
  }

  /** GET /api/memory/added-skills/local: skill files found on the PC. */
  getLocalAddedSkills(): Promise<LocalSkill[]> {
    return this.request<LocalSkill[]>('/api/memory/added-skills/local');
  }

  /** POST /api/memory/added-skills/preview: checks a skill before it can be added. */
  previewAddedSkill(
    input: { text: string } | { url: string } | { path: string } | { name: string },
  ): Promise<AddedSkillPreview> {
    return this.request<AddedSkillPreview>('/api/memory/added-skills/preview', {
      method: 'POST',
      body: input,
    });
  }

  /** POST /api/memory/added-skills: adds a skill that was previewed with the same hash. */
  addAddedSkill(
    input: ({ text: string } | { url: string } | { path: string } | { name: string }) & { hash: string },
  ): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>('/api/memory/added-skills', { method: 'POST', body: input });
  }

  /** POST /api/memory/added-skills/:name/confirm: confirms an added skill after an outside change. */
  confirmAddedSkill(name: string, hash: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>(
      `/api/memory/added-skills/${encodeURIComponent(name)}/confirm`,
      { method: 'POST', body: { hash } },
    );
  }

  /** DELETE /api/memory/added-skills/:name: removes one added skill. */
  removeAddedSkill(name: string): Promise<MemoryUpdate> {
    return this.request<MemoryUpdate>(`/api/memory/added-skills/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
  }

  // Model
  getModels(): Promise<ModelsResponse> {
    return this.request<ModelsResponse>('/api/models');
  }

  startOAuth(provider: string): Promise<OAuthStartResponse> {
    return this.request<OAuthStartResponse>('/api/models/oauth', {
      method: 'POST',
      body: { provider },
    });
  }

  oauthStatus(attempt: string): Promise<OAuthStatusResponse> {
    return this.request<OAuthStatusResponse>(`/api/models/oauth/status/${encodeURIComponent(attempt)}`);
  }

  cancelOAuth(attempt: string): Promise<unknown> {
    return this.request(`/api/models/oauth/${encodeURIComponent(attempt)}`, { method: 'DELETE' });
  }

  selectModel(selection: ModelSelection): Promise<unknown> {
    return this.request('/api/models/selection', { method: 'PUT', body: selection });
  }

  // --- Models connections, endpoint, backups, routes, pricing (TASK-18-MODELS) ---

  /** POST /api/models/keys: adds a provider API-key connection. The key is never stored on the phone. */
  addModelKey(body: Record<string, unknown>): Promise<ModelsResponse> {
    return this.request<ModelsResponse>('/api/models/keys', { method: 'POST', body });
  }

  /** GET /api/models/azure: Azure OpenAI discovery models and presets. */
  getAzureModels(): Promise<AzureModelsAnswer> {
    return this.request<AzureModelsAnswer>('/api/models/azure');
  }

  /** POST /api/models/endpoints: adds an OpenAI-compatible or Bifrost endpoint. */
  addModelEndpoint(input: { url: string; key?: string; provider?: string }): Promise<ModelsResponse> {
    return this.request<ModelsResponse>('/api/models/endpoints', { method: 'POST', body: input });
  }

  /** PUT /api/models/backups: backup models used when the chosen model fails. */
  setModelBackups(body: { backups: ModelSelection[] }): Promise<ModelsResponse> {
    return this.request<ModelsResponse>('/api/models/backups', { method: 'PUT', body });
  }

  /** PUT /api/models/routes: the small-job lane route. */
  setModelRoute(
    lane: 'schedule',
    route: ModelSelection | 'light' | null,
  ): Promise<ModelsResponse> {
    return this.request<ModelsResponse>('/api/models/routes', {
      method: 'PUT',
      body: { lane, route },
    });
  }

  /** DELETE /api/models/connections/:id: removes one connection and its models. */
  removeModelConnection(id: string): Promise<ModelsResponse> {
    return this.request<ModelsResponse>(
      `/api/models/connections/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  }

  /** PUT /api/models/connections/:id/pricing: custom token prices per million. */
  setModelPricing(
    id: string,
    body: { modelId: string; pricing: unknown },
  ): Promise<ModelsResponse> {
    return this.request<ModelsResponse>(
      `/api/models/connections/${encodeURIComponent(id)}/pricing`,
      { method: 'PUT', body },
    );
  }

  /** POST /api/models/connections/:id/refresh: reloads the model list of one connection. */
  refreshModelConnection(id: string): Promise<ModelsResponse> {
    return this.request<ModelsResponse>(
      `/api/models/connections/${encodeURIComponent(id)}/refresh`,
      { method: 'POST', body: {} },
    );
  }

  // --- Schedules: model, preview, stop run (TASK-18-MODELS) ---

  /** PUT /api/schedules/:id/model: a fixed model for one schedule, or null for default. */
  setScheduleModel(id: string, body: { model: ModelSelection | null }): Promise<Schedule> {
    return this.request<Schedule>(`/api/schedules/${encodeURIComponent(id)}/model`, {
      method: 'PUT',
      body,
    });
  }

  /** POST /api/schedules/:id/preview: next run of a timing, before or after saving. */
  previewSchedule(
    id: string,
    body: Record<string, string>,
  ): Promise<{ nextRun: string | null }> {
    return this.request<{ nextRun: string | null }>(
      `/api/schedules/${encodeURIComponent(id)}/preview`,
      { method: 'POST', body },
    );
  }

  /** POST /api/schedules/:id/runs/:turnId/stop: stops one running schedule run. */
  stopScheduleRun(id: string, turnId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/api/schedules/${encodeURIComponent(id)}/runs/${encodeURIComponent(turnId)}/stop`,
      { method: 'POST', body: {} },
    );
  }

  // --- Tasks: full list, commands, model, schedule draft (TASK-18-MODELS) ---

  /** GET /api/tasks: every task, including closed and completed ones. */
  getTasks(signal?: AbortSignal): Promise<Task[]> {
    return this.request<Task[]>('/api/tasks', { signal });
  }

  /** GET /api/tasks/:id/commands: workspace commands run by one task. */
  getTaskCommands(id: string, signal?: AbortSignal): Promise<{ commands: WorkspaceCommand[] }> {
    return this.request<{ commands: WorkspaceCommand[] }>(
      `/api/tasks/${encodeURIComponent(id)}/commands`,
      { signal },
    );
  }

  /** PUT /api/tasks/:id/model: a fixed model for one task, or null for default. */
  setTaskModel(id: string, body: { model: ModelSelection | null }): Promise<Task> {
    return this.request<Task>(`/api/tasks/${encodeURIComponent(id)}/model`, {
      method: 'PUT',
      body,
    });
  }

  /** GET /api/tasks/:id/schedule-draft: a schedule suggested from a completed task. */
  getTaskScheduleDraft(id: string, signal?: AbortSignal): Promise<TaskScheduleDraft> {
    return this.request<TaskScheduleDraft>(
      `/api/tasks/${encodeURIComponent(id)}/schedule-draft`,
      { signal },
    );
  }

  /** POST /api/uploads/renew: gives pending uploads a fresh upload link before a retry. */
  renewUpload(ids: string[]): Promise<Artifact[]> {
    return this.request<Artifact[]>('/api/uploads/renew', {
      method: 'POST',
      body: { ids },
    });
  }

  // Activity and cost
  getTrustEntries(before?: { at: string; id: string } | null): Promise<TrustEntriesResponse> {
    const query = new URLSearchParams();
    if (before?.at) query.set('before', before.at);
    if (before?.id) query.set('beforeId', before.id);
    const suffix = query.toString();
    return this.request<TrustEntriesResponse>(`/api/trust/entries${suffix ? `?${suffix}` : ''}`);
  }

  getWorkUsage(): Promise<WorkUsageResponse> {
    return this.request<WorkUsageResponse>('/api/usage/work');
  }

  // --- Activity & Trust, traces, privacy and prepared work (TASK-18-TRUST) ---

  /** GET /api/trust: spending limits, recent entries and month summary. */
  getTrust(signal?: AbortSignal): Promise<TrustView> {
    return this.request<TrustView>('/api/trust', { signal });
  }

  // --- Tools it added (TASK-19-CREATE-TOOLBOX) ----------------------------

  /** GET /api/toolbox: installed tools, askBeforeAdding and the stale count. */
  getToolbox(signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/toolbox', { signal });
  }

  /** PATCH /api/toolbox/settings: turns the "Ask me before adding" switch on or off. */
  setToolboxAskBeforeAdding(askBeforeAdding: boolean): Promise<unknown> {
    return this.request<unknown>('/api/toolbox/settings', {
      method: 'PATCH',
      body: { askBeforeAdding },
    });
  }

  /** POST /api/toolbox/:id/approve: approves a pending or paused tool. */
  approveToolboxTool(id: string): Promise<unknown> {
    return this.request<unknown>(`/api/toolbox/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    });
  }

  /** DELETE /api/toolbox/:id: removes one installed tool. */
  removeToolboxTool(id: string): Promise<unknown> {
    return this.request<unknown>(`/api/toolbox/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  /** POST /api/toolbox/prune: removes tools unused for 60 days or more. */
  pruneToolbox(): Promise<unknown> {
    return this.request<unknown>('/api/toolbox/prune', { method: 'POST' });
  }

  /** GET /api/trust/entries/:id/steps: paged step details of one entry. */
  getTrustEntrySteps(id: string, offset = 0, signal?: AbortSignal): Promise<TrustStepPage> {
    const query = offset > 0 ? `?offset=${encodeURIComponent(String(offset))}` : '';
    return this.request<TrustStepPage>(
      `/api/trust/entries/${encodeURIComponent(id)}/steps${query}`,
      { signal },
    );
  }

  /** GET /api/trust/commands/:id: full workspace command details of one entry. */
  getTrustCommand(id: string, signal?: AbortSignal): Promise<{ command: TrustCommand }> {
    return this.request<{ command: TrustCommand }>(
      `/api/trust/commands/${encodeURIComponent(id)}`,
      { signal },
    );
  }

  /** PUT /api/trust/limit: sets or clears spending limits. Null clears monthly and task limits. */
  setTrustLimit(patch: TrustLimitPatch, signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/trust/limit', { method: 'PUT', body: patch, signal });
  }

  /**
   * GET /api/trust/export: CSV of the activity log. The access key goes only in
   * the Authorization header to the owner's server origin; it is never put in
   * the URL. Returns the CSV text and the file name from the response header.
   */
  async getTrustExport(
    range: { from?: string; to?: string; session?: string } = {},
    signal?: AbortSignal,
  ): Promise<{ text: string; filename: string | null }> {
    const session = this.requireSession();
    const query = new URLSearchParams();
    if (range.from) query.set('from', range.from);
    if (range.to) query.set('to', range.to);
    if (range.session) query.set('session', range.session);
    const suffix = query.toString();
    const url = serverUrlFor(session.baseUrl, `/api/trust/export${suffix ? `?${suffix}` : ''}`);
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'text/csv' }),
        signal,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, false);
    }
    const text = await response.text();
    return { text, filename: response.headers.get('Content-Disposition') };
  }

  /** GET /api/traces: recent turn traces, newest first. */
  getTraces(signal?: AbortSignal): Promise<TracesResponse> {
    return this.request<TracesResponse>('/api/traces', { signal });
  }

  /** GET /api/turns/:id/trace: one turn's trace with model calls and steps. */
  getTurnTrace(id: string, signal?: AbortSignal): Promise<TurnTrace> {
    return this.request<TurnTrace>(`/api/turns/${encodeURIComponent(id)}/trace`, { signal });
  }

  /** GET /api/privacy: the privacy notice set on the PC, or null. */
  getPrivacy(signal?: AbortSignal): Promise<PrivacyNoticeResponse> {
    return this.request<PrivacyNoticeResponse>('/api/privacy', { signal });
  }

  /** GET /api/configuration: public server flags shown in plain words. */
  getConfiguration(signal?: AbortSignal): Promise<PublicConfiguration> {
    return this.request<PublicConfiguration>('/api/configuration', { signal });
  }

  /** GET /api/prepared/:id: one prepared work issue. */
  getPrepared(id: string, signal?: AbortSignal): Promise<PreparedIssue> {
    return this.request<PreparedIssue>(`/api/prepared/${encodeURIComponent(id)}`, { signal });
  }

  // --- My apps -------------------------------------------------------------
  // The service lives at <server>/my-apps/api/... and uses the same access key.
  // Time limits are applied here. A 401 never signs the owner out of My Agent.

  private async myAppsTimed<T>(
    path: string,
    options: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs ?? 20000);
    const external = options.signal;
    const forward = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener('abort', forward, { once: true });
    }
    try {
      return await this.request<T>(myAppsPath(path), {
        method: options.method,
        body: options.body,
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) throw new MyAppsError('timeout', MY_APPS_TIMEOUT_MESSAGE);
      if (external?.aborted) throw error;
      if (error instanceof ApiError) {
        if (error.kind === 'not_reachable') {
          throw new MyAppsError('not_reachable', NOT_REACHABLE_MESSAGE);
        }
        if (error.kind === 'auth' || error.status === 401) {
          throw new MyAppsError('wrong_key', WRONG_MY_APPS_KEY_MESSAGE, 401);
        }
        if (error.status === 404 || error.status === 502 || error.status === 503 || error.status === 504) {
          throw new MyAppsError('not_set_up', NOT_SET_UP_MESSAGE, error.status);
        }
        if (error.status === 409) throw new MyAppsError('conflict', error.message, 409);
        if (error.kind === 'http' && error.message.includes('could not read')) {
          throw new MyAppsError('not_set_up', NOT_SET_UP_MESSAGE, error.status);
        }
        throw new MyAppsError('http', error.message, error.status);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      if (external) external.removeEventListener('abort', forward);
    }
  }

  private sourceUrl(path: string): string {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, path);
    if (!url) throw new MyAppsError('http', 'This address is not on your server.', 400);
    return url;
  }

  /** Checks that My apps answers on this PC. 200 is enough. */
  async myAppsHealth(signal?: AbortSignal): Promise<void> {
    const session = this.requireSession();
    const url = this.sourceUrl(myAppsHealthPath());
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8000);
    const forward = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', forward, { once: true });
    }
    try {
      const response = await this.send(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${session.token}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      const body = await response.text().catch(() => '');
      if (!response.ok) {
        const failure = classifyMyAppsFailure(response.status, body, response.headers.get('content-type'));
        throw new MyAppsError(
          failure.kind === 'wrong_key' ? 'wrong_key' : failure.kind === 'not_set_up' ? 'not_set_up' : 'http',
          failure.message,
          response.status,
        );
      }
      const contentType = response.headers.get('content-type');
      if ((contentType && contentType.toLowerCase().includes('text/html')) || body.trimStart().startsWith('<')) {
        throw new MyAppsError('not_set_up', NOT_SET_UP_MESSAGE, response.status);
      }
    } catch (error) {
      if (error instanceof MyAppsError) throw error;
      if (timedOut) throw new MyAppsError('timeout', MY_APPS_TIMEOUT_MESSAGE);
      if (signal?.aborted) throw error;
      throw new MyAppsError('not_reachable', NOT_REACHABLE_MESSAGE);
    } finally {
      clearTimeout(timeout);
      if (signal) signal.removeEventListener('abort', forward);
    }
  }

  async getMyApps(signal?: AbortSignal): Promise<MyAppsListAnswer> {
    const raw = await this.myAppsTimed<unknown>('/apps', { signal });
    const parsed = parseMyAppsList(raw);
    if (!parsed) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return parsed;
  }

  /**
   * A 404 on one app while the service's health check still answers means the
   * app was deleted on the PC, not that My apps is missing.
   */
  private async mapAppReadError(error: unknown): Promise<never> {
    if (error instanceof MyAppsError && error.kind === 'not_set_up' && error.status === 404) {
      try {
        await this.myAppsHealth();
      } catch {
        throw error;
      }
      throw new MyAppsError('deleted', APP_DELETED_MESSAGE, 404);
    }
    throw error;
  }

  async getMyApp(id: string, signal?: AbortSignal): Promise<MyAppDetailAnswer> {
    let raw: unknown;
    try {
      raw = await this.myAppsTimed<unknown>(`/apps/${encodeURIComponent(id)}`, { signal });
    } catch (caught) {
      return this.mapAppReadError(caught);
    }
    const parsed = parseMyAppDetail(raw);
    if (!parsed) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return parsed;
  }

  deleteMyApp(id: string): Promise<{ ok: boolean; revision: number }> {
    return this.myAppsTimed(`/apps/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  patchMyApp(id: string, patch: { appears: unknown }): Promise<unknown> {
    return this.myAppsTimed(`/apps/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
  }

  async getMyAppItems(id: string, signal?: AbortSignal): Promise<MyAppItemsAnswer> {
    let raw: unknown;
    try {
      raw = await this.myAppsTimed<unknown>(`/apps/${encodeURIComponent(id)}/items`, { signal });
    } catch (caught) {
      return this.mapAppReadError(caught);
    }
    const parsed = parseMyAppItems(raw);
    if (!parsed) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return parsed;
  }

  addMyAppItem(
    appId: string,
    body: { id?: string; collection: string; fields: Record<string, unknown> },
  ): Promise<unknown> {
    return this.myAppsTimed(`/apps/${encodeURIComponent(appId)}/items`, {
      method: 'POST',
      body,
    });
  }

  updateMyAppItem(appId: string, itemId: string, fields: Record<string, unknown>): Promise<unknown> {
    return this.myAppsTimed(
      `/apps/${encodeURIComponent(appId)}/items/${encodeURIComponent(itemId)}`,
      { method: 'PATCH', body: { fields } },
    );
  }

  deleteMyAppItem(appId: string, itemId: string): Promise<unknown> {
    return this.myAppsTimed(
      `/apps/${encodeURIComponent(appId)}/items/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    );
  }

  /** Waits up to 25 seconds on the server; the client gives it 32 seconds. */
  async getMyAppsChanges(since: number, signal?: AbortSignal): Promise<number> {
    const raw = await this.myAppsTimed<unknown>(`/changes?since=${encodeURIComponent(String(since))}`, {
      signal,
      timeoutMs: 32000,
    });
    const revision = parseMyAppsChanges(raw);
    if (revision === null) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return revision;
  }

  // --- Shared small settings (TASK-19W; server route TASK-2P B4) -------------

  /** GET /my-apps/api/shared-settings: revision and every named setting. */
  async getSharedSettings(signal?: AbortSignal): Promise<SharedSettingsSnapshot> {
    const raw = await this.myAppsTimed<unknown>('/shared-settings', { signal });
    const parsed = parseSharedSettings(raw);
    if (!parsed) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return parsed;
  }

  /** PATCH /my-apps/api/shared-settings with the revision we read. A stale revision answers 409. */
  async patchSharedSettings(
    revision: number,
    patch: Partial<SharedSettingsValues>,
  ): Promise<SharedSettingsSnapshot> {
    const raw = await this.myAppsTimed<unknown>('/shared-settings', {
      method: 'PATCH',
      body: sharedPatchBody(revision, patch),
    });
    const parsed = parseSharedSettings(raw);
    if (!parsed) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return parsed;
  }

  // --- This PC: Computer use, Your Chrome, PC files (TASK-18-PC) ----------

  /** GET /api/computer-use: whether Computer use is available and on, permissions and kept-out apps. */
  getComputerUse(signal?: AbortSignal): Promise<ComputerUseState> {
    return this.request<ComputerUseState>('/api/computer-use', { signal });
  }

  /** PATCH /api/computer-use: turns Computer use on or off; off stops a running step. */
  setComputerUse(enabled: boolean): Promise<ComputerUseState> {
    return this.request<ComputerUseState>('/api/computer-use', {
      method: 'PATCH',
      body: { enabled },
    });
  }

  /** POST /api/computer-use/permission: asks the PC for Accessibility or Screen Recording. */
  requestComputerPermission(which: 'accessibility' | 'screen'): Promise<ComputerUseState> {
    return this.request<ComputerUseState>('/api/computer-use/permission', {
      method: 'POST',
      body: { which },
    });
  }

  /** DELETE /api/computer-use/keep-out: lets My Agent use a kept-out app again. */
  removeComputerKeepOut(bundle: string): Promise<ComputerUseState> {
    return this.request<ComputerUseState>('/api/computer-use/keep-out', {
      method: 'DELETE',
      body: { bundle },
    });
  }

  /** GET /api/chrome-browser: connection state and allowed sites of Your Chrome. */
  getChromeBrowser(signal?: AbortSignal): Promise<ChromeBrowserState> {
    return this.request<ChromeBrowserState>('/api/chrome-browser', { signal });
  }

  /** PATCH /api/chrome-browser: turns Your Chrome on/off or allows all public sites. */
  setChromeBrowser(change: { enabled?: boolean; allowAllSites?: boolean }): Promise<ChromeBrowserState> {
    return this.request<ChromeBrowserState>('/api/chrome-browser', {
      method: 'PATCH',
      body: change,
    });
  }

  /** POST /api/chrome-browser/connect: turns Your Chrome on and asks the extension to connect. */
  connectChromeBrowser(): Promise<ChromeConnectAnswer> {
    return this.request<ChromeConnectAnswer>('/api/chrome-browser/connect', {
      method: 'POST',
      body: {},
    });
  }

  /** POST /api/chrome-browser/disconnect: stops active work and disconnects the extension. */
  disconnectChromeBrowser(): Promise<ChromeBrowserState> {
    return this.request<ChromeBrowserState>('/api/chrome-browser/disconnect', {
      method: 'POST',
      body: {},
    });
  }

  /** POST /api/chrome-browser/stop: stops the Chrome task that is running now. */
  stopChromeBrowser(): Promise<ChromeBrowserState> {
    return this.request<ChromeBrowserState>('/api/chrome-browser/stop', {
      method: 'POST',
      body: {},
    });
  }

  /** POST /api/chrome-browser/allow-host: adds a public site to the allowed list. */
  allowChromeHost(host: string, mode: 'once' | 'always' = 'always'): Promise<ChromeBrowserState> {
    return this.request<ChromeBrowserState>('/api/chrome-browser/allow-host', {
      method: 'POST',
      body: { host, mode },
    });
  }

  /** DELETE /api/chrome-browser/allow-host: removes a site from the allowed list. */
  removeChromeHost(host: string): Promise<ChromeBrowserState> {
    return this.request<ChromeBrowserState>('/api/chrome-browser/allow-host', {
      method: 'DELETE',
      body: { host },
    });
  }

  /** GET /api/local-files/keep-out: folders on the PC that My Agent never uses. */
  getLocalFilesKeepOut(signal?: AbortSignal): Promise<LocalFilesKeepOut> {
    return this.request<LocalFilesKeepOut>('/api/local-files/keep-out', { signal });
  }

  /** DELETE /api/local-files/keep-out: lets My Agent into a kept-out folder again. */
  removeLocalFilesKeepOut(path: string): Promise<LocalFilesKeepOut> {
    return this.request<LocalFilesKeepOut>('/api/local-files/keep-out', {
      method: 'DELETE',
      body: { path },
    });
  }

  // --- About on the PC through the phone gateway (TASK-19W 5; TASK-2P C) -----

  getMyAgentAbout(signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/myagent/about', { signal });
  }

  /** Starts the fixed update task on the PC. The phone sends no version and no command. */
  startMyAgentUpdate(signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/myagent/about/update', {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** Answers the restart question with Now or Tonight only. */
  answerMyAgentRestart(choice: 'now' | 'tonight', signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/myagent/about/restart', {
      method: 'POST',
      body: { choice },
      signal,
    });
  }

  async getMyAppReminders(signal?: AbortSignal): Promise<MyAppRemindersAnswer> {
    const raw = await this.myAppsTimed<unknown>('/reminders', { signal });
    const parsed = parseMyAppReminders(raw);
    if (!parsed) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return parsed;
  }

  deleteMyAppReminder(id: string): Promise<unknown> {
    return this.myAppsTimed(`/reminders/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async getMyAppsLayout(signal?: AbortSignal): Promise<MyAppLayoutAnswer> {
    const raw = await this.myAppsTimed<unknown>('/layout?builtins=2', { signal });
    const parsed = parseMyAppsLayout(raw);
    if (!parsed) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return parsed;
  }

  /** The real service reads and writes the flat form { revision, tabs, hidden }. */
  putMyAppsLayout(layout: MyAppLayoutRecord, revision: number): Promise<unknown> {
    return this.myAppsTimed('/layout?builtins=2', {
      method: 'PUT',
      body: { revision, tabs: layout.tabs, hidden: layout.hidden },
    });
  }

  // --- Reminders full, To do and media (TASK-15) ---------------------------

  async getMyAppsRemindersFull(signal?: AbortSignal): Promise<{ revision: number; reminders: FullReminder[] }> {
    const raw = await this.myAppsTimed<{ revision?: unknown; reminders?: unknown }>('/reminders?full=1', { signal });
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.reminders)) {
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    }
    return {
      revision: typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 0,
      reminders: raw.reminders as FullReminder[],
    };
  }

  async updateMyAppReminderFull(
    id: string,
    patch: Record<string, unknown>,
    meta: { clientId?: string; at?: string } = {},
  ): Promise<unknown> {
    return this.myAppsTimed(`/reminders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { ...patch, ...meta },
    });
  }

  async getMyAppsTodos(signal?: AbortSignal): Promise<{ revision: number; todos: FullReminder[]; dailyAt: string | null }> {
    const raw = await this.myAppsTimed<{ revision?: unknown; todos?: unknown; dailyAt?: unknown }>('/todos', { signal });
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.todos)) {
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    }
    return {
      revision: typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 0,
      todos: raw.todos as FullReminder[],
      dailyAt: typeof raw.dailyAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.dailyAt) ? raw.dailyAt : null,
    };
  }

  async patchMyAppsTodoSettings(body: { dailyAt: string | null }): Promise<unknown> {
    return this.myAppsTimed('/todos/settings', { method: 'PATCH', body });
  }

  async createMyAppReminder(
    body: Record<string, unknown>,
    meta: { clientId?: string; at?: string } = {},
  ): Promise<{ reminder: FullReminder; revision?: number }> {
    return this.myAppsTimed<{ reminder: FullReminder; revision?: number }>('/reminders', {
      method: 'POST',
      body: { ...body, ...meta },
    });
  }

  async createMyAppsTodo(
    body: { text: string; due?: string | null; note?: string; againEvery?: number | null; againUntil?: string | null },
    meta: { clientId?: string; at?: string } = {},
  ): Promise<{ reminder: FullReminder; revision?: number }> {
    return this.createMyAppReminder(
      {
        kind: 'todo',
        text: body.text,
        ...(body.due ? { due: body.due } : {}),
        ...(body.note ? { note: body.note } : {}),
        ...(body.againEvery ? { againEvery: body.againEvery } : {}),
        ...(body.againEvery && body.againUntil ? { againUntil: body.againUntil } : {}),
      },
      meta,
    );
  }

  async patchMyAppsTodo(
    id: string,
    patch: Record<string, unknown>,
    meta: { clientId?: string; at?: string } = {},
  ): Promise<{ reminder: FullReminder; revision?: number }> {
    return this.myAppsTimed<{ reminder: FullReminder; revision?: number }>(`/reminders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { ...patch, ...meta },
    });
  }

  async deleteMyAppsTodo(id: string): Promise<unknown> {
    return this.myAppsTimed(`/reminders/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async doneMyAppsTodo(id: string, meta: { clientId?: string; at?: string } = {}, undo = false): Promise<unknown> {
    return this.myAppsTimed(`/reminders/${encodeURIComponent(id)}/${undo ? 'undo' : 'done'}`, {
      method: 'POST',
      body: meta,
    });
  }

  async doneMyAppReminder(id: string, meta: { clientId?: string; at?: string; date?: string } = {}, undo = false): Promise<unknown> {
    return this.myAppsTimed(`/reminders/${encodeURIComponent(id)}/${undo ? 'undo' : 'done'}`, { method: 'POST', body: meta });
  }

  async snoozeMyAppReminder(
    id: string,
    body: { date: string; time: string },
    meta: { clientId?: string; at?: string } = {},
  ): Promise<unknown> {
    return this.myAppsTimed(`/reminders/${encodeURIComponent(id)}/snooze`, {
      method: 'POST',
      body: { ...body, clientId: meta.clientId ?? uuidv4(), at: meta.at ?? new Date().toISOString() },
    });
  }

  async getMediaModels(kind: MediaKind, refresh = false, signal?: AbortSignal): Promise<{ kind: MediaKind; stale: boolean; fetchedAt?: string; models: MediaModel[] }> {
    const raw = await this.myAppsTimed<{ models?: unknown }>(`/media/models?kind=${kind}${refresh ? '&refresh=1' : ''}`, { signal, timeoutMs: 30000 });
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.models)) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return raw as { kind: MediaKind; stale: boolean; fetchedAt?: string; models: MediaModel[] };
  }

  getMediaKeyStatus(signal?: AbortSignal): Promise<MediaKeyStatus> {
    return this.myAppsTimed<MediaKeyStatus>('/media/key', { signal });
  }

  connectMediaKey(): Promise<{ url?: unknown; expiresAt?: unknown }> {
    return this.myAppsTimed<{ url?: unknown; expiresAt?: unknown }>('/media/key/connect', { method: 'POST', body: {} });
  }

  putMediaKey(key: string): Promise<MediaKeyStatus | unknown> {
    return this.myAppsTimed('/media/key', { method: 'PUT', body: { key } });
  }

  deleteMediaKey(): Promise<unknown> {
    return this.myAppsTimed('/media/key', { method: 'DELETE' });
  }

  getMediaSettings(signal?: AbortSignal): Promise<MediaSettings> {
    return this.myAppsTimed<MediaSettings>('/media/settings', { signal });
  }

  patchMediaSettings(patch: Partial<Pick<MediaSettings, 'defaultPictureModel' | 'defaultVideoModel' | 'dailyLimitUsd' | 'monthlyLimitUsd'>>): Promise<MediaSettings | unknown> {
    return this.myAppsTimed('/media/settings', { method: 'PATCH', body: patch });
  }


  async uploadMediaPicture(bytes: Uint8Array, mimeType: string, signal?: AbortSignal, attachedInChat = false): Promise<{ upload: { id: string; type: string; size: number; createdAt?: string }; revision?: number }> {
    const session = this.requireSession();
    const url = this.sourceUrl(myAppsPath('/media/uploads'));
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 60000);
    const forward = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', forward, { once: true });
    }
    try {
      const response = await this.send(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': mimeType, Accept: 'application/json', ...(attachedInChat ? { 'X-Attached-In-Chat': '1' } : {}) },
        body: bytes as unknown as BodyInit,
        signal: controller.signal,
      });
      const text = await response.text().catch(() => '');
      if (!response.ok) {
        let message: string | undefined;
        try {
          const payload = JSON.parse(text) as { error?: unknown };
          if (typeof payload.error === 'string') message = payload.error;
        } catch {
          // Not JSON.
        }
        if (response.status === 401) throw new MyAppsError('wrong_key', WRONG_MY_APPS_KEY_MESSAGE, 401);
        if (response.status === 404) throw new MyAppsError('not_set_up', NOT_SET_UP_MESSAGE, 404);
        throw new MyAppsError('http', message || `The server answered with ${response.status}.`, response.status);
      }
      const parsed = JSON.parse(text) as { upload?: { id?: string; type?: string; size?: number; createdAt?: string } };
      if (!parsed || !parsed.upload || typeof parsed.upload.id !== 'string') throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
      return { upload: { id: parsed.upload.id, type: parsed.upload.type ?? mimeType, size: parsed.upload.size ?? bytes.length, createdAt: parsed.upload.createdAt } };
    } catch (error) {
      if (error instanceof MyAppsError) throw error;
      if (timedOut) throw new MyAppsError('timeout', MY_APPS_TIMEOUT_MESSAGE);
      if (signal?.aborted) throw error;
      throw new MyAppsError('not_reachable', NOT_REACHABLE_MESSAGE);
    } finally {
      clearTimeout(timeout);
      if (signal) signal.removeEventListener('abort', forward);
    }
  }

  async getMediaJobs(signal?: AbortSignal): Promise<MediaJob[]> {
    const raw = await this.myAppsTimed<{ jobs?: unknown } | unknown[]>('/media/jobs', { signal });
    if (Array.isArray(raw)) return raw as MediaJob[];
    if (raw && typeof raw === 'object' && Array.isArray((raw as { jobs?: unknown }).jobs)) return (raw as { jobs: MediaJob[] }).jobs;
    throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
  }

  async getMediaJob(id: string): Promise<MediaJob> {
    const raw = await this.myAppsTimed<{ job?: MediaJob }>(`/media/jobs/${encodeURIComponent(id)}`);
    if (!raw || !raw.job) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return raw.job;
  }

  async confirmMediaJob(id: string, body: { estimate: number | null }): Promise<MediaJob> {
    const raw = await this.myAppsTimed<{ job?: MediaJob }>(`/media/jobs/${encodeURIComponent(id)}/confirm`, { method: 'POST', body });
    if (!raw || !raw.job) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return raw.job;
  }

  async stopMediaJob(id: string): Promise<MediaJob> {
    const raw = await this.myAppsTimed<{ job?: MediaJob }>(`/media/jobs/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} });
    if (!raw || !raw.job) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return raw.job;
  }

  async retryMediaJob(id: string): Promise<MediaJob> {
    const raw = await this.myAppsTimed<{ job?: MediaJob }>(`/media/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST', body: {} });
    if (!raw || !raw.job) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return raw.job;
  }

  deleteMediaItem(id: string): Promise<unknown> {
    return this.myAppsTimed(`/media/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async getMyAppPicture(appId: string, pictureId: string, signal?: AbortSignal): Promise<{ type: string; base64: string }> {
    const session = this.requireSession();
    const url = this.sourceUrl(
      myAppsPath(`/apps/${encodeURIComponent(appId)}/pictures/${encodeURIComponent(pictureId)}`),
    );
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 30000);
    const forward = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', forward, { once: true });
    }
    try {
      const response = await this.send(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${session.token}`, Accept: 'image/*' },
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const failure = classifyMyAppsFailure(response.status, body, response.headers.get('content-type'));
        throw new MyAppsError(
          failure.kind === 'wrong_key' ? 'wrong_key' : failure.kind === 'not_set_up' ? 'not_set_up' : 'http',
          failure.message,
          response.status,
        );
      }
      const buffer = await response.arrayBuffer();
      return {
        type: response.headers.get('content-type') || 'image/jpeg',
        base64: bytesToBase64(new Uint8Array(buffer)),
      };
    } catch (error) {
      if (error instanceof MyAppsError) throw error;
      if (timedOut) throw new MyAppsError('timeout', MY_APPS_TIMEOUT_MESSAGE);
      if (signal?.aborted) throw error;
      throw new MyAppsError('not_reachable', NOT_REACHABLE_MESSAGE);
    } finally {
      clearTimeout(timeout);
      if (signal) signal.removeEventListener('abort', forward);
    }
  }

  async uploadMyAppPicture(appId: string, bytes: Uint8Array, mimeType: string): Promise<string> {
    const session = this.requireSession();
    const url = this.sourceUrl(myAppsPath(`/apps/${encodeURIComponent(appId)}/pictures`));
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 30000);
    try {
      const response = await this.send(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.token}`,
          'Content-Type': mimeType,
          Accept: 'application/json',
        },
        body: bytes as unknown as BodyInit,
        signal: controller.signal,
      });
      const text = await response.text().catch(() => '');
      if (!response.ok) {
        const failure = classifyMyAppsFailure(response.status, text, response.headers.get('content-type'));
        throw new MyAppsError(
          failure.kind === 'wrong_key' ? 'wrong_key' : failure.kind === 'not_set_up' ? 'not_set_up' : 'http',
          failure.message,
          response.status,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
      }
      const record = parsed as { id?: unknown; reference?: unknown };
      if (typeof record.reference === 'string' && record.reference.startsWith('picture:')) return record.reference;
      if (typeof record.id === 'string' && record.id) return `picture:${record.id}`;
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    } catch (error) {
      if (error instanceof MyAppsError) throw error;
      if (timedOut) throw new MyAppsError('timeout', MY_APPS_TIMEOUT_MESSAGE);
      throw new MyAppsError('not_reachable', NOT_REACHABLE_MESSAGE);
    } finally {
      clearTimeout(timeout);
    }
  }

  // --- Profile, onboarding, access key and voice settings (TASK-18-ACCOUNT) ---

  /**
   * POST /api/access: tests a candidate access key. true = right key,
   * 'unavailable' = the server has no such route (404/405, desktop mode or older PC).
   * A wrong key throws an ApiError and never signs the owner out. The key goes
   * only in the Authorization header and the request body, never in the URL.
   */
  async checkAccessKey(key: string, signal?: AbortSignal): Promise<true | 'unavailable'> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, '/api/access');
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ key }),
        signal,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (response.status === 204 || response.ok) return true;
    if (response.status === 404 || response.status === 405) return 'unavailable';
    const info = await readErrorInfo(response);
    // A candidate key that is wrong must not sign out the working session.
    throw mapStatusError(response.status, info.text, info.code);
  }

  /**
   * GET /api/session with a candidate key instead of the saved one. Used as the
   * fallback key check when POST /api/access answers 404/405. Never signs out.
   */
  async testSessionKey(key: string, signal?: AbortSignal): Promise<SessionResponse> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, '/api/session');
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw mapStatusError(response.status, info.text, info.code);
    }
    const text = await response.text();
    if (!text) return { user: null, settings: null };
    try {
      return renameServerAnswer(JSON.parse(text) as SessionResponse);
    } catch {
      throw new ApiError('http', 'The server sent a reply the app could not read. Try again.', response.status);
    }
  }

  /** GET /api/session: the current session, account profile and settings. */
  getSession(signal?: AbortSignal): Promise<SessionResponse> {
    return this.request<SessionResponse>('/api/session', { signal });
  }

  /** PATCH /api/account: updates owner account settings; the answer is the new session. */
  patchAccount(change: AccountUpdate, signal?: AbortSignal): Promise<SessionResponse> {
    return this.request<SessionResponse>('/api/account', { method: 'PATCH', body: change, signal });
  }

  /** POST /api/account/model-setup: confirms the model setup step during onboarding. */
  completeModelSetup(signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/account/model-setup', {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** POST /api/account/welcome: starts the welcome flow after setup is complete. */
  sendWelcome(signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/account/welcome', {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** POST /api/onboarding/profile: saves the first-steps profile answers. */
  saveOnboardingProfile(
    profile: OnboardingProfile,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; shared?: boolean }> {
    return this.request<{ ok: boolean; shared?: boolean }>('/api/onboarding/profile', {
      method: 'POST',
      body: profile,
      signal,
    });
  }

  /** POST /api/onboarding/suggestions: asks My Agent to prepare starter suggestions (202). */
  requestOnboardingSuggestions(signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/onboarding/suggestions', {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** GET /api/speech: transcription and synthesis flags, voices, saved voice and local audio state. */
  getSpeech(signal?: AbortSignal): Promise<SpeechSettings> {
    return this.request<SpeechSettings>('/api/speech', { signal });
  }

  /** POST /api/speech/voices/refresh: reloads the voice list from the connected speech provider. */
  refreshSpeechVoices(signal?: AbortSignal): Promise<SpeechSettings> {
    return this.request<SpeechSettings>('/api/speech/voices/refresh', {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** POST /api/speech/prepare: prepares on-device audio or voice input on the PC. */
  prepareSpeech(
    body: { locale?: string; inputOnly?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<SpeechPrepareResult> {
    return this.request<SpeechPrepareResult>('/api/speech/prepare', {
      method: 'POST',
      body,
      signal,
    });
  }

  /**
   * POST /api/speech/preview: short audio for one voice. The answer is audio
   * bytes with Cache-Control: no-store. A 409 means a preview is already playing.
   */
  async previewSpeech(
    body: { voice: string | null; locale?: string },
    signal?: AbortSignal,
  ): Promise<SpeechPreviewAudio> {
    const session = this.requireSession();
    const url = serverUrlFor(session.baseUrl, '/api/speech/preview');
    if (!url) throw new ApiError('http', 'This address is not on your server.', 400);
    let response: Response;
    try {
      response = await this.send(url, {
        method: 'POST',
        headers: this.authHeaders({ 'Content-Type': 'application/json', Accept: 'audio/*' }),
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted) throw error;
      throw new ApiError('not_reachable', NOT_REACHABLE_MESSAGE);
    }
    if (!response.ok) {
      const info = await readErrorInfo(response);
      throw this.responseError(response.status, info, false);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      base64: bytesToBase64(bytes),
      mimeType: response.headers.get('content-type') || 'audio/wav',
    };
  }

  // --- Channels (TASK-18-CHANNELS) ---

  /** GET /api/channel-settings: all channel providers with their saved state. */
  getChannelSettings(signal?: AbortSignal): Promise<ChannelSettings> {
    return this.request<ChannelSettings>('/api/channel-settings', { signal });
  }

  /** PUT /api/channel-settings/:provider: saves and enables a channel configuration. */
  saveChannelSettings(
    provider: ChannelProvider | string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<ChannelChangeResponse> {
    return this.request<ChannelChangeResponse>(
      `/api/channel-settings/${encodeURIComponent(provider)}`,
      { method: 'PUT', body, signal },
    );
  }

  /** DELETE /api/channel-settings/:provider: disconnects and removes a channel. */
  removeChannelSettings(
    provider: ChannelProvider | string,
    signal?: AbortSignal,
  ): Promise<ChannelChangeResponse> {
    return this.request<ChannelChangeResponse>(
      `/api/channel-settings/${encodeURIComponent(provider)}`,
      { method: 'DELETE', signal },
    );
  }

  /** POST /api/channel-settings/:provider/reconnect: reconnects a dropped channel. */
  reconnectChannel(
    provider: ChannelProvider | string,
    signal?: AbortSignal,
  ): Promise<ChannelChangeResponse> {
    return this.request<ChannelChangeResponse>(
      `/api/channel-settings/${encodeURIComponent(provider)}/reconnect`,
      { method: 'POST', body: {}, signal },
    );
  }

  /** POST /api/channel-settings/telegram/pairing: starts or restarts Telegram pairing. */
  startTelegramPairing(signal?: AbortSignal): Promise<ChannelChangeResponse> {
    return this.request<ChannelChangeResponse>('/api/channel-settings/telegram/pairing', {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** GET /api/channel-settings/whatsapp/pairing: polls the WhatsApp link state (no-store). */
  getWhatsappPairing(signal?: AbortSignal): Promise<ChannelLinkStatus> {
    return this.request<ChannelLinkStatus>('/api/channel-settings/whatsapp/pairing', { signal });
  }

  /** POST /api/channel-settings/whatsapp/pairing: restarts WhatsApp linked pairing. */
  restartWhatsappPairing(
    pairingId: string,
    signal?: AbortSignal,
  ): Promise<ChannelLinkStatus> {
    return this.request<ChannelLinkStatus>('/api/channel-settings/whatsapp/pairing', {
      method: 'POST',
      body: { pairingId },
      signal,
    });
  }

  /** DELETE /api/channel-settings/whatsapp/pairing: cancels WhatsApp pairing. */
  cancelWhatsappPairing(
    pairingId: string,
    signal?: AbortSignal,
  ): Promise<ChannelChangeResponse> {
    return this.request<ChannelChangeResponse>('/api/channel-settings/whatsapp/pairing', {
      method: 'DELETE',
      body: { pairingId },
      signal,
    });
  }

  /** POST /api/channel-settings/whatsapp/phone: restarts WhatsApp phone pairing. */
  startWhatsappPhonePairing(signal?: AbortSignal): Promise<ChannelChangeResponse> {
    return this.request<ChannelChangeResponse>('/api/channel-settings/whatsapp/phone', {
      method: 'POST',
      body: {},
      signal,
    });
  }

  // --- Payment requests (TASK-18-CHANNELS) ---

  /** GET /api/payment-requests/:id/status: reads the current payment request state. */
  getPaymentRequestStatus(id: string, signal?: AbortSignal): Promise<PaymentRequestStatus> {
    return this.request<PaymentRequestStatus>(
      `/api/payment-requests/${encodeURIComponent(id)}/status`,
      { signal },
    );
  }

  /** GET /api/payment-requests/:id: reads origin, amount, card and destinations. */
  getPaymentRequest(id: string, signal?: AbortSignal): Promise<PaymentRequest> {
    return this.request<PaymentRequest>(
      `/api/payment-requests/${encodeURIComponent(id)}`,
      { signal },
    );
  }

  /** POST /api/payment-requests/:id: submits the 3- or 4-digit card security code. */
  submitPaymentCode(
    id: string,
    code: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      `/api/payment-requests/${encodeURIComponent(id)}`,
      { method: 'POST', body: { code }, signal },
    );
  }

  // --- Passwords & cards vault (TASK-18-VAULT) ---

  /** GET /api/vault: saved logins and cards, newest first. */
  getVault(signal?: AbortSignal): Promise<VaultListEntry[]> {
    return this.request<VaultListEntry[]>('/api/vault', { signal });
  }

  /** POST /api/vault: saves a new login or card on the PC. */
  createVaultEntry(
    body: VaultLoginInput | VaultCardInput,
    signal?: AbortSignal,
  ): Promise<VaultEntry> {
    return this.request<VaultEntry>('/api/vault', { method: 'POST', body, signal });
  }

  /** PATCH /api/vault/:id: changes a saved login or card. */
  updateVaultEntry(
    id: string,
    body: VaultLoginUpdate | VaultCardUpdate,
    signal?: AbortSignal,
  ): Promise<VaultEntry> {
    return this.request<VaultEntry>(`/api/vault/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
      signal,
    });
  }

  /** DELETE /api/vault/:id: removes a saved login or card. */
  deleteVaultEntry(id: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/vault/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      signal,
    });
  }

  /** POST /api/vault/:id/details: login or card metadata while unlocked. Strict empty object. */
  getVaultEntryDetails(id: string, signal?: AbortSignal): Promise<VaultEntryDetails> {
    return this.request<VaultEntryDetails>(`/api/vault/${encodeURIComponent(id)}/details`, {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** POST /api/vault/:id/password: the saved login password. Strict empty object. */
  getVaultEntryPassword(id: string, signal?: AbortSignal): Promise<VaultEntryPassword> {
    return this.request<VaultEntryPassword>(`/api/vault/${encodeURIComponent(id)}/password`, {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** POST /api/vault/:id/card-number: the saved card number. Strict empty object. */
  getVaultCardNumber(id: string, signal?: AbortSignal): Promise<VaultCardNumber> {
    return this.request<VaultCardNumber>(`/api/vault/${encodeURIComponent(id)}/card-number`, {
      method: 'POST',
      body: {},
      signal,
    });
  }

  /** GET /api/vault/:id/icon: site icon of a saved login, with header auth only. */
  getVaultEntryIcon(id: string, signal?: AbortSignal): Promise<AppIconAnswer> {
    return this.appIcon(vaultEntryIconUrl(id), signal);
  }

  /** GET /api/vault/activity: who used which login or card and when, newest first. */
  getVaultActivity(
    params: { at?: string; id?: string; origin?: string; item?: string } = {},
    signal?: AbortSignal,
  ): Promise<VaultActivity> {
    const query = new URLSearchParams();
    if (params.at) query.set('at', params.at);
    if (params.id) query.set('id', params.id);
    if (params.origin) query.set('origin', params.origin);
    if (params.item) query.set('item', params.item);
    const suffix = query.toString();
    return this.request<VaultActivity>(`/api/vault/activity${suffix ? `?${suffix}` : ''}`, {
      signal,
    });
  }

  /** POST /api/vault/import: imports CSV or JSON logins that were exported elsewhere. */
  importVaultLogins(
    logins: VaultImportItem[],
    signal?: AbortSignal,
  ): Promise<VaultImportResult> {
    return this.request<VaultImportResult>('/api/vault/import', {
      method: 'POST',
      body: { logins },
      signal,
    });
  }

  // --- Shared spaces and per-phone profiles (TASK-19-SHARED-SPACES) ---------

  /** GET /api/profiles: profiles of the phones that can share spaces. */
  getSpaceProfiles(signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/profiles', { signal });
  }

  /** POST /api/profiles: creates one profile for a phone. */
  createSpaceProfile(displayName: string, signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/profiles', {
      method: 'POST',
      body: { displayName },
      signal,
    });
  }

  /** GET /api/shared-spaces: every shared space with its members. */
  getSharedSpaces(signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>('/api/shared-spaces', { signal });
  }

  /** POST /api/shared-spaces: creates a shared space. */
  createSharedSpace(
    input: { name: string; description?: string },
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request<unknown>('/api/shared-spaces', {
      method: 'POST',
      body: { name: input.name, description: input.description ?? '' },
      signal,
    });
  }

  /** DELETE /api/shared-spaces/:id: removes a shared space. */
  deleteSharedSpace(id: string): Promise<unknown> {
    return this.request<unknown>(`/api/shared-spaces/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  /** POST /api/shared-spaces/:id/members: adds a phone profile with one role. */
  inviteSharedSpaceMember(
    spaceId: string,
    input: { profileId: string; role: SharedSpaceRole },
  ): Promise<unknown> {
    return this.request<unknown>(
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/members`,
      { method: 'POST', body: { profileId: input.profileId, role: input.role } },
    );
  }

  /** PATCH /api/shared-spaces/:id/members/:profileId: changes one member role. */
  updateSharedSpaceMemberRole(
    spaceId: string,
    profileId: string,
    role: SharedSpaceRole,
  ): Promise<unknown> {
    return this.request<unknown>(
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(profileId)}`,
      { method: 'PATCH', body: { role } },
    );
  }

  /** DELETE /api/shared-spaces/:id/members/:profileId: removes one member. */
  removeSharedSpaceMember(spaceId: string, profileId: string): Promise<unknown> {
    return this.request<unknown>(
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' },
    );
  }

  /** GET /api/shared-spaces/:id/items: items placed inside one shared space. */
  getSharedSpaceItems(spaceId: string, signal?: AbortSignal): Promise<unknown> {
    return this.request<unknown>(
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/items`,
      { signal },
    );
  }

  /** POST /api/shared-spaces/:id/items: adds an item to one shared space. */
  postSharedSpaceItem(
    spaceId: string,
    input: { kind: string; title: string; content: string },
  ): Promise<unknown> {
    return this.request<unknown>(
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/items`,
      {
        method: 'POST',
        body: { kind: input.kind, title: input.title, content: input.content },
      },
    );
  }

  // --- Agent Studio: local LangChain/LangGraph engine (TASK-LC-WAVE2-MOBILE) ---
  // myAppsTimed adds /my-apps/api, so /lc/... reaches <server>/my-apps/api/lc/...

  /** GET /lc/workflows: workflows of this profile, newest first. */
  async listLcWorkflows(signal?: AbortSignal): Promise<LcWorkflow[]> {
    const raw = await this.myAppsTimed<{ workflows?: LcWorkflow[] }>('/lc/workflows', { signal });
    return Array.isArray(raw?.workflows) ? raw.workflows : [];
  }

  /** POST /lc/workflows/:id/run: starts one workflow run with an optional initial state. */
  async runLcWorkflow(id: string, initialState?: Record<string, unknown>): Promise<LcWorkflowRun> {
    const raw = await this.myAppsTimed<{ run?: LcWorkflowRun }>(
      `/lc/workflows/${encodeURIComponent(id)}/run`,
      { method: 'POST', body: { initialState: initialState ?? {} } },
    );
    const run = lcRunFrom(raw);
    if (!run) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return run;
  }

  /** GET /lc/runs: recent runs of this profile, newest first. */
  async listLcRuns(signal?: AbortSignal): Promise<LcWorkflowRun[]> {
    const raw = await this.myAppsTimed<{ runs?: LcWorkflowRun[] }>('/lc/runs', { signal });
    return Array.isArray(raw?.runs) ? raw.runs : [];
  }

  /** GET /lc/runs/:runId: one run with its checkpoints. */
  async getLcRun(runId: string, signal?: AbortSignal): Promise<LcWorkflowRun> {
    const raw = await this.myAppsTimed<{ run?: LcWorkflowRun }>(
      `/lc/runs/${encodeURIComponent(runId)}`,
      { signal },
    );
    const run = lcRunFrom(raw);
    if (!run) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return run;
  }

  /** POST /lc/runs/:runId/resume: approves or denies a paused run and continues it. */
  async resumeLcRun(runId: string, body: LcResumeInput): Promise<LcWorkflowRun> {
    const raw = await this.myAppsTimed<{ run?: LcWorkflowRun }>(
      `/lc/runs/${encodeURIComponent(runId)}/resume`,
      { method: 'POST', body },
    );
    const run = lcRunFrom(raw);
    if (!run) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return run;
  }

  /** POST /lc/runs/:runId/rewind: branches a run from one completed checkpoint. */
  async rewindLcRun(runId: string, checkpointId: string): Promise<LcWorkflowRun> {
    const raw = await this.myAppsTimed<{ run?: LcWorkflowRun }>(
      `/lc/runs/${encodeURIComponent(runId)}/rewind`,
      { method: 'POST', body: { checkpointId } },
    );
    const run = lcRunFrom(raw);
    if (!run) throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    return run;
  }

  /** GET /lc/memory: memories of this profile, optionally for one layer. */
  async listLcMemories(layer?: LcMemoryLayer, signal?: AbortSignal): Promise<LcMemoryItem[]> {
    const query = layer ? `?layer=${encodeURIComponent(layer)}` : '';
    const raw = await this.myAppsTimed<{ memories?: LcMemoryItem[] }>(`/lc/memory${query}`, { signal });
    return Array.isArray(raw?.memories) ? raw.memories : [];
  }

  /** POST /lc/memory: adds or updates one memory item. */
  async putLcMemory(input: LcMemoryInput): Promise<LcMemoryItem> {
    const raw = await this.myAppsTimed<{ memory?: LcMemoryItem }>('/lc/memory', {
      method: 'POST',
      body: input,
    });
    if (!raw?.memory || typeof raw.memory !== 'object') {
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    }
    return raw.memory;
  }

  /** POST /lc/memory/recall: searches memories by text in the chosen layers. */
  async recallLcMemories(
    query: string,
    layers?: LcMemoryLayer[],
    signal?: AbortSignal,
  ): Promise<LcMemoryItem[]> {
    const body: { query: string; layers?: LcMemoryLayer[] } = { query };
    if (layers && layers.length > 0) body.layers = layers;
    const raw = await this.myAppsTimed<{ memories?: LcMemoryItem[] }>('/lc/memory/recall', {
      method: 'POST',
      body,
      signal,
    });
    return Array.isArray(raw?.memories) ? raw.memories : [];
  }

  /** DELETE /lc/memory/:id: removes one memory item. */
  deleteLcMemory(id: string): Promise<{ ok: boolean; id: string }> {
    return this.myAppsTimed(`/lc/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  /** GET /lc/rag/docs: indexed knowledge documents, newest first. */
  async listLcRagDocs(signal?: AbortSignal): Promise<LcRagDoc[]> {
    const raw = await this.myAppsTimed<{ documents?: LcRagDoc[] }>('/lc/rag/docs', { signal });
    return Array.isArray(raw?.documents) ? raw.documents : [];
  }

  /** POST /lc/rag/docs: indexes one document or text note. */
  async indexLcRagDoc(input: LcRagDocInput): Promise<LcRagDoc> {
    const raw = await this.myAppsTimed<{ document?: LcRagDoc }>('/lc/rag/docs', {
      method: 'POST',
      body: input,
    });
    if (!raw?.document || typeof raw.document !== 'object') {
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    }
    return raw.document;
  }

  /** POST /lc/rag/retrieve: ranked excerpts with citations for one query. */
  async retrieveLcRag(query: string, topK?: number, signal?: AbortSignal): Promise<LcRagHit[]> {
    const body: { query: string; topK?: number } = { query };
    if (topK !== undefined) body.topK = topK;
    const raw = await this.myAppsTimed<{ results?: LcRagHit[] }>('/lc/rag/retrieve', {
      method: 'POST',
      body,
      signal,
    });
    return Array.isArray(raw?.results) ? raw.results : [];
  }

  /** DELETE /lc/rag/docs/:id: removes one document and its chunks. */
  deleteLcRagDoc(id: string): Promise<{ ok: boolean; docId: string; deleted: boolean }> {
    return this.myAppsTimed(`/lc/rag/docs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  /** GET /lc/middleware: middleware rules ordered by priority. */
  async listLcMiddleware(signal?: AbortSignal): Promise<LcMiddlewareRule[]> {
    const raw = await this.myAppsTimed<{ rules?: LcMiddlewareRule[] }>('/lc/middleware', { signal });
    return Array.isArray(raw?.rules) ? raw.rules : [];
  }

  /** PATCH /lc/middleware/:id: turns one middleware rule on or off. */
  async toggleLcMiddleware(id: string, enabled: boolean): Promise<LcMiddlewareRule> {
    const raw = await this.myAppsTimed<{ rule?: LcMiddlewareRule }>(
      `/lc/middleware/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: { enabled } },
    );
    if (!raw?.rule || typeof raw.rule !== 'object') {
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    }
    return raw.rule;
  }

  /** GET /lc/traces: recent local traces with span counts, newest first. */
  async listLcTraces(signal?: AbortSignal): Promise<LcTrace[]> {
    const raw = await this.myAppsTimed<{ traces?: LcTrace[] }>('/lc/traces', { signal });
    return Array.isArray(raw?.traces) ? raw.traces : [];
  }

  /** GET /lc/traces/:id: one trace with its ordered spans. */
  async getLcTrace(id: string, signal?: AbortSignal): Promise<LcTraceWithSpans> {
    const raw = await this.myAppsTimed<{ trace?: LcTrace; spans?: unknown }>(
      `/lc/traces/${encodeURIComponent(id)}`,
      { signal },
    );
    if (!raw?.trace || typeof raw.trace !== 'object') {
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    }
    const spans = Array.isArray(raw.spans) ? (raw.spans as LcTraceWithSpans['spans']) : [];
    return { ...raw.trace, spans };
  }

  /** POST /lc/traces/:id/eval: runs deterministic checks against one trace. */
  async evalLcTrace(id: string, checks: LcEvalChecks): Promise<LcEvalRun> {
    const raw = await this.myAppsTimed<{ evaluation?: LcEvalRun }>(
      `/lc/traces/${encodeURIComponent(id)}/eval`,
      { method: 'POST', body: { checks } },
    );
    if (!raw?.evaluation || typeof raw.evaluation !== 'object') {
      throw new MyAppsError('http', MY_APPS_BAD_ANSWER_MESSAGE);
    }
    return raw.evaluation;
  }
}

/** Reads the run object from a My apps answer, or null when it is missing. */
function lcRunFrom(raw: unknown): LcWorkflowRun | null {
  if (!raw || typeof raw !== 'object') return null;
  const run = (raw as { run?: unknown }).run;
  return run && typeof run === 'object' ? (run as LcWorkflowRun) : null;
}

/** Path of one saved login's site icon on the PC. */
export function vaultEntryIconUrl(id: string): string {
  return `/api/vault/${encodeURIComponent(id)}/icon`;
}

/** Builds a client bound to an explicit address and token (used by the Connect screen). */
export function createClientFor(baseUrl: string, token: string): ApiClient {
  return new ApiClient(() => ({ baseUrl, token }));
}

export function defaultEffort(efforts: readonly string[]): ModelSelection['effort'] {
  const list = efforts as readonly ModelSelection['effort'][];
  return list.includes('medium') ? 'medium' : (list[0] ?? 'medium');
}
