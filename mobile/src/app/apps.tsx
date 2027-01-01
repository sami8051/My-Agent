import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  ChoiceChip,
  EmptyState,
  ErrorState,
  Field,
  OfflineBar,
  ScreenHeader,
  SearchField,
  Secondary,
  Sheet,
  SkeletonRows,
  goBackSafe,
  openServerLink,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { KeyboardAvoider } from '../components/Keyboard';
import { AppLogo } from '../components/AppLogo';
import { useApp } from '../state/AppProvider';
import { getBaseUrl } from '../api/session';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type { CatalogApp, Connection, DiscoveryAnswer } from '../api/types';
import { alert } from '../lib/alert';
import { isolateBidi } from '../lib/bidi';
import { renameEngineText } from '../lib/engine-name';
import {
  APPS_FALLBACK_MESSAGE,
  MCP_ACCESS_NOTE,
  MCP_AUTH_OPTIONS,
  MCP_EDIT_NOTE,
  MCP_SECRET_NOTE,
  SETUP_CANCELLED_MESSAGE,
  allowedAuthUrl,
  appsErrorMessage,
  discoveryErrorMessage,
  discoveryIdFromUrl,
  discoveryNextStep,
  hostFromEndpoint,
  isCustomMcpConnection,
  isOlderServerError,
  parseDiscovery,
  parseSetupStatus,
  setupAppFor,
  setupCompleted,
  setupHashForUrl,
  validateMcpName,
  validateMcpServerInput,
  type McpAuthMethod,
} from '../lib/apps-mcp';

function ConnectedRow({
  connection,
  busy,
  onDisconnect,
  onEdit,
}: {
  connection: Connection;
  busy: boolean;
  onDisconnect: () => void;
  onEdit?: () => void;
}) {
  const { colors } = useTheme();
  const account = connection.accountName || connection.accountEmail || '';
  const name = renameEngineText(connection.name || connection.slug);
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
        name={name}
        logoUrl={connection.logoUrl}
        slug={connection.slug}
        connectionId={connection.connectionId}
        size={40}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
          {isolateBidi(name)}
        </Text>
        <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {connection.status === 'connected'
            ? `Connected${account ? ` · ${isolateBidi(account)}` : ''}`
            : connection.status === 'disconnected'
              ? 'Disconnected'
              : 'Not connected'}
        </Text>
      </View>
      {onEdit && connection.status === 'connected' ? (
        <Button
          label="Edit"
          variant="outline"
          fullWidth={false}
          onPress={onEdit}
          accessibilityHint={`Edits ${name}`}
        />
      ) : null}
      {connection.status === 'connected' && connection.connectionId ? (
        <Button
          label="Disconnect"
          variant="outline"
          fullWidth={false}
          loading={busy}
          onPress={onDisconnect}
          accessibilityHint={`Disconnects ${name}`}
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
  const [setupInfo, setSetupInfo] = useState<{
    slug: string;
    name: string;
    hash: string;
    pairingUrl: string;
  } | null>(null);
  const [setupMessage, setSetupMessage] = useState<string | null>(null);

  const [mcpForm, setMcpForm] = useState<
    { mode: 'add' } | { mode: 'edit'; connection: Connection } | null
  >(null);
  const [mcpName, setMcpName] = useState('');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpAuth, setMcpAuth] = useState<McpAuthMethod>('oauth');
  const [mcpToken, setMcpToken] = useState('');
  const [mcpClientId, setMcpClientId] = useState('');
  const [mcpClientIdRequired, setMcpClientIdRequired] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);

  const [discovery, setDiscovery] = useState<{ id: string; name: string } | null>(null);
  const [discoveryData, setDiscoveryData] = useState<DiscoveryAnswer | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [discoveryBusy, setDiscoveryBusy] = useState(false);
  const [discoveryTick, setDiscoveryTick] = useState(0);
  const [discoveryInstanceUrl, setDiscoveryInstanceUrl] = useState('');
  const [discoveryClientId, setDiscoveryClientId] = useState('');
  const [discoveryToken, setDiscoveryToken] = useState('');
  const [discoveryAccountName, setDiscoveryAccountName] = useState('');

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
        setError(appsErrorMessage(caught, 'Could not load apps.'));
      }
    },
    [api],
  );

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const connectedRows = useMemo(
    () =>
      (connections ?? []).filter(
        (connection) => connection.status !== 'not_configured' && connection.status !== 'disconnected',
      ),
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

  const openDiscovery = useCallback((id: string, name: string) => {
    setDiscovery({ id, name });
    setDiscoveryData(null);
    setDiscoveryError(null);
    setDiscoveryBusy(false);
    setDiscoveryInstanceUrl('');
    setDiscoveryClientId('');
    setDiscoveryToken('');
    setDiscoveryAccountName(name);
    setDiscoveryTick((value) => value + 1);
  }, []);

  // Reads the discovery state, and keeps checking while a browser sign-in is open.
  useEffect(() => {
    if (!discovery) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let checks = 0;
    const id = discovery.id;
    async function read(initial: boolean) {
      try {
        const answer = parseDiscovery(await api.getDiscovery(id));
        if (cancelled) return;
        setDiscoveryData(answer);
        setDiscoveryError(null);
        if (initial) {
          if (answer.localAddress) setDiscoveryInstanceUrl(answer.localAddress);
          if (answer.oauthError) setDiscoveryError(renameEngineText(answer.oauthError));
          if (answer.name) setDiscovery({ id, name: answer.name });
          setDiscoveryAccountName((current) => current || answer.name);
        }
        if (answer.oauthStatus === 'connected') {
          await load(true);
          void refreshNow();
        } else if (answer.oauthStatus === 'pending' && checks++ < 60) {
          timer = setTimeout(() => void read(false), 2000);
        }
      } catch (caught) {
        if (cancelled) return;
        setDiscoveryError(discoveryErrorMessage(caught, 'Could not check this connection. Try again.'));
        if (checks++ < 60) timer = setTimeout(() => void read(false), 2000);
      }
    }
    void read(true);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [discovery?.id, discoveryTick, api, load, refreshNow]);

  const waitForConnection = useCallback(
    async (slug: string, name: string, hash: string, pairingUrl: string) => {
      const token = ++pollToken.current;
      setWaitingFor(name);
      setSetupInfo({ slug, name, hash, pairingUrl });
      const deadline = Date.now() + 120_000;
      let olderServer = false;
      let statusNote: string | null = null;
      try {
        try {
          await api.setupReturn({ hash, returnTo: 'desktop' });
        } catch (caught) {
          if (isOlderServerError(caught)) olderServer = true;
        }
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          if (!mounted.current || token !== pollToken.current) return;
          try {
            if (!olderServer) {
              try {
                const answer = await api.getSetupStatus({ hashes: [hash], pairingUrl });
                const status = parseSetupStatus(answer);
                if (setupCompleted(status, hash)) {
                  void refreshNow();
                  return;
                }
                const entry = setupAppFor(status, hash);
                if (entry?.error) statusNote = renameEngineText(entry.error);
              } catch (caught) {
                if (isOlderServerError(caught)) olderServer = true;
              }
            }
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
            statusNote ??
              'The sign-in did not finish in two minutes. Try again, or ask My Agent in chat to connect it.',
            name,
          );
        }
      } finally {
        if (mounted.current && token === pollToken.current) {
          setWaitingFor(null);
          setSetupInfo(null);
        }
      }
    },
    [api, refreshNow],
  );

  const cancelSetup = async () => {
    const info = setupInfo;
    pollToken.current += 1;
    setWaitingFor(null);
    setSetupInfo(null);
    if (info) {
      try {
        await api.setupCancel(info.hash);
      } catch {
        // The setup may have finished already, or the PC may be older.
      }
    }
    if (mounted.current) {
      setSetupMessage(SETUP_CANCELLED_MESSAGE);
      void refreshNow();
    }
  };

  const connect = async (app: CatalogApp) => {
    if (busySlug) return;
    setBusySlug(app.slug);
    setSetupMessage(null);
    try {
      const response = await api.connectApp(app.slug);
      if (!response?.url) throw new Error('The server did not return a sign-in address.');
      const baseUrl = getBaseUrl();
      const discoveryId = discoveryIdFromUrl(response.url, baseUrl);
      if (discoveryId) {
        if (!mounted.current) return;
        setBusySlug(null);
        openDiscovery(discoveryId, response.name || app.name);
        return;
      }
      const verified = allowedAuthUrl(baseUrl, response.url);
      if (!verified) throw new Error('The sign-in address could not be verified.');
      const opened = await openServerLink(response.url);
      if (!mounted.current) return;
      setBusySlug(null);
      if (!opened) return;
      const hash = setupHashForUrl(response.url);
      await waitForConnection(app.slug, app.name, hash, verified);
    } catch (caught) {
      if (!mounted.current) return;
      const message = appsErrorMessage(caught, 'Try again.');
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
            alert(`Could not disconnect ${name}`, appsErrorMessage(caught, 'Try again.'));
          } finally {
            if (mounted.current) setDisconnectSlug(null);
          }
        },
      },
    ]);
  };

  // --- Custom MCP server form ----------------------------------------------

  const openAddMcp = () => {
    setMcpName('');
    setMcpEndpoint('');
    setMcpAuth('oauth');
    setMcpToken('');
    setMcpClientId('');
    setMcpClientIdRequired(false);
    setMcpError(null);
    setMcpBusy(false);
    setMcpForm({ mode: 'add' });
  };

  const openEditMcp = (connection: Connection) => {
    setMcpName(connection.name || connection.slug);
    setMcpEndpoint('');
    setMcpAuth('oauth');
    setMcpToken('');
    setMcpClientId('');
    setMcpClientIdRequired(false);
    setMcpError(null);
    setMcpBusy(false);
    setMcpForm({ mode: 'edit', connection });
  };

  const closeMcpForm = () => {
    if (mcpBusy) return;
    setMcpForm(null);
    setMcpError(null);
    setMcpToken('');
  };

  const submitMcp = async () => {
    if (mcpBusy || !mcpForm) return;
    if (mcpForm.mode === 'edit') {
      const checkedName = validateMcpName(mcpName);
      if (!checkedName.ok) {
        setMcpError(checkedName.error);
        return;
      }
      setMcpBusy(true);
      setMcpError(null);
      try {
        const renamed = await api.updateMcpServer(mcpForm.connection.slug, {
          name: checkedName.value,
        });
        if (!mounted.current) return;
        const nextName = renamed?.name || checkedName.value;
        setConnections((current) =>
          (current ?? []).map((item) =>
            item.slug === mcpForm.connection.slug ? { ...item, name: nextName } : item,
          ),
        );
        setMcpForm(null);
        void refreshNow();
      } catch (caught) {
        if (mounted.current) {
          setMcpError(appsErrorMessage(caught, 'Could not rename this server. Try again.'));
        }
      } finally {
        if (mounted.current) setMcpBusy(false);
      }
      return;
    }
    const checked = validateMcpServerInput({
      name: mcpName,
      endpoint: mcpEndpoint,
      auth: mcpAuth,
      clientIdRequired: mcpAuth === 'oauth' ? mcpClientIdRequired : undefined,
    });
    if (!checked.ok) {
      setMcpError(checked.error);
      return;
    }
    const tokenValue = mcpToken.trim();
    const clientIdValue = mcpAuth === 'oauth' ? mcpClientId.trim() : '';
    setMcpToken('');
    setMcpBusy(true);
    setMcpError(null);
    try {
      const added = await api.addMcpServer(checked.value);
      if (!mounted.current) return;
      setMcpForm(null);
      if (!added?.id) {
        setMcpError('The server did not start the connection. Try again.');
        return;
      }
      if (checked.value.auth !== 'oauth' && tokenValue) {
        try {
          await api.completeDiscovery(added.id, {
            token: tokenValue,
            accountName: hostFromEndpoint(checked.value.endpoint) || added.name,
          });
          if (!mounted.current) return;
          await load(true);
          void refreshNow();
          return;
        } catch (caught) {
          if (!mounted.current) return;
          openDiscovery(added.id, added.name);
          if (clientIdValue) setDiscoveryClientId(clientIdValue);
          setDiscoveryError(discoveryErrorMessage(caught));
          return;
        }
      }
      openDiscovery(added.id, added.name);
      if (clientIdValue) setDiscoveryClientId(clientIdValue);
    } catch (caught) {
      if (mounted.current) {
        setMcpError(appsErrorMessage(caught, 'Could not add this server. Try again.'));
      }
    } finally {
      if (mounted.current) setMcpBusy(false);
    }
  };

  // --- Discovery flow -------------------------------------------------------

  const closeDiscovery = () => {
    if (discoveryBusy) return;
    setDiscovery(null);
    setDiscoveryData(null);
    setDiscoveryError(null);
    setDiscoveryToken('');
  };

  const submitDiscoveryAddress = async () => {
    if (!discovery || discoveryBusy) return;
    const address = discoveryInstanceUrl.trim();
    if (!address) {
      setDiscoveryError('Enter the server address.');
      return;
    }
    const tokenValue = discoveryToken.trim();
    const clientIdValue = discoveryClientId.trim();
    setDiscoveryToken('');
    setDiscoveryBusy(true);
    setDiscoveryError(null);
    try {
      const result = await api.submitDiscoveryInstance(discovery.id, {
        instanceUrl: address,
        ...(tokenValue ? { token: tokenValue } : clientIdValue ? { clientId: clientIdValue } : {}),
        returnTo: 'window',
      });
      if (!mounted.current) return;
      if (result?.url) {
        const verified = allowedAuthUrl(getBaseUrl(), result.url);
        if (!verified) {
          setDiscoveryError('The sign-in address could not be verified.');
          return;
        }
        await openServerLink(verified);
        if (mounted.current) setDiscoveryTick((value) => value + 1);
      } else {
        await load(true);
        void refreshNow();
        setDiscovery(null);
        setDiscoveryData(null);
      }
    } catch (caught) {
      if (mounted.current) {
        setDiscoveryError(discoveryErrorMessage(caught, 'Could not connect this address. Try again.'));
      }
    } finally {
      if (mounted.current) setDiscoveryBusy(false);
    }
  };

  const startDiscoveryAuth = async () => {
    if (!discovery || discoveryBusy) return;
    setDiscoveryBusy(true);
    setDiscoveryError(null);
    try {
      const data = discoveryData;
      const clientId = discoveryClientId.trim();
      const result = await api.authorizeDiscovery(discovery.id, {
        ...(clientId ? { clientId } : {}),
        returnTo: 'window',
        ...(data?.attempt
          ? { restart: true, restartAttempt: data.attempt }
          : {}),
      });
      if (!mounted.current) return;
      const verified = allowedAuthUrl(getBaseUrl(), result?.url ?? '');
      if (!verified) {
        setDiscoveryError('The sign-in address could not be verified.');
        return;
      }
      await openServerLink(verified);
      if (mounted.current) setDiscoveryTick((value) => value + 1);
    } catch (caught) {
      if (mounted.current) {
        setDiscoveryError(discoveryErrorMessage(caught, 'Could not start sign-in. Try again.'));
      }
    } finally {
      if (mounted.current) setDiscoveryBusy(false);
    }
  };

  const submitDiscoveryToken = async () => {
    if (!discovery || discoveryBusy) return;
    const tokenValue = discoveryToken.trim();
    const accountName =
      discoveryAccountName.trim() || discoveryData?.name || discovery.name;
    if (!tokenValue) {
      setDiscoveryError('Enter the access token or key.');
      return;
    }
    setDiscoveryToken('');
    setDiscoveryBusy(true);
    setDiscoveryError(null);
    try {
      await api.completeDiscovery(discovery.id, { token: tokenValue, accountName });
      if (!mounted.current) return;
      await load(true);
      void refreshNow();
      setDiscovery(null);
      setDiscoveryData(null);
    } catch (caught) {
      if (mounted.current) {
        setDiscoveryError(discoveryErrorMessage(caught, 'Could not finish this connection. Try again.'));
      }
    } finally {
      if (mounted.current) setDiscoveryBusy(false);
    }
  };

  const cancelDiscovery = async () => {
    if (!discovery || discoveryBusy) return;
    const link = discoveryData?.authorizationUrl || `/apps?connect=${discovery.id}`;
    setDiscoveryBusy(true);
    try {
      await api.setupCancel(setupHashForUrl(link));
    } catch {
      // The request may have finished already, or the PC may be older.
    }
    if (!mounted.current) return;
    setDiscoveryBusy(false);
    setDiscovery(null);
    setDiscoveryData(null);
    setDiscoveryError(null);
    setDiscoveryToken('');
    setSetupMessage(SETUP_CANCELLED_MESSAGE);
  };

  const discoveryStep = discoveryData ? discoveryNextStep(discoveryData) : null;
  const discoveryDisplayName = renameEngineText(discoveryData?.name || discovery?.name || 'app');
  const discoveryTitle = `Connect ${isolateBidi(discoveryDisplayName)}`;

  const header = (
    <View style={{ gap: spacing.md, paddingTop: spacing.md, paddingBottom: spacing.sm }}>
      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.xs }}>
        <Secondary>Connect the apps My Agent can use for you. Sign-in happens in your browser.</Secondary>
        {setupMessage ? <Secondary>{setupMessage}</Secondary> : null}
        {waitingFor ? (
          <View
            accessibilityLiveRegion="polite"
            style={{
              gap: spacing.sm,
              backgroundColor: colors.surfaceSage,
              borderRadius: radii.card,
              padding: spacing.md,
              marginTop: spacing.xs,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <ActivityIndicator color={colors.accent} />
              <Text style={{ ...typeScale.secondary, color: colors.ink, flex: 1 }}>
                Finish signing in to {isolateBidi(waitingFor)} in the browser. This screen updates by itself.
              </Text>
            </View>
            <Button
              label="Cancel setup"
              variant="outline"
              fullWidth={false}
              onPress={() => void cancelSetup()}
              accessibilityHint={`Cancels the sign-in for ${waitingFor}`}
            />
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
              onEdit={isCustomMcpConnection(connection) ? () => openEditMcp(connection) : undefined}
            />
          ))}
        </View>
      ) : null}

      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm, paddingTop: spacing.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
          <Text style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}>All apps</Text>
          <Button
            label="Add MCP server"
            variant="surface"
            fullWidth={false}
            onPress={openAddMcp}
            accessibilityHint="Adds a custom MCP server by its address"
          />
        </View>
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
                <AppLogo
                  name={item.name}
                  logoUrl={item.logoUrl}
                  slug={item.slug}
                  connectionId={connectedBySlug.get(item.slug)?.connectionId}
                  size={40}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                    {isolateBidi(renameEngineText(item.name))}
                  </Text>
                  {item.description ? (
                    <Text numberOfLines={2} style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {renameEngineText(item.description)}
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

      {mcpForm ? (
        <Sheet
          visible
          onClose={closeMcpForm}
          title={mcpForm.mode === 'edit' ? 'Edit MCP server' : 'Add MCP server'}
          closeDisabled={mcpBusy}
          hasField
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              paddingHorizontal: spacing.lg,
              paddingBottom: spacing.xl,
              gap: spacing.md,
            }}
          >
            <Secondary>{MCP_ACCESS_NOTE}</Secondary>
            <Field
              label="Name"
              value={mcpName}
              onChangeText={setMcpName}
              placeholder="My workspace"
              maxLength={80}
            />
            {mcpForm.mode === 'add' ? (
              <>
                <Field
                  label="Server URL"
                  value={mcpEndpoint}
                  onChangeText={setMcpEndpoint}
                  placeholder="https://example.com/mcp"
                  maxLength={2048}
                />
                <View style={{ gap: spacing.xs }}>
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Authentication</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                    {MCP_AUTH_OPTIONS.map((option) => (
                      <ChoiceChip
                        key={option.value}
                        label={option.label}
                        selected={mcpAuth === option.value}
                        onPress={() => {
                          setMcpAuth(option.value);
                          if (option.value !== 'oauth') setMcpClientIdRequired(false);
                        }}
                      />
                    ))}
                  </View>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                    {MCP_AUTH_OPTIONS.find((option) => option.value === mcpAuth)?.hint}
                  </Text>
                </View>
                {mcpAuth === 'oauth' ? (
                  <>
                    <ChoiceChip
                      label="Needs my own client ID"
                      selected={mcpClientIdRequired}
                      onPress={() => setMcpClientIdRequired((value) => !value)}
                    />
                    {mcpClientIdRequired ? (
                      <Field
                        label="Client ID"
                        value={mcpClientId}
                        onChangeText={setMcpClientId}
                        placeholder="Public client ID"
                        maxLength={500}
                      />
                    ) : null}
                  </>
                ) : (
                  <>
                    <Field
                      label={mcpAuth === 'bearer' ? 'Access token' : 'API key'}
                      value={mcpToken}
                      onChangeText={setMcpToken}
                      placeholder={mcpAuth === 'bearer' ? 'Paste the access token' : 'Paste the API key'}
                      secureTextEntry
                      maxLength={8192}
                    />
                    <Secondary>{MCP_SECRET_NOTE}</Secondary>
                  </>
                )}
              </>
            ) : (
              <>
                <Secondary>{MCP_EDIT_NOTE}</Secondary>
                <View style={{ gap: spacing.xs }}>
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Server</Text>
                  <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                    {isolateBidi(mcpForm.connection.slug)}
                  </Text>
                </View>
              </>
            )}
            {mcpError ? (
              <Text style={{ ...typeScale.secondary, color: colors.error }}>{mcpError}</Text>
            ) : null}
            <Button
              label={
                mcpBusy
                  ? 'Saving…'
                  : mcpForm.mode === 'edit'
                    ? 'Save name'
                    : 'Add server'
              }
              loading={mcpBusy}
              disabled={mcpBusy}
              onPress={() => void submitMcp()}
            />
            <Button label="Close" variant="outline" disabled={mcpBusy} onPress={closeMcpForm} />
          </ScrollView>
        </Sheet>
      ) : null}

      {discovery ? (
        <Sheet visible onClose={closeDiscovery} title={discoveryTitle} closeDisabled={discoveryBusy} hasField>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              paddingHorizontal: spacing.lg,
              paddingBottom: spacing.xl,
              gap: spacing.md,
            }}
          >
            <Secondary>{MCP_ACCESS_NOTE}</Secondary>
            {!discoveryData && !discoveryError ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <ActivityIndicator color={colors.accent} />
                <Secondary>Checking this connection…</Secondary>
              </View>
            ) : null}
            {discoveryData?.paths?.[0]?.endpoint ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {isolateBidi(renameEngineText(discoveryData.paths?.[0]?.endpoint ?? ''))}
              </Text>
            ) : null}
            {discoveryError ? (
              <Text style={{ ...typeScale.secondary, color: colors.error }}>{discoveryError}</Text>
            ) : null}

            {discoveryData && discoveryStep === 'address' ? (
              <>
                <Field
                  label={`Your ${discoveryDisplayName} address`}
                  value={discoveryInstanceUrl}
                  onChangeText={setDiscoveryInstanceUrl}
                  placeholder="https://app.example.com"
                  maxLength={2048}
                />
                <Field
                  label="Client ID (optional)"
                  value={discoveryClientId}
                  onChangeText={setDiscoveryClientId}
                  placeholder="Public client ID"
                  maxLength={500}
                />
                <Field
                  label="Access token (optional)"
                  value={discoveryToken}
                  onChangeText={setDiscoveryToken}
                  placeholder="Paste the access token"
                  secureTextEntry
                  maxLength={8192}
                />
                <Secondary>{MCP_SECRET_NOTE}</Secondary>
                <Button
                  label={discoveryBusy ? 'Checking…' : `Connect ${discoveryDisplayName}`}
                  loading={discoveryBusy}
                  disabled={discoveryBusy}
                  onPress={() => void submitDiscoveryAddress()}
                />
              </>
            ) : null}

            {discoveryData && discoveryStep === 'authorize' ? (
              <>
                <Secondary>
                  {discoveryData.oauthStatus === 'pending'
                    ? 'Finish signing in to your account in the browser. This screen updates by itself.'
                    : 'Sign in to connect your account. My Agent opens the sign-in page in your browser.'}
                </Secondary>
                {discoveryData.oauthStatus === 'pending' ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                    <ActivityIndicator color={colors.accent} />
                    <Secondary>Waiting for sign-in…</Secondary>
                  </View>
                ) : null}
                {discoveryData.paths?.[0]?.clientIdRequired ? (
                  <Field
                    label="Client ID"
                    value={discoveryClientId}
                    onChangeText={setDiscoveryClientId}
                    placeholder="Public client ID"
                    maxLength={500}
                  />
                ) : null}
                <Button
                  label={
                    discoveryBusy
                      ? 'Opening sign-in…'
                      : discoveryData.oauthStatus === 'pending'
                        ? `Open sign-in again for ${discoveryDisplayName}`
                        : `Continue to ${discoveryDisplayName}`
                  }
                  loading={discoveryBusy}
                  disabled={discoveryBusy}
                  onPress={() => void startDiscoveryAuth()}
                />
              </>
            ) : null}

            {discoveryData && discoveryStep === 'complete' ? (
              <>
                <Field
                  label="Account name"
                  value={discoveryAccountName}
                  onChangeText={setDiscoveryAccountName}
                  placeholder="Work account"
                  maxLength={200}
                  autoCapitalize="words"
                />
                <Field
                  label={
                    discoveryData.paths?.[0]?.auth === 'x-api-key'
                      ? 'API key'
                      : 'Access token'
                  }
                  value={discoveryToken}
                  onChangeText={setDiscoveryToken}
                  placeholder="Paste the key or token"
                  secureTextEntry
                  maxLength={8192}
                />
                <Secondary>{MCP_SECRET_NOTE}</Secondary>
                <Button
                  label={discoveryBusy ? 'Checking…' : 'Connect account'}
                  loading={discoveryBusy}
                  disabled={discoveryBusy}
                  onPress={() => void submitDiscoveryToken()}
                />
              </>
            ) : null}

            {discoveryStep === 'connected' ? (
              <>
                <Secondary>Connected.</Secondary>
                <Button label="Done" onPress={closeDiscovery} />
              </>
            ) : null}

            {discoveryStep === 'failed' || discoveryStep === 'cancelled' ? (
              <>
                <Secondary>
                  {discoveryData?.oauthError
                    ? renameEngineText(discoveryData.oauthError)
                    : 'The sign-in did not finish. Try again.'}
                </Secondary>
                {discoveryData?.paths?.[0]?.auth === 'oauth' ? (
                  <Button
                    label="Try again"
                    loading={discoveryBusy}
                    disabled={discoveryBusy}
                    onPress={() => void startDiscoveryAuth()}
                  />
                ) : null}
              </>
            ) : null}

            <Button
              label="Cancel setup"
              variant="outline"
              disabled={discoveryBusy}
              onPress={() => void cancelDiscovery()}
            />
          </ScrollView>
        </Sheet>
      ) : null}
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
