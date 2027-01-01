import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { bottomBarClearance } from '../lib/bottom-bar';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as WebBrowser from 'expo-web-browser';
import { ArrowLeft, EllipsisVertical, X } from 'lucide-react-native';

import { Button, ErrorState, IconButton, Secondary, Sheet, goBackSafe } from './ui';
import { BottomFade } from './BottomFade';
import { Mark } from './Mark';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { darkPalette, lightPalette, spacing, hairline, fonts, touchTarget, type as typeScale } from '../theme/tokens';
import { MyAppsError } from '../api/client';
import { alert } from '../lib/alert';
import { ownerName } from '../lib/bidi';
import {
  APP_DELETED_MESSAGE,
  NOT_SET_UP_MESSAGE,
  WRONG_MY_APPS_KEY_MESSAGE,
  afterLiveSuccess,
  base64ToBytes,
  detailMetadataChanged,
  pictureIdFromReference,
  sameActions,
  type MyAppAction,
  type MyAppDetail,
  type MyAppItem,
} from '../lib/my-apps-api';
import {
  buildHostPageDetails,
  buildThemeCss,
  injectChangedScript,
  injectReplyScript,
  injectThemeScript,
  type PageTheme,
} from '../lib/my-apps-host';
import {
  BRIDGE_CALL_TIMEOUT_MS,
  OPEN_QUESTION_MESSAGE,
  answerBridgeCall,
  bridgeCallWaitsForOwner,
  checkOpenUrl,
  createBridgeGate,
  parseBridgeMessage,
  parseFocusMessage,
  parsePageError,
  parsePageEscape,
  refusalReply,
  withTimeout,
  type BridgeCall,
  type BridgeHandlers,
  type Fields,
} from '../lib/my-apps-bridge';
import {
  cacheWithDetail,
  cacheWithItems,
  cacheWithoutApp,
} from '../lib/my-apps-cache';
import {
  buttonKey,
  decideRun,
  isRemembered,
  recordRun,
  rememberButton,
} from '../lib/my-apps-actions';
import { readMyAppsCache, updateMyAppsCache } from '../state/my-apps-cache';
import { useMyAppsLive } from '../state/use-my-apps-live';
import {
  loadButtonRunTimes,
  loadRememberedButtons,
  pruneRememberedButtonsForApp,
  saveButtonRunTimes,
  saveRememberedButtons,
  syncNotifications,
} from '../notifications';
import { getSession } from '../api/session';
import { buildMyAppWidgetPayload, syncMyAppWidget } from '../lib/widgets.ts';
import {
  PICTURE_MAX_BYTES,
  base64ByteLength,
  nextPictureQuality,
  resizeForPicture,
} from '../lib/picture-size';

interface WebViewHandle {
  injectJavaScript: (script: string) => void;
}

// react-native-webview types the class with a default generic that becomes
// `never` under strict TypeScript 6. The runtime component is the same.
const HostWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebViewHandle> }
>;

const PAGE_THEME: PageTheme = {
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

// A real https origin lets Android's WebMessageListener inject the native
// bridge even though the host HTML is loaded from a string. Nothing is fetched
// from this address: the host CSP allows only scripts and data: blobs.
const HOST_BASE_URL = 'https://myapp.invalid/';

const OFFLINE_CHANGE_MESSAGE = 'You are offline. Changes are not saved until your PC is back.';
const OFFLINE_BUTTON_MESSAGE = 'You are offline. The button was not sent.';

function flattenItem(item: MyAppItem): Record<string, unknown> {
  return { ...item, id: item.id, collection: item.collection, createdAt: item.createdAt, updatedAt: item.updatedAt };
}

interface PendingRun {
  action: MyAppAction;
  note?: string;
  resolve: (answer: { sent: boolean }) => void;
}

interface PendingOpen {
  url: string;
  resolve: (answer: boolean) => void;
}

export function MyAppPage({ appId, inMenu = false }: { appId: string; inMenu?: boolean }) {
  const { api, serverUrl, online, refreshNow, busy, fillComposer, setReplyTo, refreshMyAppsIndex, sendMainChatMessage, chooseWidgetApp } = useApp();
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();

  const webviewRef = useRef<WebViewHandle | null>(null);
  const gateRef = useRef(createBridgeGate());
  const pageFocusedRef = useRef(false);
  const webViewReadyRef = useRef(false);
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;
  const mounted = useRef(true);
  const loadSeq = useRef(0);

  const [detail, setDetail] = useState<MyAppDetail | null>(null);
  const detailRef = useRef<MyAppDetail | null>(null);
  detailRef.current = detail;
  const [items, setItems] = useState<MyAppItem[]>([]);
  const itemsRef = useRef<MyAppItem[]>([]);
  itemsRef.current = items;
  const [revision, setRevision] = useState(0);
  const revisionRef = useRef(0);
  revisionRef.current = revision;
  const [loading, setLoading] = useState(true);
  const [failureKind, setFailureKind] = useState<'not_set_up' | 'wrong_key' | 'deleted' | null>(null);
  const notSetUp = failureKind !== null;
  const [readOnly, setReadOnly] = useState(false);
  const readOnlyRef = useRef(false);
  readOnlyRef.current = readOnly;
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<string | null>(null);
  errorRef.current = error;
  const [pageError, setPageError] = useState<string | null>(null);
  const [pageEscaped, setPageEscaped] = useState(false);
  const [webReloadKey, setWebReloadKey] = useState(0);
  const [pendingPage, setPendingPage] = useState<MyAppDetail | null>(null);
  const [working, setWorking] = useState(false);
  const workingSince = useRef(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingRun, setPendingRun] = useState<PendingRun | null>(null);
  const [rememberRun, setRememberRun] = useState(false);
  const [pendingOpen, setPendingOpen] = useState<PendingOpen | null>(null);
  const [deleting, setDeleting] = useState(false);
  const pendingRunRef = useRef<PendingRun | null>(null);
  const pendingOpenRef = useRef<PendingOpen | null>(null);
  const sheetOpenRef = useRef<'run' | 'open' | null>(null);
  const lastRefusalRef = useRef<{ message: string; at: number } | null>(null);

  useEffect(
    () => () => {
      mounted.current = false;
      gateRef.current.close();
      const run = pendingRunRef.current;
      pendingRunRef.current = null;
      const open = pendingOpenRef.current;
      pendingOpenRef.current = null;
      sheetOpenRef.current = null;
      // An open question is answered with "not sent" when the screen closes.
      run?.resolve({ sent: false });
      open?.resolve(false);
    },
    [],
  );

  const inject = useCallback((script: string) => {
    try {
      webviewRef.current?.injectJavaScript(script);
    } catch {
      // The page is gone.
    }
  }, []);

  const notifyChanged = useCallback(() => {
    if (webViewReadyRef.current) inject(injectChangedScript());
  }, [inject]);

  const persist = useCallback(async (nextDetail: MyAppDetail | null, nextItems: MyAppItem[], nextRevision: number) => {
    const baseUrl = getSession()?.baseUrl;
    if (!baseUrl) return;
    await updateMyAppsCache(
      baseUrl,
      () => getSession()?.baseUrl === baseUrl,
      (cached) => {
        let cache = cacheWithItems(cached, appId, { revision: nextRevision, items: nextItems });
        if (nextDetail) cache = cacheWithDetail(cache, { revision: nextRevision, app: nextDetail });
        return cache;
      },
    );
  }, [appId]);

  const removeDeletedFromCache = useCallback(async () => {
    const baseUrl = getSession()?.baseUrl;
    if (!baseUrl || !appId) return;
    await updateMyAppsCache(baseUrl, () => getSession()?.baseUrl === baseUrl, (cached) => cacheWithoutApp(cached, appId));
  }, [appId]);

  const applyDetail = useCallback(
    (next: MyAppDetail) => {
      setDetail(next);
      setPendingPage(null);
      void pruneRememberedButtonsForApp(next.id, next.actions);
      void persist(next, itemsRef.current, revisionRef.current);
    },
    [persist],
  );

  const load = useCallback(
    async (quiet = false) => {
      if (!appId) return;
      const seq = ++loadSeq.current;
      const baseUrl = serverUrl;
      if (!quiet && baseUrl) {
        const cached = await readMyAppsCache(baseUrl);
        if (cached && seq === loadSeq.current && mounted.current) {
          const page = cached.pages[appId];
          if (page && !detailRef.current) {
            setDetail(page);
            setLoading(false);
          }
          const cachedItems = cached.items[appId];
          if (cachedItems && itemsRef.current.length === 0) setItems(cachedItems);
          setRevision((current) => Math.max(current, cached.revision));
        }
      }
      try {
        const [detailAnswer, itemsAnswer] = await Promise.all([api.getMyApp(appId), api.getMyAppItems(appId)]);
        if (seq !== loadSeq.current || !mounted.current) return;
        setRevision(Math.max(detailAnswer.revision, itemsAnswer.revision));
        setItems(itemsAnswer.items);
        setFailureKind(null);
        setReadOnly(false);
        setError(null);
        setLoading(false);
        const current = detailRef.current;
        if (!current) {
          setDetail(detailAnswer.app);
          void pruneRememberedButtonsForApp(detailAnswer.app.id, detailAnswer.app.actions);
        } else if (detailAnswer.app.version > current.version) {
          if (pageFocusedRef.current || !webViewReadyRef.current) {
            setPendingPage(detailAnswer.app);
          } else {
            applyDetail(detailAnswer.app);
          }
        } else {
          setDetail((prev) =>
            prev
              ? {
                  ...detailAnswer.app,
                  html: prev.html,
                }
              : detailAnswer.app,
          );
          if (!sameActions(current.actions, detailAnswer.app.actions)) {
            void pruneRememberedButtonsForApp(detailAnswer.app.id, detailAnswer.app.actions);
          }
        }
        void persist(detailAnswer.app, itemsAnswer.items, Math.max(detailAnswer.revision, itemsAnswer.revision));
        if (quiet) notifyChanged();
      } catch (caught) {
        if (seq !== loadSeq.current || !mounted.current) return;
        setLoading(false);
        if (caught instanceof MyAppsError) {
          if (caught.kind === 'not_set_up' || caught.kind === 'wrong_key' || caught.kind === 'deleted') {
            setFailureKind(caught.kind);
            setError(null);
            if (caught.kind === 'deleted') {
              setDetail(null);
              setItems([]);
              void removeDeletedFromCache();
              void refreshMyAppsIndex();
            }
            return;
          }
          if (caught.kind === 'not_reachable' || caught.kind === 'timeout') {
            if (detailRef.current) {
              setReadOnly(true);
            } else {
              setError('Your PC is not reachable. This app is not saved on this phone yet.');
            }
            return;
          }
          setError(caught.message);
          return;
        }
        setError(caught instanceof Error ? caught.message : 'Could not load this app.');
      }
    },
    [api, appId, applyDetail, notifyChanged, persist, refreshMyAppsIndex, removeDeletedFromCache, serverUrl],
  );

  // The opened app becomes the checklist widget's chosen app.
  useEffect(() => {
    if (!appId) return;
    chooseWidgetApp(appId);
  }, [appId, chooseWidgetApp]);

  // Item changes on this screen refresh the widget at once.
  useEffect(() => {
    if (!appId || !detail) return;
    void syncMyAppWidget(buildMyAppWidgetPayload(detail, items));
  }, [appId, detail, items]);

  useEffect(() => {
    gateRef.current.close();
    const previousRun = pendingRunRef.current;
    pendingRunRef.current = null;
    const previousOpen = pendingOpenRef.current;
    pendingOpenRef.current = null;
    sheetOpenRef.current = null;
    previousRun?.resolve({ sent: false });
    previousOpen?.resolve(false);
    setPendingRun(null);
    setPendingOpen(null);
    setDetail(null);
    setItems([]);
    setRevision(0);
    setPendingPage(null);
    setPageError(null);
    setLoading(true);
    void load();
  }, [appId, load]);

  const openGate = useCallback(() => {
    if (appId) gateRef.current.open(appId);
  }, [appId]);

  useEffect(() => {
    if (detail) openGate();
  }, [detail, openGate]);

  // Theme changes reach the page without a reload.
  useEffect(() => {
    if (webViewReadyRef.current) {
      inject(injectThemeScript(scheme, buildThemeCss(PAGE_THEME)));
    }
  }, [scheme, inject]);

  // "Working" ends when the assistant turn ends.
  useEffect(() => {
    if (!working || busy) return;
    const timer = setTimeout(() => {
      if (!busy && mounted.current) {
        setWorking(false);
        notifyChanged();
        void refreshLive(revisionRef.current);
      }
    }, 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [working, busy]);

  const refreshLive = useCallback(
    async (nextRevision: number) => {
      if (!appId) return;
      try {
        const [detailAnswer, itemsAnswer] = await Promise.all([api.getMyApp(appId), api.getMyAppItems(appId)]);
        if (!mounted.current) return;
        void nextRevision;
        // The answers carry the PC's own revision, so a fresh PC (lower numbers) loads cleanly.
        const revisionNow = Math.max(detailAnswer.revision, itemsAnswer.revision);
        setRevision(revisionNow);
        revisionRef.current = revisionNow;
        setItems(itemsAnswer.items);
        setFailureKind(null);
        const recovered = afterLiveSuccess({ readOnly: readOnlyRef.current, error: errorRef.current });
        if (recovered.readOnly !== readOnlyRef.current || recovered.error !== errorRef.current) {
          readOnlyRef.current = recovered.readOnly;
          errorRef.current = recovered.error;
          setReadOnly(recovered.readOnly);
          setError(recovered.error);
        }
        const current = detailRef.current;
        if (!current) {
          setDetail(detailAnswer.app);
        } else if (detailAnswer.app.version > current.version) {
          if (pageFocusedRef.current || !webViewReadyRef.current) {
            setPendingPage(detailAnswer.app);
          } else {
            applyDetail(detailAnswer.app);
          }
        } else if (detailMetadataChanged(current, detailAnswer.app)) {
          setDetail((prev) => (prev ? { ...detailAnswer.app, html: prev.html } : detailAnswer.app));
          if (!sameActions(current.actions, detailAnswer.app.actions)) {
            void pruneRememberedButtonsForApp(detailAnswer.app.id, detailAnswer.app.actions);
          }
        }
        void persist(detailAnswer.app, itemsAnswer.items, revisionNow);
        notifyChanged();
        void syncNotifications();
      } catch (caught) {
        if (caught instanceof MyAppsError && caught.kind === 'deleted') {
          if (!mounted.current) return;
          setFailureKind('deleted');
          setDetail(null);
          setItems([]);
          void removeDeletedFromCache();
          void refreshMyAppsIndex();
          return;
        }
        // The next wait on changes tries again.
      }
    },
    [api, appId, applyDetail, notifyChanged, persist, refreshMyAppsIndex, removeDeletedFromCache],
  );

  useMyAppsLive({
    revision,
    onChange: (next) => {
      void refreshLive(next);
    },
    enabled: Boolean(appId) && !notSetUp,
  });

  const updateCacheAndState = useCallback(
    (nextItems: MyAppItem[], nextRevision: number) => {
      setItems(nextItems);
      itemsRef.current = nextItems;
      setRevision((current) => Math.max(current, nextRevision));
      revisionRef.current = Math.max(revisionRef.current, nextRevision);
      void persist(detailRef.current, nextItems, Math.max(revisionRef.current, nextRevision));
    },
    [persist],
  );

  const askToFix = useCallback(
    (message: string) => {
      setReplyTo(null);
      fillComposer(`The app "${ownerName(detailRef.current?.name ?? 'My app', 40)}" shows this error: ${message}`);
      router.navigate('/');
    },
    [fillComposer, setReplyTo],
  );

  const runAction = useCallback(
    async (action: MyAppAction, note: string | undefined, remember: boolean): Promise<{ sent: boolean }> => {
      if (readOnlyRef.current) throw new Error(OFFLINE_BUTTON_MESSAGE);
      const now = Date.now();
      const key = buttonKey(appId, action.id);
      if (remember) {
        const map = await loadRememberedButtons();
        await saveRememberedButtons(rememberButton(map, appId, action.id, action.prompt));
      }
      const timesMap = await loadButtonRunTimes();
      const nextTimes = recordRun(timesMap[key] ?? [], now);
      await saveButtonRunTimes({ ...timesMap, [key]: nextTimes });
      const appName = detailRef.current?.name ?? 'App';
      const text = `[${appName}] ${action.prompt}${note ? `\nNote from the app: ${note}` : ''}`;
      const sent = await sendMainChatMessage(text);
      if (!sent) throw new Error('The message could not be sent. Open the chat and try again.');
      workingSince.current = now;
      setWorking(true);
      return { sent: true };
    },
    [appId, sendMainChatMessage],
  );

  const notifyRefusedOpen = useCallback((message: string) => {
    const now = Date.now();
    const last = lastRefusalRef.current;
    if (last && last.message === message && now - last.at < 1500) return;
    lastRefusalRef.current = { message, at: now };
    alert('Could not open the link', message);
  }, []);

  const askOpen = useCallback((url: string, resolve: (answer: boolean) => void) => {
    const existing = pendingOpenRef.current;
    if (existing) {
      if (existing.url !== url) throw new Error(OPEN_QUESTION_MESSAGE);
      const previous = existing.resolve;
      existing.resolve = (answer: boolean) => {
        previous(answer);
        resolve(answer);
      };
      return;
    }
    if (sheetOpenRef.current) throw new Error(OPEN_QUESTION_MESSAGE);
    sheetOpenRef.current = 'open';
    const pending: PendingOpen = { url, resolve };
    pendingOpenRef.current = pending;
    setPendingOpen(pending);
  }, []);

  const makeHandlers = useCallback((): BridgeHandlers => {
    return {
      items: async (collection: string) => {
        if (!readOnlyRef.current) {
          try {
            const answer = await api.getMyAppItems(appId);
            setItems(answer.items);
            itemsRef.current = answer.items;
            setRevision((current) => Math.max(current, answer.revision));
            revisionRef.current = Math.max(revisionRef.current, answer.revision);
            void persist(detailRef.current, answer.items, Math.max(revisionRef.current, answer.revision));
          } catch (caught) {
            if (!itemsRef.current.length) throw caught;
          }
        } else {
          const baseUrl = getSession()?.baseUrl;
          if (baseUrl) {
            const cached = await readMyAppsCache(baseUrl);
            const saved = cached?.items[appId];
            if (saved) {
              setItems(saved);
              itemsRef.current = saved;
            }
          }
        }
        return itemsRef.current.filter((item) => item.collection === collection).map(flattenItem);
      },
      add: async (collection: string, fields: Fields) => {
        if (readOnlyRef.current) throw new Error(OFFLINE_CHANGE_MESSAGE);
        const response = (await api.addMyAppItem(appId, { collection, fields })) as {
          item?: MyAppItem;
          revision?: number;
        };
        if (response?.item) {
          const next = [...itemsRef.current.filter((item) => item.id !== response.item?.id), response.item];
          updateCacheAndState(next, response.revision ?? revisionRef.current + 1);
        }
        notifyChanged();
        return response?.item ? flattenItem(response.item) : null;
      },
      update: async (itemId: string, fields: Fields) => {
        if (readOnlyRef.current) throw new Error(OFFLINE_CHANGE_MESSAGE);
        const response = (await api.updateMyAppItem(appId, itemId, fields)) as {
          item?: MyAppItem;
          revision?: number;
        };
        if (response?.item) {
          const next = itemsRef.current.map((item) => (item.id === itemId ? response.item as MyAppItem : item));
          updateCacheAndState(next, response.revision ?? revisionRef.current + 1);
        }
        notifyChanged();
        return response?.item ? flattenItem(response.item) : null;
      },
      remove: async (itemId: string) => {
        if (readOnlyRef.current) throw new Error(OFFLINE_CHANGE_MESSAGE);
        const response = (await api.deleteMyAppItem(appId, itemId)) as { revision?: number };
        const next = itemsRef.current.filter((item) => item.id !== itemId);
        updateCacheAndState(next, response?.revision ?? revisionRef.current + 1);
        notifyChanged();
        return null;
      },
      info: async () => ({
        name: detailRef.current?.name ?? '',
        refreshedAt: detailRef.current?.refreshedAt ?? null,
        theme: schemeRef.current,
      }),
      run: async (actionId: string, note?: string) => {
        if (sheetOpenRef.current) throw new Error(OPEN_QUESTION_MESSAGE);
        if (readOnlyRef.current) throw new Error(OFFLINE_BUTTON_MESSAGE);
        // Claim the screen slot before the first await, so a second call cannot
        // replace the sheet or race the remembered check and the rate limit.
        sheetOpenRef.current = 'run';
        let showingSheet = false;
        try {
          const app = detailRef.current;
          const action = app?.actions.find((entry) => entry.id === actionId);
          if (!action) throw new Error('This button is no longer in the app.');
          const rememberedMap = await loadRememberedButtons();
          const timesMap = await loadButtonRunTimes();
          const key = buttonKey(appId, action.id);
          const decision = decideRun({
            sheetOpen: false,
            readOnly: readOnlyRef.current,
            note,
            remembered: isRemembered(rememberedMap, appId, action.id, action.prompt),
            times: timesMap[key] ?? [],
            now: Date.now(),
          });
          if (decision === 'refuse_sheet') throw new Error(OPEN_QUESTION_MESSAGE);
          if (decision === 'refuse_offline') throw new Error(OFFLINE_BUTTON_MESSAGE);
          if (decision === 'fast') {
            // A remembered button never skips the sheet when the page sends a note.
            try {
              return await runAction(action, undefined, false);
            } finally {
              if (sheetOpenRef.current === 'run' && !pendingRunRef.current) sheetOpenRef.current = null;
            }
          }
          showingSheet = true;
          return await new Promise<{ sent: boolean }>((resolve) => {
            setRememberRun(false);
            const pending: PendingRun = { action, note, resolve };
            pendingRunRef.current = pending;
            setPendingRun(pending);
          });
        } finally {
          if (!showingSheet && !pendingRunRef.current && sheetOpenRef.current === 'run') {
            sheetOpenRef.current = null;
          }
        }
      },
      picture: async (reference: string) => {
        if (readOnlyRef.current) throw new Error('Pictures need a connection.');
        const pictureId = pictureIdFromReference(reference);
        if (!pictureId) throw new Error('The picture is not available.');
        return api.getMyAppPicture(appId, pictureId);
      },
      addPicture: async () => {
        if (readOnlyRef.current) throw new Error('Pictures need a connection.');
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsEditing: false,
          quality: 1,
          exif: false,
        });
        if (result.canceled) return null;
        const asset = result.assets?.[0];
        if (!asset?.uri) throw new Error('The picture could not be read.');
        const resize = resizeForPicture(asset.width ?? 0, asset.height ?? 0);
        let base64: string | null = null;
        let step = 0;
        for (;;) {
          const quality = nextPictureQuality(step);
          if (quality === null) break;
          const context = ImageManipulator.manipulate(asset.uri);
          if (resize) context.resize(resize);
          const rendered = await context.renderAsync();
          // Re-encoding to JPEG drops location data and other metadata.
          const saved = await rendered.saveAsync({ base64: true, format: SaveFormat.JPEG, compress: quality });
          if (!saved.base64) throw new Error('The picture could not be read.');
          if (base64ByteLength(saved.base64) <= PICTURE_MAX_BYTES) {
            base64 = saved.base64;
            break;
          }
          step += 1;
        }
        if (!base64) throw new Error('The picture is too large. Choose a smaller picture.');
        return api.uploadMyAppPicture(appId, base64ToBytes(base64), 'image/jpeg');
      },
      open: async (url: string) => {
        return new Promise<boolean>((resolve) => askOpen(url, resolve));
      },
    };
  }, [api, appId, askOpen, notifyChanged, persist, runAction, updateCacheAndState]);

  const handleCall = useCallback(
    async (call: BridgeCall) => {
      const handlers = makeHandlers();
      try {
        const answered = answerBridgeCall(call, handlers);
        // run, open and addPicture wait for the owner while a sheet or the picture picker is open.
        if (bridgeCallWaitsForOwner(call.method)) return await answered;
        return await withTimeout(
          answered,
          BRIDGE_CALL_TIMEOUT_MS,
          'The app took too long to answer. Try again.',
        );
      } catch (caught) {
        return refusalReply(call.id, caught instanceof Error ? caught.message : 'The app took too long to answer. Try again.');
      }
    },
    [makeHandlers],
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const raw = event.nativeEvent.data;
      const pageErrorInfo = parsePageError(raw);
      if (pageErrorInfo) {
        setPageError(pageErrorInfo.message);
        return;
      }
      if (parsePageEscape(raw)) {
        setPageEscaped(true);
        return;
      }
      const focus = parseFocusMessage(raw);
      if (focus !== null) {
        pageFocusedRef.current = focus;
        return;
      }
      const parsed = parseBridgeMessage(raw);
      if (!parsed.ok) {
        if (!parsed.drop && parsed.id !== null) {
          inject(injectReplyScript(refusalReply(parsed.id, parsed.error)));
          try {
            const value = JSON.parse(raw) as { __myApp?: unknown; method?: unknown };
            if (value && value.__myApp === true && value.method === 'open') notifyRefusedOpen(parsed.error);
          } catch {
            // parseBridgeMessage already answered a malformed message.
          }
        }
        return;
      }
      const call = parsed.call;
      const gate = gateRef.current;
      if (gate.appId !== appId) return;
      const callGeneration = gate.generation;
      if (!gate.begin(call)) {
        inject(injectReplyScript(refusalReply(call.id, 'Too many requests at once. Try again.')));
        return;
      }
      void handleCall(call).then((reply) => {
        // A reply for the old page document is dropped after a reload or app change.
        if (gate.appId === appId && gate.generation === callGeneration) inject(injectReplyScript(reply));
        gate.end(call, callGeneration);
      });
    },
    [appId, handleCall, inject, notifyRefusedOpen],
  );

  const hostPage = useMemo(() => {
    if (!detail) return null;
    return buildHostPageDetails({
      html: detail.html,
      theme: PAGE_THEME,
      background: colors.background,
      scheme,
    });
    // The host page is rebuilt when the page HTML, the background or the scheme changes.
  }, [detail?.html, colors.background, scheme]);
  const hostHtml = hostPage?.html ?? null;
  const usesInlineHandler = hostPage?.hasInlineHandler ?? false;
  const unreadablePage = hostPage?.unreadable ?? false;

  const onLoadEnd = useCallback(() => {
    webViewReadyRef.current = true;
    inject(injectThemeScript(schemeRef.current, buildThemeCss(PAGE_THEME)));
  }, [inject]);

  const onShouldStart = useCallback(
    (request: { url: string; isTopFrame?: boolean }) => {
      const url = request.url ?? '';
      if (
        !url ||
        url.startsWith('about:blank') ||
        url.startsWith('about:srcdoc') ||
        url === HOST_BASE_URL ||
        url === HOST_BASE_URL.slice(0, -1)
      ) {
        return true;
      }
      // Inner frame navigations belong to the page; the host reports them when they happen.
      if (request.isTopFrame === false) return true;
      const checked = checkOpenUrl(url);
      if (!checked.ok) {
        notifyRefusedOpen(checked.error);
        return false;
      }
      try {
        askOpen(checked.url, () => {});
      } catch {
        // Another question is open; the link stays blocked.
      }
      return false;
    },
    [askOpen, notifyRefusedOpen],
  );

  const closeRunSheet = (sent: boolean) => {
    const run = pendingRunRef.current;
    pendingRunRef.current = null;
    if (sheetOpenRef.current === 'run') sheetOpenRef.current = null;
    setPendingRun(null);
    run?.resolve({ sent });
  };

  const confirmRun = async () => {
    const run = pendingRunRef.current;
    if (!run) return;
    const remember = !run.note && rememberRun;
    pendingRunRef.current = null;
    setPendingRun(null);
    // Keep the run claim until the send is recorded, so the rate limit holds.
    try {
      const answer = await runAction(run.action, run.note, remember);
      run.resolve(answer);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'The button could not be sent.';
      alert('Could not start', message);
      run.resolve({ sent: false });
    } finally {
      if (sheetOpenRef.current === 'run') sheetOpenRef.current = null;
    }
  };

  const closeOpenSheet = (opened: boolean) => {
    const open = pendingOpenRef.current;
    pendingOpenRef.current = null;
    if (sheetOpenRef.current === 'open') sheetOpenRef.current = null;
    setPendingOpen(null);
    open?.resolve(opened);
  };

  const confirmOpen = async () => {
    const open = pendingOpenRef.current;
    if (!open) return;
    pendingOpenRef.current = null;
    if (sheetOpenRef.current === 'open') sheetOpenRef.current = null;
    setPendingOpen(null);
    try {
      if (/^https:/i.test(open.url)) {
        await WebBrowser.openBrowserAsync(open.url);
      } else {
        const { Linking } = await import('react-native');
        await Linking.openURL(open.url);
      }
      open.resolve(true);
    } catch {
      alert('The link did not open', 'Try again in a moment.');
      open.resolve(false);
    }
  };

  const askToChange = () => {
    const name = detailRef.current?.name ?? 'App';
    setMenuOpen(false);
    setReplyTo(null);
    fillComposer(`Change the app "${ownerName(name, 40)}": `);
    router.navigate('/');
  };

  const deleteApp = () => {
    const app = detailRef.current;
    if (!app || deleting) return;
    setMenuOpen(false);
    alert(`Delete ${ownerName(app.name, 40)}?`, 'The app, its items, pictures and reminders are removed. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setDeleting(true);
          try {
            await api.deleteMyApp(app.id);
            void refreshMyAppsIndex();
            void syncNotifications();
            if (inMenu) router.navigate('/my-apps');
            else router.replace('/my-apps');
          } catch (caught) {
            alert(`Could not delete ${ownerName(app.name, 40)}`, caught instanceof Error ? caught.message : 'Try again.');
          } finally {
            if (mounted.current) setDeleting(false);
          }
        },
      },
    ]);
  };

  const name = detail?.name ?? 'My app';

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={inMenu ? ['top', 'left', 'right'] : ['top', 'left', 'right', 'bottom']}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: 52,
          paddingLeft: spacing.xs,
          paddingRight: spacing.xs,
          borderBottomWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.background,
        }}
      >
        <IconButton
          label="Go back"
          onPress={inMenu ? () => router.navigate('/') : goBackSafe}
          icon={<ArrowLeft size={22} color={colors.ink} strokeWidth={1.75} />}
        />
        {detail ? (
          <Text accessibilityLabel={`${ownerName(detail.name, 40)} icon`} style={{ fontSize: 22, paddingHorizontal: spacing.xs }}>
            {detail.icon}
          </Text>
        ) : null}
        <Text
          numberOfLines={1}
          accessibilityRole="header"
          style={{ flex: 1, ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}
        >
          {ownerName(name, 32)}
        </Text>
        <IconButton
          label={`App menu for ${ownerName(name, 40)}`}
          onPress={() => setMenuOpen(true)}
          disabled={!detail}
          icon={<EllipsisVertical size={22} color={colors.ink} strokeWidth={1.75} />}
        />
      </View>

      {pendingPage ? (
        <View
          accessibilityRole="alert"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            minHeight: touchTarget,
            backgroundColor: colors.attentionSurface,
            borderBottomWidth: hairline,
            borderColor: colors.line,
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.attention, flex: 1 }}>This app was updated.</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reload the updated app"
            onPress={() => applyDetail(pendingPage)}
            style={{ minHeight: touchTarget, paddingHorizontal: spacing.md, justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.attention, fontFamily: fonts.semibold }}>
              Reload
            </Text>
          </Pressable>
        </View>
      ) : null}

      {usesInlineHandler ? (
        <View
          accessibilityRole="alert"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            minHeight: touchTarget,
            backgroundColor: colors.attentionSurface,
            borderBottomWidth: hairline,
            borderColor: colors.line,
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.attention, flex: 1, paddingVertical: spacing.sm }}>
            This app uses an old kind of button. Ask to fix it.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ask to fix it"
            onPress={() =>
              askToFix('The app uses old-style buttons (inline onclick handlers). Please change it to use addEventListener.')
            }
            style={{ minHeight: touchTarget, paddingHorizontal: spacing.md, justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.attention, fontFamily: fonts.semibold }}>
              Ask to fix it
            </Text>
          </Pressable>
        </View>
      ) : null}

      {unreadablePage ? (
        <View
          accessibilityRole="alert"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            minHeight: touchTarget,
            backgroundColor: colors.attentionSurface,
            borderBottomWidth: hairline,
            borderColor: colors.line,
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.attention, flex: 1, paddingVertical: spacing.sm }}>
            This app could not be read safely, so its scripts did not run.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ask to fix it"
            onPress={() =>
              askToFix('The app page could not be read safely. Please fix its HTML so the phone can run it.')
            }
            style={{ minHeight: touchTarget, paddingHorizontal: spacing.md, justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.attention, fontFamily: fonts.semibold }}>
              Ask to fix it
            </Text>
          </Pressable>
        </View>
      ) : null}

      {working ? (
        <View
          accessibilityLiveRegion="polite"
          accessibilityLabel="Working"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            minHeight: 36,
            backgroundColor: colors.surfaceSage,
            borderBottomWidth: hairline,
            borderColor: colors.line,
          }}
        >
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={{ ...typeScale.secondary, color: colors.ink }}>Working…</Text>
        </View>
      ) : null}

      {readOnly ? (
        <View
          accessibilityRole="alert"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            minHeight: touchTarget,
            backgroundColor: colors.attentionSurface,
            borderBottomWidth: hairline,
            borderColor: colors.line,
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.attention, flex: 1, paddingVertical: spacing.sm }}>
            Offline. The app is read only until your PC is back.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Try again"
            onPress={() => void load(true)}
            style={{ minHeight: touchTarget, paddingHorizontal: spacing.md, justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.attention, fontFamily: fonts.semibold }}>
              Try again
            </Text>
          </Pressable>
        </View>
      ) : null}

      {pageEscaped ? (
        <View
          accessibilityRole="alert"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            minHeight: touchTarget,
            backgroundColor: colors.attentionSurface,
            borderBottomWidth: hairline,
            borderColor: colors.line,
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.attention, flex: 1, paddingVertical: spacing.sm }}>
            This page tried to open something else.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reload"
            onPress={() => {
              setPageEscaped(false);
              setPageError(null);
              webViewReadyRef.current = false;
              gateRef.current.close();
              if (appId) gateRef.current.open(appId);
              setWebReloadKey((key) => key + 1);
            }}
            style={{ minHeight: touchTarget, paddingHorizontal: spacing.md, justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.attention, fontFamily: fonts.semibold }}>
              Reload
            </Text>
          </Pressable>
        </View>
      ) : null}

      {pageError ? (
        <View
          accessibilityRole="alert"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.xs,
            paddingLeft: spacing.lg,
            minHeight: touchTarget,
            backgroundColor: colors.errorSurface,
            borderBottomWidth: hairline,
            borderColor: colors.line,
          }}
        >
          <Text numberOfLines={2} style={{ ...typeScale.caption, color: colors.error, flex: 1, paddingVertical: spacing.xs }}>
            The page has an error: {pageError}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ask to fix it"
            onPress={() => askToFix(pageError)}
            style={{ minHeight: touchTarget, paddingHorizontal: spacing.md, justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.error, fontFamily: fonts.semibold }}>
              Ask to fix it
            </Text>
          </Pressable>
          <IconButton
            label="Dismiss page error"
            onPress={() => setPageError(null)}
            icon={<X size={20} color={colors.error} strokeWidth={1.75} />}
          />
        </View>
      ) : null}

      <View style={{ flex: 1, backgroundColor: colors.background }}>
        {notSetUp ? (
          <ErrorState
            message={
              failureKind === 'deleted'
                ? APP_DELETED_MESSAGE
                : failureKind === 'wrong_key'
                  ? WRONG_MY_APPS_KEY_MESSAGE
                  : NOT_SET_UP_MESSAGE
            }
            onRetry={failureKind === 'deleted' ? goBackSafe : () => void load()}
            retryLabel={failureKind === 'deleted' ? 'Back to My apps' : 'Try again'}
          />
        ) : loading && !detail ? (
          <View
            accessibilityLabel={`Opening ${ownerName(name, 40)}`}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, backgroundColor: colors.background }}
          >
            <Mark size={40} state="working" />
            <Secondary>Opening the app…</Secondary>
          </View>
        ) : error && !detail ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : hostHtml ? (
          <HostWebView
            key={webReloadKey}
            ref={webviewRef}
            source={{ html: hostHtml, baseUrl: HOST_BASE_URL }}
            originWhitelist={['*']}
            // The page gets the real width at every text and display size: the
            // phone's text size never zooms the page, and rotation, split
            // screen and the keyboard resize the WebView with its container.
            textZoom={100}
            setBuiltInZoomControls={false}
            style={styles.webview}
            containerStyle={inMenu ? [styles.webviewContainer, { paddingBottom: bottomBarClearance(insets.bottom) }] : styles.webviewContainer}
            javaScriptEnabled
            domStorageEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            geolocationEnabled={false}
            javaScriptCanOpenWindowsAutomatically={false}
            setSupportMultipleWindows={false}
            mixedContentMode="never"
            incognito
            cacheEnabled={false}
            thirdPartyCookiesEnabled={false}
            sharedCookiesEnabled={false}
            webviewDebuggingEnabled={false}
            overScrollMode="never"
            mediaPlaybackRequiresUserAction
            allowsInlineMediaPlayback={false}
            onMessage={onMessage}
            onLoadStart={() => {
              webViewReadyRef.current = false;
            }}
            onLoadEnd={onLoadEnd}
            onShouldStartLoadWithRequest={onShouldStart}
            onError={() => setPageError('The page could not be shown.')}
            onHttpError={() => setPageError('The page could not be shown.')}
          />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : null}
      </View>

      {inMenu ? <BottomFade /> : null}

      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)} title={name}>
        <View style={{ paddingTop: spacing.xs, paddingBottom: spacing.lg, gap: spacing.sm, paddingHorizontal: spacing.lg }}>
          <Button
            label="Ask to change"
            onPress={askToChange}
            accessibilityHint={`Opens the chat with Change the app ${name} typed`}
          />
          <Button
            label="Delete"
            variant="outline"
            loading={deleting}
            onPress={deleteApp}
            accessibilityHint="Deletes the app after you confirm"
          />
        </View>
      </Sheet>

      <Sheet
        visible={pendingRun !== null}
        onClose={() => closeRunSheet(false)}
        title={pendingRun?.action.label ?? 'Send'}
      >
        {pendingRun ? (
          <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.lg, gap: spacing.md }}>
            <View style={{ gap: spacing.xs }}>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>The message that will be sent:</Text>
              <Text style={{ ...typeScale.message, color: colors.ink }}>{pendingRun.action.prompt}</Text>
            </View>
            {pendingRun.note ? (
              <View style={{ gap: spacing.xs }}>
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Note from the app:</Text>
                <Text style={{ ...typeScale.message, color: colors.ink }}>{pendingRun.note}</Text>
              </View>
            ) : null}
            {!pendingRun.note ? (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel="Don't ask again for this button"
                accessibilityState={{ checked: rememberRun }}
                onPress={() => setRememberRun((value) => !value)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: touchTarget }}
              >
                <View
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 6,
                    borderWidth: hairline,
                    borderColor: rememberRun ? colors.primary : colors.line,
                    backgroundColor: rememberRun ? colors.primary : 'transparent',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {rememberRun ? <Text style={{ color: colors.onPrimary, fontFamily: fonts.semibold }}>✓</Text> : null}
                </View>
                <Text style={{ ...typeScale.secondary, color: colors.ink }}>Don't ask again for this button</Text>
              </Pressable>
            ) : null}
            <Button label="Send" onPress={() => void confirmRun()} />
            <Button label="Cancel" variant="outline" onPress={() => closeRunSheet(false)} />
          </View>
        ) : null}
      </Sheet>

      <Sheet visible={pendingOpen !== null} onClose={() => closeOpenSheet(false)} title="Open this link?">
        {pendingOpen ? (
          <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.lg, gap: spacing.md }}>
            <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
              {pendingOpen.url}
            </Text>
            <Button label="Open" onPress={() => void confirmOpen()} />
            <Button label="Cancel" variant="outline" onPress={() => closeOpenSheet(false)} />
          </View>
        ) : null}
      </Sheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  webview: { flex: 1 },
  webviewContainer: { flex: 1 },
});

