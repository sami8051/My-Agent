import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronRight, ExternalLink, MoreVertical, Pin, Plus, Share2, SlidersHorizontal, Trash2, X } from 'lucide-react-native';

import { RequireSession, TabScreen } from '../../components/TabScreen';
import { BottomFade } from '../../components/BottomFade';
import { ChoiceChip, EmptyState, ErrorState, IconButton, MetaLine, SearchField, Secondary, SkeletonRows } from '../../components/ui';
import { EmptyLibraryArt } from '../../components/EmptyArt';
import { FileTile } from '../../components/FileTile';
import { KeyboardAvoider } from '../../components/Keyboard';
import { FloatingMenu } from '../../components/FloatingMenu';
import { useApp } from '../../state/AppProvider';
import { useTheme } from '../../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../../theme/tokens';
import type { ArtifactEntry, ArtifactSort, ArtifactType } from '../../api/types';
import { formatBytes, formatRelative, truncate } from '../../lib/format';
import { isImageMime } from '../../lib/picture';
import { registerVideoRow } from '../../lib/video-row';
import { isVideoFile, videoFromLibraryEntry, videoFromMediaFile } from '../../lib/video';
import { mediaMetaForJob, mediaFileUrl, type MediaJob, type MediaJobFile } from '../../lib/make';
import { ChatMedia } from '../../components/ChatMedia';
import {
  APPS_EMPTY_TEXT,
  filterLibraryApps,
  tilesForAll,
  typeFilterOptionsForSegment,
  type LibrarySegment,
} from '../../lib/library-apps';
import {
  artifactDeleteId,
  canReadTextSnippet,
  changedToday,
  deleteArtifactQuestion,
  deleteMediaQuestion,
  isNewEntry,
  libraryTime,
  libraryUnfiltered,
  previewKind,
  previewLines,
  removeArtifactEntry,
  splitPinned,
  withoutChanged,
} from '../../lib/library';
import { artifactRouteParams } from '../../lib/document-viewer';
import { bottomBarClearance } from '../../lib/bottom-bar';
import { markLibraryOpened, pinLibraryEntry, unpinLibraryEntry, useLibraryPrefs } from '../../state/library-prefs';
import { deleteChatQuestion } from '../../lib/chat-delete';
import { ownerName } from '../../lib/bidi';
import { alert } from '../../lib/alert';

type LibraryFilter = ArtifactType | 'videos' | '';

const segmentOptions: Array<{ id: LibrarySegment; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'apps', label: 'Apps' },
  { id: 'files', label: 'Files' },
  { id: 'media', label: 'Media' },
];

type LibItem =
  | { kind: 'artifact'; key: string; entry: ArtifactEntry }
  | { kind: 'media'; key: string; job: MediaJob; file: MediaJobFile }
  | { kind: 'heading'; key: string; label: string }
  | { kind: 'apps'; key: string };

function mediaRowsFor(mediaJobs: MediaJob[], filter: LibraryFilter, query: string): LibItem[] {
  if (filter !== '' && filter !== 'images' && filter !== 'videos') return [];
  const q = query.trim().toLowerCase();
  const result: LibItem[] = [];
  const seen = new Set<string>();
  for (const job of mediaJobs) {
    if (job.status !== 'done') continue;
    for (const file of job.files ?? []) {
      if (seen.has(file.id)) continue;
      if (filter === 'images' && file.kind !== 'picture') continue;
      if (filter === 'videos' && file.kind !== 'video') continue;
      if (q && !`${job.prompt} ${file.name} ${job.model}`.toLowerCase().includes(q)) continue;
      seen.add(file.id);
      result.push({ kind: 'media', key: `media:${file.id}`, job, file });
    }
  }
  return result;
}

const sortOptions: Array<{ id: ArtifactSort; label: string }> = [
  { id: 'newest', label: 'Newest' },
  { id: 'oldest', label: 'Oldest' },
  { id: 'title', label: 'Title' },
];

const typeLabels: Record<ArtifactType, string> = {
  docs: 'Doc',
  slides: 'Slides',
  data: 'Data',
  images: 'Image',
  files: 'File',
};

function ArtifactRow({
  entry,
  pinned,
  onPress,
  onMenu,
}: {
  entry: ArtifactEntry;
  pinned: boolean;
  onPress: () => void;
  onMenu: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingRight: spacing.xs,
        borderTopWidth: hairline,
        borderColor: colors.line,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${entry.title}. ${typeLabels[entry.type]}. ${entry.artifact.name}. ${formatBytes(entry.artifact.size)}. ${formatRelative(entry.createdAt)}. ${pinned ? 'Pinned. ' : ''}Open preview.`}
        accessibilityHint="Hold for Pin or Unpin"
        onPress={onPress}
        onLongPress={onMenu}
        delayLongPress={350}
        style={({ pressed }) => ({
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingLeft: spacing.lg,
          paddingVertical: spacing.md,
          minHeight: 64,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <FileTile
          type={entry.type}
          imageUrl={entry.artifact.mimeType.toLowerCase().startsWith('image/') ? entry.artifact.url : null}
        />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {pinned ? <Pin size={14} color={colors.accent} strokeWidth={2} /> : null}
            <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium, flexShrink: 1 }}>
              {entry.title}
            </Text>
          </View>
          <MetaLine
            numberOfLines={1}
            parts={[
              typeLabels[entry.type],
              truncate(entry.artifact.name, 34),
              formatBytes(entry.artifact.size),
              formatRelative(entry.createdAt),
            ]}
          />
        </View>
      </Pressable>
      <IconButton
        label={`Actions for ${entry.title}`}
        onPress={onMenu}
        icon={<MoreVertical size={20} color={colors.inkMuted} strokeWidth={1.75} />}
      />
    </View>
  );
}

/** Destructive pill for the preview sheet: Delete. */
function DeleteChip({ onPress }: { onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Delete"
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: touchTarget,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: spacing.lg,
        borderRadius: radii.pill,
        borderWidth: hairline,
        borderColor: colors.error,
        backgroundColor: colors.errorSurface,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <Trash2 size={16} color={colors.error} strokeWidth={1.75} />
      <Text style={{ ...typeScale.secondary, color: colors.error, fontFamily: fonts.medium }}>Delete</Text>
    </Pressable>
  );
}

/** One card of "Changed today": a real small preview, the name and the time. */
function ChangedCard({
  entry,
  isNew,
  onPress,
}: {
  entry: ArtifactEntry;
  isNew: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const { makeImageSource, readArtifactText } = useApp();
  const [lines, setLines] = useState<string[]>([]);
  const kind = previewKind(entry);
  const readable = canReadTextSnippet(entry);
  const extension =
    entry.artifact.name.includes('.') ? entry.artifact.name.slice(entry.artifact.name.lastIndexOf('.') + 1).toUpperCase() : typeLabels[entry.type].toUpperCase();

  useEffect(() => {
    if (!readable) return undefined;
    let cancelled = false;
    void readArtifactText(entry.artifact)
      .then((text) => {
        if (!cancelled) setLines(previewLines(text, 3));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [entry.artifact, readable, readArtifactText]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}. ${libraryTime(entry.createdAt)}${isNew ? '. New.' : ''} Open preview.`}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 190,
        borderRadius: radii.card,
        borderWidth: hairline,
        borderColor: colors.line,
        backgroundColor: colors.surface,
        overflow: 'hidden',
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <View style={{ height: 92, backgroundColor: colors.surfaceSage, alignItems: 'center', justifyContent: 'center' }}>
        {kind === 'image' ? (
          <Image
            source={makeImageSource(entry.artifact.url)}
            style={{ width: '100%', height: '100%' }}
            contentFit="cover"
            accessibilityLabel={entry.title}
          />
        ) : readable ? (
          <View style={{ padding: spacing.sm, alignSelf: 'stretch' }}>
            {(lines.length ? lines : ['…']).map((line, index) => (
              <Text
                key={index}
                numberOfLines={1}
                style={{ ...typeScale.caption, color: colors.inkMuted, fontFamily: fonts.body }}
              >
                {line}
              </Text>
            ))}
          </View>
        ) : (
          <View style={{ alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <FileTile type={entry.type} imageUrl={null} />
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: radii.pill,
                backgroundColor: colors.background,
                borderWidth: hairline,
                borderColor: colors.line,
              }}
            >
              <Text style={{ ...typeScale.caption, color: colors.inkMuted, fontFamily: fonts.semibold }}>
                {extension}
              </Text>
            </View>
          </View>
        )}
        {isNew ? (
          <View
            style={{
              position: 'absolute',
              top: 6,
              left: 6,
              paddingHorizontal: 6,
              paddingVertical: 1,
              borderRadius: radii.pill,
              backgroundColor: colors.accent,
            }}
          >
            <Text style={{ ...typeScale.caption, color: colors.onPrimary, fontFamily: fonts.semibold }}>New</Text>
          </View>
        ) : null}
      </View>
      <View style={{ padding: spacing.sm, gap: 2 }}>
        <Text numberOfLines={1} style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
          {entry.title}
        </Text>
        <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {libraryTime(entry.createdAt)}
        </Text>
      </View>
    </Pressable>
  );
}

function LibraryContent() {
  const { api, refreshTick, refreshNow, online, serverUrl, mediaJobs, refreshMediaJobs, removeMediaFile, myApps, myAppsError, refreshMyAppsIndex, readArtifactText, shareArtifact, openArtifact, makeImageSource } = useApp();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const prefs = useLibraryPrefs();
  const params = useLocalSearchParams<{ segment?: string }>();
  const [segment, setSegment] = useState<LibrarySegment>(params.segment === 'apps' ? 'apps' : 'all');
  useEffect(() => {
    if (params.segment === 'apps') setSegment('apps');
  }, [params.segment]);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [type, setType] = useState<LibraryFilter>('');
  const [sort, setSort] = useState<ArtifactSort>('newest');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [items, setItems] = useState<ArtifactEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [menuEntry, setMenuEntry] = useState<ArtifactEntry | null>(null);
  const [mediaMenu, setMediaMenu] = useState<Extract<LibItem, { kind: 'media' }> | null>(null);
  const [preview, setPreview] = useState<
    | { kind: 'artifact'; entry: ArtifactEntry }
    | { kind: 'media'; item: Extract<LibItem, { kind: 'media' }> }
    | null
  >(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewMenuOpen, setPreviewMenuOpen] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const loadFirst = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const response = await api.getArtifacts({ q: debouncedQuery, type: type === 'videos' ? '' : type, sort });
      if (id !== requestId.current) return;
      const rawList = response.artifacts ?? [];
      const list =
        type === 'videos'
          ? rawList.filter((entry) => isVideoFile(entry.artifact.mimeType, entry.artifact.name))
          : type === 'images'
            ? rawList.filter((entry) => !isVideoFile(entry.artifact.mimeType, entry.artifact.name))
            : rawList;
      setItems(list);
      setHasMore(rawList.length >= 50);
      setError(null);
    } catch (caught) {
      if (id !== requestId.current) return;
      setError(caught instanceof Error ? caught.message : 'Could not load the library.');
      setItems((current) => current ?? []);
    }
  }, [api, debouncedQuery, type, sort]);

  useEffect(() => {
    void loadFirst();
  }, [loadFirst, refreshTick]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || !items || items.length === 0) return;
    const last = items[items.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const response = await api.getArtifacts({
        q: debouncedQuery,
        type: type === 'videos' ? '' : type,
        sort,
        before: `${last.createdAt}_${last.id}`,
      });
      const rawPage = response.artifacts ?? [];
      const page =
        type === 'videos'
          ? rawPage.filter((entry) => isVideoFile(entry.artifact.mimeType, entry.artifact.name))
          : type === 'images'
            ? rawPage.filter((entry) => !isVideoFile(entry.artifact.mimeType, entry.artifact.name))
            : rawPage;
      setItems((current) => {
        const seen = new Set((current ?? []).map((entry) => entry.id));
        return [...(current ?? []), ...page.filter((entry) => !seen.has(entry.id))];
      });
      setHasMore(page.length >= 50);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load more files.');
    } finally {
      setLoadingMore(false);
    }
  }, [api, debouncedQuery, hasMore, items, loadingMore, sort, type]);

  const filtersActive = Boolean(debouncedQuery) || Boolean(type);
  const typeOptions = typeFilterOptionsForSegment(segment);

  const appsShown = useMemo(() => {
    if (segment !== 'all' && segment !== 'apps') return [];
    return filterLibraryApps(myApps ?? [], debouncedQuery, sort === 'title' ? 'title' : sort === 'oldest' ? 'oldest' : 'newest');
  }, [myApps, debouncedQuery, sort, segment]);
  const allTiles = useMemo(() => tilesForAll(myApps ?? []), [myApps]);
  const askDeleteApp = (appId: string, name: string) => {
    const q = deleteChatQuestion(name, false);
    alert(q.title, 'The app, its items, pictures and reminders are removed. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void api
            .deleteMyApp(appId)
            .catch((error: unknown) => alert('Could not delete the app', error instanceof Error ? error.message : 'Try again.'));
        },
      },
    ]);
  };
  const openAppMenu = (appId: string, name: string) => {
    alert(ownerName(name, 60), 'App actions', [
      { text: 'Open', onPress: () => router.push({ pathname: '/my-app/[id]', params: { id: appId } }) },
      { text: 'Delete', style: 'destructive', onPress: () => askDeleteApp(appId, name) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };
  const askDeleteArtifact = (entry: ArtifactEntry) => {
    const question = deleteArtifactQuestion(entry.title);
    alert(question.title, question.body, [
      { text: question.cancelLabel, style: 'cancel' },
      {
        text: question.deleteLabel,
        style: 'destructive',
        onPress: () => {
          void api
            .deleteArtifact(artifactDeleteId(entry))
            .then(() => {
              setItems((current) => (current ? removeArtifactEntry(current, entry.id) : current));
              unpinLibraryEntry(entry.id);
              setMenuEntry((current) => (current && current.id === entry.id ? null : current));
              setPreview((current) => (current?.kind === 'artifact' && current.entry.id === entry.id ? null : current));
              setPreviewMenuOpen(false);
              void loadFirst();
              void refreshNow();
            })
            .catch((caught: unknown) => alert('Could not delete', caught instanceof Error ? caught.message : 'Try again.'));
        },
      },
    ]);
  };
  const askDeleteMedia = (item: Extract<LibItem, { kind: 'media' }>) => {
    const question = deleteMediaQuestion(item.file.kind);
    alert(question.title, question.body, [
      { text: question.cancelLabel, style: 'cancel' },
      {
        text: question.deleteLabel,
        style: 'destructive',
        onPress: () => {
          void api
            .deleteMediaItem(item.file.id)
            .then(() => {
              removeMediaFile(item.file.id);
              setMediaMenu((current) => (current && current.file.id === item.file.id ? null : current));
              setPreview((current) =>
                current?.kind === 'media' && current.item.file.id === item.file.id ? null : current,
              );
              setPreviewMenuOpen(false);
              void refreshMediaJobs();
            })
            .catch((caught: unknown) => alert('Could not delete', caught instanceof Error ? caught.message : 'Try again.'));
        },
      },
    ]);
  };
  const unfiltered = libraryUnfiltered({ segment, type, query: debouncedQuery });
  const changed = useMemo(() => changedToday(items ?? [], new Date()), [items]);
  const changedIds = useMemo(() => changed.map((entry) => entry.id), [changed]);

  const rows = useMemo<LibItem[]>(() => {
    if (segment === 'apps') {
      return appsShown.length > 0 ? [{ kind: 'apps', key: 'apps' }] : [];
    }
    const mediaRows = mediaRowsFor(mediaJobs ?? [], type, debouncedQuery);
    // Changed today comes first, then Pinned, then apps, then the rest (TASK-18B 10).
    const listEntries = withoutChanged(items ?? [], changedIds, unfiltered);
    const artifactRows: LibItem[] = listEntries.map((entry) => ({
      kind: 'artifact',
      key: `art:${entry.id}`,
      entry,
    }));
    const split = splitPinned(listEntries, prefs.pinned);
    const pinnedRows: LibItem[] =
      segment === 'all' || segment === 'files'
        ? split.pinned.map((entry) => ({ kind: 'artifact' as const, key: `art:${entry.id}`, entry }))
        : [];
    let picked: LibItem[];
    if (segment === 'media') {
      picked = [
        ...mediaRows,
        ...artifactRows.filter(
          (row) =>
            row.kind === 'artifact' &&
            (isVideoFile(row.entry.artifact.mimeType, row.entry.artifact.name) ||
              isImageMime(row.entry.artifact.mimeType, row.entry.artifact.name) ||
              row.entry.artifact.mimeType.toLowerCase().startsWith('image/')),
        ),
      ];
    } else if (segment === 'files') {
      picked = artifactRows.filter((row) => row.kind === 'artifact' && !isImageMime(row.entry.artifact.mimeType, row.entry.artifact.name));
    } else if (type === 'videos') {
      // Video results made here come first, then video files from the library.
      picked = [...mediaRows, ...artifactRows.filter((row) => row.kind === 'artifact' && isVideoFile(row.entry.artifact.mimeType, row.entry.artifact.name))];
    } else {
      picked = [...mediaRows, ...artifactRows];
    }
    const pinnedIds = new Set(split.pinned.map((entry) => entry.id));
    const rest = picked.filter((row) => !(row.kind === 'artifact' && pinnedIds.has(row.entry.id)));
    const result: LibItem[] = [];
    if (pinnedRows.length > 0) {
      result.push({ kind: 'heading', key: 'heading:pinned', label: 'Pinned' }, ...pinnedRows);
    }
    if (segment === 'all' && allTiles.apps.length > 0) result.push({ kind: 'apps', key: 'apps' });
    result.push(...rest);
    return result;
  }, [mediaJobs, items, type, debouncedQuery, segment, prefs.pinned, changedIds, unfiltered, allTiles.apps.length, appsShown.length]);

  const listHeader = useMemo(() => {
    return (
      <View style={{ gap: spacing.sm, paddingTop: spacing.md, paddingBottom: spacing.md }}>
        <View style={{ paddingHorizontal: spacing.lg }}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder="Search files and apps"
            accessibilityLabel="Search files and apps"
            right={
              <IconButton
                label="Order"
                onPress={() => setSortMenuOpen(true)}
                icon={<SlidersHorizontal size={20} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            }
          />
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: spacing.sm, paddingHorizontal: spacing.lg }}
        >
          {segmentOptions.map((option) => (
            <ChoiceChip
              key={option.id}
              label={option.label}
              selected={segment === option.id}
              onPress={() => {
                setSegment(option.id);
                setType('');
              }}
            />
          ))}
        </ScrollView>
        {segment === 'files' && typeOptions.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: spacing.sm, paddingHorizontal: spacing.lg }}
          >
            {typeOptions.map((option) => (
              <ChoiceChip
                key={option.id || 'all'}
                label={option.label}
                selected={type === option.id}
                onPress={() => setType(option.id)}
              />
            ))}
          </ScrollView>
        ) : null}
        {myAppsError && (segment === 'all' || segment === 'apps') ? (
          <View style={{ paddingHorizontal: spacing.lg }}>
            <ErrorState message={myAppsError} onRetry={() => void refreshMyAppsIndex()} retryLabel="Try again" />
          </View>
        ) : null}
        {segment === 'all' && !filtersActive && changed.length > 0 ? (
          <View style={{ gap: spacing.sm }}>
            <Text
              accessibilityRole="header"
              style={{ ...typeScale.caption, color: colors.inkMuted, fontFamily: fonts.semibold, paddingHorizontal: spacing.lg }}
            >
              Changed today ({changed.length})
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: spacing.sm, paddingHorizontal: spacing.lg }}
            >
              {changed.map((entry) => (
                <ChangedCard
                  key={`changed:${entry.id}`}
                  entry={entry}
                  isNew={isNewEntry(entry, prefs.opened)}
                  onPress={() => openEntry(entry)}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}
      </View>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, type, segment, colors, typeOptions, changed, prefs.opened, myAppsError, refreshMyAppsIndex, appsShown.length]);

  const openVideoEntry = (entry: ArtifactEntry) => {
    const context = { baseUrl: serverUrl, origin: 'Library', botId: null };
    const tapped = videoFromLibraryEntry(entry, context);
    if (!tapped) return;
    const videos = (items ?? [])
      .map((candidate) => videoFromLibraryEntry(candidate, context))
      .filter((video): video is NonNullable<typeof video> => video !== null);
    if (!videos.some((video) => video.id === tapped.id)) videos.push(tapped);
    const row = registerVideoRow({ videos, source: 'library' });
    router.push({ pathname: '/video', params: { row: row.id, id: tapped.id } });
  };

  const openMedia = (item: Extract<LibItem, { kind: 'media' }>) => {
    if (item.file.kind === 'video') {
      const video = videoFromMediaFile(item.file, mediaMetaForJob(item.job, item.file.id), { baseUrl: serverUrl, origin: 'Library', botId: null });
      const videos = (mediaJobs ?? [])
        .filter((entry) => entry.status === 'done')
        .flatMap((entry) => (entry.files ?? []).filter((file) => file.kind === 'video').map((file) => videoFromMediaFile(file, mediaMetaForJob(entry, file.id), { baseUrl: serverUrl, origin: 'Library', botId: null })));
      if (!videos.some((entry) => entry.id === video.id)) videos.push(video);
      const row = registerVideoRow({ videos, source: 'library' });
      router.push({ pathname: '/video', params: { row: row.id, id: video.id } });
      return;
    }
    setPreviewError(null);
    setPreviewText(null);
    setPreview({ kind: 'media', item });
  };

  // Hoisted so the header (which builds the Changed today cards) can call it.
  function openSheetEntry(entry: ArtifactEntry) {
    markLibraryOpened(entry.id);
    setPreviewError(null);
    setPreviewText(null);
    setPreviewMenuOpen(false);
    setPreview({ kind: 'artifact', entry });
    if (previewKind(entry) === 'doc') {
      void readArtifactText(entry.artifact)
        .then((text) => setPreviewText(text))
        .catch((caught: unknown) => setPreviewError(caught instanceof Error ? caught.message : 'Could not read this file.'));
    }
  }

  // Hoisted so the header (Changed today) and rows can open files inside the app.
  function openEntry(entry: ArtifactEntry) {
    if (isVideoFile(entry.artifact.mimeType, entry.artifact.name)) {
      openVideoEntry(entry);
      return;
    }
    if (isImageMime(entry.artifact.mimeType, entry.artifact.name) || previewKind(entry) === 'image') {
      // Pictures keep the sheet preview over the page (TASK-18A 3).
      openSheetEntry(entry);
      return;
    }
    // Every document and file opens in the in-app document viewer (TASK-DOCS-VIEWER 4).
    markLibraryOpened(entry.id);
    router.push(artifactRouteParams(entry.artifact, entry.title));
  }

  if (items === null && !error && segment !== 'apps') {
    return (
      <View accessibilityLabel="Loading the library">
        <SkeletonRows rows={6} />
      </View>
    );
  }

  const previewEntry = preview?.kind === 'artifact' ? preview.entry : null;
  const previewMedia = preview?.kind === 'media' ? preview.item : null;
  const previewTitle = previewEntry ? previewEntry.title : previewMedia ? previewMedia.job.prompt || previewMedia.file.name : '';
  const previewName = previewEntry ? previewEntry.artifact.name : previewMedia ? previewMedia.file.name : '';
  const previewKindValue = previewEntry ? previewKind(previewEntry) : previewMedia ? 'image' : 'other';
  const previewSource = previewEntry
    ? makeImageSource(previewEntry.artifact.url)
    : previewMedia
      ? makeImageSource(mediaFileUrl(previewMedia.file.id))
      : null;

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) =>
          item.kind === 'apps' ? (
            <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.sm }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {(segment === 'all' ? allTiles.apps : appsShown).map((app) => (
                  <Pressable
                    key={app.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${ownerName(app.name, 40)}, app`}
                    onPress={() => router.push({ pathname: '/my-app/[id]', params: { id: app.id } })}
                    onLongPress={() => openAppMenu(app.id, app.name)}
                    delayLongPress={350}
                    style={({ pressed }) => ({
                      width: '31%',
                      minHeight: 76,
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      padding: spacing.sm,
                      borderWidth: hairline,
                      borderColor: colors.line,
                      borderRadius: 12,
                      backgroundColor: colors.surface,
                      opacity: pressed ? 0.7 : 1,
                    })}
                  >
                    <Text style={{ fontSize: 26, lineHeight: 32 }}>{app.icon || '📱'}</Text>
                    <Text numberOfLines={1} style={{ ...typeScale.caption, color: colors.ink, fontFamily: fonts.medium }}>
                      {ownerName(app.name, 18)}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {segment === 'all' && allTiles.hasMore ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="See all apps"
                  onPress={() => setSegment('apps')}
                  style={{ minHeight: 48, justifyContent: 'center' }}
                >
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.accent, fontFamily: fonts.semibold }}>See all</Text>
                </Pressable>
              ) : null}
            </View>
          ) : item.kind === 'heading' ? (
            <Text
              accessibilityRole="header"
              style={{
                ...typeScale.caption,
                color: colors.inkMuted,
                fontFamily: fonts.semibold,
                paddingHorizontal: spacing.lg,
                paddingTop: spacing.sm,
                paddingBottom: spacing.xs,
                borderTopWidth: hairline,
                borderColor: colors.line,
              }}
            >
              {item.label}
            </Text>
          ) : item.kind === 'artifact' ? (
            <ArtifactRow
              entry={item.entry}
              pinned={prefs.pinned.includes(item.entry.id)}
              onPress={() => openEntry(item.entry)}
              onMenu={() => setMenuEntry(item.entry)}
            />
          ) : item.file.kind === 'video' ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingLeft: spacing.lg,
                paddingRight: spacing.xs,
                paddingVertical: spacing.xs,
                borderTopWidth: hairline,
                borderColor: colors.line,
              }}
            >
              <View style={{ flex: 1 }}>
                <ChatMedia
                  item={{ kind: 'video', video: videoFromMediaFile(item.file, mediaMetaForJob(item.job, item.file.id), { baseUrl: serverUrl, origin: 'Library', botId: null }) }}
                  fixedSize={{ width: 120, height: 72 }}
                  onPress={() => openMedia(item)}
                  onLongPress={() => setMediaMenu(item)}
                />
              </View>
              <IconButton
                label={`Actions for ${truncate(item.job.prompt || item.file.name, 40)}`}
                onPress={() => setMediaMenu(item)}
                icon={<MoreVertical size={20} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            </View>
          ) : (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingRight: spacing.xs,
                borderTopWidth: hairline,
                borderColor: colors.line,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${truncate(item.job.prompt || 'Made picture', 60)}. Picture. ${item.file.name}. ${formatBytes(item.file.size)}. Open preview.`}
                accessibilityHint="Hold for actions"
                onPress={() => openMedia(item)}
                onLongPress={() => setMediaMenu(item)}
                delayLongPress={350}
                style={({ pressed }) => ({
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  paddingLeft: spacing.lg,
                  paddingRight: spacing.xs,
                  paddingVertical: spacing.md,
                  minHeight: 64,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <FileTile type="images" imageUrl={mediaFileUrl(item.file.id)} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text numberOfLines={1} style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                    {truncate(item.job.prompt || item.file.name, 60)}
                  </Text>
                  <MetaLine
                    numberOfLines={1}
                    parts={['Picture', truncate(item.file.name, 34), formatBytes(item.file.size), formatRelative(item.file.createdAt ?? item.job.createdAt)]}
                  />
                </View>
              </Pressable>
              <IconButton
                label={`Actions for ${truncate(item.job.prompt || item.file.name, 40)}`}
                onPress={() => setMediaMenu(item)}
                icon={<MoreVertical size={20} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            </View>
          )
        }
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          segment === 'apps' ? (
            appsShown.length > 0 ? undefined : myAppsError ? undefined : <EmptyState body={APPS_EMPTY_TEXT} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => void loadFirst()} />
          ) : filtersActive ? (
            <EmptyState
              title="No files match"
              body="Try a different search or filter, or clear them to see all files."
              actionLabel="Clear filters"
              onAction={() => {
                setQuery('');
                setType('');
              }}
            />
          ) : (
            <EmptyState
              art={<EmptyLibraryArt />}
              body="Files My Agent makes for you, and files you upload in chat, will appear here. Ask My Agent in chat to prepare a document, a table or a summary."
              actionLabel="Open Chat"
              onAction={() => router.navigate('/')}
            />
          )
        }
        ListFooterComponent={
          <View style={{ paddingVertical: spacing.lg, alignItems: 'center' }}>
            {error && rows.length > 0 ? (
              <ErrorState message={error} onRetry={() => void loadMore()} retryLabel="Try again" />
            ) : loadingMore ? (
              <ActivityIndicator color={colors.accent} accessibilityLabel="Loading more files" />
            ) : hasMore ? (
              <Secondary>Scroll down to load more.</Secondary>
            ) : null}
          </View>
        }
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void Promise.all([loadFirst(), online ? refreshNow() : Promise.resolve()]).finally(() =>
                setRefreshing(false),
              );
            }}
            colors={[colors.accent]}
            tintColor={colors.accent}
          />
        }
        contentContainerStyle={{ paddingBottom: bottomBarClearance(insets.bottom) }}
        initialNumToRender={14}
        windowSize={9}
      />

      <BottomFade />

      <FloatingMenu
        visible={sortMenuOpen}
        onClose={() => setSortMenuOpen(false)}
        title="Order"
        items={sortOptions.map((option) => ({
          key: option.id,
          label: option.label,
          Icon: sort === option.id ? Check : ChevronRight,
          onPress: () => setSort(option.id),
        }))}
      />

      <FloatingMenu
        visible={menuEntry !== null}
        onClose={() => setMenuEntry(null)}
        title={menuEntry ? `Actions for ${menuEntry.title}` : 'Actions'}
        items={
          menuEntry
            ? [
                {
                  key: 'pin',
                  label: prefs.pinned.includes(menuEntry.id) ? 'Unpin' : 'Pin',
                  Icon: Pin,
                  onPress: () => pinLibraryEntry(menuEntry.id),
                },
                { key: 'share', label: 'Share', Icon: Share2, onPress: () => void shareArtifact(menuEntry.artifact).catch((caught: unknown) => alert('Could not share', caught instanceof Error ? caught.message : 'Try again.')) },
                { key: 'open', label: 'Open with phone app', Icon: ExternalLink, onPress: () => void openArtifact(menuEntry.artifact).catch((caught: unknown) => alert('Could not open', caught instanceof Error ? caught.message : 'Try again.')) },
                { key: 'delete', label: 'Delete', Icon: Trash2, destructive: true, onPress: () => askDeleteArtifact(menuEntry) },
              ]
            : []
        }
      />

      <FloatingMenu
        visible={mediaMenu !== null}
        onClose={() => setMediaMenu(null)}
        title="Actions"
        items={
          mediaMenu
            ? [
                {
                  key: 'delete',
                  label: 'Delete',
                  Icon: Trash2,
                  destructive: true,
                  onPress: () => askDeleteMedia(mediaMenu),
                },
              ]
            : []
        }
      />

      {/* Sheet for documents and pictures: close at left, three dots at right. */}
      <Modal
        visible={preview !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setPreview(null)}
        statusBarTranslucent
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', justifyContent: 'flex-end' }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close preview"
            onPress={() => setPreview(null)}
            style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
          />
          <View
            accessibilityViewIsModal
            style={{
              maxHeight: '88%',
              minHeight: '55%',
              backgroundColor: colors.surface,
              borderTopLeftRadius: radii.bubble,
              borderTopRightRadius: radii.bubble,
              borderTopWidth: hairline,
              borderColor: colors.line,
              paddingBottom: Math.max(insets.bottom, spacing.lg),
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: spacing.xs }}>
              <IconButton
                label="Close preview"
                onPress={() => setPreview(null)}
                icon={<X size={22} color={colors.ink} strokeWidth={1.75} />}
              />
              <Text numberOfLines={1} style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold, flex: 1 }}>
                {previewTitle}
              </Text>
              <IconButton
                label="Preview actions"
                onPress={() => setPreviewMenuOpen(true)}
                icon={<MoreVertical size={22} color={colors.ink} strokeWidth={1.75} />}
              />
            </View>
            {preview ? (
              <View style={{ flex: 1, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>
                {previewKindValue === 'image' && previewSource ? (
                  <Image
                    source={previewSource}
                    style={{ flex: 1, minHeight: 240, borderRadius: radii.card, backgroundColor: colors.background }}
                    contentFit="contain"
                    accessibilityLabel={previewName}
                  />
                ) : previewKindValue === 'doc' ? (
                  previewError ? (
                    <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                      {previewError}
                    </Text>
                  ) : (
                    <ScrollView style={{ flex: 1 }}>
                      <Text selectable style={{ ...typeScale.secondary, color: colors.ink }}>
                        {previewText ?? 'Loading…'}
                      </Text>
                    </ScrollView>
                  )
                ) : (
                  <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md }}>
                    <FileTile type={previewEntry?.type ?? 'files'} imageUrl={null} />
                    <Secondary numberOfLines={1}>{previewName}</Secondary>
                    <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                      {previewEntry ? (
                        <ChoiceChip
                          label="Open with phone app"
                          selected={false}
                          onPress={() => void openArtifact(previewEntry.artifact).catch((caught: unknown) => alert('Could not open', caught instanceof Error ? caught.message : 'Try again.'))}
                        />
                      ) : null}
                      {previewEntry ? (
                        <ChoiceChip
                          label="Share"
                          selected={false}
                          onPress={() => void shareArtifact(previewEntry.artifact).catch((caught: unknown) => alert('Could not share', caught instanceof Error ? caught.message : 'Try again.'))}
                        />
                      ) : null}
                    </View>
                  </View>
                )}
              </View>
            ) : null}
            {previewEntry || previewMedia ? (
              <FloatingMenu
                visible={previewMenuOpen}
                onClose={() => setPreviewMenuOpen(false)}
                title="Preview actions"
                items={
                  previewEntry
                    ? [
                        {
                          key: 'pin',
                          label: prefs.pinned.includes(previewEntry.id) ? 'Unpin' : 'Pin',
                          Icon: Pin,
                          onPress: () => pinLibraryEntry(previewEntry.id),
                        },
                        {
                          key: 'share',
                          label: 'Share',
                          Icon: Share2,
                          onPress: () => void shareArtifact(previewEntry.artifact).catch((caught: unknown) => alert('Could not share', caught instanceof Error ? caught.message : 'Try again.')),
                        },
                        {
                          key: 'open',
                          label: 'Open with phone app',
                          Icon: ExternalLink,
                          onPress: () => void openArtifact(previewEntry.artifact).catch((caught: unknown) => alert('Could not open', caught instanceof Error ? caught.message : 'Try again.')),
                        },
                        {
                          key: 'delete',
                          label: 'Delete',
                          Icon: Trash2,
                          destructive: true,
                          onPress: () => askDeleteArtifact(previewEntry),
                        },
                      ]
                    : previewMedia
                      ? [
                          {
                            key: 'delete',
                            label: 'Delete',
                            Icon: Trash2,
                            destructive: true,
                            onPress: () => askDeleteMedia(previewMedia),
                          },
                        ]
                      : []
                }
              />
            ) : null}
            {previewEntry ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.xs }}>
                <ChoiceChip
                  label={prefs.pinned.includes(previewEntry.id) ? 'Unpin' : 'Pin'}
                  selected={prefs.pinned.includes(previewEntry.id)}
                  onPress={() => pinLibraryEntry(previewEntry.id)}
                />
                <ChoiceChip
                  label="Share"
                  selected={false}
                  onPress={() => void shareArtifact(previewEntry.artifact).catch((caught: unknown) => alert('Could not share', caught instanceof Error ? caught.message : 'Try again.'))}
                />
                <ChoiceChip
                  label="Open"
                  selected={false}
                  onPress={() => void openArtifact(previewEntry.artifact).catch((caught: unknown) => alert('Could not open', caught instanceof Error ? caught.message : 'Try again.'))}
                />
                <DeleteChip onPress={() => askDeleteArtifact(previewEntry)} />
              </View>
            ) : null}
            {previewMedia ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.xs }}>
                <DeleteChip onPress={() => askDeleteMedia(previewMedia)} />
              </View>
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

export default function LibraryScreen() {
  const { colors } = useTheme();
  return (
    <RequireSession>
      <TabScreen
        title="Library"
        headerRight={
          <IconButton
            label="Create"
            onPress={() => router.push('/create')}
            icon={<Plus size={22} color={colors.ink} strokeWidth={1.75} />}
          />
        }
      >
        <KeyboardAvoider>
          <LibraryContent />
        </KeyboardAvoider>
      </TabScreen>
    </RequireSession>
  );
}
