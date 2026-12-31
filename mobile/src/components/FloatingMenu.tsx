import React, { useEffect } from 'react';
import { Keyboard, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';

export interface FloatingMenuItem {
  key: string;
  label: string;
  Icon: LucideIcon;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

/**
 * One floating menu for long presses and the plus button: a rounded panel with
 * icon and word per row, at least 48 dp high. A tap outside or Back closes it
 * (the Modal's onRequestClose handles Back in one place for every menu).
 * Opening a menu closes the keyboard unless `dismissKeyboard` is false.
 */
export function FloatingMenu({
  visible,
  onClose,
  items,
  title = 'Actions',
  placement = 'center',
  anchor = null,
  dismissKeyboard = true,
}: {
  visible: boolean;
  onClose: () => void;
  items: FloatingMenuItem[];
  title?: string;
  placement?: 'center' | 'above-left';
  /** Where the menu stands above: left edge and top in window coordinates. */
  anchor?: { left: number; top: number } | null;
  dismissKeyboard?: boolean;
}) {
  const { colors, reduceMotion } = useTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  useEffect(() => {
    if (visible && dismissKeyboard) Keyboard.dismiss();
  }, [visible, dismissKeyboard]);

  const aboveLeft = placement === 'above-left';
  const panelMaxWidth = Math.max(160, Math.round(windowWidth * 0.78));
  const panelPosition =
    aboveLeft && anchor
      ? {
          position: 'absolute' as const,
          left: Math.max(spacing.md, Math.round(anchor.left)),
          bottom: Math.max(spacing.md, Math.round(windowHeight - anchor.top + spacing.sm)),
        }
      : null;
  const panelStyle = {
    borderRadius: radii.card,
    borderWidth: hairline,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingVertical: 4,
    maxWidth: panelMaxWidth,
    elevation: 8,
    ...(aboveLeft ? null : { minWidth: 220 }),
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduceMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close menu"
        onPress={onClose}
        style={StyleSheet.absoluteFill}
      />
      {panelPosition ? (
        <View pointerEvents="box-none" style={panelPosition}>
          <View accessibilityViewIsModal accessibilityRole="menu" accessibilityLabel={title} style={panelStyle}>
            {items.map((item) => (
              <MenuRow key={item.key} item={item} colors={colors} onClose={onClose} />
            ))}
          </View>
        </View>
      ) : (
        <View
          pointerEvents="box-none"
          style={
            aboveLeft
              ? { flex: 1, justifyContent: 'flex-end', alignItems: 'flex-start', padding: spacing.md, paddingBottom: 76 }
              : { flex: 1, justifyContent: 'center', paddingHorizontal: spacing.xl }
          }
        >
          <View
            accessibilityViewIsModal
            accessibilityRole="menu"
            accessibilityLabel={title}
            style={[panelStyle, !aboveLeft ? { alignSelf: 'center' } : null]}
          >
            {items.map((item) => (
              <MenuRow key={item.key} item={item} colors={colors} onClose={onClose} />
            ))}
          </View>
        </View>
      )}
    </Modal>
  );
}

function MenuRow({
  item,
  colors,
  onClose,
}: {
  item: FloatingMenuItem;
  colors: ReturnType<typeof useTheme>['colors'];
  onClose: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityLabel={item.label}
      accessibilityState={{ disabled: Boolean(item.disabled) }}
      disabled={item.disabled}
      onPress={() => {
        onClose();
        item.onPress();
      }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        minHeight: 48,
        paddingHorizontal: spacing.md,
        opacity: item.disabled ? 0.4 : pressed ? 0.7 : 1,
      })}
    >
      <item.Icon size={22} color={item.destructive ? colors.error : colors.ink} strokeWidth={1.75} />
      <Text
        numberOfLines={1}
        style={{ ...typeScale.message, color: item.destructive ? colors.error : colors.ink, flexShrink: 1 }}
      >
        {item.label}
      </Text>
    </Pressable>
  );
}
