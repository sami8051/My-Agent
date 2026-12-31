import React from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { ChevronRight, Puzzle } from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { directionStyle, isPersianText } from '../lib/direction';
import type { AppCard } from '../lib/app-cards';
import { ownerName } from '../lib/bidi';
import { PressButton } from './PressButton';

/** One app card in the chat: icon, name, one line, Created or Updated, Open. */
export function AppCardView({ card }: { card: AppCard }) {
  const { colors } = useTheme();
  const title = card.deleted ? card.name : card.linkLabel || card.name;
  const shownTitle = ownerName(title, 48);
  const dir = directionStyle(title);
  const descDir = directionStyle(card.description);
  const changeLabel = card.change === 'created' ? 'Created' : 'Updated';
  const open = () => {
    if (card.deleted) return;
    router.push({ pathname: '/my-app/[id]', params: { id: card.appId } });
  };
  return (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={card.deleted ? `${shownTitle}. This app was deleted.` : `Open ${shownTitle}, app`}
      accessibilityHint={card.deleted ? undefined : 'Opens the app inside My Agent'}
      disabled={card.deleted}
      onPress={open}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        minHeight: 64,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        backgroundColor: colors.surface,
        opacity: card.deleted ? 0.75 : 1,
      }}
      pressedStyle={{ opacity: 0.75 }}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: radii.card,
          backgroundColor: colors.surfaceSage,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {card.icon && !card.deleted ? (
          <Text style={{ fontSize: 24, lineHeight: 30, textAlign: 'center' }}>{card.icon}</Text>
        ) : (
          <Puzzle size={22} color={colors.inkMuted} strokeWidth={1.75} />
        )}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={{
            ...typeScale.message,
            color: colors.ink,
            fontFamily: isPersianText(title) ? fonts.persianMedium : fonts.medium,
            writingDirection: dir.writingDirection,
            textAlign: dir.textAlign,
          }}
        >
          {shownTitle}
        </Text>
        {card.deleted ? (
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>This app was deleted</Text>
        ) : (
          <>
            {card.description ? (
              <Text
                numberOfLines={1}
                style={{
                  ...typeScale.caption,
                  color: colors.inkMuted,
                  fontFamily: isPersianText(card.description) ? fonts.persian : fonts.body,
                  writingDirection: descDir.writingDirection,
                  textAlign: descDir.textAlign,
                }}
              >
                {card.description}
              </Text>
            ) : null}
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{changeLabel}</Text>
          </>
        )}
      </View>
      {card.deleted ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.accent, fontFamily: fonts.semibold }}>Open</Text>
          <ChevronRight size={20} color={colors.accent} strokeWidth={1.75} />
        </View>
      )}
    </PressButton>
  );
}
