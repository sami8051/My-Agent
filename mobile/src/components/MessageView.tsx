import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import {
  Check,
  ChevronRight,
  Copy,
  FileText,
  ImageOff,
  Pause,
  Play,
  Plus,
  Reply as ReplyIcon,
  Share2,
} from 'lucide-react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type { AnswerChoice, Artifact, Bot, Message } from '../api/types';
import { ApiError } from '../api/client';
import { directionStyle, isPersianText } from '../lib/direction';
import { alert } from '../lib/alert';
import { ownerName } from '../lib/bidi';
import { formatBytes, truncate } from '../lib/format';
import { isAudioFile } from '../lib/files';
import { artifactRouteParams } from '../lib/document-viewer';
import { audioClock, audioPosition, audioProgress, voiceToggleAction } from '../lib/voice-player';
import { markdownPlainText } from '../lib/markdown';
import { canAnswerApproval } from '../lib/payloads';
import {
  CHOICE_STATUS_TEXT,
  buildQuestionAnswer,
  isQuestionGoneError,
  questionState,
  usesInteractionSelect,
} from '../lib/interactions';
import {
  REACTIONS,
  REACTION_BADGE_EMOJI,
  REACTION_BADGE_OFFSET,
  REACTION_BADGE_RING,
  REACTION_BADGE_SIZE,
  canReplyToMessage,
  isPassCard,
  nextReaction,
  passTargetName,
  reactionName,
  sameReaction,
} from '../lib/message-actions';
import { splitMentions } from '../lib/text-extras';
import { planMessageMenu, softCutOpacities } from '../lib/message-menu';
import { SWIPE_REPLY_DP, isSwipeToReply, swipeStartsReply, swipeTranslate } from '../lib/swipe-reply';
import { isSidewaysTouch, noteSidewaysTouch } from '../lib/sideways-scroll';
import { parseSignInLink, resolveSignInLink, type SignInLink } from '../lib/signin';
import { askReasonText, trustCheckText } from '../lib/trust';
import {
  approvalAction,
  approvalChangeQuote,
  approvalOutcomeLine,
  approvalPreview,
  approvalQuietLine,
  foldText,
} from '../lib/approval-card';
import { isMorningBriefMessage } from '../lib/morning-brief';
import { BriefCard } from './BriefCard';
import { isBrowserHandoffMessage } from '../lib/browser.ts';
import { taskRingState, taskStatusLabel, turnRingState, type RingState } from '../lib/status';
import { ringLabels } from '../lib/status';
import { allMessages } from '../lib/chat-state';
import {
  collectChatPictures,
  isImageMime,
  pictureFromArtifact,
  type PictureContext,
  type PictureDescriptor,
} from '../lib/picture';
import { registerPictureRow } from '../lib/picture-row';
import { registerVideoRow } from '../lib/video-row';
import { isVideoFile, videoFromArtifact, videosFromMessage, type VideoContext, type VideoDescriptor } from '../lib/video';
import { ChatMedia, ChatMediaGrid } from './ChatMedia';
import { useKeyboardHeight } from './Keyboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Caption, MetaLine, openServerLink, Sheet } from './ui';
import { PressButton } from './PressButton';
import { Markdown } from './Markdown';
import { PresentationCard } from './PresentationCard';
import { Ring } from './Ring';
import { AppLogo } from './AppLogo';
import { AppCardView } from './AppCard';
import { extractAnswerAppLinks, type AppCard } from '../lib/app-cards';
import { feelHaptic } from '../lib/haptics';
import { RISE_DP, RISE_MS } from '../lib/feel';
import { userBubbleRadii } from '../lib/chat-groups';
import { deviceHourCycle, exactMessageTime } from '../lib/chat-time';

function tap() {
  feelHaptic('select');
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

function collectChatVideos(messages: Message[], context: VideoContext): VideoDescriptor[] {
  const result: VideoDescriptor[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    for (const video of videosFromMessage(message, context)) {
      if (seen.has(video.id)) continue;
      seen.add(video.id);
      result.push(video);
    }
  }
  return result;
}

/** Small voice message player: play/pause, length and position (TASK-19D 4). */
export function VoicePlayer({ artifact }: { artifact: Artifact }) {
  const { colors } = useTheme();
  const { makeImageSource } = useApp();
  const source = useMemo(() => makeImageSource(artifact.url), [artifact.url, makeImageSource]);
  const player = useAudioPlayer(source, { updateInterval: 250 });
  const status = useAudioPlayerStatus(player);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [artifact.url]);
  useEffect(() => {
    if (status.error) setFailed(true);
  }, [status.error]);
  const duration = Number.isFinite(status.duration) && status.duration > 0 ? status.duration : 0;
  const position = audioPosition(status.currentTime, duration);
  const progress = audioProgress(position, duration);
  const playing = status.playing;
  const action = voiceToggleAction({
    playing,
    currentTime: status.currentTime,
    duration: status.duration,
    didJustFinish: status.didJustFinish,
  });
  const toggle = useCallback(async () => {
    tap();
    try {
      if (action === 'pause') {
        player.pause();
        return;
      }
      if (action === 'restart') await player.seekTo(0);
      if (failed) {
        setFailed(false);
        player.replace(source);
      }
      player.play();
    } catch {
      setFailed(true);
    }
  }, [action, failed, player, source]);
  const percent = Math.round(progress * 100);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        alignSelf: 'flex-start',
        minWidth: 216,
        maxWidth: 260,
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        backgroundColor: colors.surface,
        paddingLeft: 4,
        paddingRight: spacing.md,
        minHeight: 52,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Pause voice message' : 'Play voice message'}
        accessibilityValue={{ text: `${audioClock(position)} of ${audioClock(duration)}` }}
        onPress={() => void toggle()}
        style={({ pressed }) => ({
          width: 48,
          height: 48,
          borderRadius: 24,
          backgroundColor: colors.primary,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: pressed ? 0.8 : 1,
        })}
      >
        {playing ? (
          <Pause size={20} color={colors.onPrimary} fill={colors.onPrimary} strokeWidth={1.75} />
        ) : (
          <Play size={20} color={colors.onPrimary} fill={colors.onPrimary} strokeWidth={1.75} />
        )}
      </Pressable>
      <View style={{ flex: 1, gap: 6, paddingVertical: spacing.sm }}>
        {failed ? (
          <Caption style={{ color: colors.error }}>This voice message could not be played.</Caption>
        ) : (
          <>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{ height: 4, borderRadius: 2, backgroundColor: colors.line, overflow: 'hidden' }}
            >
              <View style={{ width: `${percent}%`, height: 4, borderRadius: 2, backgroundColor: colors.accent }} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={{ ...typeScale.caption, color: colors.ink, fontVariant: ['tabular-nums'] }}>
                {audioClock(position)}
              </Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted, fontVariant: ['tabular-nums'] }}>
                {audioClock(duration)}
              </Text>
            </View>
          </>
        )}
      </View>
    </View>
  );
}

function AttachmentView({ artifact }: { artifact: Artifact }) {
  const { colors } = useTheme();
  const { shareArtifact } = useApp();
  if (isAudioFile(artifact.mimeType, artifact.name)) {
    return <VoicePlayer artifact={artifact} />;
  }
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        backgroundColor: colors.surface,
        paddingLeft: spacing.md,
        minHeight: 52,
      }}
    >
      <FileText size={22} color={colors.inkMuted} strokeWidth={1.75} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open file ${artifact.name}`}
        onPress={() => {
          router.push(artifactRouteParams(artifact));
        }}
        style={{ flex: 1, paddingVertical: spacing.sm }}
      >
        <Text numberOfLines={1} style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
          {artifact.name}
        </Text>
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{formatBytes(artifact.size)}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Share ${artifact.name}`}
        onPress={() => {
          void shareArtifact(artifact).catch((error: Error) => alert('Could not share the file', error.message));
        }}
        style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
      >
        <Share2 size={22} color={colors.accent} strokeWidth={1.75} />
      </Pressable>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Approval card
// ---------------------------------------------------------------------------

// Compact pill/rounded action for the single-row approval bar (TASK-18-POLISH 1).
function ApprovalButton({
  label,
  tone,
  grow = false,
  onPress,
  accessibilityHint,
}: {
  label: string;
  tone: 'primary' | 'warning' | 'outline' | 'ghost';
  grow?: boolean;
  onPress: () => void;
  accessibilityHint?: string;
}) {
  const { colors } = useTheme();
  const palette =
    tone === 'warning'
      ? { bg: colors.error, fg: colors.onPrimary, border: colors.error }
      : tone === 'primary'
        ? { bg: colors.primary, fg: colors.onPrimary, border: colors.primary }
        : tone === 'outline'
          ? { bg: 'transparent', fg: colors.ink, border: colors.line }
          : { bg: 'transparent', fg: colors.accent, border: 'transparent' };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => ({
        ...(grow ? { flex: 1 } : null),
        minHeight: 38,
        paddingHorizontal: tone === 'ghost' ? 8 : 12,
        borderRadius: 10,
        borderWidth: hairline,
        borderColor: palette.border,
        backgroundColor: palette.bg,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <Text
        numberOfLines={1}
        style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.semibold, color: palette.fg }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function ApprovalCard({ message }: { message: Message }) {
  const { colors } = useTheme();
  const { chat, approve, retryMessage, removeOutgoing, fillComposer, refreshNow } = useApp();
  const approval = message.approval!;
  const decision = chat.decisions[message.id];
  const legacyLocked = chat.lockedDecisions[message.id];
  const answerable = canAnswerApproval(message) && !decision && !legacyLocked;
  const failed = decision?.status === 'failed' ? decision : null;
  const action = approvalAction(approval);
  const preview = approvalPreview(approval);
  const body = preview.body ? foldText(preview.body) : null;
  const [showAll, setShowAll] = useState(false);
  const [reopened, setReopened] = useState(false);
  const decidedApproved =
    legacyLocked === 'approved' ||
    (decision?.status === 'accepted' && decision.decision === 'approved') ||
    approval.state === 'done' ||
    approval.state === 'working';
  const decidedDeclined =
    legacyLocked === 'declined' || (decision?.status === 'accepted' && decision.decision === 'declined') || approval.state === 'declined';
  const decisionAt = (decision as { at?: string } | undefined)?.at;
  const resultDate = decisionAt && !Number.isNaN(Date.parse(decisionAt)) ? new Date(decisionAt) : new Date(message.createdAt || Date.now());
  const resultLine = decidedApproved
    ? approvalOutcomeLine(approval, true, resultDate)
    : decidedDeclined
      ? approvalOutcomeLine(approval, false, resultDate)
      : null;
  const staysOpen = Boolean(failed) || approval.state === 'uncertain' || approval.state === 'expired';
  const collapsed = Boolean(resultLine) && !reopened && !staysOpen && approval.state !== 'working';
  const sending =
    decision?.status === 'sending' ? (decision.decision === 'approved' ? 'Sending approval…' : 'Sending decline…') : null;

  if (collapsed && resultLine) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${resultLine}. Opens the approval again.`}
        onPress={() => setReopened(true)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          minHeight: 40,
          backgroundColor: colors.surface,
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          paddingHorizontal: spacing.md,
        }}
      >
        {approval.app ? <AppLogo name={approval.app} slug={approval.slug} size={18} /> : null}
        <Text style={{ ...typeScale.caption, color: colors.inkMuted, flex: 1 }}>
          {resultLine}
          {approval.app ? ` · ${approval.app}` : ''}
        </Text>
      </Pressable>
    );
  }

  return (
    <View
      style={{
        backgroundColor: colors.surface,
        borderWidth: hairline,
        borderColor: colors.line,
        borderLeftWidth: 3,
        borderLeftColor: colors.attention,
        borderRadius: radii.card,
        padding: 10,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {approval.app ? <AppLogo name={approval.app} slug={approval.slug} size={18} /> : null}
        <Text
          numberOfLines={2}
          style={{ ...typeScale.secondaryMedium, fontFamily: fonts.semibold, color: colors.ink, flex: 1 }}
        >
          {approval.title}
        </Text>
        <View
          style={{
            backgroundColor: colors.attentionSurface,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: radii.pill,
          }}
        >
          <Text style={{ ...typeScale.caption, fontSize: 11, lineHeight: 14, color: colors.attention }}>
            {answerable ? 'Needs you' : approval.state === 'expired' ? 'Expired' : approval.state === 'uncertain' ? 'Not sure it worked' : sending ?? 'Approval'}
          </Text>
        </View>
      </View>
      {preview.head.length ? (
        <View>
          {preview.head.map((field, index) => (
            <View
              key={index}
              style={{
                flexDirection: 'row',
                gap: spacing.sm,
                paddingVertical: 2,
                borderTopWidth: index === 0 ? 0 : hairline,
                borderColor: colors.line,
              }}
            >
              <Text style={{ ...typeScale.secondary, fontSize: 13, lineHeight: 18, color: colors.attention, width: 76 }}>
                {field.label}
              </Text>
              <Text selectable style={{ ...typeScale.secondary, fontSize: 13, lineHeight: 18, color: colors.ink, flex: 1 }}>
                {field.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {approval.cardQuestion ? (
        <Text style={{ ...typeScale.secondary, color: colors.ink }}>{approval.cardQuestion}</Text>
      ) : null}
      {body ? (
        <View style={{ backgroundColor: colors.background, borderRadius: radii.card, padding: spacing.sm, gap: 2 }}>
          <Text selectable style={{ ...typeScale.secondary, fontSize: 13, lineHeight: 18, color: colors.ink }}>
            {showAll || !body.canFold ? preview.body : body.text}
          </Text>
          {body.canFold && !showAll ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Show all, ${body.hidden} more lines`}
              onPress={() => setShowAll(true)}
              style={{ minHeight: 36, justifyContent: 'center', alignSelf: 'flex-start' }}
            >
              <Text style={{ ...typeScale.secondaryMedium, color: colors.accent }}>Show all</Text>
            </Pressable>
          ) : null}
          {approval.bodyCut ? (
            <Text style={{ ...typeScale.caption, color: colors.attention }}>
              Only the beginning is shown. Ask My Agent for the full text before you decide.
            </Text>
          ) : null}
        </View>
      ) : null}
      {approval.reason || approval.trustCheck || approval.failure || (!failed && approval.state !== 'uncertain' && approval.state !== 'working') ? (
        <View style={{ gap: 2 }}>
          {approval.reason ? (
            <Text style={{ ...typeScale.caption, color: colors.attention }}>
              {askReasonText(approval.reason)}
              {approval.trustCheck ? ` ${trustCheckText(approval.trustCheck)}.` : ''}
            </Text>
          ) : approval.trustCheck ? (
            <Text style={{ ...typeScale.caption, color: colors.attention }}>
              {trustCheckText(approval.trustCheck)}.
            </Text>
          ) : null}
          {approval.failure ? (
            <Text style={{ ...typeScale.caption, color: colors.error }}>{approval.failure}</Text>
          ) : null}
          {!failed && approval.state !== 'uncertain' && approval.state !== 'working' ? (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{approvalQuietLine(approval)}</Text>
          ) : null}
        </View>
      ) : null}
      {answerable ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <ApprovalButton
            label={action.label}
            tone={action.warning ? 'warning' : 'primary'}
            grow
            onPress={() => {
              feelHaptic('start');
              approve(message, true);
            }}
          />
          <ApprovalButton
            label="Don't"
            tone="outline"
            onPress={() => {
              feelHaptic('decline');
              approve(message, false);
            }}
          />
          <ApprovalButton
            label="Change…"
            tone="ghost"
            accessibilityHint="Quotes this card in the message field. It approves nothing."
            onPress={() => fillComposer(approvalChangeQuote(approval))}
          />
        </View>
      ) : null}
      {failed ? (
        <View accessibilityRole="alert" style={{ gap: spacing.sm }}>
          <Text style={{ ...typeScale.caption, color: colors.error }}>
            Not sent: {failed.error || 'Try again.'}
          </Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Button
              label="Retry"
              variant="outline"
              fullWidth={false}
              onPress={() => void retryMessage(failed.clientMessageId)}
              style={{ borderColor: colors.error }}
            />
            <Button
              label="Remove"
              variant="ghost"
              fullWidth={false}
              onPress={() => removeOutgoing(failed.clientMessageId)}
            />
          </View>
        </View>
      ) : approval.state === 'uncertain' ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Button label="Retry" variant="outline" fullWidth={false} onPress={() => void refreshNow()} />
        </View>
      ) : sending || approval.state === 'working' ? (
        <Text style={{ ...typeScale.caption, color: colors.attention }} accessibilityLiveRegion="polite">
          {sending ?? 'Approved. Working on it.'}
        </Text>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Question card with choices
// ---------------------------------------------------------------------------

function ChoiceRow({
  option,
  selected,
  onPress,
  disabled,
  multiple,
}: {
  option: AnswerChoice;
  selected: boolean;
  onPress: () => void;
  disabled: boolean;
  multiple: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole={multiple ? 'checkbox' : 'radio'}
      accessibilityLabel={`${option.label}${option.description ? `. ${option.description}` : ''}`}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        minHeight: 48,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        borderRadius: radii.card,
        borderWidth: hairline,
        borderColor: selected ? colors.primary : colors.line,
        backgroundColor: selected ? colors.surfaceSage : colors.surface,
        opacity: disabled && !selected ? 0.6 : pressed ? 0.8 : 1,
      })}
    >
      <View
        style={{
          width: 20,
          height: 20,
          borderRadius: multiple ? 4 : 10,
          borderWidth: 1.5,
          borderColor: selected ? colors.primary : colors.inkMuted,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {selected ? <Check size={14} color={colors.primary} strokeWidth={1.75} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ ...typeScale.message, color: colors.ink }}>{option.label}</Text>
        {option.description ? (
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{option.description}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function QuestionCard({ message }: { message: Message }) {
  const { colors } = useTheme();
  const { chat, answerQuestion, retryMessage, removeOutgoing, api, refreshNow } = useApp();
  const choices = message.answerChoices!;
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState('');
  const [gone, setGone] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decision = chat.decisions[message.id];
  const legacyLocked = chat.lockedDecisions[message.id];
  const state = questionState({ message, decision, legacyLocked, dismissed: dismissed || gone, now: Date.now() });
  const failed = decision?.status === 'failed' ? decision : null;
  const answerable = state === 'open' && !busy;
  const chosenIds = useMemo(() => {
    if (message.choiceAnswer?.choiceIds?.length) return message.choiceAnswer.choiceIds;
    if (message.interaction?.selectedOptionIds?.length) return message.interaction.selectedOptionIds;
    if (decision?.decision === 'answered' || legacyLocked === 'answered') return selected;
    return [];
  }, [message.choiceAnswer, message.interaction, decision, legacyLocked, selected]);
  const statusLine =
    state === 'sending'
      ? 'Sending answer…'
      : state === 'answered'
        ? CHOICE_STATUS_TEXT.answered
        : state === 'answered_elsewhere'
          ? CHOICE_STATUS_TEXT.answered_elsewhere
          : state === 'expired'
            ? CHOICE_STATUS_TEXT.expired
            : state === 'dismissed'
              ? CHOICE_STATUS_TEXT.dismissed
              : null;
  const canDismiss = questionState({ message, decision, legacyLocked, dismissed: false, now: Date.now() }) === 'open' && !busy;

  const toggle = (id: string) => {
    tap();
    if (choices.multiple) {
      setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
    } else {
      setSelected([id]);
    }
  };

  const send = async () => {
    const hasCustom = custom.trim().length > 0;
    const built = buildQuestionAnswer({ options: choices.options, choiceIds: selected, customText: custom });
    if (!built || !answerable) return;
    tap();
    setError(null);
    if (usesInteractionSelect(message, hasCustom) && message.interaction) {
      setBusy(true);
      try {
        await api.selectInteraction(message.interaction.id, selected);
        void refreshNow();
      } catch (caught) {
        if (caught instanceof ApiError && isQuestionGoneError(caught)) setGone(true);
        else setError('No connection. Nothing was lost. Try again when My Agent is reachable.');
      } finally {
        setBusy(false);
      }
      return;
    }
    answerQuestion(message, selected, hasCustom ? custom : undefined);
    setCustom('');
  };

  const dismiss = async () => {
    if (!canDismiss) return;
    setBusy(true);
    setError(null);
    try {
      if (message.interaction?.id) await api.dismissInteraction(message.interaction.id);
      else await api.dismissQuestion(message.id);
      setDismissed(true);
      void refreshNow();
    } catch (caught) {
      if (caught instanceof ApiError && isQuestionGoneError(caught)) setGone(true);
      else setError('No connection. Nothing was lost. Try again when My Agent is reachable.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      style={{
        backgroundColor: colors.surface,
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        padding: spacing.md,
        gap: spacing.sm,
      }}
    >
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
        {answerable
          ? choices.multiple
            ? 'Choose one or more'
            : 'Choose one'
          : state === 'open'
            ? 'Question'
            : CHOICE_STATUS_TEXT[state as keyof typeof CHOICE_STATUS_TEXT] ?? 'Question'}
      </Text>
      <View style={{ gap: spacing.sm }}>
        {choices.options.map((option) => {
          const isSelected = selected.includes(option.id);
          const isAnsweredChoice = chosenIds.includes(option.id);
          return (
            <ChoiceRow
              key={option.id}
              option={option}
              selected={answerable ? isSelected : isAnsweredChoice}
              onPress={() => toggle(option.id)}
              disabled={!answerable}
              multiple={choices.multiple}
            />
          );
        })}
      </View>
      {answerable ? (
        <>
          <TextInput
            value={custom}
            onChangeText={setCustom}
            placeholder="Or type an answer"
            placeholderTextColor={colors.inkMuted}
            accessibilityLabel="Type an answer"
            multiline
            style={{
              ...typeScale.message,
              color: colors.ink,
              minHeight: 48,
              borderRadius: radii.input,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.background,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
            }}
          />
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Button
              label={
                selected.length
                  ? choices.multiple
                    ? `Send ${selected.length} choices`
                    : 'Send answer'
                  : 'Send answer'
              }
              disabled={!selected.length && !custom.trim()}
              loading={busy}
              onPress={() => void send()}
              style={{ flex: 1, minWidth: 130 }}
            />
            {canDismiss ? (
              <Button label="Dismiss" variant="outline" fullWidth={false} onPress={() => void dismiss()} />
            ) : null}
          </View>
        </>
      ) : failed ? (
        <View accessibilityRole="alert" style={{ gap: spacing.sm }}>
          <Text style={{ ...typeScale.caption, color: colors.error }}>
            Not sent: {failed.error || 'Try again.'}
          </Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Button
              label="Retry"
              variant="outline"
              fullWidth={false}
              onPress={() => void retryMessage(failed.clientMessageId)}
              style={{ borderColor: colors.error }}
            />
            <Button
              label="Remove"
              variant="ghost"
              fullWidth={false}
              onPress={() => removeOutgoing(failed.clientMessageId)}
            />
          </View>
        </View>
      ) : statusLine ? (
        <Text style={{ ...typeScale.caption, color: colors.accent }} accessibilityLiveRegion="polite">
          {statusLine}
        </Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

// Work card
// ---------------------------------------------------------------------------

function WorkCard({ message }: { message: Message }) {
  const { colors } = useTheme();
  const { appState, chat, busy } = useApp();
  const work = message.work!;
  const task = appState?.tasks?.find((entry) => entry.id === work.id);
  const turn = appState?.turns?.find((entry) => entry.id === (work.turnId ?? message.turnId));
  const progressRunning = chat.activity.some((item) => item.taskId === work.id);
  let state: RingState;
  if (task) state = taskRingState(task.status);
  else if (turn) state = turnRingState(turn.status);
  else state = progressRunning || busy ? 'working' : 'waiting';
  const label = task ? taskStatusLabel(task.status) : ringLabels[state];
  const stepsTotal = task?.steps?.length ?? 0;
  const stepsDone = task?.stepIndex ?? 0;
  return (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={`${ownerName(work.title, 40)}. ${label}. Open goal.`}
      onPress={() => {
        router.push({ pathname: '/goal/[id]', params: { id: work.id, kind: work.kind === 'schedule' ? 'schedule' : 'task' } });
      }}
      style={{
        backgroundColor: colors.surface,
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        padding: spacing.md,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        minHeight: 64,
      }}
      pressedStyle={{ opacity: 0.8 }}
    >
      <Ring state={state} size={26} label={`Status: ${label}`} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }} numberOfLines={1}>
          {work.title}
        </Text>
        <MetaLine
          numberOfLines={1}
          parts={[
            label,
            stepsTotal ? `Step ${Math.min(stepsDone + 1, stepsTotal)} of ${stepsTotal}` : null,
            task?.now && state === 'working' ? task.now : null,
          ]}
        />
      </View>
      <ChevronRight size={22} color={colors.inkMuted} strokeWidth={1.75} />
    </PressButton>
  );
}

// ---------------------------------------------------------------------------
// Reply quote
// ---------------------------------------------------------------------------

function ReplyQuote({ role, text }: { role: string; text: string }) {
  const { colors } = useTheme();
  const dir = directionStyle(text);
  return (
    <View
      style={{
        backgroundColor: colors.surfaceSage,
        borderRadius: radii.card,
        paddingHorizontal: spacing.sm,
        paddingVertical: 6,
        gap: 2,
      }}
    >
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
        {role === 'user' ? 'You' : 'My Agent'}
      </Text>
      <Text
        numberOfLines={2}
        style={{
          ...typeScale.secondary,
          color: colors.inkMuted,
          writingDirection: dir.writingDirection,
          textAlign: dir.textAlign,
        }}
      >
        {truncate(text, 160)}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Sign-in link card: a short label (optional) followed by one link, nothing else
// ---------------------------------------------------------------------------

function SignInCard({ link, serverUrl }: { link: SignInLink; serverUrl: string | null }) {
  const { colors } = useTheme();
  const resolvedUrl = resolveSignInLink(link.url, serverUrl);
  let host = resolvedUrl;
  try {
    host = new URL(resolvedUrl).host;
  } catch {
    // Keep the raw address when it cannot be parsed.
  }
  const labelDir = directionStyle(link.label);
  return (
    <View
      style={{
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        backgroundColor: colors.surface,
        padding: spacing.lg,
        gap: spacing.sm,
      }}
    >
      <Text
        style={{
          ...typeScale.message,
          color: colors.ink,
          fontFamily: isPersianText(link.label) ? fonts.persian : fonts.body,
          writingDirection: labelDir.writingDirection,
          textAlign: labelDir.textAlign,
        }}
      >
        {link.label}
      </Text>
      <Caption>{host}</Caption>
      <Button
        label="Open sign-in link"
        onPress={() => void openServerLink(resolvedUrl)}
        accessibilityHint="Opens the sign-in page in your browser"
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Message
// ---------------------------------------------------------------------------

function MentionText({
  text,
  bots,
  color,
  accent,
  fontFamily,
  direction,
}: {
  text: string;
  bots: Bot[];
  color: string;
  accent: string;
  fontFamily: string;
  direction: ReturnType<typeof directionStyle>;
}) {
  const parts = splitMentions(text, bots);
  return (
    <Text
      style={{
        ...typeScale.message,
        color,
        fontFamily,
        writingDirection: direction.writingDirection,
        textAlign: direction.textAlign,
      }}
    >
      {parts.map((part, index) => (
        <Text
          key={index}
          style={part.botId ? { color: accent, fontFamily: fonts.semibold } : undefined}
        >
          {part.text}
        </Text>
      ))}
    </Text>
  );
}

const EMOJI_MENU_MORE = ['😀', '😅', '😍', '🤔', '🔥', '👏', '🙌', '✅', '😎', '🤝'];

export const MessageItem = React.memo(function MessageItem({
  message,
  onReply,
  appCards,
  highlight = false,
  bubbleLayout,
  entrance = false,
}: {
  message: Message;
  onReply: (message: Message) => void;
  appCards?: AppCard[];
  highlight?: boolean;
  /** Spacing and shared corners from the chat grouping (TASK-19A 3). */
  bubbleLayout?: { gapBefore: number; tightPrev: boolean; tightNext: boolean };
  /** True for a new message in the chat already open: a short rise and fade. */
  entrance?: boolean;
}) {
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
  const { chat, serverUrl, bots, api, refreshNow, shareArtifact, appState, schedules } = useApp();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const isUser = message.role === 'user';
  const [actionsOpen, setActionsOpen] = useState(false);
  const [anchor, setAnchor] = useState({ top: windowHeight * 0.5, height: 80 });
  const messageRef = useRef<React.ComponentRef<typeof Pressable>>(null);
  const [emojiMore, setEmojiMore] = useState(false);
  const [selectOpen, setSelectOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const translateX = useRef(new Animated.Value(0)).current;
  const crossedRef = useRef(false);
  const origin = chat.activeBotId ? bots.find((bot) => bot.id === chat.activeBotId)?.name ?? 'Chat' : 'Chat';
  const pictureContext = useMemo<PictureContext>(
    () => ({
      baseUrl: serverUrl,
      origin,
      botId: chat.activeBotId ?? null,
      createdAt: message.createdAt,
    }),
    [serverUrl, origin, chat.activeBotId, message.createdAt],
  );
  const openChatPicture = useCallback(
    (tapped: PictureDescriptor) => {
      const pictures = collectChatPictures(allMessages(chat), pictureContext);
      if (!pictures.some((picture) => picture.id === tapped.id)) pictures.push(tapped);
      const row = registerPictureRow({ pictures, source: 'chat' });
      router.push({ pathname: '/image', params: { row: row.id, id: tapped.id } });
    },
    [chat, pictureContext],
  );
  const videoContext = useMemo<VideoContext>(
    () => ({
      baseUrl: serverUrl,
      origin,
      botId: chat.activeBotId ?? null,
      createdAt: message.createdAt,
    }),
    [serverUrl, origin, chat.activeBotId, message.createdAt],
  );
  const openVideo = useCallback(
    (tapped: VideoDescriptor) => {
      const videos = collectChatVideos(allMessages(chat), videoContext);
      if (!videos.some((video) => video.id === tapped.id)) videos.push(tapped);
      const row = registerVideoRow({ videos, source: 'chat' });
      router.push({ pathname: '/video', params: { row: row.id, id: tapped.id } });
    },
    [chat, videoContext],
  );
  const openVideoArtifact = useCallback(
    (artifact: Artifact) => {
      const videos = collectChatVideos(allMessages(chat), videoContext);
      let tapped = videos.find((video) => video.artifactId === artifact.id);
      if (!tapped && isVideoFile(artifact.mimeType, artifact.name)) {
        tapped = videoFromArtifact(artifact, videoContext) ?? undefined;
        if (tapped) videos.push(tapped);
      }
      if (!tapped) return;
      const row = registerVideoRow({ videos, source: 'chat' });
      router.push({ pathname: '/video', params: { row: row.id, id: tapped.id } });
    },
    [chat, videoContext],
  );
  const openImageArtifact = useCallback(
    (artifact: Artifact) => {
      const pictures = collectChatPictures(allMessages(chat), pictureContext);
      let tapped = pictures.find((picture) => picture.artifactId === artifact.id);
      if (!tapped) {
        tapped = pictureFromArtifact(artifact, pictureContext) ?? undefined;
        if (tapped) pictures.push(tapped);
      }
      if (!tapped) return;
      const row = registerPictureRow({ pictures, source: 'chat' });
      router.push({ pathname: '/image', params: { row: row.id, id: tapped.id } });
    },
    [chat, pictureContext],
  );
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const text = message.displayText || message.text;
  const spokenText = !isUser && text ? markdownPlainText(text) || text : text;
  const dir = directionStyle(text);
  const persian = isPersianText(text);
  const link =
    !isUser && !message.presentation && !message.approval && !message.answerChoices && !message.work && text
      ? parseSignInLink(text)
      : null;
  const hasInteractiveCard = Boolean(
    message.presentation || message.approval || message.answerChoices || message.work || message.attachments?.length || appCards?.length,
  );
  const shownText = !isUser && text ? extractAnswerAppLinks(text, serverUrl).cleanedText : text;
  const answerable = canReplyToMessage(message);
  const assistantReaction =
    message.reactions?.find((entry) => entry.actor === 'assistant')?.reaction ?? null;
  const ownReaction = message.reaction ?? message.reactions?.find((entry) => entry.actor === 'user')?.reaction ?? null;
  // The card in the chat that says it needs the owner for an open browser handoff (TASK-18C B4).
  const handoffInBrowser = !isUser && isBrowserHandoffMessage(appState?.turns ?? [], message.id);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const copy = useCallback(() => {
    if (!text) return;
    void Clipboard.setStringAsync(text).then(() => {
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    });
    setActionsOpen(false);
    feelHaptic('select');
  }, [text]);

  const reply = useCallback(() => {
    setActionsOpen(false);
    tap();
    onReply(message);
  }, [message, onReply]);

  const share = useCallback(() => {
    setActionsOpen(false);
    tap();
    void (async () => {
      try {
        if (text) await Share.share({ message: text });
        for (const artifact of message.attachments ?? []) {
          await shareArtifact(artifact);
        }
      } catch (error) {
        alert('Could not share', error instanceof Error ? error.message : 'Try again.');
      }
    })();
  }, [message.attachments, shareArtifact, text]);

  const react = useCallback(
    async (emoji: string) => {
      setActionsOpen(false);
      feelHaptic('reaction');
      try {
        const next = nextReaction(message.reaction ?? null, emoji);
        await api.reactToMessage(message.id, next);
        void refreshNow();
      } catch (error) {
        alert('Could not react', error instanceof Error ? error.message : 'Try again.');
      }
    },
    [api, message.id, message.reaction, refreshNow],
  );

  const sendTo = useCallback(async () => {
    setActionsOpen(false);
    setBusyAction('pass');
    try {
      const result = await api.passMessage(message.id);
      void refreshNow();
      alert(
        result.alreadySent ? 'Already sent' : 'Sent',
        result.alreadySent
          ? `This message was already sent to ${passTargetName(message, bots)}.`
          : `Sent to ${passTargetName(message, bots)}.`,
      );
    } catch (error) {
      alert('Could not send', error instanceof Error ? error.message : 'Try again.');
    } finally {
      setBusyAction(null);
    }
  }, [api, bots, message, refreshNow]);

  const openSelect = useCallback(() => {
    setActionsOpen(false);
    setSelectOpen(true);
  }, []);

  const onAccessibilityAction = useCallback(
    (event: { nativeEvent: { actionName: string } }) => {
      if (event.nativeEvent.actionName === 'reply') reply();
      else if (event.nativeEvent.actionName === 'copy') copy();
      else if (event.nativeEvent.actionName === 'share') share();
      else if (event.nativeEvent.actionName === 'select') openSelect();
    },
    [copy, openSelect, reply, share],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) =>
          !actionsOpen &&
          !selectOpen &&
          isSwipeToReply({ dx: gesture.dx, dy: gesture.dy, disabled: !answerable, sideways: isSidewaysTouch() }),
        onPanResponderMove: (_, gesture) => {
          if (!answerable) return;
          translateX.setValue(swipeTranslate(gesture.dx));
          if (!crossedRef.current && swipeStartsReply(gesture.dx)) {
            crossedRef.current = true;
            feelHaptic('select');
          }
          if (crossedRef.current && gesture.dx < SWIPE_REPLY_DP / 2) crossedRef.current = false;
        },
        onPanResponderRelease: (_, gesture) => {
          const started = swipeStartsReply(gesture.dx, !answerable);
          crossedRef.current = false;
          noteSidewaysTouch(false);
          Animated.spring(translateX, { toValue: 0, useNativeDriver: true, speed: 20, bounciness: 4 }).start();
          if (started) {
            feelHaptic('select');
            onReply(message);
          }
        },
        onPanResponderTerminate: () => {
          crossedRef.current = false;
          noteSidewaysTouch(false);
          Animated.spring(translateX, { toValue: 0, useNativeDriver: true }).start();
        },
      }),
    [actionsOpen, answerable, message, onReply, selectOpen, translateX],
  );

  const replyArrowOpacity = translateX.interpolate({
    inputRange: [0, SWIPE_REPLY_DP],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  const audioAttachments = (message.attachments ?? []).filter((artifact) =>
    isAudioFile(artifact.mimeType, artifact.name),
  );
  const nonAudioAttachments = (message.attachments ?? []).filter(
    (artifact) => !isAudioFile(artifact.mimeType, artifact.name),
  );
  const pictureAttachments = nonAudioAttachments
    .filter((artifact) => isImageMime(artifact.mimeType, artifact.name))
    .map((artifact) => pictureFromArtifact(artifact, pictureContext))
    .filter((picture): picture is NonNullable<typeof picture> => Boolean(picture));
  const videoAttachments = nonAudioAttachments
    .filter((artifact) => isVideoFile(artifact.mimeType, artifact.name))
    .map((artifact) => videoFromArtifact(artifact, videoContext))
    .filter((video): video is NonNullable<typeof video> => Boolean(video));
  const otherAttachments = nonAudioAttachments.filter(
    (artifact) => !isImageMime(artifact.mimeType, artifact.name) && !isVideoFile(artifact.mimeType, artifact.name),
  );
  const content = (
    <>
      {message.replyTo ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Reply to ${message.replyTo.role === 'user' ? 'yourself' : 'My Agent'}. Jump to the message.`}
          onPress={() =>
            router.push({ pathname: '/(tabs)', params: { messageId: message.replyTo!.id, botId: chat.activeBotId ?? '' } })
          }
        >
          <ReplyQuote role={message.replyTo.role} text={message.replyTo.text} />
        </Pressable>
      ) : null}
      {audioAttachments.length ? (
        <View style={{ gap: spacing.sm }}>
          {audioAttachments.map((artifact) => (
            <VoicePlayer key={artifact.id} artifact={artifact} />
          ))}
        </View>
      ) : null}
      {message.audioCaption ? (
        <Caption style={{ color: colors.inkMuted }}>{message.audioCaption}</Caption>
      ) : null}
      {text ? (
        isUser ? (
          <MentionText
            text={text}
            bots={bots}
            color={colors.ink}
            accent={colors.accent}
            fontFamily={persian ? fonts.persian : fonts.body}
            direction={dir}
          />
        ) : link ? (
          <SignInCard link={link} serverUrl={serverUrl} />
        ) : (
          shownText ? <Markdown text={shownText} pictureContext={pictureContext} onPicturePress={openChatPicture} /> : null
        )
      ) : null}
      {!isUser && appCards?.length ? (
        <View style={{ gap: spacing.sm }}>
          {appCards.map((card) => (
            <AppCardView key={card.appId} card={card} />
          ))}
        </View>
      ) : null}
      {pictureAttachments.length ? (
        <View style={{ marginTop: text ? spacing.sm : 0 }}>
          {pictureAttachments.length > 1 ? (
            <ChatMediaGrid
              pictures={pictureAttachments}
              onPress={(picture) => openChatPicture(picture)}
            />
          ) : (
            <ChatMedia
              item={{ kind: 'picture', picture: pictureAttachments[0]! }}
              onPress={() => openChatPicture(pictureAttachments[0]!)}
            />
          )}
        </View>
      ) : null}
      {videoAttachments.length ? (
        <View style={{ gap: spacing.sm, marginTop: text ? spacing.sm : 0 }}>
          {videoAttachments.map((video) => (
            <ChatMedia key={video.id} item={{ kind: 'video', video }} onPress={() => openVideo(video)} />
          ))}
        </View>
      ) : null}
      {otherAttachments.length ? (
        <View style={{ gap: spacing.sm, marginTop: text ? spacing.sm : 0 }}>
          {otherAttachments.map((artifact) => (
            <AttachmentView
              key={artifact.id}
              artifact={artifact}
            />
          ))}
        </View>
      ) : null}
      {(() => {
        const linkVideos = videosFromMessage(message, videoContext).filter(
          (video) => !(message.attachments ?? []).some((artifact) => artifact.id === video.artifactId || artifact.name === video.name),
        );
        if (!linkVideos.length) return null;
        return (
          <View style={{ gap: spacing.sm, marginTop: text ? spacing.sm : 0 }}>
            {linkVideos.map((video) => (
              <ChatMedia key={video.id} item={{ kind: 'video', video }} onPress={() => openVideo(video)} />
            ))}
          </View>
        );
      })()}
      {message.presentation ? <PresentationCard presentation={message.presentation} messageContext={pictureContext} /> : null}
      {message.role === 'assistant' && isMorningBriefMessage(message, schedules) ? <BriefCard message={message} /> : null}
      {message.approval ? <ApprovalCard message={message} /> : null}
      {message.answerChoices && message.answerChoices.options.length ? <QuestionCard message={message} /> : null}
      {message.work ? <WorkCard message={message} /> : null}
      {handoffInBrowser ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Needs you. My Agent needs you in the browser. Opens the agent's browser."
          onPress={() => router.push('/browser')}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            backgroundColor: colors.attentionSurface,
            borderWidth: hairline,
            borderColor: colors.attention,
            borderRadius: radii.card,
            padding: spacing.md,
            minHeight: 56,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <Ring state="needs_you" size={20} decorative />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.attention, fontFamily: fonts.semibold }}>
              Needs you
            </Text>
            <Text style={{ ...typeScale.secondary, color: colors.ink }}>
              My Agent needs you in the browser. Tap to open it.
            </Text>
          </View>
          <ChevronRight size={20} color={colors.attention} strokeWidth={1.75} />
        </Pressable>
      ) : null}
      {message.retryable && !isUser ? (
        <Caption>This reply did not finish. Send your message again or ask a follow-up.</Caption>
      ) : null}
      {ownReaction || (!isUser && assistantReaction) ? (
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', marginTop: 2 }}>
          {ownReaction ? (
            <Text
              accessibilityLabel={`Your reaction: ${reactionName(ownReaction)}`}
              style={{ fontSize: 15, lineHeight: 20 }}
            >
              {ownReaction}
            </Text>
          ) : null}
          {!isUser && assistantReaction ? (
            <Text
              accessibilityLabel={`My Agent reacted with ${reactionName(assistantReaction)}`}
              style={{ fontSize: 15, lineHeight: 20 }}
            >
              {assistantReaction}
            </Text>
          ) : null}
        </View>
      ) : null}
    </>
  );

  const exactTime = useMemo(
    () => exactMessageTime(message.createdAt, deviceHourCycle()),
    [message.createdAt],
  );
  const menuRows = [
    { label: 'Reply', Icon: ReplyIcon, onPress: reply },
    ...(text ? [{ label: copied ? 'Copied' : 'Copy', Icon: copied ? Check : Copy, onPress: copy }] : []),
    ...(text ? [{ label: 'Select', Icon: FileText, onPress: openSelect }] : []),
    { label: 'Share', Icon: Share2, onPress: share },
    ...(isPassCard(message)
      ? [{ label: `Send to ${passTargetName(message, bots)}`, Icon: ChevronRight, onPress: () => void sendTo() }]
      : []),
  ];
  const reactionsHeight = emojiMore ? 104 : 56;
  const menuPlan = planMessageMenu({
    messageTop: anchor.top,
    messageHeight: anchor.height,
    windowHeight,
    windowWidth,
    align: isUser ? 'right' : 'left',
    reactionsHeight,
    menuHeight: 8 + menuRows.length * 48 + (exactTime ? 30 : 0),
    keyboardHeight,
    margin: spacing.md,
    // The emoji bar and the menu stay below the status bar and the camera hole.
    safeTop: insets.top,
  });
  const corners = userBubbleRadii(
    bubbleLayout?.tightPrev ?? false,
    bubbleLayout?.tightNext ?? false,
    radii.bubble,
    radii.bubbleSmall,
  );
  const bubble = isUser ? (
    <View style={{ alignItems: 'flex-end', gap: 4 }}>
      <View
        style={{
          maxWidth: '84%',
          backgroundColor: colors.userBubble,
          borderTopLeftRadius: corners.topLeft,
          borderTopRightRadius: corners.topRight,
          borderBottomLeftRadius: corners.bottomLeft,
          borderBottomRightRadius: corners.bottomRight,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
          gap: spacing.sm,
        }}
      >
        {content}
        {assistantReaction ? (
          <View
            pointerEvents="none"
            accessible
            accessibilityLabel={`My Agent reacted with ${reactionName(assistantReaction)}`}
            style={{
              position: 'absolute',
              right: -REACTION_BADGE_OFFSET,
              bottom: -REACTION_BADGE_OFFSET,
              width: REACTION_BADGE_SIZE,
              height: REACTION_BADGE_SIZE,
              borderRadius: REACTION_BADGE_SIZE / 2,
              borderWidth: REACTION_BADGE_RING,
              borderColor: colors.background,
              backgroundColor: colors.surface,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ fontSize: REACTION_BADGE_EMOJI, lineHeight: REACTION_BADGE_EMOJI + 4 }}>
              {assistantReaction}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  ) : (
    <View style={{ gap: spacing.sm }}>{content}</View>
  );

  return (
    <Animated.View
      style={{
        paddingHorizontal: spacing.lg,
        marginTop: bubbleLayout?.gapBefore ?? 16,
        opacity: riseIn,
        transform: [
          { translateX },
          {
            translateY: riseIn.interpolate({ inputRange: [0, 1], outputRange: [RISE_DP, 0] }),
          },
        ],
        ...(highlight ? { backgroundColor: colors.surfaceSage } : {}),
      }}
      {...panResponder.panHandlers}
    >
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 8,
          top: 18,
          opacity: replyArrowOpacity,
          width: 28,
          height: 28,
          borderRadius: 14,
          backgroundColor: colors.surfaceSage,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ReplyIcon size={18} color={colors.accent} strokeWidth={2} />
      </Animated.View>
      <Pressable
        ref={messageRef}
        style={actionsOpen ? { opacity: 0 } : undefined}
        accessible={!hasInteractiveCard}
        accessibilityLabel={
          !hasInteractiveCard && text
            ? `${isUser ? 'You' : 'My Agent'}: ${truncate(spokenText, 160)}${copied ? '. Copied.' : ''}`
            : undefined
        }
        accessibilityActions={[
          { name: 'reply', label: 'Reply' },
          ...(text ? [{ name: 'copy', label: 'Copy' }] : []),
          ...(text ? [{ name: 'select', label: 'Select' }] : []),
          { name: 'share', label: 'Share' },
        ]}
        onAccessibilityAction={onAccessibilityAction}
        delayLongPress={350}
        onLongPress={(event) => {
          feelHaptic('longPress');
          const fallbackTop = event.nativeEvent.pageY || windowHeight * 0.5;
          setEmojiMore(false);
          // Open at once, then use the measured message box when it arrives.
          setAnchor({ top: Math.max(0, fallbackTop - 30), height: 80 });
          setActionsOpen(true);
          messageRef.current?.measureInWindow((_x, y, _width, height) => {
            if (height > 0) setAnchor({ top: y, height });
          });
        }}
      >
        {bubble}
      </Pressable>
      <Modal
        visible={actionsOpen}
        transparent
        animationType={reduceMotion ? 'none' : 'fade'}
        onRequestClose={() => setActionsOpen(false)}
        statusBarTranslucent
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close message actions"
          onPress={() => setActionsOpen(false)}
          style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.45)' }]}
        />
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: 'absolute',
            left: spacing.lg,
            right: spacing.lg,
            top: anchor.top + menuPlan.messageShift,
            // Only the lifted bubble is opaque, never the full row (TASK-18B 13).
            alignItems: isUser ? 'flex-end' : 'flex-start',
          }}
        >
          <View
            style={{
              maxWidth: '100%',
              height: menuPlan.clipped ? menuPlan.visibleHeight : undefined,
              overflow: menuPlan.clipped ? 'hidden' : 'visible',
              // Owner bubbles are opaque already; the backing stays as wide as the bubble.
              backgroundColor: isUser ? undefined : colors.background,
            }}
          >
            {bubble}
            {menuPlan.clipped ? (
              <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 28 }}>
                {softCutOpacities().map((opacity, index) => (
                  <View key={index} style={{ flex: 1, backgroundColor: colors.background, opacity }} />
                ))}
              </View>
            ) : null}
          </View>
        </View>
        <View
          accessibilityViewIsModal
          accessibilityRole="menu"
          pointerEvents="box-none"
          style={StyleSheet.absoluteFill}
        >
          <View
            style={{
              position: 'absolute',
              left: spacing.md,
              right: spacing.md,
              top: menuPlan.reactionsTop,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
              paddingVertical: 4,
              elevation: 8,
            }}
          >
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center' }}>
              {REACTIONS.map((emoji) => (
                <Pressable
                  key={emoji}
                  accessibilityRole="button"
                  accessibilityLabel={`React with ${reactionName(emoji)}`}
                  accessibilityState={{ selected: sameReaction(message.reaction ?? null, emoji) }}
                  onPress={() => void react(emoji)}
                  style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Text style={{ fontSize: 24 }}>{emoji}</Text>
                </Pressable>
              ))}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="More emoji"
                onPress={() => setEmojiMore((open) => !open)}
                style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
              >
                <Plus size={22} color={colors.inkMuted} strokeWidth={1.75} />
              </Pressable>
            </ScrollView>
            {emojiMore ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center' }}>
                {EMOJI_MENU_MORE.map((emoji) => (
                  <Pressable
                    key={emoji}
                    accessibilityRole="button"
                    accessibilityLabel={`React with ${reactionName(emoji)}`}
                    onPress={() => void react(emoji)}
                    style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
                  >
                    <Text style={{ fontSize: 22 }}>{emoji}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
          </View>
          <View
            style={{
              position: 'absolute',
              left: menuPlan.menuLeft,
              top: menuPlan.menuTop,
              width: menuPlan.menuWidth,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
              paddingVertical: 4,
              elevation: 8,
            }}
          >
            {menuRows.map((row) => (
              <Pressable
                key={row.label}
                accessibilityRole="menuitem"
                accessibilityLabel={row.label}
                disabled={row.label.startsWith('Send to') && busyAction === 'pass'}
                onPress={row.onPress}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  minHeight: 48,
                  paddingHorizontal: spacing.md,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <row.Icon size={22} color={colors.ink} strokeWidth={1.75} />
                <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, flexShrink: 1 }}>
                  {row.label}
                </Text>
              </Pressable>
            ))}
            {exactTime ? (
              <Text
                style={{
                  ...typeScale.caption,
                  color: colors.inkMuted,
                  paddingHorizontal: spacing.md,
                  paddingTop: 4,
                  paddingBottom: 6,
                }}
              >
                {exactTime}
              </Text>
            ) : null}
          </View>
        </View>
      </Modal>
      <Modal
        visible={selectOpen}
        transparent
        animationType={reduceMotion ? 'none' : 'fade'}
        onRequestClose={() => setSelectOpen(false)}
        statusBarTranslucent
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', justifyContent: 'center', padding: spacing.lg }}>
          <View
            accessibilityViewIsModal
            style={{
              maxHeight: '80%',
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
              padding: spacing.lg,
              gap: spacing.sm,
            }}
          >
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              Hold part of the text to mark it, then copy it.
            </Text>
            <ScrollView>
              <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
                {text}
              </Text>
            </ScrollView>
            <Button
              label={copied ? 'Copied' : 'Copy all'}
              variant="outline"
              onPress={() => {
                copy();
                setSelectOpen(false);
              }}
            />
            <Button label="Close" variant="ghost" onPress={() => setSelectOpen(false)} />
          </View>
        </View>
      </Modal>
    </Animated.View>
  );
});
