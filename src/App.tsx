import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, HelpCircle, Sparkles, X } from 'lucide-react';
import { CachedParsedFile, parseWorkspaceFiles } from './engine/astParser';
import { assembleDynamicContext } from './engine/contextAssembler';
import {
  DirectoryHandleLike,
  readFilesFromDirectoryHandle,
  readFilesFromFileList,
} from './engine/localImporter';
import { invokeSkeletonExpansionMcpTool } from './engine/skeletonExpansion';
import { I18nProvider, useI18n } from './i18n';
import { DependencyGraphView } from './components/DependencyGraphView';
import { HeaderBar } from './components/HeaderBar';
import { ImportModal } from './components/ImportModal';
import { SavingsDashboardView } from './components/SavingsDashboardView';
import { SkeletonDiffView } from './components/SkeletonDiffView';
import { SymbolExplorer } from './components/SymbolExplorer';
import { ToolbarControls } from './components/ToolbarControls';
import { UniversalOutputPanel } from './components/UniversalOutputPanel';
import {
  ImportReport,
  McpToolInvocationRecord,
  OutputTarget,
  OverrideMode,
  ProjectTagConfig,
  PromptTemplateKind,
  SessionTokenSnapshot,
  WorkspaceView,
} from './types/context';

const PREFS_STORAGE_KEY = 'contextslice_prefs_v1';
const HISTORY_STORAGE_KEY = 'contextslice_history_v1';

interface StoredPreferences {
  budgetTokens?: number;
  maxHops?: 1 | 2;
  proactiveDiscovery?: boolean;
  outputTarget?: OutputTarget;
  toolDir?: string;
  promptTemplate?: PromptTemplateKind;
  projectTags?: Record<string, ProjectTagConfig>;
}

function loadSavedPreferences(): StoredPreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as StoredPreferences;
  } catch {
    return {};
  }
}

function loadSavedHistory(): { items: SessionTokenSnapshot[]; maxSeq: number } {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return { items: [], maxSeq: 0 };
    const parsed = JSON.parse(raw) as SessionTokenSnapshot[];
    if (!Array.isArray(parsed)) return { items: [], maxSeq: 0 };
    const items = parsed.slice(-10);
    const maxSeq = items.reduce((max, item) => {
      const n = Number(String(item.stepLabel || '').replace('#', ''));
      return Number.isFinite(n) && n > max ? n : max;
    }, 0);
    return { items, maxSeq };
  } catch {
    return { items: [], maxSeq: 0 };
  }
}

export default function App() {
  return (
    <I18nProvider>
      <AppContent />
    </I18nProvider>
  );
}

function AppContent() {
  const { locale, t } = useI18n();
  const savedPrefs = useMemo(() => loadSavedPreferences(), []);
  const savedHistory = useMemo(() => loadSavedHistory(), []);

  const [customFiles, setCustomFiles] = useState<Array<{ path: string; content: string }>>([]);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);
  const [isRescanning, setIsRescanning] = useState<boolean>(false);
  const [workspaceRevision, setWorkspaceRevision] = useState<number>(0);
  const [cleanupStatus, setCleanupStatus] = useState<'idle' | 'cleaning' | 'done'>('idle');
  const dirHandleRef = useRef<DirectoryHandleLike | null>(null);
  const cleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const parsedFileCacheRef = useRef<Map<string, CachedParsedFile>>(new Map());
  const cacheEpochRef = useRef<{ files: Array<{ path: string; content: string }>; rev: number }>({
    files: customFiles,
    rev: workspaceRevision,
  });

  const [query, setQuery] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');
  const [budgetTokens, setBudgetTokens] = useState<number>(
    typeof savedPrefs.budgetTokens === 'number' && savedPrefs.budgetTokens > 0
      ? savedPrefs.budgetTokens
      : 10240,
  );
  const [maxHops, setMaxHops] = useState<1 | 2>(savedPrefs.maxHops === 2 ? 2 : 1);
  const [proactiveDiscovery, setProactiveDiscovery] = useState<boolean>(
    typeof savedPrefs.proactiveDiscovery === 'boolean' ? savedPrefs.proactiveDiscovery : true,
  );
  const [pinnedFocalIds, setPinnedFocalIds] = useState<string[]>([]);
  const [overrides, setOverrides] = useState<Record<string, OverrideMode>>({});
  const [activeView, setActiveView] = useState<WorkspaceView>('graph');
  const [outputTarget, setOutputTarget] = useState<OutputTarget>(
    savedPrefs.outputTarget ?? 'browser',
  );
  const [toolDir, setToolDir] = useState<string>(savedPrefs.toolDir || './tools');
  const [promptTemplate, setPromptTemplate] = useState<PromptTemplateKind>(
    savedPrefs.promptTemplate ?? 'fix',
  );
  const [projectTags, setProjectTags] = useState<Record<string, ProjectTagConfig>>(
    () => savedPrefs.projectTags ?? {},
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ nodeId: string; seq: number } | null>(null);
  const [importOpen, setImportOpen] = useState<boolean>(false);
  const [importTab, setImportTab] = useState<'files' | 'paste'>('files');
  const [guideOpen, setGuideOpen] = useState<boolean>(false);
  const directFileInputRef = useRef<HTMLInputElement>(null);
  const directFolderInputRef = useRef<HTMLInputElement>(null);
  const [proactiveState, setProactiveState] = useState<{
    contextKey: string;
    expandedNodeIds: string[];
    toolCall: McpToolInvocationRecord | null;
    triggerSeq: number;
  }>({
    contextKey: '',
    expandedNodeIds: [],
    toolCall: null,
    triggerSeq: 0,
  });
  const [sessionHistory, setSessionHistory] = useState<SessionTokenSnapshot[]>(savedHistory.items);
  const snapshotSeqRef = useRef(savedHistory.maxSeq);

  // Persist user preferences in localStorage
  useEffect(() => {
    try {
      const payload: StoredPreferences = {
        budgetTokens,
        maxHops,
        proactiveDiscovery,
        outputTarget,
        toolDir,
        promptTemplate,
        projectTags,
      };
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [budgetTokens, maxHops, proactiveDiscovery, outputTarget, toolDir, promptTemplate, projectTags]);

  // Debounce live search query so typing does not re-parse large workspaces on every keystroke
  useEffect(() => {
    if (query.trim() === '') {
      setDebouncedQuery('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  // Persist last 10 session snapshots across reloads
  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(sessionHistory));
    } catch {
      // Ignore storage quota errors
    }
  }, [sessionHistory]);

  const activeProjectLabel = useMemo(() => {
    return importReport?.sourceLabel || t.app.noProject;
  }, [importReport, t.app.noProject]);

  const projectTagKey = useMemo(() => {
    return `project:${importReport?.sourceLabel || 'default'}`;
  }, [importReport]);

  const activeProjectTag = projectTags[projectTagKey] ?? null;

  const handleSaveProjectTag = (nextTag: ProjectTagConfig | null) => {
    setProjectTags((prev) => {
      const next = { ...prev };
      if (!nextTag || !nextTag.label.trim()) {
        delete next[projectTagKey];
      } else {
        next[projectTagKey] = {
          label: nextTag.label.trim(),
          color: nextTag.color,
        };
      }
      return next;
    });
  };

  const workspace = useMemo(() => {
    if (
      cacheEpochRef.current.files !== customFiles ||
      cacheEpochRef.current.rev !== workspaceRevision
    ) {
      parsedFileCacheRef.current.clear();
      cacheEpochRef.current = { files: customFiles, rev: workspaceRevision };
    }
    const trimmed = debouncedQuery.trim();
    return parseWorkspaceFiles(customFiles, {
      ...(trimmed ? { query: trimmed, singleFileOutline: customFiles.length === 1 } : {}),
      parsedFileCache: parsedFileCacheRef.current,
    });
  }, [customFiles, workspaceRevision, debouncedQuery]);

  const contextKey = useMemo(
    () =>
      `custom|${locale}|r${workspaceRevision}|${workspace.files.length}:${workspace.nodes.length}|${debouncedQuery}|${budgetTokens}|${maxHops}|${pinnedFocalIds.join(',')}|${JSON.stringify(overrides)}`,
    [
      locale,
      workspaceRevision,
      workspace.files.length,
      workspace.nodes.length,
      debouncedQuery,
      budgetTokens,
      maxHops,
      pinnedFocalIds,
      overrides,
    ],
  );

  const activeProactiveExpandedIds = useMemo(
    () =>
      proactiveDiscovery && proactiveState.contextKey === contextKey
        ? proactiveState.expandedNodeIds
        : [],
    [proactiveDiscovery, proactiveState.contextKey, proactiveState.expandedNodeIds, contextKey],
  );

  const activeProactiveToolCall =
    proactiveDiscovery && proactiveState.contextKey === contextKey
      ? proactiveState.toolCall
      : null;

  const assembly = useMemo(
    () =>
      assembleDynamicContext({
        workspace,
        query: debouncedQuery,
        pinnedFocalIds,
        overrides,
        budgetTokens,
        maxHops,
        autoExpandClusters: proactiveDiscovery,
        proactiveExpandedIds: activeProactiveExpandedIds,
        proactiveToolCall: activeProactiveToolCall,
        locale,
      }),
    [
      workspace,
      debouncedQuery,
      pinnedFocalIds,
      overrides,
      budgetTokens,
      maxHops,
      proactiveDiscovery,
      activeProactiveExpandedIds,
      activeProactiveToolCall,
      locale,
    ],
  );

  // Proactive Discovery monitor: watches assembly.detectedClusters and automatically
  // initiates the Skeleton Expansion MCP tool for unresolved high-complexity nodes.
  useEffect(() => {
    if (!proactiveDiscovery) return;
    if (proactiveState.contextKey === contextKey) return;

    const unresolvedClusters = assembly.detectedClusters.filter((c) => !c.resolvedByMcp);
    if (unresolvedClusters.length === 0) {
      setProactiveState((prev) => ({
        contextKey,
        expandedNodeIds: [],
        toolCall: null,
        triggerSeq: prev.triggerSeq,
      }));
      return;
    }

    const result = invokeSkeletonExpansionMcpTool({
      clusters: unresolvedClusters,
      remainingBudget: assembly.remainingBudgetForExpansion,
      autoExpandEnabled: true,
      triggerMode: 'proactive-discovery',
      locale,
    });

    setProactiveState((prev) => ({
      contextKey,
      expandedNodeIds: result.expandedNodeIds,
      toolCall: result.toolCallRecord,
      triggerSeq:
        result.expandedNodeIds.length > 0 ? prev.triggerSeq + 1 : prev.triggerSeq,
    }));
  }, [
    proactiveDiscovery,
    proactiveState.contextKey,
    contextKey,
    assembly.detectedClusters,
    assembly.remainingBudgetForExpansion,
    locale,
  ]);

  // Record up to the last 10 settled session states for the token consumption trend chart
  useEffect(() => {
    if (workspace.files.length === 0) return;
    if (proactiveDiscovery && proactiveState.contextKey !== contextKey) return;
    const stateId = `${contextKey}|${proactiveDiscovery ? 'p1' : 'p0'}`;
    const baseSummary = debouncedQuery.trim() || `${activeProjectLabel} (${maxHops}-Hop)`;
    const labelSummary = activeProjectTag?.label
      ? `[${activeProjectTag.label}] ${baseSummary}`
      : baseSummary;

    setSessionHistory((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.id === stateId) {
        if (
          last.injectedTokens === assembly.totalInjectedTokens &&
          last.budgetTokens === assembly.budgetTokens &&
          last.autoExpandedCount === assembly.autoExpandedNodeIds.length
        ) {
          return prev;
        }
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...last,
          injectedTokens: assembly.totalInjectedTokens,
          budgetTokens: assembly.budgetTokens,
          utilizationPercent: assembly.budgetUtilizationPercent,
          rawRepoTokens: assembly.metrics.rawRepoTokens,
          autoExpandedCount: assembly.autoExpandedNodeIds.length,
        };
        return updated;
      }

      snapshotSeqRef.current += 1;
      const nextSnap: SessionTokenSnapshot = {
        id: stateId,
        stepLabel: `#${snapshotSeqRef.current}`,
        timestamp: new Date().toLocaleTimeString(t.app.timeLocale, { hour12: false }),
        injectedTokens: assembly.totalInjectedTokens,
        budgetTokens: assembly.budgetTokens,
        utilizationPercent: assembly.budgetUtilizationPercent,
        rawRepoTokens: assembly.metrics.rawRepoTokens,
        querySummary: labelSummary,
        autoExpandedCount: assembly.autoExpandedNodeIds.length,
      };
      return [...prev, nextSnap].slice(-10);
    });
  }, [
    workspace.files.length,
    proactiveDiscovery,
    proactiveState.contextKey,
    contextKey,
    activeProjectLabel,
    activeProjectTag?.label,
    maxHops,
    debouncedQuery,
    assembly.totalInjectedTokens,
    assembly.budgetTokens,
    assembly.budgetUtilizationPercent,
    assembly.metrics.rawRepoTokens,
    assembly.autoExpandedNodeIds.length,
    t.app.timeLocale,
  ]);

  const effectiveSelectedNodeId = useMemo(() => {
    if (selectedNodeId && workspace.nodes.some((n) => n.id === selectedNodeId)) {
      return selectedNodeId;
    }
    return assembly.focalNodeIds[0] ?? workspace.nodes[0]?.id ?? null;
  }, [selectedNodeId, workspace.nodes, assembly.focalNodeIds]);

  const handleImportFiles = (payload: {
    files: Array<{ path: string; content: string }>;
    report: ImportReport;
    directoryHandle?: DirectoryHandleLike | null;
  }) => {
    setCustomFiles(payload.files);
    setImportReport(payload.report);
    dirHandleRef.current = payload.directoryHandle ?? null;
    setPinnedFocalIds([]);
    setOverrides({});
    setSelectedNodeId(null);
    setFocusRequest(null);
    setQuery('');
    setDebouncedQuery('');
  };

  const handleRescanFolder = async () => {
    const handle = dirHandleRef.current;
    if (!handle) {
      setImportTab('files');
      setImportOpen(true);
      return;
    }
    setIsRescanning(true);
    try {
      const { files, report } = await readFilesFromDirectoryHandle(handle);
      if (files.length > 0) {
        setCustomFiles(files);
        setImportReport(report);
      }
    } catch {
      setImportTab('files');
      setImportOpen(true);
    } finally {
      setIsRescanning(false);
    }
  };

  const handleDirectPickFolder = async () => {
    const pickerWin = window as Window & {
      showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandleLike>;
    };
    if (typeof pickerWin.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await pickerWin.showDirectoryPicker({ mode: 'read' });
        const { files, report } = await readFilesFromDirectoryHandle(dirHandle);
        if (files.length > 0) {
          handleImportFiles({ files, report, directoryHandle: dirHandle });
          return;
        }
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (errName === 'AbortError') return;
      }
    }
    directFolderInputRef.current?.click();
  };

  const handleDirectPickFiles = () => {
    directFileInputRef.current?.click();
  };

  const handleDirectFileList = async (list: FileList | null, sourceLabel: string) => {
    if (!list || list.length === 0) return;
    const { files, report } = await readFilesFromFileList(list, sourceLabel);
    if (files.length > 0) {
      handleImportFiles({ files, report, directoryHandle: null });
    } else {
      setImportTab('files');
      setImportOpen(true);
    }
  };

  const handleAutoFocusByQuery = (immediateQuery?: string) => {
    setPinnedFocalIds([]);
    setSelectedNodeId(null);
    setDebouncedQuery(immediateQuery !== undefined ? immediateQuery : query);
  };

  const handleToggleFocal = (nodeId: string) => {
    setPinnedFocalIds((prev) => {
      const base = prev.length > 0 ? prev : assembly.focalNodeIds;
      if (base.includes(nodeId)) {
        return base.filter((id) => id !== nodeId);
      }
      return [...base, nodeId];
    });
  };

  const handleSetOverride = (nodeId: string, nextOverride: OverrideMode) => {
    setOverrides((prev) => {
      const copy = { ...prev };
      if (nextOverride === 'auto') {
        delete copy[nodeId];
      } else {
        copy[nodeId] = nextOverride;
      }
      return copy;
    });
  };

  const handleFocusNode = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setFocusRequest((prev) => ({ nodeId, seq: (prev?.seq ?? 0) + 1 }));
  };

  const handleInspectDiff = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setActiveView('diff');
  };

  const handleClearHistory = () => {
    snapshotSeqRef.current = 0;
    setSessionHistory([]);
    try {
      localStorage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const handleQuickCleanup = async () => {
    if (cleanupStatus === 'cleaning') return;
    if (cleanupTimerRef.current) {
      clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }

    setCleanupStatus('cleaning');

    // 1. Delete old SessionHistory snapshots & storage cache
    snapshotSeqRef.current = 0;
    setSessionHistory([]);
    try {
      localStorage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }

    // 2. Reset all node Override & transient focus/cache states
    setOverrides({});
    setPinnedFocalIds([]);
    setSelectedNodeId(null);
    setFocusRequest(null);
    setProactiveState((prev) => ({
      contextKey: '',
      expandedNodeIds: [],
      toolCall: null,
      triggerSeq: prev.triggerSeq,
    }));

    // 3. Force workspace rescan (re-read local folder handle if active, and bump AST revision)
    try {
      if (dirHandleRef.current) {
        const { files, report } = await readFilesFromDirectoryHandle(dirHandleRef.current);
        if (files.length > 0) {
          setCustomFiles(files);
          setImportReport(report);
        }
      }
    } catch {
      // Keep existing customFiles if folder handle permission expired
    } finally {
      setWorkspaceRevision((rev) => rev + 1);
      setCleanupStatus('done');
      cleanupTimerRef.current = setTimeout(() => {
        setCleanupStatus('idle');
        cleanupTimerRef.current = null;
      }, 2200);
    }
  };

  const hasImportNotice =
    Boolean(importReport) &&
    Boolean(
      importReport &&
        (importReport.truncatedByLimit > 0 ||
          importReport.skippedOversized > 0 ||
          importReport.skippedUnsupported > 0 ||
          importReport.loadedCount > 0),
    );

  const hasImportWarnings = Boolean(
    importReport &&
      (importReport.truncatedByLimit > 0 || importReport.skippedOversized > 0),
  );

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#0B0F17] text-slate-100">
      <HeaderBar
        activeView={activeView}
        onChangeView={setActiveView}
        onOpenImport={() => {
          setImportTab('files');
          setImportOpen(true);
        }}
        canRescanFolder={Boolean(dirHandleRef.current)}
        isRescanning={isRescanning}
        onRescanFolder={() => void handleRescanFolder()}
        cleanupStatus={cleanupStatus}
        onQuickCleanup={() => void handleQuickCleanup()}
        projectName={activeProjectLabel}
        projectTag={activeProjectTag}
        onSaveProjectTag={handleSaveProjectTag}
        proactiveExpansion={{
          enabled: proactiveDiscovery,
          expandedCount: assembly.autoExpandedNodeIds.length,
          tokensAdded: assembly.autoExpansionToolCall?.tokensAdded ?? 0,
          expandedNames: assembly.autoExpansionToolCall?.expandedNodeNames ?? [],
          triggerSeq: proactiveState.triggerSeq,
        }}
      />

      <ToolbarControls
        projectLabel={activeProjectLabel}
        fileCount={workspace.files.length}
        query={query}
        onChangeQuery={setQuery}
        onAutoFocusByQuery={handleAutoFocusByQuery}
        budgetTokens={budgetTokens}
        onChangeBudget={setBudgetTokens}
        maxHops={maxHops}
        onChangeHops={setMaxHops}
        autoExpandClusters={proactiveDiscovery}
        onToggleAutoExpand={() => setProactiveDiscovery((v) => !v)}
        autoExpandedCount={assembly.autoExpandedNodeIds.length}
        detectedClusterCount={assembly.detectedClusters.length}
        onResetOverrides={() => {
          setOverrides({});
          setPinnedFocalIds([]);
        }}
        overrideCount={Object.keys(overrides).length}
        files={workspace.files}
        nodes={workspace.nodes}
      />

      {hasImportNotice && importReport && (
        <div
          role="status"
          className={`shrink-0 px-6 py-2 border-b text-xs flex items-center justify-between gap-4 ${
            hasImportWarnings
              ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
              : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {hasImportWarnings ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            )}
            <span className="truncate">
              {t.app.importLoaded(importReport.sourceLabel, importReport.loadedCount)}
              {importReport.skippedUnsupported > 0 &&
                t.app.importSkippedUnsupported(importReport.skippedUnsupported)}
              {importReport.skippedOversized > 0 &&
                t.app.importSkippedOversized(importReport.skippedOversized)}
              {importReport.truncatedByLimit > 0 &&
                t.app.importTruncatedLimit(importReport.truncatedByLimit)}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setImportReport(null)}
            aria-label={t.app.closeImportNoticeAria}
            className="p-1 rounded hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 3-Column Precision IDE Viewport */}
      <main className="flex-1 flex min-h-0 overflow-hidden">
        <div className="relative w-[272px] shrink-0 border-r border-slate-800/80 bg-[#0E1420] flex flex-col min-h-0">
          <div className="px-3 py-2 border-b border-slate-800/80 bg-[#111827]/70 shrink-0">
            <button
              type="button"
              onClick={() => setGuideOpen((prev) => !prev)}
              aria-expanded={guideOpen}
              className="w-full px-3 py-1.5 rounded-md border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/15 text-sky-300 text-xs font-medium flex items-center justify-between transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <span className="flex items-center gap-1.5">
                <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                {t.app.guideBtn}
              </span>
              <span className="text-[11px] text-sky-400/80">
                {guideOpen ? t.app.guideCollapse : t.app.guideExpand}
              </span>
            </button>
          </div>

          <SymbolExplorer
            files={workspace.files}
            nodePlans={assembly.nodePlans}
            edges={workspace.edges}
            selectedNodeId={effectiveSelectedNodeId}
            onSelectNode={handleFocusNode}
            onToggleFocal={handleToggleFocal}
            onCycleOverride={handleSetOverride}
          />

          {guideOpen && (
            <div
              role="dialog"
              aria-label={t.app.guideAria}
              className="absolute left-3 top-12 z-40 w-[328px] rounded-xl border border-sky-500/40 bg-[#111827]/98 p-4 shadow-2xl backdrop-blur-md space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-100">
                  <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>{t.app.guideTitle}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setGuideOpen(false)}
                  aria-label={t.app.guideCloseAria}
                  className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-2.5 text-xs leading-relaxed text-slate-300">
                <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-2.5">
                  <div className="font-semibold text-sky-300">
                    {t.app.guideStep1Title}
                  </div>
                  <p className="mt-1 text-slate-400">
                    {t.app.guideStep1Desc}
                  </p>
                </div>

                <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-2.5">
                  <div className="font-semibold text-emerald-300">
                    {t.app.guideStep2Title}
                  </div>
                  <p className="mt-1 text-slate-400">
                    {t.app.guideStep2Desc}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-slate-500">
                  {t.app.guidePrivacy}
                </span>
                <button
                  type="button"
                  onClick={() => setGuideOpen(false)}
                  className="px-3 py-1.5 text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 rounded-md transition-colors cursor-pointer shrink-0"
                >
                  {t.app.guideAck}
                </button>
              </div>
            </div>
          )}
        </div>

        {activeView === 'graph' && (
          <DependencyGraphView
            fileCount={workspace.files.length}
            nodePlans={assembly.nodePlans}
            edges={workspace.edges}
            selectedNodeId={effectiveSelectedNodeId}
            focusRequest={focusRequest}
            onOpenImport={() => {
              setImportTab('files');
              setImportOpen(true);
            }}
            onImportFolder={() => void handleDirectPickFolder()}
            onImportFiles={handleDirectPickFiles}
            onOpenPaste={() => {
              setImportTab('paste');
              setImportOpen(true);
            }}
            onSelectNode={setSelectedNodeId}
            onToggleFocal={handleToggleFocal}
            onSetOverride={handleSetOverride}
            onInspectDiff={handleInspectDiff}
          />
        )}

        {activeView === 'dashboard' && (
          <SavingsDashboardView
            assembly={assembly}
            workspace={workspace}
            currentQuery={debouncedQuery}
            maxHops={maxHops}
            autoExpandClusters={proactiveDiscovery}
            sessionHistory={sessionHistory}
            onClearHistory={handleClearHistory}
            onSetOverride={handleSetOverride}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              setActiveView('diff');
            }}
          />
        )}

        {activeView === 'diff' && (
          <SkeletonDiffView
            nodePlans={assembly.nodePlans}
            selectedNodeId={effectiveSelectedNodeId}
            onSelectNode={setSelectedNodeId}
          />
        )}

        <UniversalOutputPanel
          assembly={assembly}
          edges={workspace.edges}
          projectLabel={activeProjectLabel}
          hasLoadedProject={workspace.files.length > 0}
          query={debouncedQuery}
          maxHops={maxHops}
          activeTarget={outputTarget}
          onChangeTarget={setOutputTarget}
          toolDir={toolDir}
          onChangeToolDir={setToolDir}
          promptTemplate={promptTemplate}
          onChangePromptTemplate={setPromptTemplate}
        />
      </main>

      <input
        ref={directFileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleDirectFileList(e.target.files, t.importModal.defaultSourceMulti);
          e.target.value = '';
        }}
      />
      <input
        ref={directFolderInputRef}
        type="file"
        {...({
          webkitdirectory: '',
          directory: '',
        } as React.InputHTMLAttributes<HTMLInputElement> & {
          webkitdirectory?: boolean | string;
          directory?: string;
        })}
        multiple
        className="hidden"
        onChange={(e) => {
          const firstRel = (e.target.files?.[0] as (File & { webkitRelativePath?: string }) | undefined)
            ?.webkitRelativePath;
          const folderName = firstRel ? firstRel.split('/')[0] : t.importModal.defaultFolderName;
          void handleDirectFileList(e.target.files, folderName);
          e.target.value = '';
        }}
      />

      <ImportModal
        open={importOpen}
        initialTab={importTab}
        onClose={() => setImportOpen(false)}
        onImportFiles={handleImportFiles}
      />
    </div>
  );
}
