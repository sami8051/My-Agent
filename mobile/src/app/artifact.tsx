import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { ScreenHeader, Button, ErrorState, Secondary, goBackSafe, openServerLink } from '../components/ui';
import {
  buildHostPageDetails,
  injectReplyScript,
  type PageTheme,
} from '../lib/my-apps-host';
import {
  BRIDGE_CALL_TIMEOUT_MS,
  answerBridgeCall,
  bridgeCallWaitsForOwner,
  createBridgeGate,
  parseBridgeMessage,
  refusalReply,
  withTimeout,
  type BridgeHandlers,
} from '../lib/my-apps-bridge';
import {
  createHtmlStorageSession,
  type HtmlStorageMap,
  type HtmlStorageSession,
} from '../lib/html-storage';
import { readHtmlStorage, writeHtmlStorage } from '../state/html-storage';
import { darkPalette, lightPalette } from '../theme/tokens';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type { Artifact, ArtifactVersion } from '../api/types';
import { ApiError } from '../api/client';
import { alert } from '../lib/alert';
import { formatBytes, formatRelative } from '../lib/format';
import {
  VERSION_CONFLICT_MESSAGE,
  canSaveEdit,
  deleteFileQuestion,
  filePreviewKind,
  fileVersionLabel,
  parseDelimited,
  previewSupport,
} from '../lib/files';
import { serverUrlFor } from '../lib/address';
import { getBaseUrl } from '../api/session';
import { isImageMime, pictureFromArtifact, type PictureContext } from '../lib/picture';
import { registerPictureRow } from '../lib/picture-row';

const TEXT_PREVIEW_LIMIT = 40_000;
const MONO = Platform.select({ android: 'monospace', ios: 'Menlo', default: 'monospace' });

function isHtmlFile(mimeType: string, name: string): boolean {
  return mimeType.toLowerCase().split(';')[0]?.trim() === 'text/html' || /\.html?$/i.test(name);
}

function isTextType(mimeType: string, name: string): boolean {
  if (isHtmlFile(mimeType, name)) return false;
  const kind = filePreviewKind(mimeType, name);
  return kind === 'text' || kind === 'table' || kind === 'code';
}

const HTML_PAGE_THEME: PageTheme = {
  light: {
    bg: lightPalette.background,
    surface: lightPalette.surface,
    ink: lightPalette.ink,
    muted: lightPalette.inkMuted,
    line: lightPalette.line,
    accent: lightPalette.accent,
    onAccent: lightPalette.onPrimary,
    danger: lightPalette.error,
  },
  dark: {
    bg: darkPalette.background,
    surface: darkPalette.surface,
    ink: darkPalette.ink,
    muted: darkPalette.inkMuted,
    line: darkPalette.line,
    accent: darkPalette.accent,
    onAccent: darkPalette.onPrimary,
    danger: darkPalette.error,
  },
};

interface WebViewHandle {
  injectJavaScript: (script: string) => void;
}

const HtmlWebView = WebView as unknown as React.ComponentType<{
  ref?: React.Ref<WebViewHandle>;
  source: { html: string; baseUrl?: string };
  style?: object;
  originWhitelist?: string[];
  onMessage?: (event: WebViewMessageEvent) => void;
  javaScriptEnabled?: boolean;
  setSupportMultipleWindows?: boolean;
}>;

function htmlHandlers(session: HtmlStorageSession | null): BridgeHandlers {
  const unsupported = async () => {
    throw new Error('Unknown method.');
  };
  return {
    items: unsupported,
    add: unsupported,
    update: unsupported,
    remove: unsupported,
    info: unsupported,
    run: unsupported,
    picture: unsupported,
    addPicture: unsupported,
    open: async (url: string) => {
      await openServerLink(url);
      return true;
    },
    ...(session ? session.handlers : {}),
  };
}

function ArtifactContent() {
  const params = useLocalSearchParams<{
    id?: string;
    title?: string;
    name?: string;
    mimeType?: string;
    size?: string;
    url?: string;
  }>();
  const { colors, scheme } = useTheme();
  const {
    serverUrl,
    downloadArtifact,
    readArtifactText,
    openArtifact,
    shareArtifact,
    fillComposer,
    setReplyTo,
    api,
  } = useApp();

  const title = typeof params.title === 'string' && params.title ? params.title : 'File';
  const name = typeof params.name === 'string' && params.name ? params.name : 'file';
  const mimeType = typeof params.mimeType === 'string' ? params.mimeType : 'application/octet-stream';
  const size = Number(params.size ?? 0) || 0;
  const url = typeof params.url === 'string' ? params.url : '';
  const artifact: Artifact = {
    id: typeof params.id === 'string' ? params.id : url,
    name,
    mimeType,
    size,
    url,
  };

  const isImage = isImageMime(mimeType, name);
  const isHtml = isHtmlFile(mimeType, name);
  const isText = isTextType(mimeType, name);
  const previewKind = filePreviewKind(mimeType, name);
  const support = previewSupport(previewKind);
  const editable = previewKind === 'text' || previewKind === 'table' || previewKind === 'code';
  const [activeId, setActiveId] = useState(artifact.id);
  const [currentName, setCurrentName] = useState(name);
  const [record, setRecord] = useState<Artifact | null>(null);
  const [versions, setVersions] = useState<ArtifactVersion[] | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameText, setRenameText] = useState(name);
  const [editOpen, setEditOpen] = useState(false);
  const [editText, setEditText] = useState('');
  const [saving, setSaving] = useState(false);
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [htmlText, setHtmlText] = useState<string | null>(null);
  const [htmlStorage, setHtmlStorage] = useState<HtmlStorageMap | null>(null);
  const baseUrl = serverUrl ?? getBaseUrl();
  const safeUrl = url && baseUrl ? serverUrlFor(baseUrl, url) : null;
  const [localUri, setLocalUri] = useState<string | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(isImage || isText || isHtml);
  const [busyAction, setBusyAction] = useState<'open' | 'share' | null>(null);
  const webViewRef = useRef<WebViewHandle | null>(null);
  const gateRef = useRef(createBridgeGate());
  const storageSessionRef = useRef<HtmlStorageSession | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!url) {
      setPreviewLoading(false);
      setPreviewError('This file has no address.');
      return undefined;
    }
    if (!safeUrl) {
      setPreviewLoading(false);
      setPreviewError('This file link is not on your server, so it was not opened.');
      return undefined;
    }
    (async () => {
      try {
        if (isImage) {
          const file = await downloadArtifact(artifact);
          if (!cancelled) setLocalUri(file.uri);
        } else if (isHtml) {
          const [html, stored] = await Promise.all([
            readArtifactText(artifact),
            readHtmlStorage(baseUrl ?? '', artifact.id),
          ]);
          if (!cancelled) {
            setHtmlText(html);
            setHtmlStorage(stored);
          }
        } else if (isText) {
          const text = await readArtifactText(artifact);
          if (!cancelled) {
            setTextPreview(
              text.length > TEXT_PREVIEW_LIMIT
                ? `${text.slice(0, TEXT_PREVIEW_LIMIT)}\n\n… The rest of the file is cut in this preview. Share or open it to read all of it.`
                : text,
            );
          }
        }
      } catch (error) {
        if (!cancelled) {
          setPreviewError(error instanceof Error ? error.message : 'The preview could not be loaded.');
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // The artifact params do not change while this screen is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, safeUrl, isImage, isHtml, isText]);

  // One storage session per open HTML file. Leaving the screen writes the latest values at once.
  useEffect(() => {
    if (!isHtml || htmlStorage === null) return undefined;
    const session = createHtmlStorageSession({
      artifactId: artifact.id,
      initial: htmlStorage,
      save: (values) => writeHtmlStorage(baseUrl ?? '', artifact.id, values),
    });
    storageSessionRef.current = session;
    gateRef.current.open(artifact.id);
    return () => {
      gateRef.current.close();
      storageSessionRef.current = null;
      void session.flush();
    };
    // The session starts once with the values read from the phone; later changes stay in the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHtml, htmlStorage, artifact.id, baseUrl]);

  const hostHtml = useMemo(() => {
    if (!isHtml || htmlText === null || htmlStorage === null) return null;
    return buildHostPageDetails({
      html: htmlText,
      theme: HTML_PAGE_THEME,
      background: colors.background,
      scheme,
      storage: { localStorage: htmlStorage },
    }).html;
  }, [isHtml, htmlText, htmlStorage, colors.background, scheme]);

  const onHtmlMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const raw = event.nativeEvent.data;
      const parsed = parseBridgeMessage(raw);
      if (!parsed.ok) {
        if (!parsed.drop && parsed.id !== null) {
          webViewRef.current?.injectJavaScript(injectReplyScript(refusalReply(parsed.id, parsed.error)));
        }
        return;
      }
      const call = parsed.call;
      const gate = gateRef.current;
      if (gate.appId !== artifact.id) return;
      const callGeneration = gate.generation;
      if (!gate.begin(call)) {
        webViewRef.current?.injectJavaScript(
          injectReplyScript(refusalReply(call.id, 'Too many requests at once. Try again.')),
        );
        return;
      }
      const answer = answerBridgeCall(call, htmlHandlers(storageSessionRef.current));
      const withLimit = bridgeCallWaitsForOwner(call.method)
        ? answer
        : withTimeout(answer, BRIDGE_CALL_TIMEOUT_MS, 'The page took too long to answer. Try again.');
      void withLimit
        .catch((error: unknown) =>
          refusalReply(call.id, error instanceof Error ? error.message : 'The page took too long to answer. Try again.'),
        )
        .then((reply) => {
          if (gate.appId === artifact.id && gate.generation === callGeneration) {
            webViewRef.current?.injectJavaScript(injectReplyScript(reply));
          }
          gate.end(call, callGeneration);
        });
    },
    [artifact.id],
  );

  const openInViewer = useCallback(() => {
    const context: PictureContext = {
      baseUrl: serverUrl ?? baseUrl,
      origin: 'Library',
      botId: null,
      createdAt: null,
    };
    const picture = pictureFromArtifact(artifact, context, { name: title || name, alt: title || name });
    if (!picture) {
      alert('Could not open the picture', 'This picture is not on your server.');
      return;
    }
    const row = registerPictureRow({ pictures: [picture], source: 'library' });
    router.push({ pathname: '/image', params: { row: row.id, id: picture.id } });
  }, [artifact, baseUrl, name, serverUrl, title]);

  const runAction = useCallback(
    async (action: 'open' | 'share') => {
      if (busyAction) return;
      setBusyAction(action);
      try {
        if (action === 'open') await openArtifact(artifact);
        else await shareArtifact(artifact);
      } catch (error) {
        alert(
          action === 'open' ? 'Could not open the file' : 'Could not share the file',
          error instanceof Error ? error.message : 'Try again.',
        );
      } finally {
        setBusyAction(null);
      }
    },
    [artifact, busyAction, openArtifact, shareArtifact],
  );

  useEffect(() => {
    let cancelled = false;
    void api
      .getArtifactMetadata(activeId)
      .then((meta) => {
        if (!cancelled) {
          setRecord(meta);
          setCurrentName(meta.name || name);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeId, api, name]);

  const openVersions = useCallback(async () => {
    setVersionsOpen(true);
    setVersions(null);
    try {
      const result = await api.getArtifactVersions(activeId);
      setVersions(result.versions);
    } catch (error) {
      setVersions([]);
      alert('Could not load versions', error instanceof Error ? error.message : 'Try again.');
    }
  }, [activeId, api]);

  const saveVersion = useCallback(
    async (nextName: string, content: string) => {
      if (saving) return;
      setSaving(true);
      setFileNotice(null);
      try {
        const meta = await api.getArtifactMetadata(activeId);
        const latestVersion = meta.version?.version ?? 1;
        const loadedVersion = record?.version?.version ?? 1;
        if (!canSaveEdit({ loadedVersion, latestVersion })) {
          alert('A newer version exists', VERSION_CONFLICT_MESSAGE);
          return;
        }
        const saved = await api.saveArtifactVersion(activeId, {
          name: nextName,
          type: mimeType,
          bytes: new TextEncoder().encode(content),
        });
        setRecord(saved);
        setActiveId(saved.id);
        setCurrentName(saved.name || nextName);
        setTextPreview(content);
        setFileNotice(`Saved as ${fileVersionLabel(saved.version?.version ?? latestVersion + 1)}.`);
        setRenameOpen(false);
        setEditOpen(false);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          alert('A newer version exists', VERSION_CONFLICT_MESSAGE);
        } else {
          alert('Could not save the file', error instanceof Error ? error.message : 'Try again.');
        }
      } finally {
        setSaving(false);
      }
    },
    [activeId, api, mimeType, record, saving],
  );

  const confirmDelete = useCallback(() => {
    const question = deleteFileQuestion(currentName);
    alert(question.title, question.body, [
      { text: question.cancelLabel, style: 'cancel' },
      {
        text: question.deleteLabel,
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await api.deleteArtifact(activeId);
              goBackSafe();
            } catch (error) {
              alert('Could not delete the file', error instanceof Error ? error.message : 'Try again.');
            }
          })();
        },
      },
    ]);
  }, [activeId, api, currentName]);

  const actionButtons = (
    <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
      <Button
        label="Open"
        onPress={() => void runAction('open')}
        loading={busyAction === 'open'}
        disabled={busyAction === 'share'}
        style={{ flex: 1, minWidth: 140 }}
        accessibilityHint="Opens the file in another app on this phone"
      />
      <Button
        label="Share"
        variant="outline"
        onPress={() => void runAction('share')}
        loading={busyAction === 'share'}
        disabled={busyAction === 'open'}
        style={{ flex: 1, minWidth: 140 }}
        accessibilityHint="Shares the file with another app"
      />
      {isHtml ? (
        <>
          <Button
            label="Open in browser"
            variant="outline"
            onPress={() => {
              if (safeUrl) void openServerLink(safeUrl);
            }}
            style={{ flex: 1, minWidth: 140 }}
          />
          <Button
            label="Make it an app"
            variant="outline"
            onPress={() => {
              setReplyTo(null);
              fillComposer(`Make this file an app in Apps: ${title}`);
              router.navigate('/');
            }}
            style={{ flex: 1, minWidth: 140 }}
          />
        </>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title={title} onBack={goBackSafe} />
      {isHtml ? (
        previewLoading ? (
          <View style={{ flex: 1, paddingVertical: spacing.xxl, alignItems: 'center', gap: spacing.md }}>
            <ActivityIndicator color={colors.accent} accessibilityLabel="Loading preview" />
            <Secondary>Loading preview…</Secondary>
          </View>
        ) : previewError ? (
          <View style={{ padding: spacing.lg }}>
            <ErrorState message={previewError} />
          </View>
        ) : hostHtml ? (
          <View style={{ flex: 1 }}>
            <View
              accessibilityLabel={`${title}, web page`}
              style={{
                flex: 1,
                borderTopWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.background,
              }}
            >
              <HtmlWebView
                ref={webViewRef}
                source={{ html: hostHtml }}
                originWhitelist={['*']}
                javaScriptEnabled
                setSupportMultipleWindows={false}
                style={{ flex: 1, backgroundColor: colors.background }}
                onMessage={onHtmlMessage}
              />
            </View>
            <View
              style={{
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.sm,
                borderTopWidth: hairline,
                borderColor: colors.line,
                backgroundColor: colors.background,
              }}
            >
              {actionButtons}
            </View>
          </View>
        ) : (
          <View style={{ flex: 1 }} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
          <View style={{ gap: 2 }}>
            <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>{currentName}</Text>
            <Secondary>
              {mimeType} · {formatBytes(record?.size ?? size)}
              {record?.version ? ` · ${fileVersionLabel(record.version.version)}` : ''}
            </Secondary>
          </View>

          {previewLoading ? (
            <View style={{ paddingVertical: spacing.xxl, alignItems: 'center', gap: spacing.md }}>
              <ActivityIndicator color={colors.accent} accessibilityLabel="Loading preview" />
              <Secondary>Loading preview…</Secondary>
            </View>
          ) : previewError ? (
            <ErrorState message={previewError} />
          ) : isImage && localUri ? (
            <Pressable
              accessibilityRole="imagebutton"
              accessibilityLabel={`Open ${name} in the viewer`}
              onPress={openInViewer}
              style={{
                borderWidth: hairline,
                borderColor: colors.line,
                borderRadius: radii.card,
                overflow: 'hidden',
                backgroundColor: colors.surfaceSage,
              }}
            >
              <Image
                source={{ uri: localUri }}
                style={{ width: '100%', height: 320 }}
                resizeMode="contain"
                accessibilityLabel={`Preview of ${name}. Tap to open in the viewer.`}
                accessibilityRole="image"
              />
            </Pressable>
          ) : isText && textPreview !== null && previewKind === 'table' ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={true} style={{ borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, backgroundColor: colors.surface }}>
              <View>
                {parseDelimited(textPreview).slice(0, 200).map((row, rowIndex) => (
                  <View key={rowIndex} style={{ flexDirection: 'row', borderTopWidth: rowIndex === 0 ? 0 : hairline, borderColor: colors.line }}>
                    {row.map((cell, cellIndex) => (
                      <View key={cellIndex} style={{ minWidth: 110, paddingHorizontal: spacing.sm, paddingVertical: 8 }}>
                        <Text selectable style={{ ...typeScale.caption, color: rowIndex === 0 ? colors.ink : colors.inkMuted, fontFamily: rowIndex === 0 ? fonts.semibold : fonts.body }}>
                          {cell}
                        </Text>
                      </View>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          ) : isText && textPreview !== null ? (
            <View
              style={{
                borderWidth: hairline,
                borderColor: colors.line,
                borderRadius: radii.card,
                backgroundColor: colors.surface,
                padding: spacing.md,
              }}
            >
              <Text
                selectable
                style={{ fontFamily: MONO, fontSize: 14, lineHeight: 20, color: colors.ink }}
              >
                {textPreview}
              </Text>
            </View>
          ) : (
            <View
              style={{
                borderWidth: hairline,
                borderColor: colors.line,
                borderRadius: radii.card,
                backgroundColor: colors.surface,
                padding: spacing.lg,
                gap: spacing.xs,
              }}
            >
              <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                No preview for this file type
              </Text>
              <Secondary>
                {support.missing || 'This file cannot be shown inside My Agent. Open it in another app on your phone, or share it.'}
              </Secondary>
            </View>
          )}

          {actionButtons}

          {fileNotice ? <Secondary>{fileNotice}</Secondary> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button label="Versions" variant="outline" fullWidth={false} onPress={() => void openVersions()} />
            {editable && textPreview !== null ? (
              <Button
                label="Rename"
                variant="outline"
                fullWidth={false}
                onPress={() => {
                  setRenameText(currentName);
                  setRenameOpen(true);
                  setEditOpen(false);
                }}
              />
            ) : null}
            {editable && textPreview !== null ? (
              <Button
                label="Edit"
                variant="outline"
                fullWidth={false}
                onPress={() => {
                  setEditText(textPreview);
                  setEditOpen(true);
                  setRenameOpen(false);
                }}
              />
            ) : null}
            <Button
              label="Delete"
              variant="outline"
              fullWidth={false}
              onPress={confirmDelete}
              style={{ borderColor: colors.error }}
            />
          </View>
          {renameOpen ? (
            <View style={{ gap: spacing.sm, borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, padding: spacing.md }}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>New name</Text>
              <TextInput
                value={renameText}
                onChangeText={setRenameText}
                accessibilityLabel="New file name"
                style={{ ...typeScale.message, color: colors.ink, minHeight: 48, borderRadius: radii.input, borderWidth: hairline, borderColor: colors.line, backgroundColor: colors.surface, paddingHorizontal: spacing.md }}
              />
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <Button
                  label="Save name"
                  loading={saving}
                  disabled={!renameText.trim()}
                  onPress={() => void saveVersion(renameText.trim(), textPreview ?? '')}
                  style={{ flex: 1 }}
                />
                <Button label="Cancel" variant="ghost" fullWidth={false} onPress={() => setRenameOpen(false)} />
              </View>
            </View>
          ) : null}
          {editOpen ? (
            <View style={{ gap: spacing.sm, borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, padding: spacing.md }}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Edit file</Text>
              <TextInput
                value={editText}
                onChangeText={setEditText}
                multiline
                accessibilityLabel="File text"
                style={{ fontFamily: MONO, fontSize: 14, lineHeight: 20, color: colors.ink, minHeight: 220, borderRadius: radii.input, borderWidth: hairline, borderColor: colors.line, backgroundColor: colors.background, padding: spacing.sm }}
              />
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <Button
                  label="Save file"
                  loading={saving}
                  onPress={() => void saveVersion(currentName, editText)}
                  style={{ flex: 1 }}
                />
                <Button label="Cancel" variant="ghost" fullWidth={false} onPress={() => setEditOpen(false)} />
              </View>
            </View>
          ) : null}
          {versionsOpen ? (
            <View style={{ gap: spacing.sm, borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, padding: spacing.md }}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Older versions</Text>
              {versions === null ? <Secondary>Loading versions…</Secondary> : null}
              {versions && versions.length === 0 ? <Secondary>This file has no older versions yet.</Secondary> : null}
              {(versions ?? []).map((entry) => (
                <Pressable
                  key={entry.artifact.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${fileVersionLabel(entry.version)}, ${formatRelative(entry.createdAt)}. Open this version.`}
                  onPress={() =>
                    router.push({
                      pathname: '/artifact',
                      params: {
                        id: entry.artifact.id,
                        title,
                        name: entry.artifact.name,
                        mimeType: entry.artifact.mimeType,
                        size: String(entry.artifact.size),
                        url: entry.artifact.url,
                      },
                    })
                  }
                  style={({ pressed }) => ({
                    paddingVertical: spacing.sm,
                    borderTopWidth: hairline,
                    borderColor: colors.line,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                    {fileVersionLabel(entry.version)} · {formatRelative(entry.createdAt)}
                  </Text>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{entry.artifact.name}</Text>
                </Pressable>
              ))}
              <Button label="Close versions" variant="ghost" fullWidth={false} onPress={() => setVersionsOpen(false)} />
            </View>
          ) : null}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

export default function ArtifactScreen() {
  return (
    <RequireSession>
      <ArtifactContent />
    </RequireSession>
  );
}
