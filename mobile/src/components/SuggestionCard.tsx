import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Lightbulb } from 'lucide-react-native';
import { useSyncExternalStore } from 'react';

import type { ScheduleIdea } from '../api/types';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { isAgentWorking } from '../lib/chat-state';
import {
  SUGGESTION_PROGRESS_LINE,
  SUGGESTION_UNDO_MS,
  getHiddenSuggestionIds,
  getSuggestionVersion,
  hideSuggestionId,
  nextSuggestionCard,
  subscribeSuggestions,
  suggestionLine,
  suggestionStartText,
  unhideSuggestionId,
} from '../lib/suggestion-sync';
import type { SuggestedRow } from '../lib/tasks';

/** One suggestion card at the end of the main chat (TASK-19B 2). */
export function SuggestionCard({ ideas }: { ideas: ScheduleIdea[] }) {
  const { colors } = useTheme();
  const { activeBotId, chat, composerHasText, startNewChat, sendText } = useApp();
  useSyncExternalStore(subscribeSuggestions, getSuggestionVersion);
  const hidden = getHiddenSuggestionIds();
  const working = isAgentWorking(chat);
  const mainChat = activeBotId === null;
  const [active, setActive] = useState<SuggestedRow | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  const [undoId, setUndoId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState(false);
  const undoRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!mainChat || composerHasText || working) {
      return;
    }
    if (active) {
      if (hidden.includes(active.id)) {
        setActive(null);
      }
      return;
    }
    const next = nextSuggestionCard({ ideas, hidden, shown, typing: composerHasText, working, mainChat });
    if (next) {
      setActive(next);
      setShown((current) => (current.includes(next.id) ? current : [...current, next.id]));
    }
  }, [active, composerHasText, hidden, ideas, mainChat, shown, working]);

  useEffect(() => () => {
    if (undoRef.current) clearTimeout(undoRef.current);
  }, []);

  const hide = useCallback(
    (row: SuggestedRow) => {
      hideSuggestionId(row.id);
      setActive(null);
      setUndoId(row.id);
      if (undoRef.current) clearTimeout(undoRef.current);
      undoRef.current = setTimeout(() => {
        setUndoId(null);
      }, SUGGESTION_UNDO_MS);
    },
    [],
  );

  const undo = () => {
    if (!undoId) return;
    const id = undoId;
    if (undoRef.current) clearTimeout(undoRef.current);
    setUndoId(null);
    setShown((current) => current.filter((entry) => entry !== id));
    unhideSuggestionId(id);
  };

  const start = async (row: SuggestedRow) => {
    if (starting) return;
    setStarting(true);
    hideSuggestionId(row.id);
    startNewChat();
    try {
      await sendText({ text: suggestionStartText(row) });
      router.navigate('/');
      setActive(null);
      setStarted(true);
    } finally {
      setStarting(false);
    }
  };

  if (undoId) {
    return (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          marginHorizontal: spacing.lg,
          marginVertical: spacing.xs,
          paddingHorizontal: spacing.md,
          minHeight: 44,
          borderRadius: radii.card,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surface,
        }}
      >
        <Text style={{ ...typeScale.caption, color: colors.inkMuted, flex: 1 }}>Suggestion hidden</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Undo hide" onPress={undo} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.accent, fontFamily: fonts.semibold }}>Undo</Text>
        </Pressable>
      </View>
    );
  }

  if (!mainChat) return null;

  if (started) {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.lg, marginVertical: spacing.xs, minHeight: 32 }}>
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{SUGGESTION_PROGRESS_LINE}</Text>
      </View>
    );
  }

  if (starting && active) {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.lg, marginVertical: spacing.xs, minHeight: 48 }}>
        <ActivityIndicator color={colors.accent} />
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{SUGGESTION_PROGRESS_LINE}</Text>
      </View>
    );
  }

  if (!active || composerHasText || working) return null;

  return (
    <View
      style={{
        marginHorizontal: spacing.lg,
        marginVertical: spacing.xs,
        padding: spacing.md,
        borderRadius: radii.card,
        borderWidth: hairline,
        borderColor: colors.line,
        backgroundColor: colors.surface,
        gap: spacing.xs,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <Lightbulb size={18} color={colors.inkMuted} strokeWidth={1.75} />
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold, flex: 1 }}>
          {active.title}
        </Text>
      </View>
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{suggestionLine(active)}</Text>
      <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Hide ${active.title}`}
          onPress={() => hide(active)}
          style={{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radii.card, borderWidth: hairline, borderColor: colors.line }}
        >
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Hide</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Start ${active.title}`}
          onPress={() => void start(active)}
          style={{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radii.card, backgroundColor: colors.primary }}
        >
          <Text style={{ ...typeScale.secondaryMedium, color: colors.onPrimary, fontFamily: fonts.semibold }}>Start</Text>
        </Pressable>
      </View>
    </View>
  );
}
