import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  Caption,
  ErrorState,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  SkeletonRows,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { alert } from '../lib/alert';
import { isolateBidi } from '../lib/bidi';
import { toast } from '../lib/toast';
import {
  CHROME_EXPLANATION,
  CHROME_UNAVAILABLE,
  COMPUTER_USE_EXPLANATION,
  COMPUTER_USE_UNAVAILABLE,
  PC_FILES_EXPLANATION,
  chromeConnectHint,
  chromeConnectionSummary,
  computerUseSummary,
  isOlderServerStatus,
  normalizeAllowedHost,
  parseChromeBrowser,
  parseChromeConnectAnswer,
  parseComputerUse,
  parseLocalFilesKeepOut,
  pcErrorMessage,
  permissionLabel,
  permissionStatusText,
  permissionText,
  shownPermissions,
} from '../lib/this-pc';
import type {
  ChromeBrowserState,
  ComputerUseState,
  LocalFilesKeepOut,
} from '../api/types';

type ComputerBusy = 'toggle' | 'stop' | 'permission' | 'remove' | null;
type ChromeBusy = 'toggle' | 'allowAll' | 'connect' | 'disconnect' | 'stop' | 'add' | 'remove' | null;
type KeepOutBusy = 'remove' | null;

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

function ThisPcContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [computerUse, setComputerUse] = useState<ComputerUseState | null>(null);
  const [computerError, setComputerError] = useState<string | null>(null);
  const [computerOlder, setComputerOlder] = useState(false);
  const [computerBusy, setComputerBusy] = useState<ComputerBusy>(null);

  const [chrome, setChrome] = useState<ChromeBrowserState | null>(null);
  const [chromeError, setChromeError] = useState<string | null>(null);
  const [chromeOlder, setChromeOlder] = useState(false);
  const [chromeBusy, setChromeBusy] = useState<ChromeBusy>(null);
  const [connecting, setConnecting] = useState(false);
  const [chromeOpened, setChromeOpened] = useState(false);
  const [hostInput, setHostInput] = useState('');
  const [hostInputError, setHostInputError] = useState<string | null>(null);

  const [keepOut, setKeepOut] = useState<LocalFilesKeepOut | null>(null);
  const [keepOutError, setKeepOutError] = useState<string | null>(null);
  const [keepOutOlder, setKeepOutOlder] = useState(false);
  const [keepOutBusy, setKeepOutBusy] = useState<KeepOutBusy>(null);

  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const failComputer = (caught: unknown) => {
    if (isOlderServerStatus((caught as { status?: number | null })?.status)) {
      setComputerOlder(true);
      setComputerError(null);
    } else {
      setComputerError(pcErrorMessage(caught, 'Could not reach Computer use on your PC.'));
    }
  };
  const failChrome = (caught: unknown) => {
    if (isOlderServerStatus((caught as { status?: number | null })?.status)) {
      setChromeOlder(true);
      setChromeError(null);
    } else {
      setChromeError(pcErrorMessage(caught, 'Could not reach Your Chrome on your PC.'));
    }
  };
  const failKeepOut = (caught: unknown) => {
    if (isOlderServerStatus((caught as { status?: number | null })?.status)) {
      setKeepOutOlder(true);
      setKeepOutError(null);
    } else {
      setKeepOutError(pcErrorMessage(caught, 'Could not read the kept-out folders on your PC.'));
    }
  };

  const loadComputer = useCallback(async () => {
    try {
      const state = parseComputerUse(await api.getComputerUse());
      if (!mounted.current) return;
      setComputerUse(state);
      setComputerError(null);
      setComputerOlder(false);
    } catch (caught) {
      if (!mounted.current) return;
      setComputerUse(null);
      failComputer(caught);
    }
  }, [api]);

  const loadChrome = useCallback(async () => {
    try {
      const state = parseChromeBrowser(await api.getChromeBrowser());
      if (!mounted.current) return;
      setChrome(state);
      setChromeError(null);
      setChromeOlder(false);
      if (state.connected) {
        setConnecting(false);
        setChromeOpened(false);
      }
    } catch (caught) {
      if (!mounted.current) return;
      setChrome(null);
      failChrome(caught);
    }
  }, [api]);

  const loadKeepOut = useCallback(async () => {
    try {
      const state = parseLocalFilesKeepOut(await api.getLocalFilesKeepOut());
      if (!mounted.current) return;
      setKeepOut(state);
      setKeepOutError(null);
      setKeepOutOlder(false);
    } catch (caught) {
      if (!mounted.current) return;
      setKeepOut(null);
      failKeepOut(caught);
    }
  }, [api]);

  const loadAll = useCallback(async () => {
    await Promise.all([loadComputer(), loadChrome(), loadKeepOut()]);
    if (mounted.current) setLoading(false);
  }, [loadComputer, loadChrome, loadKeepOut]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // While the Chrome extension is asked to connect, wait for it as on the PC.
  useEffect(() => {
    if (!connecting || chrome?.connected) return undefined;
    const timer = setInterval(() => {
      void loadChrome();
    }, 2000);
    return () => clearInterval(timer);
  }, [connecting, chrome?.connected, loadChrome]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadAll();
    if (mounted.current) setRefreshing(false);
  };

  // --- Computer use actions ------------------------------------------------

  const saveComputer = async (busy: ComputerBusy, request: () => Promise<unknown>) => {
    if (computerBusy) return;
    setComputerBusy(busy);
    setComputerError(null);
    try {
      const raw = await request();
      const next = parseComputerUse(raw);
      if (!mounted.current) return;
      if (raw && typeof raw === 'object') setComputerUse(next);
      else await loadComputer();
    } catch (caught) {
      if (!mounted.current) return;
      failComputer(caught);
      if (!computerOlder) toast(pcErrorMessage(caught, 'Could not save Computer use.'));
    } finally {
      if (mounted.current) setComputerBusy(null);
    }
  };

  const changeComputerUse = (enabled: boolean) => {
    void saveComputer('toggle', () => api.setComputerUse(enabled));
  };

  const stopComputerUse = () => {
    void saveComputer('stop', () => api.setComputerUse(false)).then(() => {
      if (mounted.current) toast('Computer use is stopped.');
    });
  };

  const requestPermission = (which: 'accessibility' | 'screen') => {
    void saveComputer('permission', () => api.requestComputerPermission(which));
  };

  const confirmRemoveKeptOutApp = (bundle: string) => {
    alert(
      'Let My Agent use this app again?',
      `${isolateBidi(bundle)} is kept out of Computer use. Removing it lets My Agent open it when your request names it or needs it.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () =>
            void saveComputer('remove', () => api.removeComputerKeepOut(bundle)).then(() => {
              if (mounted.current) toast('The app is no longer kept out.');
            }),
        },
      ],
    );
  };

  // --- Your Chrome actions -------------------------------------------------

  const saveChrome = async (
    busy: ChromeBusy,
    request: () => Promise<unknown>,
    options: { connecting?: boolean } = {},
  ): Promise<boolean> => {
    if (chromeBusy) return false;
    setChromeBusy(busy);
    setChromeError(null);
    try {
      const raw = await request();
      const next = parseChromeConnectAnswer(raw);
      if (!mounted.current) return true;
      if (raw && typeof raw === 'object') setChrome(next);
      else await loadChrome();
      if (options.connecting) {
        if (next.opened) setChromeOpened(true);
        if (!next.connected) setConnecting(true);
      }
      return true;
    } catch (caught) {
      if (!mounted.current) return false;
      if (options.connecting) {
        setConnecting(false);
        setChromeOpened(false);
      }
      failChrome(caught);
      if (!chromeOlder) toast(pcErrorMessage(caught, 'Could not save Your Chrome.'));
      return false;
    } finally {
      if (mounted.current) setChromeBusy(null);
    }
  };

  const connectChrome = () => {
    void saveChrome('connect', () => api.connectChromeBrowser(), { connecting: true });
  };

  const disconnectChrome = () => {
    setConnecting(false);
    setChromeOpened(false);
    void saveChrome('disconnect', () => api.disconnectChromeBrowser());
  };

  const stopChrome = () => {
    void saveChrome('stop', () => api.stopChromeBrowser()).then(() => {
      if (mounted.current) toast('The Chrome task is stopped.');
    });
  };

  const addHost = async () => {
    if (chromeBusy) return;
    const checked = normalizeAllowedHost(hostInput);
    if (!checked.ok) {
      setHostInputError(checked.error);
      return;
    }
    if (chrome?.allowedHosts.includes(checked.host)) {
      setHostInputError('This website is already allowed.');
      return;
    }
    setHostInputError(null);
    const ok = await saveChrome('add', () => api.allowChromeHost(checked.host, 'always'));
    if (ok && mounted.current) {
      setHostInput('');
      toast('Website allowed.');
    }
  };

  const removeHost = (host: string) => {
    void saveChrome('remove', () => api.removeChromeHost(host));
  };

  // --- PC files actions ----------------------------------------------------

  const confirmRemoveFolder = (folder: string) => {
    alert(
      'Let My Agent into this folder again?',
      `${isolateBidi(folder)} is kept out of PC files. Removing it lets My Agent open and change files in this folder when your request needs it.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            if (keepOutBusy) return;
            setKeepOutBusy('remove');
            setKeepOutError(null);
            void api
              .removeLocalFilesKeepOut(folder)
              .then((raw) => {
                if (!mounted.current) return;
                if (raw && typeof raw === 'object') setKeepOut(parseLocalFilesKeepOut(raw));
                else void loadKeepOut();
                toast('The folder is no longer kept out.');
              })
              .catch((caught: unknown) => {
                if (!mounted.current) return;
                failKeepOut(caught);
                if (!keepOutOlder) toast(pcErrorMessage(caught, 'Could not change the kept-out folders.'));
              })
              .finally(() => {
                if (mounted.current) setKeepOutBusy(null);
              });
          },
        },
      ],
    );
  };

  const header = <ScreenHeader title="This PC" onBack={goBackSafe} />;

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        {header}
        <SkeletonRows rows={8} />
      </SafeAreaView>
    );
  }

  const switchColors = {
    trackColor: { false: colors.line, true: colors.surfaceSage },
    thumbColor: colors.accent,
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      {header}
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.inkMuted} />}
        >
          {/* ---------------- Computer use ---------------- */}
          <View style={{ gap: spacing.sm }}>
            <Heading>Computer use</Heading>
            <Secondary>{COMPUTER_USE_EXPLANATION}</Secondary>
            {computerOlder ? (
              <SectionNotice text="Update My Agent on your PC to control Computer use from this phone." />
            ) : computerError && !computerUse ? (
              <ErrorState message={computerError} onRetry={() => void loadComputer()} retryLabel="Try again" />
            ) : computerUse ? (
              computerUse.available ? (
                <View style={{ gap: spacing.md }}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: spacing.md,
                      minHeight: touchTarget,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ ...typeScale.message, color: colors.ink }}>Let My Agent use apps on this computer</Text>
                      <Caption>{computerUseSummary(computerUse)}</Caption>
                    </View>
                    <Switch
                      accessibilityLabel="Computer use"
                      value={computerUse.enabled}
                      disabled={computerBusy !== null}
                      onValueChange={changeComputerUse}
                      {...switchColors}
                      thumbColor={computerUse.enabled ? colors.accent : colors.inkMuted}
                    />
                  </View>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                    <Button
                      label="Check permissions"
                      variant="outline"
                      fullWidth={false}
                      disabled={computerBusy !== null}
                      onPress={() => void loadComputer()}
                      accessibilityHint="Reads the permission state from your PC again"
                    />
                    {computerUse.enabled ? (
                      <Button
                        label="Stop now"
                        variant="outline"
                        fullWidth={false}
                        loading={computerBusy === 'stop'}
                        disabled={computerBusy !== null}
                        onPress={stopComputerUse}
                        accessibilityHint="Turns Computer use off and stops any step that is running"
                      />
                    ) : null}
                  </View>
                  {computerUse.enabled ? (
                    <Caption>Stop now turns Computer use off and stops any step that is running.</Caption>
                  ) : null}

                  {computerUse.enabled && computerUse.platform === 'linux' && !computerUse.permissions.ready ? (
                    <Secondary>
                      {computerUse.permissions.sandboxed
                        ? 'Computer use doesn’t work in the Flatpak app yet: its sandbox can’t reach other apps.'
                        : 'My Agent can’t reach the accessibility service on this computer. On Linux, install at-spi2-core, turn on assistive technologies in your desktop’s accessibility settings, then sign out and back in.'}
                    </Secondary>
                  ) : null}

                  {computerUse.enabled &&
                    shownPermissions(computerUse).map((which) => {
                      const status = computerUse.permissions[which];
                      const mac = computerUse.platform === 'darwin';
                      return (
                        <View
                          key={which}
                          style={{
                            gap: spacing.xs,
                            paddingVertical: spacing.sm,
                            borderTopWidth: hairline,
                            borderColor: colors.line,
                          }}
                        >
                          <Text style={{ ...typeScale.message, color: colors.ink }}>{permissionLabel(which)}</Text>
                          <Caption>{permissionText(which)}</Caption>
                          <Text style={{ ...typeScale.secondary, color: status === 'granted' ? colors.accent : colors.inkMuted }}>
                            {permissionStatusText(status)}
                          </Text>
                          {status !== 'granted' && mac ? (
                            <>
                              <Caption>
                                macOS opens System Settings, Privacy & Security; turn on My Agent there, then come back.
                                {which === 'screen'
                                  ? ' If you already turned it on, quit and reopen My Agent; macOS applies it only after a restart.'
                                  : ''}
                              </Caption>
                              <View style={{ flexDirection: 'row' }}>
                                <Button
                                  label="Request permission"
                                  variant="outline"
                                  fullWidth={false}
                                  loading={computerBusy === 'permission'}
                                  disabled={computerBusy !== null}
                                  onPress={() => requestPermission(which)}
                                  accessibilityHint={`Asks your Mac for ${permissionLabel(which)} permission`}
                                />
                              </View>
                            </>
                          ) : status !== 'granted' && !mac ? (
                            <Caption>Not available on this computer. Open the My Agent desktop app to allow it.</Caption>
                          ) : null}
                        </View>
                      );
                    })}

                  <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.md }}>
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Kept out of Computer use</Text>
                    <Caption>My Agent never uses these apps. Tell My Agent to add one; only you can remove it here.</Caption>
                    {computerUse.keptOut.length === 0 ? (
                      <Caption>No apps are kept out.</Caption>
                    ) : (
                      computerUse.keptOut.map((bundle) => (
                        <View
                          key={bundle}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: spacing.md,
                            minHeight: touchTarget,
                          }}
                        >
                          <Text selectable style={{ ...typeScale.message, color: colors.ink, flex: 1 }}>
                            {isolateBidi(bundle)}
                          </Text>
                          <Button
                            label="Remove"
                            variant="outline"
                            fullWidth={false}
                            disabled={computerBusy !== null}
                            onPress={() => confirmRemoveKeptOutApp(bundle)}
                            accessibilityHint={`Removes ${bundle} from the kept-out list after you confirm`}
                          />
                        </View>
                      ))
                    )}
                  </View>

                  {computerError ? (
                    <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
                      {computerError}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <SectionNotice text={COMPUTER_USE_UNAVAILABLE} />
              )
            ) : null}
          </View>

          {/* ---------------- Your Chrome ---------------- */}
          <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
            <Heading>Your Chrome</Heading>
            <Secondary>{CHROME_EXPLANATION}</Secondary>
            {chromeOlder ? (
              <SectionNotice text="Update My Agent on your PC to control Your Chrome from this phone." />
            ) : chromeError && !chrome ? (
              <ErrorState message={chromeError} onRetry={() => void loadChrome()} retryLabel="Try again" />
            ) : chrome ? (
              chrome.available ? (
                <View style={{ gap: spacing.md }}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: spacing.md,
                      minHeight: touchTarget,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ ...typeScale.message, color: colors.ink }}>Use your Chrome browser (on your PC)</Text>
                      <Caption>{chrome.enabled ? chromeConnectionSummary(chrome) : 'Your Chrome is off.'}</Caption>
                    </View>
                    <Switch
                      accessibilityLabel="Use your Chrome browser"
                      value={chrome.enabled}
                      disabled={chromeBusy !== null}
                      onValueChange={(enabled) => {
                        if (!enabled) {
                          setConnecting(false);
                          setChromeOpened(false);
                        }
                        void saveChrome('toggle', () => api.setChromeBrowser({ enabled }));
                      }}
                      {...switchColors}
                      thumbColor={chrome.enabled ? colors.accent : colors.inkMuted}
                    />
                  </View>

                  {chrome.enabled ? (
                    <>
                      <View style={{ gap: spacing.xs }}>
                        <Text accessibilityLiveRegion="polite" style={{ ...typeScale.secondaryMedium, color: chrome.connected ? colors.accent : colors.ink }}>
                          {chromeConnectionSummary(chrome)}
                        </Text>
                        <Caption>
                          {connecting
                            ? chromeOpened
                              ? 'In Chrome, go to chrome://extensions and turn on Developer mode. Then drag the My Agent for Chrome folder that My Agent just opened onto that page, and keep Developer mode on.'
                              : 'Waiting for the Chrome extension to connect…'
                            : chromeConnectHint(chrome)}
                        </Caption>
                      </View>
                      {chrome.extensionError ? <SectionNotice text={chrome.extensionError} /> : null}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                        {chrome.connected ? (
                          <Button
                            label="Disconnect"
                            variant="outline"
                            fullWidth={false}
                            disabled={chromeBusy !== null}
                            onPress={disconnectChrome}
                            accessibilityHint="Disconnects the Chrome extension on your PC"
                          />
                        ) : (
                          <Button
                            label={connecting ? 'Connecting…' : chromeOpened ? 'Open folder again' : 'Connect'}
                            variant="outline"
                            fullWidth={false}
                            loading={chromeBusy === 'connect'}
                            disabled={chromeBusy !== null || !chrome.chromeInstalled}
                            onPress={connectChrome}
                            accessibilityHint="Asks your PC to connect to the Chrome extension"
                          />
                        )}
                        <Button
                          label="Stop"
                          variant="outline"
                          fullWidth={false}
                          loading={chromeBusy === 'stop'}
                          disabled={chromeBusy !== null}
                          onPress={stopChrome}
                          accessibilityHint="Stops the Chrome task that is running now"
                        />
                      </View>

                      {chrome.activeTab ? (
                        <View style={{ gap: 2, paddingTop: spacing.sm, borderTopWidth: hairline, borderColor: colors.line }}>
                          <Caption>Active tab</Caption>
                          <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
                            {isolateBidi(chrome.activeTab.host || chrome.activeTab.url)}
                          </Text>
                          {chrome.activeTab.title ? (
                            <Text selectable style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                              {isolateBidi(chrome.activeTab.title)}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}

                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: spacing.md,
                          minHeight: touchTarget,
                          borderTopWidth: hairline,
                          borderColor: colors.line,
                          paddingTop: spacing.sm,
                        }}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={{ ...typeScale.message, color: colors.ink }}>Allow all public websites</Text>
                          <Caption>
                            {chrome.allowAllSites
                              ? 'My Agent can open and read any public website in Chrome; actions that click, type, or submit go through your approval policy. Turn off to limit Chrome access to specific domains. Local and private network addresses are always blocked.'
                              : 'Only public websites on your allowlist below can be opened in Chrome. Local and private network addresses are always blocked.'}
                          </Caption>
                        </View>
                        <Switch
                          accessibilityLabel="Allow all public websites"
                          value={chrome.allowAllSites}
                          disabled={chromeBusy !== null}
                          onValueChange={(allowAllSites) =>
                            void saveChrome('allowAll', () => api.setChromeBrowser({ allowAllSites }))
                          }
                          {...switchColors}
                          thumbColor={chrome.allowAllSites ? colors.accent : colors.inkMuted}
                        />
                      </View>

                      {!chrome.allowAllSites ? (
                        <>
                          <View style={{ gap: spacing.sm }}>
                            <Field
                              label="Allowed domain"
                              value={hostInput}
                              onChangeText={(text) => {
                                setHostInput(text);
                                if (hostInputError) setHostInputError(null);
                              }}
                              placeholder="vercel.com"
                              error={hostInputError ?? undefined}
                              autoCapitalize="none"
                              keyboardType="url"
                              onSubmitEditing={() => void addHost()}
                              accessibilityHint="Adds a public website My Agent may open and read in your Chrome browser"
                            />
                            <View style={{ flexDirection: 'row' }}>
                              <Button
                                label="Add"
                                variant="outline"
                                fullWidth={false}
                                loading={chromeBusy === 'add'}
                                disabled={chromeBusy !== null || !hostInput.trim()}
                                onPress={() => void addHost()}
                                accessibilityHint="Checks the address, then adds it to the allowed websites"
                              />
                            </View>
                            <Caption>Add domains My Agent is allowed to open and read in your Chrome browser.</Caption>
                          </View>

                          <View style={{ gap: spacing.xs }}>
                            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Allowed websites in Chrome</Text>
                            <Caption>My Agent can open and read these websites in your Chrome browser during requests you start.</Caption>
                            {chrome.allowedHosts.length === 0 ? (
                              <Caption>No websites are allowed yet.</Caption>
                            ) : (
                              chrome.allowedHosts.map((host) => (
                                <View
                                  key={host}
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: spacing.md,
                                    minHeight: touchTarget,
                                  }}
                                >
                                  <Text selectable style={{ ...typeScale.message, color: colors.ink, flex: 1 }}>
                                    {host}
                                  </Text>
                                  <Button
                                    label="Remove"
                                    variant="outline"
                                    fullWidth={false}
                                    disabled={chromeBusy !== null}
                                    onPress={() => removeHost(host)}
                                    accessibilityHint={`Removes Chrome access for ${host}`}
                                  />
                                </View>
                              ))
                            )}
                          </View>
                        </>
                      ) : null}
                    </>
                  ) : null}

                  {chromeError ? (
                    <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
                      {chromeError}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <SectionNotice text={CHROME_UNAVAILABLE} />
              )
            ) : null}
          </View>

          {/* ---------------- PC files ---------------- */}
          <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
            <Heading>PC files</Heading>
            <Secondary>{PC_FILES_EXPLANATION}</Secondary>
            {keepOutOlder ? (
              <SectionNotice text="Update My Agent on your PC to see the kept-out folders from this phone." />
            ) : keepOutError && !keepOut ? (
              <ErrorState message={keepOutError} onRetry={() => void loadKeepOut()} retryLabel="Try again" />
            ) : keepOut ? (
              keepOut.available ? (
                <View style={{ gap: spacing.xs }}>
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Kept out of local files</Text>
                  {keepOut.paths.length === 0 ? (
                    <Caption>No folders are kept out.</Caption>
                  ) : (
                    keepOut.paths.map((folder) => (
                      <View
                        key={folder}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: spacing.md,
                          minHeight: touchTarget,
                        }}
                      >
                        <Text selectable style={{ ...typeScale.message, color: colors.ink, flex: 1 }}>
                          {isolateBidi(folder)}
                        </Text>
                        <Button
                          label="Remove"
                          variant="outline"
                          fullWidth={false}
                          disabled={keepOutBusy !== null}
                          onPress={() => confirmRemoveFolder(folder)}
                          accessibilityHint={`Removes ${folder} from the kept-out folders after you confirm`}
                        />
                      </View>
                    ))
                  )}
                  {keepOutError ? (
                    <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.error }}>
                      {keepOutError}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <SectionNotice text="Local file access works in My Agent on your PC." />
              )
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function ThisPcScreen() {
  return (
    <RequireSession>
      <ThisPcContent />
    </RequireSession>
  );
}
