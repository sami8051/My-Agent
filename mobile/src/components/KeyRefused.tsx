// Full-screen notice when the PC refused the saved access key (401).
// It covers every page, including the bottom bar, and offers one button that
// leads to the connect page (TASK-18D 4).
import React from 'react';
import { Modal, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { spacing, type as typeScale } from '../theme/tokens';
import { Button, Secondary, Title } from './ui';
import {
  KEY_REFUSED_BUTTON,
  KEY_REFUSED_MESSAGE,
  KEY_REFUSED_ROUTE,
  KEY_REFUSED_TITLE,
} from '../lib/session-refusal';

export function KeyRefused() {
  const { authError, clearAuthError } = useApp();
  const { colors } = useTheme();
  if (!authError) return null;
  const scanNewCode = () => {
    clearAuthError();
    router.replace(KEY_REFUSED_ROUTE);
  };
  return (
    <Modal
      visible
      transparent={false}
      animationType="none"
      statusBarTranslucent
      onRequestClose={() => undefined}
    >
      <SafeAreaView
        style={{ flex: 1, backgroundColor: colors.background }}
        edges={['top', 'left', 'right', 'bottom']}
      >
        <View
          accessibilityRole="alert"
          style={{
            flex: 1,
            justifyContent: 'center',
            padding: spacing.xl,
            gap: spacing.md,
          }}
        >
          <Title>{KEY_REFUSED_TITLE}</Title>
          <Secondary style={{ ...typeScale.message, color: colors.ink }}>
            {KEY_REFUSED_MESSAGE}
          </Secondary>
          <View style={{ marginTop: spacing.md }}>
            <Button label={KEY_REFUSED_BUTTON} onPress={scanNewCode} />
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}
