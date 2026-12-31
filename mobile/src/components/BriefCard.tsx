import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';

import type { Message } from '../api/types';
import { useApp } from '../state/AppProvider';
import { BRIEF_TICKS_KEY as TICKS_KEY, OLD_BRIEF_TICKS_KEY } from '../state/owner-storage';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { directionStyle, isPersianText } from '../lib/direction';
import { Button, Sheet } from './ui';
import {
  briefDateLabel,
  briefTickKey,
  parseBriefPoints,
  toggleBriefTick,
  type BriefPoint,
} from '../lib/morning-brief';


async function loadTicks(): Promise<Record<string, boolean>> {
  void SecureStore.deleteItemAsync(OLD_BRIEF_TICKS_KEY).catch(() => undefined);
  try {
    const raw = await SecureStore.getItemAsync(TICKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

async function saveTicks(ticks: Record<string, boolean>): Promise<void> {
  try {
    await SecureStore.setItemAsync(TICKS_KEY, JSON.stringify(ticks));
  } catch {
    // Ticks stay in memory when storage fails.
  }
}

/** Card of a morning brief answer: short text + this card; points open in a sheet (TASK-19B 1). */
export function BriefCard({ message }: { message: Message }) {
  const { colors } = useTheme();
  const { fillComposer } = useApp();
  const parsed = useMemo(() => parseBriefPoints(message.text), [message.text]);
  const [open, setOpen] = useState(false);
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [quoted, setQuoted] = useState<BriefPoint | null>(null);
  const date = briefDateLabel(message.createdAt);

  useEffect(() => {
    if (!open) return undefined;
    let mounted = true;
    void loadTicks().then((stored) => {
      if (mounted) setTicks(stored);
    });
    return () => {
      mounted = false;
    };
  }, [open]);

  useEffect(() => {
    if (open || !quoted) return undefined;
    fillComposer(`About the morning brief (${date}): “${quoted.title}” `);
    setQuoted(null);
    return undefined;
  }, [date, fillComposer, open, quoted]);

  if (parsed.kind !== 'points') return null;

  const toggle = (point: BriefPoint) => {
    const key = briefTickKey(message.id, parsed.points.indexOf(point));
    const next = toggleBriefTick(ticks[key] ? [key] : [], key);
    const updated = { ...ticks, [key]: next.includes(key) };
    if (!next.includes(key)) delete updated[key];
    setTicks(updated);
    void saveTicks(updated);
  };

  return (
    <View
      style={{
        backgroundColor: colors.surface,
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        padding: spacing.md,
        gap: spacing.xs,
      }}
    >
      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
        Morning brief
      </Text>
      {date ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{date}</Text> : null}
      <View style={{ flexDirection: 'row', marginTop: spacing.xs }}>
        <Button
          label="Open"
          variant="outline"
          fullWidth={false}
          onPress={() => setOpen(true)}
          accessibilityHint="Opens the points of this morning brief"
        />
      </View>

      <Sheet visible={open} onClose={() => setOpen(false)} title="Morning brief">
        <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.sm }}>
          {date ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{date}</Text> : null}
          <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: spacing.sm }}>
            {parsed.points.map((point, index) => {
              const key = briefTickKey(message.id, parsed.points.indexOf(point));
              const ticked = Boolean(ticks[key]);
              const dir = directionStyle(point.title);
              const family = isPersianText(point.title) ? fonts.persian : fonts.body;
              return (
                <Pressable
                  key={`${index}:${point.title}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: ticked }}
                  accessibilityLabel={`${point.title}${point.sub ? `. ${point.sub}` : ''}`}
                  onPress={() => toggle(point)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'flex-start',
                    gap: spacing.sm,
                    opacity: point.canWait ? 0.55 : 1,
                    paddingVertical: spacing.xs,
                  }}
                >
                  <Text style={{ ...typeScale.secondary, color: ticked ? colors.accent : colors.inkMuted, width: 20 }}>
                    {ticked ? '☑' : '☐'}
                  </Text>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text
                      style={{
                        ...typeScale.secondaryMedium,
                        color: colors.ink,
                        fontFamily: isPersianText(point.title) ? fonts.persian : fonts.semibold,
                        writingDirection: dir.writingDirection,
                        textAlign: dir.textAlign,
                      }}
                    >
                      {point.title}
                    </Text>
                    {point.sub ? (
                      <Text
                        style={{
                          ...typeScale.caption,
                          color: colors.inkMuted,
                          fontFamily: family,
                          writingDirection: dir.writingDirection,
                          textAlign: dir.textAlign,
                        }}
                      >
                        {point.sub}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
          <Button
            label="Ask about it"
            variant="outline"
            fullWidth={false}
            onPress={() => {
              const first = parsed.points.find((point) => !ticks[briefTickKey(message.id, parsed.points.indexOf(point))]) ?? parsed.points[0];
              if (!first) return;
              setQuoted(first);
              setOpen(false);
            }}
            accessibilityHint="Puts a quote of this brief in the message field"
          />
        </View>
      </Sheet>
    </View>
  );
}
