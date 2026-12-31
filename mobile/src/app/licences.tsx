import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Heading, ScreenHeader, Secondary, goBackSafe } from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, spacing, type as typeScale } from '../theme/tokens';
import { SPEECH_LICENCES } from '../lib/licences';

function LicencesContent() {
  const { colors } = useTheme();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Licences" onBack={goBackSafe} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
        {SPEECH_LICENCES.map((entry) => (
          <View
            key={entry.name}
            style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}
          >
            <Heading>{entry.name}</Heading>
            <Secondary>{entry.licence}</Secondary>
            <Text
              selectable
              style={{ ...typeScale.caption, color: colors.inkMuted, lineHeight: 18 }}
            >
              {entry.text}
            </Text>
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

export default function LicencesScreen() {
  return (
    <RequireSession>
      <LicencesContent />
    </RequireSession>
  );
}
