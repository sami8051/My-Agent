import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ChevronRight,
  EllipsisVertical,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react-native';

import {
  Button,
  Caption,
  Card,
  ChoiceChip,
  EmptyState,
  ErrorState,
  Field,
  Heading,
  IconButton,
  OfflineBar,
  ScreenHeader,
  SearchField,
  Secondary,
  Sheet,
  SkeletonRows,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { FloatingMenu, type FloatingMenuItem } from '../components/FloatingMenu';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import { alert } from '../lib/alert';
import { formatRelative, truncate } from '../lib/format';
import { directionStyle, isPersianText } from '../lib/direction';
import {
  canRewindCheckpoint,
  formatRelevanceGrade,
  formatTraceDuration,
  groupMemoriesByLayer,
  pendingApprovalRuns,
  summarizeInterruptPayload,
} from '../lib/agent-studio';
import type {
  LcEvalCheckResult,
  LcEvalChecks,
  LcEvalRun,
  LcMemoryItem,
  LcMemoryLayer,
  LcRagDoc,
  LcRagHit,
  LcTrace,
  LcTraceSpan,
  LcTraceWithSpans,
  LcWorkflow,
  LcWorkflowRun,
} from '../api/types';

type StudioTab = 'workflows' | 'memory' | 'knowledge' | 'traces';
type MemoryFilter = 'all' | LcMemoryLayer;

const TABS: Array<{ id: StudioTab; label: string }> = [
  { id: 'workflows', label: 'Workflows' },
  { id: 'memory', label: 'Memory' },
  { id: 'knowledge', label: 'Knowledge' },
  { id: 'traces', label: 'Traces' },
];

const LAYER_ORDER: LcMemoryLayer[] = ['semantic', 'episodic', 'procedural'];

const LAYER_LABELS: Record<LcMemoryLayer, string> = {
  semantic: 'Semantic',
  episodic: 'Episodic',
  procedural: 'Procedural',
};

const RUN_STATUS_LABELS: Record<string, string> = {
  running: 'Running',
  waiting_approval: 'Waiting for approval',
  completed: 'Completed',
  cancelled: 'Cancelled',
  failed: 'Failed',
  rewound: 'Rewound',
};

const QUICK_EVAL_CHECKS: LcEvalChecks = {
  maxDurationMs: 30000,
  maxCostUsd: 1,
};

function errorText(caught: unknown, fallback: string): string {
  if (caught instanceof Error && caught.message.trim()) return caught.message;
  return fallback;
}

function runStatusLabel(status: string): string {
  return RUN_STATUS_LABELS[status] ?? status.replace(/_/g, ' ');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortValue(value: unknown): string {
  let text: string;
  if (typeof value === 'string') {
    text = JSON.stringify(value);
  } else {
    try {
      const json = JSON.stringify(value);
      text = json === undefined ? String(value) : json;
    } catch {
      text = String(value);
    }
  }
  return truncate(text, 80);
}

function evalCheckSummary(check: LcEvalCheckResult): string {
  if (check.detail) return check.detail;
  const parts: string[] = [];
  if (check.expected !== undefined) parts.push(`expected ${shortValue(check.expected)}`);
  if (check.actual !== undefined) parts.push(`actual ${shortValue(check.actual)}`);
  return parts.join(' · ');
}

function AgentStudioContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const [tab, setTab] = useState<StudioTab>('workflows');
  const [refreshing, setRefreshing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  // --- Workflows and runs ---------------------------------------------------

  const [workflows, setWorkflows] = useState<LcWorkflow[]>([]);
  const [runs, setRuns] = useState<LcWorkflowRun[]>([]);
  const [workflowsLoading, setWorkflowsLoading] = useState(false);
  const [workflowsLoaded, setWorkflowsLoaded] = useState(false);
  const [workflowsError, setWorkflowsError] = useState<string | null>(null);
  const [workflowBusyId, setWorkflowBusyId] = useState<string | null>(null);
  const [approvalBusy, setApprovalBusy] = useState<{ runId: string; approved: boolean } | null>(null);
  const [rewindBusyId, setRewindBusyId] = useState<string | null>(null);
  const [workflowNote, setWorkflowNote] = useState<string | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [runDetails, setRunDetails] = useState<Record<string, LcWorkflowRun>>({});
  const [runDetailLoadingId, setRunDetailLoadingId] = useState<string | null>(null);
  const [runDetailError, setRunDetailError] = useState<string | null>(null);

  const loadWorkflows = useCallback(
    async (showLoading = true) => {
      setWorkflowsLoaded(true);
      if (showLoading) setWorkflowsLoading(true);
      setWorkflowsError(null);
      try {
        const [nextWorkflows, nextRuns] = await Promise.all([
          api.listLcWorkflows(),
          api.listLcRuns(),
        ]);
        if (!mounted.current) return;
        setWorkflows(nextWorkflows);
        setRuns(nextRuns);
      } catch (caught) {
        if (!mounted.current) return;
        setWorkflowsError(errorText(caught, 'Could not load workflows and runs from your PC.'));
      } finally {
        if (mounted.current) setWorkflowsLoading(false);
      }
    },
    [api],
  );

  const loadRunDetail = useCallback(
    async (runId: string) => {
      setRunDetailLoadingId(runId);
      setRunDetailError(null);
      try {
        const detail = await api.getLcRun(runId);
        if (!mounted.current) return;
        setRunDetails((current) => ({ ...current, [runId]: detail }));
      } catch (caught) {
        if (!mounted.current) return;
        setRunDetailError(errorText(caught, 'Could not load the checkpoints of this run.'));
      } finally {
        if (mounted.current) setRunDetailLoadingId(null);
      }
    },
    [api],
  );

  const toggleRun = (runId: string) => {
    if (expandedRunId === runId) {
      setExpandedRunId(null);
      return;
    }
    setExpandedRunId(runId);
    setRunDetailError(null);
    void loadRunDetail(runId);
  };

  const runWorkflow = async (workflow: LcWorkflow) => {
    if (workflowBusyId) return;
    setWorkflowBusyId(workflow.id);
    setWorkflowNote(null);
    try {
      const run = await api.runLcWorkflow(workflow.id);
      if (!mounted.current) return;
      if (run.status === 'waiting_approval') {
        setWorkflowNote(`"${workflow.name}" is paused and waits for your approval.`);
      } else if (run.status === 'completed') {
        setWorkflowNote(`"${workflow.name}" completed.`);
      } else {
        setWorkflowNote(`"${workflow.name}" is ${runStatusLabel(run.status).toLowerCase()}.`);
      }
      await loadWorkflows(false);
    } catch (caught) {
      if (!mounted.current) return;
      setWorkflowNote(errorText(caught, 'Could not start the workflow.'));
    } finally {
      if (mounted.current) setWorkflowBusyId(null);
    }
  };

  const resumeRun = async (run: LcWorkflowRun, approved: boolean) => {
    if (approvalBusy) return;
    setApprovalBusy({ runId: run.id, approved });
    setWorkflowNote(null);
    try {
      const next = await api.resumeLcRun(run.id, { approved });
      if (!mounted.current) return;
      if (!approved) {
        setWorkflowNote('Denied. The run was cancelled.');
      } else if (next.status === 'waiting_approval') {
        setWorkflowNote('Approved. The run paused again at the next approval.');
      } else {
        setWorkflowNote(`Approved. The run is ${runStatusLabel(next.status).toLowerCase()}.`);
      }
      await loadWorkflows(false);
      if (expandedRunId === run.id) void loadRunDetail(run.id);
    } catch (caught) {
      if (!mounted.current) return;
      setWorkflowNote(errorText(caught, approved ? 'Could not approve the run.' : 'Could not deny the run.'));
    } finally {
      if (mounted.current) setApprovalBusy(null);
    }
  };

  const rewindRun = async (runId: string, checkpointId: string, nodeId: string) => {
    if (rewindBusyId) return;
    setRewindBusyId(`${runId}:${checkpointId}`);
    setWorkflowNote(null);
    try {
      const next = await api.rewindLcRun(runId, checkpointId);
      if (!mounted.current) return;
      setWorkflowNote(`Rewound to "${nodeId}". The run is ${runStatusLabel(next.status).toLowerCase()}.`);
      await loadWorkflows(false);
      await loadRunDetail(runId);
    } catch (caught) {
      if (!mounted.current) return;
      setWorkflowNote(errorText(caught, 'Could not rewind the run.'));
    } finally {
      if (mounted.current) setRewindBusyId(null);
    }
  };

  const workflowNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const workflow of workflows) map.set(workflow.id, workflow.name);
    return map;
  }, [workflows]);

  const approvals = pendingApprovalRuns(runs);

  // --- Memory ---------------------------------------------------------------

  const [memories, setMemories] = useState<LcMemoryItem[]>([]);
  const [memoriesLoading, setMemoriesLoading] = useState(false);
  const [memoriesLoaded, setMemoriesLoaded] = useState(false);
  const [memoriesError, setMemoriesError] = useState<string | null>(null);
  const [memoryFilter, setMemoryFilter] = useState<MemoryFilter>('all');
  const [memoryQuery, setMemoryQuery] = useState('');
  const [memoryResults, setMemoryResults] = useState<LcMemoryItem[] | null>(null);
  const [memorySearching, setMemorySearching] = useState(false);
  const [memorySearchError, setMemorySearchError] = useState<string | null>(null);
  const [memoryNote, setMemoryNote] = useState<string | null>(null);
  const [memoryDeleteBusyId, setMemoryDeleteBusyId] = useState<string | null>(null);
  const [memoryAddOpen, setMemoryAddOpen] = useState(false);
  const [memorySaveBusy, setMemorySaveBusy] = useState(false);
  const [memoryFormError, setMemoryFormError] = useState<string | null>(null);
  const [memoryDraft, setMemoryDraft] = useState<{
    layer: LcMemoryLayer;
    namespace: string;
    key: string;
    content: string;
  }>({ layer: 'semantic', namespace: 'default', key: '', content: '' });

  const loadMemories = useCallback(
    async (showLoading = true) => {
      setMemoriesLoaded(true);
      if (showLoading) setMemoriesLoading(true);
      setMemoriesError(null);
      try {
        const items = await api.listLcMemories();
        if (!mounted.current) return;
        setMemories(items);
      } catch (caught) {
        if (!mounted.current) return;
        setMemoriesError(errorText(caught, 'Could not load memories from your PC.'));
      } finally {
        if (mounted.current) setMemoriesLoading(false);
      }
    },
    [api],
  );

  const recallMemories = async (rawQuery: string, filter: MemoryFilter) => {
    const query = rawQuery.trim();
    if (!query) {
      setMemoryResults(null);
      setMemorySearchError(null);
      return;
    }
    setMemorySearching(true);
    setMemorySearchError(null);
    setMemoryNote(null);
    try {
      const layers: LcMemoryLayer[] | undefined = filter === 'all' ? undefined : [filter];
      const items = await api.recallLcMemories(query, layers);
      if (!mounted.current) return;
      setMemoryResults(items);
    } catch (caught) {
      if (!mounted.current) return;
      setMemoryResults(null);
      setMemorySearchError(errorText(caught, 'Could not search memories.'));
    } finally {
      if (mounted.current) setMemorySearching(false);
    }
  };

  const changeMemoryFilter = (next: MemoryFilter) => {
    setMemoryFilter(next);
    if (memoryResults !== null && memoryQuery.trim()) void recallMemories(memoryQuery, next);
  };

  const openMemoryForm = () => {
    setMemoryDraft({
      layer: memoryFilter === 'all' ? 'semantic' : memoryFilter,
      namespace: 'default',
      key: '',
      content: '',
    });
    setMemoryFormError(null);
    setMemoryAddOpen(true);
  };

  const saveMemory = async () => {
    if (memorySaveBusy) return;
    const key = memoryDraft.key.trim();
    const content = memoryDraft.content.trim();
    const namespace = memoryDraft.namespace.trim() || 'default';
    if (!key) {
      setMemoryFormError('Enter a short key for this memory.');
      return;
    }
    if (!content) {
      setMemoryFormError('Enter the memory text.');
      return;
    }
    setMemorySaveBusy(true);
    setMemoryFormError(null);
    try {
      await api.putLcMemory({
        layer: memoryDraft.layer,
        namespace,
        key,
        content,
      });
      if (!mounted.current) return;
      setMemoryAddOpen(false);
      setMemoryQuery('');
      setMemoryResults(null);
      setMemorySearchError(null);
      setMemoryNote('Memory saved.');
      await loadMemories(false);
    } catch (caught) {
      if (!mounted.current) return;
      setMemoryFormError(errorText(caught, 'Could not save the memory.'));
    } finally {
      if (mounted.current) setMemorySaveBusy(false);
    }
  };

  const deleteMemory = async (id: string) => {
    if (memoryDeleteBusyId) return;
    setMemoryDeleteBusyId(id);
    setMemoryNote(null);
    try {
      await api.deleteLcMemory(id);
      if (!mounted.current) return;
      setMemories((current) => current.filter((item) => item.id !== id));
      setMemoryResults((current) => (current ? current.filter((item) => item.id !== id) : current));
    } catch (caught) {
      if (!mounted.current) return;
      setMemoryNote(errorText(caught, 'Could not delete the memory.'));
    } finally {
      if (mounted.current) setMemoryDeleteBusyId(null);
    }
  };

  const confirmDeleteMemory = (memory: LcMemoryItem) => {
    if (memoryDeleteBusyId) return;
    alert('Delete this memory?', truncate(memory.content, 140), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => void deleteMemory(memory.id),
      },
    ]);
  };

  // --- Knowledge ------------------------------------------------------------

  const [docs, setDocs] = useState<LcRagDoc[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [docsNote, setDocsNote] = useState<string | null>(null);
  const [ragQuery, setRagQuery] = useState('');
  const [ragSearched, setRagSearched] = useState('');
  const [ragHits, setRagHits] = useState<LcRagHit[] | null>(null);
  const [ragSearching, setRagSearching] = useState(false);
  const [ragError, setRagError] = useState<string | null>(null);
  const [docDeleteBusyId, setDocDeleteBusyId] = useState<string | null>(null);
  const [docAddOpen, setDocAddOpen] = useState(false);
  const [docSaveBusy, setDocSaveBusy] = useState(false);
  const [docFormError, setDocFormError] = useState<string | null>(null);
  const [docDraft, setDocDraft] = useState({
    title: '',
    sourceType: 'note',
    sourceRef: '',
    content: '',
  });

  const loadDocs = useCallback(
    async (showLoading = true) => {
      setDocsLoaded(true);
      if (showLoading) setDocsLoading(true);
      setDocsError(null);
      try {
        const nextDocs = await api.listLcRagDocs();
        if (!mounted.current) return;
        setDocs(nextDocs);
      } catch (caught) {
        if (!mounted.current) return;
        setDocsError(errorText(caught, 'Could not load indexed documents from your PC.'));
      } finally {
        if (mounted.current) setDocsLoading(false);
      }
    },
    [api],
  );

  const searchRag = async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query) {
      setRagHits(null);
      setRagSearched('');
      setRagError(null);
      return;
    }
    setRagSearching(true);
    setRagError(null);
    setDocsNote(null);
    try {
      const hits = await api.retrieveLcRag(query);
      if (!mounted.current) return;
      setRagHits(hits);
      setRagSearched(query);
    } catch (caught) {
      if (!mounted.current) return;
      setRagHits(null);
      setRagSearched('');
      setRagError(errorText(caught, 'Could not search indexed documents.'));
    } finally {
      if (mounted.current) setRagSearching(false);
    }
  };

  const openDocForm = () => {
    setDocDraft({ title: '', sourceType: 'note', sourceRef: '', content: '' });
    setDocFormError(null);
    setDocAddOpen(true);
  };

  const saveDoc = async () => {
    if (docSaveBusy) return;
    const title = docDraft.title.trim();
    const content = docDraft.content.trim();
    if (!title) {
      setDocFormError('Enter a title for this note.');
      return;
    }
    if (!content) {
      setDocFormError('Enter the text to index.');
      return;
    }
    const sourceType = docDraft.sourceType.trim().toLowerCase() || 'note';
    const sourceRef = docDraft.sourceRef.trim();
    setDocSaveBusy(true);
    setDocFormError(null);
    try {
      await api.indexLcRagDoc({
        title,
        content,
        sourceType,
        ...(sourceRef ? { sourceRef } : {}),
      });
      if (!mounted.current) return;
      setDocAddOpen(false);
      setDocsNote('Note indexed.');
      await loadDocs(false);
    } catch (caught) {
      if (!mounted.current) return;
      setDocFormError(errorText(caught, 'Could not index the note.'));
    } finally {
      if (mounted.current) setDocSaveBusy(false);
    }
  };

  const deleteDoc = async (id: string) => {
    if (docDeleteBusyId) return;
    setDocDeleteBusyId(id);
    setDocsNote(null);
    try {
      await api.deleteLcRagDoc(id);
      if (!mounted.current) return;
      setDocs((current) => current.filter((doc) => doc.id !== id));
      setRagHits((current) => (current ? current.filter((hit) => hit.docId !== id) : current));
      setDocsNote('Document deleted.');
    } catch (caught) {
      if (!mounted.current) return;
      setDocsNote(errorText(caught, 'Could not delete the document.'));
    } finally {
      if (mounted.current) setDocDeleteBusyId(null);
    }
  };

  const confirmDeleteDoc = (doc: LcRagDoc) => {
    if (docDeleteBusyId) return;
    alert(
      'Delete this document?',
      `"${doc.title}" and its indexed passages will be removed.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => void deleteDoc(doc.id),
        },
      ],
    );
  };

  const gradeColor = (grade: string): string => {
    const key = grade.trim().toLowerCase();
    if (key === 'high') return colors.accent;
    if (key === 'medium') return colors.attention;
    return colors.inkMuted;
  };

  // --- Traces ---------------------------------------------------------------

  const [traces, setTraces] = useState<LcTrace[]>([]);
  const [tracesLoading, setTracesLoading] = useState(false);
  const [tracesLoaded, setTracesLoaded] = useState(false);
  const [tracesError, setTracesError] = useState<string | null>(null);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [traceDetail, setTraceDetail] = useState<LcTraceWithSpans | null>(null);
  const [traceDetailLoading, setTraceDetailLoading] = useState(false);
  const [traceDetailError, setTraceDetailError] = useState<string | null>(null);
  const [evalByTrace, setEvalByTrace] = useState<Record<string, LcEvalRun>>({});
  const [evalBusyId, setEvalBusyId] = useState<string | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);

  const loadTraces = useCallback(
    async (showLoading = true) => {
      setTracesLoaded(true);
      if (showLoading) setTracesLoading(true);
      setTracesError(null);
      try {
        const nextTraces = await api.listLcTraces();
        if (!mounted.current) return;
        setTraces(nextTraces);
      } catch (caught) {
        if (!mounted.current) return;
        setTracesError(errorText(caught, 'Could not load traces from your PC.'));
      } finally {
        if (mounted.current) setTracesLoading(false);
      }
    },
    [api],
  );

  const selectTrace = async (id: string) => {
    if (selectedTraceId === id) {
      setSelectedTraceId(null);
      setTraceDetail(null);
      setTraceDetailError(null);
      setEvalError(null);
      return;
    }
    setSelectedTraceId(id);
    setTraceDetail(null);
    setTraceDetailError(null);
    setEvalError(null);
    setTraceDetailLoading(true);
    try {
      const detail = await api.getLcTrace(id);
      if (!mounted.current) return;
      setTraceDetail(detail);
    } catch (caught) {
      if (!mounted.current) return;
      setTraceDetailError(errorText(caught, 'Could not load this trace.'));
    } finally {
      if (mounted.current) setTraceDetailLoading(false);
    }
  };

  const runQuickEval = async (traceId: string) => {
    if (evalBusyId) return;
    setEvalBusyId(traceId);
    setEvalError(null);
    try {
      const evaluation = await api.evalLcTrace(traceId, QUICK_EVAL_CHECKS);
      if (!mounted.current) return;
      setEvalByTrace((current) => ({ ...current, [traceId]: evaluation }));
    } catch (caught) {
      if (!mounted.current) return;
      setEvalError(errorText(caught, 'Could not run the quick eval.'));
    } finally {
      if (mounted.current) setEvalBusyId(null);
    }
  };

  // --- Tab loading and refresh ----------------------------------------------

  useEffect(() => {
    if (tab === 'workflows' && !workflowsLoaded) void loadWorkflows();
    else if (tab === 'memory' && !memoriesLoaded) void loadMemories();
    else if (tab === 'knowledge' && !docsLoaded) void loadDocs();
    else if (tab === 'traces' && !tracesLoaded) void loadTraces();
  }, [
    tab,
    workflowsLoaded,
    memoriesLoaded,
    docsLoaded,
    tracesLoaded,
    loadWorkflows,
    loadMemories,
    loadDocs,
    loadTraces,
  ]);

  const refreshActive = async () => {
    if (tab === 'workflows') {
      await loadWorkflows(false);
      if (expandedRunId) await loadRunDetail(expandedRunId);
    } else if (tab === 'memory') {
      await loadMemories(false);
      if (memoryResults !== null && memoryQuery.trim()) await recallMemories(memoryQuery, memoryFilter);
    } else if (tab === 'knowledge') {
      await loadDocs(false);
      if (ragHits !== null && ragSearched) await searchRag(ragSearched);
    } else {
      await loadTraces(false);
      if (selectedTraceId) {
        try {
          const detail = await api.getLcTrace(selectedTraceId);
          if (mounted.current) setTraceDetail(detail);
        } catch (caught) {
          if (mounted.current) setTraceDetailError(errorText(caught, 'Could not load this trace.'));
        }
      }
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshActive();
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  };

  const menuItems: FloatingMenuItem[] = [
    {
      key: 'refresh',
      label: 'Refresh',
      Icon: RefreshCw,
      onPress: () => {
        void onRefresh();
      },
    },
  ];

  const shownMemories = memoryResults ?? memories;
  const filteredMemories =
    memoryFilter === 'all'
      ? shownMemories
      : shownMemories.filter((item) => item.layer === memoryFilter);
  const memoryGroups = groupMemoriesByLayer(filteredMemories);
  const layerSections: LcMemoryLayer[] =
    memoryFilter === 'all' ? LAYER_ORDER : [memoryFilter];

  const traceSpanCount = (trace: LcTrace): number =>
    typeof trace.spanCount === 'number' && Number.isFinite(trace.spanCount)
      ? trace.spanCount
      : 0;

  const renderMemoryCard = (memory: LcMemoryItem) => {
    const dir = directionStyle(memory.content);
    return (
      <Card key={memory.id}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Caption>{`${LAYER_LABELS[memory.layer]} · ${memory.namespace} / ${memory.key}`}</Caption>
            <Text
              selectable
              style={{
                ...typeScale.message,
                color: colors.ink,
                fontFamily: isPersianText(memory.content) ? fonts.persian : fonts.body,
                writingDirection: dir.writingDirection,
                textAlign: dir.textAlign,
              }}
            >
              {memory.content}
            </Text>
          </View>
          <IconButton
            label={`Delete memory ${memory.key}`}
            disabled={memoryDeleteBusyId !== null}
            onPress={() => confirmDeleteMemory(memory)}
            icon={<Trash2 size={20} color={colors.inkMuted} strokeWidth={1.75} />}
          />
        </View>
        <Caption>
          {[
            `Confidence ${Math.round(memory.confidence * 100)}%`,
            `updated ${formatRelative(memory.updatedAtMs)}`,
          ].join(' · ')}
        </Caption>
        {memory.tags.length > 0 ? <Caption>Tags: {memory.tags.join(', ')}</Caption> : null}
      </Card>
    );
  };

  const renderSpan = (span: LcTraceSpan) => (
    <View
      key={span.id}
      style={{
        gap: 2,
        paddingLeft: span.parentSpanId ? spacing.md : 0,
      }}
    >
      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }} numberOfLines={2}>
        {span.name}
      </Text>
      <Caption>
        {[
          span.kind,
          span.status,
          formatTraceDuration(span.durationMs),
        ]
          .filter(Boolean)
          .join(' · ')}
      </Caption>
      {span.costUsd > 0 ? <Caption>{`Cost $${span.costUsd.toFixed(4)}`}</Caption> : null}
    </View>
  );

  const renderEvalResult = (evaluation: LcEvalRun) => (
    <View
      style={{
        gap: spacing.xs,
        borderTopWidth: hairline,
        borderColor: colors.line,
        paddingTop: spacing.sm,
      }}
    >
      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
        {`${evaluation.allPassed ? 'All checks passed' : 'Some checks failed'} · ${Math.round(evaluation.score * 100)}%`}
      </Text>
      {evaluation.checks.map((check, index) => {
        const detail = evalCheckSummary(check);
        return (
          <View key={`${index}:${check.name}`} style={{ gap: 1 }}>
            <Text
              style={{
                ...typeScale.secondary,
                color: check.passed ? colors.accent : colors.error,
              }}
            >
              {`${check.passed ? 'Passed' : 'Failed'} · ${check.name}`}
            </Text>
            {detail ? <Caption>{detail}</Caption> : null}
          </View>
        );
      })}
    </View>
  );

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'left', 'right', 'bottom']}
    >
      <ScreenHeader
        title="Agent Studio"
        onBack={goBackSafe}
        right={
          <IconButton
            label="Agent Studio actions"
            onPress={() => setMenuOpen(true)}
            icon={<EllipsisVertical size={22} color={colors.ink} strokeWidth={1.75} />}
          />
        }
      />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}

      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.md,
          paddingBottom: spacing.sm,
        }}
      >
        {TABS.map((entry) => (
          <ChoiceChip
            key={entry.id}
            label={entry.label}
            selected={tab === entry.id}
            onPress={() => setTab(entry.id)}
            accessibilityHint={`Shows ${entry.label.toLowerCase()}`}
          />
        ))}
      </View>

      <KeyboardAvoider>
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg }}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void onRefresh()}
              tintColor={colors.inkMuted}
            />
          }
        >
          {tab === 'workflows' ? (
            <>
              {/* ---------------- Waiting for approval ---------------- */}
              {approvals.length > 0 ? (
                <View style={{ gap: spacing.sm }}>
                  <Heading>Waiting for approval</Heading>
                  <Secondary>
                    These runs are paused. Approve or deny the pending step to continue.
                  </Secondary>
                  {approvals.map((run) => {
                    const workflowName = workflowNames.get(run.workflowId) ?? 'Workflow';
                    const busy = approvalBusy?.runId === run.id;
                    const payload = run.interruptPayload;
                    const argsText =
                      payload && payload.args !== undefined && payload.args !== null
                        ? shortValue(payload.args)
                        : '';
                    return (
                      <Card key={run.id}>
                        <Caption>{`${workflowName} · ${runStatusLabel(run.status)}`}</Caption>
                        <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                          {summarizeInterruptPayload(run)}
                        </Text>
                        {payload?.toolName ? (
                          <View style={{ gap: 2 }}>
                            <Caption>{`Tool: ${payload.toolName}`}</Caption>
                            {argsText ? (
                              <Text selectable style={{ ...typeScale.caption, color: colors.inkMuted }}>
                                {argsText}
                              </Text>
                            ) : null}
                          </View>
                        ) : null}
                        <Caption>{`Paused ${formatRelative(run.updatedAtMs)}`}</Caption>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                          <Button
                            label="Approve"
                            fullWidth={false}
                            loading={Boolean(busy && approvalBusy?.approved)}
                            disabled={approvalBusy !== null && !(busy && approvalBusy?.approved)}
                            onPress={() => void resumeRun(run, true)}
                            accessibilityHint="Approves the pending step and continues the run"
                          />
                          <Button
                            label="Deny"
                            variant="outline"
                            fullWidth={false}
                            loading={Boolean(busy && approvalBusy && !approvalBusy.approved)}
                            disabled={approvalBusy !== null && !(busy && approvalBusy && !approvalBusy.approved)}
                            onPress={() => void resumeRun(run, false)}
                            accessibilityHint="Denies the pending step and cancels the run"
                          />
                        </View>
                      </Card>
                    );
                  })}
                </View>
              ) : null}

              {/* ---------------- Workflows ---------------- */}
              <View style={{ gap: spacing.sm }}>
                <Heading>Workflows</Heading>
                {workflowsError && workflows.length === 0 ? (
                  <ErrorState
                    message={workflowsError}
                    onRetry={() => void loadWorkflows()}
                    retryLabel="Try again"
                  />
                ) : workflowsLoading && workflows.length === 0 ? (
                  <SkeletonRows rows={3} />
                ) : workflows.length === 0 ? (
                  <EmptyState
                    title="No workflows yet"
                    body="Workflows made on your PC appear here. Start one with Run."
                  />
                ) : (
                  workflows.map((workflow) => (
                    <Card key={workflow.id}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                            {workflow.name}
                          </Text>
                          {workflow.description ? (
                            <Secondary>{workflow.description}</Secondary>
                          ) : null}
                          <Caption>{`${workflow.nodes.length} nodes · up to ${workflow.maxSteps} steps`}</Caption>
                        </View>
                        <Button
                          label="Run"
                          fullWidth={false}
                          loading={workflowBusyId === workflow.id}
                          disabled={workflowBusyId !== null}
                          onPress={() => void runWorkflow(workflow)}
                          accessibilityHint={`Starts ${workflow.name}`}
                        />
                      </View>
                    </Card>
                  ))
                )}
                {workflowNote ? <Caption>{workflowNote}</Caption> : null}
              </View>

              {/* ---------------- Recent runs ---------------- */}
              <View style={{ gap: spacing.sm }}>
                <Heading>Recent runs</Heading>
                {runs.length === 0 && !workflowsLoading ? (
                  <Secondary>No runs yet.</Secondary>
                ) : (
                  runs.map((run) => {
                    const expanded = expandedRunId === run.id;
                    const workflowName = workflowNames.get(run.workflowId) ?? 'Workflow';
                    const detail = runDetails[run.id];
                    const checkpoints = detail?.checkpoints ?? run.checkpoints ?? [];
                    return (
                      <Card key={run.id} style={{ gap: spacing.xs }}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded }}
                          accessibilityLabel={`${workflowName}, ${runStatusLabel(run.status)}. ${expanded ? 'Hide' : 'Show'} checkpoints.`}
                          onPress={() => toggleRun(run.id)}
                          style={{ minHeight: touchTarget, justifyContent: 'center', gap: 2 }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                                {workflowName}
                              </Text>
                              <Caption>
                                {[
                                  runStatusLabel(run.status),
                                  `${run.stepCount} steps`,
                                  formatRelative(run.updatedAtMs),
                                ].join(' · ')}
                              </Caption>
                            </View>
                            <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
                          </View>
                        </Pressable>
                        {run.error ? (
                          <Text style={{ ...typeScale.secondary, color: colors.error }}>{run.error}</Text>
                        ) : null}
                        {expanded ? (
                          <View
                            style={{
                              gap: spacing.sm,
                              borderTopWidth: hairline,
                              borderColor: colors.line,
                              paddingTop: spacing.sm,
                            }}
                          >
                            {runDetailLoadingId === run.id ? (
                              <Caption>Loading checkpoints…</Caption>
                            ) : runDetailError ? (
                              <Text style={{ ...typeScale.secondary, color: colors.error }}>
                                {runDetailError}
                              </Text>
                            ) : checkpoints.length === 0 ? (
                              <Caption>No checkpoints recorded for this run.</Caption>
                            ) : (
                              checkpoints.map((checkpoint) => {
                                const canRewind = canRewindCheckpoint(checkpoint);
                                const busyKey = `${run.id}:${checkpoint.id}`;
                                return (
                                  <View
                                    key={checkpoint.id}
                                    style={{
                                      flexDirection: 'row',
                                      alignItems: 'center',
                                      gap: spacing.sm,
                                    }}
                                  >
                                    <View style={{ flex: 1, gap: 1 }}>
                                      <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                                        {`Step ${checkpoint.stepIndex + 1} · ${checkpoint.nodeId}`}
                                      </Text>
                                      <Caption>
                                        {`${checkpoint.status} · ${formatRelative(checkpoint.createdAtMs)}`}
                                      </Caption>
                                    </View>
                                    {canRewind ? (
                                      <Button
                                        label="Rewind"
                                        variant="outline"
                                        fullWidth={false}
                                        loading={rewindBusyId === busyKey}
                                        disabled={rewindBusyId !== null}
                                        onPress={() =>
                                          void rewindRun(run.id, checkpoint.id, checkpoint.nodeId)
                                        }
                                        accessibilityHint={`Rewinds the run to step ${checkpoint.stepIndex + 1}`}
                                      />
                                    ) : null}
                                  </View>
                                );
                              })
                            )}
                          </View>
                        ) : null}
                      </Card>
                    );
                  })
                )}
              </View>
            </>
          ) : null}

          {tab === 'memory' ? (
            <View style={{ gap: spacing.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <View style={{ flex: 1 }}>
                  <SearchField
                    value={memoryQuery}
                    onChangeText={(text) => {
                      setMemoryQuery(text);
                      if (!text) {
                        setMemoryResults(null);
                        setMemorySearchError(null);
                      }
                    }}
                    placeholder="Search memories in English or Persian"
                    accessibilityLabel="Search memories"
                  />
                </View>
                <Button
                  label="Search"
                  variant="outline"
                  fullWidth={false}
                  loading={memorySearching}
                  disabled={!memoryQuery.trim() || memorySearching}
                  onPress={() => void recallMemories(memoryQuery, memoryFilter)}
                  accessibilityHint="Recalls memories that match your words"
                />
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <ChoiceChip
                  label="All"
                  selected={memoryFilter === 'all'}
                  onPress={() => changeMemoryFilter('all')}
                />
                {LAYER_ORDER.map((layer) => (
                  <ChoiceChip
                    key={layer}
                    label={LAYER_LABELS[layer]}
                    selected={memoryFilter === layer}
                    onPress={() => changeMemoryFilter(layer)}
                  />
                ))}
              </View>

              <View style={{ flexDirection: 'row' }}>
                <Button
                  label="Add memory"
                  variant="outline"
                  fullWidth={false}
                  icon={<Plus size={18} color={colors.ink} strokeWidth={1.75} />}
                  onPress={openMemoryForm}
                  accessibilityHint="Opens the quick-add memory form"
                />
              </View>

              {memoryNote ? <Caption>{memoryNote}</Caption> : null}
              {memorySearchError ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                  {memorySearchError}
                </Text>
              ) : null}
              {memoryResults !== null ? (
                <Caption>{`Recall results for "${memoryQuery.trim()}"`}</Caption>
              ) : null}

              {memoriesError && memories.length === 0 ? (
                <ErrorState
                  message={memoriesError}
                  onRetry={() => void loadMemories()}
                  retryLabel="Try again"
                />
              ) : memoriesLoading && memories.length === 0 ? (
                <SkeletonRows rows={3} />
              ) : filteredMemories.length === 0 ? (
                <EmptyState
                  title={
                    memoryResults !== null
                      ? 'No memories found'
                      : memoryFilter === 'all'
                        ? 'No memories yet'
                        : `No ${LAYER_LABELS[memoryFilter].toLowerCase()} memories`
                  }
                  body={
                    memoryResults !== null
                      ? 'Try other words or another layer.'
                      : 'Add a memory with the button above, or let workflows save one.'
                  }
                />
              ) : (
                layerSections.map((layer) => {
                  const items = memoryGroups[layer];
                  if (items.length === 0) return null;
                  return (
                    <View key={layer} style={{ gap: spacing.sm }}>
                      <Text style={{ ...typeScale.secondaryMedium, color: colors.inkMuted, fontFamily: fonts.semibold }}>
                        {`${LAYER_LABELS[layer]} · ${items.length}`}
                      </Text>
                      {items.map(renderMemoryCard)}
                    </View>
                  );
                })
              )}
            </View>
          ) : null}

          {tab === 'knowledge' ? (
            <View style={{ gap: spacing.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <View style={{ flex: 1 }}>
                  <SearchField
                    value={ragQuery}
                    onChangeText={(text) => {
                      setRagQuery(text);
                      if (!text) {
                        setRagHits(null);
                        setRagSearched('');
                        setRagError(null);
                      }
                    }}
                    placeholder="Search knowledge in English or Persian"
                    accessibilityLabel="Search knowledge"
                  />
                </View>
                <Button
                  label="Search"
                  variant="outline"
                  fullWidth={false}
                  loading={ragSearching}
                  disabled={!ragQuery.trim() || ragSearching}
                  onPress={() => void searchRag(ragQuery)}
                  accessibilityHint="Searches indexed documents and shows ranked excerpts"
                />
              </View>

              <View style={{ flexDirection: 'row' }}>
                <Button
                  label="Add note"
                  variant="outline"
                  fullWidth={false}
                  icon={<Plus size={18} color={colors.ink} strokeWidth={1.75} />}
                  onPress={openDocForm}
                  accessibilityHint="Opens the form to index a new text note"
                />
              </View>

              {docsNote ? <Caption>{docsNote}</Caption> : null}
              {ragError ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                  {ragError}
                </Text>
              ) : null}

              {ragHits !== null ? (
                <View style={{ gap: spacing.sm }}>
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.inkMuted, fontFamily: fonts.semibold }}>
                    {`Results for "${ragSearched}" · ${ragHits.length}`}
                  </Text>
                  {ragHits.length === 0 ? (
                    <Secondary>No matching passages found. Try other words.</Secondary>
                  ) : (
                    ragHits.map((hit, index) => {
                      const dir = directionStyle(hit.excerpt);
                      const color = gradeColor(hit.grade);
                      const citation = [
                        hit.sourceType,
                        hit.sourceRef || hit.title,
                      ]
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <Card key={`${hit.docId}:${hit.chunkIndex}`}>
                          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                            <Text style={{ ...typeScale.caption, color: colors.inkMuted, fontFamily: fonts.semibold }}>
                              {`#${index + 1}`}
                            </Text>
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
                                {hit.title}
                              </Text>
                              <Caption>{citation}</Caption>
                            </View>
                            <View
                              style={{
                                borderWidth: hairline,
                                borderColor: color,
                                borderRadius: radii.pill,
                                paddingHorizontal: spacing.sm,
                                paddingVertical: 2,
                              }}
                            >
                              <Text style={{ ...typeScale.caption, color, fontFamily: fonts.semibold }}>
                                {formatRelevanceGrade(hit.grade)}
                              </Text>
                            </View>
                          </View>
                          {hit.heading ? <Caption>{hit.heading}</Caption> : null}
                          <Text
                            style={{
                              ...typeScale.secondary,
                              color: colors.ink,
                              fontFamily: isPersianText(hit.excerpt) ? fonts.persian : fonts.body,
                              writingDirection: dir.writingDirection,
                              textAlign: dir.textAlign,
                            }}
                          >
                            {hit.excerpt}
                          </Text>
                          <Caption>{`Score ${hit.score.toFixed(2)} · chunk ${hit.chunkIndex + 1}`}</Caption>
                        </Card>
                      );
                    })
                  )}
                </View>
              ) : null}

              <View style={{ gap: spacing.sm }}>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.inkMuted, fontFamily: fonts.semibold }}>
                  {`Indexed documents · ${docs.length}`}
                </Text>
                {docsError && docs.length === 0 ? (
                  <ErrorState
                    message={docsError}
                    onRetry={() => void loadDocs()}
                    retryLabel="Try again"
                  />
                ) : docsLoading && docs.length === 0 ? (
                  <SkeletonRows rows={2} />
                ) : docs.length === 0 ? (
                  <EmptyState
                    title="No documents yet"
                    body="Add a text note with the button above. Search finds passages from every indexed document."
                  />
                ) : (
                  docs.map((doc) => (
                    <Card key={doc.id}>
                      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                            {doc.title}
                          </Text>
                          <Caption>
                            {[
                              doc.sourceType,
                              doc.sourceRef ?? '',
                              `${doc.chunkCount ?? 0} chunks`,
                              formatBytes(doc.contentBytes),
                              formatRelative(doc.updatedAtMs),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </Caption>
                        </View>
                        <IconButton
                          label={`Delete document ${doc.title}`}
                          disabled={docDeleteBusyId !== null}
                          onPress={() => confirmDeleteDoc(doc)}
                          icon={<Trash2 size={20} color={colors.inkMuted} strokeWidth={1.75} />}
                        />
                      </View>
                    </Card>
                  ))
                )}
              </View>
            </View>
          ) : null}

          {tab === 'traces' ? (
            <View style={{ gap: spacing.sm }}>
              {tracesError && traces.length === 0 ? (
                <ErrorState
                  message={tracesError}
                  onRetry={() => void loadTraces()}
                  retryLabel="Try again"
                />
              ) : tracesLoading && traces.length === 0 ? (
                <SkeletonRows rows={4} />
              ) : traces.length === 0 ? (
                <EmptyState
                  title="No traces yet"
                  body="Local traces from workflows and tools appear here after they run."
                />
              ) : (
                traces.map((trace) => {
                  const selected = selectedTraceId === trace.id;
                  const evaluation = evalByTrace[trace.id];
                  return (
                    <Card key={trace.id} style={{ gap: spacing.xs }}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: selected }}
                        accessibilityLabel={`${trace.name}, ${trace.status}, ${formatTraceDuration(trace.durationMs)}, ${traceSpanCount(trace)} spans. ${selected ? 'Hide' : 'Show'} spans.`}
                        onPress={() => void selectTrace(trace.id)}
                        style={{ minHeight: touchTarget, justifyContent: 'center', gap: 2 }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text
                              numberOfLines={2}
                              style={{ ...typeScale.secondaryMedium, color: colors.ink }}
                            >
                              {trace.name}
                            </Text>
                            <Caption>
                              {[
                                trace.status,
                                formatTraceDuration(trace.durationMs),
                                `${traceSpanCount(trace)} spans`,
                                formatRelative(trace.createdAtMs),
                              ].join(' · ')}
                            </Caption>
                          </View>
                          <ChevronRight size={20} color={colors.inkMuted} strokeWidth={1.75} />
                        </View>
                      </Pressable>

                      {selected ? (
                        <View
                          style={{
                            gap: spacing.sm,
                            borderTopWidth: hairline,
                            borderColor: colors.line,
                            paddingTop: spacing.sm,
                          }}
                        >
                          {traceDetailLoading ? (
                            <Caption>Loading trace…</Caption>
                          ) : traceDetailError ? (
                            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                              {traceDetailError}
                            </Text>
                          ) : traceDetail && traceDetail.id === trace.id ? (
                            <>
                              <Text style={{ ...typeScale.secondaryMedium, color: colors.inkMuted, fontFamily: fonts.semibold }}>
                                {`Spans · ${traceDetail.spans.length}`}
                              </Text>
                              {traceDetail.spans.length === 0 ? (
                                <Caption>No spans were recorded for this trace.</Caption>
                              ) : (
                                traceDetail.spans.map(renderSpan)
                              )}
                            </>
                          ) : null}

                          <View
                            style={{
                              gap: spacing.xs,
                              borderTopWidth: hairline,
                              borderColor: colors.line,
                              paddingTop: spacing.sm,
                            }}
                          >
                            <Button
                              label="Run quick eval"
                              variant="outline"
                              fullWidth={false}
                              loading={evalBusyId === trace.id}
                              disabled={evalBusyId !== null}
                              onPress={() => void runQuickEval(trace.id)}
                              accessibilityHint="Checks duration up to 30 seconds and cost up to one dollar"
                            />
                            <Caption>Checks duration up to 30 s and cost up to $1.</Caption>
                            {evalError && evalBusyId === null ? (
                              <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                                {evalError}
                              </Text>
                            ) : null}
                            {evaluation ? renderEvalResult(evaluation) : null}
                          </View>
                        </View>
                      ) : null}
                    </Card>
                  );
                })
              )}
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoider>

      <FloatingMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={menuItems}
        title="Agent Studio actions"
      />

      <Sheet
        visible={memoryAddOpen}
        onClose={() => setMemoryAddOpen(false)}
        closeDisabled={memorySaveBusy}
        title="Add memory"
        hasField
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{ maxHeight: 480 }}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Layer</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {LAYER_ORDER.map((layer) => (
              <ChoiceChip
                key={layer}
                label={LAYER_LABELS[layer]}
                selected={memoryDraft.layer === layer}
                onPress={() => setMemoryDraft((current) => ({ ...current, layer }))}
              />
            ))}
          </View>
          <Field
            label="Key"
            value={memoryDraft.key}
            onChangeText={(text) => setMemoryDraft((current) => ({ ...current, key: text }))}
            placeholder="For example: reply-style"
            editable={!memorySaveBusy}
            accessibilityLabel="Memory key"
          />
          <Field
            label="Namespace"
            value={memoryDraft.namespace}
            onChangeText={(text) => setMemoryDraft((current) => ({ ...current, namespace: text }))}
            placeholder="default"
            editable={!memorySaveBusy}
            accessibilityLabel="Memory namespace"
          />
          <Field
            label="Memory text"
            value={memoryDraft.content}
            onChangeText={(text) => setMemoryDraft((current) => ({ ...current, content: text }))}
            placeholder="What should My Agent remember?"
            editable={!memorySaveBusy}
            multiline
            textStyle={{ minHeight: 100, textAlignVertical: 'top' }}
            accessibilityLabel="Memory text"
          />
          {memoryFormError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
              {memoryFormError}
            </Text>
          ) : null}
          <Button
            label="Save memory"
            loading={memorySaveBusy}
            disabled={memorySaveBusy}
            onPress={() => void saveMemory()}
          />
        </ScrollView>
      </Sheet>

      <Sheet
        visible={docAddOpen}
        onClose={() => setDocAddOpen(false)}
        closeDisabled={docSaveBusy}
        title="Add text note"
        hasField
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{ maxHeight: 480 }}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        >
          <Field
            label="Title"
            value={docDraft.title}
            onChangeText={(text) => setDocDraft((current) => ({ ...current, title: text }))}
            placeholder="For example: Office Wi-Fi notes"
            editable={!docSaveBusy}
            accessibilityLabel="Document title"
          />
          <Field
            label="Source type"
            value={docDraft.sourceType}
            onChangeText={(text) => setDocDraft((current) => ({ ...current, sourceType: text }))}
            placeholder="note"
            editable={!docSaveBusy}
            accessibilityLabel="Source type"
          />
          <Field
            label="Source reference"
            value={docDraft.sourceRef}
            onChangeText={(text) => setDocDraft((current) => ({ ...current, sourceRef: text }))}
            placeholder="Optional: a file name, page or link"
            editable={!docSaveBusy}
            accessibilityLabel="Source reference"
          />
          <Field
            label="Text"
            value={docDraft.content}
            onChangeText={(text) => setDocDraft((current) => ({ ...current, content: text }))}
            placeholder="Paste or type the text to index"
            editable={!docSaveBusy}
            multiline
            textStyle={{ minHeight: 120, textAlignVertical: 'top' }}
            accessibilityLabel="Document text"
          />
          {docFormError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
              {docFormError}
            </Text>
          ) : null}
          <Button
            label="Index note"
            loading={docSaveBusy}
            disabled={docSaveBusy}
            onPress={() => void saveDoc()}
          />
        </ScrollView>
      </Sheet>
    </SafeAreaView>
  );
}

export default function AgentStudioScreen() {
  return (
    <RequireSession>
      <AgentStudioContent />
    </RequireSession>
  );
}
