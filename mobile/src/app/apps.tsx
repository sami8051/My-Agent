import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  EmptyState,
  ErrorState,
  OfflineBar,
  ScreenHeader,
  SearchField,
  Secondary,
  SkeletonRows,
  goBackSafe,
  openServerLink,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { KeyboardAvoider } from '../components/Keyboard';
import { AppLogo } from '../components/AppLogo';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type { CatalogApp, Connection } from '../api/types';
import { alert } from '../lib/alert';

function ConnectedRow({
  connection,
  busy,
  onDisconnect,
}: {
  connection: Connection;
  busy: boolean;
  onDisconnect: () => void;
}) {
  const { colors } = useTheme();
  const account = connection.accountName || connection.accountEmail || '';
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        minHeight: 64,
        borderTopWidth: hairline,
        borderColor: colors.line,
      }}
    >
      <AppLogo
        name={connection.name || connection.slug}
        logoUrl={connection.logoUrl}
        slug={connection.slug}
        size={40}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
          {connection.name || connection.slug}
        </Text>
        <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {connection.status === 'connected' ? `Connected${account ? ` · ${account}` : ''}` : connection.status === 'disconnected' ? 'Disconnected' : 'Not connected'}
        </Text>
      </View>
      {connection.status === 'connected' && connection.connectionId ? (
        <Button
          label="Disconnect"
          variant="outline"
          fullWidth={false}
          loading={busy}
          onPress={onDisconnect}
          accessibilityHint={`Disconnects ${connection.name || connection.slug}`}
        />
      ) : null}
    </View>
  );
}

function AppsContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow, refreshTick, fillComposer, setReplyTo } = useApp();
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [disconnectSlug, setDisconnectSlug] = useState<string | null>(null);
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const mounted = useRef(true);
  const pollToken = useRef(0);

  useEffect(
    () => () => {
      mounted.current = false;
      pollToken.current += 1;
    },
    [],
  );

  const load = useCallback(
    async (onlyConnections = false) => {
      try {
        if (onlyConnections) {
          const list = await api.getApps();
          setConnections(list ?? []);
        } else {
          const [list, apps] = await Promise.all([api.getApps(), api.getAppCatalog()]);
          setConnections(list ?? []);
          setCatalog(apps ?? []);
        }
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not load apps.');
      }
    },
    [api],
  );

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const connectedRows = useMemo(
    () => (connections ?? []).filter((connection) => connection.status !== 'not_configured' && connection.status !== 'disconnected'),
    [connections],
  );
  const connectedBySlug = useMemo(() => {
    const map = new Map<string, Connection>();
    for (const connection of connections ?? []) {
      if (connection.status === 'connected') map.set(connection.slug, connection);
    }
    return map;
  }, [connections]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = catalog ?? [];
    if (!needle) return list;
    return list.filter((app) => {
      const haystack = `${app.name} ${app.slug} ${app.description ?? ''} ${(app.categories ?? []).join(' ')}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [catalog, query]);

  const askInChat = (name: string) => {
    setReplyTo(null);
    fillComposer(`Connect ${name}`);
    router.navigate('/');
  };

  const offerChat = (title: string, message: string, name: string) => {
    alert(title, message, [
      { text: 'Close', style: 'cancel' },
      { text: 'Ask in chat', onPress: () => askInChat(name) },
    ]);
  };

  const waitForConnection = useCallback(
    async (slug: string, name: string) => {
      const token = ++pollToken.current;
      setWaitingFor(name);
      const deadline = Date.now() + 120_000;
      try {
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          if (!mounted.current || token !== pollToken.current) return;
          try {
            const list = await api.getApps();
            if (!mounted.current || token !== pollToken.current) return;
            setConnections(list ?? []);
            if ((list ?? []).some((item) => item.slug === slug && item.status === 'connected')) {
              void refreshNow();
              return;
            }
          } catch {
            // Keep trying until the deadline; the browser trip can drop the network briefly.
          }
        }
        if (mounted.current && token === pollToken.current) {
          offerChat(
            `Still waiting for ${name}`,
            'The sign-in did not finish in two minutes. Try again, or ask My Agent in chat to connect it.',
            name,
          );
        }
      } finally {
        if (mounted.current && token === pollToken.current) setWaitingFor(null);
      }
    },
    [api, refreshNow],
  );

  const connect = async (app: CatalogApp) => {
    if (busySlug) return;
    setBusySlug(app.slug);
    try {
      const response = await api.connectApp(app.slug);
      if (!response?.url) throw new Error('The server did not return a sign-in address.');
      const opened = await openServerLink(response.url);
      if (!mounted.current) return;
      setBusySlug(null);
      if (!opened) return;
      await waitForConnection(app.slug, app.name);
    } catch (caught) {
      if (!mounted.current) return;
      const message = caught instanceof Error ? caught.message : 'Try again.';
      offerChat(`Could not connect ${app.name}`, message, app.name);
    } finally {
      if (mounted.current) setBusySlug(null);
    }
  };

  const disconnect = (connection: Connection) => {
    if (!connection.connectionId || disconnectSlug) return;
    const name = connection.name || connection.slug;
    alert(`Disconnect ${name}?`, 'My Agent will no longer be able to use this account until you connect it again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: async () => {
          setDisconnectSlug(connection.slug);
          try {
            await api.disconnectApp(connection.slug, connection.connectionId as string);
            await load(true);
            void refreshNow();
          } catch (caught) {
            alert(`Could not disconnect ${name}`, caught instanceof Error ? caught.message : 'Try again.');
          } finally {
            if (mounted.current) setDisconnectSlug(null);
          }
        },
      },
    ]);
  };

  const header = (
    <View style={{ gap: spacing.md, paddingTop: spacing.md, paddingBottom: spacing.sm }}>
      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.xs }}>
        <Secondary>Connect the apps My Agent can use for you. Sign-in happens in your browser.</Secondary>
        {waitingFor ? (
          <View
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              backgroundColor: colors.surfaceSage,
              borderRadius: radii.card,
              padding: spacing.md,
              marginTop: spacing.xs,
            }}
          >
            <ActivityIndicator color={colors.accent} />
            <Text style={{ ...typeScale.secondary, color: colors.ink, flex: 1 }}>
              Finish signing in to {waitingFor} in the browser. This screen updates by itself.
            </Text>
          </View>
        ) : null}
      </View>

      {connectedRows.length > 0 ? (
        <View>
          <Text style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>
            Your apps
          </Text>
          {connectedRows.map((connection) => (
            <ConnectedRow
              key={`${connection.slug}:${connection.connectionId ?? 'none'}`}
              connection={connection}
              busy={disconnectSlug === connection.slug}
              onDisconnect={() => disconnect(connection)}
            />
          ))}
        </View>
      ) : null}

      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm, paddingTop: spacing.sm }}>
        <Text style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}>All apps</Text>
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder="Search apps"
          accessibilityLabel="Search apps"
        />
        {catalog ? (
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
            {filtered.length} of {catalog.length} apps
          </Text>
        ) : null}
      </View>
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Apps" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
      {catalog === null && !error ? (
        <View>
          {header}
          <SkeletonRows rows={7} />
        </View>
      ) : error && catalog === null ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(app) => app.slug}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={9}
          removeClippedSubviews
          ListHeaderComponent={header}
          ListEmptyComponent={
            error ? (
              <ErrorState message={error} onRetry={() => void load()} />
            ) : query.trim() ? (
              <EmptyState
                title="No apps match"
                body="Try a shorter search, or ask My Agent in chat to connect the app you need."
              />
            ) : (
              <EmptyState title="No apps on this server" body="This server has no app catalog to show." />
            )
          }
          renderItem={({ item }) => {
            const connected = connectedBySlug.has(item.slug);
            const busy = busySlug === item.slug;
            return (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.sm,
                  minHeight: 64,
                  borderTopWidth: hairline,
                  borderColor: colors.line,
                }}
              >
                <AppLogo name={item.name} logoUrl={item.logoUrl} slug={item.slug} size={40} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                    {item.name}
                  </Text>
                  {item.description ? (
                    <Text numberOfLines={2} style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {item.description}
                    </Text>
                  ) : null}
                  {connected ? (
                    <Text style={{ ...typeScale.caption, color: colors.accent }}>Connected</Text>
                  ) : null}
                </View>
                {connected ? null : (
                  <Button
                    label="Connect"
                    variant="outline"
                    fullWidth={false}
                    loading={busy}
                    disabled={busySlug !== null && !busy}
                    onPress={() => void connect(item)}
                    accessibilityHint={`Starts sign-in for ${item.name} in your browser`}
                  />
                )}
              </View>
            );
          }}
          contentContainerStyle={{ paddingBottom: spacing.xl }}
        />
      )}
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function AppsScreen() {
  return (
    <RequireSession>
      <AppsContent />
    </RequireSession>
  );
}
