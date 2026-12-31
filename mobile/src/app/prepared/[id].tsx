import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  Caption,
  ErrorState,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  SkeletonRows,
  goBackSafe,
} from '../../components/ui';
import { RequireSession } from '../../components/TabScreen';
import { useApp } from '../../state/AppProvider';
import { useTheme } from '../../theme/ThemeProvider';
import { fonts, hairline, spacing, type as typeScale } from '../../theme/tokens';
import { renameEngineText } from '../../lib/engine-name';
import { isolateBidi } from '../../lib/bidi';
import { formatRelative } from '../../lib/format';
import {
  isTrustOlderServer,
  parsePreparedIssue,
  preparedStateLabel,
  trustErrorMessage,
} from '../../lib/trust';
import type { PreparedIssue } from '../../api/types';

function PreparedContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const [loading, setLoading] = useState(true);
  const [issue, setIssue] = useState<PreparedIssue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState(false);

  const load = useCallback(async () => {
    if (!id) {
      setLoading(false);
      setError('No prepared work was named.');
      return;
    }
    setLoading(true);
    setError(null);
    setOlder(false);
    try {
      const parsed = parsePreparedIssue(await api.getPrepared(id));
      if (!mounted.current) return;
      if (!parsed) {
        setIssue(null);
        setError('The server sent prepared work the app could not read.');
        return;
      }
      setIssue(parsed);
    } catch (caught) {
      if (!mounted.current) return;
      setIssue(null);
      if (isTrustOlderServer(caught)) setOlder(true);
      else setError(trustErrorMessage(caught, 'Could not load this prepared work.'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [api, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const header = <ScreenHeader title="Prepared work" onBack={goBackSafe} />;

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        {header}
        <SkeletonRows rows={8} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      {header}
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
      >
        {older ? (
          <View
            accessibilityRole="alert"
            style={{ borderWidth: hairline, borderColor: colors.line, padding: spacing.md }}
          >
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              Update My Agent on your PC to see prepared work here.
            </Text>
          </View>
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} retryLabel="Try again" />
        ) : issue ? (
          <View style={{ gap: spacing.sm }}>
            <Heading>{renameEngineText(issue.title)}</Heading>
            <Caption>
              {[preparedStateLabel(issue.state), issue.updatedAt ? formatRelative(issue.updatedAt) : '']
                .filter(Boolean)
                .join(' · ')}
            </Caption>
            {issue.summary ? <Secondary>{renameEngineText(issue.summary)}</Secondary> : null}
            {issue.benefit ? (
              <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                {isolateBidi(renameEngineText(issue.benefit))}
              </Text>
            ) : null}
            {issue.delayCost ? (
              <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                {isolateBidi(renameEngineText(issue.delayCost))}
              </Text>
            ) : null}
            {issue.draft ? (
              <View
                style={{
                  gap: spacing.xs,
                  borderTopWidth: hairline,
                  borderColor: colors.line,
                  paddingTop: spacing.md,
                }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Prepared result</Text>
                <Text selectable style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.body }}>
                  {renameEngineText(issue.draft)}
                </Text>
              </View>
            ) : null}
            {issue.unknowns.length > 0 ? (
              <View style={{ gap: spacing.xs, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.md }}>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Needs checking</Text>
                {issue.unknowns.map((unknown, index) => (
                  <Text key={`${index}:${unknown}`} style={{ ...typeScale.secondary, color: colors.ink }}>
                    {isolateBidi(renameEngineText(unknown))}
                  </Text>
                ))}
              </View>
            ) : null}
            {issue.sources.length > 0 ? (
              <View style={{ gap: spacing.xs, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.md }}>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Sources</Text>
                {issue.sources.map((source) => (
                  <View key={`${source.sourceId}:${source.id}`} style={{ gap: 1 }}>
                    <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                      {source.label}
                    </Text>
                    {source.checkedAt ? (
                      <Caption>Checked {formatRelative(source.checkedAt)}</Caption>
                    ) : null}
                  </View>
                ))}
              </View>
            ) : null}
            <View style={{ flexDirection: 'row' }}>
              <Button
                label="Reload"
                variant="outline"
                fullWidth={false}
                onPress={() => void load()}
                accessibilityHint="Reads this prepared work from your PC again"
              />
            </View>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export default function PreparedScreen() {
  return (
    <RequireSession>
      <PreparedContent />
    </RequireSession>
  );
}
