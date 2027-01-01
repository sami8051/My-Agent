import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { X } from 'lucide-react-native';

import { ApiError } from '../api/client';
import { Button, ScreenHeader, Secondary } from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { directionStyle } from '../lib/direction';
import { formatBytes, formatRelative } from '../lib/format';
import { alert } from '../lib/alert';
import {
  SHARE_FILES_LIMIT,
  canSendShare,
  clearSharedFiles,
  composeShareMessage,
  enqueueOfflineShare,
  getActiveShare,
  loadOfflineShares,
  queuedShareFromIncoming,
  removeOfflineShare,
  saveOfflineShares,
  setActiveShare,
  sharedFileUpload,
  type IncomingSharePayload,
  type QueuedShareItem,
  type SharedFileItem,
} from '../lib/share-target';

const LONG_TEXT_CHARS = 280;
const SAVED_OFFLINE_NOTICE = 'Saved on this phone. Send it when your PC is reachable.';
const OFFLINE_ERROR =
  'Saved on this phone. Send it when your PC is reachable.';

function isNotReachable(caught: unknown): boolean {
  if (caught instanceof ApiError && caught.kind === 'not_reachable') return true;
  const text = caught instanceof Error ? caught.message : '';
  return /network request failed|fetch failed|failed to fetch|not reachable|timed? ?out/i.test(text);
}

function errorText(caught: unknown, fallback: string): string {
  if (caught instanceof Error && caught.message.trim()) return caught.message.trim();
  return fallback;
}

function isImageFile(file: SharedFileItem): boolean {
  return (file.mimeType || '').toLowerCase().startsWith('image/');
}

function protectedUris(list: readonly QueuedShareItem[]): Set<string> {
  const set = new Set<string>();
  for (const item of list) {
    for (const file of item.files) set.add(file.uri);
  }
  return set;
}

function fileLine(file: SharedFileItem): string {
  return file.size > 0 ? `${file.name} (${formatBytes(file.size)})` : file.name;
}

export default function ShareScreen() {
  const { colors } = useTheme();
  const {
    booting,
    sessionReady,
    online,
    bots,
    uploadAttachment,
    sendText,
    openChat,
    fillComposer,
  } = useApp();

  const initialShare = useMemo(() => getActiveShare(), []);
  const [share, setShare] = useState<IncomingSharePayload | null>(initialShare);
  const [files, setFiles] = useState<SharedFileItem[]>(initialShare?.files ?? []);
  const [note, setNote] = useState('');
  const [targetBotId, setTargetBotId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queue, setQueue] = useState<QueuedShareItem[]>([]);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  // Only loads the saved queue. Sending always needs a tap below.
  useEffect(() => {
    let cancelled = false;
    void loadOfflineShares().then((items) => {
      if (!cancelled) setQueue(items);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const targets = useMemo(
    () => [
      { id: null as string | null, name: 'My Agent' },
      ...(bots ?? []).map((bot) => ({ id: bot.id as string | null, name: bot.name || 'Chat' })),
    ],
    [bots],
  );

  const targetName = useMemo(() => {
    const found = targets.find((entry) => entry.id === targetBotId);
    return found ? found.name : 'My Agent';
  }, [targets, targetBotId]);

  const composedText = share
    ? composeShareMessage({ text: share.text, subject: share.subject, note })
    : '';
  const canSend = Boolean(
    share &&
      canSendShare({
        text: share.text,
        subject: share.subject,
        note,
        files,
        confirmedByTap: true,
      }),
  );
  const imageFiles = files.filter(isImageFile);
  const otherFiles = files.filter((file) => !isImageFile(file));
  const sharedText = share?.text ?? '';
  const longText = sharedText.length > LONG_TEXT_CHARS;
  const shownText = expanded || !longText ? sharedText : `${sharedText.slice(0, LONG_TEXT_CHARS).trimEnd()}…`;
  const textDirection = directionStyle(share?.subject || sharedText || note);
  const noteDirection = directionStyle(note || share?.text || share?.subject || '');

  const persistQueue = async (next: QueuedShareItem[]) => {
    if (mounted.current) setQueue(next);
    await saveOfflineShares(next);
  };

  const clearCurrentAndLeave = async (leave: boolean) => {
    if (busy) return;
    const keep = protectedUris(queue);
    const uris = files.map((file) => file.uri).filter((uri) => !keep.has(uri));
    if (uris.length > 0) await clearSharedFiles(uris);
    setActiveShare(null);
    if (mounted.current) {
      setShare(null);
      setFiles([]);
      setNotice(null);
      setError(null);
    }
    if (leave) {
      if (router.canGoBack()) router.back();
      else router.replace('/');
    }
  };

  const removeFile = async (file: SharedFileItem) => {
    if (busy) return;
    const next = files.filter((entry) => entry.uri !== file.uri);
    setFiles(next);
    const current = getActiveShare();
    if (current) setActiveShare({ ...current, files: next });
    if (!protectedUris(queue).has(file.uri)) {
      await clearSharedFiles([file.uri]);
    }
  };

  const saveForLater = async (composed: string): Promise<boolean> => {
    if (!share) return false;
    const item = queuedShareFromIncoming(share, {
      targetBotId,
      targetName,
      note,
      status: 'waiting',
      createdAt: new Date().toISOString(),
    });
    // Keep the composed text exactly as the screen would send it.
    item.text = composed;
    const next = enqueueOfflineShare(queue, item);
    await persistQueue(next);
    if (mounted.current) {
      setShare(null);
      setFiles([]);
      setNote('');
      setNotice(SAVED_OFFLINE_NOTICE);
      setError(null);
    }
    setActiveShare(null);
    return true;
  };

  const send = async () => {
    if (!share || busy) return;
    if (!sessionReady) {
      setError('Connect to your PC first. Your share is kept on this phone.');
      return;
    }
    if (!canSendShare({ text: share.text, subject: share.subject, note, files, confirmedByTap: true })) {
      setError('There is nothing to send. Add a note or keep at least one file.');
      return;
    }
    setBusy('send');
    setError(null);
    setNotice(null);
    try {
      if (!online) {
        await saveForLater(composedText);
        return;
      }
      const artifacts = [];
      for (const file of files) {
        artifacts.push(await uploadAttachment(sharedFileUpload(file)));
      }
      const attachmentIds = artifacts.map((artifact) => artifact.id);
      await openChat(targetBotId);
      await sendText({
        text: composedText,
        attachmentIds: attachmentIds.length ? attachmentIds : undefined,
        attachments: artifacts.length ? artifacts : undefined,
      });
      const uris = files.map((file) => file.uri);
      if (uris.length > 0) await clearSharedFiles(uris);
      setActiveShare(null);
      if (mounted.current) {
        setShare(null);
        setFiles([]);
      }
      router.navigate('/');
    } catch (caught) {
      if (isNotReachable(caught) || !online) {
        await saveForLater(composedText);
      } else if (mounted.current) {
        setError(errorText(caught, 'The share was not sent. Try again.'));
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const openInChat = async () => {
    if (!share || busy) return;
    if (!sessionReady) {
      setError('Connect to your PC first. Your share is kept on this phone.');
      return;
    }
    const hasContent = Boolean(composedText.trim() || files.length > 0);
    if (!hasContent) {
      setError('There is nothing to open in chat. Add a note or keep at least one file.');
      return;
    }
    setBusy('open');
    setError(null);
    setNotice(null);
    try {
      const lines = [composedText];
      if (files.length > 0) {
        lines.push(files.map(fileLine).join('\n'));
      }
      const filled = lines.filter((line) => line.trim().length > 0).join('\n\n');
      await openChat(targetBotId);
      fillComposer(filled);
      const uris = files.map((file) => file.uri);
      if (uris.length > 0) await clearSharedFiles(uris);
      setActiveShare(null);
      if (mounted.current) {
        setShare(null);
        setFiles([]);
      }
      router.navigate('/');
    } catch (caught) {
      if (mounted.current) setError(errorText(caught, 'Could not open the chat. Try again.'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const sendQueued = async (entry: QueuedShareItem) => {
    if (busy) return;
    if (!sessionReady) {
      setError('Connect to your PC first. Your share is kept on this phone.');
      return;
    }
    const key = `queue:${entry.id}`;
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      if (!online) {
        if (mounted.current) setNotice(OFFLINE_ERROR);
        return;
      }
      const artifacts = [];
      for (const file of entry.files) {
        artifacts.push(await uploadAttachment(sharedFileUpload(file)));
      }
      const attachmentIds = artifacts.map((artifact) => artifact.id);
      await openChat(entry.targetBotId);
      await sendText({
        text: entry.text,
        attachmentIds: attachmentIds.length ? attachmentIds : undefined,
        attachments: artifacts.length ? artifacts : undefined,
      });
      const uris = entry.files.map((file) => file.uri);
      if (uris.length > 0) await clearSharedFiles(uris);
      await persistQueue(removeOfflineShare(queue, entry.id));
      if (mounted.current) setNotice('The waiting share was sent.');
    } catch (caught) {
      if (isNotReachable(caught) || !online) {
        if (mounted.current) setNotice(OFFLINE_ERROR);
      } else {
        const reason = errorText(caught, 'The share was not sent.');
        const next = queue.map((item) =>
          item.id === entry.id ? { ...item, status: 'failed' as const, error: reason } : item,
        );
        await persistQueue(next);
        if (mounted.current) setError(reason);
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const discardQueued = async (entry: QueuedShareItem) => {
    if (busy) return;
    const key = `queue:${entry.id}`;
    setBusy(key);
    try {
      const uris = entry.files.map((file) => file.uri);
      if (uris.length > 0) await clearSharedFiles(uris);
      await persistQueue(removeOfflineShare(queue, entry.id));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const cardStyle = {
    borderWidth: hairline,
    borderColor: colors.line,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
    padding: spacing.md,
    gap: spacing.sm,
  } as const;

  const header = (
    <ScreenHeader
      title="Share to My Agent"
      onBack={() => void clearCurrentAndLeave(true)}
    />
  );

  if (booting) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        {header}
        <View style={{ padding: spacing.lg }}>
          <Secondary>Opening My Agent…</Secondary>
        </View>
      </SafeAreaView>
    );
  }

  if (!sessionReady) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
        {header}
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
          <View style={cardStyle}>
            <Text style={{ ...typeScale.heading, color: colors.ink }}>Connect to your PC first</Text>
            <Secondary>
              Your PC is needed to send this share. The shared item stays on this phone while you connect.
            </Secondary>
            <Button label="Connect" onPress={() => router.push('/connect')} />
            <Button
              label="Cancel"
              variant="outline"
              onPress={() => void clearCurrentAndLeave(true)}
            />
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const waitingSection =
    queue.length > 0 ? (
      <View style={{ gap: spacing.sm }}>
        <Text style={{ ...typeScale.heading, color: colors.ink }}>Waiting shares</Text>
        <Secondary>Saved on this phone. Nothing goes out until you tap Send now.</Secondary>
        {queue.map((entry) => {
          const entryDir = directionStyle(entry.text || entry.targetName);
          const key = `queue:${entry.id}`;
          return (
            <View key={entry.id} style={cardStyle}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, writingDirection: entryDir.writingDirection, textAlign: entryDir.textAlign }}>
                {entry.targetName}
              </Text>
              <Text
                selectable
                numberOfLines={3}
                style={{ ...typeScale.secondary, color: colors.inkMuted, writingDirection: entryDir.writingDirection, textAlign: entryDir.textAlign }}
              >
                {entry.text || 'Files only'}
              </Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {[
                  entry.files.length > 0
                    ? `${entry.files.length} ${entry.files.length === 1 ? 'file' : 'files'}`
                    : null,
                  formatRelative(entry.createdAt),
                  entry.status === 'failed' ? 'Needs another try' : 'Waiting',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              {entry.error ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                  {entry.error}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Send now"
                  fullWidth={false}
                  loading={busy === key}
                  disabled={busy !== null && busy !== key}
                  onPress={() => void sendQueued(entry)}
                />
                <Button
                  label="Discard"
                  variant="outline"
                  fullWidth={false}
                  disabled={busy !== null}
                  onPress={() => void discardQueued(entry)}
                />
              </View>
            </View>
          );
        })}
      </View>
    ) : null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      {header}
      <KeyboardAvoider>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xl, gap: spacing.lg }}
        >
          {notice ? (
            <View
              accessibilityRole="alert"
              style={{
                borderWidth: hairline,
                borderColor: colors.line,
                borderRadius: radii.card,
                backgroundColor: colors.surfaceSage,
                padding: spacing.md,
              }}
            >
              <Text style={{ ...typeScale.secondary, color: colors.ink }}>{notice}</Text>
            </View>
          ) : null}

          {error ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
              {error}
            </Text>
          ) : null}

          {share ? (
            <>
              <View style={{ gap: spacing.sm }}>
                <Text style={{ ...typeScale.heading, color: colors.ink }}>What you shared</Text>
                {share.subject && !sharedText.toLowerCase().includes(share.subject.toLowerCase()) ? (
                  <Text
                    selectable
                    style={{
                      ...typeScale.secondaryMedium,
                      color: colors.inkMuted,
                      writingDirection: textDirection.writingDirection,
                      textAlign: textDirection.textAlign,
                    }}
                  >
                    {share.subject}
                  </Text>
                ) : null}
                {sharedText ? (
                  <View style={cardStyle}>
                    <Text
                      selectable
                      style={{
                        ...typeScale.message,
                        color: colors.ink,
                        writingDirection: textDirection.writingDirection,
                        textAlign: textDirection.textAlign,
                      }}
                    >
                      {shownText}
                    </Text>
                    {longText ? (
                      <Button
                        label={expanded ? 'Show less' : 'Show more'}
                        variant="ghost"
                        fullWidth={false}
                        onPress={() => setExpanded((value) => !value)}
                      />
                    ) : null}
                  </View>
                ) : null}

                {imageFiles.length > 0 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                    {imageFiles.map((file) => (
                      <View key={file.uri} style={{ width: 96, height: 96 }}>
                        <Image
                          source={{ uri: file.uri }}
                          accessibilityLabel={`Shared picture ${file.name}`}
                          style={{
                            width: 96,
                            height: 96,
                            borderRadius: radii.card,
                            backgroundColor: colors.surfaceSage,
                          }}
                          resizeMode="cover"
                        />
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Remove ${file.name}`}
                          onPress={() => void removeFile(file)}
                          disabled={busy !== null}
                          hitSlop={6}
                          style={{
                            position: 'absolute',
                            top: 4,
                            right: 4,
                            width: 28,
                            height: 28,
                            borderRadius: 14,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: colors.surface,
                            borderWidth: hairline,
                            borderColor: colors.line,
                          }}
                        >
                          <X size={16} color={colors.ink} strokeWidth={2} />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                ) : null}

                {otherFiles.length > 0 ? (
                  <View style={{ gap: spacing.xs }}>
                    {otherFiles.map((file) => {
                      const fileDir = directionStyle(file.name);
                      return (
                        <View
                          key={file.uri}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: spacing.sm,
                            borderWidth: hairline,
                            borderColor: colors.line,
                            borderRadius: radii.card,
                            backgroundColor: colors.surface,
                            paddingLeft: spacing.md,
                            minHeight: touchTarget,
                          }}
                        >
                          <View style={{ flex: 1, paddingVertical: spacing.sm, gap: 2 }}>
                            <Text
                              numberOfLines={1}
                              style={{
                                ...typeScale.secondaryMedium,
                                color: colors.ink,
                                writingDirection: fileDir.writingDirection,
                                textAlign: fileDir.textAlign,
                              }}
                            >
                              {file.name}
                            </Text>
                            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                              {formatBytes(file.size) || 'File'}
                            </Text>
                          </View>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Remove ${file.name}`}
                            onPress={() => void removeFile(file)}
                            disabled={busy !== null}
                            style={{
                              width: touchTarget,
                              height: touchTarget,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <X size={20} color={colors.inkMuted} strokeWidth={1.75} />
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                ) : null}

                {(share.skippedCount ?? 0) > 0 ? (
                  <Secondary>
                    {share.skippedCount === 1
                      ? '1 item was skipped because it is too large or over the 20 file limit.'
                      : `${share.skippedCount} items were skipped because they are too large or over the ${SHARE_FILES_LIMIT} file limit.`}
                  </Secondary>
                ) : null}
              </View>

              <View style={{ gap: spacing.sm }}>
                <Text style={{ ...typeScale.heading, color: colors.ink }}>Choose a chat</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {targets.map((entry) => {
                    const selected = targetBotId === entry.id;
                    const dir = directionStyle(entry.name);
                    return (
                      <Pressable
                        key={entry.id ?? 'main'}
                        accessibilityRole="button"
                        accessibilityLabel={entry.name}
                        accessibilityState={{ selected }}
                        onPress={() => setTargetBotId(entry.id)}
                        style={{
                          minHeight: touchTarget,
                          paddingHorizontal: spacing.lg,
                          borderRadius: radii.pill,
                          borderWidth: hairline,
                          borderColor: selected ? colors.primary : colors.line,
                          backgroundColor: selected ? colors.surfaceSage : colors.surface,
                          justifyContent: 'center',
                        }}
                      >
                        <Text
                          numberOfLines={1}
                          style={{
                            ...typeScale.secondary,
                            color: colors.ink,
                            fontFamily: selected ? fonts.semibold : fonts.medium,
                            writingDirection: dir.writingDirection,
                            textAlign: dir.textAlign,
                          }}
                        >
                          {entry.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={{ gap: spacing.sm }}>
                <Text style={{ ...typeScale.heading, color: colors.ink }}>Add a note</Text>
                <TextInput
                  value={note}
                  onChangeText={setNote}
                  multiline
                  placeholder="Add a note (optional)"
                  placeholderTextColor={colors.inkMuted}
                  accessibilityLabel="Add a note (optional)"
                  editable={busy === null}
                  style={{
                    ...typeScale.message,
                    color: colors.ink,
                    fontFamily: fonts.body,
                    borderWidth: hairline,
                    borderColor: colors.line,
                    borderRadius: radii.card,
                    backgroundColor: colors.surface,
                    padding: spacing.md,
                    minHeight: 88,
                    textAlignVertical: 'top',
                    writingDirection: noteDirection.writingDirection,
                    textAlign: noteDirection.textAlign,
                  }}
                />
              </View>

              <View style={{ gap: spacing.sm }}>
                <Button
                  label="Send"
                  loading={busy === 'send'}
                  disabled={!canSend || (busy !== null && busy !== 'send')}
                  onPress={() => void send()}
                  accessibilityHint="Sends the shared item to the chosen chat"
                />
                <Button
                  label="Open in chat"
                  variant="outline"
                  loading={busy === 'open'}
                  disabled={busy !== null && busy !== 'open'}
                  onPress={() => void openInChat()}
                  accessibilityHint="Puts the text in the message field without sending"
                />
                <Button
                  label="Cancel"
                  variant="ghost"
                  disabled={busy !== null}
                  onPress={() => void clearCurrentAndLeave(true)}
                />
              </View>
            </>
          ) : (
            <View style={cardStyle}>
              <Text style={{ ...typeScale.heading, color: colors.ink }}>Nothing to share</Text>
              <Secondary>
                Share text, links, pictures or files from another app to send them here.
              </Secondary>
              <Button label="Go to chat" variant="outline" onPress={() => router.navigate('/')} />
            </View>
          )}

          {waitingSection}
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}
