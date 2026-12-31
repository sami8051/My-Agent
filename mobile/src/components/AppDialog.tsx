import React, { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AccessibilityInfo, findNodeHandle, Keyboard, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { KeyboardAvoider } from './Keyboard';
import { closeAppDialog, getAppDialog, subscribeAppDialog } from '../lib/dialog-store';
import { backButtonIndex, dialogButtons, focusButtonIndex } from '../lib/dialog-model';

/** The one dialog look for all questions in the app. */
export function AppDialog() {
  const request = useSyncExternalStore(subscribeAppDialog, getAppDialog, getAppDialog);
  const { colors, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const buttonRefs = useRef<Array<React.ComponentRef<typeof Pressable> | null>>([]);

  const buttons = request ? dialogButtons(request.buttons) : [];
  const focusIndex = focusButtonIndex(buttons);
  const dialogKey = request?.title ?? '';

  const press = useCallback(
    (index: number) => {
      const active = request;
      if (!active) return;
      const button = active.buttons?.[index];
      if (button) button.onPress?.();
      else active.options?.onDismiss?.();
      closeAppDialog(active);
    },
    [request],
  );

  const cancel = useCallback(() => {
    const active = request;
    if (!active) return;
    const views = dialogButtons(active.buttons);
    const back = backButtonIndex(views);
    if (back !== -1) {
      const button = active.buttons?.[back];
      if (button) button.onPress?.();
      else active.options?.onDismiss?.();
      closeAppDialog(active);
      return;
    }
    active.options?.onDismiss?.();
    closeAppDialog(active);
  }, [request]);

  // A dialog has no field: close the keyboard. TalkBack starts on its first button.
  useEffect(() => {
    if (!request) return undefined;
    Keyboard.dismiss();
    buttonRefs.current = [];
    const timer = setTimeout(() => {
      const target = buttonRefs.current[focusIndex];
      const handle = target ? findNodeHandle(target) : null;
      if (handle) AccessibilityInfo.setAccessibilityFocus(handle);
    }, 150);
    return () => clearTimeout(timer);
  }, [request, dialogKey, focusIndex]);

  if (!request) return null;
  const cancelable = request.options?.cancelable !== false;
  const title = request.title;

  return (
    <Modal
      visible
      transparent
      animationType={reduceMotion ? 'none' : 'fade'}
      onRequestClose={cancel}
      statusBarTranslucent
    >
      <KeyboardAvoider style={{ justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no"
          onPress={cancelable ? cancel : undefined}
          style={StyleSheet.absoluteFill}
        />
        <View
          accessibilityViewIsModal
          style={{
            backgroundColor: colors.surface,
            borderTopLeftRadius: radii.bubble,
            borderTopRightRadius: radii.bubble,
            borderTopWidth: hairline,
            borderColor: colors.line,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.lg,
            paddingBottom: Math.max(insets.bottom, spacing.lg),
            gap: spacing.sm,
          }}
        >
          <Text
            accessibilityRole="header"
            style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}
          >
            {title}
          </Text>
          {request.message ? (
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>{request.message}</Text>
          ) : null}
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: spacing.sm,
              marginTop: spacing.md,
            }}
          >
            {buttons.map((button) => {
              const danger = button.danger;
              const cancelStyle = button.isCancel;
              const backgroundColor = danger
                ? colors.errorSurface
                : cancelStyle
                  ? colors.surface
                  : colors.primary;
              const borderColor = danger ? colors.error : cancelStyle ? colors.line : colors.primary;
              const textColor = danger ? colors.error : cancelStyle ? colors.ink : colors.onPrimary;
              return (
                <Pressable
                  key={`${button.index}:${button.label}`}
                  ref={(node) => {
                    buttonRefs.current[button.index] = node;
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={button.label}
                  accessibilityHint={danger ? 'This deletes and cannot be undone' : undefined}
                  onPress={() => press(button.index)}
                  style={({ pressed }) => ({
                    flexGrow: 1,
                    flexBasis: 120,
                    minHeight: touchTarget,
                    alignItems: 'center',
                    justifyContent: 'center',
                    paddingHorizontal: spacing.md,
                    borderRadius: radii.card,
                    borderWidth: hairline,
                    borderColor,
                    backgroundColor,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text
                    style={{
                      ...typeScale.message,
                      color: textColor,
                      fontFamily: danger ? fonts.semibold : fonts.medium,
                    }}
                  >
                    {button.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </KeyboardAvoider>
    </Modal>
  );
}
