import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';

import {
  Button,
  ChoiceChip,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { alert } from '../lib/alert';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { isolateBidi } from '../lib/bidi';
import { renameEngineText } from '../lib/engine-name';
import {
  CHANNELS_OLDER_SERVER_MESSAGE,
  CHANNELS_PAIRING_ERROR,
  CHANNELS_READ_ERROR,
  CHANNELS_RECONNECT_ERROR,
  CHANNELS_REMOVE_ERROR,
  CHANNELS_SAVE_ERROR,
  CHANNELS_SUBTITLE_DEFAULT,
  channelErrorMessage,
  channelLinkStateLabel,
  channelName,
  channelStatusLabel,
  channelSubtitle,
  isChannelPairingId,
  isChannelsOlderServer,
  pairingCodeFromUrl,
  parseChannelChange,
  parseChannelLinkStatus,
  parseChannelSettings,
  telegramConnectBody,
  whatsappCloudBody,
  whatsappLinkedBody,
} from '../lib/channels';
import type {
  ChannelLinkStatus,
  ChannelProvider,
  ChannelSettings,
  ChannelSetupSummary,
} from '../api/types';

interface ChannelForm {
  botToken: string;
  webhookUrl: string;
  whatsappMode: 'linked' | 'cloud';
  accessToken: string;
  appSecret: string;
  phoneNumberId: string;
  allowedNumber: string;
  verifyToken: string;
  linkedPolicy: boolean;
  cloudPolicy: boolean;
}

const EMPTY_FORM: ChannelForm = {
  botToken: '',
  webhookUrl: '',
  whatsappMode: 'linked',
  accessToken: '',
  appSecret: '',
  phoneNumberId: '',
  allowedNumber: '',
  verifyToken: '',
  linkedPolicy: false,
  cloudPolicy: false,
};

interface PairingCode {
  provider: ChannelProvider;
  url: string;
  code: string | null;
}

function isProvider(value: string): value is ChannelProvider {
  return value === 'telegram' || value === 'whatsapp';
}

function ChannelCard({
  channel,
  editing,
  busy,
  onEdit,
  children,
}: {
  channel: ChannelSetupSummary;
  editing: boolean;
  busy: boolean;
  onEdit: () => void;
  children: React.ReactNode;
}) {
  const { colors } = useTheme();
  const status = channelStatusLabel(channel);
  const name = channelName(channel.provider);
  const details: string[] = [];
  if (channel.accountName) details.push(isolateBidi(channel.accountName));
  if (channel.accountHandle) details.push(isolateBidi(channel.accountHandle));
  if (channel.pairedUser) details.push(`Paired with ${isolateBidi(channel.pairedUser)}`);
  if (channel.pairedUsername) details.push(isolateBidi(`@${channel.pairedUsername.replace(/^@/, '')}`));
  if (channel.webhookUrl) details.push(isolateBidi(channel.webhookUrl));
  return (
    <View
      style={{
        gap: spacing.sm,
        borderWidth: hairline,
        borderColor: editing ? colors.accent : colors.line,
        borderRadius: radii.card,
        padding: spacing.md,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <Text style={{ ...typeScale.message, color: colors.ink }}>{name}</Text>
        <Text style={{ ...typeScale.caption, color: status === 'Connected' ? colors.accent : colors.inkMuted }}>
          {status}
        </Text>
      </View>
      {details.length > 0 ? (
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{details.join(' · ')}</Text>
      ) : null}
      {channel.error ? (
        <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
          {renameEngineText(channel.error)}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {!channel.managed ? (
          <Button
            label={channel.enabled ? 'Configure' : 'Connect'}
            variant="outline"
            fullWidth={false}
            disabled={busy}
            onPress={onEdit}
            accessibilityHint={`Opens the ${name} setup form`}
          />
        ) : null}
        {children}
      </View>
    </View>
  );
}

function ChannelsContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();

  const [settings, setSettings] = useState<ChannelSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<ChannelProvider | null>(null);
  const [form, setForm] = useState<ChannelForm>(EMPTY_FORM);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [whatsappLink, setWhatsappLink] = useState<ChannelLinkStatus | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const mounted = useRef(true);
  const polling = useRef(false);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const load = useCallback(async () => {
    try {
      const raw = await api.getChannelSettings();
      const parsed = parseChannelSettings(raw);
      if (!mounted.current) return;
      if (!parsed) {
        setSettings(null);
        setError(CHANNELS_READ_ERROR);
        return;
      }
      setSettings(parsed);
      setError(null);
      setOlder(false);
    } catch (caught) {
      if (!mounted.current) return;
      if (isChannelsOlderServer(caught)) {
        setOlder(true);
        setError(null);
        setSettings(null);
      } else {
        setError(channelErrorMessage(caught, CHANNELS_READ_ERROR));
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [api]);

  const pollWhatsappLink = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    try {
      const raw = await api.getWhatsappPairing();
      const parsed = parseChannelLinkStatus(raw);
      if (!mounted.current) return;
      if (parsed) {
        setWhatsappLink(parsed);
        setLinkError(null);
      }
    } catch (caught) {
      if (!mounted.current) return;
      if (!isChannelsOlderServer(caught)) {
        setLinkError(channelErrorMessage(caught, CHANNELS_PAIRING_ERROR));
      }
    } finally {
      polling.current = false;
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const whatsappWaiting = Boolean(
    settings?.channels.some(
      (item) => item.provider === 'whatsapp' && item.enabled && item.mode === 'linked',
    ),
  );

  useEffect(() => {
    if (older || !whatsappWaiting) return undefined;
    void pollWhatsappLink();
    const timer = setInterval(() => {
      void pollWhatsappLink();
    }, 4000);
    return () => clearInterval(timer);
  }, [older, whatsappWaiting, pollWhatsappLink]);

  const startEdit = (provider: ChannelProvider) => {
    setError(null);
    setNote(null);
    setEditing((current) => (current === provider ? null : provider));
    setForm(EMPTY_FORM);
    setCopyNote(null);
  };

  const clearSecrets = () =>
    setForm((current) => ({
      ...current,
      botToken: '',
      accessToken: '',
      appSecret: '',
      verifyToken: '',
    }));

  const saveTelegram = async () => {
    if (busy) return;
    setError(null);
    setNote(null);
    const checked = telegramConnectBody({ botToken: form.botToken, webhookUrl: form.webhookUrl });
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy('save:telegram');
    try {
      const raw = await api.saveChannelSettings('telegram', checked.body);
      const change = parseChannelChange(raw);
      clearSecrets();
      if (change?.pairingUrl) {
        setPairing({
          provider: 'telegram',
          url: change.pairingUrl,
          code: pairingCodeFromUrl(change.pairingUrl),
        });
      }
      setNote(
        change?.pairingUrl
          ? 'Telegram is saved. Open the bot and press Start, or copy the pairing code.'
          : 'Telegram is saved.',
      );
      await load();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const saveWhatsappLinked = async () => {
    if (busy) return;
    setError(null);
    setNote(null);
    const checked = whatsappLinkedBody(form.linkedPolicy);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy('save:whatsapp');
    try {
      await api.saveChannelSettings('whatsapp', checked.body);
      setForm((current) => ({ ...current, linkedPolicy: false }));
      setNote('WhatsApp linking started. Scan the code or wait for the link to connect.');
      await load();
      await pollWhatsappLink();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const saveWhatsappCloud = async () => {
    if (busy) return;
    setError(null);
    setNote(null);
    const checked = whatsappCloudBody({
      accessToken: form.accessToken,
      appSecret: form.appSecret,
      phoneNumberId: form.phoneNumberId,
      allowedNumber: form.allowedNumber,
      verifyToken: form.verifyToken,
      webhookUrl: form.webhookUrl,
      policyConfirmed: form.cloudPolicy,
    });
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy('save:whatsapp');
    try {
      await api.saveChannelSettings('whatsapp', checked.body);
      clearSecrets();
      setNote('WhatsApp Cloud API settings are saved.');
      await load();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const reconnect = async (provider: ChannelProvider) => {
    if (busy) return;
    setError(null);
    setNote(null);
    setBusy(`reconnect:${provider}`);
    try {
      await api.reconnectChannel(provider);
      setNote(`${channelName(provider)} reconnected.`);
      await load();
      if (provider === 'whatsapp' && whatsappWaiting) await pollWhatsappLink();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_RECONNECT_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const startTelegramPairing = async () => {
    if (busy) return;
    setError(null);
    setNote(null);
    setCopyNote(null);
    setBusy('pairing:telegram');
    try {
      const raw = await api.startTelegramPairing();
      const change = parseChannelChange(raw);
      if (change?.pairingUrl) {
        const code = pairingCodeFromUrl(change.pairingUrl);
        setPairing({ provider: 'telegram', url: change.pairingUrl, code });
        setNote(
          code
            ? 'New Telegram pairing code ready. It works for 15 minutes.'
            : 'New Telegram pairing link ready. It works for 15 minutes.',
        );
      } else {
        setNote('Telegram pairing was restarted.');
      }
      await load();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_PAIRING_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const restartWhatsappPairing = async () => {
    if (busy) return;
    const pairingId = whatsappLink?.pairingId;
    if (!isChannelPairingId(pairingId)) {
      setError('Check WhatsApp pairing first to get the current pairing.');
      return;
    }
    setError(null);
    setNote(null);
    setBusy('whatsapp:restart');
    try {
      const raw = await api.restartWhatsappPairing(pairingId);
      const parsed = parseChannelLinkStatus(raw);
      if (parsed) setWhatsappLink(parsed);
      setLinkError(null);
      setNote('WhatsApp pairing restarted. Scan the new code in WhatsApp.');
      await load();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_PAIRING_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const startWhatsappPhonePairing = async () => {
    if (busy) return;
    setError(null);
    setNote(null);
    setCopyNote(null);
    setBusy('whatsapp:phone');
    try {
      const raw = await api.startWhatsappPhonePairing();
      const change = parseChannelChange(raw);
      if (change?.pairingUrl) {
        const code = pairingCodeFromUrl(change.pairingUrl);
        setPairing({ provider: 'whatsapp', url: change.pairingUrl, code });
        setNote(
          code
            ? 'WhatsApp phone pairing code ready. It works for 15 minutes.'
            : 'WhatsApp phone pairing link ready. It works for 15 minutes.',
        );
      } else {
        setNote('WhatsApp phone pairing was restarted.');
      }
      await load();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_PAIRING_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const runCancelWhatsappPairing = async (pairingId: string) => {
    if (busy) return;
    setError(null);
    setNote(null);
    setBusy('whatsapp:cancel');
    try {
      await api.cancelWhatsappPairing(pairingId);
      setWhatsappLink(null);
      setNote('WhatsApp pairing was cancelled.');
      await load();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_PAIRING_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmCancelWhatsappPairing = () => {
    const pairingId = whatsappLink?.pairingId;
    if (!isChannelPairingId(pairingId) || busy) return;
    alert(
      'Cancel WhatsApp pairing?',
      'This stops the current WhatsApp link setup. You can start again later.',
      [
        { text: 'Keep pairing', style: 'cancel' },
        {
          text: 'Cancel pairing',
          style: 'destructive',
          onPress: () => {
            void runCancelWhatsappPairing(pairingId);
          },
        },
      ],
    );
  };

  const removeChannel = async (provider: ChannelProvider) => {
    if (busy) return;
    setError(null);
    setNote(null);
    setBusy(`remove:${provider}`);
    try {
      await api.removeChannelSettings(provider);
      if (pairing?.provider === provider) setPairing(null);
      if (provider === 'whatsapp') {
        setWhatsappLink(null);
        setLinkError(null);
      }
      if (editing === provider) setEditing(null);
      setNote(`${channelName(provider)} is disconnected.`);
      await load();
    } catch (caught) {
      setError(channelErrorMessage(caught, CHANNELS_REMOVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmRemove = (provider: ChannelProvider) => {
    if (busy) return;
    const name = channelName(provider);
    alert(
      `Disconnect ${name}?`,
      `My Agent will stop receiving messages on ${name}. Your saved ${name} setup on the phone is removed. You can connect again later.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: () => {
            void removeChannel(provider);
          },
        },
      ],
    );
  };

  const copyPairing = async (value: string) => {
    try {
      await Clipboard.setStringAsync(value);
      if (mounted.current) setCopyNote(value === pairing?.code ? 'Pairing code copied.' : 'Pairing link copied.');
    } catch {
      if (mounted.current) setCopyNote('Could not copy. Select the code and copy it by hand.');
    }
  };

  const subtitle = settings ? channelSubtitle(settings) : CHANNELS_SUBTITLE_DEFAULT;
  const channels = settings?.channels ?? [];
  const pairingForTelegram = pairing?.provider === 'telegram' ? pairing : null;
  const pairingForWhatsapp = pairing?.provider === 'whatsapp' ? pairing : null;
  const whatsappChannel = channels.find((item) => item.provider === 'whatsapp');

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Channels" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
          <View style={{ gap: spacing.sm }}>
            <Secondary>{subtitle}</Secondary>
            <Secondary>
              Connect Telegram, WhatsApp and other channels to talk to My Agent. My Agent must be
              running on your PC to receive messages.
            </Secondary>
          </View>

          {loading ? (
            <Secondary>Loading…</Secondary>
          ) : older ? (
            <Secondary>{CHANNELS_OLDER_SERVER_MESSAGE}</Secondary>
          ) : error && !settings ? (
            <View style={{ gap: spacing.sm }}>
              <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
                {error}
              </Text>
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label="Try again"
                  variant="outline"
                  fullWidth={false}
                  onPress={() => {
                    setLoading(true);
                    void load();
                  }}
                />
              </View>
            </View>
          ) : settings ? (
            <>
              {!settings.ready ? (
                <Text style={{ ...typeScale.caption, color: colors.attention }}>
                  The secure key store needs local setup before you can save a channel.
                </Text>
              ) : null}
              {channels.length === 0 ? (
                <Secondary>No channels are saved yet.</Secondary>
              ) : null}
              {channels.map((channel) => {
                const provider = channel.provider;
                const editable = isProvider(provider);
                const name = channelName(provider);
                const cardBusy = busy !== null;
                return (
                  <View key={provider} style={{ gap: spacing.sm }}>
                    <ChannelCard
                      channel={channel}
                      editing={editing === provider}
                      busy={cardBusy}
                      onEdit={() => {
                        if (editable) startEdit(provider);
                      }}
                    >
                      {channel.enabled ? (
                        <Button
                          label="Reconnect"
                          variant="outline"
                          fullWidth={false}
                          loading={busy === `reconnect:${provider}`}
                          disabled={cardBusy && busy !== `reconnect:${provider}`}
                          onPress={() => {
                            if (editable) void reconnect(provider);
                          }}
                          accessibilityHint={`Reconnects ${name}`}
                        />
                      ) : null}
                      {editable && provider === 'telegram' && channel.enabled && !channel.managed ? (
                        <Button
                          label="New pairing code"
                          variant="outline"
                          fullWidth={false}
                          loading={busy === 'pairing:telegram'}
                          disabled={cardBusy && busy !== 'pairing:telegram'}
                          onPress={() => void startTelegramPairing()}
                          accessibilityHint="Starts a new Telegram pairing code"
                        />
                      ) : null}
                      {editable && provider === 'whatsapp' && channel.enabled && channel.mode === 'linked' ? (
                        <Button
                          label="Check pairing"
                          variant="outline"
                          fullWidth={false}
                          loading={busy === 'whatsapp:check'}
                          disabled={cardBusy && busy !== 'whatsapp:check'}
                          onPress={() => void pollWhatsappLink()}
                          accessibilityHint="Reads the current WhatsApp linking state"
                        />
                      ) : null}
                      {channel.enabled && !channel.managed && editable ? (
                        <Button
                          label="Disconnect"
                          variant="outline"
                          fullWidth={false}
                          disabled={cardBusy}
                          onPress={() => confirmRemove(provider)}
                          accessibilityHint={`Asks for confirmation, then disconnects ${name}`}
                        />
                      ) : null}
                    </ChannelCard>

                    {editing === provider && editable ? (
                      <View
                        style={{
                          gap: spacing.sm,
                          borderWidth: hairline,
                          borderColor: colors.line,
                          borderRadius: radii.card,
                          padding: spacing.md,
                        }}
                      >
                        <Heading>{channel.enabled ? `Configure ${name}` : `Connect ${name}`}</Heading>
                        {provider === 'telegram' ? (
                          <>
                            <Secondary>
                              Paste the bot token from BotFather. It is kept in a masked field and
                              is never shown again.
                            </Secondary>
                            <Field
                              label="Bot token"
                              value={form.botToken}
                              onChangeText={(value) => setForm((current) => ({ ...current, botToken: value }))}
                              placeholder="123456789:AAF…"
                              secureTextEntry
                              autoCapitalize="none"
                              autoCorrect={false}
                              maxLength={8192}
                            />
                            <Field
                              label="Public webhook URL (optional)"
                              value={form.webhookUrl}
                              onChangeText={(value) => setForm((current) => ({ ...current, webhookUrl: value }))}
                              placeholder="https://your-domain.example/api/webhooks/telegram"
                              autoCapitalize="none"
                              autoCorrect={false}
                              maxLength={2048}
                            />
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                              <Button
                                label="Connect Telegram"
                                variant="outline"
                                fullWidth={false}
                                loading={busy === 'save:telegram'}
                                disabled={cardBusy && busy !== 'save:telegram'}
                                onPress={() => void saveTelegram()}
                                accessibilityHint="Verifies and saves the Telegram bot token"
                              />
                              <Button
                                label="Cancel"
                                variant="ghost"
                                fullWidth={false}
                                disabled={cardBusy}
                                onPress={() => setEditing(null)}
                              />
                            </View>
                          </>
                        ) : (
                          <>
                            <Secondary>
                              Linked mode connects your personal WhatsApp like WhatsApp Web. Meta
                              Cloud API mode uses a business sender number.
                            </Secondary>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                              <ChoiceChip
                                label="Linked (QR)"
                                selected={form.whatsappMode === 'linked'}
                                onPress={() => setForm((current) => ({ ...current, whatsappMode: 'linked' }))}
                              />
                              <ChoiceChip
                                label="Meta Cloud API"
                                selected={form.whatsappMode === 'cloud'}
                                onPress={() => setForm((current) => ({ ...current, whatsappMode: 'cloud' }))}
                              />
                            </View>
                            {form.whatsappMode === 'linked' ? (
                              <>
                                <View
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: spacing.md,
                                    minHeight: 48,
                                  }}
                                >
                                  <Text style={{ ...typeScale.caption, color: colors.ink, flex: 1 }}>
                                    I accept the small risk from linking WhatsApp and the WhatsApp
                                    terms of service.
                                  </Text>
                                  <Switch
                                    accessibilityLabel="Accept WhatsApp linking policy"
                                    value={form.linkedPolicy}
                                    onValueChange={(value) =>
                                      setForm((current) => ({ ...current, linkedPolicy: value }))
                                    }
                                    trackColor={{ false: colors.line, true: colors.surfaceSage }}
                                    thumbColor={form.linkedPolicy ? colors.accent : colors.inkMuted}
                                  />
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                                  <Button
                                    label="Connect WhatsApp"
                                    variant="outline"
                                    fullWidth={false}
                                    loading={busy === 'save:whatsapp'}
                                    disabled={cardBusy && busy !== 'save:whatsapp'}
                                    onPress={() => void saveWhatsappLinked()}
                                    accessibilityHint="Starts WhatsApp linked pairing"
                                  />
                                  <Button
                                    label="Cancel"
                                    variant="ghost"
                                    fullWidth={false}
                                    disabled={cardBusy}
                                    onPress={() => setEditing(null)}
                                  />
                                </View>
                              </>
                            ) : (
                              <>
                                <Field
                                  label="Business access token"
                                  value={form.accessToken}
                                  onChangeText={(value) =>
                                    setForm((current) => ({ ...current, accessToken: value }))
                                  }
                                  secureTextEntry
                                  autoCapitalize="none"
                                  autoCorrect={false}
                                  maxLength={4096}
                                />
                                <Field
                                  label="Meta app secret"
                                  value={form.appSecret}
                                  onChangeText={(value) =>
                                    setForm((current) => ({ ...current, appSecret: value }))
                                  }
                                  secureTextEntry
                                  autoCapitalize="none"
                                  autoCorrect={false}
                                  maxLength={32}
                                />
                                <Field
                                  label="Business phone number ID"
                                  value={form.phoneNumberId}
                                  onChangeText={(value) =>
                                    setForm((current) => ({ ...current, phoneNumberId: value }))
                                  }
                                  keyboardType="number-pad"
                                  maxLength={30}
                                />
                                <Field
                                  label="Your WhatsApp number"
                                  value={form.allowedNumber}
                                  onChangeText={(value) =>
                                    setForm((current) => ({ ...current, allowedNumber: value }))
                                  }
                                  placeholder="7 to 15 digits without +"
                                  keyboardType="number-pad"
                                  maxLength={15}
                                />
                                <Field
                                  label="Webhook verification token"
                                  value={form.verifyToken}
                                  onChangeText={(value) =>
                                    setForm((current) => ({ ...current, verifyToken: value }))
                                  }
                                  secureTextEntry
                                  autoCapitalize="none"
                                  autoCorrect={false}
                                  maxLength={256}
                                />
                                <Field
                                  label="Public webhook URL (optional)"
                                  value={form.webhookUrl}
                                  onChangeText={(value) =>
                                    setForm((current) => ({ ...current, webhookUrl: value }))
                                  }
                                  placeholder="https://your-domain.example/api/webhooks/whatsapp"
                                  autoCapitalize="none"
                                  autoCorrect={false}
                                  maxLength={2048}
                                />
                                <View
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: spacing.md,
                                    minHeight: 48,
                                  }}
                                >
                                  <Text style={{ ...typeScale.caption, color: colors.ink, flex: 1 }}>
                                    I checked that my use is allowed under the WhatsApp business
                                    terms.
                                  </Text>
                                  <Switch
                                    accessibilityLabel="Accept WhatsApp business terms"
                                    value={form.cloudPolicy}
                                    onValueChange={(value) =>
                                      setForm((current) => ({ ...current, cloudPolicy: value }))
                                    }
                                    trackColor={{ false: colors.line, true: colors.surfaceSage }}
                                    thumbColor={form.cloudPolicy ? colors.accent : colors.inkMuted}
                                  />
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                                  <Button
                                    label="Save WhatsApp"
                                    variant="outline"
                                    fullWidth={false}
                                    loading={busy === 'save:whatsapp'}
                                    disabled={cardBusy && busy !== 'save:whatsapp'}
                                    onPress={() => void saveWhatsappCloud()}
                                    accessibilityHint="Verifies and saves the WhatsApp Cloud API settings"
                                  />
                                  <Button
                                    label="Cancel"
                                    variant="ghost"
                                    fullWidth={false}
                                    disabled={cardBusy}
                                    onPress={() => setEditing(null)}
                                  />
                                </View>
                              </>
                            )}
                          </>
                        )}
                      </View>
                    ) : null}

                    {provider === 'telegram' && pairingForTelegram ? (
                      <View
                        style={{
                          gap: spacing.sm,
                          borderWidth: hairline,
                          borderColor: colors.line,
                          borderRadius: radii.card,
                          padding: spacing.md,
                        }}
                      >
                        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                          Telegram pairing code
                        </Text>
                        <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
                          {pairingForTelegram.code ?? isolateBidi(pairingForTelegram.url)}
                        </Text>
                        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                          Open your bot in Telegram and press Start. This code works for 15 minutes.
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                          <Button
                            label="Copy code"
                            variant="outline"
                            fullWidth={false}
                            onPress={() => void copyPairing(pairingForTelegram.code ?? pairingForTelegram.url)}
                            accessibilityHint="Copies the Telegram pairing code"
                          />
                        </View>
                      </View>
                    ) : null}

                    {provider === 'whatsapp' && whatsappLink && whatsappChannel?.enabled ? (
                      <View
                        style={{
                          gap: spacing.sm,
                          borderWidth: hairline,
                          borderColor: colors.line,
                          borderRadius: radii.card,
                          padding: spacing.md,
                        }}
                      >
                        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                          WhatsApp pairing
                        </Text>
                        <Text style={{ ...typeScale.message, color: colors.ink }}>
                          {channelLinkStateLabel(whatsappLink.state)}
                        </Text>
                        {whatsappLink.accountName || whatsappLink.accountHandle ? (
                          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                            {[whatsappLink.accountName ? isolateBidi(whatsappLink.accountName) : '', whatsappLink.accountHandle ? isolateBidi(whatsappLink.accountHandle) : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </Text>
                        ) : null}
                        {whatsappLink.error ? (
                          <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                            {renameEngineText(whatsappLink.error)}
                          </Text>
                        ) : null}
                        {whatsappLink.qr ? (
                          <>
                            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                              QR payload (use it in WhatsApp Linked devices):
                            </Text>
                            <Text selectable style={{ ...typeScale.caption, color: colors.ink }}>
                              {isolateBidi(whatsappLink.qr)}
                            </Text>
                          </>
                        ) : null}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                          <Button
                            label="Check pairing"
                            variant="outline"
                            fullWidth={false}
                            disabled={cardBusy}
                            onPress={() => void pollWhatsappLink()}
                            accessibilityHint="Reads the WhatsApp linking state"
                          />
                          {isChannelPairingId(whatsappLink.pairingId) ? (
                            <Button
                              label="Restart pairing"
                              variant="outline"
                              fullWidth={false}
                              loading={busy === 'whatsapp:restart'}
                              disabled={cardBusy && busy !== 'whatsapp:restart'}
                              onPress={() => void restartWhatsappPairing()}
                              accessibilityHint="Restarts WhatsApp pairing with a new code"
                            />
                          ) : null}
                          {isChannelPairingId(whatsappLink.pairingId) &&
                          whatsappLink.state !== 'connected' &&
                          !whatsappChannel.managed ? (
                            <Button
                              label="Cancel pairing"
                              variant="outline"
                              fullWidth={false}
                              disabled={cardBusy}
                              onPress={() => confirmCancelWhatsappPairing()}
                              accessibilityHint="Asks for confirmation, then cancels WhatsApp pairing"
                            />
                          ) : null}
                          {whatsappLink.state === 'connected' && !whatsappChannel.managed ? (
                            <Button
                              label="Pair with phone"
                              variant="outline"
                              fullWidth={false}
                              loading={busy === 'whatsapp:phone'}
                              disabled={cardBusy && busy !== 'whatsapp:phone'}
                              onPress={() => void startWhatsappPhonePairing()}
                              accessibilityHint="Starts WhatsApp phone pairing"
                            />
                          ) : null}
                        </View>
                      </View>
                    ) : null}

                    {provider === 'whatsapp' && pairingForWhatsapp ? (
                      <View
                        style={{
                          gap: spacing.sm,
                          borderWidth: hairline,
                          borderColor: colors.line,
                          borderRadius: radii.card,
                          padding: spacing.md,
                        }}
                      >
                        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                          WhatsApp phone pairing code
                        </Text>
                        <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
                          {pairingForWhatsapp.code ?? isolateBidi(pairingForWhatsapp.url)}
                        </Text>
                        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                          Send this code from your phone in WhatsApp. It works for 15 minutes.
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                          <Button
                            label="Copy code"
                            variant="outline"
                            fullWidth={false}
                            onPress={() => void copyPairing(pairingForWhatsapp.code ?? pairingForWhatsapp.url)}
                            accessibilityHint="Copies the WhatsApp pairing code"
                          />
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              })}

              {error ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
                  {error}
                </Text>
              ) : null}
              {linkError ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                  {linkError}
                </Text>
              ) : null}
              {note ? <Secondary>{note}</Secondary> : null}
              {copyNote ? <Secondary>{copyNote}</Secondary> : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Refresh channels"
                  variant="outline"
                  fullWidth={false}
                  loading={busy === 'refresh'}
                  disabled={busy !== null && busy !== 'refresh'}
                  onPress={() => {
                    setBusy('refresh');
                    void load().finally(() => {
                      if (mounted.current) setBusy(null);
                    });
                  }}
                  accessibilityHint="Reloads all channels from your PC"
                />
              </View>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function ChannelsScreen() {
  return (
    <RequireSession>
      <ChannelsContent />
    </RequireSession>
  );
}
