import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Animated,
  Easing,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { ArrowDown, Square } from 'lucide-react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { RequireSession, TabScreen } from '../../components/TabScreen';
import { Composer } from '../../components/Composer';
import { BottomFade } from '../../components/BottomFade';
import { MessageItem } from '../../components/MessageView';
import { SuggestionCard } from '../../components/SuggestionCard';
import { SUGGESTION_HELLO } from '../../lib/suggestion-sync';
import type { ScheduleIdea } from '../../api/types';
import { JobCard } from '../../components/JobCard';
import { BackgroundJobCard } from '../../components/BackgroundJobCard';
import { jobsForActiveChat, planJobCards } from '../../lib/make';
import {
  extractAnswerAppLinks,
  linkedAppStatus,
  otherChatWorkingBetween,
  planAppCardsForAnswers,
  type AppCard,
} from '../../lib/app-cards';
import { ownerName } from '../../lib/bidi';
import { NEW_CHAT_EMPTY_LINE, showChatModelGone } from '../../lib/chat-view';
import { AnswerDots } from '../../components/AnswerDots';
import { LivingMark } from '../../components/LivingMark';
import { PressButton } from '../../components/PressButton';
import { answerIndicator } from '../../lib/answer-indicator';
import {
  CHAT_END_OFFSET,
  chatListEndPadding,
  chatScrollReducer,
  distanceFromEndInverted,
  initialChatScroll,
  invertedRows,
  offsetAfterGrowth,
  planChatOpen,
  planOwnerSend,
  planRowsScroll,
} from '../../lib/chat-scroll';
import { CHAT_HEADER_CONTENT_PADDING, CHAT_HEADER_HEIGHT } from '../../lib/chat-header';
import { chatTimeLines, deviceHourCycle } from '../../lib/chat-time';
import { planChatGroups } from '../../lib/chat-groups';
import { statusWords } from '../../lib/status-words';
import { messageEntrance, newMessagesLabel, RISE_DP, RISE_MS } from '../../lib/feel';
import type { MarkState } from '../../components/Mark';
import { Markdown } from '../../components/Markdown';
import { Ring } from '../../components/Ring';
import { Orbit, type OrbitApp } from '../../components/Orbit';
import { Button, Caption, ErrorState, IconButton, Secondary, Sheet, SkeletonRows } from '../../components/ui';
import { KeyboardAvoider, useKeyboardVisible } from '../../components/Keyboard';
import { chatBottomFadeHeight } from '../../lib/bottom-bar';
import { useApp } from '../../state/AppProvider';
import { useTheme } from '../../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../../theme/tokens';
import type { Activity, Message, ModelsResponse, Task } from '../../api/types';
import { isChatModelGone } from '../../lib/chat-avatar';
import { showsSendingLabel, type Outgoing } from '../../lib/outbox';
import {
  activityForChat,
  allMessages,
  hasPendingDecision,
  isAgentWorking,
  turnsForChat,
  visibleChatMessages,
  visibleOutgoing,
} from '../../lib/chat-state';
import { alert } from '../../lib/alert';
import { chatEntryRingState } from '../../lib/status';
import { streamsForChat } from '../../lib/streams';
import { directionStyle, isPersianText } from '../../lib/direction';
import { truncate } from '../../lib/format';

type ChatRow =
  | { kind: 'time'; key: string; label: string }
  | { kind: 'message'; key: string; message: Message }
  | { kind: 'outgoing'; key: string; item: Outgoing }
  | { kind: 'job'; key: string; plan: ReturnType<typeof planJobCards>[number] }
  | { kind: 'bgjob'; key: string; task: Task };

function OutgoingBubble({ item, entrance = false }: { item: Outgoing; entrance?: boolean }) {
  const { colors, reduceMotion } = useTheme();
  const riseIn = useRef(new Animated.Value(entrance ? 0 : 1)).current;
  useEffect(() => {
    if (!entrance || reduceMotion) {
      riseIn.setValue(1);
      return undefined;
    }
    riseIn.setValue(0);
    Animated.timing(riseIn, {
      toValue: 1,
      duration: RISE_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();
    return undefined;
  }, [entrance, reduceMotion, riseIn]);
  const dir = directionStyle(item.displayText);
  // The bubble looks sent at once; "Sending…" appears only after one second.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (item.status !== 'sending') return undefined;
    const wait = Math.max(0, 1000 - (Date.now() - item.createdAt));
    const timer = setTimeout(() => setTick((value) => value + 1), wait + 20);
    return () => clearTimeout(timer);
  }, [item.status, item.createdAt]);
  const statusLine =
    item.status === 'sending'
      ? showsSendingLabel(item, Date.now())
        ? 'Sending…'
        : ''
      : item.status === 'failed'
        ? 'Not sent'
        : '';
  return (
    <Animated.View
      style={{
        paddingHorizontal: spacing.lg,
        paddingVertical: 6,
        alignItems: 'flex-end',
        gap: 4,
        opacity: riseIn,
        transform: [
          { translateY: riseIn.interpolate({ inputRange: [0, 1], outputRange: [RISE_DP, 0] }) },
        ],
      }}
    >
      <View
        style={{
          maxWidth: '84%',
          backgroundColor: colors.userBubble,
          borderRadius: radii.bubble,
          borderBottomRightRadius: radii.bubbleSmall,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
          gap: 4,
        }}
      >
        {item.replyToId ? (
          <View style={{ backgroundColor: colors.surfaceSage, borderRadius: radii.card, paddingHorizontal: spacing.sm, paddingVertical: 4 }}>
            <Caption>Reply</Caption>
          </View>
        ) : null}
        <Text
          style={{
            ...typeScale.message,
            color: colors.ink,
            fontFamily: isPersianText(item.displayText) ? fonts.persian : fonts.body,
            writingDirection: dir.writingDirection,
            textAlign: dir.textAlign,
          }}
        >
          {item.displayText || 'Voice message'}
        </Text>
        {item.kind === 'text' && item.attachments?.length
          ? item.attachments.map((artifact) => (
              <Caption key={artifact.id} style={{ color: colors.inkMuted }}>
                {artifact.name}
              </Caption>
            ))
          : null}
      </View>
      {statusLine ? (
        <Caption style={{ color: item.status === 'failed' ? colors.error : colors.inkMuted }}>
          {truncate(statusLine, 140)}
        </Caption>
      ) : null}
    </Animated.View>
  );
}

/**
 * Only this component re-renders on every stream fragment. It shows the answer
 * text while it streams, and the wave dots while the agent works and no text
 * arrives yet.
 */
function AnswerArea({
  working,
  waitingForOwner,
  failed,
  lastAssistantText,
}: {
  working: boolean;
  waitingForOwner: boolean;
  failed: boolean;
  lastAssistantText: string;
}) {
  const { streamStore, activeBotId, online } = useApp();
  useSyncExternalStore(streamStore.subscribe, streamStore.getVersion);
  const streams = streamsForChat(streamStore.getCurrentActive(), activeBotId);
  const seenTexts = new Set<string>(lastAssistantText ? [lastAssistantText] : []);
  const entries = Object.entries(streams).filter(([, text]) => {
    const trimmed = text.trim();
    if (!trimmed || seenTexts.has(trimmed)) return false;
    seenTexts.add(trimmed);
    return true;
  });
  const streamingText = entries.length > 0;
  const indicator = answerIndicator({
    streamingText,
    working,
    waitingForOwner,
    connectionLost: !online,
    failed,
  });
  if (indicator === 'nothing') return null;
  if (indicator === 'text') {
    return (
      <View>
        {entries.map(([id, text]) => (
          <View key={id} style={{ paddingHorizontal: spacing.lg, paddingVertical: 6 }}>
            <Markdown text={text} />
          </View>
        ))}
      </View>
    );
  }
  return <AnswerDots />;
}

/** Details of what My Agent does now: step, tool, model and other work, with Stop. */
function AgentDetailsSheet({
  visible,
  onClose,
  activity,
  working,
}: {
  visible: boolean;
  onClose: () => void;
  activity: Activity[];
  working: boolean;
}) {
  const { colors } = useTheme();
  const { stopWork } = useApp();
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await stopWork();
    } finally {
      setStopping(false);
    }
  };
  return (
    <Sheet visible={visible} onClose={onClose} title="Running now">
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.md, paddingBottom: spacing.md }}>
        {activity.length === 0 ? (
          <Secondary>{working ? 'My Agent is working on a reply.' : 'My Agent is not working in this chat now.'}</Secondary>
        ) : (
          activity.map((item: Activity, index) => (
            <View key={`${item.turnId}-${index}`} style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
              <Ring state="working" size={20} decorative />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                  {item.step || item.title || (item.doing === 'model' ? 'Writing a reply' : 'Working')}
                </Text>
                {item.title && item.step ? (
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{item.title}</Text>
                ) : null}
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  {[item.site, item.tool, item.model, item.doing === 'model' ? 'Thinking' : item.doing === 'tool' ? 'Using a tool' : 'Queued']
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
            </View>
          ))
        )}
        {working ? (
          <Button label="Stop" variant="outline" loading={stopping} onPress={() => void stop()} />
        ) : null}
      </View>
    </Sheet>
  );
}

function NewChatEmpty({ bottomPad = 0, markState = 'done' }: { bottomPad?: number; markState?: MarkState }) {
  const { colors } = useTheme();
  const { sendText } = useApp();
  return (
    <View
      style={{
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: spacing.lg,
        paddingTop: CHAT_HEADER_HEIGHT,
        paddingBottom: bottomPad + spacing.xl,
        gap: spacing.xl,
      }}
    >
      <LivingMark size={96} state={markState} decorative />
      <Text style={{ ...typeScale.greeting, color: colors.ink, fontFamily: fonts.title, textAlign: 'center' }}>
        {NEW_CHAT_EMPTY_LINE}
      </Text>
      <Button
        label={SUGGESTION_HELLO}
        variant="ghost"
        fullWidth={false}
        onPress={() => void sendText({ text: SUGGESTION_HELLO })}
        accessibilityHint="Sends this exact message to My Agent"
      />
    </View>
  );
}

function EmptyGreeting({ title, bottomPad = 0 }: { title?: string; bottomPad?: number }) {
  const { colors, reduceMotion } = useTheme();
  const { api, refreshTick, sendText } = useApp();
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const keyboardOpen = useKeyboardVisible();
  const [boxHeight, setBoxHeight] = useState(0);
  const [connected, setConnected] = useState<OrbitApp[]>([]);
  const isBot = Boolean(title);

  // Only really connected apps sit on the orbit. Never invent apps.
  useEffect(() => {
    if (isBot) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const list = await api.getApps();
        if (cancelled) return;
        const apps = (list ?? [])
          .filter((connection) => connection.status === 'connected')
          .slice(0, 5)
          .map((connection) => ({ name: connection.name || connection.slug, logoUrl: connection.logoUrl }));
        setConnected((current) =>
          current.length === apps.length &&
          current.every((app, index) => app.name === apps[index]?.name && app.logoUrl === apps[index]?.logoUrl)
            ? current
            : apps,
        );
      } catch {
        if (!cancelled) setConnected((current) => (current.length === 0 ? current : []));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, isBot, refreshTick]);

  // The orbit shrinks on small screens and at a large font scale, and leaves
  // when the keyboard is open or there is not enough room above the greeting.
  // An orbit at scale 1 is 380 dp of circles plus a 46 dp logo disc (426 dp).
  const reserve = Math.round((isBot ? 180 : 290) * fontScale);
  const room = boxHeight - reserve;
  const widthFactor = Math.min(1, Math.max(0.55, windowWidth / 392));
  const fontFactor = fontScale >= 1.3 ? 0.62 : fontScale >= 1.15 ? 0.82 : 1;
  const heightFactor = room > 0 ? Math.min(1, room / 426) : 0;
  const orbitScale = Math.min(widthFactor * fontFactor, heightFactor);
  const showOrbit = boxHeight > 0 && !keyboardOpen && room >= 130 && orbitScale >= 0.5;
  const orbitLabel = connected.length
    ? `Connected apps: ${connected.map((app) => app.name).join(', ')}`
    : 'My Agent';
  // The empty main chat looks like the new chat: the same quiet line.
  const greeting = title ? `Hello.\nMessage ${ownerName(title, 60)}.` : NEW_CHAT_EMPTY_LINE;

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ flexGrow: 1, paddingTop: CHAT_HEADER_HEIGHT, paddingBottom: bottomPad + spacing.md }}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      onLayout={(event) => setBoxHeight(event.nativeEvent.layout.height)}
    >
      {showOrbit ? (
        <View style={{ flex: 1, alignItems: 'stretch', justifyContent: 'center' }}>
          <Orbit
            scale={orbitScale}
            apps={isBot ? [] : connected}
            animate={!reduceMotion}
            label={orbitLabel}
            character={!isBot}
          />
        </View>
      ) : (
        <View style={{ flex: 1 }} />
      )}
      <Text
        style={{
          ...typeScale.greeting,
          color: colors.ink,
          fontFamily: fonts.title,
          paddingHorizontal: spacing.lg,
        }}
      >
        {greeting}
      </Text>
      <View style={{ alignItems: 'center', paddingHorizontal: spacing.lg, marginTop: spacing.md }}>
        <Button
          label={SUGGESTION_HELLO}
          variant="ghost"
          fullWidth={false}
          onPress={() => void sendText({ text: SUGGESTION_HELLO })}
          accessibilityHint="Sends this exact message to My Agent"
        />
      </View>
    </ScrollView>
  );
}

function ChatContent() {
  const {
    chat,
    busy,
    appState,
    online,
    refreshNow,
    loadOlder,
    setReplyTo,
    setDraft,
    composerFill,
    activeBotId,
    bots,
    mediaJobs,
    setChatOnScreen,
    openChat,
    api,
    refreshTick,
    serverUrl,
    knownApps,
    myApps,
    myAppsListLoadedAt,
    refreshMyAppsIndex,
    composingChat,
    composingOutgoing,
    hiddenGreetingBots,
  } = useApp();
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [ideas, setIdeas] = useState<ScheduleIdea[]>([]);
  const [modelSignal, setModelSignal] = useState(0);
  const listRef = useRef<FlatList<ChatRow>>(null);
  const scrollState = useRef(initialChatScroll);
  // Offset of the inverted list: 0 is the last line (TASK-19D 3).
  const offsetRef = useRef(0);
  const answerHeight = useRef(0);
  const previousBottomHeight = useRef(0);
  const dragging = useRef(false);
  // Real measured height of the message field area (field plus bar), used as the list's end padding.
  const [bottomHeight, setBottomHeight] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const [cycle] = useState(() => deviceHourCycle());
  const [follow, setFollow] = useState(true);
  const [newBelow, setNewBelow] = useState(0);
  const [entranceKey, setEntranceKey] = useState<string | null>(null);
  const entranceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(
    () => () => {
      if (entranceTimer.current) clearTimeout(entranceTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!online) return undefined;
    let cancelled = false;
    void api
      .getModels()
      .then((answer) => {
        if (!cancelled) setModels(answer);
      })
      .catch(() => undefined);
    void api
      .getScheduleIdeas()
      .then((answer) => {
        if (!cancelled) setIdeas(Array.isArray(answer?.ideas) ? answer.ideas : []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, online, refreshTick]);

  // The list is inverted: offset 0 is always the last line, so opening just
  // goes to offset 0 at once — no retries and no timers (TASK-19D 3).
  const reopenAtEnd = useCallback(() => {
    const plan = planChatOpen();
    scrollState.current = plan.state;
    offsetRef.current = plan.offset;
    setFollow(true);
    setNewBelow(0);
    listRef.current?.scrollToOffset({ offset: plan.offset, animated: plan.animated });
    return () => undefined;
  }, []);

  // "Seen in app" only while this chat is open on the screen and the app is in front.
  // Coming back to Chat from another place puts the list at its end again.
  useFocusEffect(
    useCallback(() => {
      setChatOnScreen(true);
      const cancel = reopenAtEnd();
      return () => {
        cancel();
        setChatOnScreen(false);
      };
    }, [setChatOnScreen, reopenAtEnd]),
  );

  const params = useLocalSearchParams<{ messageId?: string; botId?: string }>();
  const [jump, setJump] = useState<{ chatKey: string; messageId: string; messages: Message[] } | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const messageId = typeof params.messageId === 'string' && params.messageId ? params.messageId : '';
    const botParam = typeof params.botId === 'string' && params.botId ? params.botId : null;
    if (!messageId) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        if (botParam) await openChat(botParam);
        const around = await api.getMessagesAround(messageId, botParam ? { botId: botParam } : {});
        if (cancelled) return;
        setJump({ chatKey: botParam ?? 'main', messageId, messages: around });
        setHighlightId(messageId);
        if (highlightTimer.current) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => setHighlightId(null), 2500);
      } catch (error) {
        if (!cancelled) alert('Could not open the message', error instanceof Error ? error.message : 'Try again.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [params.messageId, params.botId, api, openChat]);

  // Opening another chat (or a new chat) ends at its last line again, even after the owner scrolled up before.
  const chatIdentity = `${composingChat ? 'new' : activeBotId ?? 'main'}:${chat.threadId}`;
  const jumpActive = Boolean(jump && jump.chatKey === (activeBotId ?? 'main'));
  useLayoutEffect(() => {
    if (jumpActive) {
      scrollState.current = { follow: false };
      setFollow(false);
      setNewBelow(0);
      return undefined;
    }
    scrollState.current = chatScrollReducer(scrollState.current, { type: 'open' }).state;
    return reopenAtEnd();
  }, [chatIdentity, reopenAtEnd, jumpActive]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const { colors, reduceMotion } = useTheme();
  const lastFill = useRef(0);
  // Ideas and "Ask in chat" fill the composer. They never send.
  useEffect(() => {
    if (composerFill && composerFill.nonce !== lastFill.current) {
      lastFill.current = composerFill.nonce;
      setReplyTo(null);
      setDraft(composerFill.text);
    }
  }, [composerFill, setDraft, setReplyTo]);

  const chatMessages = useMemo(
    () => visibleChatMessages(allMessages(chat), { botId: activeBotId, hiddenGreetingBots }),
    [chat.earlierMessages, chat.stateMessages, activeBotId, hiddenGreetingBots],
  );
  const messages = jumpActive && jump ? jump.messages : chatMessages;
  const jumpRetried = useRef(false);
  const answerItems = useMemo(() => {
    const answers: Array<{ id: string; text: string; answerAt: string; ownerAt: string | null }> = [];
    if (composingChat) return answers;
    let previousOwner: Message | null = null;
    for (const message of messages) {
      if (message.role === 'user') {
        previousOwner = message;
        continue;
      }
      const answerText = message.displayText || message.text || '';
      if (!answerText) continue;
      answers.push({
        id: message.id,
        text: answerText,
        answerAt: message.createdAt,
        ownerAt: previousOwner?.createdAt ?? null,
      });
    }
    return answers;
  }, [messages, composingChat]);

  // A linked app missing from a list loaded after the answer is checked once
  // more before the card may say it was deleted (TASK-18F 3).
  const [missingVersion, setMissingVersion] = useState(0);
  const missingCheckedRef = useRef<Record<string, number>>({});
  useEffect(() => {
    if (composingChat || myAppsListLoadedAt === null) return;
    let needLoad = false;
    for (const answer of answerItems) {
      const answerAt = Date.parse(answer.answerAt);
      if (!Number.isFinite(answerAt) || myAppsListLoadedAt <= answerAt) continue;
      for (const link of extractAnswerAppLinks(answer.text, serverUrl).links) {
        if (myApps.some((app) => app.id === link.id)) continue;
        const key = `${answer.id}:${link.id}`;
        if (missingCheckedRef.current[key] === undefined) {
          missingCheckedRef.current[key] = myAppsListLoadedAt;
          needLoad = true;
        }
      }
    }
    if (needLoad) {
      setMissingVersion((value) => value + 1);
      void refreshMyAppsIndex();
    }
  }, [answerItems, composingChat, myApps, myAppsListLoadedAt, refreshMyAppsIndex, serverUrl]);

  const cardsByMessage = useMemo(() => {
    void missingVersion;
    const map = new Map<string, AppCard[]>();
    if (composingChat) return map;
    const turns = appState?.turns ?? [];
    const planned = planAppCardsForAnswers({
      answers: answerItems,
      apps: myApps,
      otherChatWorking: (answer) =>
        otherChatWorkingBetween({
          turns,
          botId: activeBotId,
          from: answer.ownerAt ?? answer.answerAt,
          to: answer.answerAt,
        }),
      serverUrl,
    });
    for (const answer of answerItems) {
      const raw = planned.get(answer.id) ?? [];
      if (!raw.length) continue;
      const answerAt = Date.parse(answer.answerAt);
      const resolved = raw.map((card) => {
        const live = myApps.find((app) => app.id === card.appId);
        const known = knownApps[card.appId];
        if (live) return card.deleted ? { ...card, deleted: false } : card;
        const status = linkedAppStatus({
          present: false,
          listLoadedAt: myAppsListLoadedAt,
          answerAt,
          seenMissingAt: missingCheckedRef.current[`${answer.id}:${card.appId}`] ?? null,
        });
        const merged = known
          ? { ...card, name: known.name || card.name, icon: known.icon || card.icon, description: known.description || card.description }
          : card;
        return { ...merged, deleted: status === 'deleted' };
      });
      map.set(answer.id, resolved);
    }
    return map;
  }, [
    answerItems,
    composingChat,
    appState?.turns,
    activeBotId,
    myApps,
    knownApps,
    myAppsListLoadedAt,
    missingVersion,
    serverUrl,
  ]);
  const outgoing = useMemo(() => (composingChat ? [] : visibleOutgoing(chat)), [chat, composingChat]);
  const baseRows = useMemo<ChatRow[]>(() => {
    if (composingChat) {
      return composingOutgoing
        ? [
            {
              kind: 'outgoing' as const,
              key: `o:${composingOutgoing.clientMessageId}`,
              item: composingOutgoing,
            },
          ]
        : [];
    }
    const result: ChatRow[] = messages.map((message) => ({
      kind: 'message' as const,
      key: `m:${message.id}`,
      message,
      at: message.createdAt,
    }));
    // Every made picture and video belongs to one chat only: the one that asked for it.
    const jobs = jobsForActiveChat({
      jobs: mediaJobs ?? [],
      activeBotId,
      activeMessages: messages,
      allChats: [
        {
          botId: null,
          messages: activeBotId === null ? messages : (appState?.messages ?? []),
        },
        ...bots.map((bot) => ({
          botId: bot.id,
          messages: activeBotId === bot.id ? messages : undefined,
          lastActivityAt: bot.lastMessage?.at ?? bot.updatedAt ?? null,
        })),
      ],
    });
    for (const plan of planJobCards(jobs, messages)) {
      if (plan.hidden) continue;
      result.push({ kind: 'job', key: `j:${plan.job.id}`, plan, at: plan.job.createdAt } as ChatRow & { at: string });
    }
    // Background jobs show one quiet card in the chat where they started.
    for (const task of appState?.tasks ?? []) {
      if (task.work !== 'background') continue;
      if ((task.botId ?? null) !== activeBotId) continue;
      result.push({ kind: 'bgjob', key: `bg:${task.id}`, task, at: task.createdAt } as ChatRow & { at: string });
    }
    for (const item of outgoing) {
      result.push({ kind: 'outgoing', key: `o:${item.clientMessageId}`, item, at: new Date(item.createdAt).toISOString() } as ChatRow & { at?: string });
    }
    result.sort((a, b) => {
      const at = Date.parse((a as ChatRow & { at?: string }).at ?? '');
      const bt = Date.parse((b as ChatRow & { at?: string }).at ?? '');
      if (!Number.isFinite(at) || !Number.isFinite(bt)) return 0;
      return at - bt;
    });
    return result;
  }, [messages, outgoing, activeBotId, mediaJobs, composingChat, composingOutgoing, appState?.tasks, appState?.messages, bots]);

  const rowTime = useCallback((row: ChatRow): string | null => {
    if (row.kind === 'message') return row.message.createdAt;
    if (row.kind === 'outgoing') return new Date(row.item.createdAt).toISOString();
    if (row.kind === 'job') return row.plan.job.createdAt;
    if (row.kind === 'bgjob') return row.task.createdAt;
    return null;
  }, []);

  // Time lines before the first message and after an hour or a new day (TASK-19A 3).
  const rows = useMemo<ChatRow[]>(() => {
    const times = chatTimeLines(
      baseRows.map((row) => ({ key: row.key, at: rowTime(row) })),
      now,
      cycle,
    );
    const result: ChatRow[] = [];
    for (const row of baseRows) {
      const label = times[row.key];
      if (label) result.push({ kind: 'time', key: `t:${row.key}`, label });
      result.push(row);
    }
    return result;
  }, [baseRows, now, cycle, rowTime]);

  // The inverted list: newest row first, so offset 0 is the last line (TASK-19D 3).
  const displayRows = useMemo<ChatRow[]>(() => invertedRows(rows), [rows]);
  const jumpRowIndex = useMemo(() => {
    if (!jumpActive || !jump) return -1;
    return displayRows.findIndex((row) => row.key === `m:${jump.messageId}`);
  }, [jumpActive, jump, displayRows]);
  useEffect(() => {
    if (jumpRowIndex < 0) return;
    jumpRetried.current = false;
    listRef.current?.scrollToIndex({ index: jumpRowIndex, viewPosition: 0.4, animated: false });
  }, [jumpRowIndex]);

  // Spacing and shared corners of messages of one side within 2 minutes.
  const groupMap = useMemo(() => {
    const plans = planChatGroups(
      baseRows.map((row) => ({
        key: row.key,
        role: row.kind === 'message' ? row.message.role : row.kind === 'outgoing' ? 'user' : 'other',
        at: rowTime(row),
      })),
    );
    return new Map(plans.map((plan) => [plan.key, plan]));
  }, [baseRows, rowTime]);

  const activeBot = activeBotId ? bots.find((bot) => bot.id === activeBotId) ?? null : null;
  const ringState = chatEntryRingState({ bot: activeBot, appState, chat, busy });

  const lastRowKey = baseRows[baseRows.length - 1]?.key ?? '';
  const previousRows = useRef<{ chatIdentity: string; lastKey: string } | null>(null);
  useEffect(() => {
    const previous = previousRows.current;
    previousRows.current = { chatIdentity, lastKey: lastRowKey };
    if (!previous) return undefined;
    const isNewMessageRow = lastRowKey.startsWith('m:') || lastRowKey.startsWith('o:');
    const changedInSameChat = previous.chatIdentity === chatIdentity && previous.lastKey !== lastRowKey;
    const newInSameChat = changedInSameChat && isNewMessageRow;
    // The owner's own sent message (text or voice) always goes to the last line,
    // even when the owner had scrolled up before sending (TASK-19C 2).
    const ownerSent = changedInSameChat && lastRowKey.startsWith('o:');
    if (newInSameChat) {
      // A new message rises and fades in, never on opening a chat or loading old messages.
      const entrance = messageEntrance({ isNew: true, opening: false, reduceMotion });
      if (entrance.animate) {
        setEntranceKey(lastRowKey);
        if (entranceTimer.current) clearTimeout(entranceTimer.current);
        entranceTimer.current = setTimeout(() => {
          setEntranceKey((current) => (current === lastRowKey ? null : current));
        }, RISE_MS + 320);
      }
      // Incoming messages while the owner reads above: count them, never pull the list down.
      if (!ownerSent && !scrollState.current.follow) setNewBelow((count) => count + 1);
    }
    if (ownerSent) {
      const sendPlan = planOwnerSend(reduceMotion);
      scrollState.current = sendPlan.state;
      offsetRef.current = sendPlan.offset;
      setFollow(true);
      setNewBelow(0);
      // The sent row is at offset 0 of the inverted list: one jump, no retries.
      listRef.current?.scrollToOffset({ offset: sendPlan.offset, animated: sendPlan.animated });
      return undefined;
    }
    const plan = planRowsScroll({
      chatChanged: previous.chatIdentity !== chatIdentity,
      lastRowChanged: isNewMessageRow && previous.lastKey !== lastRowKey,
      follow: scrollState.current.follow,
      reduceMotion,
      ownerSent,
    });
    if (!plan.scrollToEnd) return undefined;
    setNewBelow(0);
    offsetRef.current = CHAT_END_OFFSET;
    listRef.current?.scrollToOffset({ offset: CHAT_END_OFFSET, animated: plan.animated });
    return undefined;
  }, [chatIdentity, lastRowKey, reduceMotion]);

  // The measured lower area changes when the keyboard opens or closes. In the
  // inverted list that space sits at the offset-0 end: following stays at 0,
  // and an owner reading farther up keeps the same lines in view.
  useEffect(() => {
    const previous = previousBottomHeight.current;
    previousBottomHeight.current = bottomHeight;
    if (previous === bottomHeight) return;
    const next = offsetAfterGrowth(offsetRef.current, bottomHeight - previous, scrollState.current.follow);
    if (!scrollState.current.follow) {
      offsetRef.current = next;
      listRef.current?.scrollToOffset({ offset: next, animated: false });
    }
  }, [bottomHeight]);

  // An answer that streams in at the offset-0 end gets taller. While following,
  // offset 0 keeps the last line in view; when reading older messages the
  // offset moves by the growth so the same lines stay on screen.
  const onAnswerLayout = useCallback((event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    const previous = answerHeight.current;
    answerHeight.current = height;
    if (previous === 0 || height === previous) return;
    if (scrollState.current.follow) return;
    const next = offsetAfterGrowth(offsetRef.current, height - previous, false);
    offsetRef.current = next;
    listRef.current?.scrollToOffset({ offset: next, animated: false });
  }, []);

  const updateFromUserScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    // In the inverted list the scroll offset itself is the distance from the last line.
    const distanceFromBottom = distanceFromEndInverted(event.nativeEvent.contentOffset.y);
    offsetRef.current = distanceFromBottom;
    scrollState.current = chatScrollReducer(scrollState.current, {
      type: 'userScroll',
      distanceFromBottom,
    }).state;
    const atBottom = scrollState.current.follow;
    setFollow(atBottom);
    if (atBottom) setNewBelow(0);
  }, []);

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offsetRef.current = distanceFromEndInverted(event.nativeEvent.contentOffset.y);
      if (!dragging.current) return;
      updateFromUserScroll(event);
    },
    [updateFromUserScroll],
  );
  // Only the owner's own drag and its momentum change "follow". A programmatic
  // scroll (after sending, opening or a new message) never turns following off.
  const userMomentum = useRef(false);
  const onScrollBeginDrag = useCallback(() => {
    dragging.current = true;
    userMomentum.current = false;
  }, []);
  const onScrollEndDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      updateFromUserScroll(event);
      dragging.current = false;
      userMomentum.current = true;
    },
    [updateFromUserScroll],
  );
  const onMomentumScrollBegin = useCallback(() => {
    if (userMomentum.current) dragging.current = true;
  }, []);
  const onMomentumScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (dragging.current) updateFromUserScroll(event);
      dragging.current = false;
      userMomentum.current = false;
    },
    [updateFromUserScroll],
  );

  // Cards, pictures, tiles, text size and theme changes relayout the list.
  // Keep a chat at the bottom there unless the owner scrolled up.
  const onContentSizeChange = useCallback(() => {
    const result = chatScrollReducer(scrollState.current, { type: 'contentChange' });
    scrollState.current = result.state;
    if (result.scrollToEnd) {
      offsetRef.current = CHAT_END_OFFSET;
      listRef.current?.scrollToOffset({ offset: CHAT_END_OFFSET, animated: false });
    }
  }, []);

  const onReply = useCallback(
    (message: Message) => {
      setReplyTo(message.id);
    },
    [setReplyTo],
  );

  const renderItem = useCallback(
    ({ item }: { item: ChatRow }) =>
      item.kind === 'time' ? (
        <View style={{ paddingHorizontal: spacing.lg, marginTop: 16, alignItems: 'center' }}>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{item.label}</Text>
        </View>
      ) : item.kind === 'message' ? (
        <MessageItem
          message={item.message}
          onReply={onReply}
          appCards={cardsByMessage.get(item.message.id)}
          highlight={item.message.id === highlightId}
          bubbleLayout={groupMap.get(item.key)}
          entrance={item.key === entranceKey}
        />
      ) : item.kind === 'job' ? (
        <JobCard plan={item.plan} />
      ) : item.kind === 'bgjob' ? (
        <BackgroundJobCard task={item.task} />
      ) : (
        <OutgoingBubble item={item.item} entrance={item.key === entranceKey} />
      ),
    [onReply, cardsByMessage, highlightId, groupMap, entranceKey, colors.inkMuted],
  );

  const earlier = async () => {
    if (loadingOlder) return;
    setLoadingOlder(true);
    try {
      await loadOlder();
    } catch (error) {
      alert('Could not load earlier messages', error instanceof Error ? error.message : 'Try again.');
    } finally {
      setLoadingOlder(false);
    }
  };

  const showSkeleton = appState === null && online;
  const showOfflineEmpty = appState === null && !online;
  const modelGone = showChatModelGone({
    composingChat,
    modelGone: Boolean(activeBot && models && isChatModelGone(models, activeBot.model)),
  });
  const workingHere = isAgentWorking(chat);
  const pendingDecision = hasPendingDecision(messages, chat.decisions);
  const ownTurns = turnsForChat(chat.turns, activeBotId);
  const lastOwnTurn = ownTurns[ownTurns.length - 1];
  const lastTurnFailed = lastOwnTurn?.status === 'failed';
  const activityItems = activityForChat(chat.activity, activeBotId);
  const statusText = statusWords(activityItems, workingHere);
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <TabScreen
      title={composingChat ? 'New chat' : activeBot?.name ?? 'My Agent'}
      showChatSwitcher
      showNewChat
      ringState={ringState}
      models={models}
      modelSignal={modelSignal}
      statusText={statusText}
      onStatusPress={() => setDetailsOpen(true)}
    >
      <KeyboardAvoider>
        <View style={{ flex: 1 }}>
          {showSkeleton ? (
            <View accessible accessibilityLabel="Loading your chat" style={{ paddingTop: CHAT_HEADER_CONTENT_PADDING }}>
              <SkeletonRows rows={6} />
            </View>
          ) : showOfflineEmpty ? (
            <View style={{ flex: 1, justifyContent: 'center', paddingTop: CHAT_HEADER_HEIGHT }}>
              <ErrorState
                message="Nothing is saved from before yet. Check that My Agent is running on your PC, then tap Retry."
                onRetry={() => void refreshNow()}
                retryLabel="Retry"
              />
            </View>
          ) : rows.length === 0 ? (
            composingChat ? (
              <NewChatEmpty bottomPad={bottomHeight} markState={online ? ringState : 'offline'} />
            ) : (
              <EmptyGreeting title={activeBot?.name} bottomPad={bottomHeight} />
            )
          ) : (
            <>
            {jumpActive ? (
              <View style={{ paddingHorizontal: spacing.lg, paddingTop: CHAT_HEADER_HEIGHT, paddingBottom: spacing.xs }}>
                <Button
                  label="Back to the latest"
                  variant="outline"
                  fullWidth={false}
                  onPress={() => {
                    setJump(null);
                    scrollState.current = { follow: true };
                    offsetRef.current = CHAT_END_OFFSET;
                    setFollow(true);
                    setNewBelow(0);
                    listRef.current?.scrollToOffset({ offset: CHAT_END_OFFSET, animated: false });
                  }}
                />
              </View>
            ) : null}
            {/* Inverted list (TASK-19D 3): newest row first in the data, offset 0 is
                always the last line. The answer area sits in the header at the visual
                bottom; older messages load at the footer (visual top). */}
            <FlatList
              ref={listRef}
              inverted
              style={{ flex: 1 }}
              data={displayRows}
              onScrollToIndexFailed={(info) => {
                const list = listRef.current;
                if (!list) return;
                list.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
                if (jumpRetried.current) return;
                jumpRetried.current = true;
                requestAnimationFrame(() => {
                  listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.4, animated: false });
                });
              }}
              keyExtractor={(item) => item.key}
              renderItem={renderItem}
              initialNumToRender={16}
              maxToRenderPerBatch={12}
              windowSize={11}
              removeClippedSubviews
              keyboardShouldPersistTaps="handled"
              onScroll={onScroll}
              onScrollBeginDrag={onScrollBeginDrag}
              onScrollEndDrag={onScrollEndDrag}
              onMomentumScrollBegin={onMomentumScrollBegin}
              onMomentumScrollEnd={onMomentumScrollEnd}
              onContentSizeChange={onContentSizeChange}
              onLayout={() => {
                if (scrollState.current.follow) {
                  offsetRef.current = CHAT_END_OFFSET;
                  listRef.current?.scrollToOffset({ offset: CHAT_END_OFFSET, animated: false });
                }
              }}
              scrollEventThrottle={32}
              contentContainerStyle={{
                // Inverted: paddingTop is the visual bottom (above the message field).
                paddingTop: chatListEndPadding(bottomHeight),
                paddingBottom: CHAT_HEADER_CONTENT_PADDING,
              }}
              ListHeaderComponent={
                <View onLayout={onAnswerLayout}>
                  {!composingChat ? <SuggestionCard ideas={ideas} /> : null}
                  <AnswerArea
                    working={workingHere}
                    waitingForOwner={pendingDecision}
                    failed={lastTurnFailed && !workingHere}
                    lastAssistantText={(() => {
                      const last = messages[messages.length - 1];
                      if (!last || last.role !== 'assistant') return '';
                      return (last.displayText || last.text || '').trim();
                    })()}
                  />
                </View>
              }
              ListFooterComponent={
                !composingChat && chat.hasEarlierState ? (
                  <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>
                    <Button
                      label="Load earlier messages"
                      variant="ghost"
                      fullWidth={false}
                      loading={loadingOlder}
                      onPress={() => void earlier()}
                    />
                  </View>
                ) : undefined
              }
            />
            </>
          )}
          {newBelow > 0 ? (
            <View
              pointerEvents="box-none"
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: bottomHeight + spacing.md,
                alignItems: 'center',
                zIndex: 3,
              }}
            >
              <PressButton
                accessibilityRole="button"
                accessibilityLabel={`${newMessagesLabel(newBelow)}. Go to the latest.`}
                onPress={() => {
                  scrollState.current = { follow: true };
                  offsetRef.current = CHAT_END_OFFSET;
                  setFollow(true);
                  setNewBelow(0);
                  listRef.current?.scrollToOffset({ offset: CHAT_END_OFFSET, animated: !reduceMotion });
                }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 48,
                  paddingHorizontal: spacing.lg,
                  borderRadius: radii.pill,
                  borderWidth: hairline,
                  borderColor: colors.primary,
                  backgroundColor: colors.primary,
                  elevation: 6,
                }}
                pressedStyle={{ opacity: 0.85 }}
              >
                <ArrowDown size={18} color={colors.onPrimary} strokeWidth={2} />
                <Text style={{ ...typeScale.secondary, color: colors.onPrimary, fontFamily: fonts.semibold }}>
                  {newMessagesLabel(newBelow)}
                </Text>
              </PressButton>
            </View>
          ) : null}
          {/* The fade ends right above the measured message field, so the last lines stay readable with the keyboard open or closed (TASK-19T). */}
          <BottomFade height={chatBottomFadeHeight(bottomHeight)} solidHeight={bottomHeight} />
          <AgentDetailsSheet
            visible={detailsOpen}
            onClose={() => setDetailsOpen(false)}
            activity={activityItems}
            working={workingHere}
          />
          <View
            pointerEvents="box-none"
            onLayout={(event) => setBottomHeight(event.nativeEvent.layout.height)}
            style={{ position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 2 }}
          >
            {modelGone ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="This chat's model is gone. Choose another."
                onPress={() => {
                  if (activeBot) setModelSignal((value) => value + 1);
                  else router.navigate('/model');
                }}
                style={{
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.sm,
                  backgroundColor: colors.attentionSurface,
                  borderTopWidth: hairline,
                  borderColor: colors.line,
                }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.attention }}>
                  This chat&apos;s model is gone. Choose another.
                </Text>
              </Pressable>
            ) : null}
            <Composer />
          </View>
        </View>
      </KeyboardAvoider>
    </TabScreen>
  );
}

export default function ChatScreen() {
  return (
    <RequireSession>
      <ChatContent />
    </RequireSession>
  );
}
