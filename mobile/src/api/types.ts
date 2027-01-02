// Types from the Nod v0.11.4 API contract (reference/nod/*.ts, Apache 2.0).
// Kept as plain TypeScript, without the server's zod schemas.

// --- This PC: Computer use, Your Chrome, PC files (TASK-18-PC) -------------

export type ComputerPermission = 'granted' | 'denied' | 'not_required' | 'unknown';

export interface ComputerUsePermissions {
  accessibility: ComputerPermission;
  screen: ComputerPermission;
  ready: boolean;
  sandboxed: boolean;
}

export interface ComputerUseState {
  available: boolean;
  platform: string;
  enabled: boolean;
  keptOut: string[];
  permissions: ComputerUsePermissions;
}

export interface ChromeActiveTab {
  tabId: number;
  url: string;
  host: string;
  title: string;
}

export interface ChromeBrowserState {
  available: boolean;
  enabled: boolean;
  allowAllSites: boolean;
  chromeInstalled: boolean;
  nativeHostRegistered: boolean;
  connected: boolean;
  extensionVersion: string | null;
  profileName: string | null;
  activeTab: ChromeActiveTab | null;
  bridgeError: string | null;
  extensionError: string | null;
  allowedHosts: string[];
  onceHosts: string[];
}

export interface ChromeConnectAnswer extends ChromeBrowserState {
  opened: boolean;
}

export interface LocalFilesKeepOut {
  available: boolean;
  paths: string[];
}

export type TurnStatus = 'queued' | 'running' | 'succeeded' | 'waiting' | 'failed' | 'cancelled';

export type ArtifactType = 'docs' | 'slides' | 'data' | 'images' | 'files';
export const artifactTypes: readonly ArtifactType[] = ['docs', 'slides', 'data', 'images', 'files'];
export type ArtifactSort = 'newest' | 'oldest' | 'title';
export const artifactSorts: readonly ArtifactSort[] = ['newest', 'oldest', 'title'];

export interface Artifact {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  source?: 'browser_screenshot' | 'sticker' | 'sticker-preview' | 'location' | 'contact';
  version?: { id: string; version: number; title: string; type: ArtifactType };
}

export interface ArtifactVersion {
  version: number;
  createdAt: string;
  artifact: Artifact;
}

export interface ArtifactEntry extends ArtifactVersion {
  id: string;
  title: string;
  type: ArtifactType;
}

export type MessageReaction = string;

export interface MessageApproval {
  id: string;
  state: 'pending' | 'working' | 'done' | 'declined' | 'expired' | 'uncertain';
  failure?: string;
  title: string;
  decline?: string;
  app: string;
  slug: string;
  fields?: Array<{ label: string; value: string }>;
  body?: string;
  bodyCut?: true;
  cardQuestion?: string;
  reason?: AskReason;
  trustCheck?: TrustCheck;
}

export interface AnswerChoice {
  id: string;
  label: string;
  description?: string;
}

export interface AnswerChoices {
  options: AnswerChoice[];
  multiple: boolean;
}

export type QuestionAnswer = { choiceIds: string[]; custom?: true } | { custom: true };

export interface ApprovalAnswer {
  approvalId: string;
  approved: boolean;
}

export interface Message {
  speakerBotId?: string | null;
  speakerName?: string | null;
  mentions?: unknown[] | null;
  id: string;
  role: 'user' | 'assistant';
  text: string;
  displayText?: string;
  audioCaption?: string;
  turnId: string | null;
  createdAt: string;
  attachments: Artifact[];
  presentation?: Presentation;
  streamId?: string | null;
  reaction?: MessageReaction | null;
  reactions?: Array<{ actor: 'user' | 'assistant'; reaction: MessageReaction }>;
  replyToMessageId?: string | null;
  replyTo?: { id: string; role: 'user' | 'assistant'; text: string; isQuote?: boolean } | null;
  suggestions?: TaskSuggestions | null;
  answerChoices?: AnswerChoices;
  answerChoicesPending?: boolean;
  choiceAnswer?: { choiceIds: string[]; text?: string };
  interaction?: {
    id: string;
    status: 'open' | 'selected' | 'fulfilled' | 'superseded' | 'expired' | 'cancelled';
    selectedOptionIds?: string[];
    validUntil?: string;
  };
  approval?: MessageApproval;
  cardAnswer?: true;
  cardChoice?: true;
  retryable?: boolean;
  work?: { kind: 'task' | 'schedule'; id: string; title: string; turnId?: string };
  scheduleId?: string;
  passed?: true;
  botId?: string | null;
}

export interface SubmitMessageRequest {
  text: string;
  clientMessageId: string;
  threadId: string;
  botId?: string;
  attachmentIds?: string[];
  replyToMessageId?: string;
  questionAnswer?: QuestionAnswer;
  approvalAnswer?: ApprovalAnswer;
  chatClearedAt?: string;
}

export type BotStatus = 'idle' | 'working' | 'needs_you' | 'failed';

/** A separate chat (reference/nod/bots.ts). */
export interface Bot {
  id: string;
  name: string;
  job: string;
  instructions?: string;
  avatar?: string;
  model?: ModelSelection;
  createdAt?: string;
  updatedAt?: string;
  status: BotStatus;
  question: string | null;
  lastMessage: { from: 'owner' | 'bot'; text: string; at: string } | null;
  latestReply: { id: string; at: string } | null;
}

export interface SubmitMessageResponse {
  threadId: string;
  turnId: string;
  messageId: string;
  messageText?: string;
  displayText?: string;
  audioCaption?: string;
  verificationStatus?: 'pending' | 'submitted' | 'unavailable';
}

export interface Turn {
  id: string;
  handoffMessageId?: string | null;
  status: TurnStatus;
  source: 'user' | 'schedule' | 'event' | 'resume' | 'task';
  createdAt: string;
  finishedAt?: string | null;
  error?: string | null;
  botId?: string | null;
  /** True for a turn of a background job or scheduled work, not a chat answer. */
  background?: boolean;
}

export interface Activity {
  turnId: string;
  taskId: string | null;
  botId?: string | null;
  title: string | null;
  step: string | null;
  site: string | null;
  since: string;
  doing: 'queued' | 'model' | 'tool';
  quietSince: string;
  tool?: string;
  model?: string;
  received?: true;
  background?: true;
  runId?: string;
  scheduleId?: string;
  recent?: Array<{ id: string; summary: string; site: string | null }>;
}

export interface Configuration {
  provider: string;
  model: string;
  llmReady: boolean;
  /** Optional owner name when a server sends one. */
  ownerName?: string;
  owner?: { name?: string } | null;
  modelReconnect: boolean;
  /** Optional: false when the PC has no speech to text for voice messages (TASK-19A 4). */
  speechReady?: boolean;
  modelChecking?: boolean;
  modelIssue?: ModelIssue;
  modelAlternative?: ModelSelection & { label: string };
  integrationsReady: boolean;
  conversationResetEnabled: boolean;
}

export interface AppState {
  eventRevision?: string;
  /** Optional owner name when a server sends one (used for the avatar letter). */
  ownerName?: string;
  owner?: { name?: string } | null;
  chatRecovery?: { turnId: string };
  chatClearedAt?: string;
  tasks?: Task[];
  bots?: Bot[];
  threadId: string;
  hasEarlierMessages?: boolean;
  hiddenMessageCount?: number;
  hiddenMessageIds?: string[];
  pendingAnswerChoiceMessageIds?: string[];
  verificationRequests?: Array<{ id: string; turnId: string; kind: 'payment'; botId?: string | null }>;
  planningTasks?: boolean;
  planningStep?: string;
  messages: Message[];
  turns: Turn[];
  activity?: Activity[];
  sleepNotice?: true;
  configuration: Configuration;
}

export interface MessageHistoryPage {
  messages: Message[];
  hasMore: boolean;
}

/** GET /api/browser: the turn that uses the agent's browser now. */
export interface CurrentBrowser {
  browserId: string;
  title: string;
  status: string;
  lastActivityAt: string;
}

export type TaskStatus =
  | 'queued'
  | 'working'
  | 'needs_you'
  | 'waiting'
  | 'scheduled'
  | 'failed'
  | 'done'
  | 'cancelled';

export type WorkKind = 'chat' | 'schedule' | 'background';

export interface TaskWait {
  who: string;
  via: string;
}

export interface Task {
  delegation?: {
    messageId: string;
    resultId: string | null;
    name: string;
    parentId: string | null;
  };
  id: string;
  title: string;
  doneWhen: string;
  now: string;
  result: string;
  status: TaskStatus;
  question: string | null;
  questionMessageId?: string | null;
  finishMessageId?: string | null;
  browserHandoff?: boolean;
  waitingFor: TaskWait[];
  nextCheck: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  cancelReason?: string | null;
  messageId?: string | null;
  steps?: string[];
  stepIndex?: number;
  revision?: number;
  appliedRevision?: number;
  model?: ModelSelection | null;
  botId?: string | null;
  work?: WorkKind;
  scheduleModel?: ModelSelection;
}

export interface WorkspaceCommand {
  id: string;
  command: string;
  state: 'running' | 'finished' | 'failed' | 'interrupted';
  exitCode: number | null;
  output: string;
  helper: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface TaskScheduleDraft {
  title: string;
  prompt: string;
  omittedSensitive: boolean;
  hasAttachments: boolean;
}

export interface SchedulePreviewAnswer {
  nextRun: string | null;
}

export interface AzureModelsAnswer {
  models: Array<{ id: string; name: string }>;
}

export interface TaskDetail {
  task: Task;
  events: Array<{
    id: string;
    type: string;
    summary: string;
    site: string | null;
    runId: string | null;
    parentRunId: string | null;
    createdAt: string;
  }>;
}

export interface ScheduleObservation {
  sourceUrl: string;
  summary: string;
  checkedAt: string;
  status: 'verified' | 'unavailable';
  value: string | null;
}

export interface ScheduleRunDelivery {
  target: 'web' | 'telegram' | 'whatsapp';
  result: 'sent' | 'blocked' | 'not_routed' | 'waiting' | 'not_confirmed' | 'nothing_sent';
  reason: string | null;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  title: string;
  turnId: string;
  scheduledFor: string;
  timeZone: string;
  createdAt: string;
  status: TurnStatus;
  error: string | null;
  modelFailed?: boolean;
  observation: ScheduleObservation | null;
  messageId: string | null;
  messagePreview: string | null;
  messageText: string | null;
  attachmentMessageId: string | null;
  quiet?: boolean;
  costUsd?: number | null;
  delivery?: ScheduleRunDelivery | null;
}

export interface Preferences {
  proactivePaused?: boolean;
  [key: string]: unknown;
}

export interface Schedule {
  id: string;
  defaultKey?: string | null;
  title: string;
  prompt: string;
  kind: 'once' | 'recurring';
  cron: string | null;
  runAt: string | null;
  timeZone: string;
  enabled: boolean;
  needsInstruction?: boolean;
  revision: number;
  nextRun: string | null;
  lastRun: ScheduleRun | null;
  activeRun: {
    runId: string;
    turnId: string;
    status: 'queued' | 'running' | 'waiting';
    questionMessageId: string | null;
  } | null;
  baselineObservation: ScheduleObservation | null;
  watch: string[] | null;
  model: ModelSelection | null;
  monthlyUsd: number | null;
  runUsd: number | null;
  botId?: string | null;
}

export interface ScheduleHistory {
  runs: ScheduleRun[];
  nextCursor: string | null;
}

export interface ScheduleIdea {
  title: string;
  when: string;
  app?: string;
}

/** GET /api/channels: the channels the engine knows and which ones are connected. */
export interface ChannelStatusEntry {
  provider: string;
  status: 'configured' | 'disabled' | 'unavailable' | string;
  available?: boolean;
  error?: string;
  missing?: string[];
  ownerLinked?: boolean;
  lastMessageAt?: string | null;
}

export interface ChannelsAnswer {
  channels: {
    ready?: boolean;
    channels: ChannelStatusEntry[];
  };
  error: string | null;
  inbox: unknown[];
  deliveries: unknown[];
}

export interface Connection {
  canReconnect?: boolean;
  canRename?: boolean;
  reconnectRequired?: boolean;
  disconnectPending?: boolean;
  slug: string;
  name: string;
  logoUrl?: string;
  categories?: string[];
  status: 'not_configured' | 'disconnected' | 'connected';
  accountId?: string;
  connectionId?: string;
  direct?: boolean;
  accountName?: string;
  accountEmail?: string;
  savedLogin?: boolean;
  triggersActive?: boolean;
  triggerStatus?: 'active' | 'pending' | 'unavailable' | 'disabled';
  triggersEnabled: boolean;
  description?: string;
  supportsTriggers?: boolean;
  checkedAt?: string;
  browserUrl?: string;
}

export interface CatalogApp {
  slug: string;
  name: string;
  description: string;
  logoUrl?: string;
  categories?: string[];
}

// Memory (reference/nod/memory.ts)
export const memoryAreas = ['about', 'preferences', 'people', 'routines', 'lessons'] as const;
export type MemoryArea = (typeof memoryAreas)[number];
export const areaLabels: Record<MemoryArea, string> = {
  about: 'About you',
  preferences: 'Preferences',
  people: 'People',
  routines: 'Routines',
  lessons: 'Lessons',
};

export type MemoryStatus = 'stated' | 'observed' | 'tentative';
export type MemoryReason =
  | 'superseded'
  | 'merged'
  | 'duplicate'
  | 'expired'
  | 'stale'
  | 'obsolete'
  | 'contradicted'
  | 'manual';

export interface MemorySource {
  id: string;
  text: string | null;
  at: string | null;
  channel: string | null;
  quote?: string;
  canOpenInCurrentChat?: boolean;
  chat?: string;
  botId?: string;
}

export interface MemoryNote {
  path: string;
  area: MemoryArea;
  text: string;
  status: MemoryStatus;
  updated: string;
  edited: string | null;
  expires: string | null;
  learnedFrom: 'email' | null;
  sources: MemorySource[];
  bot?: string;
}

export interface MemoryArchived {
  path: string;
  area: MemoryArea;
  text: string;
  reason: MemoryReason;
  by: string | null;
  archived: string;
  sources: MemorySource[];
}

export interface LearnedSkillVersion {
  version: number;
  description: string;
  body: string;
  updated: string;
}

export interface LearnedSkill {
  name: string;
  description: string;
  body: string;
  learned: string;
  updated: string;
  edited: string | null;
  task?: string | null;
  overlayFor?: string | null;
  version?: number;
  stale?: boolean;
  history?: LearnedSkillVersion[];
}

export interface ArchivedLearnedSkill {
  name: string;
  description: string;
  body: string;
  archived: string;
}

export interface AddedSkill {
  name: string;
  description: string;
  body: string;
  source: string;
  added: string;
  inUse: boolean;
  hash: string;
}

export interface AddedSkillReplaces {
  description: string;
  body: string;
  source: string;
  added: string;
}

export interface AddedSkillPreview {
  name: string;
  description: string;
  body: string;
  source: string;
  leftOut: string[];
  notes: string[];
  warnings: string[];
  hash: string;
  replaces?: AddedSkillReplaces;
}

export interface LocalSkill {
  path: string;
  name?: string;
  added?: boolean;
  changed?: boolean;
  replaces?: boolean;
  problem?: string;
}

export interface SkillHistory {
  name: string;
  version: number;
  stale: boolean;
  overlayFor: string | null;
  history: LearnedSkillVersion[];
}

export interface MemoryImported {
  added: number;
  existing: number;
  skipped: number;
}

export interface MemoryView {
  saving: boolean;
  sensitive: boolean;
  notes: MemoryNote[];
  archive: MemoryArchived[];
  skills: LearnedSkill[];
  skillArchive: ArchivedLearnedSkill[];
  addedSkills: AddedSkill[];
}

export interface MemoryUpdate extends MemoryView {
  path?: string;
  imported?: MemoryImported;
}

// Models (reference/nod/models.ts)
export type ModelMethod = 'api_key' | 'subscription' | 'oauth';
export type ModelEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ModelProvider = string;

export interface ModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  longCacheWrites?: boolean;
  tiers?: Array<
    Omit<ModelPricing, 'tiers'> & {
      inputTokensAbove: number;
    }
  >;
}

export interface ModelChoice {
  id: string;
  name: string;
  efforts: ModelEffort[];
  images: boolean;
  audio?: boolean;
  textModelName?: string;
  contextWindow: number;
  pricing?: ModelPricing | 'variable';
  ownerPricing?:
    | 'free'
    | {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
      };
}

export interface ModelSelection {
  connectionId: string;
  modelId: string;
  effort: ModelEffort;
}

export interface ModelIssue {
  reason: string;
}

export interface ModelConnection {
  id: string;
  provider: ModelProvider;
  method: ModelMethod;
  label: string;
  status: 'connected' | 'loading' | 'reconnect';
  models: ModelChoice[];
  managed: boolean;
  keyEnding?: string;
  issue?: ModelIssue;
}

export interface ModelsResponse {
  connections: ModelConnection[];
  selection: ModelSelection | null;
  selectionIssue?: ModelIssue;
  selectionChecking?: boolean;
  selectionAlternative?: ModelSelection;
  routes: Record<string, unknown>;
  backups: ModelSelection[];
  light: ModelSelection | null;
  unpricedPreparationModel?: string;
}

// Trust and usage (reference/nod/trust.ts and models.ts)
export type TrustSource = 'chat' | 'task' | 'started' | 'schedule' | 'event' | 'check' | 'resume';

export type TrustBecause =
  | { kind: 'message'; text: string; whole?: true }
  | { kind: 'schedule' | 'standing' | 'rule'; text: string }
  | { kind: 'approved' }
  | { kind: 'scheduleApproval' };

export type AskReason =
  | 'unrequested'
  | 'rule'
  | 'background'
  | 'schedule'
  | 'check_failed'
  | 'answer_rejected';

export type TrustCheck =
  | { errorClass: string; status?: number; code?: string }
  | { rejection: string };

export interface TrustAction {
  label: string;
  target?: string;
  because?: TrustBecause;
  read?: true;
}

export interface TrustModel {
  provider: string | null;
  model: string | null;
  billing: 'api' | 'plan';
}

export interface TrustEntry {
  id: string;
  messageId: string | null;
  at: string;
  title: string;
  source: TrustSource;
  channel: string;
  error: string | null;
  costUsd: number | null;
  models: TrustModel[];
  pricing?: 'plan' | 'unpriced';
  actions: TrustAction[];
  /** Set when this entry links to prepared work. */
  preparedId?: string;
}

// --- Activity & Trust, traces, privacy and prepared work (TASK-18-TRUST) ---

export interface TrustStepCommand {
  id: string;
  command: string;
  state: TrustCommandState;
  exitCode: number | null;
  output?: string;
}

export type TrustCommandState = 'finished' | 'failed' | 'running' | 'interrupted';

export interface TrustStep {
  at: string;
  kind: 'model' | 'action' | 'tool' | 'note' | 'reply';
  title: string;
  detail?: string;
  because?: TrustBecause;
  costUsd?: number;
  helper?: true;
  failed?: true;
  command?: TrustStepCommand;
}

export interface TrustStepPage {
  steps: TrustStep[];
  total: number;
}

export interface TrustCommand {
  id: string;
  command: string;
  state: TrustCommandState;
  exitCode: number | null;
  output: string;
  helper: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface TrustView extends TrustPage {
  week: { things: number; actions: number; spentUsd: number; planUsd: number };
  month: {
    start: string;
    timeZone?: string;
    days: number;
    elapsedDays: number;
    spentUsd: number;
    forecastUsd: number;
    planUsd: number;
    daily: number[];
    unpriced: boolean;
    planUsage: boolean;
    proactiveUsd: number;
  };
  limit: { monthlyUsd: number; reached: boolean } | null;
  taskUsd: number | null;
  preparation?: {
    monthlyUsd: number;
    spentUsd: number;
    reservedUsd?: number;
    reached: boolean;
    exhausted: boolean;
  };
}

export interface TrustLimitPatch {
  monthlyUsd?: number | null;
  taskUsd?: number | null;
  preparationUsd?: number | null;
}

export interface TracesResponse {
  turns: TraceTurn[];
}

export interface TraceTurn {
  id: string;
  source: string;
  status: string;
  prompt: string;
  createdAt: string;
  startedAt: string;
}

export interface TraceStep {
  id: string;
  type: string;
  summary: string;
  detail: string | null;
  runId: string | null;
  createdAt: string;
}

export interface ModelCallUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
}

export interface ModelCallTrace {
  id: string;
  source: string;
  task?: string;
  turnId?: string;
  provider: string;
  model: string;
  startedAt: string;
  endedAt: string;
  systemPrompt: string;
  tools: Array<{ name: string; description: string; parameters: unknown }>;
  messages: unknown[];
  output: unknown;
  usage: ModelCallUsage;
  stopReason: string;
  requestKind?: string;
  error?: string;
}

export interface TurnTrace {
  turn: {
    id: string;
    threadId: string;
    source: string;
    status: string;
    background: boolean;
    parentTurnId: string | null;
    prompt: string;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
  };
  calls: ModelCallTrace[];
  steps: TraceStep[];
}

export interface PrivacyNoticeResponse {
  content: string | null;
}

export interface PublicConfiguration {
  provider: string;
  model: string;
  llmReady: boolean;
  modelReconnect: boolean;
  modelAlternative?: {
    connectionId: string;
    modelId: string;
    effort: string;
    label: string;
  };
  modelChecking?: boolean;
  modelIssue?: string;
  integrationsReady: boolean;
  conversationResetEnabled: boolean;
}

export interface PreparedIssue {
  id: string;
  url: string;
  matterKey: string;
  primary: { sourceId: string; id: string };
  category: string;
  title: string;
  summary: string;
  benefit: string;
  delayCost: string;
  draft: string;
  unknowns: string[];
  sources: Array<{
    sourceId: string;
    id: string;
    version: string;
    label: string;
    url?: string;
    checkedAt: string;
  }>;
  state: 'open' | 'offered' | 'resolved' | 'dismissed';
  impact: 'low' | 'medium' | 'high';
  deadline: string | null;
  nextCheck: string | null;
  snoozedUntil: string | null;
  notifiedAt: string | null;
  feedback: 'useful' | 'not_useful' | null;
  updatedAt: string;
}

export interface TrustPage {
  entries: TrustEntry[];
  next: { at: string; id: string } | null;
}

export interface WorkUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  agentUsd: number;
  otherUsd: number;
  models: string[];
}

export interface WorkUsageResponse {
  lanes: Record<WorkKind, WorkUsage>;
  schedules: Record<string, WorkUsage>;
  tasks: Record<string, WorkUsage>;
  own: Array<WorkUsage & { kind: WorkKind; task: ModelSelection | null; schedule: ModelSelection | null }>;
}

// Task suggestions (reference/nod/onboarding.ts)
export interface SuggestedTask {
  id: string;
  title: string;
  source: string;
  kind?: 'now' | 'ongoing';
  daily?: boolean;
  pitch?: string;
  request?: string;
  origin?: 'learned' | 'common' | 'fixed' | 'helper';
}

export interface TaskSuggestions {
  intro: string;
  tasks: SuggestedTask[];
  apps?: string[];
  offer?: boolean;
}

// Rich cards (reference/nod/presentation.ts).
// Every card has a version, a type, a title and sources. Each type adds fields.
export interface PresentationBase {
  version: 1;
  type: string;
  title: string;
  caption?: string;
  sources: Array<{ label: string; url: string }>;
  asOf?: string;
}

export interface Presentation extends PresentationBase {
  [key: string]: unknown;
}

export interface PresentationFact {
  label: string;
  value: string;
  strong?: boolean;
  copy?: boolean;
}

export interface ItemsPresentation extends PresentationBase {
  type: 'items';
  label?: string;
  layout?: 'list' | 'tiles';
  ranked?: boolean;
  items: Array<{
    title: string;
    sub?: string;
    badge?: string;
    tags?: string[];
    status?: { label: string; tone: 'new' | 'waiting' | 'done' | 'failed' };
    value?: string;
    valueSub?: string;
    warning?: string;
    detail?: string;
    facts?: PresentationFact[];
    url?: string;
    image?: string | { artifactId: string; alt: string };
    route?: {
      from: { place: string; time?: string; note?: string };
      to: { place: string; time?: string; note?: string };
      middle?: string[];
      duration?: string;
      stops?: Array<{ label: string; place: string; detail?: string }>;
    };
  }>;
  note?: string;
}

export interface FactsPresentation extends PresentationBase {
  type: 'facts';
  status?: { label: string; tone: 'new' | 'waiting' | 'done' | 'failed' };
  reference?: { label: string; value: string };
  stats?: Array<{ label: string; value: string; sub?: string }>;
  items?: PresentationFact[];
  action?: { label?: string; url: string };
  note?: string;
}

export interface ComparePresentation extends PresentationBase {
  type: 'compare';
  columns: Array<string | { label: string; sub?: string; url?: string; image?: unknown }>;
  winner?: number;
  rows: Array<{ label: string; values: string[]; best?: number; amounts?: number[] }>;
  verdict?: string;
  note?: string;
}

export interface ScheduleCardPresentation extends PresentationBase {
  type: 'schedule';
  items: Array<{
    day?: string;
    start: string;
    end?: string;
    title: string;
    detail?: string;
    quiet?: boolean;
    clash?: boolean;
  }>;
  note?: string;
}

export interface DraftPresentation extends PresentationBase {
  type: 'draft';
  status: 'draft' | 'sent' | 'scheduled';
  via?: string;
  from?: string;
  to: string[];
  cc?: string[];
  subject?: string;
  body: string;
  attachments?: string[];
  when?: string;
  open?: string;
}

export interface AppsPresentation extends PresentationBase {
  type: 'apps';
  services: string[];
}

export interface ChartPresentation extends PresentationBase {
  type: 'chart';
  chart: 'bar' | 'line' | 'pie' | 'donut';
  xLabel?: string;
  yLabel?: string;
  unit?: string;
  series: Array<{ id: string; label: string; points: Array<{ label: string; value: number }> }>;
}

export interface BookingPresentation extends PresentationBase {
  type: 'booking';
  name: string;
  status: 'option' | 'pending' | 'confirmed' | 'cancelled';
  facts: Array<{ label: string; value: string }>;
  url?: string;
  notes?: string[];
  rating?: {
    value: number;
    scale: number;
    count?: number;
    sourceLabel: string;
    url: string;
    summary?: string;
  };
}

export interface ImagePresentation extends PresentationBase {
  type: 'image';
  artifactId: string;
  alt: string;
}

export interface MapPresentation extends PresentationBase {
  type: 'map';
  places: Array<{
    id: string;
    name: string;
    latitude: number;
    longitude: number;
    description?: string;
    url?: string;
  }>;
}

export interface DiagramPresentation extends PresentationBase {
  type: 'diagram';
  nodes: Array<{ id: string; label: string; detail?: string }>;
  edges: Array<{ from: string; to: string; label?: string }>;
}

export interface PassPresentation extends PresentationBase {
  type: 'pass';
  botId: string;
  body: string;
}

export interface FlightsPresentation extends PresentationBase {
  type: 'flights';
  options: Array<{
    id: string;
    label?: string;
    status?: 'booked' | 'option' | 'unknown';
    bookingReference?: string;
    price?: string;
    baggage?: string;
    url?: string;
    recommended?: boolean;
    journeys: Array<{
      id: string;
      label: string;
      duration?: string;
      segments: Array<{
        airline: string;
        flightNumber?: string;
        operatedBy?: string;
        aircraft?: string;
        cabin?: string;
        duration?: string;
        departure: { airport: string; date?: string; time: string; timeZone?: string; terminal?: string };
        arrival: { airport: string; date?: string; time: string; timeZone?: string; terminal?: string };
        technicalStops?: Array<{ airport: string; duration?: string; details?: string }>;
        connectionAfter?: { duration?: string; airportChange: 'yes' | 'no' | 'unknown'; selfTransfer: 'yes' | 'no' | 'unknown'; details?: string };
      }>;
    }>;
  }>;
}

export interface SeatsPresentation extends PresentationBase {
  type: 'seats';
  aircraft?: string;
  flight?: string;
  coverage?: { scope: 'full-aircraft' | 'cabin' | 'selection'; description: string };
  sections: Array<{
    id: string;
    name: string;
    deck?: string;
    rows: Array<{
      label: string;
      groups: Array<Array<{ label: string; status: 'available' | 'unavailable' | 'unknown'; note?: string; price?: string } | null>>;
    }>;
  }>;
  recommended?: { sectionId: string; seatLabel: string };
}

export interface BugReportPresentation extends PresentationBase {
  type: 'bug-report';
  draftId: string;
  summary: string;
}

export interface ScheduleRunPresentation extends PresentationBase {
  type: 'schedule-run';
  scheduleId: string;
  revision: number;
  outcome: 'failed' | 'ran';
  dueAt: string;
  startedAt: string;
  skipped: Array<{ at: string; reason: 'stopped' | 'paused' | 'instruction' }>;
  reason?: string;
  code?: string;
  link?: 'server' | 'models' | 'usage';
  acted?: true;
  nextRunAt?: string;
  timeZone: string;
}

export interface ConnectResponse {
  url: string;
  name?: string;
  attempt?: string;
}

export interface McpServerInput {
  name: string;
  endpoint: string;
  auth: 'oauth' | 'bearer' | 'x-api-key';
  clientIdRequired?: boolean;
}

export interface McpServerAnswer {
  id: string;
  name: string;
}

export interface McpRenameAnswer {
  name: string;
}

export interface DiscoveryPath {
  kind: string;
  endpoint?: string;
  command?: string;
  auth: string;
  env?: string[];
  scope?: string;
  clientIdRequired?: boolean;
}

export interface DiscoveryAnswer {
  service?: string;
  name: string;
  catalogApp?: boolean;
  hints?: Record<string, string>;
  credentialLabels?: Record<string, string>;
  needsAddress?: boolean;
  localAddress?: string;
  oauthStatus?: 'pending' | 'completing' | 'connected' | 'cancelled' | 'failed' | null;
  oauthError?: string;
  authorizationUrl?: string;
  attempt?: string;
  callbackUrl?: string;
  setupUrl?: string;
  setupText?: string;
  paths?: DiscoveryPath[];
}

export interface DiscoveryActionAnswer {
  url?: string;
  attempt?: string;
  ok?: boolean;
  continued?: boolean;
}

export interface AppSetupStatusApp {
  hash: string;
  slug: string;
  name: string;
  available?: boolean;
  error?: string;
  logoUrl?: string;
  pairingConfirmed?: boolean;
}

export interface AppSetupStatus {
  completed: string[];
  apps: AppSetupStatusApp[];
}

export interface AppIconAnswer {
  bytes: Uint8Array;
  base64: string;
  type: string;
  cacheControl: string | null;
}

export interface OAuthStartResponse {
  url: string;
  attempt: string;
}

export interface OAuthStatusResponse {
  status: 'waiting' | 'failed' | 'finished' | string;
  error?: string;
}

export interface TrustEntriesResponse extends TrustPage {}

// --- Profile, onboarding, access key and voice settings (TASK-18-ACCOUNT) ---

export type AccountTheme = 'light' | 'dark' | 'system';
export const ACCOUNT_THEME_OPTIONS: ReadonlyArray<{ id: AccountTheme; label: string }> = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];
export const TOOL_OUTPUT_RETENTION_OPTIONS = [0, 7, 30, 90] as const;
export type ToolOutputRetentionDays = (typeof TOOL_OUTPUT_RETENTION_OPTIONS)[number];

export interface AccountUser {
  id: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
}

export interface AccountSettings {
  theme: AccountTheme;
  onboardingCompleted: boolean;
  usageData: boolean;
  usageDataRevision?: string;
  traces: boolean;
  teamBotsNotified: boolean;
  teamBotsDismissed: boolean;
  botsIntroSeen: boolean;
  toolOutputRetentionDays: ToolOutputRetentionDays;
}

export interface SessionCapabilities {
  developer: boolean;
  turnTraces?: boolean;
  traces: boolean;
  updatesEmail: boolean;
}

export interface SessionResponse {
  user: AccountUser | null;
  settings: AccountSettings | null;
  capabilities?: SessionCapabilities;
}

export interface AccountUpdate {
  name?: string;
  theme?: AccountTheme;
  onboardingCompleted?: true;
  usageData?: boolean;
  traces?: boolean;
  teamBotsNotified?: true;
  teamBotsDismissed?: true;
  botsIntroSeen?: true;
  toolOutputRetentionDays?: ToolOutputRetentionDays;
}

export type ProfileScope = 'work' | 'personal' | 'both';
export type ProfileRole =
  | 'owner'
  | 'freelance'
  | 'agency'
  | 'engineering'
  | 'product'
  | 'gtm'
  | 'manager'
  | 'student'
  | 'not_working';
export type ProfileWhoFor = 'me' | 'clients' | 'both';
export type ProfileCompanySize = 'solo' | '2_10' | '11_100' | '101_1000' | '1000_plus';
export type ProfileJob = 'email' | 'calendar' | 'meetings' | 'errands' | 'research' | 'routines';

export interface OnboardingProfile {
  scope?: ProfileScope;
  roles: ProfileRole[];
  roleText?: string;
  whoFor?: ProfileWhoFor;
  companySize?: ProfileCompanySize;
  jobs: ProfileJob[];
  jobsText?: string;
}

export interface SpeechVoice {
  id: string;
  name: string;
  description: string;
  engine: 'ElevenLabs' | 'Kokoro' | 'OpenAI' | 'Local' | string;
  language?: string;
  source?: 'elevenlabs' | 'openrouter' | 'openai' | 'local' | string;
}

export interface LocalSpeechStatus {
  state: 'not_downloaded' | 'downloading' | 'ready' | 'failed';
  progress?: number;
}

export interface SpeechSettings {
  transcription: boolean;
  synthesis: boolean;
  voices: SpeechVoice[];
  speechVoice: string | null;
  defaultVoice: string | null;
  speechReply: 'auto' | 'voice' | 'always' | 'never';
  voicesError?: string;
  local?: LocalSpeechStatus;
  localInput?: LocalSpeechStatus;
  transcriptionFormat?: 'wav';
}

export interface SpeechPrepareResult {
  local?: LocalSpeechStatus;
  localInput?: LocalSpeechStatus;
  transcription?: boolean;
  transcriptionFormat?: 'wav';
}

export interface SpeechPreviewAudio {
  base64: string;
  mimeType: string;
}

// --- Channels and payment requests (TASK-18-CHANNELS) ---

export type ChannelProvider = 'telegram' | 'whatsapp';

export interface ChannelLinkStatus {
  pairingId?: string;
  state:
    | 'connecting'
    | 'awaiting_scan'
    | 'connected'
    | 'disconnected'
    | 'logged_out'
    | 'expired'
    | 'failed';
  qr?: string;
  expiresAt?: string;
  rescan?: boolean;
  linkedAt?: string;
  accountHandle?: string;
  accountName?: string;
  error?: string;
}

export interface ChannelSetupSummary {
  provider: ChannelProvider | string;
  enabled: boolean;
  managed?: boolean;
  accountName?: string;
  accountHandle?: string;
  mode?: 'polling' | 'webhook' | 'linked';
  connectionState?: ChannelLinkStatus['state'];
  webhookStatus?: 'registered' | 'manual_setup' | 'registration_pending';
  webhookUrl?: string;
  pairedUser?: string;
  pairedUsername?: string;
  allowedUserId?: string;
  pairingExpiresAt?: string;
  error?: string;
}

export interface ChannelSettings {
  ready: boolean;
  channels: ChannelSetupSummary[];
}

export interface ChannelChangeResponse {
  ok: boolean;
  channel: ChannelSetupSummary;
  pairingUrl?: string;
}

export type PaymentRequestStatusValue =
  | 'pending'
  | 'entering'
  | 'completed'
  | 'failed'
  | 'expired';

export interface PaymentRequestStatus {
  status: PaymentRequestStatusValue;
  notEntered?: boolean;
}

export interface PaymentRequest {
  origin: string;
  amount: string;
  card: string;
  destinations: string[];
}

// --- Passwords & cards vault (TASK-18-VAULT) ---

export interface VaultLoginEntry {
  kind: 'login';
  id: string;
  label: string;
  origin: string;
  usernameHint: string;
  username?: string;
  identifierLabel?: 'Email' | 'Username';
  unreadable?: boolean;
  updatedAt: string;
}

export interface VaultCardEntry {
  kind: 'card';
  id: string;
  label: string;
  brand: string;
  last4: string;
  expiryMonth: number;
  expiryYear: number;
  updatedAt: string;
}

export type VaultListEntry = VaultLoginEntry | VaultCardEntry;
export type VaultEntry = VaultListEntry;

export interface VaultLoginDetails extends VaultLoginEntry {
  username: string;
  hasPassword: boolean;
  hasAuthenticator: boolean;
}

export interface VaultCardDetails extends VaultCardEntry {
  cardholder: string;
}

export type VaultEntryDetails = VaultLoginDetails | VaultCardDetails;

export interface VaultEntryPassword {
  password: string;
}

export interface VaultCardNumber {
  cardNumber: string;
}

export interface VaultImportResult {
  imported: number;
  existing: number;
  skipped: number;
  authenticatorKeys: number;
}

export interface VaultLoginInput {
  kind?: 'login';
  label: string;
  origin: string;
  username: string;
  password: string;
  authenticatorKey?: string;
}

export interface VaultLoginUpdate {
  kind?: 'login';
  label: string;
  username: string;
  password?: string;
  authenticatorKey?: string;
}

export interface VaultCardInput {
  kind: 'card';
  label: string;
  cardholder: string;
  expiryMonth: number;
  expiryYear: number;
  cardNumber: string;
}

export interface VaultCardUpdate {
  kind: 'card';
  label: string;
  cardholder: string;
  expiryMonth: number;
  expiryYear: number;
  cardNumber?: string;
}

export interface VaultImportItem {
  label: string;
  origin: string;
  username: string;
  password: string;
  authenticatorKey?: string;
}

export interface VaultActivityEntry {
  id: string;
  at: string;
  action: string;
  origin: string;
  itemId?: string;
  itemKind?: 'login' | 'card';
  amount?: { minor: number; currency: string };
  task: string;
  reason: string;
  because?: TrustBecause;
}

export interface VaultActivity {
  week: { signIns: number; payments: number; held: number };
  entries: VaultActivityEntry[];
  next?: { at: string; id: string };
}

// ---------------------------------------------------------------------------
// Agent Studio: local LangChain/LangGraph engine (TASK-LC-WAVE2-MOBILE)
// ---------------------------------------------------------------------------

export type LcMemoryLayer = 'semantic' | 'episodic' | 'procedural';

export type LcRunStatus =
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'rewound';

export interface LcWorkflowNode {
  id: string;
  kind: string;
  config?: Record<string, unknown>;
  requiresApproval?: boolean;
  maxVisits?: number;
  [key: string]: unknown;
}

export interface LcWorkflowEdge {
  from: string;
  to?: string | null;
  [key: string]: unknown;
}

export interface LcWorkflow {
  id: string;
  profileId?: string;
  name: string;
  description: string;
  entryNode: string;
  nodes: LcWorkflowNode[];
  edges: LcWorkflowEdge[];
  maxSteps: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LcRunInterruptPayload {
  nodeId?: string;
  kind?: string;
  requiresApproval?: boolean;
  message?: string;
  toolName?: string;
  args?: unknown;
  toolCallHash?: string;
  config?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface LcCheckpoint {
  id: string;
  runId: string;
  profileId?: string;
  stepIndex: number;
  nodeId: string;
  state: Record<string, unknown>;
  status: string;
  createdAtMs: number;
}

export interface LcWorkflowRun {
  id: string;
  profileId?: string;
  workflowId: string;
  status: LcRunStatus | string;
  entryNode: string;
  currentNodeId: string | null;
  pendingNodeId: string | null;
  interruptPayload: LcRunInterruptPayload | null;
  state: Record<string, unknown>;
  stepCount: number;
  rewindCount: number;
  traceId: string | null;
  error: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  finishedAtMs: number | null;
  checkpoints?: LcCheckpoint[];
}

export interface LcResumeInput {
  approved: boolean;
  note?: string;
  statePatch?: Record<string, unknown>;
}

export interface LcMemoryItem {
  id: string;
  profileId?: string;
  layer: LcMemoryLayer;
  namespace: string;
  key: string;
  content: string;
  tags: string[];
  confidence: number;
  sourceRunId: string | null;
  accessCount: number;
  createdAtMs: number;
  updatedAtMs: number;
  lastAccessedAtMs: number | null;
}

export interface LcMemoryInput {
  id?: string;
  layer: LcMemoryLayer;
  namespace?: string;
  key: string;
  content: string;
  tags?: string[];
  confidence?: number;
  sourceRunId?: string;
}

export interface LcRagDoc {
  id: string;
  profileId?: string;
  title: string;
  sourceType: string;
  sourceRef: string | null;
  contentBytes: number;
  chunkSize: number;
  chunkOverlap: number;
  createdAtMs: number;
  updatedAtMs: number;
  chunkCount?: number;
}

export interface LcRagDocInput {
  docId?: string;
  title: string;
  sourceType?: string;
  sourceRef?: string;
  content: string;
  chunkSize?: number;
  chunkOverlap?: number;
}

export interface LcRagHit {
  docId: string;
  title: string;
  sourceType: string;
  sourceRef: string | null;
  chunkIndex: number;
  heading: string;
  score: number;
  grade: string;
  excerpt: string;
}

export type LcMiddlewareKind =
  | 'retry'
  | 'rate_limit'
  | 'pii_redact'
  | 'approval_gate'
  | 'cost_cap'
  | 'context_trim';

export interface LcMiddlewareRule {
  id: string;
  profileId?: string;
  kind: LcMiddlewareKind | string;
  name: string;
  priority: number;
  enabled: boolean;
  config: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LcTraceSpan {
  id: string;
  traceId: string;
  profileId?: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  status: string;
  input: unknown;
  output: unknown;
  metadata: Record<string, unknown>;
  costUsd: number;
  durationMs: number | null;
  startedAtMs: number;
  finishedAtMs: number | null;
  seq: number;
}

export interface LcTrace {
  id: string;
  profileId?: string;
  name: string;
  kind: string;
  status: string;
  input: unknown;
  output: unknown;
  summary: unknown;
  metadata: Record<string, unknown>;
  runId: string | null;
  costUsd: number;
  durationMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  finishedAtMs: number | null;
  spanCount?: number;
}

export interface LcTraceWithSpans extends LcTrace {
  spans: LcTraceSpan[];
}

export interface LcEvalCheckResult {
  name: string;
  passed: boolean;
  expected?: unknown;
  actual?: unknown;
  detail?: string;
}

export interface LcEvalRun {
  id: string;
  profileId?: string;
  traceId: string;
  score: number;
  passed: boolean;
  checks: LcEvalCheckResult[];
  allPassed: boolean;
  createdAtMs: number;
}

export interface LcEvalChecks {
  maxDurationMs?: number;
  maxCostUsd?: number;
  mustCallTools?: string[];
  forbidTools?: string[];
  outputContains?: string | string[];
  minRagCitations?: number;
}
