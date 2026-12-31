import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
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
} from '../components/ui';
import { Markdown } from '../components/Markdown';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { renameEngineText } from '../lib/engine-name';
import {
  PRIVACY_LOCAL_STORAGE_TEXT,
  PRIVACY_NO_NOTICE_TEXT,
  configurationSummary,
  isTrustOlderServer,
  parsePrivacyNotice,
  parsePublicConfiguration,
  trustErrorMessage,
} from '../lib/trust';
import type { PublicConfiguration } from '../api/types';

function SectionNotice({ text }: { text: string }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={{
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        padding: spacing.md,
      }}
    >
      <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>{text}</Text>
    </View>
  );
}

function PrivacyContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeLoading, setNoticeLoading] = useState(true);
  const [noticeError, setNoticeError] = useState<string | null>(null);
  const [noticeOlder, setNoticeOlder] = useState(false);

  const [config, setConfig] = useState<PublicConfiguration | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [configOlder, setConfigOlder] = useState(false);

  const loadNotice = useCallback(async () => {
    setNoticeLoading(true);
    setNoticeError(null);
    setNoticeOlder(false);
    try {
      const parsed = parsePrivacyNotice(await api.getPrivacy());
      if (!mounted.current) return;
      if (!parsed) {
        setNotice(null);
        setNoticeError('The server sent a privacy notice the app could not read.');
        return;
      }
      setNotice(parsed.content);
    } catch (caught) {
      if (!mounted.current) return;
      setNotice(null);
      if (isTrustOlderServer(caught)) setNoticeOlder(true);
      else setNoticeError(trustErrorMessage(caught, 'Could not load the privacy notice.'));
    } finally {
      if (mounted.current) setNoticeLoading(false);
    }
  }, [api]);

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    setConfigError(null);
    setConfigOlder(false);
    try {
      const parsed = parsePublicConfiguration(await api.getConfiguration());
      if (!mounted.current) return;
      if (!parsed) {
        setConfig(null);
        setConfigError('The server sent configuration the app could not read.');
        return;
      }
      setConfig(parsed);
    } catch (caught) {
      if (!mounted.current) return;
      setConfig(null);
      if (isTrustOlderServer(caught)) setConfigOlder(true);
      else setConfigError(trustErrorMessage(caught, 'Could not read the server configuration.'));
    } finally {
      if (mounted.current) setConfigLoading(false);
    }
  }, [api]);

  const loadAll = useCallback(async () => {
    await Promise.all([loadNotice(), loadConfig()]);
    if (mounted.current) setLoading(false);
  }, [loadNotice, loadConfig]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const header = <ScreenHeader title="Privacy" onBack={goBackSafe} />;

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        {header}
        <SkeletonRows rows={8} />
      </SafeAreaView>
    );
  }

  const configLines = configurationSummary(config);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      {header}
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
      >
        <View style={{ gap: spacing.sm }}>
          <Heading>Privacy notice</Heading>
          {noticeLoading ? (
            <Caption>Loading the privacy notice…</Caption>
          ) : noticeOlder ? (
            <SectionNotice text="Update My Agent on your PC to read the privacy notice here." />
          ) : noticeError ? (
            <ErrorState message={noticeError} onRetry={() => void loadNotice()} retryLabel="Try again" />
          ) : notice ? (
            <View style={{ gap: spacing.sm }}>
              <Markdown text={renameEngineText(notice)} />
            </View>
          ) : (
            <Secondary>{PRIVACY_NO_NOTICE_TEXT}</Secondary>
          )}
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>Storage on this phone</Heading>
          <Secondary>{PRIVACY_LOCAL_STORAGE_TEXT}</Secondary>
          <Secondary>
            Your access key goes only in the request header to your own server. It is never put in a
            web address or shared file.
          </Secondary>
        </View>

        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
          <Heading>This PC right now</Heading>
          {configLoading ? (
            <Caption>Loading configuration…</Caption>
          ) : configOlder ? (
            <SectionNotice text="Update My Agent on your PC to see its configuration here." />
          ) : configError ? (
            <ErrorState message={configError} onRetry={() => void loadConfig()} retryLabel="Try again" />
          ) : configLines.length > 0 ? (
            configLines.map((line, index) => (
              <Secondary key={`${index}:${line}`}>{line}</Secondary>
            ))
          ) : (
            <Secondary>No public configuration is reported.</Secondary>
          )}
          {!configOlder && !configLoading ? (
            <View style={{ flexDirection: 'row' }}>
              <Button
                label="Reload"
                variant="outline"
                fullWidth={false}
                onPress={() => {
                  void loadNotice();
                  void loadConfig();
                }}
                accessibilityHint="Reads the privacy notice and configuration again"
              />
            </View>
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export default function PrivacyScreen() {
  return (
    <RequireSession>
      <PrivacyContent />
    </RequireSession>
  );
}
