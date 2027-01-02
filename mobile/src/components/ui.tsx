import React, { useEffect, useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as WebBrowser from 'expo-web-browser';
import { router } from 'expo-router';
import { ArrowLeft, Search, X } from 'lucide-react-native';
import { useTheme, type ThemePreference } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { resolveAllowedLink } from '../lib/address';
import { paymentRequestIdFromLink } from '../lib/payments';
import { alert } from '../lib/alert';
import { getBaseUrl } from '../api/session';
import { directionStyle, isPersianText } from '../lib/direction';
import { KeyboardAvoider } from './Keyboard';
import { PressButton } from './PressButton';
import { sheetCloseDecision } from '../lib/feel';

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export function Title({
  children,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const { colors } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      numberOfLines={numberOfLines}
      style={[{ ...typeScale.title, color: colors.ink }, style]}
    >
      {children}
    </Text>
  );
}

export function Heading({
  children,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const { colors } = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[{ ...typeScale.heading, color: colors.ink }, style]}
    >
      {children}
    </Text>
  );
}

export function Body({
  children,
  style,
  numberOfLines,
  muted,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  muted?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[{ ...typeScale.message, color: muted ? colors.inkMuted : colors.ink }, style]}
    >
      {children}
    </Text>
  );
}

export function Secondary({
  children,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const { colors } = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[{ ...typeScale.secondary, color: colors.inkMuted }, style]}
    >
      {children}
    </Text>
  );
}

export function Caption({
  children,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const { colors } = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[{ ...typeScale.caption, color: colors.inkMuted }, style]}
    >
      {children}
    </Text>
  );
}

/**
 * Status, detail and time in separate text elements, each with its own
 * direction so mixed Persian and English captions do not break.
 */
export function MetaLine({
  parts,
  style,
  color,
  numberOfLines,
  separator = '·',
}: {
  parts: Array<string | null | undefined | false>;
  style?: StyleProp<TextStyle>;
  color?: string;
  numberOfLines?: number;
  separator?: string;
}) {
  const { colors } = useTheme();
  const list = parts.filter((part): part is string => Boolean(part && String(part).trim()));
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4 }}>
      {list.map((part, index) => {
        const dir = directionStyle(part);
        return (
          <React.Fragment key={`${index}:${part}`}>
            {index > 0 ? (
              <Text style={[{ ...typeScale.caption, color: color ?? colors.inkMuted, fontFamily: fonts.medium }, style]}>
                {separator}
              </Text>
            ) : null}
            <Text
              numberOfLines={numberOfLines}
              style={[
                {
                  ...typeScale.caption,
                  color: color ?? colors.inkMuted,
                  fontFamily: isPersianText(part) ? fonts.persian : fonts.medium,
                  writingDirection: dir.writingDirection,
                  textAlign: dir.textAlign,
                },
                style,
              ]}
            >
              {part}
            </Text>
          </React.Fragment>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'outline' | 'ghost' | 'surface';

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled,
  loading,
  icon,
  style,
  fullWidth = true,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  icon?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  fullWidth?: boolean;
  accessibilityHint?: string;
}) {
  const { colors } = useTheme();
  const inactive = disabled || loading;
  const palette = {
    primary: { bg: colors.primary, fg: colors.onPrimary, border: colors.primary },
    outline: { bg: 'transparent', fg: colors.ink, border: colors.line },
    ghost: { bg: 'transparent', fg: colors.accent, border: 'transparent' },
    surface: { bg: colors.surfaceSage, fg: colors.ink, border: colors.surfaceSage },
  }[variant];
  return (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: Boolean(inactive), busy: Boolean(loading) }}
      disabled={inactive}
      onPress={onPress}
      style={[
        {
          minHeight: touchTarget,
          minWidth: touchTarget,
          paddingHorizontal: spacing.lg,
          borderRadius: radii.card,
          borderWidth: hairline,
          borderColor: palette.border,
          backgroundColor: palette.bg,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: spacing.sm,
          opacity: inactive ? 0.55 : 1,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
        },
        style,
      ]}
      pressedStyle={{ opacity: inactive ? 0.55 : 0.8 }}
    >
      {loading ? (
        <ActivityIndicator size="small" color={palette.fg} />
      ) : (
        <>
          {icon}
          <Text style={{ ...typeScale.secondaryMedium, color: palette.fg, fontFamily: fonts.semibold }}>
            {label}
          </Text>
        </>
      )}
    </PressButton>
  );
}

export function IconButton({
  icon,
  label,
  onPress,
  disabled,
  color,
  style,
}: {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={[
        {
          width: touchTarget,
          height: touchTarget,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: radii.pill,
          opacity: disabled ? 0.4 : 1,
        },
        style,
      ]}
      pressedStyle={{ opacity: disabled ? 0.4 : 0.65 }}
    >
      {icon}
      {color ? null : null}
    </PressButton>
  );
}

// ---------------------------------------------------------------------------
// Search field
// ---------------------------------------------------------------------------

export function SearchField({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  autoFocus,
  right,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  accessibilityLabel: string;
  autoFocus?: boolean;
  /** Small button inside the field at the right, for example the filter icon. */
  right?: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.input,
        backgroundColor: colors.surface,
        paddingLeft: spacing.md,
        minHeight: touchTarget,
      }}
    >
      <Search size={22} color={colors.inkMuted} strokeWidth={1.75} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.inkMuted}
        accessibilityLabel={accessibilityLabel}
        autoFocus={autoFocus}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        style={{
          flex: 1,
          ...typeScale.message,
          color: colors.ink,
          paddingHorizontal: spacing.sm,
          paddingVertical: spacing.sm,
          minHeight: touchTarget,
        }}
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          onPress={() => onChangeText('')}
          style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
        >
          <X size={22} color={colors.inkMuted} strokeWidth={1.75} />
        </Pressable>
      ) : null}
      {right}
    </View>
  );
}

// ---------------------------------------------------------------------------
// States: skeleton, empty, error, offline
// ---------------------------------------------------------------------------

export function Skeleton({
  width,
  height = 16,
  radius = 6,
  style,
}: {
  width?: number | `${number}%`;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width: width ?? '100%', height, borderRadius: radius, backgroundColor: colors.surfaceSage },
        style,
      ]}
    />
  );
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  const { colors } = useTheme();
  const widths: Array<`${number}%`> = ['92%', '70%', '84%', '60%', '76%', '88%'];
  return (
    <View accessible accessibilityLabel="Loading" style={{ padding: spacing.lg, gap: spacing.md }}>
      {Array.from({ length: rows }, (_, index) => (
        <View key={index} style={{ gap: spacing.sm }}>
          <View
            style={{
              height: 16,
              width: widths[index % widths.length],
              borderRadius: 6,
              backgroundColor: colors.surfaceSage,
            }}
          />
          <View
            style={{
              height: 12,
              width: '40%',
              borderRadius: 6,
              backgroundColor: colors.surfaceSage,
              opacity: 0.7,
            }}
          />
        </View>
      ))}
    </View>
  );
}

export function EmptyState({
  icon,
  art,
  title,
  body,
  actionLabel,
  onAction,
}: {
  icon?: React.ReactNode;
  /** Drawn illustration (about 230 x 150 dp), centred with one plain sentence. */
  art?: React.ReactNode;
  title?: string;
  body: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const { colors } = useTheme();
  if (art) {
    return (
      <View
        style={{
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.xxl,
          alignItems: 'center',
          gap: spacing.lg,
        }}
      >
        {art}
        <Secondary style={{ ...typeScale.message, color: colors.inkMuted, textAlign: 'center' }}>{body}</Secondary>
        {actionLabel && onAction ? (
          <Button
            label={actionLabel}
            onPress={onAction}
            variant="outline"
            fullWidth={false}
            style={{ alignSelf: 'center' }}
          />
        ) : null}
      </View>
    );
  }
  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.xxl, alignItems: 'flex-start', gap: spacing.md }}>
      {icon}
      {title ? <Heading>{title}</Heading> : null}
      <Secondary style={{ ...typeScale.message, color: colors.inkMuted }}>{body}</Secondary>
      {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} variant="outline" fullWidth={false} /> : null}
    </View>
  );
}

export function ErrorState({
  message,
  onRetry,
  retryLabel = 'Try again',
}: {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={{
        margin: spacing.lg,
        padding: spacing.lg,
        borderRadius: radii.card,
        borderWidth: hairline,
        borderColor: colors.error,
        backgroundColor: colors.errorSurface,
        gap: spacing.md,
      }}
    >
      <Text style={{ ...typeScale.secondary, color: colors.error }}>{message}</Text>
      {onRetry ? (
        <Button
          label={retryLabel}
          onPress={onRetry}
          variant="outline"
          fullWidth={false}
          style={{ borderColor: colors.error }}
        />
      ) : null}
    </View>
  );
}

export function OfflineBar({ onRetry }: { onRetry: () => void }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: spacing.sm,
        paddingLeft: spacing.lg,
        borderTopWidth: hairline,
        borderBottomWidth: hairline,
        borderColor: colors.line,
        backgroundColor: colors.attentionSurface,
        minHeight: touchTarget,
      }}
    >
      <Text style={{ ...typeScale.secondary, color: colors.attention, flex: 1, paddingVertical: spacing.sm }}>
        Your PC is not reachable
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Retry connection"
        onPress={onRetry}
        style={({ pressed }) => ({
          minHeight: touchTarget,
          paddingHorizontal: spacing.lg,
          justifyContent: 'center',
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <Text style={{ ...typeScale.secondaryMedium, color: colors.attention, fontFamily: fonts.semibold }}>Retry</Text>
      </Pressable>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

/** A calm rounded card around one group of related content. */
export function Card({
  children,
  style,
  accessibilityLabel,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const { colors } = useTheme();
  return (
    <View
      accessible={accessibilityLabel ? true : undefined}
      accessibilityLabel={accessibilityLabel}
      style={[
        {
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          padding: spacing.md,
          gap: spacing.sm,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Sheet (bottom modal)
// ---------------------------------------------------------------------------

export function Sheet({
  visible,
  onClose,
  title,
  children,
  closeDisabled = false,
  hasField = false,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  /** Keeps the sheet open while true: backdrop, close button and back do nothing. */
  closeDisabled?: boolean;
  /** True when the sheet holds a text field: keep the keyboard up; else close it. */
  hasField?: boolean;
}) {
  const { colors, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const dragY = useRef(new Animated.Value(0)).current;
  const dragRef = useRef(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeDisabledRef = useRef(closeDisabled);
  closeDisabledRef.current = closeDisabled;
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;

  useEffect(() => {
    if (visible && !hasField) Keyboard.dismiss();
  }, [visible, hasField]);

  useEffect(() => {
    if (!visible) {
      dragY.setValue(0);
      dragRef.current = 0;
    }
  }, [visible, dragY]);

  // Sheets can be dragged down from their top to close, and spring back (TASK-19A 5).
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_event, gesture) =>
        !closeDisabledRef.current && gesture.dy > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onPanResponderMove: (_event, gesture) => {
        const dy = Math.max(0, gesture.dy);
        dragRef.current = dy;
        dragY.setValue(dy);
      },
      onPanResponderRelease: (_event, gesture) => {
        const decision = sheetCloseDecision({
          dy: dragRef.current,
          vy: gesture.vy,
          canClose: !closeDisabledRef.current,
        });
        if (decision === 'close') {
          Animated.timing(dragY, {
            toValue: 600,
            duration: reduceMotionRef.current ? 0 : 160,
            useNativeDriver: true,
          }).start(() => {
            dragY.setValue(0);
            dragRef.current = 0;
            onCloseRef.current();
          });
        } else {
          Animated.spring(dragY, { toValue: 0, useNativeDriver: true, speed: 20, bounciness: 6 }).start();
          dragRef.current = 0;
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(dragY, { toValue: 0, useNativeDriver: true }).start();
        dragRef.current = 0;
      },
    }),
  ).current;

  const requestClose = () => {
    if (!closeDisabled) onClose();
  };
  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduceMotion ? 'none' : 'slide'}
      onRequestClose={requestClose}
      statusBarTranslucent
    >
      <KeyboardAvoider style={{ justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          disabled={closeDisabled}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View
          style={{
            backgroundColor: colors.surface,
            borderTopLeftRadius: radii.bubble,
            borderTopRightRadius: radii.bubble,
            borderTopWidth: hairline,
            borderColor: colors.line,
            paddingBottom: Math.max(insets.bottom, spacing.lg),
            maxHeight: '88%',
            transform: [{ translateY: dragY }],
          }}
        >
          <View {...pan.panHandlers}>
            <View style={{ alignItems: 'center', paddingTop: spacing.sm }}>
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colors.line }}
              />
            </View>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingLeft: spacing.lg,
                paddingRight: spacing.sm,
                paddingTop: spacing.xs,
              }}
            >
              <Heading style={{ flex: 1 }}>{title}</Heading>
              <IconButton
                label="Close"
                onPress={onClose}
                disabled={closeDisabled}
                icon={<X size={22} color={colors.ink} strokeWidth={1.75} />}
              />
            </View>
          </View>
          {children}
        </Animated.View>
      </KeyboardAvoider>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Screen header for sub screens
// ---------------------------------------------------------------------------

export function ScreenHeader({
  title,
  onBack,
  right,
  showBack = true,
}: {
  title: string;
  onBack?: () => void;
  right?: React.ReactNode;
  showBack?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 56,
        paddingLeft: spacing.xs,
        paddingRight: spacing.xs,
        borderBottomWidth: hairline,
        borderColor: colors.line,
        backgroundColor: colors.background,
      }}
    >
      {showBack ? (
        <IconButton
          label="Go back"
          onPress={() => {
            if (onBack) onBack();
            else goBackSafe();
          }}
          icon={<ArrowLeft size={22} color={colors.ink} strokeWidth={1.75} />}
        />
      ) : (
        <View style={{ width: 44 }} />
      )}
      <Title numberOfLines={1} style={{ flex: 1, fontSize: 22, lineHeight: 28, paddingLeft: spacing.xs }}>
        {title}
      </Title>
      {right}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Segmented choice (used by Settings and forms)
// ---------------------------------------------------------------------------

export function ChoiceChip({
  label,
  selected,
  onPress,
  accessibilityHint,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  accessibilityHint?: string;
}) {
  const { colors } = useTheme();
  return (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={{
        minHeight: touchTarget,
        paddingHorizontal: spacing.lg,
        borderRadius: radii.pill,
        borderWidth: hairline,
        borderColor: selected ? colors.primary : colors.line,
        backgroundColor: selected ? colors.surfaceSage : colors.surface,
        justifyContent: 'center',
      }}
      pressedStyle={{ opacity: 0.75 }}
    >
      <Text
        style={{
          ...typeScale.secondary,
          color: colors.ink,
          fontFamily: selected ? fonts.semibold : fonts.medium,
        }}
      >
        {label}
      </Text>
    </PressButton>
  );
}

export function ThemeChoice({
  value,
  onChange,
}: {
  value: ThemePreference;
  onChange: (value: ThemePreference) => void;
}) {
  const options: Array<{ id: ThemePreference; label: string }> = [
    { id: 'system', label: 'System' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ];
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
      {options.map((option) => (
        <ChoiceChip
          key={option.id}
          label={option.label}
          selected={value === option.id}
          onPress={() => onChange(option.id)}
        />
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/** Opens a link only when it is https or on the server's own origin. */
export async function openServerLink(rawUrl: string): Promise<boolean> {
  const baseUrl = getBaseUrl();
  if (!rawUrl) return false;
  const paymentId = paymentRequestIdFromLink(rawUrl);
  if (
    paymentId &&
    (rawUrl.startsWith('/') ||
      /^myagent:\/\//i.test(rawUrl) ||
      (baseUrl !== null &&
        baseUrl !== undefined &&
        rawUrl.startsWith(baseUrl.replace(/\/+$/, ''))))
  ) {
    router.push({ pathname: '/payment/[id]', params: { id: paymentId } });
    return true;
  }
  let absolute: string | null = null;
  if (baseUrl) {
    absolute = resolveAllowedLink(baseUrl, rawUrl);
    if (!absolute) {
      alert('This link cannot be opened', 'Only secure https links and links to your PC can be opened.');
      return false;
    }
  } else if (/^https:\/\//i.test(rawUrl)) {
    absolute = rawUrl;
  } else {
    alert('This link cannot be opened', 'Only secure https links can be opened.');
    return false;
  }
  try {
    await WebBrowser.openBrowserAsync(absolute);
    return true;
  } catch {
    alert('The link did not open', 'Try again in a moment.');
    return false;
  }
}

/** Back that always works, even after a cold deep link with no history. */
export function goBackSafe(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

// ---------------------------------------------------------------------------
// Text input
// ---------------------------------------------------------------------------

export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  secureTextEntry,
  autoCapitalize = 'none',
  multiline,
  error,
  right,
  accessibilityLabel,
  textStyle,
  ...rest
}: TextInputProps & {
  label: string;
  right?: React.ReactNode;
  error?: string;
  textStyle?: StyleProp<TextStyle>;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{label}</Text>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          borderWidth: hairline,
          borderColor: error ? colors.error : colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          paddingLeft: spacing.md,
          minHeight: touchTarget,
        }}
      >
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.inkMuted}
          secureTextEntry={secureTextEntry}
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          multiline={multiline}
          accessibilityLabel={accessibilityLabel ?? label}
          style={[
            {
              flex: 1,
              ...typeScale.message,
              color: colors.ink,
              paddingVertical: spacing.sm,
              paddingHorizontal: 0,
              minHeight: touchTarget,
              textAlignVertical: multiline ? 'top' : 'center',
            },
            textStyle,
          ]}
          {...rest}
        />
        {right}
      </View>
      {error ? <Text style={{ ...typeScale.caption, color: colors.error }}>{error}</Text> : null}
    </View>
  );
}

/** Simple horizontal divider. */
export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  return <View style={[{ height: hairline, backgroundColor: colors.line }, style]} />;
}

export function useMountedRef() {
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  return mounted;
}

export function ScrollContainer({
  children,
  contentStyle,
}: {
  children: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xl }, contentStyle]}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}
