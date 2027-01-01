import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { Menu, MoreVertical, Settings, SquarePen } from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { Sheet } from './ui';
import { FloatingMenu, type FloatingMenuItem } from './FloatingMenu';
import { LivingMark } from './LivingMark';
import { ChatAvatar } from './ChatAvatar';
import { PressButton } from './PressButton';
import { ModelPicker } from './ModelPicker';
import { ChatSettingsForm, MainChatSettings } from './ChatSettings';
import { useApp } from '../state/AppProvider';
import { chatEntryRingState, topBarStatusLabel, type RingState } from '../lib/status';
import { directionStyle, isPersianText } from '../lib/direction';
import { modelShortName } from '../lib/chat-avatar';
import { fitName, ownerName } from '../lib/bidi';
import { headerLine, headerPictureLabel } from '../lib/status-words';
import { CHAT_HEADER_HEIGHT, CHAT_HEADER_PICTURE } from '../lib/chat-header';
import { useSideMenu } from './SideMenu';
import type { ModelsResponse } from '../api/types';

/** A round 40 dp button with a 48 dp touch area. */
function RoundButton({
  label,
  hint,
  onPress,
  children,
}: {
  label: string;
  hint?: string;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={{
        width: touchTarget,
        height: touchTarget,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      pressedStyle={{ opacity: 0.65 }}
    >
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: radii.pill,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surfaceSage,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {children}
      </View>
    </PressButton>
  );
}

/**
 * Top bar of every page. A chat shows a round menu button at the left, the
 * round picture of the chat in the MIDDLE (44 dp) with one small line under it,
 * and a round settings button at the right (TASK-19A 1). Other pages keep the
 * title and the dots menu as before.
 */
export function TopBar({
  ringState,
  title = 'My Agent',
  showChatSwitcher = false,
  models = null,
  settingsSignal = 0,
  modelSignal = 0,
  showNewChat = false,
  statusText = '',
  onStatusPress,
  menuItems,
  menuTitle,
  headerRight,
}: {
  ringState: RingState;
  title?: string;
  showChatSwitcher?: boolean;
  models?: ModelsResponse | null;
  settingsSignal?: number;
  modelSignal?: number;
  showNewChat?: boolean;
  /** What My Agent does now while it works (from the real activity; "Thinking" if unknown). */
  statusText?: string;
  onStatusPress?: () => void;
  /** Rows of the three-dots menu at the right of the page header. */
  menuItems?: FloatingMenuItem[];
  menuTitle?: string;
  /** One clean action at the right of the page header, before the menu. */
  headerRight?: React.ReactNode;
}) {
  const { colors } = useTheme();
  const {
    bots,
    activeBotId,
    api,
    seenReplies,
    appState,
    chat,
    busy,
    online,
    composingChat,
    composingModel,
    startNewChat,
    chooseComposingModel,
  } = useApp();
  const menu = useSideMenu();
  const [pickingComposeModel, setPickingComposeModel] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsBotId, setSettingsBotId] = useState<string | null>(null);
  const [settingsMain, setSettingsMain] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (settingsSignal > 0) {
      setSettingsMain(true);
      setSettingsBotId(null);
      setSettingsOpen(true);
    }
  }, [settingsSignal]);
  useEffect(() => {
    if (modelSignal > 0) {
      setSettingsMain(!activeBotId);
      setSettingsBotId(activeBotId);
      setSettingsOpen(true);
    }
  }, [modelSignal, activeBotId]);

  const label = topBarStatusLabel(ringState);
  const markState = online ? ringState : 'offline';
  const activeBot = activeBotId ? bots.find((bot) => bot.id === activeBotId) ?? null : null;
  const mainStatus = useMemo(
    () => chatEntryRingState({ bot: null, appState, chat, busy: chat.activeBotId === null ? busy : false }),
    [appState, chat, busy],
  );
  void seenReplies;
  void api;
  const titleText = composingChat ? 'New chat' : showChatSwitcher ? activeBot?.name ?? (title || 'My Agent') : title || 'My Agent';
  const modelCaption =
    composingChat && models
      ? modelShortName(models, composingModel ?? models.selection)
      : activeBot && models
        ? modelShortName(models, activeBot.model)
        : '';
  const settingsBot = settingsBotId ? bots.find((bot) => bot.id === settingsBotId) ?? activeBot : activeBot;
  const showMainSettings = settingsMain || !settingsBot;

  const isMainChat = composingChat || !activeBot;
  const chatRing = composingChat ? mainStatus : activeBot ? ringState : mainStatus;
  const workingHere = showChatSwitcher && online && chatRing === 'working';
  const line = showChatSwitcher
    ? headerLine({
        name: titleText,
        model: modelCaption,
        working: workingHere,
        words: statusText,
      })
    : '';
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const lineName = line.startsWith(titleText) ? titleText : line;
  const lineRest = line.slice(lineName.length);
  // The line stands between the buttons on both sides (100 dp each).
  const letterSize = typeScale.caption.fontSize * fontScale;
  const lineWidth = windowWidth - 200;
  const nameWidth = lineWidth - Math.min(lineWidth * 0.65, lineRest.length * letterSize * 0.55);
  const pictureLabel = headerPictureLabel({ name: titleText, line });
  const openDetails = () => {
    if (onStatusPress) onStatusPress();
  };

  const chatPicture = (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={pictureLabel}
      accessibilityHint="Opens the steps, tool and model of the work now"
      onPress={openDetails}
      disabled={!onStatusPress}
      style={{ width: CHAT_HEADER_PICTURE, height: CHAT_HEADER_PICTURE, alignItems: 'center', justifyContent: 'center' }}
      pressedStyle={{ opacity: 0.8 }}
    >
      {isMainChat ? (
        <LivingMark size={CHAT_HEADER_PICTURE} state={online ? chatRing : 'offline'} decorative />
      ) : (
        <View
          style={{
            width: CHAT_HEADER_PICTURE,
            height: CHAT_HEADER_PICTURE,
            borderRadius: CHAT_HEADER_PICTURE / 2,
            borderWidth: hairline,
            borderColor: colors.line,
            backgroundColor: colors.surfaceSage,
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
          }}
        >
          <ChatAvatar
            name={activeBot?.name ?? 'My Agent'}
            avatar={activeBot?.avatar}
            state={chatRing}
            size={CHAT_HEADER_PICTURE}
            selected={false}
          />
        </View>
      )}
    </PressButton>
  );

  const chatLine = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={pictureLabel}
      accessibilityHint="Opens the steps, tool and model of the work now"
      onPress={openDetails}
      disabled={!onStatusPress}
      hitSlop={6}
      style={{ maxWidth: '100%', minHeight: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexShrink: 1 }}
    >
      {/* The name has its own piece: Android cuts a Persian name at the wrong end inside an English line. */}
      <Text
        numberOfLines={1}
        style={{
          ...typeScale.caption,
          color: colors.inkMuted,
          includeFontPadding: false,
          writingDirection: directionStyle(titleText).writingDirection,
          flexShrink: 1,
        }}
      >
        {fitName(lineName, nameWidth, letterSize)}
      </Text>
      {lineRest ? (
        <Text
          numberOfLines={1}
          accessibilityLiveRegion="polite"
          style={{ ...typeScale.caption, color: colors.inkMuted, includeFontPadding: false, maxWidth: '65%' }}
        >
          {lineRest}
        </Text>
      ) : null}
    </Pressable>
  );

  const heading = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1 }}>
      {!showChatSwitcher ? (
        <View style={{ flex: 1, justifyContent: 'center', gap: 1 }}>
          <Text
            numberOfLines={1}
            style={{
              ...typeScale.heading,
              color: colors.ink,
              fontFamily: isPersianText(titleText) ? fonts.persianMedium : fonts.semibold,
              includeFontPadding: false,
              textAlignVertical: 'center',
              flexShrink: 1,
            }}
          >
            {titleText}
          </Text>
          <Text
            numberOfLines={1}
            accessibilityLiveRegion="polite"
            style={{ ...typeScale.caption, color: colors.inkMuted, includeFontPadding: false }}
          >
            {statusText || label}
          </Text>
        </View>
      ) : null}
    </View>
  );

  const settingsButton = (
    <PressButton
      accessibilityRole="button"
      accessibilityLabel={`Chat settings for ${ownerName(titleText, 40)}`}
      accessibilityHint="Opens the settings of this chat"
      onPress={() => {
        setSettingsMain(!activeBotId);
        setSettingsBotId(activeBotId);
        setSettingsOpen(true);
      }}
      style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
      pressedStyle={{ opacity: 0.65 }}
    >
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: radii.pill,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surfaceSage,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Settings size={20} color={colors.ink} strokeWidth={1.75} />
      </View>
    </PressButton>
  );

  const menuButton = (
    <RoundButton
      label="Open menu"
      hint="Opens the side menu with tabs, apps, channels and chats"
      onPress={() => menu.openMenu()}
    >
      <Menu size={20} color={colors.ink} strokeWidth={1.75} />
    </RoundButton>
  );

  // New chat comes back to the first screen as a round button left of Settings
  // (TASK-19C 3). It sits in a slot as wide as the right slot so the picture
  // stays in the middle of the screen.
  const newChatButton = showNewChat ? (
    <RoundButton
      label="New chat"
      hint="Opens an empty new chat"
      onPress={() => {
        startNewChat();
        router.navigate('/');
      }}
    >
      <SquarePen size={20} color={colors.ink} strokeWidth={1.75} />
    </RoundButton>
  ) : null;

  const sideWidth = showNewChat ? touchTarget * 2 : touchTarget;

  return (
    <>
      {showChatSwitcher ? (
        <View
          style={{
            height: CHAT_HEADER_HEIGHT,
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: spacing.xs,
            backgroundColor: 'transparent',
          }}
        >
          <View style={{ width: sideWidth, flexDirection: 'row', alignItems: 'center' }}>
            {menuButton}
          </View>
          <View style={{ flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: 3 }}>
            {chatPicture}
            {chatLine}
          </View>
          <View style={{ width: sideWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' }}>
            {newChatButton}
            {settingsButton}
          </View>
        </View>
      ) : (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.xs,
            paddingLeft: spacing.xs,
            paddingRight: spacing.xs,
            minHeight: 56,
            backgroundColor: colors.background,
          }}
        >
          <PressButton
            accessibilityRole="button"
            accessibilityLabel="Open menu"
            accessibilityHint="Opens the side menu with tabs, apps, channels and chats"
            onPress={() => menu.openMenu()}
            style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
            pressedStyle={{ opacity: 0.65 }}
          >
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: radii.pill,
                borderWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.surfaceSage,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Menu size={20} color={colors.ink} strokeWidth={1.75} />
            </View>
          </PressButton>
          {heading}
          {showNewChat ? (
            <PressButton
              accessibilityRole="button"
              accessibilityLabel="New chat"
              accessibilityHint="Opens an empty new chat"
              onPress={() => {
                startNewChat();
                router.navigate('/');
              }}
              style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
              pressedStyle={{ opacity: 0.65 }}
            >
              <SquarePen size={22} color={colors.ink} strokeWidth={1.75} />
            </PressButton>
          ) : null}
          {headerRight ?? null}
          {menuItems && menuItems.length > 0 ? (
            <PressButton
              accessibilityRole="button"
              accessibilityLabel="More actions"
              onPress={() => setMenuOpen(true)}
              style={{ width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center' }}
              pressedStyle={{ opacity: 0.65 }}
            >
              <MoreVertical size={22} color={colors.ink} strokeWidth={1.75} />
            </PressButton>
          ) : null}
        </View>
      )}

      {menuItems && menuItems.length > 0 ? (
        <FloatingMenu
          visible={menuOpen}
          onClose={() => setMenuOpen(false)}
          items={menuItems}
          title={menuTitle ?? 'Actions'}
        />
      ) : null}
      <Sheet visible={settingsOpen} onClose={() => setSettingsOpen(false)} title="Chat settings" hasField>
        {showMainSettings ? (
          <MainChatSettings
            models={models}
            onClose={() => {
              setSettingsMain(false);
              setSettingsBotId(null);
              setSettingsOpen(false);
            }}
          />
        ) : settingsBot ? (
          <ChatSettingsForm
            key={settingsBot.id}
            bot={settingsBot}
            models={models}
            openModelSignal={modelSignal}
            onClose={() => {
              setSettingsBotId(null);
              setSettingsOpen(false);
            }}
          />
        ) : null}
      </Sheet>
      <Sheet
        visible={pickingComposeModel && Boolean(models)}
        onClose={() => setPickingComposeModel(false)}
        title="Model"
        hasField
      >
        {models ? (
          <ModelPicker
            models={models}
            selected={composingModel ?? models.selection}
            onSelect={(selection) => {
              chooseComposingModel(selection);
              setPickingComposeModel(false);
            }}
          />
        ) : null}
      </Sheet>
    </>
  );
}
