import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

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
  type AddedSkill,
  type AddedSkillPreview,
  type ArchivedLearnedSkill,
  type LearnedSkill,
  type LocalSkill,
  type MemoryArea,
  type MemoryArchived,
  type MemoryNote,
  type MemoryUpdate,
  type MemoryView,
  type SkillHistory,
} from '../api/types';
import { alert } from '../lib/alert';
import { formatRelative, truncate } from '../lib/format';
import { isolateBidi } from '../lib/bidi';
import { renameEngineText } from '../lib/engine-name';
import {
  MEMORY_ADDED_ERROR,
  MEMORY_EXPORT_ERROR,
  MEMORY_IMPORT_ERROR,
  MEMORY_OLDER_SERVER_MESSAGE,
  MEMORY_READ_ERROR,
  MEMORY_SAVE_ERROR,
  MEMORY_SKILL_ERROR,
  NOTE_CHARS,
  SKILL_DESCRIPTION_CHARS,
  addedSkillAddBody,
  addedSkillAddReady,
  confirmDeleteSkillCopy,
  confirmForgetArchivedNoteCopy,
  confirmForgetArchivedSkillCopy,
  confirmImportMemoryCopy,
  confirmRemoveAddedSkillCopy,
  confirmRestoreSkillVersionCopy,
  isMemoryOlderServer,
  memoryErrorMessage,
  parseAddedSkillPreview,
  parseLocalSkills,
  parseMemoryImport,
  parseSkillHistory,
  safeMemoryExportName,
  skillDisplayName,
  validateAddedSkillInput,
  validateSkillDraft,
  validateSkillEdit,
} from '../lib/memory-manage';

type Segment = 'notes' | 'skills' | 'added' | 'backup';

const segmentLabels: Record<Segment, string> = {
  notes: 'Notes',
  skills: 'Skills',
  added: 'Added skills',
  backup: 'Import & Export',
};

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
  manual: 'Archived by you',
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
  const [older, setOlder] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [segment, setSegment] = useState<Segment>('notes');
  const [busy, setBusy] = useState<string | null>(null);

  const [editing, setEditing] = useState<MemoryNote | null>(null);
  const [editText, setEditText] = useState('');
  const [editBusy, setEditBusy] = useState<'save' | 'forget' | 'archive' | null>(null);

  const [adding, setAdding] = useState(false);
  const [addArea, setAddArea] = useState<MemoryArea>('about');
  const [addText, setAddText] = useState('');
  const [addBusy, setAddBusy] = useState(false);

  const [skillNew, setSkillNew] = useState(false);
  const [editingSkill, setEditingSkill] = useState<LearnedSkill | null>(null);
  const [skillForm, setSkillForm] = useState({ title: '', description: '', body: '' });
  const [skillBusy, setSkillBusy] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<SkillHistory | null>(null);
  const [skillNote, setSkillNote] = useState<string | null>(null);

  const [addedInput, setAddedInput] = useState('');
  const [addedPreview, setAddedPreview] = useState<AddedSkillPreview | null>(null);
  const [previewedInput, setPreviewedInput] = useState('');
  const [addedNote, setAddedNote] = useState<string | null>(null);
  const [localSkills, setLocalSkills] = useState<LocalSkill[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localOlder, setLocalOlder] = useState(false);

  const [backupInput, setBackupInput] = useState('');
  const [importPreview, setImportPreview] = useState<{
    notes: Array<{ area: MemoryArea; text: string }>;
    skipped: number;
  } | null>(null);
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);

  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const load = useCallback(async () => {
    try {
      const view = await api.getMemory();
      if (!mounted.current) return;
      setMemory(view);
      setError(null);
      setOlder(false);
    } catch (caught) {
      if (!mounted.current) return;
      if (isMemoryOlderServer(caught)) {
        setOlder(true);
        setError(null);
      } else {
        setError(memoryErrorMessage(caught, MEMORY_READ_ERROR));
      }
    }
  }, [api]);

  const applyUpdate = useCallback(
    async (update: unknown) => {
      if (hasNotes(update)) {
        if (mounted.current) {
          setMemory(update);
          setOlder(false);
        }
        return;
      }
      await load();
    },
    [load],
  );

  const loadLocal = useCallback(async () => {
    try {
      const raw = await api.getLocalAddedSkills();
      if (!mounted.current) return;
      setLocalSkills(parseLocalSkills(raw));
      setLocalError(null);
      setLocalOlder(false);
    } catch (caught) {
      if (!mounted.current) return;
      if (isMemoryOlderServer(caught)) {
        setLocalOlder(true);
        setLocalError(null);
      } else {
        setLocalError(memoryErrorMessage(caught, MEMORY_ADDED_ERROR));
      }
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  useEffect(() => {
    if (segment === 'added') void loadLocal();
  }, [segment, loadLocal, refreshTick]);

  const needle = query.trim().toLowerCase();
  const hasAnyNotes = (memory?.notes.length ?? 0) > 0;
  const skills = memory?.skills ?? [];
  const skillArchive = memory?.skillArchive ?? [];
  const addedSkills = memory?.addedSkills ?? [];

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

  // --- Notes ---------------------------------------------------------------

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
      await applyUpdate(update);
      setEditing(null);
    } catch (caught) {
      alert('Could not save the note', memoryErrorMessage(caught, MEMORY_SAVE_ERROR));
    } finally {
      if (mounted.current) setEditBusy(null);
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
            await applyUpdate(update);
            setEditing(null);
          } catch (caught) {
            alert('Could not forget the note', memoryErrorMessage(caught, MEMORY_SAVE_ERROR));
          } finally {
            if (mounted.current) setEditBusy(null);
          }
        },
      },
    ]);
  };

  const archiveEditing = async () => {
    if (!editing || editBusy) return;
    const target = editing;
    setEditBusy('archive');
    try {
      const update = await api.archiveNote(target.area, slugOf(target.path));
      await applyUpdate(update);
      setEditing(null);
    } catch (caught) {
      alert('Could not archive the note', memoryErrorMessage(caught, MEMORY_SAVE_ERROR));
    } finally {
      if (mounted.current) setEditBusy(null);
    }
  };

  const runRestoreArchivedNote = async (entry: MemoryArchived) => {
    if (busy) return;
    const key = `note-restore:${entry.path}:${entry.archived}`;
    setBusy(key);
    try {
      const update = await api.restoreArchivedNote(entry.path, entry.archived);
      await applyUpdate(update);
    } catch (caught) {
      alert('Could not restore the note', memoryErrorMessage(caught, MEMORY_SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const runForgetArchivedNote = async (entry: MemoryArchived) => {
    if (busy) return;
    setBusy(`note-forget:${entry.path}:${entry.archived}`);
    try {
      const update = await api.forgetArchivedNote(entry.path, entry.archived);
      await applyUpdate(update);
    } catch (caught) {
      alert('Could not forget the archived note', memoryErrorMessage(caught, MEMORY_SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmForgetArchivedNote = (entry: MemoryArchived) => {
    if (busy) return;
    const copy = confirmForgetArchivedNoteCopy(entry.text);
    alert(copy.title, copy.message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Forget',
        style: 'destructive',
        onPress: () => void runForgetArchivedNote(entry),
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
      await applyUpdate(update);
      setAdding(false);
      setAddText('');
    } catch (caught) {
      alert('Could not add the note', memoryErrorMessage(caught, MEMORY_SAVE_ERROR));
    } finally {
      if (mounted.current) setAddBusy(false);
    }
  };

  // --- Skills --------------------------------------------------------------

  const openNewSkill = () => {
    setSkillNote(null);
    setSkillForm({ title: '', description: '', body: '' });
    setEditingSkill(null);
    setSkillNew(true);
  };

  const openEditSkill = (skill: LearnedSkill) => {
    setSkillNote(null);
    setSkillForm({ title: skill.name, description: skill.description, body: skill.body });
    setSkillNew(false);
    setEditingSkill(skill);
  };

  const closeSkillForm = () => {
    if (skillBusy) return;
    setSkillNew(false);
    setEditingSkill(null);
  };

  const saveNewSkill = async () => {
    if (skillBusy) return;
    const checked = validateSkillDraft(skillForm);
    if (!checked.ok) {
      alert('Check the skill', checked.error);
      return;
    }
    setSkillBusy('new');
    try {
      const update = await api.createSkill({
        title: checked.value.title,
        description: checked.value.description,
        body: checked.value.body,
      });
      await applyUpdate(update);
      if (mounted.current) {
        setSkillNew(false);
        setSkillNote('The skill was saved.');
      }
    } catch (caught) {
      alert('Could not save the skill', memoryErrorMessage(caught, MEMORY_SKILL_ERROR));
    } finally {
      if (mounted.current) setSkillBusy(null);
    }
  };

  const saveEditSkill = async () => {
    if (!editingSkill || skillBusy) return;
    const checked = validateSkillEdit({
      description: skillForm.description,
      body: skillForm.body,
    });
    if (!checked.ok) {
      alert('Check the skill', checked.error);
      return;
    }
    setSkillBusy('edit');
    try {
      const update = await api.editSkill(editingSkill.name, checked.value);
      await applyUpdate(update);
      if (mounted.current) {
        setEditingSkill(null);
        setSkillNote('The skill was changed.');
      }
    } catch (caught) {
      alert('Could not save the skill', memoryErrorMessage(caught, MEMORY_SKILL_ERROR));
    } finally {
      if (mounted.current) setSkillBusy(null);
    }
  };

  const runDeleteSkill = async (skill: LearnedSkill) => {
    if (busy) return;
    setBusy(`skill-delete:${skill.name}`);
    try {
      const update = await api.deleteSkill(skill.name);
      await applyUpdate(update);
      if (historyFor?.name === skill.name) setHistoryFor(null);
    } catch (caught) {
      alert('Could not delete the skill', memoryErrorMessage(caught, MEMORY_SKILL_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmDeleteSkill = (skill: LearnedSkill) => {
    if (busy) return;
    const copy = confirmDeleteSkillCopy(skill.name);
    alert(copy.title, copy.message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => void runDeleteSkill(skill),
      },
    ]);
  };

  const openHistory = async (skill: LearnedSkill) => {
    if (busy) return;
    setSkillNote(null);
    setBusy(`skill-history:${skill.name}`);
    try {
      const raw = await api.getSkillHistory(skill.name);
      const parsed = parseSkillHistory(raw);
      if (!mounted.current) return;
      if (!parsed) {
        alert('Could not read the history', 'The server sent a history the app could not read. Try again.');
        return;
      }
      setHistoryFor(parsed);
    } catch (caught) {
      alert('Could not load the history', memoryErrorMessage(caught, MEMORY_SKILL_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const runRestoreVersion = async (name: string, version: number) => {
    if (busy) return;
    setBusy('skill-restore');
    try {
      const update = await api.restoreSkillVersion(name, version);
      await applyUpdate(update);
      if (mounted.current) {
        setHistoryFor(null);
        setSkillNote(`Version ${version} is in use again.`);
      }
    } catch (caught) {
      alert('Could not restore the version', memoryErrorMessage(caught, MEMORY_SKILL_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmRestoreVersion = (name: string, version: number) => {
    if (busy) return;
    const copy = confirmRestoreSkillVersionCopy(name, version);
    alert(copy.title, copy.message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Restore version',
        onPress: () => void runRestoreVersion(name, version),
      },
    ]);
  };

  const runRestoreArchivedSkill = async (skill: ArchivedLearnedSkill) => {
    if (busy) return;
    setBusy(`skill-archive-restore:${skill.name}:${skill.archived}`);
    try {
      const update = await api.restoreArchivedSkill(skill.name, skill.archived);
      await applyUpdate(update);
    } catch (caught) {
      alert('Could not restore the skill', memoryErrorMessage(caught, MEMORY_SKILL_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const runForgetArchivedSkill = async (skill: ArchivedLearnedSkill) => {
    if (busy) return;
    setBusy(`skill-archive-forget:${skill.name}:${skill.archived}`);
    try {
      const update = await api.forgetArchivedSkill(skill.name, skill.archived);
      await applyUpdate(update);
    } catch (caught) {
      alert('Could not forget the archived skill', memoryErrorMessage(caught, MEMORY_SKILL_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmForgetArchivedSkill = (skill: ArchivedLearnedSkill) => {
    if (busy) return;
    const copy = confirmForgetArchivedSkillCopy(skill.name);
    alert(copy.title, copy.message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Forget',
        style: 'destructive',
        onPress: () => void runForgetArchivedSkill(skill),
      },
    ]);
  };

  // --- Added skills --------------------------------------------------------

  const previewAdded = async () => {
    if (busy) return;
    setAddedNote(null);
    const checked = validateAddedSkillInput(addedInput);
    if (!checked.ok) {
      alert('Check the skill input', checked.error);
      return;
    }
    setBusy('added-preview');
    try {
      const raw = await api.previewAddedSkill(checked.input);
      const parsed = parseAddedSkillPreview(raw);
      if (!mounted.current) return;
      if (!parsed) {
        alert(
          'Could not read the preview',
          'The server sent a preview the app could not read. Try again.',
        );
        return;
      }
      setAddedPreview(parsed);
      setPreviewedInput(addedInput);
      setAddedNote('Check the preview, then press Add skill.');
    } catch (caught) {
      alert('Could not preview the skill', memoryErrorMessage(caught, MEMORY_ADDED_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const runAddSkill = async () => {
    if (busy) return;
    const body = addedSkillAddBody(addedPreview, addedInput, previewedInput);
    if (!body) {
      alert('Preview the skill first', 'Press Preview skill to check it before you add it.');
      return;
    }
    setBusy('added-add');
    try {
      const update = await api.addAddedSkill(body);
      await applyUpdate(update);
      if (mounted.current) {
        setAddedInput('');
        setAddedPreview(null);
        setPreviewedInput('');
        setAddedNote('The skill was added.');
      }
      await loadLocal();
    } catch (caught) {
      alert('Could not add the skill', memoryErrorMessage(caught, MEMORY_ADDED_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const runConfirmAddedSkill = async (skill: AddedSkill) => {
    if (busy) return;
    setBusy(`added-confirm:${skill.name}`);
    try {
      const update = await api.confirmAddedSkill(skill.name, skill.hash);
      await applyUpdate(update);
      if (mounted.current) setAddedNote('The skill change is confirmed.');
    } catch (caught) {
      alert('Could not confirm the skill', memoryErrorMessage(caught, MEMORY_ADDED_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const runRemoveAddedSkill = async (skill: AddedSkill) => {
    if (busy) return;
    setBusy(`added-remove:${skill.name}`);
    try {
      const update = await api.removeAddedSkill(skill.name);
      await applyUpdate(update);
      if (mounted.current) setAddedNote('The added skill was removed.');
      await loadLocal();
    } catch (caught) {
      alert('Could not remove the skill', memoryErrorMessage(caught, MEMORY_ADDED_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmRemoveAddedSkill = (skill: AddedSkill) => {
    if (busy) return;
    const copy = confirmRemoveAddedSkillCopy(skill.name);
    alert(copy.title, copy.message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => void runRemoveAddedSkill(skill),
      },
    ]);
  };

  // --- Import and export ---------------------------------------------------

  const exportMemory = async () => {
    if (exporting) return;
    setExporting(true);
    setBackupError(null);
    setBackupNote(null);
    try {
      const { text, filename } = await api.getMemoryExport();
      const name = safeMemoryExportName(filename);
      const file = new File(Paths.cache, name);
      await file.write(text);
      const available = await Sharing.isAvailableAsync().catch(() => false);
      if (!available) {
        if (mounted.current) {
          setBackupNote(`Saved ${isolateBidi(name)} in the app cache. Sharing is not available on this phone.`);
        }
        return;
      }
      await Sharing.shareAsync(file.uri, {
        mimeType: 'text/markdown',
        dialogTitle: name,
        UTI: 'public.plain-text',
      });
      if (mounted.current) setBackupNote('The memory backup is ready to share.');
    } catch (caught) {
      if (mounted.current) setBackupError(memoryErrorMessage(caught, MEMORY_EXPORT_ERROR));
    } finally {
      if (mounted.current) setExporting(false);
    }
  };

  const checkImportText = () => {
    setBackupError(null);
    setBackupNote(null);
    const parsed = parseMemoryImport(backupInput);
    if (!parsed.ok) {
      setImportPreview(null);
      setBackupError(parsed.error);
      return;
    }
    setImportPreview({ notes: parsed.notes, skipped: parsed.skipped });
  };

  const pickImportFile = async () => {
    if (importing) return;
    setBackupError(null);
    setBackupNote(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', 'text/markdown'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      const text = await new File(asset.uri).text();
      if (!mounted.current) return;
      setBackupInput(text);
      const parsed = parseMemoryImport(text);
      if (parsed.ok) setImportPreview({ notes: parsed.notes, skipped: parsed.skipped });
      else {
        setImportPreview(null);
        setBackupError(parsed.error);
      }
    } catch {
      if (mounted.current) {
        setImportPreview(null);
        setBackupError('Could not read the file. Paste the memory text instead.');
      }
    }
  };

  const runImport = async (notes: Array<{ area: MemoryArea; text: string }>) => {
    if (importing) return;
    setImporting(true);
    setBackupError(null);
    setBackupNote(null);
    try {
      const update = await api.importMemory(notes);
      await applyUpdate(update);
      if (mounted.current) {
        const counts = update?.imported;
        setBackupNote(
          counts
            ? `Imported ${counts.added} notes. ${counts.existing} were already there.`
            : 'The memory import finished.',
        );
        setBackupInput('');
        setImportPreview(null);
      }
    } catch (caught) {
      if (mounted.current) setBackupError(memoryErrorMessage(caught, MEMORY_IMPORT_ERROR));
    } finally {
      if (mounted.current) setImporting(false);
    }
  };

  const confirmImport = () => {
    if (!importPreview || importing) return;
    const parsed = importPreview;
    const copy = confirmImportMemoryCopy(parsed.notes.length, parsed.skipped);
    alert(copy.title, copy.message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Import',
        onPress: () => void runImport(parsed.notes),
      },
    ]);
  };

  // --- Render helpers ------------------------------------------------------

  const cardStyle = {
    gap: spacing.sm,
    borderWidth: hairline,
    borderColor: colors.line,
    borderRadius: radii.card,
    padding: spacing.md,
  };

  const inputStyle = {
    ...typeScale.message,
    color: colors.ink,
    fontFamily: fonts.body,
    borderWidth: hairline,
    borderColor: colors.line,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
    padding: spacing.md,
    textAlignVertical: 'top' as const,
  };

  const segmentBar = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
      {(Object.keys(segmentLabels) as Segment[]).map((key) => (
        <ChoiceChip
          key={key}
          label={segmentLabels[key]}
          selected={segment === key}
          onPress={() => {
            setSegment(key);
            setError(null);
          }}
        />
      ))}
    </View>
  );

  const header = (
    <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm, gap: spacing.sm }}>
      {segmentBar}
      {segment === 'notes' ? (
        <>
          <Secondary>What My Agent remembers about you. Tap a note to change or archive it.</Secondary>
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
        </>
      ) : null}
    </View>
  );

  const footer =
    memory && archive.length > 0 ? (
      <View style={{ paddingTop: spacing.xl }}>
        <Heading style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>
          Archived notes
        </Heading>
        {archive.map((entry) => (
          <View
            key={`${entry.path}:${entry.archived}`}
            style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.xs, borderTopWidth: hairline, borderColor: colors.line }}
          >
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              {isolateBidi(renameEngineText(entry.text))}
            </Text>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              {reasonLabels[entry.reason] ?? entry.reason}
              {entry.by ? ` · ${isolateBidi(entry.by)}` : ''} · {formatRelative(entry.archived)}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              <Button
                label="Restore"
                variant="outline"
                fullWidth={false}
                loading={busy === `note-restore:${entry.path}:${entry.archived}`}
                disabled={busy !== null}
                onPress={() => void runRestoreArchivedNote(entry)}
              />
              <Button
                label="Forget"
                variant="outline"
                fullWidth={false}
                disabled={busy !== null}
                onPress={() => confirmForgetArchivedNote(entry)}
              />
            </View>
          </View>
        ))}
      </View>
    ) : null;

  const renderSkills = () => (
    <View style={{ padding: spacing.lg, gap: spacing.md }}>
      <Secondary>
        Skills My Agent learned from your tasks. Change them, check older versions or delete them.
      </Secondary>
      <View style={{ flexDirection: 'row' }}>
        <Button label="New skill" variant="outline" fullWidth={false} onPress={openNewSkill} />
      </View>
      {skills.length === 0 ? <Secondary>No learned skills yet.</Secondary> : null}
      {skills.map((skill) => (
        <View key={skill.name} style={cardStyle}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
            {isolateBidi(renameEngineText(skillDisplayName(skill.name)))}
          </Text>
          <Secondary>{renameEngineText(skill.description)}</Secondary>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
            {[`Version ${skill.version ?? 1}`, skill.stale ? 'Needs attention' : null, `Updated ${formatRelative(skill.updated)}`]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Edit"
              variant="outline"
              fullWidth={false}
              disabled={busy !== null}
              onPress={() => openEditSkill(skill)}
            />
            <Button
              label="History"
              variant="outline"
              fullWidth={false}
              loading={busy === `skill-history:${skill.name}`}
              disabled={busy !== null}
              onPress={() => void openHistory(skill)}
            />
            <Button
              label="Delete"
              variant="outline"
              fullWidth={false}
              disabled={busy !== null}
              onPress={() => confirmDeleteSkill(skill)}
            />
          </View>
        </View>
      ))}
      {skillArchive.length > 0 ? (
        <>
          <Heading>Archived skills</Heading>
          {skillArchive.map((skill) => (
            <View key={`${skill.name}:${skill.archived}`} style={cardStyle}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                {isolateBidi(renameEngineText(skillDisplayName(skill.name)))}
              </Text>
              <Secondary>{renameEngineText(skill.description)}</Secondary>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                Archived {formatRelative(skill.archived)}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Restore"
                  variant="outline"
                  fullWidth={false}
                  loading={busy === `skill-archive-restore:${skill.name}:${skill.archived}`}
                  disabled={busy !== null}
                  onPress={() => void runRestoreArchivedSkill(skill)}
                />
                <Button
                  label="Forget"
                  variant="outline"
                  fullWidth={false}
                  disabled={busy !== null}
                  onPress={() => confirmForgetArchivedSkill(skill)}
                />
              </View>
            </View>
          ))}
        </>
      ) : null}
      {skillNote ? <Secondary>{skillNote}</Secondary> : null}
    </View>
  );

  const renderAdded = () => {
    const ready = addedSkillAddReady(addedPreview, addedInput, previewedInput);
    return (
      <View style={{ padding: spacing.lg, gap: spacing.md }}>
        <Secondary>
          Skills written elsewhere. My Agent checks every skill before you add it, and shows the
          warnings and source first.
        </Secondary>
        <View style={cardStyle}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Add from link or text</Text>
          <TextInput
            value={addedInput}
            onChangeText={(value) => {
              setAddedInput(value);
              setAddedNote(null);
            }}
            multiline
            placeholder="Paste an https link to a SKILL.md file, or the skill text."
            placeholderTextColor={colors.inkMuted}
            accessibilityLabel="Skill link or text"
            style={{ ...inputStyle, minHeight: 100 }}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Preview skill"
              variant="outline"
              fullWidth={false}
              loading={busy === 'added-preview'}
              disabled={busy !== null && busy !== 'added-preview'}
              onPress={() => void previewAdded()}
            />
            <Button
              label="Add skill"
              fullWidth={false}
              loading={busy === 'added-add'}
              disabled={!ready || (busy !== null && busy !== 'added-add')}
              onPress={() => void runAddSkill()}
            />
          </View>
          {addedPreview ? (
            <View style={{ gap: spacing.xs }}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                {isolateBidi(renameEngineText(skillDisplayName(addedPreview.name)))}
              </Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                From {isolateBidi(addedPreview.source)}
              </Text>
              <Secondary>{renameEngineText(addedPreview.description)}</Secondary>
              {addedPreview.replaces ? (
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  This replaces the skill you added
                  {addedPreview.replaces.source
                    ? ` from ${isolateBidi(addedPreview.replaces.source)}`
                    : ''}
                  .
                </Text>
              ) : null}
              {addedPreview.warnings.map((warning, index) => (
                <Text key={`warning:${index}`} accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                  {renameEngineText(warning)}
                </Text>
              ))}
              {addedPreview.notes.map((note, index) => (
                <Text key={`note:${index}`} style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  {renameEngineText(note)}
                </Text>
              ))}
              {addedPreview.leftOut.length > 0 ? (
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  Left out: {renameEngineText(addedPreview.leftOut.join('; '))}.
                </Text>
              ) : null}
              {!ready ? (
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  Press Preview skill again to check the changed text.
                </Text>
              ) : null}
            </View>
          ) : null}
          {addedNote ? <Secondary>{addedNote}</Secondary> : null}
        </View>

        <Heading>Added skills</Heading>
        {addedSkills.length === 0 ? <Secondary>No added skills yet.</Secondary> : null}
        {addedSkills.map((skill) => (
          <View key={skill.name} style={cardStyle}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
              {isolateBidi(renameEngineText(skillDisplayName(skill.name)))}
            </Text>
            <Secondary>{renameEngineText(skill.description)}</Secondary>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              From {isolateBidi(skill.source)} · {skill.inUse ? 'In use' : 'Needs confirmation'}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {!skill.inUse ? (
                <Button
                  label="Confirm"
                  variant="outline"
                  fullWidth={false}
                  loading={busy === `added-confirm:${skill.name}`}
                  disabled={busy !== null}
                  onPress={() => void runConfirmAddedSkill(skill)}
                />
              ) : null}
              <Button
                label="Remove"
                variant="outline"
                fullWidth={false}
                disabled={busy !== null}
                onPress={() => confirmRemoveAddedSkill(skill)}
              />
            </View>
          </View>
        ))}

        <Heading>Local skill files</Heading>
        {localOlder ? (
          <Secondary>{MEMORY_OLDER_SERVER_MESSAGE}</Secondary>
        ) : localError ? (
          <View style={{ gap: spacing.sm }}>
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
              {localError}
            </Text>
            <View style={{ flexDirection: 'row' }}>
              <Button label="Try again" variant="outline" fullWidth={false} onPress={() => void loadLocal()} />
            </View>
          </View>
        ) : localSkills.length === 0 ? (
          <Secondary>No skill files were found in the usual folders.</Secondary>
        ) : (
          localSkills.map((local) => (
            <View key={local.path} style={cardStyle}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                {isolateBidi(renameEngineText(local.name ? skillDisplayName(local.name) : 'Skill file'))}
              </Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {isolateBidi(local.path)}
              </Text>
              {local.problem ? (
                <Text style={{ ...typeScale.caption, color: colors.attention }}>
                  {renameEngineText(local.problem)}
                </Text>
              ) : (
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                  {local.added
                    ? 'Already added'
                    : local.changed
                      ? 'Changed since you added it'
                      : local.replaces
                        ? 'Would replace an added skill'
                        : 'Not added yet'}
                </Text>
              )}
            </View>
          ))
        )}
      </View>
    );
  };

  const renderBackup = () => (
    <View style={{ padding: spacing.lg, gap: spacing.md }}>
      <Heading>Export memory</Heading>
      <Secondary>
        Save a Markdown backup with your notes, archive and skills. The access key stays in the
        request header and never goes in the file or link.
      </Secondary>
      <View style={{ flexDirection: 'row' }}>
        <Button
          label="Export memory"
          fullWidth={false}
          loading={exporting}
          disabled={exporting}
          onPress={() => void exportMemory()}
        />
      </View>
      {backupNote ? <Secondary>{backupNote}</Secondary> : null}
      {backupError ? (
        <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
          {backupError}
        </Text>
      ) : null}

      <Heading>Import memory</Heading>
      <Secondary>
        Paste JSON or the Markdown that Export makes, or choose a file. You see what will be added
        before it is saved.
      </Secondary>
      <TextInput
        value={backupInput}
        onChangeText={(value) => {
          setBackupInput(value);
          setImportPreview(null);
          setBackupError(null);
        }}
        multiline
        placeholder={'{"notes":[{"area":"preferences","text":"Keep replies short."}]}'}
        placeholderTextColor={colors.inkMuted}
        accessibilityLabel="Memory import text"
        style={{ ...inputStyle, minHeight: 120 }}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <Button
          label="Choose file"
          variant="outline"
          fullWidth={false}
          disabled={importing}
          onPress={() => void pickImportFile()}
        />
        <Button
          label="Check memory text"
          variant="outline"
          fullWidth={false}
          disabled={importing}
          onPress={checkImportText}
        />
      </View>
      {importPreview ? (
        <View style={{ gap: spacing.sm }}>
          <Text style={{ ...typeScale.secondary, color: colors.ink }}>
            {importPreview.notes.length} {importPreview.notes.length === 1 ? 'note' : 'notes'} ready to import.
            {importPreview.skipped > 0
              ? ` ${importPreview.skipped} ${importPreview.skipped === 1 ? 'entry was' : 'entries were'} skipped.`
              : ''}
          </Text>
          {importPreview.skipped > 0 ? (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              Skipped entries need a known area and text of up to {NOTE_CHARS} characters.
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row' }}>
            <Button
              label={`Import ${importPreview.notes.length} ${importPreview.notes.length === 1 ? 'note' : 'notes'}`}
              fullWidth={false}
              loading={importing}
              disabled={importing}
              onPress={confirmImport}
            />
          </View>
        </View>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Memory" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        {older && !memory ? (
          <View style={{ padding: spacing.lg }}>
            <Secondary>{MEMORY_OLDER_SERVER_MESSAGE}</Secondary>
          </View>
        ) : memory === null && !error ? (
          <View>
            {header}
            <SkeletonRows rows={6} />
          </View>
        ) : memory === null ? (
          <ErrorState message={error ?? MEMORY_READ_ERROR} onRetry={() => void load()} />
        ) : segment === 'notes' ? (
          <SectionList
            sections={sections}
            keyExtractor={(note) => note.path}
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${item.text}. ${statusLabels[item.status] ?? item.status}. Updated ${formatRelative(item.updated)}. Change or archive this note.`}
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
                <Text style={{ ...typeScale.message, color: colors.ink }}>{isolateBidi(renameEngineText(item.text))}</Text>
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
            ListHeaderComponent={
              <View>
                {header}
                {older ? (
                  <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>
                    <Secondary>{MEMORY_OLDER_SERVER_MESSAGE}</Secondary>
                  </View>
                ) : null}
              </View>
            }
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
                  void Promise.all([load(), online ? refreshNow() : Promise.resolve(), loadLocal()]).finally(() =>
                    setRefreshing(false),
                  );
                }}
                colors={[colors.accent]}
                tintColor={colors.accent}
              />
            }
          />
        ) : (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: spacing.xl }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  setRefreshing(true);
                  void Promise.all([load(), online ? refreshNow() : Promise.resolve(), loadLocal()]).finally(() =>
                    setRefreshing(false),
                  );
                }}
                colors={[colors.accent]}
                tintColor={colors.accent}
              />
            }
          >
            {header}
            {older ? (
              <View style={{ paddingHorizontal: spacing.lg }}>
                <Secondary>{MEMORY_OLDER_SERVER_MESSAGE}</Secondary>
              </View>
            ) : null}
            {segment === 'skills' ? renderSkills() : null}
            {segment === 'added' ? renderAdded() : null}
            {segment === 'backup' ? renderBackup() : null}
          </ScrollView>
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
              style={{ ...inputStyle, minHeight: 110 }}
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
                label="Archive"
                variant="outline"
                fullWidth={false}
                loading={editBusy === 'archive'}
                disabled={editBusy !== null && editBusy !== 'archive'}
                onPress={() => void archiveEditing()}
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
            style={{ ...inputStyle, minHeight: 100 }}
          />
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
            {truncate('My Agent uses this note in later chats. You can change or forget it at any time.', 120)}
          </Text>
          <Button label="Save note" loading={addBusy} onPress={() => void saveAdd()} />
        </View>
      </Sheet>

      <Sheet
        visible={skillNew || editingSkill !== null}
        onClose={closeSkillForm}
        title={skillNew ? 'New skill' : 'Edit skill'}
        hasField
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{ maxHeight: 460 }}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          {skillNew ? (
            <>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Name</Text>
              <TextInput
                value={skillForm.title}
                onChangeText={(value) => setSkillForm((current) => ({ ...current, title: value }))}
                editable={!skillBusy}
                placeholder="For example: Deploy notes"
                placeholderTextColor={colors.inkMuted}
                accessibilityLabel="Skill name"
                style={{ ...inputStyle, minHeight: 48 }}
              />
            </>
          ) : (
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              {isolateBidi(renameEngineText(skillDisplayName(editingSkill?.name ?? '')))}
            </Text>
          )}
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>When to use it</Text>
          <TextInput
            value={skillForm.description}
            onChangeText={(value) => setSkillForm((current) => ({ ...current, description: value }))}
            editable={!skillBusy}
            maxLength={SKILL_DESCRIPTION_CHARS}
            placeholder="Use when…"
            placeholderTextColor={colors.inkMuted}
            accessibilityLabel="Skill description"
            style={{ ...inputStyle, minHeight: 56 }}
          />
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Steps</Text>
          <TextInput
            value={skillForm.body}
            onChangeText={(value) => setSkillForm((current) => ({ ...current, body: value }))}
            multiline
            editable={!skillBusy}
            accessibilityLabel="Skill steps"
            style={{ ...inputStyle, minHeight: 140 }}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label={skillNew ? 'Save skill' : 'Save changes'}
              fullWidth={false}
              loading={skillBusy !== null}
              disabled={skillBusy !== null}
              onPress={() => void (skillNew ? saveNewSkill() : saveEditSkill())}
            />
            <Button
              label="Cancel"
              variant="ghost"
              fullWidth={false}
              disabled={skillBusy !== null}
              onPress={closeSkillForm}
            />
          </View>
        </ScrollView>
      </Sheet>

      <Sheet visible={historyFor !== null} onClose={() => setHistoryFor(null)} title="Skill history">
        {historyFor ? (
          <ScrollView
            style={{ maxHeight: 460 }}
            contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
          >
            <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              {isolateBidi(renameEngineText(skillDisplayName(historyFor.name)))} · Version {historyFor.version}
            </Text>
            {historyFor.history.length === 0 ? (
              <Secondary>No older versions are saved for this skill.</Secondary>
            ) : (
              [...historyFor.history]
                .sort((a, b) => b.version - a.version)
                .map((entry) => (
                  <View key={entry.version} style={cardStyle}>
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                      Version {entry.version}
                    </Text>
                    {entry.updated ? (
                      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                        {formatRelative(entry.updated)}
                      </Text>
                    ) : null}
                    <Secondary>{renameEngineText(entry.description)}</Secondary>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }} numberOfLines={4}>
                      {renameEngineText(entry.body)}
                    </Text>
                    <View style={{ flexDirection: 'row' }}>
                      <Button
                        label="Restore version"
                        variant="outline"
                        fullWidth={false}
                        disabled={busy !== null}
                        onPress={() => confirmRestoreVersion(historyFor.name, entry.version)}
                      />
                    </View>
                  </View>
                ))
            )}
          </ScrollView>
        ) : null}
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
