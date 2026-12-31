import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  SectionList,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  ChoiceChip,
  EmptyState,
  ErrorState,
  Heading,
  OfflineBar,
  ScreenHeader,
  SearchField,
  Secondary,
  Sheet,
  SkeletonRows,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { EmptyMemoryArt } from '../components/EmptyArt';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import {
  areaLabels,
  memoryAreas,
  type MemoryArea,
  type MemoryNote,
  type MemoryUpdate,
  type MemoryView,
} from '../api/types';
import { alert } from '../lib/alert';
import { formatRelative, truncate } from '../lib/format';

const statusLabels: Record<string, string> = {
  stated: 'You said so',
  observed: 'Seen in use',
  tentative: 'Tentative',
};

const reasonLabels: Record<string, string> = {
  superseded: 'Replaced by a newer note',
  merged: 'Merged into another note',
  duplicate: 'Duplicate',
  expired: 'Expired',
  stale: 'Out of date',
  obsolete: 'No longer true',
  contradicted: 'Contradicted',
  manual: 'Forgotten by you',
};

function slugOf(path: string): string {
  const index = path.indexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

function hasNotes(update: unknown): update is MemoryUpdate {
  return Boolean(update && typeof update === 'object' && Array.isArray((update as MemoryUpdate).notes));
}

function MemoryContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow, refreshTick } = useApp();
  const [memory, setMemory] = useState<MemoryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');

  const [editing, setEditing] = useState<MemoryNote | null>(null);
  const [editText, setEditText] = useState('');
  const [editBusy, setEditBusy] = useState<'save' | 'forget' | null>(null);

  const [adding, setAdding] = useState(false);
  const [addArea, setAddArea] = useState<MemoryArea>('about');
  const [addText, setAddText] = useState('');
  const [addBusy, setAddBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const view = await api.getMemory();
      setMemory(view);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load memory.');
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const needle = query.trim().toLowerCase();
  const hasAnyNotes = (memory?.notes.length ?? 0) > 0;

  const sections = useMemo(() => {
    const notes = (memory?.notes ?? []).filter((note) => {
      if (!needle) return true;
      return `${note.text} ${areaLabels[note.area]} ${note.area}`.toLowerCase().includes(needle);
    });
    return memoryAreas
      .map((area) => ({
        area,
        title: areaLabels[area],
        data: notes.filter((note) => note.area === area),
      }))
      .filter((section) => section.data.length > 0);
  }, [memory, needle]);

  const archive = useMemo(() => {
    const list = memory?.archive ?? [];
    if (!needle) return list;
    return list.filter((entry) => `${entry.text} ${areaLabels[entry.area] ?? entry.area}`.toLowerCase().includes(needle));
  }, [memory, needle]);

  const openEdit = (note: MemoryNote) => {
    setEditing(note);
    setEditText(note.text);
  };

  const saveEdit = async () => {
    if (!editing || editBusy) return;
    const text = editText.trim();
    if (!text) {
      alert('A note needs text', 'Write what you want My Agent to remember, or forget the note.');
      return;
    }
    setEditBusy('save');
    try {
      const update = await api.editNote(editing.area, slugOf(editing.path), text);
      if (hasNotes(update)) setMemory(update);
      else await load();
      setEditing(null);
    } catch (caught) {
      alert('Could not save the note', caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      setEditBusy(null);
    }
  };

  const confirmForget = () => {
    if (!editing || editBusy) return;
    const target = editing;
    alert('Forget this note?', 'My Agent will stop using it. It moves to the archive below.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Forget',
        style: 'destructive',
        onPress: async () => {
          setEditBusy('forget');
          try {
            const update = await api.forgetNote(target.area, slugOf(target.path));
            if (hasNotes(update)) setMemory(update);
            else await load();
            setEditing(null);
          } catch (caught) {
            alert('Could not forget the note', caught instanceof Error ? caught.message : 'Try again.');
          } finally {
            setEditBusy(null);
          }
        },
      },
    ]);
  };

  const saveAdd = async () => {
    if (addBusy) return;
    const text = addText.trim();
    if (!text) {
      alert('A note needs text', 'Write what you want My Agent to remember.');
      return;
    }
    setAddBusy(true);
    try {
      const update = await api.addNote(addArea, text);
      if (hasNotes(update)) setMemory(update);
      else await load();
      setAdding(false);
      setAddText('');
    } catch (caught) {
      alert('Could not add the note', caught instanceof Error ? caught.message : 'Try again.');
    } finally {
      setAddBusy(false);
    }
  };

  const header = (
    <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm, gap: spacing.sm }}>
      <Secondary>What My Agent remembers about you. Tap a note to change or forget it.</Secondary>
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder="Search memory"
        accessibilityLabel="Search memory"
      />
      {memory && memory.saving === false ? (
        <Text style={{ ...typeScale.secondary, color: colors.attention }}>
          Memory saving is turned off in My Agent on your PC, so new memories are not kept.
        </Text>
      ) : null}
      {hasAnyNotes || needle ? (
        <View style={{ flexDirection: 'row' }}>
          <Button
            label="Add a note"
            variant="outline"
            fullWidth={false}
            onPress={() => {
              setAddArea('about');
              setAddText('');
              setAdding(true);
            }}
          />
        </View>
      ) : null}
    </View>
  );

  const footer =
    memory && archive.length > 0 ? (
      <View style={{ paddingTop: spacing.xl }}>
        <Heading style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>Archived</Heading>
        {archive.map((entry) => (
          <View
            key={`${entry.path}:${entry.archived}`}
            style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: 2, borderTopWidth: hairline, borderColor: colors.line }}
          >
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>{entry.text}</Text>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              {reasonLabels[entry.reason] ?? entry.reason}
              {entry.by ? ` · ${entry.by}` : ''} · {formatRelative(entry.archived)}
            </Text>
          </View>
        ))}
      </View>
    ) : null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Memory" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
      {memory === null && !error ? (
        <View>
          {header}
          <SkeletonRows rows={6} />
        </View>
      ) : memory === null ? (
        <ErrorState message={error ?? 'Could not load memory.'} onRetry={() => void load()} />
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(note) => note.path}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${item.text}. ${statusLabels[item.status] ?? item.status}. Updated ${formatRelative(item.updated)}. Change or forget this note.`}
              onPress={() => openEdit(item)}
              style={({ pressed }) => ({
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.md,
                gap: 4,
                minHeight: 64,
                borderTopWidth: hairline,
                borderColor: colors.line,
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Text style={{ ...typeScale.message, color: colors.ink }}>{item.text}</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {[statusLabels[item.status] ?? item.status, `Updated ${formatRelative(item.updated)}`, item.edited ? 'Edited' : null]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </Pressable>
          )}
          renderSectionHeader={({ section }) => (
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.sm }}>
              <Heading>{section.title}</Heading>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{section.data.length}</Text>
            </View>
          )}
          ListHeaderComponent={header}
          ListEmptyComponent={
            needle ? (
              <EmptyState
                title="No notes match"
                body="Try a shorter search, or clear it to see every note."
                actionLabel="Clear search"
                onAction={() => setQuery('')}
              />
            ) : (
              <EmptyState
                art={<EmptyMemoryArt />}
                body="Ask My Agent in chat to remember something, or add a note here. Notes you add are used in later chats."
                actionLabel="Add a note"
                onAction={() => {
                  setAddArea('about');
                  setAddText('');
                  setAdding(true);
                }}
              />
            )
          }
          ListFooterComponent={
            <View>
              {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
              {footer}
            </View>
          }
          stickySectionHeadersEnabled={false}
          contentContainerStyle={{ paddingBottom: spacing.xl }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void Promise.all([load(), online ? refreshNow() : Promise.resolve()]).finally(() =>
                  setRefreshing(false),
                );
              }}
              colors={[colors.accent]}
              tintColor={colors.accent}
            />
          }
        />
      )}
      </KeyboardAvoider>

      <Sheet visible={editing !== null} onClose={() => (editBusy ? undefined : setEditing(null))} title="Note" hasField>
        {editing ? (
          <View style={{ padding: spacing.lg, gap: spacing.md }}>
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              {areaLabels[editing.area]} · {statusLabels[editing.status] ?? editing.status}
            </Text>
            <TextInput
              value={editText}
              onChangeText={setEditText}
              multiline
              editable={!editBusy}
              accessibilityLabel="Note text"
              style={{
                ...typeScale.message,
                color: colors.ink,
                fontFamily: fonts.body,
                minHeight: 110,
                borderWidth: hairline,
                borderColor: colors.line,
                borderRadius: radii.card,
                backgroundColor: colors.surface,
                padding: spacing.md,
                textAlignVertical: 'top',
              }}
            />
            <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
              <Button
                label="Save"
                fullWidth={false}
                loading={editBusy === 'save'}
                disabled={editBusy !== null && editBusy !== 'save'}
                onPress={() => void saveEdit()}
              />
              <Button
                label="Forget"
                variant="outline"
                fullWidth={false}
                loading={editBusy === 'forget'}
                disabled={editBusy !== null && editBusy !== 'forget'}
                onPress={confirmForget}
              />
            </View>
          </View>
        ) : null}
      </Sheet>

      <Sheet visible={adding} onClose={() => (addBusy ? undefined : setAdding(false))} title="Add a note" hasField>
        <View style={{ padding: spacing.lg, gap: spacing.md }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Where does it belong?</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {memoryAreas.map((area) => (
              <ChoiceChip
                key={area}
                label={areaLabels[area]}
                selected={addArea === area}
                onPress={() => setAddArea(area)}
              />
            ))}
          </View>
          <TextInput
            value={addText}
            onChangeText={setAddText}
            multiline
            editable={!addBusy}
            placeholder="For example: Keep replies short."
            placeholderTextColor={colors.inkMuted}
            accessibilityLabel="New note text"
            style={{
              ...typeScale.message,
              color: colors.ink,
              fontFamily: fonts.body,
              minHeight: 100,
              borderWidth: hairline,
              borderColor: colors.line,
              borderRadius: radii.card,
              backgroundColor: colors.surface,
              padding: spacing.md,
              textAlignVertical: 'top',
            }}
          />
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
            {truncate('My Agent uses this note in later chats. You can change or forget it at any time.', 120)}
          </Text>
          <Button label="Save note" loading={addBusy} onPress={() => void saveAdd()} />
        </View>
      </Sheet>
    </SafeAreaView>
  );
}

export default function MemoryScreen() {
  return (
    <RequireSession>
      <MemoryContent />
    </RequireSession>
  );
}
